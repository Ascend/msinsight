/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCitationService } from "../../../services/rag/citationService.mjs";
import { createCitationCorrelation, citationReceiptBlock, visibleCitationResult } from "../../../services/rag/citationCorrelation.mjs";

const fixture = async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "citation-correlation-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const messages = ["a", "b"].map((id) => ({ id, role: "assistant", content: [] }));
    const state = { sessionContexts: new Map(messages.map((message) => [message.id, { pendingPrompt: true, messages: [message] }])) };
    const events = [];
    const service = createCitationService({ state, storeDir, eventBus: { broadcast: (event) => events.push(event) } });
    let clock = 0;
    const correlation = createCitationCorrelation({ state, citationService: service, now: () => clock });
    const issue = () => {
        const id = randomUUID();
        const source = {
            citationId: `r_${randomUUID()}_1`, docName: "guide.md", title: "Guide", section: "Guide",
            repositoryUrl: "https://gitcode.com/example/docs", sourcePath: "guide.md", sourceCommit: "a".repeat(40),
            sourceUrl: "https://gitcode.com/example/docs/blob/" + "a".repeat(40) + "/guide.md", sourceUrlOrigin: "derived",
        };
        correlation.capture(id)({ sources: [source] }, { retrievedChunks: [{ docId: "doc", chunkId: "chunk" }] });
        return { id, source, output: { content: [ { type: "text", text: "result" }, citationReceiptBlock(id)] } };
    };
    const consume = (sessionId, output, name = "msinsight-capabilities_rag_retrieve") =>
        correlation.consume(sessionId, { name, rawOutput: output }, { status: "completed", name });
    return { state, messages, events, service, correlation, issue, consume, advance: () => { clock += 60_001; } };
};

test("shared connection receipts bind only to the ACP owner, once, and restore from disk", async (t) => {
    const f = await fixture(t);
    const first = f.issue();
    const second = f.issue();
    f.consume("b", first.output);
    f.consume("a", second.output);
    await Promise.all(f.messages.map((message) => f.correlation.flush(message)));
    assert.deepEqual(Object.keys(f.messages[0].citations), [second.source.citationId]);
    assert.deepEqual(Object.keys(f.messages[1].citations), [first.source.citationId]);
    f.consume("a", first.output);
    await f.correlation.flush(f.messages[0]);
    assert.equal(f.events.length, 2);
    const message = f.messages[1];
    message.content = [{ type: "text", text: `Claim [[cite:${first.source.citationId}]]` }];
    await f.service.finalizeMessage("b", message);
    const restored = { ...message, citations: undefined };
    await f.service.restoreMessage("b", restored);
    assert.deepEqual(restored.citations, message.citations);
});

test("ACP content and serialized wrapper envelopes retain receipts, UI output hides them", async (t) => {
    const f = await fixture(t);
    const issued = f.issue();
    const wrapped = JSON.stringify({ result: issued.output, error: null });
    f.consume("a", [{ type: "content", content: { type: "text", text: wrapped } }], "functions.execute");
    await f.correlation.flush(f.messages[0]);
    assert.ok(f.messages[0].citations[issued.source.citationId]);
    assert.equal(JSON.stringify(visibleCitationResult(wrapped)).includes("Insight citation receipt:"), false);
    assert.equal(JSON.stringify(visibleCitationResult(wrapped)).includes("result"), true);
});

for (const mode of ["cancel", "replace", "replay", "refresh", "expire", "reset", "unknown", "shell", "stripped"]) {
    test(`${mode} cannot attach evidence`, async (t) => {
        const f = await fixture(t);
        const issued = f.issue();
        const context = f.state.sessionContexts.get("a");
        if (mode === "cancel") f.messages[0].completionStatus = "cancelled";
        if (mode === "replace") context.messages = [{ id: "new", role: "assistant", content: [] }];
        if (mode === "replay") context.replayingHistory = true;
        if (mode === "refresh") context.refreshingConfigOnly = true;
        if (mode === "expire") f.advance();
        if (mode === "reset") f.correlation.reset();
        let output = issued.output;
        if (mode === "unknown") output = { content: [citationReceiptBlock(randomUUID())] };
        if (mode === "stripped") output = { source: issued.source };
        f.consume("a", output, mode === "shell" ? "functions.shell" : "rag_retrieve");
        await f.correlation.flush(f.messages[0]);
        assert.equal(f.events.length, 0);
        assert.equal(f.messages[0].citations, undefined);
    });
}

test("reset during retrieval prevents publishing a receipt", async (t) => {
    const f = await fixture(t);
    const id = randomUUID();
    const register = f.correlation.capture(id);
    f.correlation.reset();
    register({ sources: [{}] }, {});
    assert.equal(f.correlation.has(id), false);
});

test("split ACP output and terminal status retain the same tool receipt", async (t) => {
    const f = await fixture(t);
    const issued = f.issue();
    const call = { name: "rag_retrieve", toolCallId: "split", status: "in_progress" };
    f.correlation.consume("a", { rawOutput: issued.output }, call);
    assert.equal(f.messages[0].citations, undefined);
    f.correlation.consume("a", {}, { ...call, status: "completed" });
    await f.correlation.flush(f.messages[0]);
    assert.ok(f.messages[0].citations[issued.source.citationId]);
});

test("an unbound session cannot consume a valid receipt", async (t) => {
    const f = await fixture(t);
    const issued = f.issue();
    const message = { id: "external", role: "assistant", content: [] };
    f.state.sessionContexts.set("external", { pendingPrompt: true, messages: [message] });
    f.consume("external", issued.output);
    await f.correlation.flush(message);
    assert.equal(message.citations, undefined);
    assert.equal(f.correlation.has(issued.id), true);
});

test("queued writes are suppressed on reset before they start", async (t) => {
    const f = await fixture(t);
    const issued = f.issue();
    f.consume("a", issued.output);
    f.correlation.reset();
    await f.correlation.flush(f.messages[0]);
    assert.equal(f.messages[0].citations, undefined);
});

test("pending receipt cache evicts oldest calls at its bound", async (t) => {
    const f = await fixture(t);
    const first = f.issue();
    for (let i = 0; i < 128; i++) f.issue();
    assert.equal(f.correlation.has(first.id), false);
});

test("flattened single-payload clients still deliver the receipt", async (t) => {
    const f = await fixture(t);
    const issued = f.issue();
    // A schema-validating ACP client (e.g. Claude Code) keeps only structuredContent and
    // drops the dedicated receipt content block: emulate what it forwards to the host.
    const flattened = { structuredContent: { schemaVersion: "1.1", status: "ok", query: "q", sources: [] } };
    const receipt = citationReceiptBlock(issued.id).text;
    flattened.structuredContent = { _insightCitationReceipt: receipt, ...flattened.structuredContent };
    f.consume("a", flattened);
    await f.correlation.flush(f.messages[0]);
    assert.ok(f.messages[0].citations?.[issued.source.citationId]);
});

test("embedded receipt is stripped from visible output and never leaks", () => {
    const id = randomUUID();
    const receipt = citationReceiptBlock(id).text;
    const payload = { schemaVersion: "1.1", status: "ok", query: "q", sources: [] };
    const shownObject = visibleCitationResult({ _insightCitationReceipt: receipt, ...payload });
    assert.equal(JSON.stringify(shownObject), JSON.stringify(payload));
    const shownString = visibleCitationResult(JSON.stringify({ _insightCitationReceipt: receipt, ...payload }));
    assert.equal(JSON.stringify(JSON.parse(shownString)), JSON.stringify(payload));
    // A result that never carried a receipt passes through untouched.
    assert.equal(visibleCitationResult('{"a":1}'), '{"a":1}');
});

test("adapter mirrors the receipt into the declared output schema", async () => {
    const { RAG_RETRIEVE_CAPABILITY } = await import("../../../capability-center/definitions.mjs");
    const { embedCitationReceipt } = await import("../../../services/rag/citationCorrelation.mjs");
    const id = randomUUID();
    const result = { schemaVersion: "1.1", status: "ok", query: "q", sources: [] };
    const response = { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: { ...result } };
    embedCitationReceipt(response, id);
    const schema = RAG_RETRIEVE_CAPABILITY.outputSchema;
    assert.equal(schema.additionalProperties, false);
    assert.ok(schema.properties._insightCitationReceipt, "schema must declare the mirrored field");
    // Every key the adapter adds must be declared, or strict clients reject the result.
    for (const key of Object.keys(response.structuredContent)) assert.ok(key in schema.properties, key);
    for (const key of Object.keys(JSON.parse(response.content[0].text))) assert.ok(key in schema.properties, key);
});

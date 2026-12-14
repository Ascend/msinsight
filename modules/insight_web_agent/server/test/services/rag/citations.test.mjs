/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectCitationResult } from "../../../services/rag/citationProjection.mjs";
import { createCitationService } from "../../../services/rag/citationService.mjs";

const source = (text = "Evidence") => ({
    docId: "internal-document", chunkId: "internal-chunk", score: 0.9,
    knowledgeText: text, docName: "guide.md", sourcePath: "docs/guide.md",
    sourceCommit: "a".repeat(40), repositoryUrl: "https://github.com/example/docs",
    sourceUrl: `https://github.com/example/docs/blob/${"a".repeat(40)}/docs/guide.md`, sourceUrlOrigin: "package",
});
const internal = (sources = [source()]) => ({ status: "ok", retrievedChunks: sources, packageSha256: "b".repeat(64) });
const uuid = "12345678-1234-1234-1234-123456789abc";

test("public citations exclude internal identity and do not collide across calls", () => {
    const first = projectCitationResult("query", internal());
    const second = projectCitationResult("query", internal());
    assert.notEqual(first.sources[0].citationId, second.sources[0].citationId);
    assert.equal(first.schemaVersion, "1.1");
    for (const key of ["docId", "chunkId", "score", "packageSha256"]) assert.equal(JSON.stringify(first).includes(key), false);
});

test("whole public JSON is bounded including metadata and UTF-16 escaping", () => {
    const one = projectCitationResult("\"\ud83d\ude80", internal(), { uuid });
    const limit = JSON.stringify(one).length;
    const result = projectCitationResult("\"\ud83d\ude80", internal([source(), source("x".repeat(500))]), { uuid, maxContextChars: limit });
    assert.equal(JSON.stringify(result).length, limit);
    assert.equal(result.sources.length, 1);
    const empty = projectCitationResult("query", internal(), { maxContextChars: 100 });
    assert.equal(empty.status, "no_match");
    assert.deepEqual(empty.sources, []);
    assert.throws(() => projectCitationResult("query", internal(), { maxContextChars: 5 }), { code: "RAG_CONTEXT_BUDGET" });
});

test("larger JSON budgets extend the ranked prefix without replacing earlier sources", () => {
    const chunks = [source("long".repeat(150)), source("short")];
    const project = (items, maxContextChars) => projectCitationResult("q", internal(items), { uuid, maxContextChars });
    const size = (items) => JSON.stringify(project(items)).length;
    const empty = size([]);
    assert.throws(() => project(chunks, empty - 1), { code: "RAG_CONTEXT_BUDGET" });
    for (const limit of [empty, size([chunks[1]]), size([chunks[0]]) - 1]) {
        assert.equal(project(chunks, limit).status, "no_match");
    }
    for (const prefix of [chunks.slice(0, 1), chunks]) {
        assert.deepEqual(project(chunks, size(prefix)), project(prefix));
    }
});

test("receipts survive restart and remain bound to session and exact answer", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const message = { id: "message", role: "assistant", content: [] };
    const context = { pendingPrompt: true, messages: [message] };
    const state = { sessionContexts: new Map([["session", context]]) };
    const events = [];
    const options = { state, storeDir, eventBus: { broadcast: (event) => events.push(event) } };
    const service = createCitationService(options);
    const raw = internal();
    const result = projectCitationResult("query", raw, { uuid });
    await service.capture("session")(result, raw);
    const id = result.sources[0].citationId;
    message.content = [{ type: "text", text: `Supported [[cite:${id}]]` }];
    await service.finalizeMessage("session", message);
    const replay = { ...message, id: "history-message", citations: undefined };
    await createCitationService(options).restoreMessage("session", replay);
    assert.equal(replay.citations[id].sourceCommit, "a".repeat(40));
    const forged = { ...replay, citations: undefined, content: [{ type: "text", text: `Different claim [[cite:${id}]]` }] };
    await service.restoreMessage("session", forged);
    assert.equal(forged.citations, undefined);
    const otherSession = { ...replay, citations: undefined };
    await service.restoreMessage("other", otherSession);
    assert.equal(otherSession.citations, undefined);
    assert.equal(events[0].type, "message_citations");
});

test("late retrieval never attaches evidence to a newer request", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-late-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const message = { id: "old", role: "assistant", content: [] };
    const context = { pendingPrompt: true, messages: [message] };
    const service = createCitationService({ state: { sessionContexts: new Map([["s", context]]) }, storeDir, eventBus: { broadcast() { assert.fail("late receipt"); } } });
    const register = service.capture("s");
    context.messages.push({ id: "new", role: "assistant", content: [] });
    await register(projectCitationResult("q", internal()), internal());
    assert.equal(message.citations, undefined);
});

const context = (sid) => {
    const message = { id: "seed-" + sid, role: "assistant", content: [] };
    return { state: { sessionContexts: new Map([[sid, { pendingPrompt: true, messages: [message] }]]) }, eventBus: { broadcast() {} } };
};
const round = (id, text) => ({ id, role: "assistant", content: [{ type: "text", text }] });

test("a later turn may reuse evidence retrieved earlier in the same session", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-multiturn-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const service = createCitationService({ storeDir, ...context("s") });
    const first = round("m1", "");
    const raw = internal();
    const result = projectCitationResult("query", raw, { uuid });
    await service.capture("s", () => true)(result, raw);
    const id = result.sources[0].citationId;
    first.content = [{ type: "text", text: `First answer [[cite:${id}]]` }];
    await service.finalizeMessage("s", first);

    // Second turn cites the id from turn one, with no receipt of its own.
    const second = round("m2", `Follow-up reusing the same evidence [[cite:${id}]]`);
    await service.finalizeMessage("s", second);
    assert.ok(second.citations?.[id], "earlier session evidence must bind");

    // Replaying it (e.g. after a reload) resolves the same source from disk.
    const replay = round("m3", second.content[0].text);
    await service.restoreMessage("s", replay);
    assert.equal(replay.citations[id].sourceCommit, "a".repeat(40));
});

test("cross-session and fabricated ids are still rejected on later turns", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-isolation-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const service = createCitationService({ storeDir, ...context("session-a") });
    const raw = internal();
    const result = projectCitationResult("query", raw, { uuid });
    await service.capture("session-a", () => true)(result, raw);
    const foreign = result.sources[0].citationId;
    const fabricated = `r_${"0".repeat(8)}-0000-4000-8000-000000000000_1`;

    const message = round("m", `Borrow [[cite:${foreign}]] and invent [[cite:${fabricated}]]`);
    await service.finalizeMessage("session-b", message);
    assert.equal(message.citations, undefined, "nothing may bind across sessions or from fabrication");
});

test("deleting a session releases its receipt snapshots", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-discard-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const service = createCitationService({ storeDir, ...context("gone") });
    const raw = internal();
    await service.capture("gone", () => true)(projectCitationResult("q", raw, { uuid }), raw);
    const { readdir } = await import("node:fs/promises");
    const { createHash } = await import("node:crypto");
    const dir = join(storeDir, createHash("sha256").update("gone").digest("hex"));
    assert.ok((await readdir(dir)).length > 0);
    await service.discardSession("gone");
    await assert.rejects(() => readdir(dir));
    await service.discardSession("");  // no-op
    await service.discardSession("never-existed");  // must not throw
});

test("sources reused from an earlier turn are broadcast so the UI can render them", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-broadcast-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const events = [];
    const seed = { id: "seed", role: "assistant", content: [] };
    const state = { sessionContexts: new Map([["s", { pendingPrompt: true, messages: [seed] }]]) };
    const service = createCitationService({ storeDir, state, eventBus: { broadcast: (event) => events.push(event) } });
    const raw = internal();
    const result = projectCitationResult("query", raw, { uuid });
    await service.capture("s", () => true)(result, raw);
    const id = result.sources[0].citationId;
    events.length = 0;

    // Turn two reuses the earlier ID and has no receipt of its own.
    const second = round("m2", `Reuse [[cite:${id}]]`);
    await service.finalizeMessage("s", second);
    const published = events.find((event) => event.type === "message_citations");
    assert.ok(published, "finalize must publish recovered citations");
    assert.ok(published.citations[id], "published map must include the recovered source");

    // A turn that cites nothing unknown must not emit an extra event.
    events.length = 0;
    const fresh = round("m3", `Fresh [[cite:${id}]]`);
    fresh.citations = { [id]: result.sources[0] };
    await service.finalizeMessage("s", fresh);
    assert.equal(events.length, 0, "already-known citations need no new broadcast");
});

test("non-array or malformed message content drops citations instead of throwing", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "rag-citations-shape-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const service = createCitationService({ storeDir, ...context("s") });
    const raw = internal();
    const result = projectCitationResult("query", raw, { uuid });
    await service.capture("s", () => true)(result, raw);
    const id = result.sources[0].citationId;
    for (const content of ["", null, undefined, { type: "text" }, [null], [{ type: "text" }], [{ type: "text", text: 7 }]]) {
        const message = { id: "m", role: "assistant", content };
        await service.finalizeMessage("s", message);
        await service.restoreMessage("s", message);
    }
    // A well-formed message still binds, proving the guard did not disable normal operation.
    const good = round("m-ok", `Cite [[cite:${id}]]`);
    await service.finalizeMessage("s", good);
    assert.ok(good.citations?.[id]);
});

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { registerConfiguredCapabilities } from "../../capability-center/configuredCapabilities.mjs";
import { createCapabilityCenter } from "../../capability-center/service.mjs";

const fixture = () => {
    const requests = [];
    const frontendCommandService = {
        async request(request) {
            requests.push(request);
            return { command: request.command };
        },
    };
    const capabilityCenter = createCapabilityCenter({ frontendCommandService });
    registerConfiguredCapabilities({
        capabilityCenter,
        definitions: [{
            type: "cli",
            name: "pt_snap",
            description: "Run pt-snap.",
            executable: resolve("pt-snap"),
        }],
        cwd: resolve("workspace"),
    });
    return { capabilityCenter, requests };
};

test("capability center lists registered tools and routes a global invocation", async () => {
    const { capabilityCenter, requests } = fixture();

    const capabilities = capabilityCenter.list();
    const result = await capabilityCenter.invoke({
        invocationId: "invocation-1",
        name: "msinsight",
        input: { command: "observe", args: {} },
    });

    assert.deepEqual(capabilities.map(({ name }) => name), ["msinsight", "create_action", "rag_retrieve", "pt_snap"]);
    assert.deepEqual(result, { command: "observe" });
    assert.equal(requests[0].requestId, "invocation-1");
    assert.equal(requests[0].sessionId, "");
});

test("capability center exposes an unavailable RAG tool when the runtime is not loaded", async () => {
    const { capabilityCenter } = fixture();

    const result = await capabilityCenter.invoke({
        name: "rag_retrieve",
        input: { query: "MindStudio Insight 濡備綍瀵煎叆鏁版嵁" },
    });

    assert.deepEqual(result, {
        schemaVersion: "1.1",
        status: "unavailable",
        query: "MindStudio Insight 濡備綍瀵煎叆鏁版嵁",
        sources: [],
        reason: "unavailable",
    });
});

test("capability registry validates msinsight arguments", async () => {
    const { capabilityCenter } = fixture();

    await assert.rejects(
        capabilityCenter.invoke({ name: "msinsight", input: { command: "" } }),
        { code: "CAPABILITY_INVALID_ARGUMENT" },
    );
    await assert.rejects(
        capabilityCenter.invoke({ name: "msinsight", input: { command: "observe", args: [] } }),
        { code: "CAPABILITY_INVALID_ARGUMENT" },
    );
});

test("unknown capability invocations fall back to the runtime diagnostic source", async () => {
    const { capabilityCenter } = fixture();
    capabilityCenter.register({
        name: "publish_report",
        description: "Fixture capability.",
        inputSchema: { type: "object", properties: {} },
        execute() {
            throw Object.assign(new Error("Fixture failure."), { code: "COMMAND_EXECUTION_FAILED", retryable: false });
        },
    });
    await assert.rejects(capabilityCenter.invoke({ name: "publish_report", input: {} }), (error) => {
        assert.equal(error.details.source, "runtime");
        assert.equal(error.details.stage, "execute");
        return true;
    });
});

test("create_action returns field-level failures and never executes proposed commands", async () => {
    const calls = [];
    const command = "MemScope.lifecycleGraph.selectBlock";
    const saved = [];
    const actionStore = { capture: () => ({ register: records => { saved.push(...records); } }) };
    const center = createCapabilityCenter({ actionStore, frontendCommandService: {
        async request(request) {
            calls.push(request.command);
            if (request.command === "observe") return { app: { reportSourceId: "source" } };
            if (request.command === "MemScope.lifecycleGraph.queryBlocks") return { blocks: [{ id: 123 }] };
            assert.deepEqual(request.args, { command: "all" });
            return { commands: [{
                name: command, title: "Select block", description: "Select memory block", uiEffect: "workspace",
                inputSchema: { type: "object", required: ["blockId"], additionalProperties: false,
                    properties: { blockId: { type: "integer", minimum: 0 } } },
            }] };
        },
    } });
    const actions = [{}, { blockId: "123" }, { blockId: -1 }, { blockId: 123, other: 1 }, { blockId: 999 }, { blockId: 123 }]
        .map(args => ({ command, args }));
    const { results } = await center.invoke({ name: "create_action", input: { actions, sessionId: "one" } });
    assert.deepEqual(results.map(item => item.path), ["args.blockId", "args.blockId", "args.blockId", "args.other", "args.blockId", undefined]);
    assert.equal(results[4].code, "TARGET_UNAVAILABLE");
    assert.equal(saved.length, 1);
    assert.equal(results[5].marker, `<insight-action>${saved[0].actionId}</insight-action>`);
    assert.deepEqual(saved[0].args, { blockId: 123 });
    assert.equal(results[5].action, undefined);
    assert.equal(calls.filter(name => name === "help").length, 1);
    assert.ok(!calls.includes(command));
});

test("report actions cannot be published against a different source", async () => {
    const center = createCapabilityCenter({
        frontendCommandService: { request: async () => ({ app: { reportSourceId: "new" } }) },
        artifactService: { publish: () => assert.fail("Stale report must not be written") },
    });
    await assert.rejects(center.invoke({ name: "publish_report", input: { actions: [{}], sourceId: "old" } }),
        { code: "CAPABILITY_INVALID_ARGUMENT" });
});

test('rank-specific Timeline actions require unique live card mappings, including historical labels', async () => {
    const { validateAction } = await import('../../../src/actionValidation.js');
    const command = 'Timeline.selectSlice';
    const rankCards = [{ rank: '1', cardId: 'hostA 7' }, { rank: '2', cardId: 'hostB 1' }];
    const read = async name => name === 'help' ? { command: {
        name: command, title: 'Select', description: 'Find operator', uiEffect: 'workspace', inputSchema: { type: 'object' },
    } } : { app: { reportSourceId: 'source' }, module: { rankCards } };
    const args = { name: 'hcom_allReduce__503_1_1', isMatchExact: true };
    const candidate = { command, label: '定位 hcom_allReduce__503_1_1（rank1 最晚到达）', args };
    assert.equal((await validateAction(candidate, read)).action.args.cardId, 'hostA 7');
    assert.equal((await validateAction({ command, args }, read, undefined, true)).path, 'targetRank');
    assert.equal((await validateAction({ ...candidate, targetRank: '2' }, read)).valid, false);
    for (const cardId of ['ALL', 'hostB 1']) assert.equal((await validateAction({ ...candidate, args: { ...args, cardId } }, read)).valid, false);
    rankCards.push({ rank: '1', cardId: 'hostC 2' });
    assert.equal((await validateAction(candidate, read)).code, 'TARGET_UNAVAILABLE');
});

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

    assert.deepEqual(capabilities.map(({ name }) => name), ["msinsight", "validate_action", "rag_retrieve", "pt_snap"]);
    assert.deepEqual(result, { command: "observe" });
    assert.equal(requests[0].requestId, "invocation-1");
    assert.equal(requests[0].sessionId, "");
});

test("capability center exposes an unavailable RAG tool when the runtime is not loaded", async () => {
    const { capabilityCenter } = fixture();

    const result = await capabilityCenter.invoke({
        name: "rag_retrieve",
        input: { query: "MindStudio Insight 如何导入数据" },
    });

    assert.deepEqual(result, {
        schemaVersion: "1.1",
        status: "unavailable",
        query: "MindStudio Insight 如何导入数据",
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

test("validate_action returns field-level failures and never executes proposed commands", async () => {
    const calls = [];
    const command = "MemScope.lifecycleGraph.selectBlock";
    const center = createCapabilityCenter({ frontendCommandService: {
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
    const { results } = await center.invoke({ name: "validate_action", input: { actions } });
    assert.deepEqual(results.map(item => item.path), ["args.blockId", "args.blockId", "args.blockId", "args.other", "args.blockId", undefined]);
    assert.equal(results[4].code, "TARGET_UNAVAILABLE");
    assert.deepEqual(results[5].action, { command, args: { blockId: 123 }, label: "Select block", description: "Select memory block" });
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

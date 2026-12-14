/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRuntimeState } from "../../state/runtimeState.mjs";
import { createSessionService } from "../../services/sessionService.mjs";
import { createChatService } from "../../services/chatService.mjs";

const withExportDir = async (run) => {
    const sessionExportDir = await mkdtemp(join(tmpdir(), "insight-session-export-"));
    try {
        return await run(sessionExportDir);
    } finally {
        await rm(sessionExportDir, { recursive: true, force: true });
    }
};

for (const canDelete of [true, false]) {
    test(`welcome configuration loads before initialization completes (session deletion: ${canDelete})`, async () => {
        const state = createRuntimeState();
        const calls = [];
        const events = [];
        let created = 0;
        let currentModel = "model-a";
        let currentMode = "default";
        const configOptions = () => [modeConfig(currentMode), {
            id: "model", category: "model", type: "select", currentValue: currentModel,
            options: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }],
        }];
        const acpClient = {
            async request(method, params) {
                calls.push({ method, params });
                if (method === "initialize") return { agentCapabilities: { sessionCapabilities: { list: true, delete: canDelete, setConfigOption: true } } };
                if (method === "session/new") return { sessionId: `session-${++created}`, configOptions: configOptions() };
                if (method === "session/delete") return {};
                if (method === "session/list") return { sessions: [{ sessionId: "session-1" }] };
                if (method === "session/set_config_option") {
                    if (params.configId === "model") currentModel = params.value;
                    if (params.configId === "mode") currentMode = params.value;
                    return { configOptions: configOptions() };
                }
                if (method === "session/prompt") return { stopReason: "end_turn" };
                throw new Error(`Unexpected method: ${method}`);
            },
        };
        const eventBus = { broadcast: (event) => events.push(event) };
        const sessionService = createSessionService({ acpClient, config: { cwd: "/tmp", defaultModel: "model-b" }, eventBus, state });
        const chatService = createChatService({ acpClient, sessionService, eventBus, state });

        await chatService.initialize();

        assert.equal(state.initialized, true);
        assert.equal(state.configOptions[1].currentValue, "model-b");
        assert.deepEqual(state.sessions, []);
        assert.equal(state.sessionContexts.size, 0);
        assert.equal(calls.some(({ method }) => method === "session/delete"), canDelete);
        assert.equal(calls.some(({ method }) => method === "session/prompt"), false);
        assert.equal(events.find(({ type }) => type === "state").state.configOptions.length, 2);

        await sessionService.setModel("model-b");
        await chatService.prompt("hello", { newSession: true, mode: "bypass" });

        assert.equal(currentModel, "model-b");
        assert.equal(currentMode, "bypass");
        assert.deepEqual(calls.filter(({ method }) => method === "session/set_config_option").map(({ params }) => params), [
            { sessionId: "session-2", configId: "model", value: "model-b" },
            { sessionId: "session-2", configId: "mode", value: "bypass" },
        ]);
        assert.equal(calls.find(({ method }) => method === "session/prompt").params.sessionId, "session-2");
    });
}

test("failed session model change does not pollute preferredModel or currentValue", async () => {
    const state = createRuntimeState();
    state.preferredModel = "model-a";
    state.configOptions = [{ id: "model", category: "model", type: "select", currentValue: "model-a", options: [{ value: "model-a", name: "A" }, { value: "model-b", name: "B" }] }];
    let fail = true;
    const service = createSessionService({
        state, config: {}, eventBus: { broadcast: () => {} },
        acpClient: { request: async () => {
            if (fail) throw new Error("Model cannot be changed while a prompt is running");
            return { configOptions: [{ ...state.configOptions[0], currentValue: "model-b" }] };
        } },
    });
    const rejected = await service.setModel("model-b", "session-1");
    assert.ok(rejected.error);
    assert.equal(state.preferredModel, "model-a");
    assert.equal(state.configOptions[0].currentValue, "model-a");
    fail = false;
    assert.equal((await service.setModel("model-b", "session-1")).ok, true);
    assert.equal(state.preferredModel, "model-b");
});

test("configuration preload uses the staged adapter without broadcasting during an agent switch", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { session: { delete: true } };
    const methods = [];
    const service = createSessionService({
        acpClient: { request: () => assert.fail("must not call the previous agent") },
        config: {},
        eventBus: { broadcast: () => assert.fail("must not publish staged state") },
        state,
    });

    await service.loadConfigOptions({
        broadcast: false,
        targetAdapter: { request: async (method) => {
            methods.push(method);
            return { sessionId: "temporary", config_options: [modeConfig("default")] };
        } },
    });

    assert.deepEqual(methods, ["session/new", "session/delete"]);
    assert.equal(state.configOptions[0].currentValue, "default");
});

test("configuration preload failure does not prevent agent initialization", async () => {
    const state = createRuntimeState();
    const eventBus = { broadcast: () => {} };
    const acpClient = { request: async (method) => {
        if (method === "initialize") return {};
        throw new Error("Configuration unavailable");
    } };
    const sessionService = createSessionService({ acpClient, config: {}, eventBus, state });
    const service = createChatService({ acpClient, sessionService, eventBus, state });

    await service.initialize();

    assert.equal(state.initialized, true);
    assert.deepEqual(state.configOptions, []);
});

test("setMode sends the session mode config option to ACP", async () => {
    const calls = [];
    const state = createRuntimeState();
    state.agentCapabilities = { session: { setConfigOption: true } };
    state.sessionContexts.set("session-1", {
        sessionId: "session-1",
        messages: [],
        pendingPrompt: false,
        configOptions: [modeConfig("default")],
    });

    const service = createSessionService({
        acpClient: {
            async request(method, params) {
                calls.push({ method, params });
                assert.equal(method, "session/set_config_option");
                assert.deepEqual(params, {
                    sessionId: "session-1",
                    configId: "mode",
                    value: "bypass",
                });
                return { configOptions: [modeConfig("bypass")] };
            },
        },
        config: {},
        eventBus: { broadcast: () => {} },
        state,
    });

    const result = await service.setMode("bypass", "session-1");

    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(state.sessionContexts.get("session-1").configOptions[0].currentValue, "bypass");
});

test("Native live mode switch releases approvals only after ACP confirms success", async () => {
    const state = createRuntimeState();
    state.activeAgentName = "msinsight-native";
    state.sessionContexts.set("session-1", { sessionId: "session-1", pendingPrompt: true, configOptions: [modeConfig("ask")] });
    const applied = [];
    const service = createSessionService({
        acpClient: { async request(_method, params) {
            if (params.value === "full-access") assert.deepEqual(applied, []);
            return { configOptions: [modeConfig(params.value)] };
        } },
        permissionService: { setNativePermissionMode: (...args) => applied.push(args) },
        config: {}, state, eventBus: { broadcast: () => {} },
    });
    assert.equal((await service.setMode("full-access", "session-1")).ok, true);
    assert.deepEqual(applied, [["session-1", "full-access"]]);
});

test("history loading awaits citation receipts before returning messages", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    const calls = [];
    const service = createSessionService({
        acpClient: { async request() {
            state.sessionContexts.get("citation-session").messages.push({ id: "m", role: "assistant", content: [{ id: "t", type: "text", text: "A cited answer" }] });
            return { configOptions: [] };
        } },
        config: { cwd: "/tmp" }, state, eventBus: { broadcast() {} },
        citationService: { async restoreMessage(sessionId, message, options) {
            await Promise.resolve();
            await Promise.resolve();
            calls.push({ sessionId, options });
            message.citations = { receipt: { sourceCommit: "a".repeat(40) } };
        } },
    });
    const result = await service.loadSessionById("citation-session");
    assert.equal(result.messages[0].citations.receipt.sourceCommit, "a".repeat(40));
    assert.deepEqual(calls, [{ sessionId: "citation-session", options: { broadcast: false } }]);
});

test("loadSessionById injects the global capability MCP server", async () => {
    const calls = [];
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true, session: {}, mcp: { http: true } };
    const mcpServers = [{ type: "http", name: "msinsight-capabilities", url: "http://127.0.0.1/mcp/capabilities" }];
    const service = createSessionService({
        acpClient: {
            async request(method, params) {
                calls.push({ method, params });
                return { configOptions: [] };
            },
        },
        capabilitySessionIntegration: { withMcpServers: (operation) => operation(mcpServers) },
        config: { cwd: "/tmp" },
        eventBus: { broadcast: () => {} },
        state,
    });

    await service.loadSessionById("session-1");

    assert.equal(calls[0].method, "session/load");
    assert.equal(calls[0].params.cwd, "/tmp");
    assert.deepEqual(calls[0].params.mcpServers, mcpServers);
});

for (const fails of [false, true]) {
    test(`config-only session refresh clears replay flags after failure=${fails}`, async () => {
        const state = createRuntimeState();
        state.agentCapabilities = { loadSession: true };
        const events = [];
        let context;
        const configOptions = [{ id: "model", currentValue: "new-model", options: [] }];
        const service = createSessionService({
            acpClient: { async request() {
                context = state.sessionContexts.get("session-1");
                assert.equal(context.replayingHistory, true);
                assert.equal(context.refreshingConfigOnly, true);
                if (fails) throw new Error("load failed");
                return { configOptions };
            } },
            config: { cwd: "/tmp" }, eventBus: { broadcast: (event) => events.push(event) }, state,
        });
        const result = await service.loadSessionById("session-1", { refreshConfigOnly: true });
        assert.equal(context.replayingHistory, false);
        assert.equal(context.refreshingConfigOnly, false);
        if (fails) assert.equal(result.error, "session_load_failed");
        else {
            assert.deepEqual(result.configOptions, configOptions);
            assert.ok(events.some((event) => event.type === "config_options" && event.sessionId === "session-1"));
        }
    });
}

test("failed configuration refresh preserves cached history for single-session export", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    state.sessionContexts.set("session-1", {
        sessionId: "session-1",
        messages: [{ id: "m1", role: "user", content: [{ id: "t1", type: "text", text: "original history" }] }],
    });
    const service = createSessionService({
        state, config: { cwd: "/tmp" },
        acpClient: { request: async () => { throw new Error("load failed"); } },
    });
    const result = await service.loadSessionById("session-1", { refreshConfigOnly: true });
    assert.equal(result.error, "session_load_failed");
    const exported = await service.exportSessionById("session-1");
    assert.equal(exported.messages.length, 1);
    assert.match(exported.markdown, /original history/);
});

test("exportSessionById uses cached messages without calling session/load", async () => {
    await withExportDir(async (sessionExportDir) => {
        const calls = [];
        const state = createRuntimeState();
        state.agentInfo = { name: "OpenCode", version: "1.18.30" };
        state.sessions = [{ sessionId: "session-1", title: "Memory growth", updatedAt: "2026-09-13T06:31:33.000Z" }];
        state.sessionContexts.set("session-1", {
            sessionId: "session-1",
            messages: [{ id: "m1", role: "user", content: [{ id: "t1", type: "text", text: "hello" }] }],
        });
        const service = createSessionService({
            acpClient: {
                async request(method) {
                    calls.push(method);
                    throw new Error(`Unexpected method: ${method}`);
                },
            },
            config: { sessionExportDir },
            eventBus: { broadcast: () => {} },
            state,
        });

        const result = await service.exportSessionById("session-1", { persist: true });

        assert.equal(result.ok, true);
        assert.equal(result.session.sessionId, "session-1");
        assert.equal(result.session.title, "Memory growth");
        assert.equal(result.agent.name, "OpenCode");
        assert.equal(result.messages.length, 1);
        assert.match(result.filename, /\.json$/);
        assert.match(result.markdown, /hello/);
        assert.equal(result.savedPath, join(sessionExportDir, result.filename));
        assert.match(await readFile(result.savedPath, "utf8"), /hello/);
        assert.deepEqual(calls, []);
    });
});

test("exportSessionById skips disk persistence for browser and Jupyter clients", async () => {
    await withExportDir(async (sessionExportDir) => {
        const state = createRuntimeState();
        state.sessions = [{ sessionId: "session-1", title: "Memory growth" }];
        state.sessionContexts.set("session-1", {
            sessionId: "session-1",
            messages: [{ id: "m1", role: "user", content: [{ id: "t1", type: "text", text: "hello" }] }],
        });
        const service = createSessionService({
            acpClient: { async request() { throw new Error("should not be called"); } },
            config: { sessionExportDir },
            eventBus: { broadcast: () => {} },
            state,
        });

        const result = await service.exportSessionById("session-1");

        assert.equal(result.ok, true);
        assert.equal(result.savedPath, undefined);
        await assert.rejects(readFile(join(sessionExportDir, result.filename)));
    });
});

test("exportSessionById loads a remote session when the cache is empty", async () => {
    await withExportDir(async (sessionExportDir) => {
        const calls = [];
        const state = createRuntimeState();
        state.agentCapabilities = { loadSession: true, session: {}, mcp: { http: true } };
        state.agentInfo = { name: "msinsight-native", version: "0.1.0" };
        const service = createSessionService({
            acpClient: {
                async request(method, params) {
                    calls.push({ method, params });
                    if (method === "session/load") {
                        // 模拟 load 回放：loadSessionById 期间消息会写回上下文。
                        state.sessionContexts.get(params.sessionId).messages = [
                            { id: "m2", role: "assistant", content: [{ id: "t2", type: "text", text: "loaded" }] },
                        ];
                    }
                    return { configOptions: [] };
                },
            },
            config: { cwd: "/tmp", sessionExportDir },
            eventBus: { broadcast: () => {} },
            state,
        });
        // 内存中无该会话上下文：导出走 session/load 拉取历史。
        const result = await service.exportSessionById("session-2", { persist: true });

        assert.equal(calls[0].method, "session/load");
        assert.equal(calls[0].params.sessionId, "session-2");
        assert.equal(result.ok, true);
        assert.equal(result.session.sessionId, "session-2");
        assert.equal(result.messages.length, 1);
        assert.match(result.markdown, /loaded/);
        assert.equal(result.savedPath, join(sessionExportDir, result.filename));
    });
});

test("exportSessionById exports an in-memory empty session without loading", async () => {
    await withExportDir(async (sessionExportDir) => {
        const calls = [];
        const state = createRuntimeState();
        // 不声明 loadSession/load 支持的 Agent：空会话导出不应触发 session/load。
        state.agentInfo = { name: "msinsight-native", version: "0.1.0" };
        state.sessions = [{ sessionId: "session-empty", title: "New session", updatedAt: "2026-09-13T06:31:33.000Z" }];
        state.sessionContexts.set("session-empty", {
            sessionId: "session-empty",
            messages: [],
        });
        const service = createSessionService({
            acpClient: {
                async request(method) {
                    calls.push(method);
                    throw new Error(`Unexpected method: ${method}`);
                },
            },
            config: { sessionExportDir },
            eventBus: { broadcast: () => {} },
            state,
        });

        const result = await service.exportSessionById("session-empty", { persist: true });

        assert.equal(result.ok, true);
        assert.equal(result.session.sessionId, "session-empty");
        assert.equal(result.messages.length, 0);
        assert.match(result.markdown, /no messages/);
        assert.equal(result.savedPath, join(sessionExportDir, result.filename));
        assert.deepEqual(calls, []);
    });
});

test("exportSessionById does not leave a stub context after a failed load", async () => {
    await withExportDir(async (sessionExportDir) => {
        const state = createRuntimeState();
        state.agentCapabilities = { loadSession: true, session: {}, mcp: { http: true } };
        state.sessions = [{ sessionId: "session-missing", title: "Missing session" }];
        const service = createSessionService({
            acpClient: {
                async request(method) {
                    throw new Error(`session not found: ${method}`);
                },
            },
            config: { cwd: "/tmp", sessionExportDir },
            eventBus: { broadcast: () => {} },
            state,
        });

        const result = await service.exportSessionById("session-missing");

        assert.equal(result.error, "session_not_found");
        assert.equal(result.status, 404);
        assert.equal(state.sessionContexts.has("session-missing"), false);
    });
});

test("exportSessionById rejects a missing sessionId", async () => {
    const service = createSessionService({
        acpClient: { async request() { throw new Error("should not be called"); } },
        config: {},
        eventBus: { broadcast: () => {} },
        state: createRuntimeState(),
    });
    const result = await service.exportSessionById("  ");
    assert.equal(result.status, 400);
    assert.equal(result.error, "session_id_required");
});

test("deleteSessionById rejects deletion while a prompt is pending", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { session: { delete: true } };
    state.sessionContexts.set("session-1", {
        sessionId: "session-1",
        messages: [],
        pendingPrompt: true,
        configOptions: [],
    });
    const service = createSessionService({
        acpClient: { async request() { throw new Error("should not be called"); } },
        config: {},
        eventBus: { broadcast: () => {} },
        state,
    });

    const result = await service.deleteSessionById("session-1");

    assert.equal(result.status, 409);
    assert.equal(result.error, "session_busy");
    assert.equal(result.message, "The session cannot be deleted while a message is being processed");
});

const modeConfig = (currentValue) => ({
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue,
    options: [
        { value: "default", name: "Default" },
        { value: "bypass", name: "Bypass Permissions" },
    ],
});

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
                if (method === "session/new") {
                    currentModel = "model-a";
                    return { sessionId: `session-${++created}`, configOptions: configOptions() };
                }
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
            { sessionId: "session-1", configId: "model", value: "model-b" },
            { sessionId: "session-2", configId: "model", value: "model-b" },
            { sessionId: "session-2", configId: "mode", value: "bypass" },
        ]);
        assert.equal(calls.find(({ method }) => method === "session/prompt").params.sessionId, "session-2");
    });
}

test("draft model previews refresh levels and apply effort after mode, before the first prompt", async () => {
    const state = createRuntimeState();
    state.initialized = true;
    state.agentCapabilities = { session: { delete: true } };
    const calls = [];
    const sessions = new Map();
    const options = ({ model, effort }) => [
        modeConfig("default"),
        { id: "model", category: "model", type: "select", currentValue: model, options: ["a", "b"].map(value => ({ value })) },
        ...(model === "b" ? [{ id: "budget", category: "thought_level", type: "select", currentValue: effort,
            options: [{ value: "low" }, { value: "high" }] }] : []),
    ];
    const acpClient = {
        async request(method, params) {
            calls.push([method, params.sessionId, params.configId, params.value]);
            if (method === "session/new") {
                const sessionId = `s${sessions.size + 1}`;
                sessions.set(sessionId, { model: "a", effort: "low" });
                return { sessionId, configOptions: options(sessions.get(sessionId)) };
            }
            if (method === "session/set_config_option") {
                const session = sessions.get(params.sessionId);
                if (params.configId === "model") session.model = params.value;
                if (params.configId === "budget") session.effort = params.value;
                return { configOptions: options(session) };
            }
            if (method === "session/prompt") return { stopReason: "end_turn" };
            if (method === "session/delete") return {};
            throw new Error(method);
        },
    };
    const eventBus = { broadcast() {} };
    const service = createSessionService({ state, config: { cwd: process.cwd() }, acpClient, eventBus });
    const chat = createChatService({ state, acpClient, sessionService: service, eventBus });
    await service.loadConfigOptions();
    const draft = await service.setModel("b");
    assert.equal(draft.configOptions.at(-1).id, "budget");
    assert.equal(calls.at(-1)[0], "session/delete");
    assert.equal(state.sessionContexts.size, 0);
    const result = await chat.prompt("hello", { newSession: true, mode: "bypass", effort: { model: "b", value: "high" } });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.filter(([, id]) => id === result.sessionId).map(([method, , key, value]) => key ? `${key}:${value}` : method),
        ["model:b", "mode:bypass", "budget:high", "session/prompt"]);
    assert.equal((await service.setModel("a")).configOptions.some(option => option.id === "budget"), false);
    await service.applyPreferredModel(result.sessionId, { preserveSessionModel: true });
    assert.deepEqual(sessions.get(result.sessionId), { model: "b", effort: "high" });
    const rejected = await chat.prompt("bad", { newSession: true, effort: { model: "b", value: "high" } });
    assert.equal(rejected.error, "invalid_config_option");
    assert.equal(calls.filter(([method]) => method === "session/prompt").length, 1);
});

test("an adapter without delete reuses its configuration session and rejects stale effort values", async () => {
    const state = createRuntimeState();
    const model = { id: "model", category: "model", currentValue: "a", options: [{ value: "a" }, { value: "b" }] };
    const effort = { id: "reasoning_effort", type: "select", currentValue: "low", options: [{ value: "low" }, { value: "high" }] };
    let created = 0;
    const acpClient = { async request(method, params) {
        if (method === "session/new") {
            created++;
            return { sessionId: "preview", configOptions: [model] };
        }
        assert.equal(method, "session/set_config_option");
        assert.equal(params.sessionId, "preview");
        return { configOptions: [{ ...model, currentValue: params.value }, ...(params.value === "b" ? [effort] : [])] };
    } };
    const service = createSessionService({ state, config: {}, acpClient, eventBus: { broadcast() {} } });
    await service.loadConfigOptions();
    const selected = await service.setModel("b");
    assert.equal(selected.configOptions.at(-1).id, "reasoning_effort");
    state.sessionContexts.set("live", { configOptions: selected.configOptions });
    const invalid = await service.applyDraftEffort({ model: "b", value: "max" }, "live");
    assert.equal(invalid.error, "invalid_config_option");
    assert.equal((await service.setModel("a")).configOptions.length, 1);
    assert.equal(created, 1);
});

for (const preview of ["default", "unsupported", "failed"]) {
    test(`live model switch keeps the session effort out of the next draft (${preview} preview)`, async () => {
        const state = createRuntimeState();
        state.initialized = true;
        state.agentCapabilities = { session: { delete: true } };
        const options = ({ model, effort }) => {
            const list = [{ id: "model", category: "model", type: "select", currentValue: model,
                options: ["a", "b"].map(value => ({ value })) }];
            if (model === "a" || preview !== "unsupported") {
                list.push({ id: "budget", category: "thought_level", type: "select", currentValue: effort,
                    options: [{ value: "low" }, { value: "high" }] });
            }
            return list;
        };
        const live = { model: "a", effort: "low" };
        state.configOptions = options(live);
        state.sessionContexts.set("live", { configOptions: options(live) });
        const sessions = new Map([["live", live]]);
        const sent = [];
        const acpClient = { async request(method, { sessionId, configId, value }) {
            if (method === "session/new") {
                const id = `new-${sessions.size}`;
                const fresh = { model: "a", effort: "low" };
                sessions.set(id, fresh);
                return { sessionId: id, configOptions: options(fresh) };
            }
            const session = sessions.get(sessionId);
            if (method === "session/set_config_option") {
                if (preview === "failed" && sessionId === "new-1") throw new Error("preview unavailable");
                if (configId === "model") session.model = value; // This adapter retains effort across models.
                if (configId === "budget") session.effort = value;
                return { configOptions: options(session) };
            }
            if (method === "session/delete") return {};
            if (method === "session/prompt") {
                sent.push({ ...session });
                return { stopReason: "end_turn" };
            }
            throw new Error(method);
        } };
        const events = [];
        const eventBus = { broadcast: event => events.push(event) };
        const service = createSessionService({ state, config: { cwd: process.cwd() }, acpClient, eventBus });
        const chat = createChatService({ state, acpClient, sessionService: service, eventBus });
        await service.setConfigOption("budget", "high", "live");
        const switched = await service.setModel("b", "live");
        assert.equal(switched.ok, true);
        assert.equal(state.preferredModel, "b");
        const draft = events.findLast(event => event.type === "config_options" && !event.sessionId).configOptions;
        assert.equal(draft[0].currentValue, "b");
        assert.equal(draft.find(option => option.id === "budget")?.currentValue, preview === "default" ? "low" : undefined);
        if (preview !== "unsupported") assert.equal(switched.configOptions[1].currentValue, "high");
        assert.equal((await chat.prompt("first", { newSession: true })).ok, true);
        assert.deepEqual(sent, [{ model: "b", effort: "low" }]);
        assert.deepEqual(live, { model: "b", effort: "high" });
    });
}

const modelSwitchFixture = (preview, live = "confirmed") => {
    const state = createRuntimeState();
    state.initialized = true;
    const options = currentValue => [
        { id: "model", category: "model", type: "select", currentValue, options: [{ value: "a" }, { value: "b" }] },
        { id: "effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low" }, { value: "high" }] },
    ];
    state.configOptions = options("a");
    state.sessionContexts.set("existing", { configOptions: options("a") });
    const sent = [];
    let created = 0;
    const acpClient = { async request(method, { sessionId, value }) {
        if (method === "session/new") {
            const probe = ++created === 1;
            if (probe && preview === "switched") state.sessionContexts = new Map();
            if (probe && preview === "offline") throw new Error("temporary connection failure");
            return { sessionId: probe ? "probe" : "real", configOptions: probe && preview === "no-options" ? [] : options("a") };
        }
        if (method === "session/set_config_option") {
            const behavior = sessionId === "probe" ? preview : live;
            if (behavior === "rejected") throw new Error("model unavailable");
            if (behavior === "unsupported") throw new Error("Method not found");
            if (behavior === "empty") return {};
            return { configOptions: options(behavior === "unchanged" ? "a" : value) };
        }
        if (method === "session/prompt") {
            sent.push(state.sessionContexts.get(sessionId).configOptions[0].currentValue);
            return { stopReason: "end_turn" };
        }
        throw new Error(method);
    } };
    const eventBus = { broadcast() {} };
    const service = createSessionService({ state, config: { cwd: process.cwd() }, acpClient, eventBus });
    const chat = createChatService({ state, acpClient, sessionService: service, eventBus });
    return { state, service, chat, sent };
};

for (const behavior of ["unchanged", "empty", "rejected"]) {
    test(`unconfirmed model change (${behavior}) preserves the draft and the existing session`, async () => {
        const { service, state } = modelSwitchFixture(behavior, behavior);
        assert.ok((await service.setModel("b")).error);
        assert.ok((await service.setModel("b", "existing")).error);
        assert.equal(state.configOptions[0].currentValue, "a");
        assert.equal(state.preferredModel, undefined);
        assert.equal(state.sessionContexts.get("existing").configOptions[0].currentValue, "a");
    });
    test(`first prompt is not dispatched if the real model change is ${behavior}`, async () => {
        const { service, chat, sent } = modelSwitchFixture("confirmed", behavior);
        assert.ok((await service.setModel("b")).ok);
        const result = await chat.prompt("first", { newSession: true });
        assert.ok(result.error);
        assert.deepEqual(sent, []);
    });
}

for (const behavior of ["offline", "no-options", "unsupported"]) {
    test(`unavailable preview (${behavior}) defers model confirmation and hides stale effort`, async () => {
        const { service, chat, sent } = modelSwitchFixture(behavior);
        const draft = await service.setModel("b");
        assert.equal(draft.pendingModel, true);
        assert.equal(draft.configOptions[0].currentValue, "b");
        assert.equal(draft.configOptions.length, 1);
        assert.ok((await chat.prompt("first", { newSession: true })).ok);
        assert.deepEqual(sent, ["b"]);
    });
}

test("a changed runtime invalidates a draft preview instead of deferring it", async () => {
    const { state, service } = modelSwitchFixture("switched");
    const result = await service.setModel("b");
    assert.equal(result.status, 409);
    assert.equal(result.error, "agent_busy");
    assert.equal(state.preferredModel, undefined);
});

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

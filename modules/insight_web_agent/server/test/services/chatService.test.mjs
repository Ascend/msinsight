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
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createChatService, createPromptContent } from "../../services/chatService.mjs";
import { createWorkspaceTurnCorrelation, workspaceReceiptBlock } from "../../services/workspaceTurnCorrelation.mjs";
import { createContextAssembler } from "../../services/contextAssembler.mjs";
import { createRuntimeState } from "../../state/runtimeState.mjs";
import { getNativeConfigurationError } from "../../native-agent/config/modelConfiguration.mjs";

test("createPromptContent serializes pasted images as ACP image blocks", () => {
    const content = createPromptContent("分析这个图片", [{
        id: "image-1",
        name: "image.png",
        data: "iVBORw0KGgo=",
        mimeType: "image/png",
    }]);

    assert.deepEqual(content, [
        { type: "text", text: "分析这个图片" },
        {
            type: "image",
            data: "iVBORw0KGgo=",
            mimeType: "image/png",
            uri: "zed:///agent/pasted-image?name=image.png",
        },
    ]);
});

for (const text of ["", "2 images", "Explain these images"]) {
    test(`prompt preserves sent images in messages and events with text=${JSON.stringify(text)}`, async () => {
        const { service, calls, events, state } = createPromptTestService();
        const images = [
            { id: "image-1", name: "photo.jpg", data: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg" },
            { id: "image-2", name: "chart.png", data: "iVBORw0KGgo=", mimeType: "image/png" },
        ];

        const result = await service.prompt(text, { sessionId: "session-1", images });
        assert.equal(result.ok, true);
        await waitForPromptCompletion(state);

        const user = state.sessionContexts.get("session-1").messages.find((message) => message.role === "user");
        assert.deepEqual(user.content.filter((block) => block.type === "image"), images.map((image) => ({ ...image, type: "image" })));
        assert.deepEqual(user.content.filter((block) => block.type === "text").map((block) => block.text), [text || "2 images"]);
        assert.equal(Boolean(user.hasGeneratedImageTitle), !text);
        assert.deepEqual(events.find((event) => event.type === "message_added" && event.message.role === "user").message, user);
        const prompt = calls.find((call) => call.method === "session/prompt").params.prompt;
        assert.deepEqual(prompt.filter((block) => block.type === "text").map((block) => block.text), text ? [text] : []);
        assert.deepEqual(prompt.filter((block) => block.type === "image").map((block) => block.data), images.map((image) => image.data));
        assert.equal(state.localTitles.get("session-1"), text || "2 images");
    });
}

test("createPromptContent preserves image mime types", () => {
    const content = createPromptContent("", [
        { id: "image-1", name: "photo.jpg", data: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg" },
        { id: "image-2", name: "image.webp", data: "UklGRiIAAABXRUJQVlA=", mimeType: "image/webp" },
        { id: "image-3", name: "diagram.svg", data: "PHN2Zy8+", mimeType: "image/svg+xml" },
    ]);

    assert.deepEqual(content.map((part) => part.mimeType), [
        "image/jpeg",
        "image/webp",
        "image/svg+xml",
    ]);
});

test("createPromptContent prepends hidden context without changing visible text", () => {
    const content = createPromptContent("visible request", [], {
        projectName: "demo",
        files: ["src/index.ts"],
    });

    assert.deepEqual(content, [
        {
            type: "resource",
            resource: {
                uri: "insight-hidden-context://project",
                mimeType: "application/json",
                text: '<context ref="insight-hidden-context://project"/>\n{"contextPolicy":"replace_previous_hidden_context","instruction":"Use this hidden context as the authoritative project context for this turn and ignore any previous hidden project context in this session.","data":{"projectName":"demo","files":["src/index.ts"]}}',
            },
        },
        { type: "text", text: "visible request" },
    ]);
});

test("createPromptContent injects system prompt as the leading resource block", () => {
    const content = createPromptContent("hello", [], undefined, "你是一个 Ascend 调优助手");

    assert.deepEqual(content, [
        {
            type: "resource",
            resource: {
                uri: "insight-assistant-preset://project",
                mimeType: "text/plain",
                text: '<context ref="insight-assistant-preset://project"/>\n你是一个 Ascend 调优助手',
            },
        },
        { type: "text", text: "hello" },
    ]);
});

test("createPromptContent skips empty system prompt for backward compatibility", () => {
    const withoutSystem = createPromptContent("hello", []);
    const withEmptySystem = createPromptContent("hello", [], undefined, "   ");
    const withNullSystem = createPromptContent("hello", [], undefined, null);

    assert.deepEqual(withoutSystem, [{ type: "text", text: "hello" }]);
    assert.deepEqual(withEmptySystem, [{ type: "text", text: "hello" }]);
    assert.deepEqual(withNullSystem, [{ type: "text", text: "hello" }]);
});

test("initialize publishes only Skill metadata reported by the Runtime", async () => {
    const state = createRuntimeState();
    const service = createChatService({
        acpClient: {
            request: async (method) => {
                assert.equal(method, "initialize");
                return {
                    agentInfo: { name: "Runtime" },
                    _meta: {
                        "msinsight.dev/skills": [
                            { name: " inspect-memory ", description: " Inspect memory ", instructions: "must not leak" },
                            { description: "missing name" },
                        ],
                    },
                };
            },
        },
        eventBus: { broadcast: () => {} },
        sessionService: { loadConfigOptions: async () => {}, refreshSessions: async () => {}, broadcastState: () => {} },
        state,
    });

    await service.initialize();

    assert.deepEqual(state.availableSkills, [{ name: "inspect-memory", description: "Inspect memory" }]);
});

test("prompt leaves explicit Skill syntax for the Runtime", async () => {
    const { service, calls, state } = createPromptTestService();
    state.availableSkills = [{ name: "inspect-memory", description: "Inspect memory" }];

    await service.prompt("/inspect-memory focus=peak", { sessionId: "session-1" });
    await waitForPromptCall(calls, 1);

    const prompt = calls.find((call) => call.method === "session/prompt").params.prompt;
    assert.equal(prompt.at(-1).text, "/inspect-memory focus=peak");
    assert.doesNotMatch(JSON.stringify(prompt), /<skill/);
});

test("prompt applies requested mode to a new session before sending", async () => {
    const calls = [];
    const state = createRuntimeState();
    state.initialized = true;
    state.agentCapabilities = { session: { setConfigOption: true } };

    const acpClient = {
        async request(method, params) {
            calls.push({ method, params });
            if (method === "session/set_config_option") {
                assert.equal(params.sessionId, "session-1");
                assert.equal(params.configId, "mode");
                assert.equal(params.value, "bypass");
                return { configOptions: [modeConfig("bypass")] };
            }
            if (method === "session/prompt") return { stopReason: "end_turn" };
            throw new Error(`unexpected ACP method: ${method}`);
        },
    };

    const sessionService = {
        async createSessionContext({ mode }) {
            assert.equal(mode, "bypass");
            state.sessionContexts.set("session-1", {
                sessionId: "session-1",
                messages: [],
                pendingPrompt: false,
                configOptions: [modeConfig("default")],
            });
            return "session-1";
        },
        async setMode(mode, sessionId) {
            const response = await acpClient.request("session/set_config_option", {
                sessionId,
                configId: "mode",
                value: mode,
            });
            state.sessionContexts.get(sessionId).configOptions = response.configOptions;
            return { ok: true, configOptions: response.configOptions };
        },
        applyPreferredModel: async () => {},
        broadcastState: () => {},
        refreshSessions: async () => {},
    };

    const service = createChatService({
        acpClient,
        eventBus: { broadcast: () => {} },
        sessionService,
        state,
    });

    const result = await service.prompt("hello", { newSession: true, mode: "bypass" });

    assert.equal(result.sessionId, "session-1");
    assert.deepEqual(calls.map((call) => call.method), ["session/set_config_option", "session/prompt"]);
});

test("ordinary prompt does not copy configured base rules into ACP resources", async () => {
    const { service, calls } = createPromptTestService("Host system instructions");

    await service.prompt("analyze", { sessionId: "session-1" });
    await waitForPromptCall(calls, 1);

    const prompt = calls.find((call) => call.method === "session/prompt").params.prompt;
    assert.equal(prompt.some((block) => block.resource?.uri === "insight-system-prompt://project"), false);
    assert.equal(JSON.stringify(prompt).includes("Host system instructions"), false);
});

test("prompt includes the prompt-scoped page observation in hidden context", async () => {
    const { service, calls } = createPromptTestService();
    const pageObservation = {
        collectedAt: 100,
        module: {
            module: "MemScope",
            supported: true,
            tables: [{ tableKey: "memscope.system.blocks", revision: 2 }],
        },
    };

    await service.prompt("observe", { sessionId: "session-1", pageObservation });
    await waitForPromptCall(calls, 1);

    const promptCall = calls.find((call) => call.method === "session/prompt");
    const hiddenContext = JSON.parse(promptCall.params.prompt[0].resource.text.split("\n").slice(1).join("\n"));
    assert.deepEqual(hiddenContext.data.pageObservation, pageObservation);
});

test("prompt reads raw hidden context from the context assembler", async () => {
    const { service, calls } = createPromptTestService();

    await service.prompt("first", { sessionId: "session-1" });
    await waitForPromptCall(calls, 1);

    await service.prompt("second", { sessionId: "session-1" });
    await waitForPromptCall(calls, 2);

    const promptCalls = calls.filter((call) => call.method === "session/prompt");
    assert.equal(promptCalls[1].params.prompt[0].resource.uri, "insight-hidden-context://project");
    assert.match(promptCalls[1].params.prompt[0].resource.text, /"contentRefs":\{"profileId":"profile-1","activeModule":"Timeline"\}/);
});

for (const refreshingConfigOnly of [true, false]) {
    test(`session history replay preserves server messages with quiet config refresh=${refreshingConfigOnly}`, () => {
        const { service, state, events } = createPromptTestService();
        const context = state.sessionContexts.get("session-1");
        context.replayingHistory = true;
        context.refreshingConfigOnly = refreshingConfigOnly;
        for (const kind of ["user_message_chunk", "agent_message_chunk"]) {
            service.handleAcpNotification({ method: "session/update", params: {
                sessionId: "session-1", update: { kind, content: { type: "text", text: kind } },
            } });
        }
        assert.deepEqual(context.messages.map((message) => message.content[0].text), ["user_message_chunk", "agent_message_chunk"]);
        assert.equal(events.some((event) => event.type.startsWith("message_")), !refreshingConfigOnly);
    });
}

test("prompt completion clears the current agent activity", async () => {
    let finishPrompt;
    const promptResult = new Promise((resolve) => {
        finishPrompt = resolve;
    });
    const { service, state, events } = createPromptTestService("", () => promptResult);

    await service.prompt("analyze", { sessionId: "session-1" });
    service.handleAcpNotification({
        method: "session/update",
        params: { sessionId: "session-1", update: { kind: "agent_message_chunk", content: { type: "text", text: "result" } } },
    });
    service.handleAcpNotification({
        method: "session/update",
        params: { sessionId: "session-1", update: { kind: "agent_status_update", activity: "analyzing_tool_results" } },
    });
    assert.equal(state.sessionContexts.get("session-1").messages.at(-1).activity, "analyzing_tool_results");

    finishPrompt({ stopReason: "end_turn" });
    await waitForPromptCompletion(state);

    assert.equal(state.sessionContexts.get("session-1").messages.at(-1).activity, undefined);
    assert.equal(events.filter((event) => event.type === "message_activity").at(-1).activity, undefined);
    assert.equal(events.filter((event) => event.type === "prompt_status").at(-1).completionStatus, "completed");
});

test("compacting activity normalizes and clears without adding summary text", async () => {
    let finishPrompt;
    const { service, state, events } = createPromptTestService("", () => new Promise((resolve) => { finishPrompt = resolve; }));
    await service.prompt("analyze", { sessionId: "session-1" });
    service.handleAcpNotification({
        method: "session/update",
        params: { sessionId: "session-1", update: { kind: "agent_status_update", activity: "compacting" } },
    });
    assert.equal(state.sessionContexts.get("session-1").messages.at(-1).activity, "compacting");
    finishPrompt({ stopReason: "end_turn" });
    await waitForPromptCompletion(state);
    assert.equal(events.filter((event) => event.type === "message_activity").at(-1).activity, undefined);
});

test("prompt and hidden context do not invoke or embed RAG automatically", async () => {
    let retrievals = 0;
    const ragService = { retrieve: async () => { retrievals += 1; } };
    const { service, calls, state } = createPromptTestService("", undefined, ragService);

    await service.prompt("analyze", { sessionId: "session-1" });
    await waitForPromptCall(calls, 1);
    const assembled = await createContextAssembler({ state }).assemble(
        state.sessionContexts.get("session-1"),
        undefined,
        { status: "ok", retrievedChunks: [{ sourceLabel: "must-not-appear" }] },
    );

    assert.equal(retrievals, 0);
    assert.deepEqual(assembled.contextProviders.map(({ name }) => name), ["structured"]);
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

const createPromptTestService = (systemPrompt = "", promptRequest, ragService, memoryTuningPrompt = "", slowCardAnalysisPrompt = "", serviceOptions = {}) => {
    const calls = [];
    const events = [];
    const state = createRuntimeState();
    state.initialized = true;
    state.activeContext = { profileId: "profile-1", activeModule: "Timeline" };
    state.sessionContexts.set("session-1", {
        sessionId: "session-1",
        agentId: "mock-agent",
        runtime: "stdio",
        mode: "free_chat",
        messages: [],
        pendingPrompt: false,
        configOptions: [],
    });

    const acpClient = {
        async request(method, params) {
            calls.push({ method, params });
            if (method === "session/prompt") return promptRequest ? promptRequest(params) : { stopReason: "end_turn" };
            if (method === "session/cancel") return {};
            throw new Error(`unexpected ACP method: ${method}`);
        },
    };

    const service = createChatService({
        acpClient,
        eventBus: { broadcast: (event) => events.push(event) },
        sessionService: {
            applyPreferredModel: async () => {},
            refreshSessions: async () => {},
        },
        state,
        contextAssembler: createContextAssembler({ state }),
        ragService,
        systemPrompt,
        memoryTuningPrompt,
        slowCardAnalysisPrompt,
        ...serviceOptions,
    });

    return { service, calls, events, state };
};

const waitForPromptCompletion = async (state) => {
    for (let index = 0; index < 10; index += 1) {
        if (!state.sessionContexts.get("session-1").pendingPrompt) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

const waitForPromptCall = async (calls, count) => {
    for (let index = 0; index < 10; index += 1) {
        if (calls.filter((call) => call.method === "session/prompt").length >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

for (const promptPreset of ["memory-tuning-assistant", "slow-card-analysis-assistant"]) {
    test(`${promptPreset} attaches the Markdown to hidden system context without exposing it in messages`, async () => {
        const assistantPrompt = readFileSync(new URL(`../../../prompts/${promptPreset}.md`, import.meta.url), "utf8").trim();
        const { service, calls, events, state } = createPromptTestService(
            "Host instructions", undefined, undefined,
            promptPreset === "memory-tuning-assistant" ? assistantPrompt : "Other preset instructions",
            promptPreset === "slow-card-analysis-assistant" ? assistantPrompt : "Other preset instructions",
        );
        const text = "分析当前数据";

        const result = await service.prompt(text, { sessionId: "session-1", promptPreset });
        assert.equal(result.ok, true);
        await waitForPromptCompletion(state);

        const prompt = calls.find((call) => call.method === "session/prompt").params.prompt;
        assert.equal(prompt[0].resource.uri, "insight-assistant-preset://project");
        assert.equal(prompt[0].resource.text, `<context ref="insight-assistant-preset://project"/>\n${assistantPrompt}`);
        assert.equal(JSON.stringify(prompt).includes("Host instructions"), false);
        assert.equal(prompt[1].resource.uri, "insight-hidden-context://project");
        assert.deepEqual(prompt.filter((block) => block.type === "text"), [{ type: "text", text }]);
        const user = events.find((event) => event.type === "message_added" && event.message.role === "user").message;
        assert.equal(user.content.length, 1);
        assert.equal(user.content[0].text, text);
        assert.equal(JSON.stringify(events).includes(JSON.stringify(assistantPrompt).slice(1, -1)), false);
        assert.equal(JSON.stringify(state.sessionContexts.get("session-1").messages).includes(JSON.stringify(assistantPrompt).slice(1, -1)), false);
        assert.equal(prompt[0].resource.text.includes("Other preset instructions"), false);

        await service.prompt("ordinary follow-up", { sessionId: "session-1" });
        await waitForPromptCompletion(state);
        const next = calls.filter((call) => call.method === "session/prompt")[1].params.prompt;
        assert.equal(next.some((block) => ["insight-system-prompt://project", "insight-assistant-preset://project"].includes(block.resource?.uri)), false);
        assert.equal(JSON.stringify(next).includes("Host instructions"), false);
    });
}

test("rejects unknown presets and missing assistant instructions before sending a prompt", async () => {
    const { service, calls, events } = createPromptTestService();
    for (const promptPreset of ["../../private", "toString", "memory-tuning-assistant", "slow-card-analysis-assistant"]) {
        const result = await service.prompt("analyze", { sessionId: "session-1", promptPreset });
        const missing = ["memory-tuning-assistant", "slow-card-analysis-assistant"].includes(promptPreset);
        assert.equal(result.status, missing ? 503 : 400);
        assert.equal(result.error, missing ? "prompt_preset_unavailable" : "invalid_prompt_preset");
    }
    assert.equal(calls.length, 0);
    assert.equal(events.length, 0);
});

test("immediate runtime configuration errors end the prompt and clear agent activity", async () => {
    const error = "AI SDK runtime is not configured. Set MSINSIGHT_NATIVE_API_KEY.";
    const { service, events, state } = createPromptTestService("", async () => { throw new Error(error); });

    await service.prompt("analyze data", { sessionId: "session-1" });
    await waitForPromptCompletion(state);

    const session = state.sessionContexts.get("session-1");
    assert.equal(session.pendingPrompt, false);
    const assistant = session.messages.find((message) => message.role === "assistant");
    assert.equal(assistant.activity, undefined);
    assert.equal(assistant.content[0].text, `Error: ${error}`);
    assert.equal(assistant.completionStatus, "failed");
    assert.equal(events.filter((event) => event.type === "prompt_status").at(-1).completionStatus, "failed");
    assert.deepEqual(events.filter((event) => event.type === "prompt_status").map((event) => event.pendingPrompt), [true, false]);
});

test("missing native credentials reject new and existing prompts before creating messages or sessions", async () => {
    let env = { MSINSIGHT_NATIVE_PROVIDER: "openai", MSINSIGHT_NATIVE_API_KEY: "" };
    const { service, calls, events, state } = createPromptTestService("", undefined, undefined, "", "", {
        getPromptConfigurationError: () => getNativeConfigurationError(env),
    });
    for (const options of [{ newSession: true }, { sessionId: "session-1" }]) {
        const result = await service.prompt("analyze", options);
        assert.equal(result.status, 400);
        assert.equal(result.error, "agent_not_configured");
        assert.match(result.message, /API key.*Agent Settings/);
        assert.equal(result.details, undefined);
    }
    assert.equal(calls.length, 0);
    assert.equal(events.length, 0);
    assert.equal(state.sessionContexts.size, 1);
    assert.equal(state.sessionContexts.get("session-1").pendingPrompt, false);
    assert.deepEqual(state.sessionContexts.get("session-1").messages, []);

    env = { ...env, MSINSIGHT_NATIVE_API_KEY: "newly-configured-key" };
    assert.equal((await service.prompt("retry", { sessionId: "session-1" })).ok, true);
    await waitForPromptCompletion(state);
    assert.equal(calls.filter(({ method }) => method === "session/prompt").length, 1);
});

test("cancelling a turn preserves its stopped state when the old request finishes during a new turn", async () => {
    const finish = [];
    const { service, state, events } = createPromptTestService("", () => new Promise((resolve) => finish.push(resolve)));
    await service.prompt("first", { sessionId: "session-1" });
    service.handleAcpNotification({ method: "session/update", params: { sessionId: "session-1", update: {
        kind: "agent_message_chunk", content: { type: "text", text: "Inspecting files" },
    } } });
    const firstAssistant = state.sessionContexts.get("session-1").messages.at(-1);
    await service.cancel("session-1");
    assert.equal(firstAssistant.completionStatus, "cancelled");
    assert.equal(events.filter((event) => event.type === "prompt_status").at(-1).completionStatus, "cancelled");

    await service.prompt("second", { sessionId: "session-1" });
    finish[0]({ stopReason: "cancelled" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.sessionContexts.get("session-1").pendingPrompt, true);
    assert.equal(events.filter((event) => event.type === "prompt_status").at(-1).pendingPrompt, true);
    assert.equal(firstAssistant.completionStatus, "cancelled");
    finish[1]({ stopReason: "end_turn" });
    await waitForPromptCompletion(state);
});

test("workspace interference stops only the originating turn, preserves partial output and starts fresh after resuming", async () => {
    const finish = [];
    const { service, state, events, calls } = createPromptTestService("", () => new Promise((resolve) => finish.push(resolve)));
    const session = "session-1";
    await service.prompt("analyze", { sessionId: session });
    const turnId = service.captureWorkspaceTurn(session);
    const context = state.sessionContexts.get(session);
    const assistant = context.messages.at(-1);
    service.handleAcpNotification({ method: "session/update", params: { sessionId: session, update: {
        kind: "agent_message_chunk", content: { type: "text", text: "First finding" },
    } } });
    const interrupted = () => service.recordWorkspaceOutcome(session, turnId, "interrupted");
    assert.equal(interrupted(), false);
    assert.equal(interrupted(), false);
    assert.equal(service.recordWorkspaceOutcome(session, turnId, "completed"), false);
    assert.equal(interrupted(), false);
    assert.equal(service.recordWorkspaceOutcome("another-session", turnId, "interrupted"), false);
    assert.equal(interrupted(), false);
    assert.equal(interrupted(), true);
    assert.equal(interrupted(), false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.filter((call) => call.method === "session/cancel").length, 1);
    assert.equal(events.filter((event) => event.type === "prompt_status").at(-1).completionStatus, "workspace_interference");
    assert.equal(context.pendingPrompt, false);
    assert.equal(service.isWorkspacePaused(session), true);
    assert.equal(assistant.content.at(-1).text, "First finding");
    await service.prompt("continue", { sessionId: session });
    assert.equal(service.isWorkspacePaused(session), false);
    assert.equal(interrupted(), false);
    assert.equal(service.recordWorkspaceOutcome(session, service.captureWorkspaceTurn(session), "interrupted"), false);
    finish[0]({});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(context.pendingPrompt, true);
    finish[1]({});
    await waitForPromptCompletion(state);
});

const createSharedMcpTest = async (t, ...sessions) => {
    const finish = [];
    const { service, state } = createPromptTestService("", () => new Promise(resolve => finish.push(resolve)), undefined, "", "", {
        workspaceCorrelation: { consume: (...args) => correlation.consume(...args) },
    });
    const correlation = createWorkspaceTurnCorrelation({
        state, captureWorkspaceTurn: service.captureWorkspaceTurn, recordWorkspaceOutcome: service.recordWorkspaceOutcome,
    });
    for (const sessionId of sessions) await service.prompt("analyze", { sessionId });
    t.after(() => finish.forEach(resolve => resolve({})));
    const notify = (sessionId, kind, toolCallId, fields) => service.handleAcpNotification({
        method: "session/update", params: { sessionId, update: { kind, toolCallId, ...fields } },
    });
    return { service, correlation, notify };
};

test("split ACP receipts count interruptions once and a successful module switch resets the streak", async t => {
    const session = "session-1";
    const { service, correlation, notify } = await createSharedMcpTest(t, session);
    const run = (toolCallId, command, outcome) => {
        // The wrapper identity and command can outlive the truncated input displayed in chat.
        notify(session, "tool_call", toolCallId, { title: "Workspace action", status: "pending",
            raw_input: { tool: "msinsight", arguments: { data: "x".repeat(4200), command } } });
        notify(session, "tool_call_update", toolCallId, { status: "in_progress" });
        const id = crypto.randomUUID();
        correlation.remember(id, correlation.capture(), outcome, command);
        const terminal = outcome === "completed"
            ? { status: "completed", content: [{ type: "content", content: workspaceReceiptBlock(id) }] }
            : { status: "failed", rawOutput: { ok: false, error: { details: { diagnosticId: id } } } };
        notify(session, "tool_call_update", toolCallId, terminal);
        notify(session, "tool_call_update", toolCallId, terminal);
        assert.equal(correlation.has(id), false);
    };
    run("one", "Timeline.zoom", "interrupted");
    run("two", "Timeline.zoom", "interrupted");
    run("switch", "framework.switchModule", "completed");
    run("three", "Timeline.zoom", "interrupted");
    run("four", "Timeline.zoom", "interrupted");
    assert.equal(service.isWorkspacePaused(session), false);
    run("five", "Timeline.zoom", "interrupted");
    assert.equal(service.isWorkspacePaused(session), true);
});

test("a sparse ACP receipt needs the same session, call and command, and cannot override a different tool", async t => {
    const { service, correlation, notify } = await createSharedMcpTest(t, "a", "b");
    const command = "Timeline.zoom";
    const id = crypto.randomUUID();
    const terminal = { status: "completed", raw_output: { content: [workspaceReceiptBlock(id)] } };
    const name = "mcp.msinsight-capabilities.msinsight";
    notify("b", "tool_call", "old-turn", { name, input: { command } });
    await service.cancel("b");
    await service.prompt("resume", { sessionId: "b" });
    correlation.remember(id, correlation.capture(), "completed", command);
    notify("a", "tool_call", "live", { name, input: { command } });
    notify("b", "tool_call_update", "live", terminal);
    notify("b", "tool_call_update", "old-turn", terminal);
    notify("a", "tool_call_update", "unknown", terminal);
    notify("a", "tool_call", "different-command", { name, input: { command: "observe" } });
    notify("a", "tool_call_update", "different-command", terminal);
    notify("a", "tool_call", "different-start", { name, rawInput: { tool: "shell" } });
    notify("a", "tool_call_update", "different-start", { ...terminal, name });
    notify("a", "tool_call", "different-end", { rawInput: { tool: "msinsight" } });
    notify("a", "tool_call_update", "different-end", { ...terminal, name: "shell" });
    // The output can be a later patch, even after the last displayed message changes.
    notify("a", "tool_call_update", "live", { status: "completed" });
    service.handleAcpNotification({ method: "session/update", params: { sessionId: "a", update: {
        kind: "user_message_chunk", content: { type: "text", text: "Additional context" },
    } } });
    notify("a", "tool_call_update", "live", { content: "Result pending" });
    assert.equal(correlation.has(id), true);
    notify("a", "tool_call_update", "live", { raw_output: terminal.raw_output });
    assert.equal(correlation.has(id), false);
});

test("an asynchronous stop transport failure cannot dispatch another turn or append late output", async () => {
    let rejectStop;
    let finish;
    const acpAdapter = {
        request: () => new Promise((resolve) => { finish = resolve; }),
        notify: () => new Promise((_resolve, reject) => { rejectStop = reject; }),
    };
    const { service, state } = createPromptTestService("", undefined, undefined, "", "", { acpAdapter });
    const id = "session-1";
    await service.prompt("analyze", { sessionId: id });
    const assistant = state.sessionContexts.get(id).messages.at(-1);
    for (let index = 0; index < 3; index += 1) service.recordWorkspaceOutcome(id, assistant.id, "interrupted");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.sessionContexts.get(id).pendingPrompt, true);
    service.handleAcpNotification({ method: "session/update", params: { sessionId: id, update: {
        kind: "agent_message_chunk", content: { type: "text", text: "stale reply" },
    } } });
    rejectStop(new Error("transport disconnected"));
    finish({});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.sessionContexts.get(id).pendingPrompt, false);
    assert.equal(assistant.completionStatus, "workspace_interference");
    assert.deepEqual(assistant.content, []);
});

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRuntime } from "../../native-agent/runtime/aiSdkRuntime.mjs";
import { createPromptStore } from "../../services/promptStore.mjs";
import { normalizePrompt } from "../../services/selectionProjection.mjs";
import { createNativeSessionService } from "../../native-agent/session/sessionService.mjs";
import { createAnalysisRuntime } from "../../services/analysisRuntime.mjs";
import { createChatService } from "../../services/chatService.mjs";
import { createRuntimeState } from "../../state/runtimeState.mjs";

const agents = [
    agent("general", "all"),
    agent("memory-tuning-assistant", "primary"),
    agent("worker", "subagent"),
];

const agentRegistry = {
    list: () => agents.map(({ body: _body, bashRules: _bashRules, fingerprint: _fingerprint, ...definition }) => definition),
    getPrimary: (id) => agents.find((definition) => definition.id === id && definition.mode !== "subagent"),
    diagnostics: () => [],
};

const createContext = (sessions = new Map()) => {
    const saves = [];
    const replayed = [];
    const restoreCalls = [];
    return {
        context: {
            sessions,
            modelCatalog: { defaultModelId: "model-a", models: [{ id: "model-a", name: "Model A" }, { id: "model-b", name: "Model B" }] },
            running: new Map(),
            sessionStore: { save: async () => { saves.push(true); } },
            filesystem: {
                createSessionFilesystemRoots: () => ["D:/workspace"],
                canonicalizeFilesystemRoots: async (roots) => roots,
                updateSessionFilesystemRoots: async () => false,
            },
            aiRuntime: {
                restoreSession: async (session) => { restoreCalls.push(session.sessionId); },
                runPrompt: async () => ({ ok: true }),
                updateFilesystemContext: () => {},
                abortSession: () => {},
                deleteSession: async () => {},
            },
            agentRegistry,
            skillRegistry: { list: () => [], diagnostics: () => [] },
            toolRegistry: { execute: async () => ({}), list: () => [] },
            notifier: {
                sendSessionContentChunk: (...args) => replayed.push(args),
                sendSessionThinkingChunk: (...args) => replayed.push(args),
                sendToolCallUpdate: (...args) => replayed.push(args),
                sendSessionChunk: (...args) => replayed.push(args),
            },
        },
        saves,
        replayed,
        restoreCalls,
    };
};

test("resuming Native waits through slow cancellation cleanup and can itself be cancelled", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { context } = createContext();
    const native = createNativeSessionService(context);
    const { sessionId } = await native.handleRequest("session/new", {});
    const state = Object.assign(createRuntimeState(), { initialized: true, activeAgentName: "msinsight-native" });
    const completed = Promise.withResolvers();
    const chat = createChatService({
        state, acpAdapter: { agentId: "msinsight-native", request: native.handleRequest },
        eventBus: { broadcast(event) {
            if (event.type === "prompt_status" && !event.pendingPrompt && event.completionStatus !== "cancelled") {
                completed.resolve(event.completionStatus);
            }
        } },
        sessionService: { applyPreferredModel() {}, refreshSessions() {} },
    });
    const started = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    const executed = [];
    context.aiRuntime.runPrompt = async ({ controller, visibleUserText }) => {
        executed.push(visibleUserText);
        if (visibleUserText === "A") {
            started.resolve();
            await new Promise(resolve => controller.signal.addEventListener("abort", resolve, { once: true }));
            await cleanup.promise;
        }
        return { ok: true };
    };
    await chat.prompt("A", { sessionId });
    await started.promise;
    await chat.cancel(sessionId);
    await chat.prompt("cancel while waiting", { sessionId });
    await chat.cancel(sessionId);
    await chat.prompt("B", { sessionId });
    t.mock.timers.tick(2500);
    await new Promise(resolve => setImmediate(resolve));
    const host = state.sessionContexts.get(sessionId);
    assert.equal(context.running.has(sessionId), true);
    assert.equal(host.pendingPrompt, true);
    cleanup.resolve();
    assert.equal(await completed.promise, "completed");
    assert.deepEqual(executed, ["A", "B"]);
    assert.equal(host.pendingPrompt, false);
    assert.doesNotMatch(JSON.stringify(host.messages), /already has a running prompt/);
});

test("new native sessions default to general without exposing Primary Agent options", async () => {
    const fixture = createContext();
    const service = createNativeSessionService(fixture.context);

    const result = await service.handleRequest("session/new", {});
    const session = fixture.context.sessions.get(result.sessionId);
    const option = result.configOptions[0];

    assert.equal(session.primaryAgentId, "general");
    assert.equal(session.promptStarted, false);
    assert.equal(option.id, "model");
    assert.equal(result.configOptions.some(({ id }) => id === "primaryAgent"), false);
    const initialized = await service.handleRequest("initialize", {});
    assert.equal("msinsight.dev/primaryAgents" in initialized._meta, false);
    assert.equal(fixture.saves.length, 1);
});

test("permission selection defaults to approval and persists without resetting history", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const created = await service.handleRequest("session/new", {});
    const permission = created.configOptions.find(({ id }) => id === "mode");
    assert.equal(permission.name, "Permissions");
    assert.equal(permission.currentValue, "ask");
    assert.deepEqual(permission.options, [
        { value: "ask", name: "Ask for Approval" },
        { value: "full-access", name: "Full Access" },
    ]);
    const session = context.sessions.get(created.sessionId);
    session.messages = [{ role: "user", content: [] }];
    context.aiRuntime.deleteSession = () => assert.fail("permission switch must retain history");
    await service.handleRequest("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: "full-access" });
    assert.equal(session.permissionMode, "full-access");
    assert.equal((await service.handleRequest("session/load", { sessionId: session.sessionId })).configOptions.find(({ id }) => id === "mode").currentValue, "full-access");
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: "invalid" }), /Unsupported permission mode/);
    context.running.set(session.sessionId, {});
    await service.handleRequest("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: "ask" });
    assert.equal(session.permissionMode, "ask");
    await service.handleRequest("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: "full-access" });
    context.running.clear();
    context.sessionStore.save = async () => { throw new Error("disk failure"); };
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: "ask" }), /disk failure/);
    assert.equal(session.permissionMode, "full-access");
});

test("live permission changes do not expose Full Access until persistence completes", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const { sessionId } = await service.handleRequest("session/new", {});
    const session = context.sessions.get(sessionId);
    let release;
    context.sessionStore.save = () => new Promise((resolve) => { release = resolve; });
    const changing = service.handleRequest("session/set_config_option", { sessionId, configId: "mode", value: "full-access" });
    assert.equal(session.permissionModeDuringSave, "ask");
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId, configId: "mode", value: "ask" }), /permission change is running/);
    release();
    await changing;
    assert.equal(session.permissionMode, "full-access");
    assert.equal(session.permissionModeDuringSave, undefined);
});

test("Primary Agent can be bound once before prompting and not after prompt start", async () => {
    const fixture = createContext();
    const service = createNativeSessionService(fixture.context);
    const { sessionId } = await service.handleRequest("session/new", {});

    const result = await service.handleRequest("session/set_config_option", {
        sessionId,
        configId: "primaryAgent",
        value: "memory-tuning-assistant",
    });
    const session = fixture.context.sessions.get(sessionId);

    assert.equal(session.primaryAgentId, "memory-tuning-assistant");
    assert.equal(session.primaryAgentFingerprint, "memory-tuning-assistant-fingerprint");
    assert.equal(result.configOptions.some(({ id }) => id === "primaryAgent"), false);

    session.promptStarted = true;
    await assert.rejects(service.handleRequest("session/set_config_option", {
        sessionId,
        configId: "primaryAgent",
        value: "general",
    }), /cannot be changed because this session already has conversation history/);
});

test("subagent and unknown IDs cannot be bound as Primary Agents", async () => {
    const fixture = createContext();
    const service = createNativeSessionService(fixture.context);
    const { sessionId } = await service.handleRequest("session/new", {});

    for (const value of ["worker", "missing"]) {
        await assert.rejects(service.handleRequest("session/set_config_option", {
            sessionId,
            configId: "primaryAgent",
            value,
        }), new RegExp(`Primary Agent is unavailable: ${value}`));
    }
});

test("native prompts return ACP stop reasons", async () => {
    const fixture = createContext();
    const service = createNativeSessionService(fixture.context);
    const { sessionId } = await service.handleRequest("session/new", {});

    assert.deepEqual(await service.handleRequest("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "analyze" }],
    }), { stopReason: "end_turn" });
});

test("session load replays assistant content blocks in stored order", async () => {
    const toolCall = { toolCallId: "call-1", name: "Read", status: "completed" };
    const session = {
        sessionId: "session-1",
        title: "Stored session",
        messages: [{
            id: "assistant-1",
            role: "assistant",
            content: [
                { id: "text-1", type: "text", text: "before" },
                { id: "call-1", type: "tool", toolCall },
                { id: "text-2", type: "text", text: "after" },
            ],
        }],
        primaryAgentId: "general",
        primaryAgentFingerprint: "general-fingerprint",
        promptStarted: true,
        updatedAt: Date.now(),
    };
    const fixture = createContext(new Map([[session.sessionId, session]]));
    const service = createNativeSessionService(fixture.context);

    await service.handleRequest("session/load", { sessionId: session.sessionId });

    assert.deepEqual(fixture.replayed, [
        [session.sessionId, "agent_message_chunk", "before"],
        [session.sessionId, "tool_call", toolCall],
        [session.sessionId, "agent_message_chunk", "after"],
    ]);
});

async function nativeHistory(t) {
    const root = await mkdtemp(join(tmpdir(), "native-inline-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { context, replayed } = createContext();
    context.aiRuntime = createRuntime({
        aiSdkStoragePath: root, modelCatalog: context.modelCatalog, toolRegistry: context.toolRegistry,
        notifier: { sendAgentActivityUpdate() {}, sendSessionChunk() {} },
        createModel: () => ({}),
        streamTextImpl: () => ({
            fullStream: [{ type: "text-delta", text: "answer" }],
            response: Promise.resolve({ messages: [] }),
        }),
    });
    const service = createNativeSessionService(context);
    const { sessionId } = await service.handleRequest("session/new", {});
    return { root, context, replayed, service, sessionId };
}

const fp16 = id => ({
    id, module: "ui", viewKey: "ui.term", evidenceState: "snapshot", title: "FP16",
    source: { dataFormat: "unknown", parseState: "unknown", targets: [] },
    scope: { mode: "view_only", params: { sourceModule: "timeline" } },
    evidence: { selectedText: { text: "FP16" } },
});

for (const [text, offsets] of [["普通正文"], ["解释 FP16", []], ["\n# FP16 比较 # FP16", [1, 11]]]) {
    test(`Native keeps only user text after preset and project resources: ${text.trim()}`, async t => {
        const { root, context, replayed, service, sessionId } = await nativeHistory(t);
        const agent = "msinsight-native";
        const state = Object.assign(createRuntimeState(), { initialized: true, activeAgentName: agent });
        const analysis = await createAnalysisRuntime({ state, rootDir: root });
        t.after(() => analysis.close());
        const runtime = t.mock.method(context.aiRuntime, "runPrompt");
        const request = t.mock.fn(service.handleRequest);
        const chat = createChatService({
            state, analysis, acpAdapter: { agentId: agent, request },
            memoryTuningPrompt: "Preset instructions",
            contextAssembler: { assemble: () => ({ projectRoot: "/trace" }) },
            eventBus: { broadcast() {} }, sessionService: { applyPreferredModel() {}, refreshSessions() {} },
        });
        const token = "# FP16";
        const options = { sessionId, promptPreset: "memory-tuning-assistant" };
        if (offsets) {
            Object.assign(options, {
                protocolVersion: 2, sendId: "native-resource-selection", expectedAgent: agent,
                selections: Array.from({ length: offsets.length || 1 }, (_, i) => fp16(String(i))),
                attachments: offsets.map((start, i) => ({ selectionId: String(i), token, start, end: start + token.length })),
            });
        }
        const accepted = await chat.prompt(text, options);
        assert.equal(accepted.ok, true);
        const { arguments: [, { prompt }], result } = request.mock.calls[0];
        await result;
        assert.deepEqual(prompt.slice(0, 2).map(block => block.resource.uri),
            ["insight-assistant-preset://project", "insight-hidden-context://project"]);
        const { userText, visibleUserText } = runtime.mock.calls[0].arguments[0];
        if (offsets) assert.match(prompt[2].text, /^<context ref="insight-selection:\/\/project">/);
        assert.equal(userText, ["Preset instructions", ...prompt.slice(2).map(block => block.text)].join("\n"));
        assert.equal(visibleUserText, text);
        const session = context.sessions.get(sessionId);
        assert.equal(session.title, text.trim());
        session.runtimeSession = undefined;
        session.messages = [];
        await service.handleRequest("session/load", { sessionId });
        const [, kind, body, id] = replayed[0];
        assert.equal(kind, "user_message_chunk");
        assert.equal(body, text);
        assert.equal(id, state.sessionContexts.get(sessionId).messages[0].id);
        if (offsets) assert.equal(id, accepted.messageId);
        const restored = await createAnalysisRuntime({ state, rootDir: root });
        t.after(() => restored.close());
        const [message] = restored.store.hydrateMessages(agent, sessionId, [{ id, role: "user", content: body }]);
        assert.equal(message.guideId, options.promptPreset);
        if (offsets?.length) {
            assert.deepEqual(message.inlineRefs.map(ref => ref.start), offsets);
            for (const ref of message.inlineRefs) assert.equal(body.slice(ref.start, ref.end), token);
        }
    });
}

test("native selection offsets survive persistence, session reload and inline ref hydration", async t => {
    const { root, context, replayed, service, sessionId } = await nativeHistory(t);
    const agent = "msinsight-native";
    const messageId = "host-message";
    const token = "# FP16";
    const text = "  \n " + token + " 是什么？";
    const options = {
        protocolVersion: 2, sendId: "native-selection-reload", sessionId,
        selections: [fp16("t")],
        attachments: [{ selectionId: "t", token, start: 4, end: 4 + token.length }],
    };
    const { inlineRefs } = normalizePrompt(text, options);
    const filePath = join(root, "refs.json");
    const store = await createPromptStore({ filePath });
    await store.send({ agent, text, options }, async () => {
        await service.handleRequest("session/prompt", {
            sessionId, _meta: { msinsightSelection: { messageId, selectionTurnRef: "this-turn" } },
            prompt: [{ type: "text", text: "hidden selection" }, { type: "text", text }],
        });
        store.record(agent, sessionId, { id: messageId, inlineRefs }, text);
        return { ok: true, sessionId, messageId };
    });

    const session = context.sessions.get(sessionId);
    session.runtimeSession = undefined;
    session.messages = [];
    await service.handleRequest("session/load", { sessionId });
    const [user] = replayed;
    assert.deepEqual(user, [sessionId, "user_message_chunk", text, messageId]);
    const restored = await createPromptStore({ filePath });
    const [message] = restored.hydrateMessages(agent, sessionId, [{ id: user[3], role: "user", content: user[2] }]);
    const [ref] = message.inlineRefs;
    assert.equal(message.content.slice(ref.start, ref.end), token);
    assert.equal(ref.token, token);
});

test("only selection replay forwards the host user message id", async () => {
    const fixture = createContext();
    const service = createNativeSessionService(fixture.context);
    const { sessionId } = await service.handleRequest("session/new", {});
    const session = fixture.context.sessions.get(sessionId);
    session.messages = [
        { id: "plain", role: "user", content: [{ type: "text", text: "same" }] },
        { id: "bound", hasSelection: true, role: "user", content: [{ type: "text", text: "same" }] },
    ];
    await service.handleRequest("session/load", { sessionId });
    assert.deepEqual(fixture.replayed, [
        [sessionId, "user_message_chunk", "same"],
        [sessionId, "user_message_chunk", "same", "bound"],
    ]);
});

test("missing bound Agent allows history load but blocks future prompts", async () => {
    const session = {
        sessionId: "session-1",
        title: "Stored session",
        messages: [{ id: "message-1", role: "user", content: [{ id: "text-1", type: "text", text: "previous question" }] }],
        primaryAgentId: "removed-agent",
        primaryAgentFingerprint: "removed-fingerprint",
        promptStarted: true,
        updatedAt: Date.now(),
    };
    const fixture = createContext(new Map([[session.sessionId, session]]));
    const service = createNativeSessionService(fixture.context);

    const loaded = await service.handleRequest("session/load", { sessionId: session.sessionId });

    assert.equal(loaded.sessionId, session.sessionId);
    assert.equal(loaded.configOptions.some(({ id }) => id === "primaryAgent"), false);
    assert.equal(fixture.restoreCalls.length, 1);
    assert.deepEqual(fixture.replayed[0], [session.sessionId, "user_message_chunk", "previous question"]);
    await assert.rejects(service.handleRequest("session/prompt", {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "continue" }],
    }), /Primary Agent is unavailable: removed-agent/);
});

test("models default, switch with history, load, reject busy and never reset runtime", async () => {
    const { context } = createContext();
    context.aiRuntime.deleteSession = () => assert.fail("model switch must preserve runtime");
    const service = createNativeSessionService(context);
    const first = await service.handleRequest("session/new", {});
    const second = await service.handleRequest("session/new", {});
    assert.equal(first.configOptions[0].currentValue, "model-a");
    assert.deepEqual(first.configOptions[0].options, [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }]);
    const session = context.sessions.get(first.sessionId);
    const history = [{ role: "user", content: [] }];
    session.messages = history;
    session.promptStarted = true;
    session.runtimeSession = { retained: true };
    const switched = await service.handleRequest("session/set_config_option", { sessionId: first.sessionId, configId: "model", value: "model-b" });
    assert.equal(switched.configOptions[0].currentValue, "model-b");
    assert.equal(session.messages, history);
    assert.equal(session.runtimeSession.retained, true);
    assert.equal(context.sessions.get(second.sessionId).modelId, "model-a");
    assert.equal((await service.handleRequest("session/load", { sessionId: first.sessionId })).configOptions[0].currentValue, "model-b");
    context.running.set(first.sessionId, {});
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId: first.sessionId, configId: "model", value: "model-a" }), /while a prompt is running/);
    assert.equal(session.modelId, "model-b");
    context.running.clear();
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId: first.sessionId, configId: "model", value: "invalid" }), /Model is unavailable/);
    const publicConfig = JSON.stringify(switched);
    for (const key of ["apiKey", "provider", "baseUrl", "MSINSIGHT_NATIVE"]) assert.equal(publicConfig.includes(key), false);
});

test("old session migrates only missing model IDs; deleted IDs fail load and prompt", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const { sessionId } = await service.handleRequest("session/new", {});
    const session = context.sessions.get(sessionId);
    delete session.modelId;
    assert.equal((await service.handleRequest("session/load", { sessionId })).configOptions[0].currentValue, "model-a");
    session.modelId = "removed";
    for (const method of ["session/load", "session/prompt"]) {
        await assert.rejects(service.handleRequest(method, { sessionId, prompt: [] }), /Model is unavailable: removed/);
        assert.equal(session.modelId, "removed");
    }
});

test("failed model persistence rolls back and blocks overlapping prompts and switches", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const { sessionId } = await service.handleRequest("session/new", {});
    let rejectSave;
    context.sessionStore.save = () => new Promise((_resolve, reject) => { rejectSave = reject; });
    const pending = service.handleRequest("session/set_config_option", { sessionId, configId: "model", value: "model-b" });
    await assert.rejects(service.handleRequest("session/prompt", { sessionId, prompt: [] }), /still being saved/);
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId, configId: "model", value: "model-a" }), /still being saved/);
    rejectSave(new Error("disk failure"));
    await assert.rejects(pending, /disk failure/);
    assert.equal(context.sessions.get(sessionId).modelId, "model-a");
});

function agent(id, mode) {
    return {
        id,
        mode,
        description: `${id} description`,
        body: `${id} instructions`,
        bashRules: [{ pattern: "*", behavior: "ask" }],
        fingerprint: `${id}-fingerprint`,
        source: { id: "bundled", kind: "bundled" },
        diagnostics: [],
    };
}


test("new sessions inherit latest explicit permission selection without changing existing sessions", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const first = await service.handleRequest("session/new", {});
    const second = await service.handleRequest("session/new", {});
    await service.handleRequest("session/set_config_option", { sessionId: first.sessionId, configId: "mode", value: "full-access" });
    assert.equal(context.sessions.get(second.sessionId).permissionMode, "ask");
    const third = await service.handleRequest("session/new", {});
    assert.equal(context.sessions.get(third.sessionId).permissionMode, "full-access");
    await service.handleRequest("session/load", { sessionId: second.sessionId });
    const fourth = await service.handleRequest("session/new", {});
    assert.equal(context.sessions.get(fourth.sessionId).permissionMode, "full-access");
});


test("restored explicit selection order defines defaults and a failed save does not replace it", async () => {
    const { context } = createContext();
    const service = createNativeSessionService(context);
    const first = await service.handleRequest("session/new", {});
    const second = await service.handleRequest("session/new", {});
    Object.assign(context.sessions.get(first.sessionId), { permissionMode: "full-access", permissionModeUpdatedAt: 20 });
    Object.assign(context.sessions.get(second.sessionId), { permissionMode: "ask", permissionModeUpdatedAt: 10, updatedAt: Date.now() });
    const inherited = await service.handleRequest("session/new", {});
    assert.equal(context.sessions.get(inherited.sessionId).permissionMode, "full-access");
    assert.equal(context.sessions.get(inherited.sessionId).permissionModeUpdatedAt, undefined);
    context.sessionStore.save = async () => { throw new Error("disk failure"); };
    await assert.rejects(service.handleRequest("session/set_config_option", { sessionId: second.sessionId, configId: "mode", value: "ask" }), /disk failure/);
    assert.equal(context.sessions.get(second.sessionId).permissionModeUpdatedAt, 10);
});

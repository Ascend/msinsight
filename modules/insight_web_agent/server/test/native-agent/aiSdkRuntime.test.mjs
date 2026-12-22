/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRuntime, createAiSdkModel } from "../../native-agent/runtime/aiSdkRuntime.mjs";
import { createAcpSessionNotifier } from "../../native-agent/acp/sessionUpdates.mjs";
import { createChatService } from "../../services/chatService.mjs";
import { createRuntimeState, getSessionContext } from "../../state/runtimeState.mjs";
import { TraceArchive } from "../../observability/runTrace.ts";
import { createTraceObserver } from "../../observability/traceObserver.ts";
import { createNativeContextTrace } from "../../observability/nativeContextTrace.ts";
import { nativeToolPayload } from "../../observability/toolPayload.ts";
import { TEXT_BUDGET } from "../../observability/hostWire.ts";

const createNotifier = () => {
    const updates = [];
    return {
        updates,
        sendSessionChunk: (sessionId, text) => updates.push({ type: "text", sessionId, text }),
        sendSessionThinkingChunk: (sessionId, text) => updates.push({ type: "thinking", sessionId, text }),
        sendAgentActivityUpdate: (sessionId, activity) => updates.push({ type: "activity", sessionId, activity }),
        sendContextUsageUpdate: (sessionId, usage) => updates.push({ type: "usage", sessionId, usage }),
        sendContextTrace: (sessionId, kind, detail) => updates.push({type: "context", sessionId, kind, detail}),
        sendToolCallUpdate: (sessionId, kind, toolCall) => updates.push({ type: "tool", sessionId, kind, toolCall: { ...toolCall } }),
    };
};

test("late usage remains bound to its model attempt and trace write failures stay local", () => {
    const notifier = createNotifier();
    const trace = createNativeContextTrace(notifier, "session");
    const first = trace.beginAttempt();
    first.prepared(0, [{ role: "user" }], 0, false);
    const retry = trace.beginAttempt();
    retry.prepared(0, [{ role: "user" }], 0, false);
    retry.finished({ inputTokens: 100 });
    first.finished({ inputTokens: 80 });
    first.finished({ inputTokens: 90 });
    const usage = notifier.updates.filter(event => event.kind === "native_step_usage");
    assert.deepEqual(usage.map(({ detail }) => [detail.attempt, detail.step, detail.inputTokens]), [[2, 1, 100], [1, 1, 80]]);
    notifier.sendContextTrace = () => { throw new Error("output closed"); };
    assert.doesNotThrow(() => trace.compaction("committed", 5));
});

for (const outcome of ["success", "error", "pending"]) test(`tool ${outcome}: recover only settled results without replay`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-tool-recovery-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    let attempts = 0;
    let executions = 0;
    t.mock.timers.enable({ apis: ["Date", "setInterval"] });
    const notifier = createNotifier();
    const runtime = createRuntime({
        env: { MSINSIGHT_NATIVE_IDLE_TIMEOUT_MS: "3000" }, aiSdkStoragePath: root, notifier, retrySleep: async () => {},
        modelCatalog: { defaultModelId: "test", models: [{ id: "test" }] }, createModel: () => ({}),
        toolRegistry: {
            list: () => [{ name: "write" }],
            execute: (_name, _input, { signal }) => {
                executions++;
                t.mock.timers.tick(4000);
                assert.equal(signal.aborted, false);
                return "done";
            },
        },
        streamTextImpl: (options) => ({ fullStream: asAsyncStream(async function* () {
            if (++attempts === 1) {
                yield { type: "text-delta", text: "before" };
                yield { type: "tool-call", toolCallId: "t", toolName: "write", input: {} };
                const output = await options.tools.write.execute({}, { toolCallId: "t", abortSignal: options.abortSignal, experimental_context: options.experimental_context });
                if (outcome !== "pending") yield { type: outcome === "error" ? "tool-error" : "tool-result", toolCallId: "t", toolName: "write", output, error: new Error("tool rejected") };
                throw Object.assign(new Error("offline"), { isRetryable: true });
            }
            assert.ok(options.messages.some((message) => message.content === "before"));
            assert.ok(options.messages.some((message) => message.role === "tool"));
            yield { type: "tool-call", toolCallId: "next", toolName: "write", input: { next: true } };
            const output = await options.tools.write.execute({ next: true }, { toolCallId: "next", abortSignal: options.abortSignal, experimental_context: options.experimental_context });
            yield { type: "tool-result", toolCallId: "next", toolName: "write", output };
            yield { type: "text-delta", text: "summary" };
        }), response: Promise.resolve({ messages: [] }) }),
    });
    const session = createSession();
    const result = await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "go", controller: new AbortController() });
    assert.equal(result.ok, outcome !== "pending", result.reason);
    assert.equal(attempts, outcome === "pending" ? 1 : 2);
    assert.equal(executions, outcome === "pending" ? 1 : 2);
    assert.equal(notifier.updates.some((update) => update.activity?.attempt === 1 && update.activity.maxAttempts === 10), outcome !== "pending");
});

for (const scenario of ["limit", "authentication", "cancel", "recovered"]) test(`recovery retry policy: ${scenario}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-retry-policy-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const controller = new AbortController();
    let attempts = 0;
    const runtime = createRuntime({
        aiSdkStoragePath: root, notifier: createNotifier(), retrySleep: async () => {},
        modelCatalog: { defaultModelId: "test", models: [{ id: "test" }] }, createModel: () => ({}), toolRegistry: { list: () => [] },
        streamTextImpl: () => ({ fullStream: asAsyncStream(async function* () {
            attempts++;
            if (scenario === "cancel") controller.abort();
            if (scenario === "recovered" && attempts === 10) yield { type: "text-delta", text: "reconnected" };
            throw Object.assign(new Error("rejected"), { statusCode: scenario === "authentication" ? 401 : 503 });
        }), response: Promise.resolve({ messages: [] }) }),
    });
    const session = createSession();
    const result = await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "go", controller });
    assert.equal(result.ok, false);
    assert.equal(result.reason.includes("连续重试 10 次均失败"), ["limit", "recovered"].includes(scenario));
    assert.equal(attempts, scenario === "recovered" ? 20 : scenario === "limit" ? 11 : 1);
});
const createSession = () => ({
    sessionId: "session-1",
    messages: [],
    hostSystemPrompt: "Host rules",
    primaryAgentBody: "Agent rules",
    lastPageObservationFingerprint: undefined,
});

const asAsyncStream = (factory) => ({
    async *[Symbol.asyncIterator]() {
        yield* factory();
    },
});

for (const [capture, size] of [[true, 6000], [true, TEXT_BUDGET + 10], [false, 6000]]) {
    test(`native tool preview and Host trace have independent limits (capture=${capture}, size=${size})`, async t => {
        const root = await mkdtemp(join(tmpdir(), "native-trace-preview-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const state = createRuntimeState();
        state.initialized = true;
        state.activeAgentName = "msinsight-native";
        const session = createSession();
        const value = "x".repeat(size);
        const input = { query: "i".repeat(5000) };
        let finished;
        const done = new Promise(resolve => { finished = resolve; });
        const updates = [];
        const notifier = createAcpSessionNotifier({ write(line) {
            const message = JSON.parse(line);
            if (message.params?.update?.toolCallId) updates.push(message.params.update);
            chat.handleAcpNotification(message);
        } }, { toolPayload: capture ? nativeToolPayload : undefined });
        const runtime = createRuntime({
            createContextTrace: createNativeContextTrace,
            aiSdkStoragePath: root, notifier, modelCatalog: { defaultModelId: "test", models: [{ id: "test" }] },
            createModel: () => ({}), toolRegistry: { list: () => [] },
            streamTextImpl: options => ({ fullStream: asAsyncStream(async function* () {
                await options.prepareStep({ stepNumber: 0, messages: options.messages });
                yield { type: "tool-call", toolCallId: "t", toolName: "read", input };
                yield { type: "tool-result", toolCallId: "t", toolName: "read", input, output: value };
                yield { type: "text-delta", text: "done" };
                options.onStepFinish({ usage: { inputTokens: 125, outputTokens: 9 } });
            }), response: Promise.resolve({ messages: [] }) }),
        });
        const traceArchive = new TraceArchive(":memory:");
        t.after(() => traceArchive.close());
        const chat = createChatService({
            state, traceObserver: createTraceObserver(traceArchive, state, capture),
            sessionService: { applyPreferredModel() {}, refreshSessions() {} },
            eventBus: { broadcast(event) { if (event.type === "prompt_status" && !event.pendingPrompt) finished(); } },
            acpAdapter: { request: () => runtime.runPrompt({ session, sessionId: session.sessionId, userText: "check", controller: new AbortController() }) },
        });
        const { traceId } = await chat.prompt("check", { sessionId: session.sessionId });
        await done;
        const messages = getSessionContext(state, session.sessionId).messages;
        const preview = messages.at(-1).content.find(block => block.type === "tool").toolCall;
        assert.equal(preview.output, `${value.slice(0,4000)}…`);
        assert.ok(preview.input.endsWith("…"));
        const trace = chat.trace(session.sessionId, traceId);
        const prepared = trace.events.find(e => e.kind === "context.prepared");
        assert.ok(prepared);
        assert.equal(prepared.inputTokens, 125);
        assert.equal(prepared.outputTokens, 9);
        assert.deepEqual(traceArchive.get("msinsight-native", session.sessionId, traceId), trace);
        assert.deepEqual([prepared.attempt,prepared.step,prepared.user,prepared.projectedMessages,prepared.summarizedMessages], [1,1,1,1,0]);
        const [start, end] = trace.events.filter(e => e.kind === "acp.tool");
        assert.equal(trace.truncated, capture && size > TEXT_BUDGET);
        if (capture) {
            assert.deepEqual(JSON.parse(start.input), input);
            assert.equal(end.input, undefined);
            assert.equal(end.output, value.slice(0, TEXT_BUDGET - "check".length - start.input.length));
        } else {
            assert.ok(updates.every(update => !update._meta));
            assert.equal(start.input, undefined);
            assert.equal(end.output, undefined);
        }
    });
}

test("AI SDK runtime streams ordered content, executes native tools, and restores persisted history", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "msinsight-ai-sdk-runtime-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const notifier = createNotifier();
    const executions = [];
    let capturedOptions;
    const toolRegistry = {
        list: () => [
            { name: "msinsight", description: "Run Insight command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
            { name: "skill", description: "Load Skill", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
        ],
        execute: async (name, input, context) => {
            executions.push({ name, input, context });
            return name === "skill" ? { instructions: "workflow" } : { observed: true };
        },
    };
    const responseMessages = [
        { role: "assistant", content: [{ type: "text", text: "before" }, { type: "tool-call", toolCallId: "tool-1", toolName: "msinsight", input: { command: "observe" } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "tool-1", toolName: "msinsight", output: { type: "json", value: { observed: true } } }] },
        { role: "assistant", content: [{ type: "text", text: "after" }] },
    ];
    const streamTextImpl = (options) => {
        capturedOptions = options;
        return {
            fullStream: asAsyncStream(async function* () {
                yield { type: "text-delta", id: "text-1", text: "before" };
                yield { type: "reasoning-delta", id: "reasoning-1", text: "thinking" };
                yield { type: "tool-call", toolCallId: "tool-1", toolName: "msinsight", input: { command: "observe" } };
                const output = await options.tools.msinsight.execute(
                    { command: "observe" },
                    { toolCallId: "tool-1", messages: [], abortSignal: options.abortSignal, experimental_context: options.experimental_context },
                );
                yield { type: "tool-result", toolCallId: "tool-1", toolName: "msinsight", input: { command: "observe" }, output };
                yield { type: "tool-call", toolCallId: "skill-1", toolName: "skill", input: { name: "memory" } };
                const skillOutput = await options.tools.skill.execute(
                    { name: "memory" },
                    { toolCallId: "skill-1", messages: [], abortSignal: options.abortSignal, experimental_context: options.experimental_context },
                );
                yield { type: "tool-result", toolCallId: "skill-1", toolName: "skill", input: { name: "memory" }, output: skillOutput };
                yield { type: "text-delta", id: "text-2", text: "after" };
                yield { type: "finish", finishReason: "stop", totalUsage: {} };
            }),
            response: Promise.resolve({ messages: responseMessages }),
        };
    };
    const runtime = createRuntime({
        env: { MSINSIGHT_NATIVE_MAX_STEPS: "8" },
        aiSdkStoragePath: root,
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        toolRegistry,
        notifier,
        streamTextImpl,
        createModel: () => ({ modelId: "test-model" }),
    });
    const session = createSession();
    const controller = new AbortController();

    assert.deepEqual(await runtime.runPrompt({
        session,
        sessionId: session.sessionId,
        userText: "Hidden assistant preset\nfind leaks",
        visibleUserText: "find leaks",
        pageObservation: { collectedAt: 1, blocks: [1] },
        controller,
    }), { ok: true });

    assert.equal(capturedOptions.messages.length, 1);
    assert.equal(capturedOptions.messages[0].role, "user");
    assert.match(capturedOptions.messages[0].content, /<current_user_message>\nHidden assistant preset\nfind leaks/);
    assert.equal(session.messages[0].content[0].text, "find leaks");
    assert.equal(capturedOptions.system.includes("Use Read, Glob, and Grep"), false);
    assert.equal(await capturedOptions.stopWhen({ steps: Array.from({ length: 8 }) }), true);
    assert.equal((await capturedOptions.prepareStep({ stepNumber: 6, messages: capturedOptions.messages })).system, capturedOptions.system);
    const finalStep = await capturedOptions.prepareStep({ stepNumber: 7, messages: capturedOptions.messages });
    assert.equal(finalStep.toolChoice, "none");
    assert.ok(finalStep.system.startsWith(capturedOptions.system));
    assert.match(finalStep.system, /including help/);
    assert.match(finalStep.system, /unfinished work/);
    assert.deepEqual(executions.map(({ name }) => name), ["msinsight", "skill"]);
    assert.equal(executions[0].context.sessionId, session.sessionId);
    assert.equal(executions[0].context.signal, capturedOptions.abortSignal);
    assert.equal(executions[0].context.signal.aborted, false);
    assert.deepEqual(session.messages[1].content.map(({ type }) => type), ["text", "thinking", "tool", "tool", "text"]);
    assert.equal(session.messages[1].content[2].toolCall.status, "completed");
    assert.equal(session.messages[1].content[3].toolCall.name, "skill");

    const stored = JSON.parse(await readFile(join(root, "sessions", "session-1.json"), "utf8"));
    assert.deepEqual(stored.modelMessages.slice(1), responseMessages);
    assert.equal(stored.uiMessages[1].content[3].toolCall.name, "skill");

    const restoredSession = createSession();
    const restoredRuntime = createRuntime({
        aiSdkStoragePath: root,
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        toolRegistry,
        notifier: createNotifier(),
        streamTextImpl,
        createModel: () => ({ modelId: "test-model" }),
    });
    await restoredRuntime.restoreSession(restoredSession);
    assert.deepEqual(restoredSession.messages, session.messages);
});

for (const progressText of ["", "正在调整视域。"]) {
    test(`AI SDK runtime keeps tool history without a final answer (progress=${Boolean(progressText)})`, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "msinsight-ai-sdk-no-answer-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const notifier = createNotifier();
        const input = { command: "Timeline.zoom", args: { direction: "in" } };
        const output = { viewport: { start: 0, end: 600000000, duration: 600000000 } };
        const responseMessages = [
            { role: "assistant", content: [{ type: "tool-call", toolCallId: "zoom-1", toolName: "msinsight", input }] },
            { role: "tool", content: [{ type: "tool-result", toolCallId: "zoom-1", toolName: "msinsight", output: { type: "json", value: output } }] },
        ];
        const runtime = createRuntime({
            aiSdkStoragePath: root,
            modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
            toolRegistry: { list: () => [], execute: async () => undefined },
            notifier,
            createModel: () => ({ modelId: "test-model" }),
            streamTextImpl: () => ({
                fullStream: asAsyncStream(async function* () {
                    if (progressText) yield { type: "text-delta", text: progressText };
                    yield { type: "tool-call", toolCallId: "zoom-1", toolName: "msinsight", input };
                    yield { type: "tool-result", toolCallId: "zoom-1", toolName: "msinsight", input, output };
                    yield { type: "finish", finishReason: "tool-calls", totalUsage: {} };
                }),
                response: Promise.resolve({ messages: responseMessages }),
            }),
        });
        const session = createSession();

        assert.deepEqual(await runtime.runPrompt({
            session, sessionId: session.sessionId, userText: "放大到500ms", controller: new AbortController(),
        }), { ok: true });

        const stored = JSON.parse(await readFile(join(root, "sessions", session.sessionId + ".json"), "utf8"));
        assert.deepEqual(stored.modelMessages.slice(1, 3), responseMessages);
        const summary = stored.modelMessages.at(-1).content;
        assert.match(summary, /无法确认任务已完成/);
        assert.equal(stored.uiMessages[0].content[0].text, "放大到500ms");
        const toolBlock = stored.uiMessages[1].content.find((block) => block.type === "tool");
        assert.equal(toolBlock.toolCall.status, "completed");
        assert.equal(stored.uiMessages[1].content.at(-1).text, summary);
        assert.ok(notifier.updates.some((update) => update.type === "text" && update.text === summary));
        assert.equal(responseMessages.length, 2);
    });
}

test("AI SDK runtime persists interrupted model history with a hidden neutral marker", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "msinsight-ai-sdk-cancel-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const notifier = createNotifier();
    const controller = new AbortController();
    const runtime = createRuntime({
        aiSdkStoragePath: root,
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        toolRegistry: { list: () => [], execute: async () => undefined },
        notifier,
        createModel: () => ({ modelId: "test-model" }),
        streamTextImpl: () => ({
            fullStream: asAsyncStream(async function* () {
                yield { type: "text-delta", id: "text-1", text: "partial" };
                controller.abort();
                yield { type: "abort", reason: "cancelled" };
            }),
            response: Promise.resolve({ messages: [] }),
        }),
    });
    const session = createSession();

    assert.deepEqual(await runtime.runPrompt({
        session,
        sessionId: session.sessionId,
        userText: "Hidden assistant preset\ncancel me",
        visibleUserText: "cancel me",
        controller,
    }), { ok: false, reason: "AI SDK runtime was cancelled" });

    const stored = JSON.parse(await readFile(join(root, "sessions", "session-1.json"), "utf8"));
    assert.match(stored.modelMessages[0].content, /Hidden assistant preset\ncancel me/);
    assert.equal(stored.modelMessages[1].content[0].text, "partial");
    assert.equal(stored.modelMessages[2].role, "user");
    assert.match(stored.modelMessages[2].content, /\[Request interrupted\]/);
    assert.doesNotMatch(JSON.stringify(stored.uiMessages), /\[Request interrupted(?: by user)?\]/);
    assert.doesNotMatch(JSON.stringify(notifier.updates), /\[Request interrupted(?: by user)?\]/);
    assert.equal(stored.uiMessages[0].content[0].text, "cancel me");
    assert.equal(stored.uiMessages[1].content[0].text, "partial");
});

test("cancel then restore and continue retains raw completed tools, reconciles pending tools, and hides user interruption", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-cancel-tools-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const notifier = createNotifier();
    const controller = new AbortController();
    const output = { data: "x".repeat(20000) };
    let turn = 0;
    let continuedMessages;
    const runtime = createRuntime({
        aiSdkStoragePath: root, notifier, toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        createModel: () => ({}),
        streamTextImpl: (options) => {
            turn += 1;
            if (turn > 1) {
                continuedMessages = options.messages;
                return {
                    fullStream: asAsyncStream(async function* () { yield { type: "text-delta", text: "continued" }; }),
                    response: Promise.resolve({ messages: [{ role: "assistant", content: "continued" }] }),
                };
            }
            return {
                fullStream: asAsyncStream(async function* () {
                    yield { type: "start-step" };
                    yield { type: "text-delta", text: "before" };
                    yield { type: "tool-call", toolCallId: "done", toolName: "msinsight", input: { command: "observe" } };
                    yield { type: "tool-result", toolCallId: "done", toolName: "msinsight", output };
                    yield { type: "finish-step" };
                    yield { type: "start-step" };
                    yield { type: "text-delta", text: "partial" };
                    yield { type: "tool-call", toolCallId: "pending", toolName: "msinsight", input: { command: "zoom" } };
                    controller.abort(Object.assign(new Error("User cancelled"), { code: "USER_CANCEL" }));
                    // A stream may close silently on abort, without an abort event.
                }),
                response: Promise.resolve({ messages: [] }),
            };
        },
    });
    const session = createSession();
    assert.equal((await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "do it", controller })).ok, false);
    const history = session.runtimeSession.modelMessages;
    assert.deepEqual(history.map((message) => message.role), ["user", "assistant", "tool", "assistant", "tool", "user"]);
    assert.deepEqual(history[2].content[0].output, { type: "json", value: output });
    assert.equal(history[4].content[0].output.type, "error-text");
    assert.match(history[4].content[0].output.value, /Side effects may have occurred/);
    assert.match(history.at(-1).content, /\[Request interrupted by user\]/);
    assert.doesNotMatch(JSON.stringify(session.messages), /\[Request interrupted by user\]/);
    assert.doesNotMatch(JSON.stringify(notifier.updates), /\[Request interrupted by user\]/);
    const restored = createSession();
    await runtime.restoreSession(restored);
    assert.deepEqual(restored.runtimeSession.modelMessages, history);
    assert.deepEqual(restored.messages, session.messages);
    assert.equal((await runtime.runPrompt({ session: restored, sessionId: restored.sessionId, userText: "continue", controller: new AbortController() })).ok, true);
    assert.deepEqual(continuedMessages.slice(0, -1), history);
});

test("cancellation drains a queued tool result without committing successful history twice", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-cancel-response-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const controller = new AbortController();
    const runtime = createRuntime({
        aiSdkStoragePath: root, notifier: createNotifier(), toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        createModel: () => ({}),
        streamTextImpl: () => ({
            fullStream: asAsyncStream(async function* () {
                yield { type: "tool-call", toolCallId: "done", toolName: "msinsight", input: {} };
                controller.abort(Object.assign(new Error("User cancelled"), { code: "USER_CANCEL" }));
                yield { type: "tool-result", toolCallId: "done", toolName: "msinsight", output: "completed before abort" };
            }),
            response: Promise.resolve({ messages: [{ role: "assistant", content: "not committed" }] }),
        }),
    });
    const session = createSession();
    await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "question", controller });
    const history = session.runtimeSession.modelMessages;
    assert.deepEqual(history.map(({ role }) => role), ["user", "assistant", "tool", "user"]);
    assert.deepEqual(history[2].content[0].output, { type: "text", value: "completed before abort" });
    assert.equal(session.messages.length, 2);
    assert.doesNotMatch(JSON.stringify(history), /not committed/);
});

test("ordinary stream errors do not record a user interruption", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-stream-error-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const runtime = createRuntime({
        aiSdkStoragePath: root, notifier: createNotifier(), toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        createModel: () => ({}),
        streamTextImpl: () => ({ fullStream: asAsyncStream(async function* () {
            yield { type: "text-delta", text: "partial" };
            throw new Error("network failure");
        }) }),
    });
    const session = createSession();
    const result = await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "question", controller: new AbortController() });
    assert.match(result.reason, /network failure/);
    assert.equal(session.runtimeSession.modelMessages.at(-1).content, "partial");
    assert.equal(session.messages.at(-1).content[0].text, "partial");
    assert.doesNotMatch(JSON.stringify(session.runtimeSession.modelMessages), /\[Request interrupted/);
});

test("each turn uses the session model and retains independent histories and shared env", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-model-isolation-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const env = Object.freeze({ MSINSIGHT_NATIVE_MODEL: "model-a", MSINSIGHT_NATIVE_API_KEY: "shared-key", MSINSIGHT_NATIVE_BASE_URL: "https://example.invalid" });
    const created = [];
    const turns = [];
    const runtime = createRuntime({
        env, aiSdkStoragePath: root, notifier: createNotifier(), toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "model-a", models: [{ id: "model-a", name: "A" }, { id: "model-b", name: "B" }] },
        createModel: (turnEnv) => { created.push(turnEnv); return { modelId: turnEnv.MSINSIGHT_NATIVE_MODEL }; },
        streamTextImpl: (options) => {
            turns.push(options);
            return { fullStream: asAsyncStream(async function* () { yield { type: "text-delta", text: "answer" }; }), response: Promise.resolve({ messages: [{ role: "assistant", content: "answer" }] }) };
        },
    });
    const a = { ...createSession(), sessionId: "a", modelId: "model-a" };
    const b = { ...createSession(), sessionId: "b", modelId: "model-b" };
    const run = (session) => runtime.runPrompt({ session, sessionId: session.sessionId, userText: "question", controller: new AbortController() });
    assert.equal((await run(a)).ok, true);
    assert.equal((await run(b)).ok, true);
    a.modelId = "model-b";
    assert.equal((await run(a)).ok, true);
    assert.deepEqual(turns.map(({ model }) => model.modelId), ["model-a", "model-b", "model-b"]);
    assert.deepEqual(turns.map(({ messages }) => messages.length), [1, 1, 3]);
    assert.equal(b.messages.length, 2);
    assert.equal(env.MSINSIGHT_NATIVE_MODEL, "model-a");
    assert.ok(created.every((copy) => copy !== env && copy.MSINSIGHT_NATIVE_API_KEY === "shared-key"));
    a.modelId = "removed";
    assert.match((await run(a)).reason, /Model is unavailable: removed/);
    assert.equal(created.length, 3);
});

test("rate-limited replies persist only visible user text", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-preset-rate-limit-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    t.mock.method(globalThis, "fetch", async () => new Response("rate limited", { status: 429 }));
    let modelFetch;
    const runtime = createRuntime({
        aiSdkStoragePath: root,
        notifier: createNotifier(), toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        createModel: (_, fetch) => { modelFetch = fetch; return {}; },
        streamTextImpl: () => ({
            fullStream: asAsyncStream(async function* () {
                await modelFetch("https://example.invalid");
                throw new Error("rate limited");
            }),
        }),
    });
    const session = createSession();
    assert.deepEqual(await runtime.runPrompt({
        session, sessionId: session.sessionId,
        userText: "Hidden preset\nVisible request", visibleUserText: "Visible request",
        controller: new AbortController(),
    }), { ok: false, reason: "AI SDK runtime failed: rate limited" });
    const restoredSession = createSession();
    await runtime.restoreSession(restoredSession);
    assert.equal(restoredSession.messages[0].content[0].text, "Visible request");
});

for (const failure of ["length", "disk", undefined]) {
    test(`summary ${failure ?? "commit"} records checkpoint outcome without changing raw history`, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "native-compaction-failure-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const raw = Array.from({ length: 5 }, () => [
            { role: "user", content: "question" }, { role: "assistant", content: "x".repeat(3000) },
        ]).flat();
        const session = { ...createSession(), runtimeSession: { kind: "ai-sdk", modelMessages: raw, uiMessages: [] } };
        const notifier = createNotifier();
        const runtime = createRuntime({
            env: { MSINSIGHT_NATIVE_MODEL: "test", MSINSIGHT_NATIVE_COMPACTION_INPUT_BUDGET: "10000", MSINSIGHT_NATIVE_COMPACTION_THRESHOLD: "35" },
            createContextTrace: createNativeContextTrace,
            aiSdkStoragePath: root, notifier, toolRegistry: { list: () => [] }, createModel: () => ({}),
            streamTextImpl: (options) => {
                if (options.system.startsWith("Summarize the supplied")) return {
                    fullStream: asAsyncStream(async function* () {
                        if (failure === "disk") await writeFile(join(root, "sessions"), "not a directory");
                        yield { type: "text-delta", text: "short" };
                    }),
                    finishReason: Promise.resolve(failure === "length" ? "length" : "stop"),
                };
                return { fullStream: asAsyncStream(async function* () {
                    await options.prepareStep({ stepNumber: 0, messages: options.messages });
                    yield { type: "text-delta", text: "answer" };
                }), response: Promise.resolve({ messages: [{ role: "assistant", content: "answer" }] }) };
            },
        });
        await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "continue", controller: new AbortController() });
        // A rejected summary must never advance the checkpoint or leak its text into UI history.
        assert.equal(Boolean(session.runtimeSession.compaction), !failure);
        const results = notifier.updates.filter(u => u.kind === "native_compaction_result");
        assert.deepEqual(results.map(u => u.detail.outcome), [failure ? "failed" : "committed"]);
        assert.ok(results[0].detail.coveredMessages > 0);
        const prepared = notifier.updates.find(u => u.kind === "native_context_prepared");
        assert.equal(prepared.detail.summarizedMessages, failure ? 0 : results[0].detail.coveredMessages);
        assert.deepEqual(session.runtimeSession.modelMessages.slice(0, 10), raw.slice(0, 10));
        assert.doesNotMatch(JSON.stringify(session.messages), /short/);
    });
}

test("an oversized current turn stops with an actionable budget message and no model request", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "native-context-hard-budget-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    let modelRequests = 0;
    const runtime = createRuntime({
        env: { MSINSIGHT_NATIVE_COMPACTION_INPUT_BUDGET: "1500" },
        aiSdkStoragePath: root,
        notifier: createNotifier(),
        toolRegistry: { list: () => [] },
        modelCatalog: { defaultModelId: "test-model", models: [{ id: "test-model", name: "Test" }] },
        createModel: () => ({}),
        streamTextImpl: (options) => ({
            fullStream: asAsyncStream(async function* () {
                await options.prepareStep({ stepNumber: 0, messages: options.messages });
                modelRequests += 1;
            }),
            response: Promise.resolve({ messages: [] }),
        }),
    });
    const session = createSession();
    const result = await runtime.runPrompt({ session, sessionId: session.sessionId, userText: "x".repeat(30000), controller: new AbortController() });
    assert.equal(result.ok, false);
    // The message must state the amount, the fixed overhead, the cause and the fix.
    assert.match(result.reason, /上下文超出预算（\d+ \/ 1500/);
    assert.match(result.reason, /工具定义/);
    assert.match(result.reason, /没有可压缩的历史/);
    assert.match(result.reason, /切换到 1M 上下文预算/);
    assert.equal(modelRequests, 0);
    assert.equal(session.runtimeSession.compaction, undefined);
});

test("AI SDK requests trim legacy API key and address padding and block embedded whitespace", async () => {
    const env = {
        MSINSIGHT_NATIVE_PROVIDER: "openai-compatible",
        MSINSIGHT_NATIVE_API_KEY: " \ttest-key\n",
        MSINSIGHT_NATIVE_BASE_URL: " https://example.invalid/v1  ",
        MSINSIGHT_NATIVE_MODEL: "test-model",
    };
    const requests = [];
    const fetch = async (url, options) => {
        requests.push({ url: String(url), authorization: new Headers(options.headers).get("authorization") });
        return Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
    };
    const model = createAiSdkModel(env, fetch);
    await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }] });
    assert.deepEqual(requests, [{ url: "https://example.invalid/v1/chat/completions", authorization: "Bearer test-key" }]);
    assert.equal(createAiSdkModel({ ...env, MSINSIGHT_NATIVE_API_KEY: "test key" }, fetch), undefined);
    assert.equal(createAiSdkModel({ ...env, MSINSIGHT_NATIVE_BASE_URL: "https://example.invalid/v 1" }, fetch), undefined);
});

test("AI SDK runtime reports unsupported providers before making a request", () => {
    assert.throws(() => createAiSdkModel({
        MSINSIGHT_NATIVE_PROVIDER: "custom-provider",
        MSINSIGHT_NATIVE_API_KEY: "test-key",
        MSINSIGHT_NATIVE_MODEL: "test-model",
    }, globalThis.fetch), /unsupported_provider:custom-provider/);
    assert.equal(createAiSdkModel({ MSINSIGHT_NATIVE_PROVIDER: "openai" }, globalThis.fetch), undefined);
});

/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { filterHistoryMessages, filterHistoryText, hasAgentTitle } from "../../services/historyContentFilter.mjs";
import { createSessionService } from "../../services/sessionService.mjs";
import { createChatService, createPromptContent } from "../../services/chatService.mjs";
import { createRuntimeState } from "../../state/runtimeState.mjs";

const preset = "Private one-shot instructions";
const presetText = `<context ref="insight-assistant-preset://project"/>\n${preset}`;
const hiddenText = '<context ref="insight-hidden-context://project"/>\n'
    + JSON.stringify({ contextPolicy: "replace_previous_hidden_context", data: { text: 'escaped " and } {', nested: { value: true } } });

const projectUri = 'insight-hidden-context://project';
const presetUri = 'insight-assistant-preset://project';
const wrapped = (uri, body) => `\n<context ref="${uri}">\n${body}\n</context>`;

test('resource links match their bodies once regardless of ordering, fragment IDs or images', () => {
    const presetBlock = wrapped(presetUri, presetText);
    const projectBlock = wrapped(projectUri, hiddenText);
    const selection = '<context ref="insight-selection://project">{"data":123}</context>\n';
    const question = `Explain ${projectUri} and [${presetUri}]`;
    const image = { id: 'image', type: 'image', mimeType: 'image/png', data: 'AA==' };
    const layouts = [
        [presetUri + presetBlock, projectUri + projectBlock, question],
        [presetUri + presetBlock, projectUri + projectBlock, selection, question],
        [presetUri, projectUri, question, projectBlock, presetBlock],
        [projectUri, question, projectBlock, presetUri + presetBlock],
        [presetUri, presetText, projectUri, hiddenText, question],
        [`[${presetUri}]` + presetBlock, `[${projectUri}]` + projectBlock, question],
        [`[@preset](${presetUri})` + presetBlock, `[@project](${projectUri})` + projectBlock, question],
        [`[@preset](${presetUri})\n${preset}\n`, `[@project](${projectUri})\n{"project":"Private"}\n`, question],
        [`[${projectUri}]\n`, question, projectBlock],
        [`[${presetUri}]\n[${projectUri}]\n`, question, projectBlock, presetBlock],
        [question, `\r\n${projectUri}`, projectBlock],
        [question, `\n  [${projectUri}]  `, projectBlock],
        [question, `\n${projectUri}`, projectBlock.trimStart()],
        [question, `\n[@project](${projectUri})`, projectBlock],
        [presetUri + presetBlock, projectUri + projectBlock, projectUri + projectBlock, question],
    ];
    for (const parts of layouts) {
        const raw = parts.join('');
        assert.equal(filterHistoryText(raw, [preset]), question);
        for (let split = 1; split < raw.length; split++) {
            const content = [{ id: 'a', type: 'text', text: raw.slice(0, split) }, image,
                { id: 'b', type: 'text', text: raw.slice(split) }];
            const [message] = filterHistoryMessages([{ role: 'user', content }], [preset]);
            assert.equal(message.content.map(block => block.text).join(''), question);
            assert.deepEqual(message.content.filter(block => block.type === 'image'), [image]);
        }
    }
});

test('a URI mentioned in prose is not a resource link even before a matching body', () => {
    const body = `<context ref="${projectUri}">{"project":"Private"}</context>`;
    for (const reference of [projectUri, `[${projectUri}]`, `[project](${projectUri})`]) {
        const question = `What is ${reference}`;
        assert.equal(filterHistoryText(question + body), question);
        const explanation = `${reference} is a URI`;
        assert.equal(filterHistoryText(explanation), explanation);
        assert.equal(filterHistoryText(`${explanation}\n${projectUri}\n${body}`), explanation);
    }
});

test('leading resource links pair with bracketed and bare legacy headers across text blocks', () => {
    const question = { id: 'q', type: 'text', text: 'Question' };
    for (const [link, header] of [[projectUri, `[${projectUri}]`], [`[x](${projectUri})`, projectUri]]) {
        const content = [
            { id: 'link', type: 'text', text: `${link}\n` },
            { id: 'body', type: 'text', text: `${header}\n{"a":1}\n` },
            question,
        ];
        assert.equal(filterHistoryText(content.map(block => block.text).join('')), question.text);
        assert.deepEqual(filterHistoryMessages([{ role: 'user', content }])[0].content, [question]);
    }
    assert.equal(filterHistoryText(`${presetUri}\n[${projectUri}]\n{"a":1}\nQuestion`), `${presetUri}\n\nQuestion`);
});

test('resource previews, folded titles and truncated agent updates never become user-facing titles', () => {
    const preview = presetUri + wrapped(presetUri, presetText) + projectUri + wrapped(projectUri, hiddenText) + 'Question';
    const folded = preview.replace(/\s+/g, ' ');
    for (const title of [preview, folded, folded.slice(0, 80), presetUri + projectUri, hiddenText, `[${projectUri}]\n{}`, `[@project](${projectUri})`]) {
        assert.equal(hasAgentTitle(title, 's'), false);
    }
    for (const title of [`Discuss ${projectUri}`, `${projectUri} is a URI`, 'User title']) {
        assert.equal(hasAgentTitle(title, 's'), true);
    }
});

test('folded configured presets stay out of agent titles even when truncated', async () => {
    const file = new URL('../../../prompts/slow-card-analysis-assistant.md', import.meta.url);
    const prompt = (await readFile(file, 'utf8')).replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();
    for (const header of [presetUri, `[${presetUri}]`, `[@preset](${presetUri})`]) {
        const folded = `${header} ${prompt}`.replace(/\s+/gu, ' ');
        for (const preview of [folded.slice(0, 80), `${folded.slice(0, 72)}...`, `${header} ${preset} Question`]) {
            assert.equal(hasAgentTitle(preview, 's', [prompt, preset]), false);
        }
        assert.equal(hasAgentTitle(`${header} is a URI`, 's', [prompt, preset]), true);
    }
});

const checkSessionReplay = async (parts, title) => {
    const state = createRuntimeState();
    state.activeAgentName = 'any-agent';
    state.agentCapabilities = { loadSession: true, session: { list: true } };
    const eventBus = { broadcast() {} };
    let chat;
    const sessionService = createSessionService({
        state, eventBus, config: { slowCardAnalysisPrompt: preset }, acpClient: { async request(method, { sessionId }) {
            if (method === 'session/list') return { sessions: [{ sessionId: 's', title }] };
            assert.equal(method, 'session/load');
            const emit = update => chat.handleAcpNotification({ method: 'session/update', params: { sessionId, update } });
            emit({ sessionUpdate: 'session_info_update', title: title.replace(/\s+/g, ' ') });
            assert.equal(state.localTitles.has(sessionId), false);
            for (const text of parts) {
                emit({ sessionUpdate: 'user_message_chunk', messageId: 'u', content: { type: 'text', text } });
            }
            return {};
        } },
    });
    chat = createChatService({ state, eventBus, sessionService, slowCardAnalysisPrompt: preset });
    const [listed] = await sessionService.listSessions();
    assert.equal(listed.title, undefined);
    const result = await sessionService.loadSessionById('s');
    assert.equal(result.ok, true);
    assert.equal(result.messages[0].content[0].text, 'Question');
    assert.equal((await sessionService.listSessions())[0].title, 'Question');
    const exported = await sessionService.exportSessionById('s');
    assert.equal(exported.session.title, 'Question');
    assert.doesNotMatch(exported.markdown, /insight-|<context|Private/);
    assert.doesNotMatch(exported.filename, /hidden-context|assistant-preset|Private/);
};

test('session list, title updates, replay and export share the same resource filtering', async () => {
    const prompt = createPromptContent('Question', [], { project: 'Private' }, preset);
    const parts = prompt.map(({ resource, text }) => resource ? resource.uri + wrapped(resource.uri, resource.text) : text);
    await checkSessionReplay(parts, parts.join(''));
});

test('folded presets and Markdown resources are excluded from session titles and exports', async () => {
    const parts = [`[@preset](${presetUri})\n${preset}\n`, `[@project](${projectUri})\n{"project":"Private"}\n`, 'Question'];
    await checkSessionReplay(parts, `[${presetUri}] ${preset}`);
});

test('links before or after the question never enter the recovered title or export filename', async () => {
    const body = wrapped(projectUri, '{"project":"Private"}');
    for (const parts of [[`[${projectUri}]\n`, 'Question', body], ['Question', `\n${projectUri}`, body]]) {
        await checkSessionReplay(parts, parts.join('').replace(/\s+/gu, ' ').slice(0, 80));
    }
});

test('Claude replay pairs leading URIs with trailing resources across fragments and images', () => {
    const question = { id: 'q', type: 'text', text: `What does ${projectUri} mean?` };
    const image = { id: 'i', type: 'image', mimeType: 'image/png', data: 'AA==' };
    const content = [
        { id: '1', type: 'text', text: presetUri + projectUri.slice(0, 6) },
        { id: '2', type: 'text', text: projectUri.slice(6) }, question, image,
        wrapped(presetUri, presetText), wrapped(projectUri, hiddenText),
    ];
    assert.deepEqual(filterHistoryMessages([{ role: 'user', content }])[0].content, [question, image]);
    const raw = projectUri + projectUri + wrapped(projectUri, hiddenText);
    assert.equal(filterHistoryText(raw), projectUri);
    assert.equal(filterHistoryText(`${presetUri}\n${projectUri}\nQuestion${wrapped(presetUri, presetText)}${wrapped(projectUri, hiddenText)}`), 'Question');
    assert.equal(filterHistoryMessages([{ role: 'user', content: raw }])[0].content[0].text, projectUri);
    assert.equal(filterHistoryMessages([{ role: 'user', content: projectUri }])[0].content[0].text, projectUri);
    assert.equal(filterHistoryText(`[${projectUri}]\n${hiddenText}\nQuestion`), 'Question');
});

test('a resource-only ACP title is replaced from the replayed question without overriding saved titles', async () => {
    const state = createRuntimeState();
    state.activeAgentName = 'agent';
    state.agentCapabilities = { loadSession: true, session: { list: true } };
    const eventBus = { broadcast() {} };
    let chat;
    const sessionService = createSessionService({
        state, eventBus, config: {}, titleStore: { resolve: (_, id) => id === 'renamed' ? 'Saved' : undefined },
        acpClient: { async request(method, { sessionId }) {
            if (method === 'session/list') return { sessions: [
                { sessionId: 'old', title: projectUri }, { sessionId: 'renamed', title: presetUri },
                { sessionId: 'normal', title: `Discuss ${projectUri}` },
            ] };
            assert.equal(method, 'session/load');
            const update = { sessionUpdate: 'user_message_chunk', content: [projectUri, 'Question', wrapped(projectUri, hiddenText)] };
            chat.handleAcpNotification({ method: 'session/update', params: { sessionId, update } });
            return {};
        } },
    });
    chat = createChatService({ state, eventBus, sessionService });
    const titles = async () => (await sessionService.listSessions()).map(session => session.title);
    assert.deepEqual(await titles(), [undefined, 'Saved', `Discuss ${projectUri}`]);
    const result = await sessionService.loadSessionById('old');
    assert.equal(result.title, 'Question');
    assert.equal(result.messages[0].content[0].text, 'Question');
    await sessionService.loadSessionById('renamed');
    assert.deepEqual(await titles(), ['Question', 'Saved', `Discuss ${projectUri}`]);
});

test("filters all Host resource types without mutating their input", () => {
    const input = [{ role: "user", content: [
        ...["assistant-preset", "system-prompt", "hidden-context"].map((kind) => ({
            type: "resource", resource: { uri: `insight-${kind}://project`, text: "private" },
        })),
        { type: "resource_link", uri: projectUri, name: "Project" },
        { type: "text", text: "visible" },
    ] }];
    const original = structuredClone(input);
    assert.deepEqual(filterHistoryMessages(input)[0].content, [{ type: "text", text: "visible" }]);
    assert.deepEqual(input, original);
});

test("known preset and hidden JSON can share a replay message with visible user input", () => {
    assert.equal(filterHistoryText(`${presetText}\n${hiddenText}\nAnalyze rank 3`, [preset]), "Analyze rank 3");
    assert.equal(filterHistoryText(`${hiddenText}\nCompare rank 0`), "Compare rank 0");
});

test("paired context tags preserve surrounding visible text even after a long prefix", () => {
    const prefix = "Visible explanation. ".repeat(30);
    assert.equal(filterHistoryText(`${prefix}<context ref="insight-assistant-preset://project">private</context>done`), `${prefix}done`);
});

test("plain URI references later in normal text are not removed", () => {
    const text = `${"Visible text. ".repeat(30)}insight-assistant-preset://project is a URI`;
    assert.equal(filterHistoryText(text), text);
    assert.equal(filterHistoryText(`${"Visible text. ".repeat(30)}[insight-assistant-preset://project] is a URI`), `${"Visible text. ".repeat(30)}[insight-assistant-preset://project] is a URI`);
    assert.equal(filterHistoryText("normal text"), "normal text");
});

test("legacy and unknown unbounded hidden bodies are excluded rather than guessed", () => {
    for (const ref of ["assistant-preset", "system-prompt", "hidden-context"]) {
        assert.equal(filterHistoryText(`[insight-${ref}://project]\nprivate body`), "");
        assert.equal(filterHistoryText(`[@resource](insight-${ref}://project)\nprivate body`), "");
        assert.equal(filterHistoryText(`<context ref="insight-${ref}://project"/>\nprivate body`), "");
    }
});

test("every split position in the marker and body is filtered before publication", () => {
    for (const text of [presetText, hiddenText]) {
        for (let split = 1; split < text.length; split++) {
            const input = [{ role: "user", content: [text.slice(0, split), text.slice(split)] }];
            assert.deepEqual(filterHistoryMessages(input, [preset]), []);
        }
    }
});

test("different block IDs do not expose a split hidden marker or payload", () => {
    for (const type of ["text", "thinking"]) {
        for (const text of [presetText, hiddenText, '<context ref="insight-system-prompt://project">private</context>']) {
            for (let split = 1; split < text.length; split++) {
                const input = [{ role: "user", content: [
                    { id: "first", type, text: text.slice(0, split) },
                    { id: "second", type, text: text.slice(split) },
                    { id: "visible", type, text: "\nQuestion" },
                ] }];
                const original = structuredClone(input);
                assert.deepEqual(filterHistoryMessages(input, [preset])[0].content, [{ id: "visible", type, text: "Question" }]);
                assert.deepEqual(input, original);
            }
        }
    }
});

test("visible block identities survive filtering, and unbounded hidden tails cannot escape by changing IDs", () => {
    const visible = [{ id: "a", type: "text", text: "First" }, { id: "b", type: "text", text: "Second" }];
    assert.deepEqual(filterHistoryMessages([{ role: "user", content: visible }])[0].content, visible);
    assert.deepEqual(filterHistoryMessages([{ role: "user", content: [
        { id: "a", type: "text", text: '<context ref="insight-assistant-preset://project"/>\nUnknown' },
        { id: "b", type: "text", text: " hidden tail" },
    ] }]), []);
    assert.equal(filterHistoryMessages([{ role: "user", content: [{ type: "text" }, { type: "text", text: "Visible" }] }])[0].content[0].text, "Visible");
});

test("preserves independent messages, images, external resources, thinking, tools and empty messages", () => {
    const input = [
        { role: "user", content: [{ type: "text", text: presetText }] },
        { role: "user", content: [{ id: "visible", type: "text", text: "question" }, { type: "image", data: "a", mimeType: "image/png" }] },
        { role: "assistant", content: [{ type: "thinking", text: "reason" }, { type: "tool", toolCall: { toolCallId: "t", output: "private-looking tool output" } }, { type: "text", text: "answer" }] },
        { role: "user", content: [{ type: "resource", resource: { uri: "file:///data", text: "resource body" } }] },
        { role: "assistant", content: [] },
    ];
    assert.deepEqual(filterHistoryMessages(input, [preset]), input.slice(1));
    assert.deepEqual(filterHistoryMessages([{ role: "user", content: "Visible string" }])[0].content, [{ type: "text", text: "Visible string" }]);
});

for (const refreshConfigOnly of [false, true]) {
    test(`real session/load filters fragmented history without broadcasting hidden content: configOnly=${refreshConfigOnly}`, async () => {
        const state = createRuntimeState();
        state.agentCapabilities = { loadSession: true };
        const events = [];
        const eventBus = { broadcast: (event) => events.push(structuredClone(event)) };
        let chatService;
        const sessionService = createSessionService({
            state, eventBus, config: { cwd: "/test", slowCardAnalysisPrompt: preset },
            acpClient: { async request(method, { sessionId }) {
                assert.equal(method, "session/load");
                for (const text of [presetText.slice(0, 20), presetText.slice(20), hiddenText.slice(0, 45), hiddenText.slice(45), "\nAnalyze rank 3"]) {
                    chatService.handleAcpNotification({ method: "session/update", params: {
                        sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
                    } });
                }
                chatService.handleAcpNotification({ method: "session/update", params: {
                    sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer" } },
                } });
                assert.equal(events.some((event) => event.type.startsWith("message_")), false);
                assert.equal((await sessionService.exportSessionById(sessionId)).error, "session_busy");
                return { configOptions: [] };
            } },
        });
        chatService = createChatService({ state, eventBus, sessionService, slowCardAnalysisPrompt: preset });
        const result = await sessionService.loadSessionById("s", { refreshConfigOnly });
        assert.equal(result.ok, true);
        assert.deepEqual(result.messages.map((message) => message.content.map((block) => block.text).join("")), ["Analyze rank 3", "answer"]);
        assert.equal(state.sessionContexts.get("s").collectingHistory, false);
    });
}

test("failed replay publishes no partial hidden history and clears collection state", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    const events = [];
    let context;
    const service = createSessionService({
        state, config: {}, eventBus: { broadcast: (event) => events.push(event) },
        acpClient: { async request() {
            context = state.sessionContexts.get("s");
            context.messages.push({ role: "user", content: [{ type: "text", text: presetText }] });
            throw new Error("load failed");
        } },
    });
    assert.equal((await service.loadSessionById("s")).error, "session_load_failed");
    assert.deepEqual(context.messages, []);
    assert.equal(context.collectingHistory, false);
    assert.deepEqual(events, []);
});

test("overlapping loads cannot reset history or clear the active collection flag", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    let finish;
    let requests = 0;
    const service = createSessionService({
        state, config: {}, eventBus: { broadcast() {} },
        acpClient: { async request() {
            requests++;
            await new Promise((resolve) => { finish = resolve; });
            return {};
        } },
    });
    const first = service.loadSessionById("s");
    const context = state.sessionContexts.get("s");
    context.messages.push({ role: "user", content: [{ type: "text", text: "Question" }] });
    try {
        assert.equal((await service.loadSessionById("s", { refreshConfigOnly: true })).error, "session_busy");
        assert.equal(requests, 1);
        assert.equal(context.collectingHistory, true);
        assert.equal(context.messages.length, 1);
        assert.equal((await service.exportSessionById("s")).error, "session_busy");
    } finally {
        finish();
        await first;
    }
    assert.equal(context.collectingHistory, false);
    assert.equal(context.messages[0].content[0].text, "Question");
});

test("explicit replay message boundaries protect the next user input and normal streaming remains immediate", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    const events = [];
    const eventBus = { broadcast: (event) => events.push(structuredClone(event)) };
    let chatService;
    const send = (messageId, id, text) => chatService.handleAcpNotification({ method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "user_message_chunk", messageId, content: { id, type: "text", text } },
    } });
    const sessionService = createSessionService({
        state, eventBus, config: {}, acpClient: { async request() {
            send("private", "hidden", '<context ref="insight-assistant-preset://project"/>\nOld unknown instructions');
            send("base", "hidden", '<context ref="insight-system-prompt://project"/>\nOld base rules');
            send("question", "visible", "Question");
            return {};
        } },
    });
    chatService = createChatService({ state, eventBus, sessionService });
    const result = await sessionService.loadSessionById("s");
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].id, "question");
    assert.equal(result.messages[0].content[0].text, "Question");
    state.sessionContexts.get("s").pendingPrompt = true;
    chatService.handleAcpNotification({ method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Live answer" } },
    } });
    assert.ok(events.some((event) => event.type === "message_content_added" && event.block.text === "Live answer"));
});

test("replay tool without message ID and following identified answer share one assistant message", async () => {
    const state = createRuntimeState();
    state.agentCapabilities = { loadSession: true };
    const events = [];
    const eventBus = { broadcast: (event) => events.push(structuredClone(event)) };
    let chatService;
    const sessionService = createSessionService({
        state, eventBus, config: {}, acpClient: { async request() {
            for (const update of [
                { sessionUpdate: "tool_call", toolCallId: "call", title: "Tool", status: "in_progress" },
                { sessionUpdate: "agent_message_chunk", messageId: "answer", content: { type: "text", text: "Result" } },
                { sessionUpdate: "tool_call_update", toolCallId: "call", status: "completed" },
            ]) {
                chatService.handleAcpNotification({ method: "session/update", params: { sessionId: "s", update } });
            }
            return {};
        } },
    });
    chatService = createChatService({ state, eventBus, sessionService });
    const result = await sessionService.loadSessionById("s");
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].id, "answer");
    assert.deepEqual(result.messages[0].content.map((block) => block.type), ["tool", "text"]);
    assert.equal(result.messages[0].content[0].toolCall.status, "completed");
    assert.equal(events.some((event) => event.type.startsWith("message_")), false);
});

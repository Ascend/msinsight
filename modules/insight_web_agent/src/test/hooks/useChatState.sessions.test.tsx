/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import React from 'react';
import * as testingLibrary from '@testing-library/react';
import * as api from '../../api';
import type { SelectionContext } from '@insight/lib/selection/types';
import { selectionSource } from '@insight/lib/selection/selection';
import { SelectionBridge } from '../../bridge/selectionBridge';
import { ChatStateProvider, useChatState } from '../../hooks/useChatState';
import type { AgentConfigSnapshot, ChatMessage, ConfigOption, MessageContentBlock, ServerEvent } from '../../types';
import { requestFrontendCommand } from '../../bridge/frontendAgentCommandTransport';
import { message } from 'antd';

const { act, render, waitFor } = testingLibrary;

jest.mock('antd', () => ({ message: { error: jest.fn(), warning: jest.fn() } }));
jest.mock('../../bridge/frontendAgentCommandTransport', () => ({
    requestFrontendCommand: jest.fn(), cancelFrontendCommand: jest.fn(),
}));
jest.mock('../../env', () => ({
    apiUrl: (path: string) => path,
    eventsUrl: () => '/api/events',
    capabilityAuthHeaders: () => ({}),
}));
jest.mock('../../api', () => ({
    ApiRequestError: jest.requireActual('../../api').ApiRequestError,
    fetchState: jest.fn(),
    fetchPromptStatus: jest.fn(),
    fetchAgents: jest.fn(),
    fetchSessions: jest.fn(),
    refreshAgents: jest.fn(),
    switchAgent: jest.fn(),
    loadSession: jest.fn(),
    deleteSession: jest.fn(),
    renameSession: jest.fn(),
    sendPrompt: jest.fn(),
    cancelPrompt: jest.fn(),
    setSessionMode: jest.fn(),
    setSessionModel: jest.fn(),
    setSessionConfigOption: jest.fn(),
    isBackendUnavailableError: jest.fn(() => false),
    claimFrontendCommand: jest.fn(),
    respondFrontendCommand: jest.fn(),
}));

let chat: ReturnType<typeof useChatState>;
let changeProject: (name: string, path: string) => void;
let selectionHandlers: Parameters<SelectionBridge['connect']>[0];
let eventSource: { onmessage?: (event: { data: string }) => void };
const originalEventSource = globalThis.EventSource;
const mockSendPrompt = api.sendPrompt as jest.Mock;

const Probe = (): null => {
    chat = useChatState();
    return null;
};

const deferred = (): {
    promise: Promise<{ sessionId: string }>;
    resolve: (response: { sessionId: string }) => void;
    reject: (error: Error) => void;
} => {
    let resolveResponse!: (response: { sessionId: string }) => void;
    let rejectResponse!: (error: Error) => void;
    const promise = new Promise<{ sessionId: string }>((resolve, reject) => {
        resolveResponse = resolve;
        rejectResponse = reject;
    });
    return { promise, resolve: resolveResponse, reject: rejectResponse };
};

const send = async (text: string): Promise<void> => {
    act(() => chat.setInput(text));
    await act(async () => { void chat.sendMessage(); });
};

const emit = (event: ServerEvent): void => {
    act(() => eventSource.onmessage?.({ data: JSON.stringify(event) }));
};

const select = async (sessionId: string): Promise<void> => {
    const session = chat.sessions.find((item) => item.sessionId === sessionId);
    if (!session) throw new Error(`Missing session: ${sessionId}`);
    await act(async () => { await chat.selectSession(session); });
};

beforeEach(async () => {
    jest.resetAllMocks();
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-a', configOptions: [] });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ agentServers: [], discoveryLoading: false });
    (api.fetchSessions as jest.Mock).mockResolvedValue([]);
    (api.cancelPrompt as jest.Mock).mockResolvedValue({ ok: true });
    mockSendPrompt.mockResolvedValue({ sessionId: 'session-a' });
    globalThis.EventSource = jest.fn(() => {
        const source = { onmessage: undefined, close: jest.fn() };
        eventSource = source;
        return source;
    }) as unknown as typeof EventSource;
    const connect = jest.spyOn(SelectionBridge.prototype, 'connect');
    const view = render(<ChatStateProvider><Probe /></ChatStateProvider>);
    changeProject = (name, path) => view.rerender(<ChatStateProvider project={{ name, path }}><Probe /></ChatStateProvider>);
    [selectionHandlers] = connect.mock.calls[0];
    connect.mockRestore();
    await waitFor(() => expect(chat.isDraftSession).toBe(true));
});

afterEach(() => {
    globalThis.EventSource = originalEventSource;
});

function insertChip(): void {
    const context: SelectionContext = {
        ambient: { activeProjectKey: 'A', activeTab: 'Timeline' },
        scopeVersion: 3,
        compareRevision: 1,
        projects: [{ projectKey: 'A', projectName: 'A', generation: 7, parseState: 'ready', dataFormat: 'db' }],
    };
    act(() => selectionHandlers.insert([{
        id: 'a',
        title: 'Add',
        viewKey: 'timeline.slice',
        module: 'timeline',
        source: selectionSource(context),
        scope: { mode: 'point' },
        evidenceState: 'live',
    }], context));
}

function getComposition(): NonNullable<typeof chat.composition> {
    if (!chat.composition) throw new Error('Missing composition controls');
    return chat.composition;
}

test('sending blocks active pinyin and consumes the settled selection and preset once in the same turn', async () => {
    await send('working');
    act(() => chat.selectWelcomePrompt({ title: 'Memory', prompt: 'prompt' }, 'memory-tuning-assistant'));
    insertChip();
    const prefix = chat.input;
    const composition = getComposition();
    act(() => {
        composition.begin([prefix.length, prefix.length]);
        composition.update(prefix + 'ni');
    });
    expect(chat.input).toBe(prefix + 'ni');
    await act(async () => { await chat.sendMessage(); });
    expect(chat.queuedCount).toBe(0);
    const sendNow = chat.sendMessage;
    await act(async () => {
        composition.end(prefix + '你');
        await sendNow();
        await sendNow();
    });
    expect(chat.queuedPrompts).toHaveLength(1);
    expect(chat.queuedPrompts[0]).toMatchObject({ text: prefix + '你', promptPreset: 'memory-tuning-assistant' });
    expect(chat.queuedPrompts[0].selection?.attachments[0].selectionId).toBe('a');
    expect(chat.input).toBe('');
});

test('switching projects or sessions never persists pinyin or a pending composition timer', async () => {
    changeProject('A', '/a');
    insertChip();
    const prefix = chat.input;
    act(() => {
        getComposition().begin();
        getComposition().update(prefix + 'ni');
    });
    changeProject('B', '/b');
    expect(chat.input).toBe('');
    changeProject('A', '/a');
    expect(chat.input).toBe(prefix);
    (api.loadSession as jest.Mock).mockResolvedValue({ messages: [] });
    act(() => {
        getComposition().begin();
        getComposition().update(prefix + 'hao');
        getComposition().end(prefix + '好');
    });
    await act(async () => { await chat.selectSession({ sessionId: 'other' }); });
    expect(chat.input).toBe(prefix);
    expect(chat.composerChips?.[0].selectionId).toBe('a');
});

test('an external selection invalidates stale composition and a guide keeps the settled edit', () => {
    const composition = getComposition();
    act(() => {
        chat.setInput('base');
        composition.begin();
        composition.update('basepin');
    });
    insertChip();
    expect(chat.input).toBe('base # Add ');
    act(() => {
        composition.end('base拼');
        composition.begin();
        composition.update('base # Add ni');
        composition.end('base # Add 你');
        chat.selectWelcomePrompt({ title: 'RAG', prompt: 'new' });
        composition.flush();
    });
    expect(chat.input).toBe('base # Add 你');
    expect(chat.composerChips?.[0].selectionId).toBe('a');
    expect(chat.welcomeGuide?.title).toBe('RAG');
});

test('context changes refresh the preview and the committed evidence restored on cancellation', () => {
    insertChip();
    const prefix = chat.input;
    const composition = getComposition();
    act(() => {
        composition.begin();
        composition.update(prefix + 'pin');
        selectionHandlers.update({ scopeVersion: 4, compareRevision: 1, projects: [], ambient: {} });
    });
    expect(chat.input).toBe(prefix + 'pin');
    expect(chat.composerChips?.[0].selection.evidenceState).toBe('snapshot');
    act(() => composition.blur());
    expect(chat.input).toBe(prefix);
    expect(chat.composerChips?.[0].selection.evidenceState).toBe('snapshot');
});

test('a queue captures the original text, chip, preset and image before a later edit', async () => {
    await send('working');
    const image = { id: 'queued', name: 'x.png', mimeType: 'image/png', data: 'abc' };
    act(() => {
        chat.setInput(' 🔎');
        chat.selectWelcomePrompt({ title: 'Memory', prompt: 'analyze' }, 'memory-tuning-assistant');
        chat.addImages([image]);
    });
    insertChip();
    await act(async () => { await chat.sendMessage(); });
    expect(chat.queuedCount).toBe(1);
    const queued = chat.queuedPrompts[0];
    expect(queued.selection?.attachments).toEqual([{ selectionId: 'a', token: '# Add', start: 4, end: 9 }]);
    expect(queued.text).toBe(' 🔎 # Add ');
    act(() => chat.setInput('next draft'));
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-a', messageId: 'm1', ok: true });
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(2));
    expect(mockSendPrompt).toHaveBeenLastCalledWith(queued.text, false, 'session-a', [image], undefined, undefined,
        'memory-tuning-assistant', { ...queued.selection, expectedAgent: 'agent-a' }, expect.any(AbortSignal));
    expect(chat.input).toBe('next draft');
});

test('cancelling a new selection sends its sendId before the creation request settles', async () => {
    const pending = deferred();
    mockSendPrompt.mockReturnValueOnce(pending.promise);
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    insertChip();
    await act(async () => { void chat.sendMessage(); });
    const { sendId } = mockSendPrompt.mock.calls[0][7];
    expect(sendId).toBeTruthy();
    await act(async () => { void chat.cancelMessage(); });
    expect(api.cancelPrompt).toHaveBeenCalledWith({ sendId });
    expect(mockSendPrompt.mock.calls[0][8].aborted).toBe(true);
    await act(async () => pending.reject(Object.assign(new Error('cancelled'), {
        status: 409, body: { code: 'prompt_cancelled' },
    })));
    expect(api.cancelPrompt).toHaveBeenCalledTimes(1);
    expect(chat.isDraftSession).toBe(true);
    expect(chat.pendingPrompt).toBe(false);
});

test('a new selection keeps its sendId on the real session until the next send', async () => {
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-a', messageId: 'A', ok: true });
    insertChip();
    await act(async () => { await chat.sendMessage(); });
    const { sendId } = mockSendPrompt.mock.calls[0][7];
    await act(async () => chat.cancelMessage());
    expect(api.cancelPrompt).toHaveBeenCalledWith({ sessionId: 'session-a', sendId });
    await send('plain B');
    await act(async () => chat.cancelMessage());
    expect(api.cancelPrompt).toHaveBeenLastCalledWith('session-a');
});

test('an Agent switch aborts plain prompt preparation without a selection cancellation request', async () => {
    const pending = deferred();
    mockSendPrompt.mockReturnValueOnce(pending.promise);
    await send('plain');
    const [, , , , , , , binding, signal] = mockSendPrompt.mock.calls[0];
    expect(binding).toEqual({ expectedAgent: 'agent-a' });
    expect(signal.aborted).toBe(false);
    emit({ type: 'state', state: { initialized: true, activeAgentName: 'agent-b' } });
    expect(signal.aborted).toBe(true);
    expect(api.cancelPrompt).not.toHaveBeenCalled();
    await act(async () => pending.reject(new DOMException('aborted', 'AbortError')));
});

test('an existing selection cancels both its HTTP transport and its specific sendId', async () => {
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    const pending = deferred();
    mockSendPrompt.mockReturnValueOnce(pending.promise);
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    insertChip();
    await act(async () => { void chat.sendMessage(); });
    const call = mockSendPrompt.mock.calls[1];
    expect(call[7].expectedAgent).toBe('agent-a');
    await act(async () => chat.cancelMessage());
    expect(call[8].aborted).toBe(true);
    expect(api.cancelPrompt).toHaveBeenCalledWith({ sessionId: 'session-a', sendId: call[7].sendId });
    await act(async () => pending.reject(new DOMException('aborted', 'AbortError')));
    expect(chat.pendingPrompt).toBe(false);
});

test('cancel immediately releases a hung automatic receipt GET for a provisional session', async () => {
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    mockSendPrompt.mockRejectedValueOnce(new Error('response lost'));
    const status = api.fetchPromptStatus as jest.Mock;
    status.mockReturnValueOnce(new Promise(() => {}));
    insertChip();
    jest.useFakeTimers();
    try {
        await act(async () => { void chat.sendMessage(); });
        const [sendId, signal] = status.mock.calls[0];
        expect(signal.aborted).toBe(false);
        await act(async () => chat.cancelMessage());
        expect(signal.aborted).toBe(true);
        expect(api.cancelPrompt).toHaveBeenCalledWith({ sendId });
        expect(chat.pendingPrompt).toBe(false);
        expect(status).toHaveBeenCalledTimes(1);
        expect(mockSendPrompt).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});

test('a lost acceptance and unavailable status endpoint allow only an explicit retry of the original frozen POST', async () => {
    const { createPromptStore } = jest.requireActual('../../../server/services/promptStore.mjs');
    const store = await createPromptStore();
    const dispatch = jest.fn(() => ({ ok: true, sessionId: 'session-a', messageId: 'accepted' }));
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    (api.fetchPromptStatus as jest.Mock).mockRejectedValue(new Error('offline'));
    mockSendPrompt.mockImplementation(async (text, newSession, sessionId, images, mode, pageObservation, promptPreset, selection) => {
        const options = { newSession, sessionId, images, mode, pageObservation, promptPreset, ...selection };
        const result = await store.send({ agent: 'agent-a', text, options }, dispatch);
        if (mockSendPrompt.mock.calls.length === 1) throw new Error('response lost');
        return result;
    });
    insertChip();
    jest.useFakeTimers();
    try {
        const click = async (): Promise<void> => {
            await act(async () => { void chat.sendMessage(); });
            for (const ms of [350, 1000, 2000]) await act(async () => { jest.advanceTimersByTime(ms); });
        };
        await click();
        expect(chat.checkingAcceptance).toBe(true);
        expect(chat.composerChips).toHaveLength(1);
        // Even a transport that never settles on abort must release the manual check.
        const status = api.fetchPromptStatus as jest.Mock;
        status.mockImplementation(() => new Promise(() => {}));
        await act(async () => { void chat.sendMessage(); });
        await act(async () => { jest.advanceTimersByTime(5000); });
        expect(status).toHaveBeenCalledTimes(5);
        expect(status.mock.calls[4][1].aborted).toBe(true);
        expect(mockSendPrompt).toHaveBeenCalledTimes(1);
        expect(chat.checkingAcceptance).toBe(false);
        await click();
        expect(mockSendPrompt).toHaveBeenCalledTimes(2);
        expect(mockSendPrompt.mock.calls[1].slice(0, 8)).toEqual(mockSendPrompt.mock.calls[0].slice(0, 8));
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(chat.input).toBe('');
    } finally {
        jest.useRealTimers();
    }
});

async function startTextDuringSelectionPoll(queued: boolean): Promise<void> {
    await send('first');
    const sessionId = 'session-a';
    emit({ type: 'prompt_status', sessionId, pendingPrompt: false });
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    mockSendPrompt.mockRejectedValueOnce(new Error('lost acknowledgement'));
    insertChip();
    await act(async () => { void chat.sendMessage(); });
    expect(api.fetchPromptStatus).toHaveBeenCalledWith(mockSendPrompt.mock.calls[1][7].sendId, expect.any(AbortSignal));
    if (queued) await send('plain B');
    emit({ type: 'prompt_status', sessionId, pendingPrompt: false });
    if (!queued) await send('plain B');
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(3));
    expect(mockSendPrompt.mock.calls[2].slice(0, 3)).toEqual(['plain B', false, sessionId]);
    emit({ type: 'message_added', sessionId, message: { id: 'B', role: 'assistant', content: [], startedAt: 2 } });
    expect(chat.pendingPrompt).toBe(true);
}

test.each([false, true])('late selection acceptance cannot steal cancellation or restart plain B (queued: %s)', async queued => {
    const receipt = deferred();
    (api.fetchPromptStatus as jest.Mock).mockReturnValueOnce(receipt.promise.then(() => ({
        status: 'accepted', sessionId: 'session-a', messageId: 'A',
    })));
    await startTextDuringSelectionPoll(queued);
    await act(async () => chat.cancelMessage());
    expect(api.cancelPrompt).toHaveBeenCalledWith('session-a');
    await act(async () => receipt.resolve({ sessionId: 'session-a' }));
    expect(chat.pendingPrompt).toBe(false);
    expect(chat.messages.find(item => item.id === 'B')?.completionStatus).toBe('cancelled');
});

test('a late unknown selection receipt cannot fail B, restore A or display a stale error', async () => {
    const receipt = deferred();
    (api.fetchPromptStatus as jest.Mock).mockReturnValueOnce(receipt.promise).mockResolvedValue({ status: 'not_found' });
    jest.useFakeTimers();
    try {
        await startTextDuringSelectionPoll(false);
        await act(async () => receipt.resolve({ sessionId: 'session-a' }));
        for (const ms of [350, 1000, 2000]) await act(async () => { jest.advanceTimersByTime(ms); });
        expect(api.fetchPromptStatus).toHaveBeenCalledTimes(4);
        expect(chat.pendingPrompt).toBe(true);
        expect(chat.messages.find(item => item.id === 'B')?.completionStatus).toBeUndefined();
        expect(chat.input).toBe('');
        expect(chat.composerChips).toHaveLength(0);
        expect(message.error).not.toHaveBeenCalled();
    } finally {
        jest.useRealTimers();
    }
});

test('an Agent change revokes a pending selection before its capability check completes', async () => {
    const gate = deferred();
    (api.fetchState as jest.Mock).mockReturnValueOnce(gate.promise.then(() => ({
        activeAgentName: 'agent-a', selectionProtocolVersion: 2,
    })));
    insertChip();
    await act(async () => { void chat.sendMessage(); });
    emit({ type: 'state', state: { activeAgentName: 'agent-b' } });
    expect(api.cancelPrompt).toHaveBeenCalledWith({ sendId: expect.any(String) });
    await act(async () => gate.resolve({ sessionId: 'unused' }));
    expect(mockSendPrompt).not.toHaveBeenCalled();
    expect(chat.activeAgentName).toBe('agent-b');
});

test('cancel during the capability check sends no second POST and preserves the completed answer', async () => {
    await send('first');
    emit({ type: 'message_added', sessionId: 'session-a', message: { id: 'done', role: 'assistant', content: [], startedAt: 1 } });
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false, completionStatus: 'completed' });
    const first = chat.messages.find(m => m.id === 'done');
    expect(first?.completionStatus).toBe('completed');
    const gate = deferred();
    (api.fetchState as jest.Mock).mockReturnValueOnce(gate.promise.then(() => ({
        selectionProtocolVersion: 2, activeAgentName: 'agent-a',
    })));
    insertChip();
    await act(async () => { void chat.sendMessage(); });
    expect(chat.pendingPrompt).toBe(true);
    await act(async () => { await chat.cancelMessage(); });
    await act(async () => gate.resolve({ sessionId: 'session-a' }));
    expect(mockSendPrompt).toHaveBeenCalledTimes(1);
    expect(chat.pendingPrompt).toBe(false);
    expect(chat.messages.find(m => m.id === 'done')).toEqual(first);
});

test('RAG preserves selection offsets on failed negotiation and prefixes the question once on retry', async () => {
    insertChip();
    act(() => chat.selectWelcomePrompt({ title: 'RAG', prompt: 'Ask: ' }));
    await act(async () => { await chat.sendMessage(); });
    expect(chat.input).toBe('# Add ');
    expect(chat.welcomeGuide?.title).toBe('RAG');
    expect(chat.composerChips?.[0]).toMatchObject({ start: 0, end: 5 });
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-a', messageId: 'm1', ok: true });
    await act(async () => { await chat.sendMessage(); });
    expect(mockSendPrompt.mock.calls[0][0]).toBe('Ask: # Add ');
    expect(mockSendPrompt.mock.calls[0][7].ragGuide).toBe(true);
    expect(mockSendPrompt.mock.calls[0][7].attachments[0]).toMatchObject({ start: 5, end: 10 });
});

test('a failed protocol negotiation recovers the original chip and sends no text fallback', async () => {
    insertChip();
    await act(async () => { await chat.sendMessage(); });
    expect(mockSendPrompt).not.toHaveBeenCalled();
    expect(chat.input).toBe('# Add ');
    expect(chat.composerChips?.[0].selectionId).toBe('a');
    expect(chat.isDraftSession).toBe(true);
});

const modelOptions = (currentValue: string, ids: string[]): ConfigOption[] => [{
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue,
    options: ids.map((value) => ({ value, name: value })),
}];
const savedConfig = { activeAgentName: 'agent-a' } as AgentConfigSnapshot;

test('switching projects restores the selected conversation and independent drafts by name and path', async () => {
    changeProject('demo', '/a');
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'first', projectName: 'demo', projectPath: '/a' });
    await send('first question');
    emit({ type: 'prompt_status', sessionId: 'first', pendingPrompt: false });
    await act(async () => chat.createSession());
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'second', projectName: 'demo', projectPath: '/a' });
    await send('second question');
    await select('first');
    act(() => chat.setInput('draft A'));
    changeProject('demo', '/b');
    expect(chat.isDraftSession).toBe(true);
    expect(chat.input).toBe('');
    act(() => chat.setInput('draft B'));
    changeProject('demo', '/a');
    expect(chat.currentSessionId).toBe('first');
    expect(chat.input).toBe('draft A');
    changeProject('demo', '/b');
    expect(chat.isDraftSession).toBe(true);
    expect(chat.input).toBe('draft B');
    expect(api.cancelPrompt).not.toHaveBeenCalled();
});

test('project drafts keep selection chips separate even when the project names match', () => {
    changeProject('demo', '/a');
    insertChip();
    changeProject('demo', '/b');
    expect(chat.input).toBe('');
    expect(chat.composerChips).toHaveLength(0);
    changeProject('demo', '/a');
    expect(chat.input).toBe('# Add ');
    expect(chat.composerChips?.[0].selectionId).toBe('a');
});

test('a late session acknowledgement stays with the project that sent it', async () => {
    const creation = deferred();
    mockSendPrompt.mockReturnValueOnce(creation.promise);
    changeProject('A', '/a');
    await send('working');
    changeProject('B', '/b');
    const result = { sessionId: 'actual', projectName: 'A', projectPath: '/a' };
    await act(async () => creation.resolve(result));
    expect(chat.isDraftSession).toBe(true);
    changeProject('A', '/a');
    expect(chat.currentSessionId).toBe('actual');
    expect(chat.pendingPrompt).toBe(true);
    expect(api.loadSession).not.toHaveBeenCalled();
});

test('loading follows the selected session and returning to an in-flight load reuses it', async () => {
    const pending = deferred();
    (api.loadSession as jest.Mock).mockReturnValueOnce(pending.promise).mockResolvedValue({ messages: [] });
    let loading!: Promise<void>;
    act(() => { loading = chat.selectSession({ sessionId: 'a' }); });
    expect(chat.sessionLoading).toBe(true);
    await act(async () => { await chat.selectSession({ sessionId: 'b' }); });
    expect(chat.sessionLoading).toBe(false);
    await act(async () => { await chat.selectSession({ sessionId: 'a' }); });
    expect(chat.sessionLoading).toBe(true);
    expect(api.loadSession).toHaveBeenCalledTimes(2);
    await act(async () => { pending.resolve({ sessionId: 'a' }); await loading; });
    expect(chat.sessionLoading).toBe(false);
});

test.each([
    { status: 409, code: 'session_load_unsupported' },
    { status: 404, code: 'session_not_found' },
])('a $code failure lets the user send their draft in a new session', async ({ status, code }) => {
    const image = { id: 'image', name: 'x.png', mimeType: 'image/png', data: 'abc' };
    (api.loadSession as jest.Mock).mockRejectedValueOnce(new api.ApiRequestError(status, '/api/sessions/load', { code }));
    act(() => {
        chat.setInput('draft');
        chat.addImages([image]);
    });
    await act(async () => { await chat.selectSession({ sessionId: 'broken' }); });
    expect(chat.sessionLoadBlockedReason).toBe(code);
    await act(async () => { await chat.sendMessage(); });
    expect(mockSendPrompt).not.toHaveBeenCalled();
    await act(async () => { await chat.createSession(); });
    expect(chat.isDraftSession).toBe(true);
    expect(chat.sessionLoadFailed).toBe(false);
    expect(chat.sessionLoadBlockedReason).toBeUndefined();
    await act(async () => { await chat.sendMessage(); });
    expect(mockSendPrompt.mock.calls[0].slice(0, 4)).toEqual(['draft', true, undefined, [image]]);
});

test.each([
    new Error('failed'),
    new api.ApiRequestError(409, '/api/sessions/load', { code: 'session_busy' }),
])('failed active history can be retried and the recovered title replaces missing metadata (%s)', async error => {
    const session = { sessionId: 'history' };
    (api.fetchSessions as jest.Mock).mockResolvedValue([session]);
    (api.loadSession as jest.Mock).mockRejectedValueOnce(error).mockResolvedValue({ messages: [], title: 'Question' });
    emit({ type: 'agent_discovery_completed', runtimeChanged: true });
    await waitFor(() => expect(chat.sessionLoadFailed).toBe(true));
    expect(chat.sessionLoadBlockedReason).toBeUndefined();
    await send('draft');
    expect(api.sendPrompt).not.toHaveBeenCalled();
    await act(async () => { await chat.selectSession(session); });
    expect(chat.sessionLoadFailed).toBe(false);
    expect(chat.input).toBe('draft');
    expect(chat.sessions[0].title).toBe('Question');
});

test.each(['receipt', 'event'])('the preparing message is replaced once when the %s arrives first', async first => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    const guideId = 'memory-tuning-assistant';
    act(() => chat.selectWelcomePrompt({ title: 'Memory', prompt: 'Analyze' }, guideId));
    await send('Question');
    expect(chat.preparingMessage?.guideId).toBe(guideId);
    expect(chat.preparingMessage?.content[0]).toMatchObject({ type: 'text', text: 'Question' });
    const message: ChatMessage = { id: 'real', role: 'user', guideId, content: [{ id: 'q', type: 'text', text: 'Question' }] };
    const announce = () => emit({ type: 'message_added', sessionId: 'session-a', message });
    if (first === 'event') announce();
    await act(async () => request.resolve({ sessionId: 'session-a' }));
    if (first === 'receipt') {
        expect(chat.preparingMessage).toBeDefined();
        announce();
    }
    expect(chat.preparingMessage).toBeUndefined();
    expect(chat.messages).toEqual([message]);
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    await send('Another question');
    expect(chat.preparingMessage?.guideId).toBeUndefined();
    expect(chat.preparingMessage?.content[0]).toMatchObject({ text: 'Another question' });
    await act(async () => { await chat.cancelMessage(); });
    expect(chat.preparingMessage).toBeUndefined();
});

async function browseInput(entry: string, draft: string, withChip = false): Promise<void> {
    (api.loadSession as jest.Mock).mockResolvedValueOnce({
        messages: [{ id: '1', role: 'user', content: [{ type: 'text', text: entry }] }],
    });
    await act(async () => { await chat.selectSession({ sessionId: 'history' }); });
    act(() => chat.setInput(draft));
    if (withChip) insertChip();
    act(() => { chat.moveInputHistory(-1); });
    expect(chat.input).toBe(entry);
}

test('cancelling IME in history keeps the hidden draft and its attachments', async () => {
    await browseInput('历史问题', '草稿', true);
    const composition = getComposition();
    act(() => {
        composition.begin();
        composition.update('草稿 # Add ');
    });
    expect(chat.composerChips).toEqual([]);
    act(() => {
        composition.update('历史问题');
        composition.end('历史问题');
        composition.flush();
    });
    expect(chat.browsingInputHistory).toBe(true);
    expect(chat.input).toBe('历史问题');
    act(() => { chat.moveInputHistory(1); });
    expect(chat.input).toBe('草稿 # Add ');
    expect(chat.composerChips?.[0].selectionId).toBe('a');
});

test('sending an edited history entry equal to the hidden draft sends the confirmed text', async () => {
    await browseInput('你', '你好');
    const composition = getComposition();
    act(() => {
        composition.begin([1, 1]);
        composition.update('你hao');
        composition.update('你好');
    });
    await act(async () => {
        composition.end('你好');
        await chat.sendMessage();
    });
    expect(mockSendPrompt.mock.calls[0].slice(0, 3)).toEqual(['你好', false, 'history']);
});

test('browses loaded user inputs by session and restores the unsent draft after the newest entry', async () => {
    (api.loadSession as jest.Mock).mockResolvedValueOnce({
        messages: [
            { id: '1', role: 'user', content: [{ type: 'text', text: 'first' }] },
            { id: '2', role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
            { id: '3', role: 'user', content: [{ type: 'image' }] },
            { id: '4', role: 'user', content: [{ type: 'text', text: 'second\n' }, { type: 'text', text: 'line' }] },
        ],
    });
    await act(async () => { await chat.selectSession({ sessionId: 'history' }); });
    act(() => chat.setInput('my draft'));
    const move = (direction: -1 | 1): void => { act(() => { chat.moveInputHistory(direction); }); };
    move(-1);
    expect(chat.input).toBe('second\nline');
    move(-1);
    move(-1);
    expect(chat.input).toBe('first');
    move(1);
    move(1);
    expect(chat.input).toBe('my draft');
    expect(chat.browsingInputHistory).toBe(false);
    move(-1);
    (api.loadSession as jest.Mock).mockResolvedValueOnce({ messages: [] });
    await act(async () => { await chat.selectSession({ sessionId: 'empty' }); });
    expect(chat.input).toBe('my draft');
    move(-1);
    expect(chat.input).toBe('my draft');
    expect(mockSendPrompt).not.toHaveBeenCalled();
});

test('recalls split commands and only skips explicitly generated image titles', async () => {
    const image = { type: 'image', id: 'pic' };
    const text = (value: string, id = 'a'): MessageContentBlock => ({ type: 'text', id, text: value });
    (api.loadSession as jest.Mock).mockResolvedValueOnce({
        messages: [
            { id: '1', role: 'user', content: [text('/rev'), text('iew 参数', 'b')] },
            { id: '2', role: 'user', content: [text('/review'), text('er 参数', 'b')] },
            { id: '3', role: 'user', content: [text('Image'), image] },
            { id: '4', role: 'user', hasGeneratedImageTitle: true, content: [text('Image'), image] },
            { id: '5', role: 'user', content: [text('2 images'), image, { ...image, id: 'pic2' }] },
            { id: '6', role: 'user', hasGeneratedImageTitle: true, content: [text('2 images'), image, { ...image, id: 'pic2' }] },
        ],
    });
    await act(async () => { await chat.selectSession({ sessionId: 'history' }); });
    for (const expected of ['2 images', 'Image', '/reviewer 参数', '/review 参数']) {
        act(() => { chat.moveInputHistory(-1); });
        expect(chat.input).toBe(expected);
    }
});

test('a state snapshot clears discovery loading after a missed completion event', () => {
    emit({ type: 'agent_discovery_started' });
    expect(chat.agentDiscoveryLoading).toBe(true);
    emit({ type: 'state', state: { discoveryLoading: false } });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('an initial list invalidated by a completed state snapshot is fetched again', async () => {
    testingLibrary.cleanup();
    let finish!: (value: object) => void;
    const agentServers = [{ name: 'OpenCode', available: true }, { name: 'Codex', available: true }];
    (api.fetchAgents as jest.Mock)
        .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
        .mockResolvedValue({ agentServers, discoveryLoading: false });
    const previousCalls = (api.fetchAgents as jest.Mock).mock.calls.length;
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    emit({ type: 'state', state: { initialized: true, discoveryLoading: false } });
    await act(async () => { finish({ agentServers: [], discoveryLoading: true }); });
    await waitFor(() => expect(chat.agentServers).toEqual(agentServers));
    expect(chat.agentDiscoveryLoading).toBe(false);
    expect(api.fetchAgents).toHaveBeenCalledTimes(previousCalls + 2);
});

test('a RAG snapshot during startup history fetch still restores the conversation', async () => {
    testingLibrary.cleanup();
    const sessions = [{ sessionId: 'history' }];
    let finish!: (value: typeof sessions) => void;
    (api.fetchSessions as jest.Mock).mockClear()
        .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockResolvedValue(sessions);
    (api.loadSession as jest.Mock).mockResolvedValue({ sessionId: 'history', messages: [] });
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    await waitFor(() => expect(api.fetchSessions).toHaveBeenCalledTimes(1));
    emit({ type: 'state', state: { activeAgentName: 'agent-a', discoveryLoading: false, ragStatus: { enabled: true, phase: 'ready' } } });
    await act(async () => { finish(sessions); });
    expect(chat.sessions.map(session => session.sessionId)).toEqual(['history']);
    expect(chat.currentSessionId).toBe('history');
    expect(api.loadSession).toHaveBeenCalledTimes(1);
});

test('RAG state updates during discovery synchronization still leave a populated list', async () => {
    let finish!: (value: object) => void;
    const agentServers = [{ name: 'OpenCode', available: true }];
    (api.fetchAgents as jest.Mock)
        .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
        .mockResolvedValue({ agentServers, discoveryLoading: false });
    const previousCalls = (api.fetchAgents as jest.Mock).mock.calls.length;
    emit({ type: 'agent_discovery_completed', discoveryId: 'initial-scan' });
    emit({ type: 'state', state: { discoveryLoading: false, ragStatus: { enabled: false, phase: 'initializing', reason: 'initializing' } } });
    emit({ type: 'state', state: { discoveryLoading: false, ragStatus: { enabled: true, phase: 'ready' } } });
    await act(async () => { finish({ agentServers, discoveryLoading: false }); });
    await waitFor(() => expect(chat.agentServers).toEqual(agentServers));
    expect(api.fetchAgents).toHaveBeenCalledTimes(previousCalls + 2);
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('a state snapshot with unchanged discovery status still protects newer agent data', async () => {
    emit({ type: 'state', state: { discoveryLoading: false } });
    let finish!: (value: object) => void;
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    let applying!: Promise<void>;
    act(() => { applying = chat.applyAgentConfigSnapshot(savedConfig); });
    const agentServers = [{ name: 'agent-b', available: true }];
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers, discoveryLoading: false });
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', initialized: true });
    emit({ type: 'state', state: { activeAgentName: 'agent-b', initialized: true, discoveryLoading: false } });
    await act(async () => {
        finish({ activeAgentName: 'agent-a', agentServers: [], discoveryLoading: false });
        await applying;
    });
    expect(chat.activeAgentName).toBe('agent-b');
    expect(chat.agentServers).toEqual(agentServers);
    expect(chat.switchingAgent).toBe(false);
});

test.each(['fetchAgents', 'fetchState'] as const)('a late initial %s response cannot restore completed discovery loading', async (method) => {
    testingLibrary.cleanup();
    let finish!: (value: { discoveryLoading: boolean }) => void;
    (api[method] as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    emit({ type: 'state', state: { discoveryLoading: false } });
    await act(async () => { finish({ discoveryLoading: true }); });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('a late list response cannot restore loading after another initial request failed', async () => {
    testingLibrary.cleanup();
    let finish!: (value: { discoveryLoading: boolean }) => void;
    (api.fetchState as jest.Mock).mockRejectedValueOnce(new Error('state unavailable'));
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    await waitFor(() => expect(chat.agentDiscoveryLoading).toBe(false));
    await act(async () => { finish({ discoveryLoading: true }); });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('a late settings list response cannot restore completed discovery loading', async () => {
    let finish!: (value: { discoveryLoading: boolean }) => void;
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    let applying!: Promise<void>;
    act(() => { applying = chat.applyAgentConfigSnapshot(savedConfig); });
    emit({ type: 'state', state: { discoveryLoading: false } });
    await act(async () => {
        finish({ discoveryLoading: true });
        await applying;
    });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('an old initialization failure does not dismiss a newly started discovery', async () => {
    testingLibrary.cleanup();
    let fail!: (error: Error) => void;
    (api.fetchState as jest.Mock).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    emit({ type: 'agent_discovery_started' });
    await act(async () => { fail(new Error('old state unavailable')); });
    expect(chat.agentDiscoveryLoading).toBe(true);
    emit({ type: 'state', state: { discoveryLoading: false } });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('a fast manual refresh clears loading without receiving an SSE event', async () => {
    (api.refreshAgents as jest.Mock).mockResolvedValueOnce({ ok: true });
    await act(async () => { await chat.refreshAgents(); });
    expect(api.refreshAgents).toHaveBeenCalledTimes(1);
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('manual refresh still synchronizes when only its start notification has arrived', async () => {
    (api.refreshAgents as jest.Mock).mockImplementationOnce(async () => {
        emit({ type: 'agent_discovery_started' });
        return { ok: true };
    });
    await act(async () => { await chat.refreshAgents(); });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('manual refresh and its completion notification do not reset runtime sessions twice', async () => {
    (api.refreshAgents as jest.Mock).mockImplementationOnce(async () => {
        emit({ type: 'agent_discovery_completed', runtimeChanged: true });
        return { ok: true, runtimeChanged: true };
    });
    await act(async () => { await chat.refreshAgents(); });
    expect(api.fetchSessions).toHaveBeenCalledTimes(2);
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test.each([false, true])('response-first completion is applied only once, notification during synchronization: %s', async (duringSync) => {
    let finish!: (value: { discoveryLoading: boolean }) => void;
    if (duringSync) {
        (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    }
    (api.refreshAgents as jest.Mock).mockResolvedValueOnce({ ok: true, runtimeChanged: true, discoveryId: 'scan-1' });
    let refreshing!: Promise<void>;
    act(() => { refreshing = chat.refreshAgents(); });
    if (duringSync) {
        await waitFor(() => expect(api.fetchAgents).toHaveBeenCalledTimes(2));
        emit({ type: 'agent_discovery_completed', runtimeChanged: true, discoveryId: 'scan-1' });
        await act(async () => { finish({ discoveryLoading: false }); await refreshing; });
    } else {
        await act(async () => { await refreshing; });
        emit({ type: 'agent_discovery_completed', runtimeChanged: true, discoveryId: 'scan-1' });
    }
    expect(api.fetchSessions).toHaveBeenCalledTimes(2);
    expect(api.fetchAgents).toHaveBeenCalledTimes(2);
    expect(chat.agentDiscoveryLoading).toBe(false);
    emit({ type: 'agent_discovery_completed', runtimeChanged: true, discoveryId: 'scan-2' });
    await waitFor(() => expect(api.fetchSessions).toHaveBeenCalledTimes(3));
});

test.each(['sync', 'refresh'] as const)('an old %s failure cannot dismiss a newer discovery mask', async (source) => {
    let fail!: (error: Error) => void;
    let refreshing: Promise<void> | undefined;
    const request = new Promise((_resolve, reject) => { fail = reject; });
    if (source === 'sync') {
        (api.fetchAgents as jest.Mock).mockReturnValueOnce(request);
        emit({ type: 'agent_discovery_completed' });
    } else {
        (api.refreshAgents as jest.Mock).mockReturnValueOnce(request);
        act(() => { refreshing = chat.refreshAgents(); });
    }
    emit({ type: 'agent_discovery_started' });
    await act(async () => { fail(new Error('old request failed')); await refreshing; });
    expect(chat.agentDiscoveryLoading).toBe(true);
    emit({ type: 'agent_discovery_completed' });
    await waitFor(() => expect(chat.agentDiscoveryLoading).toBe(false));
});

test.each(['fetchAgents', 'fetchState', 'settings'] as const)('stale %s responses cannot roll back agent data', async (source) => {
    let finish!: (value: object) => void;
    const oldResponse = new Promise((resolve) => { finish = resolve; });
    let applying: Promise<void> | undefined;
    if (source === 'settings') {
        (api.fetchAgents as jest.Mock).mockReturnValueOnce(oldResponse);
        act(() => { applying = chat.applyAgentConfigSnapshot(savedConfig); });
    } else {
        testingLibrary.cleanup();
        (api[source] as jest.Mock).mockReturnValueOnce(oldResponse);
        render(<ChatStateProvider><Probe /></ChatStateProvider>);
    }
    const agentServers = [{ name: 'agent-b', command: 'agent-b', args: [], env: {} }];
    (api.fetchState as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', initialized: true });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers, discoveryLoading: false });
    emit({ type: 'state', state: { activeAgentName: 'agent-b', initialized: true } });
    emit({ type: 'agent_discovery_completed' });
    await waitFor(() => expect(chat.agentServers).toEqual(agentServers));
    await act(async () => {
        finish({ activeAgentName: 'old-agent', agentServers: [], initialized: false, agentError: 'old error', discoveryLoading: true });
        await applying;
    });
    expect(chat.activeAgentName).toBe('agent-b');
    expect(chat.agentServers).toEqual(agentServers);
    expect(chat.agentError).toBeUndefined();
    expect(chat.configOptionsLoading).toBe(false);
});

test('overlapping discovery completions synchronize the latest result instead of retaining a stale loading flag', async () => {
    let finish!: (value: { discoveryLoading: boolean }) => void;
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    emit({ type: 'agent_discovery_completed' });
    emit({ type: 'agent_discovery_started' });
    emit({ type: 'agent_discovery_completed' });
    await act(async () => { finish({ discoveryLoading: true }); });
    await waitFor(() => expect(chat.agentDiscoveryLoading).toBe(false));
    expect(api.fetchAgents).toHaveBeenCalledTimes(3);
});

test('a failed coalesced discovery request clears loading and reports the error once', async () => {
    let fail!: (error: Error) => void;
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    emit({ type: 'agent_discovery_started' });
    emit({ type: 'agent_discovery_completed' });
    emit({ type: 'agent_discovery_completed' });
    await act(async () => { fail(new Error('list unavailable')); });
    await waitFor(() => expect(chat.agentDiscoveryLoading).toBe(false));
    expect(message.error).toHaveBeenCalledTimes(1);
});

test('coalesced completion notifications preserve the latest runtime-change flag', async () => {
    let finish!: (value: { discoveryLoading: boolean }) => void;
    (api.fetchAgents as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    emit({ type: 'agent_discovery_completed' });
    emit({ type: 'agent_discovery_completed', runtimeChanged: true });
    await act(async () => { finish({ discoveryLoading: false }); });
    await waitFor(() => expect(api.fetchSessions).toHaveBeenCalledTimes(2));
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test('a failed manual refresh clears discovery loading', async () => {
    (api.refreshAgents as jest.Mock).mockRejectedValueOnce(new Error('refresh failed'));
    await act(async () => { await chat.refreshAgents(); });
    expect(chat.agentDiscoveryLoading).toBe(false);
});

test.each(['switch', 'sessions'])('a failed agent %s request clears the switching mask', async (stage) => {
    if (stage === 'switch') {
        (api.switchAgent as jest.Mock).mockRejectedValueOnce(new Error('switch failed'));
    } else {
        (api.switchAgent as jest.Mock).mockResolvedValueOnce({ activeAgentName: 'agent-b' });
        (api.fetchSessions as jest.Mock).mockRejectedValueOnce(new Error('sessions unavailable'));
    }
    await act(async () => { await chat.setAgent('agent-b'); });
    expect(chat.switchingAgent).toBe(false);
    expect(message.error).toHaveBeenCalledTimes(1);
});

test('a lost completed receipt never reexecutes or changes to execution-failed', async () => {
    (api.claimFrontendCommand as jest.Mock).mockResolvedValue({ claimed: true, claimToken: 'owner' });
    (requestFrontendCommand as jest.Mock).mockResolvedValue({ result: { changed: true }, workspaceAction: true });
    (api.respondFrontendCommand as jest.Mock).mockRejectedValue(new TypeError('lost'));
    const request = { type: 'frontend_command_request' as const, requestId: 'r', sessionId: 's', command: 'observe', args: {}, deadline: Date.now() + 5000 };
    emit(request);
    emit(request);
    await waitFor(() => expect(message.warning).toHaveBeenCalledTimes(1));
    expect(requestFrontendCommand).toHaveBeenCalledTimes(1);
    expect(api.respondFrontendCommand).toHaveBeenCalledTimes(2);
    const bodies = (api.respondFrontendCommand as jest.Mock).mock.calls.map(([receipt]) => JSON.parse(receipt.json));
    expect(bodies[0]).toMatchObject({ status: 'completed', result: { changed: true }, workspaceAction: true });
    expect(bodies[1]).toEqual(bodies[0]);
});

test.each(['cancel', 'unmount'])('receipt %s aborts the active send without resending', async (action) => {
    (api.claimFrontendCommand as jest.Mock).mockResolvedValue({ claimed: true, claimToken: 'owner' });
    (requestFrontendCommand as jest.Mock).mockResolvedValue({ result: { changed: true }, workspaceAction: true });
    let signal: AbortSignal | undefined;
    (api.respondFrontendCommand as jest.Mock).mockImplementation((_receipt, options) => new Promise((_resolve, reject) => {
        signal = options.signal;
        signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')));
    }));
    emit({ type: 'frontend_command_request', requestId: 'active', sessionId: 's', command: 'observe', args: {}, deadline: Date.now() + 5000 });
    await waitFor(() => expect(api.respondFrontendCommand).toHaveBeenCalledTimes(1));
    if (action === 'cancel') emit({ type: 'frontend_command_cancel', requestId: 'active', reason: 'cancelled' });
    else testingLibrary.cleanup();
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(requestFrontendCommand).toHaveBeenCalledTimes(1);
    expect(api.respondFrontendCommand).toHaveBeenCalledTimes(1);
    expect(message.warning).not.toHaveBeenCalled();
});

test('removing an inactive agent does not reload any cached sessions', async () => {
    const ready = { initialized: true, activeAgentName: 'agent-a', agentCapabilities: { loadSession: true } };
    emit({ type: 'state', state: ready });
    (api.fetchState as jest.Mock).mockResolvedValue(ready);
    (api.loadSession as jest.Mock).mockImplementation(async (sessionId: string) => ({
        messages: [{ id: sessionId, role: 'assistant', content: [] }],
    }));
    for (const sessionId of ['first', 'second']) {
        await act(async () => { await chat.selectSession({ sessionId }); });
    }
    expect(api.loadSession).toHaveBeenCalledTimes(2);
    (api.loadSession as jest.Mock).mockClear();
    await act(async () => { await chat.applyAgentConfigSnapshot(savedConfig, { refreshSessionOptions: false }); });
    expect(chat.currentSessionId).toBe('second');
    expect(chat.messages[0].id).toBe('second');
    await act(async () => { await chat.selectSession({ sessionId: 'first' }); });
    expect(chat.messages[0].id).toBe('first');
    expect(api.loadSession).not.toHaveBeenCalled();
});

test('saving the same agent refreshes draft and cached session models without replacing conversations', async () => {
    emit({ type: 'state', state: { configOptions: modelOptions('old', ['old']) } });
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    emit({ type: 'message_added', sessionId: 'session-a', message: { id: 'reply-a', role: 'assistant', content: [] } });
    await act(async () => { await chat.createSession(); });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-b' });
    await send('second');
    emit({ type: 'prompt_status', sessionId: 'session-b', pendingPrompt: false });
    emit({ type: 'message_added', sessionId: 'session-b', message: { id: 'reply-b', role: 'assistant', content: [] } });
    const messages = chat.messages;
    const refreshed = modelOptions('new-default', ['new-default', 'session-choice']);
    (api.fetchState as jest.Mock).mockResolvedValue({
        initialized: true, activeAgentName: 'agent-a', configOptions: refreshed, agentCapabilities: { loadSession: true },
    });
    (api.loadSession as jest.Mock).mockImplementation(async (sessionId: string) => ({
        sessionId, messages: [], configOptions: modelOptions(sessionId === 'session-a' ? 'session-choice' : 'new-default', ['new-default', 'session-choice']),
    }));

    await act(async () => { await chat.applyAgentConfigSnapshot(savedConfig); });

    expect(api.loadSession).toHaveBeenCalledWith('session-a', { refreshConfigOnly: true });
    expect(api.loadSession).toHaveBeenCalledWith('session-b', { refreshConfigOnly: true });
    expect(chat.currentSessionId).toBe('session-b');
    expect(chat.messages).toEqual(messages);
    expect(chat.configOptions).toEqual(refreshed);
    await select('session-a');
    expect(chat.configOptions[0].currentValue).toBe('session-choice');
    expect(chat.configOptions[0].options.map((option) => option.value)).toEqual(['new-default', 'session-choice']);
    expect(chat.messages.map((message) => message.id)).toContain('reply-a');
    await act(async () => { await chat.createSession(); });
    expect(chat.configOptions).toEqual(refreshed);
});

test('saving an agent without session loading still refreshes draft options', async () => {
    const refreshed = modelOptions('new', ['new']);
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-a', configOptions: refreshed });
    await act(async () => { await chat.applyAgentConfigSnapshot(savedConfig); });
    expect(chat.configOptions).toEqual(refreshed);
    expect(api.loadSession).not.toHaveBeenCalled();
});

test('a failed options refresh preserves history and does not block other sessions', async () => {
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    await act(async () => { await chat.createSession(); });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-b' });
    await send('second');
    emit({ type: 'prompt_status', sessionId: 'session-b', pendingPrompt: false });
    emit({ type: 'message_added', sessionId: 'session-b', message: { id: 'reply-b', role: 'assistant', content: [] } });
    const messages = chat.messages;
    const refreshed = modelOptions('new', ['new']);
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-a', agentCapabilities: { loadSession: true } });
    (api.loadSession as jest.Mock).mockRejectedValueOnce(new Error('reload failed')).mockResolvedValueOnce({ configOptions: refreshed });
    await act(async () => { await chat.applyAgentConfigSnapshot(savedConfig); });
    expect(api.loadSession).toHaveBeenCalledTimes(2);
    expect(chat.currentSessionId).toBe('session-b');
    expect(chat.messages).toEqual(messages);
    expect(chat.configOptions).toEqual(refreshed);
});

test('saving a different active agent does not reopen the previous agent sessions', async () => {
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers: [] });
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-b' });
    await act(async () => { await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' }); });
    expect(api.loadSession).not.toHaveBeenCalled();
    expect(chat.sessions).toEqual([]);
    expect(chat.isDraftSession).toBe(true);
    expect(chat.messages).toEqual([]);
    expect(chat.currentSessionId).toBeUndefined();
    expect(chat.switchingAgent).toBe(false);
});

test.each(['response-first', 'event-first', 'event-during-fetch'])('configuration switching loads the new agent history: %s', async (order) => {
    await send('old agent question');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-b' });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers: [] });
    (api.fetchSessions as jest.Mock).mockResolvedValue([{ sessionId: 'new-history', title: 'Agent B history' }]);
    const messages = [{ id: 'new-message', role: 'assistant', content: [{ type: 'text', text: 'Agent B reply' }] }];
    (api.loadSession as jest.Mock).mockResolvedValue({ sessionId: 'new-history', messages });
    const stateEvent: ServerEvent = { type: 'state', state: { activeAgentName: 'agent-b', initialized: true, discoveryLoading: false } };
    if (order === 'event-first') {
        emit(stateEvent);
        expect(chat.messages).toEqual([]);
    }
    if (order === 'event-during-fetch') {
        (api.fetchAgents as jest.Mock).mockImplementationOnce(async () => {
            emit(stateEvent);
            return { activeAgentName: 'agent-a', agentServers: [] };
        });
    }
    await act(async () => {
        await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' });
    });
    if (order === 'response-first') {
        emit(stateEvent);
    }
    expect(chat.activeAgentName).toBe('agent-b');
    expect(chat.currentSessionId).toBe('new-history');
    expect(chat.messages).toEqual(messages);
    expect(chat.sessions.map((session) => session.sessionId)).toEqual(['new-history']);
    expect(api.loadSession).toHaveBeenCalledWith('new-history');
    expect(chat.switchingAgent).toBe(false);
});

test('a failed configuration-switch session refresh releases the mask and discards old messages', async () => {
    await send('old question');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers: [] });
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-b' });
    (api.fetchSessions as jest.Mock).mockRejectedValueOnce(new Error('sessions unavailable'));
    await act(async () => {
        try {
            await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' });
        } catch (error) {
            expect((error as Error).message).toBe('sessions unavailable');
        }
    });
    expect(chat.switchingAgent).toBe(false);
    expect(chat.messages).toEqual([]);
});

test('a late old-agent session load cannot overwrite the new agent session with the same ID', async () => {
    let finishOldLoad!: (value: object) => void;
    (api.loadSession as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finishOldLoad = resolve; }));
    let selecting!: Promise<void>;
    act(() => { selecting = chat.selectSession({ sessionId: 'shared-id' }); });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', agentServers: [] });
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-b' });
    (api.fetchSessions as jest.Mock).mockResolvedValue([{ sessionId: 'shared-id' }]);
    const messages = [{ id: 'new', role: 'assistant', content: [] }];
    (api.loadSession as jest.Mock).mockResolvedValue({ messages });
    emit({ type: 'state', state: { activeAgentName: 'agent-b', initialized: true } });
    await act(async () => {
        await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' });
    });
    await act(async () => {
        finishOldLoad({ messages: [{ id: 'old', role: 'assistant', content: [] }] });
        await selecting;
    });
    expect(chat.currentSessionId).toBe('shared-id');
    expect(chat.messages).toEqual(messages);
});

test.each(['state', 'sessions', 'history'] as const)('configuration switching supersedes the first initialization waiting for %s', async (stage) => {
    testingLibrary.cleanup();
    let finishOldRequest!: (value: object) => void;
    const pending = new Promise((resolve) => { finishOldRequest = resolve; });
    const oldState = { initialized: true, activeAgentName: 'agent-a' };
    (api.fetchState as jest.Mock).mockResolvedValue(oldState);
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-a', discoveryLoading: false });
    (api.fetchSessions as jest.Mock).mockResolvedValue([{ sessionId: 'history-a' }]);
    (api.loadSession as jest.Mock).mockResolvedValue({ messages: [] });
    const waitingMethod = stage === 'state' ? api.fetchState : stage === 'sessions' ? api.fetchSessions : api.loadSession;
    (waitingMethod as jest.Mock).mockClear();
    if (stage === 'state') {
        (api.fetchState as jest.Mock).mockResolvedValueOnce(oldState).mockReturnValueOnce(pending);
    } else {
        (waitingMethod as jest.Mock).mockReturnValueOnce(pending);
    }
    render(<ChatStateProvider><Probe /></ChatStateProvider>);
    await waitFor(() => expect(waitingMethod).toHaveBeenCalledTimes(stage === 'state' ? 2 : 1));

    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-b' });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName: 'agent-b', discoveryLoading: false });
    (api.fetchSessions as jest.Mock).mockResolvedValue([{ sessionId: 'history-b' }]);
    const messages = [{ id: 'b', role: 'assistant', content: [] }];
    (api.loadSession as jest.Mock).mockResolvedValue({ messages });
    emit({ type: 'state', state: { initialized: true, activeAgentName: 'agent-b' } });
    await act(async () => {
        await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' });
    });
    await act(async () => {
        finishOldRequest(stage === 'state' ? oldState : stage === 'sessions' ? [{ sessionId: 'history-a' }] : { messages: [] });
    });
    expect(chat.activeAgentName).toBe('agent-b');
    expect(chat.currentSessionId).toBe('history-b');
    expect(chat.messages).toEqual(messages);
    expect(chat.switchingAgent).toBe(false);
    const sessionFetchCount = (api.fetchSessions as jest.Mock).mock.calls.length;
    await act(async () => {
        await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName: 'agent-b' });
    });
    expect(api.fetchSessions).toHaveBeenCalledTimes(sessionFetchCount);
    expect(chat.messages).toEqual(messages);
});

test('switching back to an agent does not accept its previous in-flight history response', async () => {
    let finishOldLoad!: (value: object) => void;
    (api.loadSession as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finishOldLoad = resolve; }));
    let selecting!: Promise<void>;
    act(() => { selecting = chat.selectSession({ sessionId: 'shared-id' }); });
    const messages = [{ id: 'latest', role: 'assistant', content: [] }];
    (api.fetchSessions as jest.Mock).mockResolvedValue([{ sessionId: 'shared-id' }]);
    (api.loadSession as jest.Mock).mockResolvedValue({ messages });
    for (const activeAgentName of ['agent-b', 'agent-a']) {
        (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName });
        (api.fetchAgents as jest.Mock).mockResolvedValue({ activeAgentName, discoveryLoading: false });
        await act(async () => {
            await chat.applyAgentConfigSnapshot({ ...savedConfig, activeAgentName });
        });
    }
    await act(async () => {
        finishOldLoad({ messages: [{ id: 'outdated', role: 'assistant', content: [] }] });
        await selecting;
    });
    expect(chat.activeAgentName).toBe('agent-a');
    expect(chat.currentSessionId).toBe('shared-id');
    expect(chat.messages).toEqual(messages);
});

const effortOptions = (model: string, currentValue = 'low'): ConfigOption[] => [
    { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: model, options: [] },
    {
        id: 'reasoning_effort',
        category: 'thought_level',
        type: 'select',
        name: 'Reasoning',
        currentValue,
        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    },
];

test('draft effort travels with the first prompt and does not leak to another draft', async () => {
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    await act(async () => { await chat.setEffort('high'); });
    expect(chat.configOptions[1].currentValue).toBe('high');
    expect(api.setSessionConfigOption).not.toHaveBeenCalled();
    await send('hello');
    expect(mockSendPrompt.mock.calls[0][7].effort).toEqual({ model: 'a', value: 'high' });
    await act(async () => { await chat.createSession(); });
    expect(chat.configOptions[1].currentValue).toBe('low');
});

test.each(['send', 'history'])('returning to a draft by deleting the last session after %s resets effort', async path => {
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    await act(async () => { await chat.setEffort('high'); });
    if (path === 'send') {
        await send('first');
        emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    } else {
        (api.loadSession as jest.Mock).mockResolvedValue({ messages: [], configOptions: effortOptions('a') });
        await act(async () => { await chat.selectSession({ sessionId: 'session-a' }); });
    }
    await act(async () => { await chat.deleteSession({ sessionId: 'session-a' }); });
    expect(chat.isDraftSession).toBe(true);
    expect(chat.configOptions[1].currentValue).toBe('low');
    await send('next');
    expect(mockSendPrompt.mock.calls[mockSendPrompt.mock.calls.length - 1][7].effort).toBeUndefined();
});

test('an unrelated deletion and a failed first send preserve the active draft effort', async () => {
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    await act(async () => { await chat.setEffort('high'); });
    await act(async () => { await chat.deleteSession({ sessionId: 'other' }); });
    expect(chat.configOptions[1].currentValue).toBe('high');
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, activeAgentName: 'agent-a', configOptions: effortOptions('a') });
    mockSendPrompt.mockRejectedValueOnce(new Error('first send failed'));
    await send('failed');
    expect(chat.isDraftSession).toBe(true);
    expect(chat.configOptions[1].currentValue).toBe('high');
});

test('a delayed acknowledgement cannot clear a newer draft effort', async () => {
    const pending = deferred();
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    mockSendPrompt.mockReturnValueOnce(pending.promise);
    await send('first');
    await act(async () => { await chat.createSession(); });
    await act(async () => { await chat.setEffort('high'); });
    await act(async () => { pending.resolve({ sessionId: 'old' }); });
    expect(chat.configOptions[1].currentValue).toBe('high');
});

test('pending model selection does not announce a confirmed switch', async () => {
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    (api.setSessionModel as jest.Mock).mockResolvedValue({ pendingModel: true, configOptions: effortOptions('b').slice(0, 1) });
    await act(async () => { await chat.setModel('b'); });
    expect(chat.notices).toHaveLength(0);
    expect(chat.configOptions).toHaveLength(1);
    expect(message.warning).toHaveBeenCalled();
});

test('a draft model switch drops the previous selection even if both models support high', async () => {
    emit({ type: 'state', state: { configOptions: effortOptions('a') } });
    await act(async () => { await chat.setEffort('high'); });
    (api.setSessionModel as jest.Mock).mockResolvedValue({ configOptions: effortOptions('b') });
    await act(async () => { await chat.setModel('b'); });
    expect(chat.configOptions[1].currentValue).toBe('low');
    await send('hello');
    expect(mockSendPrompt.mock.calls[0][7].effort).toBeUndefined();
});

test('a live effort change uses the ACP id and keeps the last acknowledged level on failure', async () => {
    (api.loadSession as jest.Mock).mockResolvedValue({ configOptions: effortOptions('a'), messages: [] });
    await act(async () => { await chat.selectSession({ sessionId: 'real' }); });
    (api.setSessionConfigOption as jest.Mock).mockResolvedValueOnce({ configOptions: effortOptions('a', 'high') })
        .mockRejectedValueOnce(new Error('unavailable'));
    await act(async () => { await chat.setEffort('high'); });
    expect(api.setSessionConfigOption).toHaveBeenCalledWith('reasoning_effort', 'high', 'real');
    expect(chat.configOptions[1].currentValue).toBe('high');
    await act(async () => { await chat.setEffort('low'); });
    expect(chat.configOptions[1].currentValue).toBe('high');
    expect(chat.updatingConfig).toBe(false);
});

test('OpenCode switch notice uses the short label while the request uses the full id', async () => {
    emit({
        type: 'state',
        state: {
            agentInfo: { name: 'opencode' },
            configOptions: [{
                id: 'model',
                category: 'model',
                type: 'select',
                name: 'Model',
                currentValue: 'a/old',
                options: [{ value: 'a/old', name: 'A / Old' }, { value: 'b/org/id', name: 'B / Org/Model' }],
            }],
        },
    });
    (api.setSessionModel as jest.Mock).mockResolvedValue({ ok: true });
    await act(async () => { await chat.setModel('b/org/id'); });
    expect(api.setSessionModel).toHaveBeenCalledWith('b/org/id', undefined);
    expect(chat.notices[0]).toMatchObject({ type: 'model_switch', model: 'Org/Model' });
});

test('permission mode can change during a reply and becomes the next draft default', async () => {
    const modes = (currentValue: string): ConfigOption[] => [{
        id: 'mode', category: 'mode', name: 'Permissions', type: 'select', currentValue,
        options: [{ value: 'ask', name: 'Ask for Approval' }, { value: 'full-access', name: 'Full Access' }],
    }];
    emit({ type: 'state', state: { configOptions: modes('ask') } });
    await send('first');
    expect(chat.pendingPrompt).toBe(true);
    (api.setSessionMode as jest.Mock).mockResolvedValue({ configOptions: modes('full-access') });
    await act(async () => { await chat.setMode('full-access'); });
    expect(api.setSessionMode).toHaveBeenCalledWith('full-access', 'session-a');
    expect(chat.configOptions[0].currentValue).toBe('full-access');
    await act(async () => { await chat.createSession(); });
    expect(chat.configOptions[0].currentValue).toBe('full-access');
    await send('second');
    expect(mockSendPrompt).toHaveBeenLastCalledWith('second', true, undefined, [], 'full-access', undefined, undefined,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));
});

test('a failed live permission change does not change the new draft default', async () => {
    await send('first');
    (api.setSessionMode as jest.Mock).mockRejectedValue(new Error('mode rejected'));
    await act(async () => { await chat.setMode('full-access'); });
    await act(async () => { await chat.createSession(); });
    await send('second');
    expect(mockSendPrompt).toHaveBeenLastCalledWith('second', true, undefined, [], undefined, undefined, undefined,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));
});

test('preserves sent and replayed image blocks when switching sessions', async () => {
    const image = { id: 'image', name: 'chart.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' };
    act(() => chat.addImages([image]));
    await send('Explain this image');
    expect(chat.images).toEqual([]);
    expect(mockSendPrompt).toHaveBeenLastCalledWith('Explain this image', true, undefined, [image], undefined, undefined, undefined,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));

    const message = { id: 'user-image', role: 'user' as const, content: [{ ...image, type: 'image' as const }] };
    emit({ type: 'message_added', sessionId: 'session-a', message });
    await act(async () => { await chat.createSession(); });
    const replayed = { ...image, id: 'replayed-image', type: 'image' as const };
    emit({ type: 'message_content_added', sessionId: 'session-a', id: message.id, block: replayed });
    await select('session-a');
    expect(chat.messages[0].content).toEqual([message.content[0], replayed]);
});

test('opens a draft while a session runs and keeps its background replies available', async () => {
    await send('first');
    expect(chat.pendingPrompt).toBe(true);
    await act(async () => { await chat.createSession(); });
    expect(chat.isDraftSession).toBe(true);
    expect(chat.pendingPrompt).toBe(false);
    const reply = { id: 'reply-a', role: 'assistant' as const, content: [] };
    emit({ type: 'message_added', sessionId: 'session-a', message: reply });
    expect(chat.messages).toEqual([]);
    expect(chat.sessions.find((session) => session.sessionId === 'session-a')?.pendingPrompt).toBe(true);
    await select('session-a');
    expect(chat.messages).toEqual([reply]);
    expect(chat.pendingPrompt).toBe(true);
    expect(api.loadSession).not.toHaveBeenCalled();
});

test('an existing session acknowledgement cannot activate a newly opened draft', async () => {
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    await send('follow-up');
    await act(async () => { await chat.createSession(); });
    await act(async () => request.resolve({ sessionId: 'session-a' }));
    expect(chat.isDraftSession).toBe(true);
    expect(chat.currentSessionId).toBeUndefined();
    expect(chat.pendingPrompt).toBe(false);
});

test.each([true, false])('initial acknowledgements preserve selection and composer (newest resolves first: %s)', async (newestFirst) => {
    const first = deferred();
    const second = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await send('first');
    const firstId = chat.currentSessionId;
    await act(async () => { await chat.createSession(); });
    await send('second');
    expect(chat.currentSessionId).not.toBe(firstId);
    expect(chat.sessions.filter((session) => session.isPending)).toHaveLength(2);
    const image = { id: 'image', name: 'image.png', mimeType: 'image/png', data: 'data' };
    act(() => { chat.setInput('unsent'); chat.addImages([image]); });
    if (newestFirst) {
        await act(async () => second.resolve({ sessionId: 'session-b' }));
        await act(async () => first.resolve({ sessionId: 'session-a' }));
    } else {
        const secondId = chat.currentSessionId;
        await act(async () => first.resolve({ sessionId: 'session-a' }));
        expect(chat.currentSessionId).toBe(secondId);
        expect(chat.pendingPrompt).toBe(true);
        await act(async () => second.resolve({ sessionId: 'session-b' }));
    }
    expect(chat.currentSessionId).toBe('session-b');
    expect(chat.pendingPrompt).toBe(true);
    expect(chat.input).toBe('unsent');
    expect(chat.images).toEqual([image]);
    expect(chat.sessions.map((session) => session.sessionId).sort()).toEqual(['session-a', 'session-b']);
});

test.each(['active', 'ending'])('first receipt preserves %s composition, chips and undo history', async phase => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    await send('first');
    insertChip();
    const prefix = chat.input;
    jest.useFakeTimers();
    try {
        const composition = getComposition();
        act(() => {
            composition.begin([prefix.length, prefix.length]);
            composition.update(prefix + 'ni');
            if (phase === 'ending') {
                composition.update(prefix + '你');
                composition.end(prefix + '你');
            }
        });
        await act(async () => request.resolve({ sessionId: 'actual' }));
        expect(chat.currentSessionId).toBe('actual');
        expect(chat.input).toBe(prefix + (phase === 'active' ? 'ni' : '你'));
        act(() => {
            if (phase === 'active') getComposition().end(prefix + '你');
            jest.runOnlyPendingTimers();
        });
        expect(chat.input).toBe(prefix + '你');
        expect(chat.composerChips?.[0].selectionId).toBe('a');
        act(() => { expect(chat.undoSelectionEdit?.()).toBe(true); });
        expect(chat.input).toBe(prefix);
        act(() => { expect(chat.undoSelectionEdit?.()).toBe(true); });
        expect(chat.input).toBe('');
    } finally {
        jest.useRealTimers();
    }
});

test.each([
    { selection: true, phase: 'active' }, { selection: true, phase: 'ending' },
    { selection: false, phase: 'active' }, { selection: false, phase: 'ending' },
])('send failure preserves the next $phase composition (selection: $selection)', async ({ selection, phase }) => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    if (selection) {
        (api.fetchState as jest.Mock).mockResolvedValueOnce({ activeAgentName: 'agent-a', selectionProtocolVersion: 2 });
        insertChip();
        await act(async () => { void chat.sendMessage(); });
    } else await send('first');
    jest.useFakeTimers();
    try {
        const composition = getComposition();
        act(() => {
            composition.begin();
            composition.update('ni');
            if (phase === 'ending') composition.end('你');
        });
        const error = Object.assign(new Error('conflict'), { status: 409, body: { code: 'SEND_CONFLICT' } });
        await act(async () => request.reject(error));
        expect(chat.input).toBe(phase === 'active' ? 'ni' : '你');
        act(() => {
            if (phase === 'active') getComposition().end('你');
            jest.runOnlyPendingTimers();
        });
        expect(chat.input).toBe('你');
        expect(chat.composerChips).toEqual([]);
        if (selection) {
            act(() => chat.setInput(''));
            act(() => chat.recoverSelection?.());
            expect(chat.composerChips?.[0].selectionId).toBe('a');
        }
    } finally {
        jest.useRealTimers();
    }
});

test('a failed initial request leaves a newer pending conversation intact', async () => {
    const first = deferred();
    const second = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await send('first');
    await act(async () => { await chat.createSession(); });
    await send('second');
    const secondId = chat.currentSessionId;
    await act(async () => first.reject(new Error('creation failed')));
    expect(chat.currentSessionId).toBe(secondId);
    expect(chat.pendingPrompt).toBe(true);
    expect(chat.sessions).toHaveLength(1);
    await act(async () => second.resolve({ sessionId: 'session-b' }));
});

test('a failed active creation returns to a draft that can start a fresh session', async () => {
    mockSendPrompt.mockRejectedValueOnce(new Error('creation failed'));
    await send('first');
    expect(chat.isDraftSession).toBe(true);
    expect(chat.pendingPrompt).toBe(false);
    expect(chat.sessions).toEqual([]);
    await send('retry');
    expect(mockSendPrompt).toHaveBeenLastCalledWith('retry', true, undefined, [], undefined, undefined, undefined,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));
    expect(chat.currentSessionId).toBe('session-a');
});

test.each(['active', 'draft', 'pending'])('creation failure preserves queued messages with %s selected', async (selection) => {
    const first = deferred();
    const retry = deferred();
    const newer = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise);
    await send('first');
    const provisionalId = chat.currentSessionId;
    const image = { id: 'queued-image', name: 'queued.png', mimeType: 'image/png', data: 'queued-data' };
    act(() => {
        chat.selectWelcomePrompt({ title: 'Memory', prompt: 'queued-one' }, 'memory-tuning-assistant');
        chat.addImages([image]);
    });
    await act(async () => { await chat.sendMessage(); });
    await send('queued-two');
    expect(chat.queuedCount).toBe(2);

    if (selection !== 'active') await act(async () => { await chat.createSession(); });
    if (selection === 'pending') {
        mockSendPrompt.mockReturnValueOnce(newer.promise);
        await send('newer');
    }
    const selectedId = chat.currentSessionId;
    act(() => { chat.setInput('unsent'); chat.addImages([image]); });
    mockSendPrompt.mockReturnValueOnce(retry.promise);
    await act(async () => first.reject(new Error('creation failed')));
    expect(mockSendPrompt).toHaveBeenLastCalledWith('queued-one', true, undefined, [image], undefined, undefined, 'memory-tuning-assistant',
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));
    expect(chat.currentSessionId).toBe(selectedId);
    expect(chat.isDraftSession).toBe(selection === 'draft');
    expect(chat.sessions.some((session) => session.sessionId === provisionalId)).toBe(true);

    await act(async () => retry.resolve({ sessionId: 'session-a' }));
    expect(chat.currentSessionId).toBe(selection === 'active' ? 'session-a' : selectedId);
    expect(chat.input).toBe('unsent');
    expect(chat.images).toEqual([image]);
    await select('session-a');
    expect(chat.queuedPrompts.map((prompt) => prompt.text)).toEqual(['queued-two']);
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenLastCalledWith('queued-two', false, 'session-a', [], undefined, undefined, undefined,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal)));
    expect(chat.queuedCount).toBe(0);
    expect(mockSendPrompt).toHaveBeenCalledTimes(selection === 'pending' ? 4 : 3);
    if (selection === 'pending') await act(async () => newer.resolve({ sessionId: 'session-b' }));
});

test('queued messages survive consecutive creation failures', async () => {
    const first = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise);
    await send('first');
    await send('queued-one');
    await send('queued-two');
    mockSendPrompt.mockRejectedValueOnce(new Error('retry failed'));
    await act(async () => first.reject(new Error('creation failed')));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(3));
    expect(mockSendPrompt.mock.calls.slice(1).map((call) => call.slice(0, 3))).toEqual([
        ['queued-one', true, undefined],
        ['queued-two', true, undefined],
    ]);
    expect(chat.currentSessionId).toBe('session-a');
    expect(chat.queuedCount).toBe(0);
});

test('cancelling a queued creation still waits for its real ID after the failed request finishes cleanup', async () => {
    const first = deferred();
    const retry = deferred();
    const refresh = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    await send('first');
    await send('queued-one');
    await send('queued-two');
    (api.fetchState as jest.Mock).mockReturnValueOnce(refresh.promise);
    await act(async () => first.reject(new Error('creation failed')));
    expect(mockSendPrompt).toHaveBeenCalledTimes(2);
    await act(async () => refresh.resolve({ sessionId: 'unused' }));
    await act(async () => { void chat.cancelMessage(); });
    expect(api.cancelPrompt).not.toHaveBeenCalled();
    expect(chat.queuedCount).toBe(0);
    await act(async () => retry.resolve({ sessionId: 'session-a' }));
    expect(api.cancelPrompt).toHaveBeenCalledWith('session-a');
    expect(chat.pendingPrompt).toBe(false);
    expect(mockSendPrompt).toHaveBeenCalledTimes(2);
});

test.each(['memory-tuning-assistant', 'slow-card-analysis-assistant'] as const)('queued %s messages follow their original session even when SSE completes before its acknowledgement', async (preset) => {
    const first = deferred();
    mockSendPrompt.mockReturnValueOnce(first.promise);
    await send('first');
    act(() => chat.selectWelcomePrompt({ title: 'Assistant', prompt: 'queued' }, preset));
    await act(async () => { await chat.sendMessage(); });
    expect(chat.queuedCount).toBe(1);
    await act(async () => { await chat.createSession(); });
    emit({ type: 'message_added', sessionId: 'session-a', message: { id: 'a', role: 'assistant', content: [] } });
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    expect(mockSendPrompt).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve({ sessionId: 'session-a' }));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(2));
    expect(mockSendPrompt).toHaveBeenLastCalledWith('queued', false, 'session-a', [], undefined, undefined, preset,
        { expectedAgent: 'agent-a' }, expect.any(AbortSignal));
    expect(chat.isDraftSession).toBe(true);
    expect(chat.queuedCount).toBe(0);
    await select('session-a');
    expect(chat.messages[0].id).toBe('a');
});

test('a fast completed initial reply stays completed after acknowledgement', async () => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    await send('first');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    await act(async () => request.resolve({ sessionId: 'session-a' }));
    expect(chat.pendingPrompt).toBe(false);
    expect(chat.sessions[0].status).toBe('completed');
});

test('independent background queues run without waiting for another session acknowledgement', async () => {
    await send('first');
    await send('queued-a1');
    await send('queued-a2');
    await act(async () => { await chat.createSession(); });
    mockSendPrompt.mockResolvedValueOnce({ sessionId: 'session-b' });
    await send('second');
    await send('queued-b');
    const queuedA = deferred();
    mockSendPrompt.mockReturnValueOnce(queuedA.promise).mockResolvedValueOnce({ sessionId: 'session-b' });
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    emit({ type: 'prompt_status', sessionId: 'session-b', pendingPrompt: false });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(4));
    expect(mockSendPrompt.mock.calls[3].slice(0, 3)).toEqual(['queued-b', false, 'session-b']);
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false });
    expect(mockSendPrompt).toHaveBeenCalledTimes(4);
    await act(async () => queuedA.resolve({ sessionId: 'session-a' }));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(5));
    expect(mockSendPrompt.mock.calls[4].slice(0, 3)).toEqual(['queued-a2', false, 'session-a']);
});

test('a workspace pause holds queued prompts until an explicit resume in that conversation', async () => {
    await send('inspect the workspace');
    emit({ type: 'message_added', sessionId: 'session-a', message: { id: 'paused', role: 'assistant', content: [], startedAt: 1 } });
    await send('queued follow-up');
    emit({ type: 'prompt_status', sessionId: 'session-a', pendingPrompt: false, completionStatus: 'workspace_interference' });
    expect(chat.queuedCount).toBe(1);
    expect(mockSendPrompt).toHaveBeenCalledTimes(1);
    const resume = chat.resumeWorkspaceAnalysis;
    act(() => chat.setInput('draft'));
    expect(chat.resumeWorkspaceAnalysis).toBe(resume);
    await act(async () => { await resume(); });
    expect(mockSendPrompt).toHaveBeenCalledTimes(2);
    expect(mockSendPrompt.mock.calls[1].slice(0, 3)).toEqual([expect.stringMatching(/workspace|工作区/iu), false, 'session-a']);
});

test('cancelling an initial request waits for its real ID and does not cancel the new draft', async () => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    await send('first');
    await send('queued');
    await act(async () => { void chat.cancelMessage(); });
    expect(api.cancelPrompt).not.toHaveBeenCalled();
    expect(chat.queuedCount).toBe(0);
    await act(async () => { await chat.createSession(); });
    await act(async () => request.resolve({ sessionId: 'session-a' }));
    expect(api.cancelPrompt).toHaveBeenCalledWith('session-a');
    expect(chat.isDraftSession).toBe(true);
    expect(chat.pendingPrompt).toBe(false);
    expect(mockSendPrompt).toHaveBeenCalledTimes(1);
});

test('rename updates only the saved title without changing active messages or generation', async () => {
    await send('first');
    const session = chat.sessions[0];
    const messages = chat.messages;
    const pendingPrompt = chat.pendingPrompt;
    (api.renameSession as jest.Mock).mockResolvedValue({ ok: true, agentId: 'agent-a', sessionId: session.sessionId, title: 'New title' });
    await act(async () => { await chat.renameSession(session, 'New title'); });
    expect(api.renameSession).toHaveBeenCalledWith(session.sessionId, 'New title', 'agent-a');
    expect(chat.sessions[0].title).toBe('New title');
    expect(chat.currentSessionId).toBe(session.sessionId);
    expect(chat.messages).toBe(messages);
    expect(chat.pendingPrompt).toBe(pendingPrompt);
    expect(api.loadSession).not.toHaveBeenCalled();
});

test('rename failure remains visible to the editor and leaves the old title intact', async () => {
    await send('first');
    const session = chat.sessions[0];
    (api.renameSession as jest.Mock).mockRejectedValue(new Error('Save failed'));
    await act(async () => { await expect(chat.renameSession(session, 'New title')).rejects.toThrow('Save failed'); });
    expect(chat.sessions[0].title).toBe(session.title);
});

test('a delayed first rename acknowledgement cannot overwrite a newer saved title', async () => {
    await send('first');
    const session = chat.sessions[0];
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    (api.renameSession as jest.Mock)
        .mockReturnValueOnce(new Promise((done) => { resolveFirst = done; }))
        .mockReturnValueOnce(new Promise((done) => { resolveSecond = done; }));
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => { first = chat.renameSession(session, 'First title'); second = chat.renameSession(session, 'Latest title'); });
    const reply = (title: string) => ({ ok: true, agentId: 'agent-a', sessionId: session.sessionId, title });
    await act(async () => { resolveSecond(reply('Latest title')); await second; });
    expect(chat.sessions[0].title).toBe('Latest title');
    await act(async () => { resolveFirst(reply('First title')); await first; });
    expect(chat.sessions[0].title).toBe('Latest title');
});

test('late rename acknowledgement cannot affect another Agent with the same session ID', async () => {
    await send('first');
    const session = chat.sessions[0];
    let resolve!: (value: unknown) => void;
    (api.renameSession as jest.Mock).mockReturnValue(new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    act(() => { pending = chat.renameSession(session, 'Old owner title'); });
    emit({ type: 'state', state: { activeAgentName: 'agent-b' } });
    await act(async () => { resolve({ ok: true, agentId: 'agent-a', sessionId: session.sessionId, title: 'Old owner title' }); await pending; });
    expect(chat.sessions).toEqual([]);
    expect(chat.activeAgentName).toBe('agent-b');
});

test('a stale creation acknowledgement cannot restore sessions after switching agents', async () => {
    const request = deferred();
    mockSendPrompt.mockReturnValueOnce(request.promise);
    await send('first');
    emit({ type: 'state', state: { activeAgentName: 'agent-b' } });
    await act(async () => request.resolve({ sessionId: 'session-a' }));
    expect(chat.sessions).toEqual([]);
    expect(chat.isDraftSession).toBe(true);
});

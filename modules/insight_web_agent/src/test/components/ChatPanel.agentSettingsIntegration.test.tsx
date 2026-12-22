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
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'crypto';
import '@testing-library/jest-dom';
import * as api from '../../api';
import { ChatStateProvider, useChatState } from '../../hooks/useChatState';
import { ChatPanel } from '../../components/ChatPanel';
import { SelectionBridge } from '../../bridge/selectionBridge';
import { SessionSidebar } from '../../components/SessionSidebar';

jest.mock('antd', () => ({
    Modal: ({ children, footer, title }: any) => <section aria-label={title} role="dialog">{children}{footer}</section>,
    Drawer: ({ children, open, title }: any) => open ? <section aria-label="Agent Settings"><h2>{title}</h2>{children}</section> : null,
    message: {
        error: jest.fn(),
        success: jest.fn(),
        warning: jest.fn(),
    },
}));

jest.mock('@insight/lib/components', () => ({
    Alert: ({ message }: any) => <div role="alert">{message}</div>,
    Checkbox: jest.requireActual('antd').Checkbox,
    // Sidebar now uses the real menu primitive; keep this integration's form mocks unchanged.
    Dropdown: jest.requireActual('antd').Dropdown,
    Button: ({ children, size: _size, type: _buttonType, ...props }: any) => <button {...props} type="button">{children}</button>,
    Input: (props: any) => <input {...props} />,
    InputNumber: ({ onChange, value, ...props }: any) => <input {...props} onChange={(event) => onChange(Number(event.target.value))} type="number" value={value} />,
    PasswordInput: (props: any) => <input {...props} type="password" />,
    Select: ({ onChange, options, value, width: _width, ...props }: any) => (
        <select
            aria-label={props['aria-label'] ?? 'select'}
            disabled={props.disabled}
            id={props.id}
            onChange={(event) => onChange(event.target.value)}
            value={value}
        >
            {options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
    ),
    Tooltip: ({ children, title }: any) => (
        <>
            {children}
            {title ? <span role="tooltip">{title}</span> : null}
        </>
    ),
}), { virtual: true });

jest.mock('@insight/lib/icon/Icon', () => ({
    DeleteIcon: () => <span>delete-icon</span>,
    CopyOutlinedIcon: () => <span />,
}), { virtual: true });

jest.mock('react-markdown', () => {
    const React = require('react');
    return {
        __esModule: true,
        default: ({ children }: { children: string }) => React.createElement('span', null, children),
    };
});

jest.mock('remark-gfm', () => ({
    __esModule: true,
    default: jest.fn(),
}));

jest.mock('../../env', () => ({
    apiUrl: (path: string) => path,
    capabilityAuthHeaders: () => ({}),
    eventsUrl: () => '/api/events',
}));

jest.mock('../../api', () => ({
    ApiRequestError: jest.requireActual('../../api').ApiRequestError,
    isBackendUnavailableError: jest.fn(() => false),
    cancelPrompt: jest.fn(),
    createSession: jest.fn(),
    deleteSession: jest.fn(),
    exportSession: jest.fn(),
    fetchAgentConfig: jest.fn(),
    fetchAgents: jest.fn(),
    fetchSessions: jest.fn(),
    fetchState: jest.fn(),
    loadSession: jest.fn(),
    respondPermission: jest.fn(),
    refreshAgents: jest.fn(),
    removeAgentServer: jest.fn(),
    saveAgentServersConfig: jest.fn(),
    saveAgentSessionConfig: jest.fn(),
    saveBuiltinAgentConfig: jest.fn(),
    sendPrompt: jest.fn(),
    setSessionMode: jest.fn(),
    setSessionModel: jest.fn(),
    switchAgent: jest.fn(),
}));

const mockFetchState = api.fetchState as jest.Mock;
const mockFetchSessions = api.fetchSessions as jest.Mock;
const mockLoadSession = api.loadSession as jest.Mock;
const mockFetchAgentConfig = api.fetchAgentConfig as jest.Mock;
const mockFetchAgents = api.fetchAgents as jest.Mock;
const mockSaveAgentServersConfig = api.saveAgentServersConfig as jest.Mock;
const mockSendPrompt = api.sendPrompt as jest.Mock;

const previousAssistantReply = 'previous assistant reply that must stay visible';

const snapshot = {
    activeAgentName: 'OpenCode',
    agentServers: [
        { name: 'OpenCode', command: 'opencode', args: ['acp'], env: {} },
        { name: 'Claude', command: 'claude', args: ['--print'], env: {} },
    ],
    builtinAgent: { schemaVersion: 1, name: 'msinsight-native' as const, provider: 'openai', model: 'cx/gpt-5.5', baseUrl: 'http://127.0.0.1:19099/v1', apiKey: '' },
    sessionConfig: {
        requestTimeoutMs: 30000,
        promptRequestTimeoutMs: 300000,
        permissionRequestTimeoutMs: 300000,
        defaultAllowlist: {
            includeDocsRoot: true,
            includeAgentWorkspaceRoot: true,
            includeProjectRoot: true,
            extraPaths: [],
        },
    },
};

interface FakeEventSourceInstance {
    url: string;
    onmessage: ((event: MessageEvent) => void) | null;
    close: jest.Mock;
    emit: (data: unknown) => void;
}

const fakeEventSourceInstances: FakeEventSourceInstance[] = [];
const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

function FakeEventSource(this: FakeEventSourceInstance, url: string): void {
    this.url = url;
    this.onmessage = null;
    this.close = jest.fn();
    this.emit = (data: unknown): void => {
        this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
    };
    fakeEventSourceInstances.push(this);
}

const ChatStateProbe = (): JSX.Element => {
    const { activeAgentName, agentServers, currentSessionId } = useChatState();
    return (
        <div>
            <output aria-label="active agent">{activeAgentName ?? ''}</output>
            <output aria-label="agent servers">{agentServers.map((agent) => agent.name).join(',')}</output>
            <output aria-label="current session">{currentSessionId ?? ''}</output>
        </div>
    );
};

beforeEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
    fakeEventSourceInstances.length = 0;
    (globalThis as any).EventSource = FakeEventSource;
    (HTMLElement.prototype as any).scrollTo = jest.fn();

    mockFetchState.mockResolvedValue({
        initialized: true,
        activeAgentName: 'OpenCode',
        agentServers: [{ name: 'OpenCode' }],
        availableCommands: [],
        availableSkills: [],
        configOptions: [],
    });
    mockFetchSessions.mockResolvedValue([{ sessionId: 'session-open', title: 'Open session', updatedAt: 'Earlier' }]);
    mockLoadSession.mockResolvedValue({
        messages: [{ id: 'assistant-1', role: 'assistant', content: [{ id: 'text-1', type: 'text', text: previousAssistantReply }] }],
        configOptions: [],
        pendingPrompt: false,
    });
    mockFetchAgentConfig.mockResolvedValue(JSON.parse(JSON.stringify(snapshot)));
    mockFetchAgents.mockResolvedValue({
        activeAgentName: 'OpenCode',
        agentServers: [{ name: 'OpenCode' }, { name: 'Claude' }],
        discoveryLoading: false,
    });
    mockSaveAgentServersConfig.mockResolvedValue({ ok: true, snapshot: { ...snapshot, activeAgentName: 'Claude' } });
    mockSendPrompt.mockResolvedValue({ ok: true, sessionId: 'session-claude' });
});

afterEach(() => {
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    else Reflect.deleteProperty(globalThis, 'crypto');
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

test('releasing selected reply text appends plain text and preserves the draft chip and undo', async () => {
    const connect = jest.spyOn(SelectionBridge.prototype, 'connect');
    const { container, unmount } = render(<ChatStateProvider><ChatPanel /></ChatStateProvider>);
    const reply = await screen.findByText(previousAssistantReply);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    act(() => connect.mock.calls[0][0].insert([{
        id: 'op',
        title: 'Add',
        module: 'timeline',
        viewKey: 'timeline.slice',
        evidenceState: 'live',
        scope: { mode: 'point' },
        source: { dataFormat: 'db', parseState: 'ready', targets: [{ projectKey: 'p', generation: 1, role: 'primary' }] },
    }], { ambient: { activeProjectKey: 'p' }, projects: [], scopeVersion: 1, compareRevision: 1 }));
    expect(input).toHaveValue('# Add ');
    const before = input.value + 'explain';
    fireEvent.change(input, { target: { value: before } });
    const range = document.createRange();
    fireEvent.mouseDown(reply, { button: 0 });
    range.setStart(reply.childNodes[0], 9);
    range.setEnd(reply.childNodes[0], 24);
    const selection = window.getSelection();
    if (!selection) throw new Error('Selection unavailable');
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event('selectionchange'));
    expect(document.querySelector('.insight-insert-selection')).toBeNull();
    expect(fireEvent.contextMenu(reply)).toBe(true);
    expect(document.querySelector('.insight-insert-selection')).toBeNull();
    fireEvent.mouseUp(document.body, { button: 0 });
    expect(screen.getByRole('button', { name: 'Add to Insight Chat' })).toHaveAttribute('title', 'Append to input');
    fireEvent.click(screen.getByRole('button', { name: 'Add to Insight Chat' }));
    expect(input).toHaveValue(before + '\nassistant reply');
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([input.value.length, input.value.length]);
    expect(container.querySelectorAll('[data-chip]')).toHaveLength(1);
    expect(container.querySelector('[data-chip="op"]')).toHaveTextContent('# Add');
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input).toHaveValue(before);
    input.setSelectionRange(6, 6);
    expect(fireEvent.keyDown(input, { key: 'Backspace', keyCode: 229 })).toBe(true);
    fireEvent.change(input, { target: { value: '# Addexplain', selectionStart: 5, selectionEnd: 5 } });
    expect(container.querySelector('[data-chip="op"]')).toHaveTextContent('# Add');
    fireEvent.keyDown(input, { key: 'Backspace', keyCode: 229 });
    expect(input).toHaveValue('explain');
    expect(container.querySelector('[data-chip]')).toBeNull();
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input).toHaveValue('# Addexplain');
    expect(container.querySelector('[data-chip="op"]')).toHaveTextContent('# Add');
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input).toHaveValue(before);
    expect(container.querySelector('[data-chip="op"]')).toHaveTextContent('# Add');
    expect(mockSendPrompt).not.toHaveBeenCalled();
    await act(async () => unmount());
});

test('loads welcome pickers before the first prompt and preserves draft mode when changing models', async () => {
    const configOptions = [
        { id: 'mode', category: 'mode', type: 'select', currentValue: 'default', options: [
            { value: 'default', name: 'Agent' }, { value: 'plan', name: 'Plan' },
        ] },
        { id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [
            { value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' },
        ] },
    ];
    mockFetchSessions.mockResolvedValue([]);
    mockFetchAgents.mockResolvedValue({ activeAgentName: 'OpenCode', agentServers: [{ name: 'OpenCode' }], discoveryLoading: false });
    mockFetchState.mockResolvedValue({ initialized: false, activeAgentName: 'OpenCode', configOptions: [] });
    render(<ChatStateProvider><ChatPanel /></ChatStateProvider>);

    await waitFor(() => expect(mockFetchAgents).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Loading...' })).toBeDisabled();

    const readyState = { initialized: true, activeAgentName: 'OpenCode', configOptions };
    mockFetchState.mockResolvedValue(readyState);
    act(() => fakeEventSourceInstances[0].emit({ type: 'state', state: readyState }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Model A' })).toBeEnabled();
    expect(mockSendPrompt).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Plan' }));
    expect(api.setSessionMode).not.toHaveBeenCalled();

    const modelResponse = { configOptions: configOptions.map((option) => option.id === 'model' ? { ...option, currentValue: 'model-b' } : option) };
    (api.setSessionModel as jest.Mock).mockResolvedValue(modelResponse);
    fireEvent.click(screen.getByRole('button', { name: 'Model A' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Model B' }));
    await waitFor(() => expect(api.setSessionModel).toHaveBeenCalledWith('model-b', undefined));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model B' })).toBeEnabled());
    act(() => fakeEventSourceInstances[0].emit({ type: 'state', state: { ...readyState, ...modelResponse } }));
    expect(screen.getByRole('button', { name: 'Plan' })).toBeEnabled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledWith('hello', true, undefined, [], 'plan', undefined, undefined,
        { expectedAgent: 'OpenCode' }, expect.any(AbortSignal)));

    act(() => fakeEventSourceInstances[0].emit({ type: 'state', state: { ...readyState, activeAgentName: 'Claude' } }));
    expect(screen.getByRole('button', { name: 'Agent' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Plan' })).not.toBeInTheDocument();
});

test.each([
    [false, false],
    [true, false],
    [true, true],
])('counts processing time through the final output (timeline: %s, first text via delta: %s)', async (withTimeline, firstTextViaDelta) => {
    const sessionId = 'session-open';
    mockSendPrompt.mockResolvedValueOnce({ ok: true, sessionId });
    render(<ChatStateProvider><ChatPanel /></ChatStateProvider>);
    await screen.findByText(previousAssistantReply);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'analyze data' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));

    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const events = fakeEventSourceInstances[0];
    act(() => {
        events.emit({ type: 'message_added', sessionId, message: { id: 'timed-reply', role: 'assistant', content: [] } });
        events.emit({ type: 'prompt_status', sessionId, pendingPrompt: true });
    });
    now = 4000;
    act(() => {
        if (withTimeline) {
            events.emit({ type: 'message_content_added', sessionId, id: 'timed-reply', block: { id: 'thought', type: 'thinking', text: 'Inspecting data', startedAt: 1000 } });
        }
        if (firstTextViaDelta) {
            events.emit({ type: 'message_content_added', sessionId, id: 'timed-reply', block: { id: 'answer', type: 'text', text: ' ' } });
        }
    });
    expect(document.querySelector('.thinking-sparkle')).toBeInTheDocument();

    now = 6000;
    act(() => {
        events.emit(firstTextViaDelta
            ? { type: 'message_content_delta', sessionId, id: 'timed-reply', blockId: 'answer', blockType: 'text', delta: 'First answer' }
            : { type: 'message_content_added', sessionId, id: 'timed-reply', block: { id: 'answer', type: 'text', text: 'First answer' } });
    });
    expect(screen.getByText('Processing for 5.0s')).toBeVisible();
    expect(document.querySelector('.thinking-sparkle')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();

    now = 9000;
    act(() => events.emit({ type: 'message_content_delta', sessionId, id: 'timed-reply', blockId: 'answer', blockType: 'text', delta: ' continues streaming' }));
    expect(screen.getByText(/First answer continues streaming/)).toBeVisible();
    expect(screen.getByText('Processing for 8.0s')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();

    now = 12000;
    act(() => events.emit({ type: 'prompt_status', sessionId, pendingPrompt: false }));
    expect(screen.getByText('Time taken 11s')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
});

test.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
])('ends thinking after a configuration error (new session: %s, completion before HTTP response: %s)', async (newSession, completionFirst) => {
    const sessionId = newSession ? 'new-session' : 'session-open';
    if (newSession) mockFetchSessions.mockResolvedValue([]);
    let resolvePrompt!: (value: { ok: boolean; sessionId: string }) => void;
    mockSendPrompt.mockImplementationOnce(() => new Promise((resolve) => { resolvePrompt = resolve; }));
    render(<ChatStateProvider><ChatPanel /><ChatStateProbe /></ChatStateProvider>);
    if (newSession) {
        await waitFor(() => expect(mockFetchSessions).toHaveBeenCalled());
    } else {
        await screen.findByText(previousAssistantReply);
    }
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'analyze data' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();

    const error = 'Error: AI SDK runtime is not configured. Set MSINSIGHT_NATIVE_API_KEY.';
    const finishPrompt = (): void => {
        const events = fakeEventSourceInstances[0];
        events.emit({ type: 'message_added', sessionId, message: { id: 'request-1', role: 'user', content: [{ id: 'request-text', type: 'text', text: 'analyze data' }] } });
        events.emit({ type: 'message_added', sessionId, message: { id: 'reply-1', role: 'assistant', content: [] } });
        events.emit({ type: 'prompt_status', sessionId, pendingPrompt: true });
        events.emit({ type: 'message_content_added', sessionId, id: 'reply-1', block: { id: 'error-1', type: 'text', text: error } });
        events.emit({ type: 'prompt_status', sessionId, pendingPrompt: false });
    };
    if (completionFirst) act(finishPrompt);
    await act(async () => { resolvePrompt({ ok: true, sessionId }); });
    if (!completionFirst) {
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
        act(finishPrompt);
    }

    expect(await screen.findByText(error)).toBeVisible();
    expect(screen.queryByText(/^Thinking(?:\s|$)/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retry after configuring' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
});

test('settings save for the same agent preserves the visible conversation', async () => {
    mockSaveAgentServersConfig.mockResolvedValue({ ok: true });

    render(
        <ChatStateProvider>
            <SessionSidebar />
            <ChatPanel />
            <ChatStateProbe />
        </ChatStateProvider>,
    );

    expect(await screen.findByText(previousAssistantReply)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Agent settings' }));
    expect(await screen.findByText('Agent Configuration')).toBeVisible();
    fireEvent.change(await screen.findByLabelText('Command'), { target: { value: 'opencode-updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    act(() => {
        fakeEventSourceInstances[0].emit({
            type: 'state',
            state: {
                activeAgentName: 'OpenCode',
                agentServers: [{ name: 'OpenCode' }, { name: 'Claude' }],
            },
        });
    });

    expect(screen.getByLabelText('active agent')).toHaveTextContent('OpenCode');
    expect(screen.getByLabelText('agent servers')).toHaveTextContent('OpenCode,Claude');
    expect(screen.getByText(previousAssistantReply)).toBeVisible();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'prompt after event reload' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));
    expect(mockSendPrompt).toHaveBeenCalledWith('prompt after event reload', false, 'session-open', [], undefined, undefined, undefined,
        { expectedAgent: 'OpenCode' }, expect.any(AbortSignal));
});

test('removing the active agent synchronizes the native fallback even when its state event arrives first', async () => {
    render(<ChatStateProvider><SessionSidebar /><ChatPanel /><ChatStateProbe /></ChatStateProvider>);
    expect(await screen.findByText(previousAssistantReply)).toBeVisible();
    const activeAgentName = 'msinsight-native';
    (api.removeAgentServer as jest.Mock).mockImplementationOnce(async () => {
        const state = { initialized: true, activeAgentName };
        mockFetchState.mockResolvedValue(state);
        mockFetchSessions.mockResolvedValue([]);
        mockFetchAgents.mockResolvedValue({ activeAgentName, agentServers: [{ name: activeAgentName, available: true }] });
        fakeEventSourceInstances[0].emit({ type: 'state', state });
        return { ...snapshot, activeAgentName, agentServers: [] };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agent settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove agent “OpenCode”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByLabelText('agent servers')).toHaveTextContent(/^msinsight-native$/));
    expect(screen.getByLabelText('active agent')).toHaveTextContent(activeAgentName);
    expect(screen.getByLabelText('current session')).toBeEmptyDOMElement();
    expect(screen.queryByText(previousAssistantReply)).not.toBeInTheDocument();
    expect(api.deleteSession).not.toHaveBeenCalled();
});

test('removing an inactive agent updates the home picker without replacing the current conversation', async () => {
    mockFetchState.mockResolvedValue({ initialized: true, activeAgentName: 'OpenCode', agentCapabilities: { loadSession: true } });
    const active = { name: 'OpenCode', available: true };
    mockFetchAgents.mockResolvedValue({ activeAgentName: active.name, discoveryLoading: false, agentServers: [active, { name: 'Claude', available: true }] });
    (api.removeAgentServer as jest.Mock).mockImplementationOnce(async () => {
        mockFetchAgents.mockResolvedValue({ activeAgentName: active.name, discoveryLoading: false, agentServers: [active] });
        return { ...snapshot, agentServers: [snapshot.agentServers[0]] };
    });
    render(<ChatStateProvider><SessionSidebar /><ChatPanel /><ChatStateProbe /></ChatStateProvider>);
    expect(await screen.findByText(previousAssistantReply)).toBeVisible();
    expect(screen.getByLabelText('agent servers')).toHaveTextContent('OpenCode,Claude');
    mockLoadSession.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Agent settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove agent “Claude”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByLabelText('agent servers')).toHaveTextContent(/^OpenCode$/));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remove agent' })).not.toBeInTheDocument());
    expect(mockLoadSession).not.toHaveBeenCalled();
    expect(screen.getByLabelText('current session')).toHaveTextContent('session-open');
    expect(screen.getByText(previousAssistantReply)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
    await waitFor(() => expect(screen.getByText('Switch Agent')).toBeVisible());
    expect(screen.getByRole('option', { name: /OpenCode/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('option', { name: /Claude/ })).not.toBeInTheDocument();
});

test.each([false, true])('settings save-and-switch replaces the old conversation and routes the next prompt to the new session (SSE first: %s)', async (eventFirst) => {
    render(
        <ChatStateProvider>
            <SessionSidebar />
            <ChatPanel />
            <ChatStateProbe />
        </ChatStateProvider>,
    );

    expect(await screen.findByText(previousAssistantReply)).toBeVisible();
    expect(screen.getByLabelText('active agent')).toHaveTextContent('OpenCode');
    expect(screen.getByLabelText('current session')).toHaveTextContent('session-open');

    const newState = { initialized: true, activeAgentName: 'Claude' };
    mockFetchState.mockResolvedValue(newState);
    mockFetchAgents.mockResolvedValue({ activeAgentName: 'Claude', agentServers: [{ name: 'OpenCode' }, { name: 'Claude' }] });
    mockFetchSessions.mockResolvedValue([{ sessionId: 'session-claude', title: 'Claude session' }]);
    mockLoadSession.mockResolvedValue({
        messages: [{ id: 'claude-message', role: 'assistant', content: [{ type: 'text', text: 'Claude conversation' }] }],
    });
    mockSaveAgentServersConfig.mockImplementationOnce(async () => {
        if (eventFirst) {
            fakeEventSourceInstances[0].emit({ type: 'state', state: newState });
        }
        return { ok: true, snapshot: { ...snapshot, activeAgentName: 'Claude' } };
    });

    fireEvent.click(screen.getByRole('button', { name: 'Agent settings' }));
    expect(await screen.findByText('Agent Configuration')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Claude' }));
    fireEvent.click(screen.getByLabelText('Save and switch to selected agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('active agent')).toHaveTextContent('Claude'));
    expect(screen.getByLabelText('agent servers')).toHaveTextContent('OpenCode,Claude');
    expect(await screen.findByText('Claude conversation')).toBeVisible();
    expect(screen.queryByText(previousAssistantReply)).not.toBeInTheDocument();
    expect(screen.getByLabelText('current session')).toHaveTextContent('session-claude');

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'prompt after reload' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));
    expect(mockSendPrompt).toHaveBeenCalledWith('prompt after reload', false, 'session-claude', [], undefined, undefined, undefined,
        { expectedAgent: 'Claude' }, expect.any(AbortSignal));
});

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
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { message } from 'antd';
import '@testing-library/jest-dom';
import i18n from '@insight/lib/i18n';
import { ApiRequestError, removeAgentServer } from '../../api';
import { fetchAgentConfig, fetchBuiltinAgentModels, saveAgentServersConfig, saveAgentSessionConfig, saveBuiltinAgentConfig } from '../../api';
import { useChatState } from '../../hooks/useChatState';
import { AgentSettingsDialog } from '../../components/AgentSettingsDialog';
import { ChatPanel } from '../../components/ChatPanel';

jest.mock('antd', () => ({
    InputNumber: jest.requireActual('antd').InputNumber,
    Tooltip: jest.requireActual('antd').Tooltip,
    Drawer: ({ children, onClose, open, title }: any) => open ? <section aria-label="Agent Settings"><h2>{title}</h2><button aria-label="Close drawer" onClick={onClose} />{children}</section> : null,
    Modal: ({ children, footer, open, title }: any) => open ? <section aria-label={title} role="dialog">{children}{footer}</section> : null,
    message: {
        error: jest.fn(),
        success: jest.fn(),
        warning: jest.fn(),
    },
}));

jest.mock('@insight/lib/components', () => ({
    Alert: ({ message }: any) => <div role="alert">{message}</div>,
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Checkbox: ({ children, checked, onChange }: any) => (
        <label><input checked={checked} onChange={(event) => onChange({ target: { checked: event.target.checked } })} type="checkbox" />{children}</label>
    ),
    Input: (props: any) => <input {...props} />,
    InputNumber: jest.requireActual('@insight/lib/components/MIInput').MIInputNumber,
    PasswordInput: (props: any) => <input {...props} type="password" />,
    Select: ({ onChange, options, value, ...props }: any) => (
        <select aria-label={props['aria-label'] ?? 'select'} onChange={(event) => onChange(event.target.value)} value={value}>
            {options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
    ),
    Tooltip: ({ children, title, trigger, ...props }: any) => {
        if (trigger?.includes('focus')) {
            const ActualTooltip = jest.requireActual('@insight/lib/components/MITooltip').MITooltip;
            return <ActualTooltip {...props} title={title} trigger={trigger}>{children}</ActualTooltip>;
        }
        return <span>{children}{title ? <span role="tooltip">{title}</span> : null}</span>;
    },
}), { virtual: true });

jest.mock('@insight/lib/icon/Icon', () => ({
    SetIcon: () => <span>settings-icon</span>,
}), { virtual: true });

jest.mock('../../api', () => ({
    ApiRequestError: jest.requireActual('../../api').ApiRequestError,
    fetchAgentConfig: jest.fn(),
    fetchBuiltinAgentModels: jest.fn(),
    removeAgentServer: jest.fn(),
    saveAgentServersConfig: jest.fn(),
    saveAgentSessionConfig: jest.fn(),
    saveBuiltinAgentConfig: jest.fn(),
    isBackendUnavailableError: () => false,
}));

jest.mock('../../hooks/useChatState', () => ({
    useChatState: jest.fn(),
}));

// Jest 27 resolves this dependency to ESM. The headless editor tests don't move by grapheme.
jest.mock('@marijn/find-cluster-break', () => ({}), { virtual: true });

jest.mock('@uiw/react-codemirror', () => {
    const editor = jest.requireActual('@uiw/react-codemirror');
    return {
        ...editor,
        __esModule: true,
        default: ({ 'aria-label': label, onChange, value, extensions }: any) => (
            <textarea aria-label={label} value={value} onChange={(event) => {
                const state = editor.EditorState.create({ doc: value, extensions });
                const changes = { from: 0, to: state.doc.length, insert: event.target.value };
                onChange(state.update({ changes }).newDoc.toString());
            }} />
        ),
    };
});

const mockUseChatState = useChatState as jest.Mock;

jest.mock('../../components/Composer', () => ({
    Composer: () => <div>composer</div>,
}));

jest.mock('../../components/MessageList', () => ({
    MessageList: () => <div>messages</div>,
}));

const snapshot = {
    activeAgentName: 'OpenCode',
    agentServers: [
        { name: 'OpenCode', command: 'opencode', args: ['acp'], env: { ACP_DEBUG: '1' } },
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
            extraPaths: ['missing/path'],
        },
    },
};

const mockFetchAgentConfig = fetchAgentConfig as jest.Mock;
const mockSaveAgentServersConfig = saveAgentServersConfig as jest.Mock;
const mockSaveAgentSessionConfig = saveAgentSessionConfig as jest.Mock;
const mockSaveBuiltinAgentConfig = saveBuiltinAgentConfig as jest.Mock;

const renderChatPanelWithSettings = (): void => {
    render(<>
        <ChatPanel />
        <AgentSettingsDialog trigger={<button type="button">Open settings</button>} />
    </>);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
};

beforeEach(() => {
    mockUseChatState.mockReturnValue({
        sessions: [],
        messages: [],
        messagesRef: { current: null },
        notices: [],
        pendingPrompt: false,
        respondToPermission: jest.fn(),
        applyAgentConfigSnapshot: jest.fn(),
    });
    let freshSnapshot = JSON.parse(JSON.stringify(snapshot));
    mockFetchAgentConfig.mockResolvedValue(freshSnapshot);
    mockSaveAgentServersConfig.mockImplementation(async (config) => {
        freshSnapshot = { ...freshSnapshot, ...config };
        return { ok: true, snapshot: freshSnapshot };
    });
    mockSaveAgentSessionConfig.mockImplementation(async (sessionConfig) => {
        freshSnapshot = { ...freshSnapshot, sessionConfig };
        return { ok: true, snapshot: freshSnapshot };
    });
    mockSaveBuiltinAgentConfig.mockImplementation(async (builtinAgent) => {
        freshSnapshot = { ...freshSnapshot, builtinAgent };
        return { ok: true, snapshot: freshSnapshot };
    });
});

afterEach(() => {
    jest.clearAllMocks();
});

const openSettings = async (): Promise<void> => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByLabelText('Command');
};

test('a displayed backend error follows language changes without another request', async () => {
    mockFetchAgentConfig.mockRejectedValueOnce(new ApiRequestError(500, '/api/agent-config', {
        code: 'agent_config_read_failed', details: { cause: 'Untranslated diagnostic' },
    }));
    render(<AgentSettingsDialog open />);
    await screen.findByText('Agent settings could not be read. Check the local configuration files and permissions.');
    try {
        await act(async () => { await i18n.changeLanguage('zhCN'); });
        expect(screen.getByText('无法读取 Agent 设置，请检查本地配置文件及访问权限。')).toBeInTheDocument();
        expect(mockFetchAgentConfig).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Untranslated diagnostic')).not.toBeInTheDocument();
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test('save is disabled until config changes, and disabled again when edits are reverted', async () => {
    await openSettings();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'updated' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'opencode' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    await screen.findByRole('textbox', { name: 'Script configuration' });
    fireEvent.click(screen.getByRole('button', { name: 'Format' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Save and switch to selected agent'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('requires a valid new agent before saving session changes', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.change(screen.getByLabelText('Session operation timeout'), { target: { value: '40' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(screen.getByText('New agent name is required.')).toBeVisible();
    expect(screen.getByText('Command cannot be empty.')).toBeVisible();

    fireEvent.change(screen.getByLabelText('Session operation timeout'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Agent name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Session operation timeout')).toHaveValue('50');

    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith(expect.objectContaining({ requestTimeoutMs: 50000 }));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toContainEqual(
        expect.objectContaining({ name: 'Claude', command: 'claude' }),
    );
});

const timeoutFields = [
    ['Session operation timeout', 'requestTimeoutMs', 30],
    ['Prompt idle timeout', 'promptRequestTimeoutMs', 300],
    ['Permission timeout', 'permissionRequestTimeoutMs', 300],
] as const;

test('timeout defaults use seconds without making settings dirty, including reverted edits', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    for (const [label, , value] of timeoutFields) {
        const input = screen.getByLabelText(label);
        expect(input).toHaveValue(String(value));
        expect(input).toHaveAttribute('step', '1');
        expect(input).toHaveAccessibleDescription('s Whole seconds only: 1-3600 s.');
        expect(input).toHaveAttribute('aria-valuemin', '1');
        expect(input).toHaveAttribute('aria-valuemax', '3600');
        fireEvent.change(input, { target: { value: String(value + 1) } });
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
        fireEvent.change(input, { target: { value: String(value) } });
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    }
});

const revertedTimeouts = timeoutFields.flatMap(([label, field]) => [1, 45, 3600]
    .map(seconds => [label, field, seconds, seconds * 1000] as const));

test.each(revertedTimeouts)('timeout %s (%s) restores %s seconds without changing %s milliseconds', async (label, field, seconds, milliseconds) => {
    const sessionConfig = { ...snapshot.sessionConfig, [field]: milliseconds };
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, sessionConfig });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.change(input, { target: { value: String(seconds) } });
    fireEvent.blur(input);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Include docs root'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith({
        ...sessionConfig, defaultAllowlist: { ...sessionConfig.defaultAllowlist, includeDocsRoot: false },
    }));
});

const timeoutBoundaries = timeoutFields.flatMap(([label, field]) => [1, 3600].map(seconds => [label, field, seconds] as const));
test.each(timeoutBoundaries)('timeout %s (%s) accepts the inclusive boundary of %s seconds', async (label, field, seconds) => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: String(seconds) } });
    fireEvent.blur(input);
    expect(input).toHaveValue(String(seconds));
    expect(input).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith({ ...snapshot.sessionConfig, [field]: seconds * 1000 }));
});

test.each(timeoutFields)('timeout %s saves milliseconds and reopens in seconds', async (label, field) => {
    const stored = { ...snapshot, sessionConfig: { ...snapshot.sessionConfig } };
    mockFetchAgentConfig.mockImplementation(async () => structuredClone(stored));
    mockSaveAgentSessionConfig.mockImplementation(async (sessionConfig) => {
        stored.sessionConfig = sessionConfig;
        return { ok: true, snapshot: structuredClone(stored) };
    });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.change(screen.getByLabelText(label), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith({ ...snapshot.sessionConfig, [field]: 45000 }));
    await waitFor(() => expect(screen.queryByLabelText('Agent Settings')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByLabelText('Command');
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    expect(screen.getByLabelText(label)).toHaveValue('45');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test.each([
    ['001', 1000],
    [' 60 ', 60000],
    ['3600', 3600000],
])('timeout seconds %s use the same parser when typing and leaving the field', async (value, milliseconds) => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const input = screen.getByLabelText('Session operation timeout');
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).toHaveValue(String(milliseconds / 1000));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith({ ...snapshot.sessionConfig, requestTimeoutMs: milliseconds }));
});

test('timeout legacy fractions stay visible and require explicit correction before saving', async () => {
    const sessionConfig = { ...snapshot.sessionConfig, requestTimeoutMs: 1001, promptRequestTimeoutMs: 1, permissionRequestTimeoutMs: 0.5 };
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, sessionConfig });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    expect(screen.getByLabelText('Session operation timeout')).toHaveValue('1.001');
    expect(screen.getByLabelText('Prompt idle timeout')).toHaveValue('0.001');
    expect(screen.getByLabelText('Permission timeout')).toHaveValue('0.0005');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Include docs root'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    for (const [index, [label]] of timeoutFields.entries()) {
        fireEvent.change(screen.getByLabelText(label), { target: { value: String(index + 1) } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith({
        ...sessionConfig,
        requestTimeoutMs: 1000,
        promptRequestTimeoutMs: 2000,
        permissionRequestTimeoutMs: 3000,
        defaultAllowlist: { ...sessionConfig.defaultAllowlist, includeDocsRoot: false },
    }));
});

const invalidTimeouts = timeoutFields.flatMap(([label]) => [
    '', '0', '-1', '0.5', '1.5', '1.0', '3600.1', '3601', '2592000', 'abc', '1abc', '0x10', '+1', '1e3', '1e306', '1e309', '2147483.647',
].map(value => [label, value]));
test.each(invalidTimeouts)('timeout %s rejects invalid seconds %j before any save', async (label, value) => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/whole number of seconds \(s\) from 1 to 3600/);
    if (!value) expect(input).toHaveValue('');
    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Session Config' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('seconds (s)');
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(label), { target: { value: '2' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledTimes(1));
});

const invalidStoredTimeouts = timeoutFields.flatMap(([label, field]) => [1001, 500, 3601000, 2147483647]
    .map(milliseconds => [label, field, milliseconds] as const));
test.each(invalidStoredTimeouts)('timeout %s (%s) rejects stored %s milliseconds with session settings collapsed', async (_label, field, milliseconds) => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, sessionConfig: { ...snapshot.sessionConfig, [field]: milliseconds } });
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'updated' } });
    expect(screen.getByRole('button', { name: 'Session Config' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Session Config' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('from 1 to 3600');
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});

test.each([
    ['Session operation timeout', ['creating, opening, or deleting a chat', 'switching the mode or model', 'the action times out', 'does not limit how long the Agent can spend replying to a message']],
    ['Prompt idle timeout', ['After you send a message', 'tool progress, and status updates restart this wait', 'stops waiting for this reply', 'not a limit on the total conversation length']],
    ['Permission timeout', ['reading a file or running a command', 'allow or deny', 'the request expires', 'not automatically allowed']],
])('timeout %s help explains user actions on keyboard focus and pointer hover', async (label, messages) => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const help = screen.getByRole('button', { name: `About ${label}` });
    expect(help).toHaveAttribute('type', 'button');
    expect(help).not.toHaveAttribute('tabindex', '-1');
    act(() => help.focus());
    const tooltip = await screen.findByRole('tooltip');
    for (const text of messages) expect(tooltip).toHaveTextContent(text);
    expect(tooltip).not.toHaveTextContent(/\bACP\b|session\/prompt/);
    await waitFor(() => expect(tooltip.closest('.ant-tooltip')).not.toHaveClass('ant-tooltip-hidden'));
    act(() => help.blur());
    await waitFor(() => expect(tooltip.closest('.ant-tooltip')).toHaveClass('ant-tooltip-hidden'));
    fireEvent.mouseEnter(help);
    await waitFor(() => expect(tooltip.closest('.ant-tooltip')).not.toHaveClass('ant-tooltip-hidden'));
    for (const text of messages) expect(tooltip).toHaveTextContent(text);
    expect(tooltip).not.toHaveTextContent(/\bACP\b|session\/prompt/);
});

test.each([
    ['会话操作超时时间', ['新建、打开、删除对话', '切换模式或模型', '会提示该操作超时', '不是发送消息后等待回复的时间限制']],
    ['对话空闲超时时间', ['发送消息后', '工具执行进展或状态更新后会重新计时', '停止等待本次回复', '不是限制整段对话的总时长']],
    ['权限申请超时时间', ['读取文件、运行命令', '选择“允许”或“拒绝”', '本次请求失效', '不会自动允许']],
])('timeout Chinese %s help explains user actions and validation uses seconds', async (label, messages) => {
    await openSettings();
    await act(async () => { await i18n.changeLanguage('zhCN'); });
    try {
        fireEvent.click(screen.getByRole('button', { name: '会话配置' }));
        for (const label of ['会话操作超时时间', '对话空闲超时时间', '权限申请超时时间']) {
            expect(screen.getByRole('button', { name: `关于${label}` })).toBeInTheDocument();
            expect(screen.getByLabelText(label)).toHaveAccessibleDescription('s 仅支持 1-3600 秒的整数。');
        }
        const input = screen.getByLabelText('会话操作超时时间');
        fireEvent.change(input, { target: { value: '' } });
        expect(screen.getByRole('alert')).toHaveTextContent('秒（s）');
        expect(screen.getByRole('alert')).toHaveTextContent('1-3600 范围内的整数秒');
        const help = screen.getByRole('button', { name: `关于${label}` });
        act(() => help.focus());
        const tooltip = await screen.findByRole('tooltip');
        for (const text of messages) expect(tooltip).toHaveTextContent(text);
        expect(tooltip).not.toHaveTextContent(/\bACP\b|session\/prompt/);
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test.each(['MS Insight_Native', 'Add agent'])('asks before %s and can cancel or discard the edits', async (destination) => {
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'unsaved-command' } });
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: destination }));
    const modal = screen.getByRole('dialog');
    expect(modal).toHaveTextContent('Do you want to save your changes to OpenCode?');
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Command')).toHaveValue('unsaved-command');
    fireEvent.click(screen.getByRole('button', { name: destination }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: "Don't save" }));
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.getByLabelText('Command')).toHaveValue('opencode');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test.each(['MS Insight_Native', 'Add agent'])('saves the current agent before continuing to %s', async (destination) => {
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'saved-command' } });
    fireEvent.click(screen.getByRole('button', { name: destination }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('Agent name')).toHaveValue(destination === 'Add agent' ? '' : 'MS Insight_Native'));
    expect(screen.getByText('Agent Configuration')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.getByLabelText('Command')).toHaveValue('saved-command');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('preserves new agent drafts when cancelling and saves a draft before adding another', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Do you want to save your changes to Claude?');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Agent name')).toHaveValue('Claude');
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByLabelText('Agent name')).toHaveValue(''));
    expect(screen.getByRole('button', { name: 'Claude' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test.each(['Back', 'Cancel', 'Close drawer'])('protects unsaved changes on %s', async (closeButton) => {
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'unsaved-command' } });
    fireEvent.click(screen.getByRole('button', { name: closeButton }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Command')).toHaveValue('unsaved-command');
    fireEvent.click(screen.getByRole('button', { name: closeButton }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: "Don't save" }));
    expect(screen.queryByText('Agent Configuration')).not.toBeInTheDocument();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('failed validation stops navigation and shows errors beside each invalid field', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'OpenCode' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add arg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    for (const label of ['Agent name', 'Command', 'Arg 1', 'Env key 1']) {
        const input = screen.getByLabelText(label);
        expect(input).toHaveAttribute('aria-invalid', 'true');
        const error = document.getElementById(input.getAttribute('aria-describedby') ?? '');
        expect(error).toBeVisible();
        expect(input.parentElement).toContainElement(error);
    }
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    expect(screen.getByLabelText('Agent name')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText('Agent name must be unique.')).not.toBeInTheDocument();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('native provider uses shared dropdown options and required fields validate on blur', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    const provider = screen.getByLabelText('API Format');
    fireEvent.click(provider);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
        'OpenAI', 'OpenAI-compatible', 'Anthropic',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));
    expect(provider).toHaveTextContent('Anthropic');
    const input = screen.getByLabelText('Base URL');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(input, { target: { value: 'corrected' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
});

test('native fields trim on blur and submit clean values even without a blur event', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    const key = screen.getByLabelText('API key');
    const url = screen.getByLabelText('Base URL');
    fireEvent.change(key, { target: { value: '  test-key\u3000' } });
    fireEvent.change(url, { target: { value: '\t https://example.test/v1\u00a0' } });
    expect(key).toHaveValue('  test-key\u3000');
    fireEvent.blur(key);
    fireEvent.blur(url);
    expect(key).toHaveValue('test-key');
    expect(url).toHaveValue('https://example.test/v1');
    fireEvent.change(key, { target: { value: '  updated-key  ' } });
    fireEvent.change(url, { target: { value: ' https://example.test/v2 ' } });
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByRole('button', { name: 'Configure custom model' }));
    fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'manual' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add and select' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveBuiltinAgentConfig).toHaveBeenCalledWith(expect.objectContaining({
        apiKey: 'updated-key', baseUrl: 'https://example.test/v2', model: 'manual', models: [{ id: 'manual', name: 'manual' }],
    })));
});

test('native fields reject internal whitespace before fetching or saving and clear errors after correction', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    const key = screen.getByLabelText('API key');
    const url = screen.getByLabelText('Base URL');
    fireEvent.change(key, { target: { value: 'test key' } });
    fireEvent.change(url, { target: { value: 'https://example.test/v 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    expect(key).toHaveAccessibleDescription('The API key cannot contain whitespace.');
    expect(url).toHaveAccessibleDescription('The base URL cannot contain whitespace.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    fireEvent.change(key, { target: { value: 'test-key' } });
    fireEvent.change(url, { target: { value: 'https://example.test/v%201' } });
    expect(key).toHaveAttribute('aria-invalid', 'false');
    expect(url).toHaveAttribute('aria-invalid', 'false');
});

test('script mode normalizes model IDs and connection fields without rewriting text during edits', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' });
    const config = {
        provider: ' openai ',
        model: ' my-model ',
        models: [{ id: ' my-model ', name: ' My Model ' }],
        apiKey: '\tsecret\n',
        baseUrl: ' https://example.test/v1\n',
    };
    const fetchModels = screen.getByRole('button', { name: 'Fetch models from service' });
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...config, apiKey: 'invalid\nkey' }) } });
    fireEvent.click(fetchModels);
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    expect(screen.getByText('The API key cannot contain whitespace.')).toBeVisible();
    fireEvent.change(editor, { target: { value: JSON.stringify(config) } });
    expect(JSON.parse((editor as HTMLTextAreaElement).value)).toMatchObject({ model: '', models: [] });
    fireEvent.change(editor, { target: { value: JSON.stringify(config) } });
    expect(editor).toHaveValue(JSON.stringify(config));
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValueOnce({ models: [{ id: 'my-model', name: 'My Model' }, { id: 'other' }], truncated: false });
    fireEvent.click(fetchModels);
    const expected = { provider: 'openai', model: 'my-model', apiKey: 'secret', baseUrl: 'https://example.test/v1' };
    await waitFor(() => expect(fetchModels).toBeEnabled());
    expect(fetchBuiltinAgentModels).toHaveBeenCalledWith(expect.objectContaining(expected));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveBuiltinAgentConfig).toHaveBeenCalledWith(expect.objectContaining({
        ...expected, models: [{ id: 'my-model', name: 'My Model' }, { id: 'other' }],
    })));
});

test('native JSON editor preserves and saves a maintainable model catalog', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' });
    const config = JSON.parse((editor as HTMLTextAreaElement).value);
    expect(config.models).toEqual([{ id: snapshot.builtinAgent.model, name: snapshot.builtinAgent.model }]);
    const models = [{ id: snapshot.builtinAgent.model, name: 'Default' }, { id: 'second-model', name: 'Second' }];
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...config, models }) } });
    fireEvent.click(screen.getAllByRole('tab').find((tab) => tab.textContent !== 'Script configuration')!);
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    expect(JSON.parse((await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement).value).models).toEqual(models);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveBuiltinAgentConfig).toHaveBeenCalledWith(expect.objectContaining({ model: snapshot.builtinAgent.model, models })));
});

test.each([
    ['Command', 'enter only opencode', '命令', '只填 opencode'],
    ['Args', 'in order, one per row', '参数', '按顺序添加，每行一个'],
    ['Env', 'variable name (such as OPENAI_API_KEY)', '环境变量', '右侧填对应的值'],
])('form help for %s works on keyboard focus and hover for existing and new agents', async (label, hint, zhLabel, zhHint) => {
    await openSettings();
    const help = screen.getByRole('button', { name: `About ${label}` });
    act(() => help.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent(hint);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    act(() => help.blur());

    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    try {
        await act(async () => { await i18n.changeLanguage('zhCN'); });
        fireEvent.mouseEnter(screen.getByRole('button', { name: `关于${zhLabel}` }));
        expect(await screen.findByRole('tooltip')).toHaveTextContent(zhHint);
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test('script configuration shows a format help example for the current agent type', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    expect(await screen.findByRole('button', { name: 'View script configuration format' })).toBeVisible();
    expect(screen.getByRole('tooltip')).toHaveTextContent('"command": "claude"');
    expect(screen.getByRole('tooltip')).toHaveTextContent('"args": ["acp"]');

    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('"provider": "openai"');
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('"command": "claude"');

    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('"name": "Claude"');
    expect(screen.getByRole('tooltip')).toHaveTextContent('"command": "claude"');
});

test('invalid JSON is preserved when cancelling navigation and cannot bypass save validation', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' });
    fireEvent.change(editor, { target: { value: '{ invalid' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    expect(editor).toHaveValue('{ invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(editor).toHaveValue('{ invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').closest('.script-config-panel')).not.toBeNull();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: JSON.stringify({ command: '', args: [], env: {} }) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Command cannot be empty.');
    fireEvent.change(editor, { target: { value: JSON.stringify({ command: 'opencode', args: ['acp'], env: { ACP_DEBUG: '1' } }) } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('failed save retains the current agent and edits for retry', async () => {
    await openSettings();
    mockSaveAgentServersConfig.mockRejectedValueOnce(new Error('Save failed'));
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Save failed')).toBeVisible();
    expect(screen.getByLabelText('Command')).toHaveValue('updated');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'New agent' })).not.toBeInTheDocument();
});

test('prevents editing or leaving the form while save is in flight', async () => {
    await openSettings();
    let finishSave: (result: unknown) => void = () => {};
    mockSaveAgentServersConfig.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Command')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add agent' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Agent Configuration')).toBeVisible();
    await act(async () => { finishSave({ ok: true }); });
    expect(screen.queryByText('Agent Configuration')).not.toBeInTheDocument();
    expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1);
});

test('only saved custom agents offer removal, and cancelling leaves the current selection unchanged', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot,
        catalogAgents: [
            { name: 'Codex', command: 'codex-acp', args: [], env: {}, available: true },
            { name: 'Claude Code', command: 'claude-agent-acp', args: [], env: {}, available: false },
        ],
    });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Draft' } });
    expect(screen.getAllByRole('button', { name: /Remove agent/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “OpenCode”' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove agent' });
    expect(dialog).toHaveTextContent('configuration for “OpenCode”');
    expect(dialog).toHaveTextContent('locally installed agent will be unaffected');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(removeAgentServer).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Agent name')).toHaveValue('Draft');
});

test('removing the selected custom agent immediately selects the fallback and preserves session edits', async () => {
    const saved = { ...snapshot, activeAgentName: 'msinsight-native', agentServers: [] };
    (removeAgentServer as jest.Mock).mockResolvedValueOnce(saved);
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.change(screen.getByLabelText('Session operation timeout'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “OpenCode”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(removeAgentServer).toHaveBeenCalledWith('OpenCode');
    expect(screen.queryByRole('button', { name: 'OpenCode' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'MS Insight_Native' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Session operation timeout')).toHaveValue('42');
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('removal does not commit or discard a different custom agent being edited', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot, agentServers: [...snapshot.agentServers, { name: 'My Bot', command: 'bot', args: [], env: {} }],
    });
    (removeAgentServer as jest.Mock).mockResolvedValueOnce(snapshot);
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'unsaved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “My Bot”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'My Bot' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('Command')).toHaveValue('unsaved');
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toEqual([{ ...snapshot.agentServers[0], command: 'unsaved' }]);
});

test('removal accepts remote changes without marking untouched settings as local edits', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot, agentServers: [...snapshot.agentServers, { name: 'Other', command: 'other', args: [], env: {} }],
    });
    (removeAgentServer as jest.Mock).mockResolvedValueOnce({
        ...snapshot,
        builtinAgent: { ...snapshot.builtinAgent, model: 'remote' },
        agentServers: [{ ...snapshot.agentServers[0], command: 'remote-command' }],
        sessionConfig: { ...snapshot.sessionConfig, requestTimeoutMs: 75000 },
    });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “Other”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByLabelText('Command')).toHaveValue('remote-command'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});

test('removal merges edited script fields with remote changes to the same agent', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot, agentServers: [...snapshot.agentServers, { name: 'Other', command: 'other', args: [], env: {} }],
    });
    (removeAgentServer as jest.Mock).mockResolvedValueOnce({
        ...snapshot, agentServers: [{ ...snapshot.agentServers[0], args: ['remote'], env: { ACP_DEBUG: '1', REMOTE: 'yes' } }],
    });
    await openSettings();
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: JSON.stringify({ command: 'local', args: ['acp'], env: { LOCAL: 'yes' } }) } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “Other”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const merged = { command: 'local', args: ['remote'], env: { LOCAL: 'yes', REMOTE: 'yes' } };
    await waitFor(() => expect(JSON.parse(editor.value)).toEqual(merged));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toEqual([{ name: 'OpenCode', ...merged }]);
});

test('failed rollback rereads disk, updates the picker and keeps only edited timeouts', async () => {
    await openSettings();
    const persisted = {
        ...snapshot,
        activeAgentName: 'msinsight-native',
        agentServers: [],
        sessionConfig: { ...snapshot.sessionConfig, requestTimeoutMs: 75000 },
    };
    mockFetchAgentConfig.mockResolvedValueOnce(persisted);
    (removeAgentServer as jest.Mock).mockRejectedValueOnce(new ApiRequestError(500, '/api/agent-config/servers', {
        code: 'config_write_failed', saved: true,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.change(screen.getByLabelText('Permission timeout'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “OpenCode”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/configuration was removed, but switching/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Remove agent “OpenCode”' })).not.toBeInTheDocument();
    expect(mockUseChatState().applyAgentConfigSnapshot).toHaveBeenCalledWith(persisted, { refreshSessionOptions: false });
    expect(screen.getByLabelText('Session operation timeout')).toHaveValue('75');
    expect(screen.getByLabelText('Permission timeout')).toHaveValue('42');
});

test('failed removal keeps the original agent and allows retry', async () => {
    (removeAgentServer as jest.Mock).mockRejectedValueOnce(new Error('Removal failed'));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “OpenCode”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Removal failed')).toBeVisible();
    expect(screen.getByLabelText('Command')).toHaveValue('opencode');
    expect(screen.getByRole('button', { name: 'Remove agent “OpenCode”' })).toBeEnabled();
});

test('settings entry opens and displays current config snapshot', async () => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));

    expect(await screen.findByText('Agent Configuration')).toBeVisible();
    expect(mockFetchAgentConfig).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'OpenCode' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Command')).toHaveValue('opencode');
    expect(screen.getByDisplayValue('acp')).toBeVisible();
    expect(screen.getByDisplayValue('ACP_DEBUG')).toBeVisible();
    expect(screen.queryByText('The tool includes a built-in system agent that is ready to use once you configure a model service. You can also switch to an installed third-party agent and connect it via ACP.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /MS Insight_Native/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('The tool includes a built-in system agent that is ready to use once you configure a model service. You can also switch to an installed third-party agent and connect it via ACP.');
    fireEvent.click(await screen.findByRole('button', { name: 'Session Config' }));
    expect(await screen.findByDisplayValue('missing/path')).toBeVisible();
});

test('switches to edited non-active existing agent on save', async () => {
    mockFetchAgentConfig.mockResolvedValue({
        ...snapshot,
        agentServers: [
            { name: 'OpenCode', command: 'opencode', args: ['acp'], env: { ACP_DEBUG: '1' } },
            { name: 'Claude', command: 'claude', args: ['--old'], env: { OLD_ENV: 'legacy' } },
        ],
    });

    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: 'Claude' }));
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude-code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove arg 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add arg' }));
    fireEvent.change(screen.getByLabelText('Arg 1'), { target: { value: '--model=sonnet' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove env 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    fireEvent.change(screen.getByLabelText('Env key 1'), { target: { value: 'ANTHROPIC_AUTH_TOKEN' } });
    fireEvent.change(screen.getByLabelText('Env value 1'), { target: { value: 'token' } });
    fireEvent.click(screen.getByLabelText('Save and switch to selected agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0]).toEqual(expect.objectContaining({
        activeAgentName: 'Claude',
        agentServers: expect.arrayContaining([
            expect.objectContaining({
                name: 'Claude',
                command: 'claude-code',
                args: ['--model=sonnet'],
                env: { ANTHROPIC_AUTH_TOKEN: 'token' },
            }),
        ]),
    }));
});

test('rejects empty args before save', async () => {
    renderChatPanelWithSettings();
    await screen.findByText('Agent Configuration');
    await screen.findByRole('button', { name: 'OpenCode' });

    fireEvent.change(screen.getByDisplayValue('acp'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Args cannot be empty.')).toBeVisible();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('adds a new agent and saves without switching by default', async () => {
    renderChatPanelWithSettings();
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].activeAgentName).toBe('OpenCode');
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Claude', command: 'claude' }),
    ]));
});

test('removes the last existing env row and saves an empty env object', async () => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: 'Remove env 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'OpenCode', env: {} }),
    ]));
});

test('adds draft agent args and multiple env rows when saving and switching to the new agent', async () => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add arg' }));
    fireEvent.change(screen.getByLabelText('Arg 1'), { target: { value: '--model=sonnet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    fireEvent.change(screen.getByLabelText('Env key 1'), { target: { value: 'ANTHROPIC_AUTH_TOKEN' } });
    fireEvent.change(screen.getByLabelText('Env value 1'), { target: { value: 'token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    fireEvent.change(screen.getByLabelText('Env key 2'), { target: { value: 'ANTHROPIC_BASE_URL' } });
    fireEvent.change(screen.getByLabelText('Env value 2'), { target: { value: 'https://example.test' } });
    fireEvent.click(screen.getByLabelText('Save and switch to this agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0]).toEqual(expect.objectContaining({
        activeAgentName: 'Claude',
        agentServers: expect.arrayContaining([
            expect.objectContaining({
                name: 'Claude',
                command: 'claude',
                args: ['--model=sonnet'],
                env: {
                    ANTHROPIC_AUTH_TOKEN: 'token',
                    ANTHROPIC_BASE_URL: 'https://example.test',
                },
            }),
        ]),
    }));
});

test.each([true, false])('failed save-and-switch tracks whether the draft was persisted: %s', async (saved) => {
    let rejectSave!: (error: Error) => void;
    mockSaveAgentServersConfig.mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectSave = reject;
    }));
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Broken' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'missing-agent' } });
    fireEvent.click(screen.getByLabelText('Save and switch to this agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Command')).toBeDisabled();

    if (saved) {
        mockFetchAgentConfig.mockResolvedValueOnce({
            ...snapshot,
            activeAgentName: 'Broken',
            agentServers: [...snapshot.agentServers, { name: 'Broken', command: 'missing-agent', args: [], env: {} }],
        });
    }
    await act(async () => {
        rejectSave(new ApiRequestError(500, '/api/agent-config/servers', { code: saved ? 'reload_failed' : 'config_write_failed', saved }));
    });
    await waitFor(() => expect(screen.getByLabelText('Command')).toBeEnabled());
    if (saved) {
        expect(screen.getByText('Settings were saved, but the Agent could not be reloaded. Check settings and restart the service.')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));
        expect(screen.queryByRole('button', { name: "Don't save" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Agent Settings')).not.toBeInTheDocument();
        return;
    }
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'fixed-agent' } });
    expect(screen.getByLabelText('Command')).toHaveValue('fixed-agent');
    fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));
    fireEvent.click(await screen.findByRole('button', { name: "Don't save" }));
    expect(screen.queryByLabelText('Agent Settings')).not.toBeInTheDocument();
});

test('the save error toast can be dismissed while settings remain open', async () => {
    (message.error as jest.Mock).mockImplementationOnce(jest.requireActual('antd').message.error);
    mockSaveAgentServersConfig.mockRejectedValueOnce(new Error('Save failed'));
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const closeToast = await screen.findByRole('button', { name: 'Close' });
    fireEvent.click(closeToast);
    await waitFor(() => expect(closeToast).not.toBeInTheDocument());
    expect(screen.getByLabelText('Command')).toHaveValue('updated');
});

test('persisted invalid agent can be corrected and saved as an existing configuration', async () => {
    const persisted = {
        ...snapshot,
        activeAgentName: 'Broken',
        agentServers: [...snapshot.agentServers, { name: 'Broken', command: 'missing-agent', args: [], env: {} }],
    };
    mockSaveAgentServersConfig.mockRejectedValueOnce(new ApiRequestError(500, '/api/agent-config/servers', {
        code: 'reload_failed', saved: true,
    }));
    render(<AgentSettingsDialog open />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Broken' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'missing-agent' } });
    fireEvent.click(screen.getByLabelText('Save and switch to this agent'));
    mockFetchAgentConfig.mockResolvedValueOnce(persisted);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    await waitFor(() => expect(screen.getByLabelText('Command')).toBeEnabled());
    expect(mockUseChatState().applyAgentConfigSnapshot).toHaveBeenCalledWith(persisted);
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'fixed-agent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(2));
    expect(mockSaveAgentServersConfig.mock.calls[1][0].agentServers.filter((agent: { name: string }) => agent.name === 'Broken'))
        .toEqual([{ name: 'Broken', command: 'fixed-agent', args: [], env: {} }]);
});

test('a later write failure preserves earlier saved sections and keeps unsaved agent edits', async () => {
    mockSaveAgentServersConfig.mockRejectedValueOnce(new ApiRequestError(500, '/api/agent-config/servers', {
        code: 'config_write_failed',
    }));
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'fixed-agent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    fireEvent.change(screen.getByLabelText('Session operation timeout'), { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByLabelText('Command')).toHaveValue('fixed-agent');
    expect(screen.getByLabelText('Session operation timeout')).toHaveValue('40');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(2));
    expect(mockSaveAgentSessionConfig).toHaveBeenCalledTimes(1);
});

test('adds and removes multiple extra path rows before save', async () => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: 'Session Config' }));
    expect(await screen.findByDisplayValue('missing/path')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    fireEvent.change(screen.getByLabelText('Extra allowlist paths 2'), { target: { value: 'tmp/path' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    fireEvent.change(screen.getByLabelText('Extra allowlist paths 3'), { target: { value: 'remove/me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove path 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentSessionConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentSessionConfig.mock.calls[0][0].defaultAllowlist.extraPaths).toEqual([
        'missing/path',
        'tmp/path',
    ]);
});

test('copies only the selected unavailable agent installation prompt without creating a draft', async () => {
    const guides = [
        ['Claude Code', 'claude-code.md'],
        ['Codex', 'codex.md'],
        ['Trae', 'trae.md'],
        ['OpenCode', 'opencode.md'],
    ];
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot,
        activeAgentName: 'msinsight-native',
        agentServers: [],
        catalogAgents: guides.map(([name]) => ({ name, command: 'private-command', args: [], env: { BASE_URL: 'private-url' }, available: false })),
    });
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
        render(<AgentSettingsDialog open />);
        await screen.findByText('Agent Configuration');
        expect(screen.queryByText('Copy AI installation prompt')).not.toBeInTheDocument();
        for (const [name, file] of guides) {
            const card = await screen.findByRole('button', { name: `${name} Not detected` });
            expect(within(card).getByText('Not detected')).toBeVisible();
            expect(card).toHaveAttribute('title', 'This agent was not detected. Check that it is installed and the launch command is correct.');
            fireEvent.click(card);
            const path = `msinsight2.0/docs/en/install_guide/agents/${file}`;
            expect(screen.getByRole('alert')).toHaveTextContent(`${name} was not detected. You can use the button below to copy the installation prompt and send it to any local AI assistant. Follow its instructions to complete installation and configuration.`);
            expect(within(screen.getByRole('alert')).queryByRole('link')).not.toBeInTheDocument();
            expect(screen.queryByText('Copy as custom agent')).not.toBeInTheDocument();
            expect(screen.getByLabelText('Command')).toHaveProperty('readOnly', true);
            expect(screen.getByLabelText('Save and switch to selected agent')).toBeDisabled();
            fireEvent.click(screen.getByRole('button', { name: /Copy AI installation prompt/ }));
            const prompt = writeText.mock.calls[writeText.mock.calls.length - 1][0];
            const url = `https://raw.gitcode.com/Ascend/msinsight/raw/${path}`;
            const expected = name === 'Claude Code' || name === 'Codex'
                ? `Follow ${url} to install and verify the standalone CLI and ACP adapter for ${name}.`
                : `Follow ${url} to install the ${name} CLI and verify its built-in ACP support.`;
            expect(prompt).toBe(expected);
            expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        }
        await act(async () => { await i18n.changeLanguage('zhCN'); });
        for (const [name, file] of guides) {
            fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));
            expect(screen.getByRole('alert')).toHaveTextContent(`当前环境未检测到 ${name}。可点击下方按钮复制安装提示词，发送给任意本地 AI 助手，按引导完成安装及配置。`);
            const path = `msinsight2.0/docs/zh/install_guide/agents/${file}`;
            expect(within(screen.getByRole('alert')).queryByRole('link')).not.toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: /复制安装提示词/ }));
            const url = `https://raw.gitcode.com/Ascend/msinsight/raw/${path}`;
            const target = name === 'Claude Code' || name === 'Codex' ? '独立 CLI 和 ACP 适配器' : ' CLI 和内置 ACP 功能';
            expect(writeText).toHaveBeenLastCalledWith(`请参考 ${url} 为 ${name} 安装并验证${target}。`);
        }
        writeText.mockRejectedValueOnce(new Error('Clipboard access denied'));
        fireEvent.click(screen.getByRole('button', { name: /复制安装提示词/ }));
        expect(await screen.findByText(/复制失败.*Clipboard access denied/)).toBeVisible();
        expect(within(screen.getByRole('alert')).getByRole('button', { name: /复制安装提示词/ })).toBeEnabled();
        expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    } finally {
        if (original) Object.defineProperty(navigator, 'clipboard', original);
        else Reflect.deleteProperty(navigator, 'clipboard');
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test('keeps the generic unavailable hint for catalog entries without a guide', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot,
        catalogAgents: [{ name: 'Other', command: 'other', args: [], env: {}, available: false }],
    });
    await openSettings();
    expect(screen.queryByText('Copy AI installation prompt')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Other Not detected' }));
    expect(screen.getByRole('alert')).toHaveTextContent('This agent was not detected');
    expect(screen.getByRole('button', { name: 'Copy as custom agent' })).toBeVisible();
    expect(within(screen.getByRole('alert')).queryByRole('link')).not.toBeInTheDocument();
});

test('shows available auto-detected agents as read-only and copies them into a custom draft', async () => {
    mockFetchAgentConfig.mockResolvedValue({
        ...snapshot,
        catalogAgents: [
            {
                name: 'Claude Code',
                command: 'claude-agent-acp',
                args: [],
                env: { API_TOKEN: '******', BASE_URL: 'https://example.test' },
                available: true,
            },
        ],
    });

    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    const card = await screen.findByRole('button', { name: 'Claude Code' });
    fireEvent.click(card);
    expect(screen.getByRole('alert')).toHaveTextContent('This agent has been automatically detected');
    expect(screen.queryByText('Copy AI installation prompt')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Command')).toHaveValue('claude-agent-acp');
    expect(screen.getByLabelText('Command')).toHaveProperty('readOnly', true);
    expect(screen.queryByRole('button', { name: 'Add arg' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Save and switch to selected agent')).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Copy as custom agent' }));
    expect(screen.getByLabelText('Agent name')).toHaveValue('Claude Code Copy');
    expect(screen.getByLabelText('Command')).toHaveProperty('readOnly', false);
    expect(screen.getByLabelText('Env value 1')).toHaveValue('');
    expect(screen.getByLabelText('Env value 1')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Env value 2')).toHaveValue('https://example.test');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Claude Code Copy', command: 'claude-agent-acp' }),
    ]));
});

test('trims external agent fields and paths without altering internal spaces or environment values', async () => {
    await openSettings();
    for (const [label, value] of [['Command', '/my tools/agent'], ['Arg 1', 'some argument'], ['Env key 1', 'CUSTOM_KEY']]) {
        const input = screen.getByLabelText(label);
        fireEvent.change(input, { target: { value: `  ${value}  ` } });
        fireEvent.blur(input);
        expect(input).toHaveValue(value);
    }
    fireEvent.change(screen.getByLabelText('Env value 1'), { target: { value: ' keep spaces ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Session Config' }));
    const path = screen.getByLabelText('Extra allowlist paths 1');
    fireEvent.change(path, { target: { value: ' /my folder/sub path ' } });
    fireEvent.blur(path);
    expect(path).toHaveValue('/my folder/sub path');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers[0]).toMatchObject({
        command: '/my tools/agent', args: ['some argument'], env: { CUSTOM_KEY: ' keep spaces ' },
    });
});

test('typing an environment key with an existing prefix preserves every character and both values', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.click(screen.getByRole('button', { name: 'Add env entry' }));
    const key = screen.getByLabelText('Env key 2');
    await user.type(key, 'ACP_DEBUG_2');
    expect(key).toHaveValue('ACP_DEBUG_2');
    await user.type(screen.getByLabelText('Env value 2'), 'second');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers[0].env).toEqual({ ACP_DEBUG: '1', ACP_DEBUG_2: 'second' });
});

test('a temporary duplicate stays editable and cannot be lost on save or switching to JSON', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    const key = screen.getByLabelText('Env key 2');
    fireEvent.change(key, { target: { value: 'ACP_DEBUG' } });
    fireEvent.change(screen.getByLabelText('Env value 2'), { target: { value: '1' } });
    expect(key).toHaveValue('ACP_DEBUG');
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    expect(key).toHaveAccessibleDescription('Environment variable keys must be unique.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Env value 2')).toHaveValue('1');
    fireEvent.change(key, { target: { value: 'ACP_DEBUG_2' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement;
    expect(JSON.parse(editor.value).env).toEqual({ ACP_DEBUG: '1', ACP_DEBUG_2: '1' });
});

test('reverting or discarding environment row edits restores the original agent', async () => {
    await openSettings();
    const add = screen.getByRole('button', { name: 'Add env entry' });
    fireEvent.click(add);
    fireEvent.click(screen.getByRole('button', { name: 'Remove env 2' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText('Env key 2'), { target: { value: 'ACP_DEBUG' } });
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('button', { name: 'Don\'t save' }));
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.queryByLabelText('Env key 2')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Env value 1')).toHaveValue('1');
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('removing another agent merges local environment rows with new server entries', async () => {
    mockFetchAgentConfig.mockResolvedValueOnce({
        ...snapshot, agentServers: [...snapshot.agentServers, { name: 'Other', command: 'other', args: [], env: {} }],
    });
    (removeAgentServer as jest.Mock).mockResolvedValueOnce({
        ...snapshot, agentServers: [{ ...snapshot.agentServers[0], env: { ACP_DEBUG: '1', REMOTE: 'yes' } }],
    });
    await openSettings();
    fireEvent.change(screen.getByLabelText('Env value 1'), { target: { value: 'local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove agent “Other”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByLabelText('Env key 2')).toHaveValue('REMOTE');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers[0].env).toEqual({ ACP_DEBUG: 'local', REMOTE: 'yes' });
});

test('environment names with internal whitespace or trim collisions do not overwrite another row', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add env entry' }));
    const key = screen.getByLabelText('Env key 2');
    fireEvent.change(key, { target: { value: 'MY KEY' } });
    fireEvent.blur(key);
    expect(key).toHaveAccessibleDescription('Environment variable names cannot contain whitespace.');
    fireEvent.change(key, { target: { value: ' ACP_DEBUG ' } });
    fireEvent.blur(key);
    expect(key).toHaveAccessibleDescription('Environment variable keys must be unique.');
    expect(screen.getByLabelText('Env value 1')).toHaveValue('1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('clears a configured secret placeholder when its environment key is renamed', async () => {
    mockFetchAgentConfig.mockResolvedValue({
        ...snapshot,
        agentServers: [{
            name: 'OpenCode',
            command: 'opencode',
            args: ['acp'],
            env: { API_TOKEN: '******' },
        }],
    });

    await openSettings();
    fireEvent.change(screen.getByLabelText('Env key 1'), { target: { value: ' API_TOKEN ' } });
    fireEvent.blur(screen.getByLabelText('Env key 1'));
    expect(screen.getByLabelText('Env value 1')).toHaveValue('******');
    fireEvent.change(screen.getByLabelText('Env key 1'), { target: { value: 'NEW_TOKEN' } });
    expect(screen.getByLabelText('Env value 1')).toHaveValue('');
});

test('shows a clear busy message and disables save while a prompt is in flight', async () => {
    mockUseChatState.mockReturnValue({
        sessions: [],
        messages: [],
        messagesRef: { current: null },
        pendingPrompt: true,
        respondToPermission: jest.fn(),
        applyAgentConfigSnapshot: jest.fn(),
    });

    renderChatPanelWithSettings();
    await screen.findByText('Agent Configuration');
    await screen.findByRole('button', { name: 'OpenCode' });

    expect(screen.getByText('Agent is busy. Wait for the current prompt to finish before saving settings.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove agent “OpenCode”' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

test('settings save and reload keep the messages list untouched', async () => {
    const existingMessages = [
        { id: 'msg-1', role: 'assistant' as const, content: [{ id: 'text-1', type: 'text' as const, text: 'previous assistant reply that must stay visible' }] },
    ];
    let applyMock = jest.fn();
    let currentMessages: typeof existingMessages = existingMessages;
    mockUseChatState.mockImplementation(() => ({
        sessions: [],
        messages: currentMessages,
        messagesRef: { current: null },
        pendingPrompt: false,
        respondToPermission: jest.fn(),
        applyAgentConfigSnapshot: (nextSnapshot: unknown) => {
            applyMock(nextSnapshot);
            currentMessages = existingMessages;
        },
    }));
    mockSaveAgentServersConfig.mockResolvedValue({ ok: true, snapshot: { ...snapshot, activeAgentName: 'OpenCode' } });

    renderChatPanelWithSettings();

    expect(screen.getByText('messages')).toBeVisible();

    await screen.findByText('Agent Configuration');
    fireEvent.change(await screen.findByLabelText('Command'), { target: { value: 'opencode-updated' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));

    expect(screen.getByText('messages')).toBeVisible();
    expect(currentMessages).toEqual(existingMessages);
});


test.each(['Base URL', 'API key', 'API Format'])('changing %s immediately clears only the draft; discard and reopen restore the catalog', async (field) => {
    const models = [{ id: snapshot.builtinAgent.model, name: 'Original' }, { id: 'other', name: 'Other' }];
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent: { ...snapshot.builtinAgent, models, apiKey: '******' } });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    if (field === 'API Format') {
        fireEvent.click(screen.getByLabelText(field));
        fireEvent.click(await screen.findByRole('option', { name: 'Anthropic' }));
    } else {
        fireEvent.change(screen.getByLabelText(field), { target: { value: field === 'Base URL' ? 'https://new.test/v1' : 'updated-key' } });
    }
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Select a model');
    if (field === 'Base URL') {
        expect(screen.getByLabelText('API key')).toHaveValue('');
        fireEvent.change(screen.getByLabelText(field), { target: { value: snapshot.builtinAgent.baseUrl } });
    }
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('button', { name: 'Configure custom model' })).toBeEnabled();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Don\'t save' }));
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'MS Insight_Native' }));
    expect(screen.getByLabelText('Base URL')).toHaveValue(snapshot.builtinAgent.baseUrl);
    expect(screen.getByLabelText('API key')).toHaveValue('******');
    expect(screen.getByLabelText('API Format')).toHaveTextContent('OpenAI');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'Original' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: 'Other' })).toBeInTheDocument();
});

test.each([
    { baseUrl: '', clearKey: true },
    { baseUrl: 'https://service.test/gateway', clearKey: true },
    { baseUrl: 'https://service.test/gateway/v1/', clearKey: false },
])('switching only API format compares the resolved endpoint for "$baseUrl"', async ({ baseUrl, clearKey }) => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent: { ...snapshot.builtinAgent, baseUrl, apiKey: '******' } });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByLabelText('API Format'));
    fireEvent.click(await screen.findByRole('option', { name: 'Anthropic' }));
    const key = screen.getByLabelText('API key');
    expect(key).toHaveValue(clearKey ? '' : '******');
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Select a model');
    const message = 'Enter an API key for the changed endpoint.';
    if (clearKey) {
        expect(screen.getByText(message)).toBeVisible();
        fireEvent.change(key, { target: { value: '******' } });
        fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
        expect(key).toHaveAccessibleDescription(message);
        expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
        fireEvent.change(key, { target: { value: 'replacement-key' } });
    }
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValueOnce({ models: [{ id: 'new-model' }], truncated: false });
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    expect(fetchBuiltinAgentModels).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'anthropic',
        baseUrl,
        apiKey: clearKey ? 'replacement-key' : '******',
    }));
});

test('JSON format changes clear saved placeholders but preserve an explicitly supplied key', async () => {
    const builtinAgent = { ...snapshot.builtinAgent, baseUrl: 'https://service.test', apiKey: '******' };
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...JSON.parse(editor.value), provider: 'anthropic' }) } });
    expect(JSON.parse(editor.value)).toMatchObject({ apiKey: '', model: '', models: [] });
    expect(screen.getByText('Enter an API key for the changed endpoint.')).toBeVisible();
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...JSON.parse(editor.value), provider: 'openai', apiKey: 'replacement-key' }) } });
    expect(JSON.parse(editor.value).apiKey).toBe('replacement-key');
});

test('equivalent connection edits keep the model and the saved credential placeholder', async () => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent: { ...snapshot.builtinAgent, apiKey: '******' } });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: ` ${snapshot.builtinAgent.baseUrl}/ ` } });
    fireEvent.blur(screen.getByLabelText('Base URL'));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: ' ****** ' } });
    fireEvent.blur(screen.getByLabelText('API key'));
    expect(screen.getByLabelText('Default model')).toHaveTextContent(snapshot.builtinAgent.model);
    expect(screen.getByLabelText('API key')).toHaveValue('******');
});

test('editing the connection in JSON clears the catalog through further edits and form switches', async () => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent: { ...snapshot.builtinAgent, apiKey: '******' } });
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement;
    const next = { ...JSON.parse(editor.value), baseUrl: 'https://new.test/v1' };
    fireEvent.change(editor, { target: { value: JSON.stringify(next) } });
    expect(JSON.parse(editor.value)).toMatchObject({ apiKey: '', model: '', models: [] });
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...JSON.parse(editor.value), apiKey: 'new-key' }) } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Form configuration' }));
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Select a model');
    expect(screen.getByLabelText('API key')).toHaveValue('new-key');
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
});

test('a late response cannot repopulate the cleared draft after the URL changes and reverts', async () => {
    let finishFetch: (result: unknown) => void = () => {};
    (fetchBuiltinAgentModels as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finishFetch = resolve; }));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://first.test/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://second.test/v1' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://first.test/v1' } });
    expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled();
    await act(async () => { finishFetch({ models: [{ id: 'stale' }], truncated: false }); });
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('button', { name: 'Configure custom model' })).toBeEnabled();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
});

test('after a failed fetch on a new service only the explicitly saved custom model survives reopening', async () => {
    (fetchBuiltinAgentModels as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://new.test/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    await screen.findByText(/Could not fetch models/);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByRole('button', { name: 'Configure custom model' }));
    fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'manual' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add and select' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Base URL')).not.toBeInTheDocument());
    const saved = await mockSaveBuiltinAgentConfig.mock.results[0].value;
    mockFetchAgentConfig.mockResolvedValueOnce(saved.snapshot);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'MS Insight_Native' }));
    expect(screen.getByLabelText('Base URL')).toHaveValue('https://new.test/v1');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'manual' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('option')).toHaveLength(1);
});

test('explicit model fetch uses unsaved settings and requires a new selection without saving', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    const fetchButton = await screen.findByRole('button', { name: 'Fetch models from service' });
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValue({ models: [{ id: 'new-model', name: 'New Model' }], truncated: false });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: ' unsaved-test-key ' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: ' https://example.test/v1 ' } });
    fireEvent.click(fetchButton);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'New Model' })).toBeInTheDocument();
    expect(fetchBuiltinAgentModels).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'unsaved-test-key', baseUrl: 'https://example.test/v1' }));
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Select a model');
    expect(screen.queryByRole('option', { name: snapshot.builtinAgent.model })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'New Model' }));
    expect(screen.getByLabelText('Default model')).toHaveTextContent('New Model');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    expect(mockUseChatState.mock.results[mockUseChatState.mock.results.length - 1].value.applyAgentConfigSnapshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
});

test.each([false, true])('custom model after failed fetch preserves legacy/catalog entries and saves only explicitly (catalog: %s)', async (hasCatalog) => {
    const oldModels = hasCatalog
        ? [{ id: snapshot.builtinAgent.model, name: 'Original' }, { id: 'other', name: 'Other name' }]
        : [{ id: snapshot.builtinAgent.model, name: snapshot.builtinAgent.model }];
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, builtinAgent: {
        ...snapshot.builtinAgent, ...(hasCatalog ? { models: oldModels } : {}),
    } });
    (fetchBuiltinAgentModels as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    await screen.findByText(/Could not fetch models/);
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: oldModels[0].name })).toBeInTheDocument();
    const search = screen.getByRole('combobox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'custom/Exact-ID' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Default model')).toHaveTextContent(oldModels[0].name);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Configure custom model' }));
    const dialog = screen.getByRole('dialog', { name: 'Configure custom model' });
    fireEvent.change(within(dialog).getByLabelText('Model ID'), { target: { value: '  custom/Exact-ID  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add and select' }));
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockUseChatState.mock.results[mockUseChatState.mock.results.length - 1].value.applyAgentConfigSnapshot).not.toHaveBeenCalled();

    const models = [...oldModels, { id: 'custom/Exact-ID', name: 'custom/Exact-ID' }];
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' });
    expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual(expect.objectContaining({ model: 'custom/Exact-ID', models }));
    fireEvent.change(editor, { target: { value: (editor as HTMLTextAreaElement).value } });
    fireEvent.click(screen.getAllByRole('tab').find((tab) => tab.textContent !== 'Script configuration')!);
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findAllByRole('option')).toHaveLength(models.length);
    fireEvent.click(screen.getByRole('option', { name: 'custom/Exact-ID' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveBuiltinAgentConfig).toHaveBeenCalledWith(expect.objectContaining({ model: 'custom/Exact-ID', models })));
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(fetchBuiltinAgentModels).toHaveBeenCalledTimes(1);
});

test('custom model dialog rejects blanks, cancels without changes and deduplicates exact IDs', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByRole('button', { name: 'Configure custom model' }));
    let dialog = screen.getByRole('dialog', { name: 'Configure custom model' });
    expect(within(dialog).getByRole('button', { name: 'Add and select' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Model ID'), { target: { value: '   ' } });
    expect(within(dialog).getByRole('button', { name: 'Add and select' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Model ID'), { target: { value: 'discarded' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Default model')).toHaveTextContent(snapshot.builtinAgent.model);
    fireEvent.click(screen.getByLabelText('Default model'));
    const configure = await screen.findByRole('button', { name: 'Configure custom model' });
    expect(screen.queryByRole('option', { name: 'discarded' })).not.toBeInTheDocument();
    fireEvent.click(configure);
    dialog = screen.getByRole('dialog', { name: 'Configure custom model' });
    expect(within(dialog).getByLabelText('Model ID')).toHaveValue('');
    fireEvent.change(within(dialog).getByLabelText('Model ID'), { target: { value: snapshot.builtinAgent.model } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add and select' }));
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});

test('refreshing the catalog drops a custom default missing from the service response', async () => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, activeAgentName: 'msinsight-native', builtinAgent: {
        ...snapshot.builtinAgent, model: 'custom-default', models: [{ id: 'custom-default', name: 'Custom display name' }],
    } });
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValueOnce({ models: [{ id: 'remote', name: 'Remote' }], truncated: false });
    render(<AgentSettingsDialog open />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fetch models from service' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Select a model');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'Remote' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Custom display name' })).not.toBeInTheDocument();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});

test('model input remains available during fetch and stale results do not overwrite a custom choice', async () => {
    let finishFetch: (result: unknown) => void = () => {};
    (fetchBuiltinAgentModels as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { finishFetch = resolve; }));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models from service' }));
    expect(screen.getByLabelText('Default model')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByRole('button', { name: 'Configure custom model' }));
    const dialog = screen.getByRole('dialog', { name: 'Configure custom model' });
    fireEvent.change(within(dialog).getByLabelText('Model ID'), { target: { value: 'during-fetch' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add and select' }));
    await act(async () => { finishFetch({ models: [{ id: 'remote' }], truncated: false }); });
    expect(screen.getByLabelText('Default model')).toHaveTextContent('during-fetch');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: snapshot.builtinAgent.model })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'remote' })).not.toBeInTheDocument();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});

test('failed model fetch preserves the original list and clean state', async () => {
    (fetchAgentConfig as jest.Mock).mockResolvedValue({ ...snapshot, activeAgentName: 'msinsight-native', builtinAgent: {
        ...snapshot.builtinAgent, models: [{ id: snapshot.builtinAgent.model, name: 'Original' }],
    } });
    (fetchBuiltinAgentModels as jest.Mock).mockRejectedValue(new Error('provider secret raw error'));
    render(<AgentSettingsDialog open />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fetch models from service' }));
    await screen.findByText(/Could not fetch models/);
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Original');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'Original' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('option', { name: 'Original' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.queryByText('provider secret raw error')).not.toBeInTheDocument();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
});


test('save failure after fetching leaves unsaved candidates available for retry', async () => {
    (fetchAgentConfig as jest.Mock).mockResolvedValue({ ...snapshot, activeAgentName: 'msinsight-native' });
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValue({ models: [{ id: snapshot.builtinAgent.model }, { id: 'new-model', name: 'New Model' }], truncated: false });
    mockSaveBuiltinAgentConfig.mockRejectedValueOnce(new Error('Save failed'));
    render(<AgentSettingsDialog open />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fetch models from service' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'New Model' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: snapshot.builtinAgent.model }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Save failed');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'New Model' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByLabelText('Default model')).toHaveTextContent(snapshot.builtinAgent.model);
});


test('manual JSON catalog validates default membership and form selection preserves all models', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    expect(screen.getByLabelText('Default model')).toHaveTextContent(snapshot.builtinAgent.model);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const editor = await screen.findByRole('textbox', { name: 'Script configuration' });
    const config = JSON.parse((editor as HTMLTextAreaElement).value);
    const models = [{ id: 'manual', name: 'Manual model' }, { id: 'other' }];
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...config, models }) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('The default model must belong to the models catalog.')).toBeVisible();
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('tab').find((tab) => tab.textContent !== 'Script configuration')!);
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByRole('option', { name: 'Manual model' }));
    expect(mockSaveBuiltinAgentConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Script configuration' }));
    const updated = JSON.parse((await screen.findByRole('textbox', { name: 'Script configuration' }) as HTMLTextAreaElement).value);
    expect(updated.models).toEqual(models);
    expect(updated.model).toBe('manual');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveBuiltinAgentConfig).toHaveBeenCalledWith(expect.objectContaining({ model: 'manual', models })));
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
});

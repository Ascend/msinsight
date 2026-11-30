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
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { message } from 'antd';
import '@testing-library/jest-dom';
import i18n from '@insight/lib/i18n';
import { ApiRequestError } from '../../api';
import { fetchAgentConfig, fetchBuiltinAgentModels, saveAgentServersConfig, saveAgentSessionConfig, saveBuiltinAgentConfig } from '../../api';
import { useChatState } from '../../hooks/useChatState';
import { AgentSettingsDialog } from '../../components/AgentSettingsDialog';
import { ChatPanel } from '../../components/ChatPanel';

jest.mock('antd', () => ({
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
    InputNumber: ({ onChange, value, ...props }: any) => <input {...props} onChange={(event) => onChange(Number(event.target.value))} type="number" value={value} />,
    PasswordInput: (props: any) => <input {...props} type="password" />,
    Select: ({ onChange, options, value, ...props }: any) => (
        <select aria-label={props['aria-label'] ?? 'select'} onChange={(event) => onChange(event.target.value)} value={value}>
            {options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
    ),
    Tooltip: ({ children, title }: any) => (
        <span>
            {children}
            {title ? <span role="tooltip">{title}</span> : null}
        </span>
    ),
}), { virtual: true });

jest.mock('@insight/lib/icon/Icon', () => ({
    SetIcon: () => <span>settings-icon</span>,
}), { virtual: true });

jest.mock('../../api', () => ({
    ApiRequestError: jest.requireActual('../../api').ApiRequestError,
    fetchAgentConfig: jest.fn(),
    fetchBuiltinAgentModels: jest.fn(),
    saveAgentServersConfig: jest.fn(),
    saveAgentSessionConfig: jest.fn(),
    saveBuiltinAgentConfig: jest.fn(),
    isBackendUnavailableError: () => false,
}));

jest.mock('../../hooks/useChatState', () => ({
    useChatState: jest.fn(),
}));

jest.mock('../../components/JsonEditor', () => ({
    JsonEditor: ({ ariaLabel, onChange, value }: any) => (
        <textarea aria-label={ariaLabel} onChange={(event) => onChange(event.target.value)} value={value} />
    ),
}));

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
    fireEvent.change(screen.getByLabelText('Request timeout'), { target: { value: '40000' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(screen.getByText('New agent name is required.')).toBeVisible();
    expect(screen.getByText('Command cannot be empty.')).toBeVisible();

    fireEvent.change(screen.getByLabelText('Request timeout'), { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    expect(mockSaveAgentSessionConfig).not.toHaveBeenCalled();
    expect(mockSaveAgentServersConfig).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Agent name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Request timeout')).toHaveValue(50000);

    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    expect(mockSaveAgentSessionConfig).toHaveBeenCalledWith(expect.objectContaining({ requestTimeoutMs: 50000 }));
    expect(mockSaveAgentServersConfig.mock.calls[0][0].agentServers).toContainEqual(
        expect.objectContaining({ name: 'Claude', command: 'claude' }),
    );
});

test.each(['MS Insight_Native', 'Add agent'])('asks before %s and can cancel or discard the edits', async (destination) => {
    await openSettings();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'unsaved-command' } });
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: destination }));
    const modal = screen.getByRole('dialog');
    expect(modal).toHaveTextContent('Do you want to save your changes to OpenCode?');
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Command')).toHaveValue('unsaved-command');
    fireEvent.click(screen.getByRole('button', { name: destination }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: "Don't save" }));
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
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
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
    expect(screen.getByLabelText('Command')).toHaveValue('saved-command');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('preserves new agent drafts when cancelling and saves a draft before adding another', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Claude' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Do you want to save your changes to Claude?');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Agent name')).toHaveValue('Claude');
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByLabelText('Agent name')).toHaveValue(''));
    expect(screen.getByRole('button', { name: /Claude/ })).toHaveAttribute('aria-pressed', 'false');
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

test('settings entry opens and displays current config snapshot', async () => {
    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));

    expect(await screen.findByText('Agent Configuration')).toBeVisible();
    expect(mockFetchAgentConfig).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: /OpenCode/ })).toHaveAttribute('aria-pressed', 'true');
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

    fireEvent.click(await screen.findByRole('button', { name: /Claude/ }));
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
    await screen.findByRole('button', { name: /OpenCode/ });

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
    fireEvent.change(screen.getByLabelText('Request timeout'), { target: { value: '40000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockSaveAgentServersConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByLabelText('Command')).toHaveValue('fixed-agent');
    expect(screen.getByLabelText('Request timeout')).toHaveValue(40000);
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

test('shows auto-detected agents as read-only and copies them into a custom draft', async () => {
    mockFetchAgentConfig.mockResolvedValue({
        ...snapshot,
        catalogAgents: [
            {
                name: 'Claude Code',
                command: 'claude-agent-acp',
                args: [],
                env: { API_TOKEN: '******', BASE_URL: 'https://example.test' },
                available: false,
            },
        ],
    });

    render(<AgentSettingsDialog trigger={<button type="button">Open settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByText('Agent Configuration');

    fireEvent.click(await screen.findByRole('button', { name: /Claude Code \(Unavailable\)/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('This agent was not detected, so it cannot be switched to or edited.');
    expect(screen.getByLabelText('Command')).toHaveValue('claude-agent-acp');
    expect(screen.getByLabelText('Command')).toHaveProperty('readOnly', true);
    expect(screen.queryByRole('button', { name: 'Add arg' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Save and switch to selected agent')).toBeDisabled();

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
    await screen.findByRole('button', { name: /OpenCode/ });

    expect(screen.getByText('Agent is busy. Wait for the current prompt to finish before saving settings.')).toBeVisible();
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


test('explicit model fetch uses unsaved settings, preserves default and marks the draft dirty without saving', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'MS Insight_Native' }));
    const fetchButton = await screen.findByRole('button', { name: 'Fetch models from service' });
    expect(fetchBuiltinAgentModels).not.toHaveBeenCalled();
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValue({ models: [{ id: 'new-model', name: 'New Model' }], truncated: false });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'unsaved-test-key' } });
    fireEvent.click(fetchButton);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'New Model' })).toBeInTheDocument();
    expect(fetchBuiltinAgentModels).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'unsaved-test-key' }));
    expect(screen.getByLabelText('Default model')).toHaveTextContent(snapshot.builtinAgent.model);
    expect(screen.getByRole('option', { name: snapshot.builtinAgent.model })).toHaveAttribute('aria-selected', 'true');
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

test('refreshing the catalog retains the custom default and its display name without saving', async () => {
    mockFetchAgentConfig.mockResolvedValue({ ...snapshot, activeAgentName: 'msinsight-native', builtinAgent: {
        ...snapshot.builtinAgent, model: 'custom-default', models: [{ id: 'custom-default', name: 'Custom display name' }],
    } });
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValueOnce({ models: [{ id: 'remote', name: 'Remote' }], truncated: false });
    render(<AgentSettingsDialog open />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fetch models from service' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch models from service' })).toBeEnabled());
    expect(screen.getByLabelText('Default model')).toHaveTextContent('Custom display name');
    fireEvent.click(screen.getByLabelText('Default model'));
    expect(await screen.findByRole('option', { name: 'Custom display name' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: 'Remote' })).toBeInTheDocument();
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
    (fetchBuiltinAgentModels as jest.Mock).mockResolvedValue({ models: [{ id: 'new-model', name: 'New Model' }], truncated: false });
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

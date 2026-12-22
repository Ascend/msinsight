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
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@emotion/react';
import i18n from '@insight/lib/i18n';
import { themeInstance } from '@insight/lib/theme';
import { CapabilityCatalog } from '../../components/CapabilityCatalog';
import { useChatState } from '../../hooks/useChatState';
import { SessionSidebar } from '../../components/SessionSidebar';
import { SessionHistoryPopover } from '../../components/SessionHistoryPopover';

jest.mock('../../hooks/useChatState', () => ({
    useChatState: jest.fn(),
}));

jest.mock('../../connection', () => ({
    requestHostClose: jest.fn(),
}));

jest.mock('../../components/AgentSettingsDialog', () => ({
    AgentSettingsDialog: () => null,
}));

jest.mock('../../components/SessionHistoryPopover', () => ({
    SessionHistoryPopover: jest.fn(() => null),
}));

const mockUseChatState = useChatState as jest.Mock;

const renderSidebar = (overrides: Record<string, unknown> = {}, toggle?: () => void) => {
    const state = {
        createSession: jest.fn(),
        activeAgentName: 'DeepSeek',
        agentError: undefined,
        agentServers: [{ name: 'DeepSeek', available: true }, { name: 'Claude', available: true }],
        availableCapabilities: [],
        currentSessionId: 'session-1',
        deleteSession: jest.fn(),
        exportSession: jest.fn(),
        renameSession: jest.fn(),
        sessions: [{ sessionId: 'session-1', title: 'Chat' }],
        selectSession: jest.fn(),
        setAgent: jest.fn(),
        refreshAgents: jest.fn(),
        agentDiscoveryLoading: false,
        ...overrides,
    };
    mockUseChatState.mockReturnValue(state);
    const { unmount } = render(<SessionSidebar onToggleTrace={toggle} />);
    return { ...state, unmount };
};

test('the read-only catalog distinguishes Host tools from CLI tools and bundled MCP servers', async () => {
    renderSidebar({ availableCapabilities: [
        { kind: 'cli', name: 'pt_snap', description: 'Snapshot analysis' },
        { kind: 'tool', name: 'msinsight' },
        { kind: 'tool', name: 'create_action', description: 'Model instructions' },
        { kind: 'tool', name: 'rag_retrieve' },
        { kind: 'tool', name: 'publish_report' },
        { kind: 'mcp', name: 'msprof-mcp' },
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Capability center' }));
    const dialog = await screen.findByRole('dialog');
    const group = (name: string): HTMLElement => within(dialog).getByRole('region', { name });
    const tools = group('MSInsight built-in tools');
    expect(tools).toHaveTextContent('msinsight');
    expect(tools).toHaveTextContent('Create verified page actions.');
    expect(tools).not.toHaveTextContent('Model instructions');
    expect(tools).toHaveTextContent('rag_retrieve');
    expect(tools).toHaveTextContent('publish_report');
    expect(group('CLI tools')).toHaveTextContent('pt_snap');
    const servers = group('Built-in MCP servers');
    expect(within(servers).getAllByRole('listitem')).toHaveLength(1);
    expect(servers).toHaveTextContent('msprof-mcp');
    expect(dialog).not.toHaveTextContent('msinsight-capabilities');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save|reload MCP/i })).not.toBeInTheDocument();
});

test('catalog headings and tool names follow theme changes while open', async () => {
    const { light, dark } = themeInstance.getTheme();
    const catalog = <CapabilityCatalog capabilities={[{ name: 'msinsight', kind: 'tool', description: '' }]} onClose={jest.fn()} />;
    const view = render(<ThemeProvider theme={light}>{catalog}</ThemeProvider>);
    const heading = await screen.findByRole('heading', { name: 'MSInsight built-in tools' });
    const tool = screen.getByText('msinsight');
    expect(heading).toHaveStyle({ color: light.textColorPrimary });
    expect(tool).toHaveStyle({ color: light.textColorPrimary });
    view.rerender(<ThemeProvider theme={dark}>{catalog}</ThemeProvider>);
    expect(heading).toHaveStyle({ color: dark.textColorPrimary });
    expect(tool).toHaveStyle({ color: dark.textColorPrimary });
});

test.each(['enUS', 'zhCN'])('the capability catalog shows localized analysis tools instead of model instructions (%s)', async language => {
    const descriptions = [
        ['list_imported_data', 'List imported projects, data files, and selection details for the current turn.', '查询当前已导入工程、数据文件清单及本轮选区明细。'],
        ['get_view_data_mapping', 'See how view fields map to database tables, columns, or file fields.', '查看界面字段与数据库表、列或文件字段的对应关系。'],
        ['query_imported_sqlite', 'Run read-only queries on imported SQLite databases and verify selections.', '对已导入的 SQLite 数据库执行只读查询，核验选区数据。'],
        ['read_imported_file', 'Read imported CSV, JSON, source code, and binary TLV files in read-only mode.', '以只读方式访问已导入的 CSV、JSON、源码和二进制 TLV 文件。'],
    ];
    await i18n.changeLanguage(language);
    const { unmount } = renderSidebar({
        availableCapabilities: descriptions.map(([name]) => ({ kind: 'tool', name, description: 'Model instructions' })),
    });
    try {
        fireEvent.click(screen.getByRole('button', { name: language === 'zhCN' ? '能力中心' : 'Capability center' }));
        const dialog = await screen.findByRole('dialog');
        for (const [name, en, zh] of descriptions) {
            expect(within(dialog).getByText(name).closest('li')).toHaveTextContent(language === 'zhCN' ? zh : en);
        }
        expect(dialog).not.toHaveTextContent('Model instructions');
    } finally {
        unmount();
        await i18n.changeLanguage('enUS');
    }
});

test('the debug viewer has an independent toolbar action and no visibility shortcut', () => {
    const toggle = jest.fn();
    renderSidebar({}, toggle);
    const trace = screen.getByRole('button', { name: 'View run trace' });
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true, altKey: true });
    expect(trace).toBeVisible();
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.click(trace);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Export sessions' })).toBeVisible();
});

test('no trace action without an active conversation', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'View run trace' })).toBeNull();
});

test('refreshes agents from the top-left agent picker footer', async () => {
    const state = renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: /DeepSeek/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh agents' })).toBeVisible());

    const refreshButton = screen.getByRole('button', { name: 'Refresh agents' });
    expect(getComputedStyle(refreshButton.querySelector('.refresh-icon') as HTMLElement).backgroundColor).toBe('currentColor');

    fireEvent.click(refreshButton);

    expect(state.refreshAgents).toHaveBeenCalledTimes(1);
});

test('routes current-session export through one accessible toolbar submenu', async () => {
    const state = renderSidebar();
    const trigger = screen.getByRole('button', { name: 'Export sessions' });
    expect(screen.getAllByRole('button', { name: /Export sessions/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Export current conversation' })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(await screen.findByRole('menuitem', { name: 'Historical sessions' })).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Current session' }));
    expect(state.exportSession).toHaveBeenCalledTimes(1);
    expect(state.exportSession).toHaveBeenCalledWith(state.sessions[0]);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('opens historical export with zero active sessions without changing chat state', async () => {
    const loadSession = jest.fn();
    const state = renderSidebar({ currentSessionId: undefined, sessions: [], loadSession });
    const entry = screen.getByRole('button', { name: 'Export sessions' });
    expect(entry).toBeEnabled();
    fireEvent.click(entry);
    const current = await screen.findByRole('menuitem', { name: 'Current session' });
    expect(current).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(current);
    expect(state.exportSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Historical sessions' }));
    expect(await screen.findByRole('dialog', { name: 'Export historical sessions' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Agents' })).toBeInTheDocument();
    expect(screen.getByText('2 of 2 selected')).toBeInTheDocument();
    expect(entry).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(loadSession).not.toHaveBeenCalled();
    expect(state.selectSession).not.toHaveBeenCalled();
    expect(state.setAgent).not.toHaveBeenCalled();
    expect(state.createSession).not.toHaveBeenCalled();
    expect(state.exportSession).not.toHaveBeenCalled();
});

test('opens the export menu from the keyboard and offers history when current ID is stale', async () => {
    renderSidebar({ currentSessionId: 'missing' });
    const entry = screen.getByRole('button', { name: 'Export sessions' });
    fireEvent.keyDown(entry, { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Current session' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Historical sessions' }));
    expect(await screen.findByRole('dialog', { name: 'Export historical sessions' })).toBeVisible();
});

test('dismisses the export menu with Escape and returns focus to its trigger', async () => {
    renderSidebar();
    const entry = screen.getByRole('button', { name: 'Export sessions' });
    entry.focus();
    fireEvent.keyDown(entry, { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Historical sessions' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 27 });
    await waitFor(() => expect(entry).toHaveAttribute('aria-expanded', 'false'));
    expect(entry).toHaveFocus();
});

test('passes the rename hook action through to the history popover', () => {
    const state = renderSidebar();
    expect(SessionHistoryPopover).toHaveBeenLastCalledWith(expect.objectContaining({ onRename: state.renameSession }), expect.anything());
});

test('disables agent refresh while discovery is running', async () => {
    renderSidebar({ agentDiscoveryLoading: true });

    fireEvent.click(screen.getByRole('button', { name: /DeepSeek/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh agents' })).toBeDisabled());
});

test('renders theme-following logos for catalog agents', async () => {
    renderSidebar({
        activeAgentName: 'OpenCode',
        agentServers: [
            { name: 'OpenCode', available: true },
            { name: 'Claude Code', available: true },
            { name: 'Codex', available: true },
            { name: 'Trae', available: true },
        ],
    });

    const trigger = screen.getByRole('button', { name: /^OpenCode$/i });
    expect(trigger.querySelector('[data-agent-icon="themed"]')).not.toBeNull();

    fireEvent.click(trigger);
    expect((await screen.findByRole('option', { name: 'OpenCode' })).querySelector('[data-agent-icon="themed"]')).not.toBeNull();
    expect((await screen.findByRole('option', { name: 'Codex' })).querySelector('[data-agent-icon="themed"]')).not.toBeNull();
    expect((await screen.findByRole('option', { name: 'Claude Code' })).querySelector('[data-agent-icon="static"]')).not.toBeNull();
    expect((await screen.findByRole('option', { name: 'Trae' })).querySelector('[data-agent-icon="static"]')).not.toBeNull();
});

test('hides undetected catalog agents from the picker', async () => {
    renderSidebar({
        agentServers: [
            { name: 'DeepSeek', available: true },
            { name: 'OpenCode', available: false },
        ],
    });

    fireEvent.click(screen.getByRole('button', { name: /DeepSeek/i }));
    expect(await screen.findByRole('option', { name: 'DeepSeek' })).toBeVisible();
    expect(screen.queryByRole('option', { name: /OpenCode/i })).not.toBeInTheDocument();
});

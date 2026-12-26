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
import * as testing from '@testing-library/react';
import Version from '../components/ToolBox/Version';
import { ONBOARDING_OPEN_EVENT } from '../onboarding/events';
import VersionInfo from '../version_info.json';
import { RELEASES_PAGE_URL, UPDATE_EVENT, type UpdateState } from './state';
import { candidate, installMediaQuery, installUpdateHost, renderUpdate, state } from './testing/fixtures';

// The history fixtures compare against a fixed installed build, not the checkout's build metadata.
jest.mock('../version_info.json', () => ({ version: '7.0.RC1', modifyTime: '2026/11/06' }));
jest.mock('@/components/KbdShortcuts', () => ({ ShortcutsModal: () => null }));
jest.mock('@/utils', () => ({
    HELP_LINKS: {
        documentation: 'https://example.invalid/docs',
        help_feedback: 'https://example.invalid/issues',
    },
}));
jest.mock('@insight/lib/components', () => ({
    Popover: jest.requireActual('../../../lib/src/components/MIPopover').MIPopover,
}));

const { act, fireEvent, screen, waitFor, within } = testing;
let nativeState: UpdateState;
let postMessage: jest.Mock;
let restoreHost: () => void;
let restoreMediaQuery: () => void;

const publish = (next: UpdateState): void => {
    nativeState = next;
    window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: next }));
};

function openHelp(view = <Version />): HTMLElement {
    renderUpdate(view);
    const help = screen.getByRole('button', { name: 'Help' });
    fireEvent.click(help);
    return help;
}

test.each([
    ['dark', 'en', 'What\'s New'],
    ['light', 'zh', '新版本特性'],
] as const)('keeps the %s help popover and opens release notes before About (%s)', async (theme, language, entry) => {
    renderUpdate(<Version />, { theme, language });
    const help = screen.getByRole('button', { name: language === 'zh' ? '帮助' : 'Help' });
    expect(within(help).getByTestId('help-icon').parentElement).toHaveClass('size-20');
    fireEvent.click(help);
    const menu = await screen.findByRole('menu');
    expect(menu.closest('.ant-popover')).not.toBeNull();
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => item.querySelector('svg')?.getAttribute('data-icon'))).toEqual([
        'gold', 'file-text', 'question-circle', 'edit', null, 'info-circle',
    ]);
    expect(items[4]).toHaveAccessibleName(entry);
    expect(items[4].querySelector('svg')).not.toBeNull();
    expect(items[5]).toHaveAccessibleName(language === 'zh' ? /关于/ : /About/);
    const onOpen = jest.fn();
    window.addEventListener(ONBOARDING_OPEN_EVENT, onOpen, { once: true });
    fireEvent.click(items[4]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(help).toHaveAttribute('aria-expanded', 'false');
});

test('logs, documentation and feedback keep the help menu open', () => {
    const help = openHelp();
    const menu = within(screen.getByRole('menu'));
    fireEvent.click(menu.getByRole('menuitem', { name: 'Show Log in Explorer' }));
    expect(postMessage).toHaveBeenCalledWith('showLogInExplorer');
    expect(help).toHaveAttribute('aria-expanded', 'true');
    for (const [name, url] of [['Documentation', 'https://example.invalid/docs'], ['Help & Feedback', 'https://example.invalid/issues']]) {
        const item = menu.getByRole('menuitem', { name });
        item.focus();
        fireEvent.click(item);
        expect(postMessage).toHaveBeenCalledWith(`openUrl|${url}`);
        expect(help).toHaveAttribute('aria-expanded', 'true');
        expect(item).toHaveFocus();
    }
});

test('the version entry propagates native installation capability to the notice and About', async () => {
    nativeState = state({ installationSupported: false });
    renderUpdate(<Version />);
    const notice = await screen.findByRole('complementary');
    expect(within(notice).getByRole('button', { name: 'Download' })).toBeDisabled();
    fireEvent.click(within(notice).getByRole('button', { name: 'Details' }));
    const dialog = await screen.findByRole('dialog', { name: 'About MindStudio Insight' });
    expect(within(dialog).getByRole('button', { name: 'Download' })).toBeDisabled();
    expect(postMessage).not.toHaveBeenCalledWith('updater|start');
});

test.each(['preparing', 'cancellingInstall', 'error'] as const)('update stage %s closes the help menu when About opens', async stage => {
    nativeState = state({ stage: 'downloading' });
    const help = openHelp();
    const releaseNotes = within(screen.getByRole('menu')).getByTestId('help-whats-new');
    act(() => {
        publish(stage === 'error' ? state({ stage, errorStage: 'update', message: 'checksum' }) : state({ stage }));
    });
    expect(await screen.findByRole('dialog', { name: 'About MindStudio Insight' })).toBeInTheDocument();
    expect(help).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(releaseNotes).not.toBeInTheDocument();
    fireEvent.click(help);
    expect(help).toHaveAttribute('aria-expanded', 'false');
});

test('restoring a native preparation snapshot reopens progress without an extra confirmation', async () => {
    renderUpdate(<Version />);
    act(() => { publish(state({ stage: 'preparing', taskId: 'update-restored' })); });
    const dialog = await screen.findByRole('dialog', { name: 'About MindStudio Insight' });
    expect(within(dialog).getByText(/Preparing to restart/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel this update' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument();
});

test('preparation stage allows closing the modal to return to work while task continues', async () => {
    renderUpdate(<Version />);
    act(() => { publish(state({ stage: 'preparing', taskId: 'update-123' })); });
    const dialog = await screen.findByRole('dialog', { name: 'About MindStudio Insight' });
    expect(within(dialog).getByText(/Preparing to restart/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'About MindStudio Insight' })).not.toBeInTheDocument();
    });
});

beforeEach(() => {
    window.localStorage.clear();
    restoreMediaQuery = installMediaQuery();
    jest.spyOn(document, 'hasFocus').mockReturnValue(true);
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    nativeState = state();
    postMessage = jest.fn((command: string) => {
        if (command === 'updater|state' || command.startsWith('updater|check|')) {
            publish(nativeState);
        } else if (command === 'updater|start') {
            publish(state({ stage: 'downloading', received: 1024, total: 4096 }));
        } else if (command === 'updater|cancel') {
            publish(state());
        }
    });
    restoreHost = installUpdateHost(postMessage);
});

afterEach(() => {
    jest.restoreAllMocks();
    window.localStorage.clear();
    restoreHost();
    restoreMediaQuery();
});

const openAbout = async (language: 'en' | 'zh' = 'en'): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '帮助' : 'Help' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: language === 'zh' ? /关于/ : /About/ }));
    await screen.findByRole('dialog');
};

test('startup notification is non-modal and dismissing it preserves unread state across remounts', async () => {
    const view = renderUpdate(<Version />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss update notification' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: 'Unread software update' })).toBeInTheDocument();
    expect(postMessage).not.toHaveBeenCalledWith('updater|start');
    expect(window.localStorage.getItem('msinsight.update.notified')).toBe('26.2.0');
    view.unmount();
    renderUpdate(<Version />);
    await waitFor(() => { expect(postMessage).toHaveBeenCalledWith(`updater|check|${VersionInfo.version}|startup`); });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: 'Unread software update' })).toBeInTheDocument();
});

test('the log entry stays interactive without desktop IPC', () => {
    Reflect.deleteProperty(window, 'ipc');
    const help = openHelp();
    const menu = screen.getByRole('menu');
    const [shortcuts, logs, documentation, , , about] = within(menu).getAllByRole('menuitem');

    expect(logs).toBeEnabled();
    expect(fireEvent.pointerDown(logs)).toBe(true);
    expect(fireEvent.pointerDown(menu)).toBe(false);
    expect(shortcuts).toHaveFocus();
    fireEvent.keyDown(shortcuts, { key: 'ArrowDown' });
    expect(logs).toHaveFocus();
    fireEvent.click(logs);
    expect(postMessage).not.toHaveBeenCalledWith('showLogInExplorer');
    expect(help).toHaveAttribute('aria-expanded', 'true');
    expect(logs).toHaveFocus();
    fireEvent.keyDown(logs, { key: 'ArrowDown' });
    expect(documentation).toHaveFocus();
    fireEvent.keyDown(documentation, { key: 'ArrowUp' });
    expect(logs).toHaveFocus();
    fireEvent.keyDown(logs, { key: 'ArrowUp' });
    expect(shortcuts).toHaveFocus();
    fireEvent.keyDown(shortcuts, { key: 'ArrowUp' });
    expect(about).toHaveFocus();
    fireEvent.keyDown(about, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(help).toHaveFocus();
    fireEvent.click(help);
    const items = screen.getAllByRole('menuitem');
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0], { key: 'End' });
    const last = items[items.length - 1];
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(help).toHaveAttribute('aria-expanded', 'false');
});

test('Escape closes the help menu after it loses focus to the document', () => {
    const help = openHelp();
    const firstItem = screen.getAllByRole('menuitem')[0];
    expect(firstItem).toHaveFocus();
    firstItem.blur();
    expect(document.body).toHaveFocus();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(help).toHaveAttribute('aria-expanded', 'false');
    expect(help).toHaveFocus();

    help.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(help).not.toHaveFocus();
});

test('Escape in another control does not move focus back to Help', () => {
    openHelp(<><Version /><input aria-label="Search" /></>);
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveFocus();
});

test('help and About have unread dots; reading details clears both without downloading', async () => {
    renderUpdate(<Version />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss update notification' }));
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    const about = await screen.findByRole('menuitem', { name: /About/ });
    expect(screen.getAllByRole('img', { name: 'Unread software update' })).toHaveLength(2);
    fireEvent.click(about);
    await screen.findByRole('dialog', { name: 'About MindStudio Insight' });
    await waitFor(() => { expect(screen.queryByRole('img', { name: 'Unread software update' })).not.toBeInTheDocument(); });
    expect(window.localStorage.getItem('msinsight.update.seen')).toBe('26.2.0');
    expect(postMessage).not.toHaveBeenCalledWith('updater|start');
});

test('one update action shows download progress without a second confirmation and survives closing About', async () => {
    renderUpdate(<Version />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));
    await screen.findByRole('progressbar');
    expect(postMessage.mock.calls.filter(([command]) => command === 'updater|start')).toHaveLength(1);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); });
    act(() => { publish(state({ stage: 'error', errorStage: 'update', message: 'network' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to connect');
    fireEvent.click(screen.getByRole('button', { name: 'Re-download' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => { publish(state({ stage: 'downloading', received: 3072, total: 4096 })); });
    await openAbout();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '75');
    expect(screen.getByText('3 KiB / 4 KiB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    await screen.findByRole('button', { name: 'Download' });
    expect(postMessage).toHaveBeenCalledWith('updater|cancel');
});

test('installation errors open About with retry, while installer handoff closes it without a success page', async () => {
    renderUpdate(<Version />);
    await screen.findByRole('complementary');
    act(() => { publish(state({ stage: 'error', errorStage: 'update', message: 'authorization' })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('system authorization was cancelled');
    fireEvent.click(screen.getByRole('button', { name: 'Reinstall' }));
    await screen.findByRole('progressbar');
    expect(postMessage).toHaveBeenCalledWith('updater|start');
    act(() => { publish(state({ stage: 'installing' })); });
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});

test('disabled and unsupported stages display their reason instead of defaulting to history', async () => {
    nativeState = state({ stage: 'disabled', candidate: null });
    renderUpdate(<Version />);
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /About/ }));
    expect(await screen.findByText(/update source is not configured/i)).toBeInTheDocument();
});

test('non-ready history stages are visible and error state allows retry', async () => {
    nativeState = state({
        stage: 'current',
        candidate: null,
        history: { stage: 'error', releases: [], message: 'network' },
    });
    renderUpdate(<Version />);
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /About/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could not load version history/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(postMessage).toHaveBeenCalledWith('updater|history|refresh');
});

test('start uses actionToken when present in snapshot', async () => {
    nativeState = state({ stage: 'available', actionToken: 'tok-abc-123' });
    renderUpdate(<Version />);
    const notice = await screen.findByRole('complementary');
    fireEvent.click(within(notice).getByRole('button', { name: 'Download' }));
    expect(postMessage).toHaveBeenCalledWith('updater|start_token|tok-abc-123');
});

test('automatic check failures do not open About or claim the installed version is current', async () => {
    nativeState = state({ stage: 'error', candidate: null, errorStage: 'check', message: 'network' });
    renderUpdate(<Version />);
    await waitFor(() => { expect(postMessage).toHaveBeenCalledWith(`updater|check|${VersionInfo.version}|startup`); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await openAbout();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to connect');
    expect(screen.queryByText('There is no newer stable version in the configured update source.')).not.toBeInTheDocument();
});

test('background window defers the notification until visible', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    renderUpdate(<Version />);
    await waitFor(() => { expect(postMessage).toHaveBeenCalledWith(`updater|check|${VersionInfo.version}|startup`); });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: 'Unread software update' })).toBeInTheDocument();
    visibility.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(await screen.findByRole('complementary')).toBeInTheDocument();
});

test('startup notice remains visible when initial state available is followed by startup checking and available', async () => {
    nativeState = state({ stage: 'available', source: 'startup' });
    postMessage.mockImplementation((command: string) => {
        if (command === 'updater|state') { publish(nativeState); }
        if (command.endsWith('|startup')) {
            publish(state({ stage: 'checking', source: 'startup' }));
        }
    });
    renderUpdate(<Version />);
    expect(await screen.findByRole('complementary')).toBeInTheDocument();
    act(() => { publish(state({ stage: 'available', source: 'startup' })); });
    expect(screen.getByRole('complementary')).toBeInTheDocument();
});

test('current build hides higher history versions until a check confirms a candidate', async () => {
    nativeState = state({
        stage: 'current',
        candidate: null,
        history: {
            stage: 'ready',
            releases: [{ version: '26.0.10', publishedAt: '2026-11-06', notes: 'older' }],
            message: null,
        },
    });
    renderUpdate(<Version />);
    await openAbout();
    const nav = screen.getByRole('navigation', { name: 'Version information' });
    expect(within(nav).getByRole('button', { name: /7\.0\.RC1\s*Current/ })).toBeVisible();
    expect(nav).not.toHaveTextContent('26.0.10');
    expect(nav).not.toHaveTextContent('Latest');
});

test('a manual check completing after About closes does not reopen it or show a startup notification', async () => {
    nativeState = state({ stage: 'idle', candidate: null });
    postMessage.mockImplementation((command: string) => {
        if (command === 'updater|state') { publish(nativeState); }
        if (command.endsWith('|manual')) { publish(state({ stage: 'checking', candidate: null, source: 'manual' })); }
    });
    renderUpdate(<Version />);
    await openAbout();
    fireEvent.click(screen.getAllByRole('button', { name: 'Check for updates' })[0]);
    screen.getAllByRole('button', { name: 'Checking for updates...' }).forEach((btn) => expect(btn).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); });
    act(() => { publish(state({ source: 'manual' })); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: 'Unread software update' })).toBeInTheDocument();
});

test('browser-only hosts retain About but do not send update commands', async () => {
    window.msinsightUpdaterSupported = false;
    renderUpdate(<Version />);
    await openAbout();
    screen.getAllByRole('button', { name: 'Check for updates' }).forEach((btn) => expect(btn).toBeDisabled());
    expect(postMessage).not.toHaveBeenCalled();
});

test('About requests history only and the header sends just one manual check IPC', async () => {
    nativeState = state({ stage: 'current', candidate: null });
    renderUpdate(<Version />);
    await waitFor(() => { expect(postMessage).toHaveBeenCalledWith(`updater|check|${VersionInfo.version}|startup`); });
    postMessage.mockClear();
    await openAbout();
    expect(postMessage.mock.calls).toEqual([['updater|state'], ['updater|history']]);
    act(() => publish(state({
        stage: 'current',
        candidate: null,
        history: {
            stage: 'ready',
            message: null,
            releases: [
                { version: VersionInfo.version, publishedAt: '2026-10-20', notes: 'Current release notes' },
                { version: '1.0.0', publishedAt: '2025-10-20', notes: 'Older hidden version' },
            ],
        },
    })));
    expect(screen.queryByRole('button', { name: '1.0.0' })).not.toBeInTheDocument();
    expect(screen.getByText('Current release notes')).toBeVisible();
    const check = screen.getByRole('button', { name: 'Check for updates' });
    expect(check.closest('.about-header-bar')).toBeInTheDocument();
    expect(check).toHaveClass('ant-btn-primary');
    postMessage.mockClear();
    fireEvent.click(check);
    expect(postMessage.mock.calls).toEqual([[`updater|check|${VersionInfo.version}|manual`]]);
    act(() => publish({ ...nativeState, stage: 'checking', source: 'manual' }));
    expect(screen.getByRole('button', { name: 'Checking for updates...' })).toBeDisabled();
    expect(check.querySelector('.ant-spin')).toBeNull();
    act(() => publish({ ...nativeState, stage: 'current' }));
    // Stays on current version detail page and shows transient button feedback instead of wiping the detail view.
    expect(screen.getByRole('heading', { name: VersionInfo.version })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No newer version found' })).toBeDisabled();
    expect(screen.queryByText('There is no newer stable version in the configured update source.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View more on GitCode' }));
    expect(postMessage).toHaveBeenCalledWith(`openUrl|${RELEASES_PAGE_URL}`);
    expect(postMessage).not.toHaveBeenCalledWith('updater|start');
});

test('timeline shows at most 5 versions (newest 4 higher versions plus current) and hides older versions', async () => {
    nativeState = state({ stage: 'available', candidate: { ...candidate, version: '26.2.6' } });
    renderUpdate(<Version />);
    await openAbout();
    act(() => publish(state({
        stage: 'available',
        candidate: { ...candidate, version: '26.2.6' },
        history: {
            stage: 'ready',
            message: null,
            releases: [
                { version: '26.2.6', publishedAt: '2026-11-26', notes: 'v6' },
                { version: '26.2.5', publishedAt: '2026-11-25', notes: 'v5' },
                { version: '26.2.4', publishedAt: '2026-11-24', notes: 'v4' },
                { version: '26.2.3', publishedAt: '2026-11-23', notes: 'v3' },
                { version: '26.2.2', publishedAt: '2026-11-22', notes: 'v2' },
                { version: '26.2.1', publishedAt: '2026-11-21', notes: 'v1' },
                { version: '1.0.0', publishedAt: '2025-01-01', notes: 'too old' },
            ],
        },
    })));
    const nav = screen.getByRole('navigation', { name: 'Version information' });
    // Newest 4 higher versions (26.2.6, 26.2.5, 26.2.4, 26.2.3) + current (7.0.RC1) = 5 total.
    expect(within(nav).getByRole('button', { name: /26\.2\.6\s*Latest/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.2.5' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.2.4' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.2.3' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /7\.0\.RC1/ })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '26.2.2' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '26.2.1' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '1.0.0' })).not.toBeInTheDocument();
    // The single check action stays in the About header across timeline selections.
    expect(within(nav).queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('button', { name: /7\.0\.RC1/ }));
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeInTheDocument();
});

test('history releaseUrl drives both detail link and GitCode releases page when already up to date', async () => {
    const postMessage = jest.fn();
    Object.defineProperty(window, 'ipc', { value: { postMessage }, configurable: true });
    renderUpdate(<Version />);
    await openAbout();
    act(() => publish(state({
        stage: 'current',
        candidate: null,
        history: {
            stage: 'ready',
            message: null,
            releases: [{
                version: VersionInfo.version,
                publishedAt: '2026-11-23',
                notes: 'Custom repo release',
                releaseUrl: 'https://gitcode.com/CustomOrg/msinsight/releases/tag/7.0.RC1',
            }],
        },
    })));
    fireEvent.click(screen.getByRole('button', { name: /7\.0\.RC1\s*Current/ }));
    fireEvent.click(screen.getByRole('link', { name: /More version info/ }));
    expect(postMessage).toHaveBeenCalledWith('openUrl|https://gitcode.com/CustomOrg/msinsight/releases/tag/7.0.RC1');
    fireEvent.click(screen.getByRole('button', { name: 'View more on GitCode' }));
    expect(postMessage).toHaveBeenCalledWith('openUrl|https://gitcode.com/CustomOrg/msinsight/releases');
});

test('installation preparation returns from history and prevents switching away', async () => {
    renderUpdate(<Version />);
    await openAbout();
    act(() => publish(state({
        candidate: { ...candidate, version: '26.3.0' },
        history: {
            stage: 'ready',
            message: null,
            releases: [{ version: '26.2.0', publishedAt: '2026-10-20', notes: 'Historical improvement' }],
        },
    })));
    fireEvent.click(screen.getByRole('button', { name: '26.2.0' }));
    expect(screen.getByText('Historical improvement')).toBeVisible();
    act(() => publish({ ...nativeState, stage: 'preparing', taskId: 'history-preparation' }));
    expect(screen.queryByText('Historical improvement')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel this update' })).toBeVisible();
});

test('downloaded stage keeps the ready notice after About closes', async () => {
    renderUpdate(<Version />);
    await openAbout();
    act(() => { publish(state({ stage: 'downloaded' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('Update ready')).toBeInTheDocument();
    expect(screen.getByText(/will close and restart during installation/)).toBeInTheDocument();
});

test('downloading and downloaded stages display corresponding indicator badges', async () => {
    renderUpdate(<Version />);
    act(() => { publish(state({ stage: 'downloading', received: 1024, total: 4096 })); });
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: 'Downloading update' })).toBeInTheDocument();
    act(() => { publish(state({ stage: 'downloaded' })); });
    expect(within(screen.getByRole('button', { name: 'Help' })).getByRole('img', { name: /Version 26.2.0 is ready to install/i })).toBeInTheDocument();
});

test('dismissed downloaded notice stays dismissed across About open and close', async () => {
    renderUpdate(<Version />);
    act(() => { publish(state({ stage: 'downloaded' })); });
    const notice = await screen.findByRole('complementary', { name: 'Software update' });
    fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss update notification' }));
    expect(screen.queryByRole('complementary', { name: 'Software update' })).not.toBeInTheDocument();

    await openAbout();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'About MindStudio Insight' })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('complementary', { name: 'Software update' })).not.toBeInTheDocument();
});

test('untrusted clicks cannot trigger check, start, or cancel when NODE_ENV is production', async () => {
    const env = process.env as Record<string, string | undefined>;
    const previousEnv = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
        renderUpdate(<Version />);
        await openAbout();
        postMessage.mockClear();

        act(() => { publish(state({ stage: 'current' })); });
        fireEvent.click(screen.getAllByRole('button', { name: 'Check for updates' })[0]);
        expect(postMessage).not.toHaveBeenCalledWith(expect.stringContaining('updater|check'));

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        act(() => { publish(state({ stage: 'available', source: 'startup', candidate: { ...candidate, version: '26.3.0' } })); });
        fireEvent.click(screen.getByRole('button', { name: 'Download' }));
        expect(postMessage).not.toHaveBeenCalledWith('updater|start');

        act(() => { publish(state({ stage: 'downloading', received: 1024, total: 4096 })); });
        await openAbout();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
        expect(postMessage).not.toHaveBeenCalledWith('updater|cancel');
    } finally {
        env.NODE_ENV = previousEnv;
    }
});

const languages = [
    {
        language: 'en',
        available: 'New version available',
        download: 'Download',
        view: 'Details',
        later: 'Later',
        restart: 'Install & restart',
        preparing: /Preparing to restart/,
        cancel: 'Cancel this update',
        ready: /Version 26.2.0 is ready to install/i,
        readyHeading: 'Update package ready',
        readyDescription: /System permission may be requested/,
    },
    {
        language: 'zh',
        available: '检查到新版本',
        download: '下载更新包',
        view: '查看详情',
        later: '稍后提醒',
        restart: '重启并安装',
        preparing: /正在准备重启/,
        cancel: '取消本次更新',
        ready: /新版本 26.2.0 已就绪/,
        readyHeading: '更新包已准备就绪',
        readyDescription: /系统可能会请求安装授权/,
    },
] satisfies Array<{
    language: 'en' | 'zh';
    available: string;
    download: string;
    view: string;
    later: string;
    restart: string;
    preparing: RegExp;
    cancel: string;
    ready: RegExp;
    readyHeading: string;
    readyDescription: RegExp;
}>;

test.each(languages)('$language notification, ready package and preparation cancellation share one lifecycle', async (labels) => {
    renderUpdate(<Version />, { language: labels.language });
    const notice = await screen.findByRole('complementary');
    expect(within(notice).getByText(labels.available)).toBeInTheDocument();
    expect(within(notice).getByText('26.2.0')).toBeInTheDocument();
    expect(within(notice).getByRole('button', { name: labels.download })).toBeEnabled();
    fireEvent.click(within(notice).getByRole('button', { name: labels.view }));
    const dialog = await screen.findByRole('dialog');
    act(() => { publish(state({ stage: 'downloaded', received: 4096, total: 4096 })); });
    expect(within(dialog).getByRole('heading', { name: labels.readyHeading })).toBeInTheDocument();
    expect(within(dialog).getByText(labels.readyDescription)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: labels.restart })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: labels.later }));
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); });
    expect(screen.getByRole('img', { name: labels.ready })).toBeInTheDocument();
    await openAbout(labels.language);
    fireEvent.click(screen.getByRole('button', { name: labels.restart }));
    expect(postMessage).toHaveBeenCalledWith('updater|start');
    act(() => { publish(state({ stage: 'preparing', taskId: 'cancel-preparation' })); });
    expect(screen.getByText(labels.preparing)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    expect(postMessage).toHaveBeenCalledWith('updater|cancel');
    act(() => { publish(state({ stage: 'downloaded', received: 4096, total: 4096 })); });
    expect(screen.getByRole('heading', { name: labels.readyHeading })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.restart })).toBeEnabled();
    expect(screen.getByRole('button', { name: labels.later })).toBeEnabled();
});

test('startup check while downloaded package is cached does not flash available notice', async () => {
    renderUpdate(<Version />, { language: 'en' });
    act(() => { publish(state({ stage: 'downloaded', received: 4096, total: 4096, actionToken: 't1' })); });
    const notice = await screen.findByRole('complementary');
    expect(within(notice).getByText('Update ready')).toBeInTheDocument();

    act(() => { publish(state({ stage: 'checking', source: 'startup', actionToken: null })); });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();

    act(() => { publish(state({ stage: 'downloaded', received: 4096, total: 4096, actionToken: 't2' })); });
    const restored = await screen.findByRole('complementary');
    expect(within(restored).getByText('Update ready')).toBeInTheDocument();
});

test('timeline reserves both endpoints even with excess entries above and below the candidate', async () => {
    nativeState = state({
        stage: 'available',
        candidate: { version: '26.9.0', publishedAt: '2026-11-22', notes: 'latest', sizeBytes: 1024, releaseUrl: null },
        history: {
            stage: 'ready',
            message: null,
            releases: [
                ...['26.10.0', '26.11.0', '26.12.0', '26.13.0', '26.14.0'].map(version => ({ version, publishedAt: null, notes: '' })),
                { version: '26.8.0', publishedAt: '2026-11-21', notes: 'n8' },
                { version: '26.7.0', publishedAt: '2026-11-20', notes: 'n7' },
                { version: '26.6.0', publishedAt: '2026-11-19', notes: 'n6' },
                { version: '26.5.0', publishedAt: '2026-11-18', notes: 'n5' },
                { version: '26.4.0', publishedAt: '2026-11-17', notes: 'n4' },
                { version: '26.3.0', publishedAt: '2026-11-16', notes: 'n3' },
                { version: '26.2.0', publishedAt: '2026-11-15', notes: 'n2' },
                { version: '26.1.0', publishedAt: '2026-11-14', notes: 'n1' },
            ],
        },
    });
    renderUpdate(<Version />);
    await openAbout();
    const nav = await screen.findByRole('navigation', { name: 'Version information' });
    expect(nav.querySelectorAll('.timeline-version')).toHaveLength(5);
    expect(within(nav).getByRole('button', { name: /26\.9\.0\s*Latest/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.8.0' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.7.0' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '26.6.0' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /7\.0\.RC1/ })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '26.5.0' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: '26.1.0' })).not.toBeInTheDocument();
});

test('timeline follows the confirmed ceiling even if a refresh fails or a release is withdrawn', async () => {
    nativeState = state({
        candidate: { ...candidate, version: '26.3.0' },
        history: {
            stage: 'ready',
            message: null,
            releases: [
                { version: '26.4.0', publishedAt: '2026-11-26', notes: 'unconfirmed' },
                { version: '26.3.0', publishedAt: '2026-11-25', notes: 'candidate' },
                { version: '26.2.0', publishedAt: '2026-11-20', notes: 'previous release' },
                { version: '26.1.0', publishedAt: '2026-11-15', notes: 'older higher' },
            ],
        },
    });
    renderUpdate(<Version />);
    await openAbout();
    const nav = await screen.findByRole('navigation', { name: 'Version information' });
    const versions = (): string[] => Array.from(nav.querySelectorAll('.timeline-version'), item => item.textContent ?? '');
    expect(versions()).toEqual(['26.3.0', '26.2.0', '26.1.0', VersionInfo.version]);
    fireEvent.click(within(nav).getByRole('button', { name: '26.2.0' }));
    expect(screen.getByText('previous release')).toBeVisible();
    act(() => publish(state({ history: { stage: 'error', message: 'network', releases: nativeState.history?.releases ?? [] } })));
    expect(versions()).toEqual(['26.2.0', '26.1.0', VersionInfo.version]);
    expect(within(nav).getByRole('button', { name: /26\.2\.0\s*Latest/ })).toBeVisible();
    expect(screen.queryByText('previous release')).not.toBeInTheDocument();
    act(() => publish({ ...nativeState, stage: 'error', errorStage: 'check', message: 'release_withdrawn', candidate: null }));
    expect(versions()).toEqual([VersionInfo.version]);
});

test('Chinese current/latest badges share a grey style and logs sit below the timeline', async () => {
    renderUpdate(<Version />, { language: 'zh', theme: 'light' });
    await openAbout('zh');
    const nav = screen.getByRole('navigation');
    for (const label of ['当前', '最新']) {
        expect(within(nav).getByText(label)).toHaveStyle({ background: '#f0f0f0', color: '#4E5865' });
    }
    const logs = within(nav).getByRole('button', { name: '查看更新日志' });
    expect(logs.querySelector('.anticon-file-text')).toBeInTheDocument();
    expect(logs.closest('.timeline-logs')).toBe(nav.lastElementChild);
    expect(logs.parentElement).toHaveStyle({ marginTop: 'auto' });
    fireEvent.click(logs);
    expect(postMessage).toHaveBeenCalledWith('updater|logs');
});

test('checking keeps the downloaded candidate ready after visiting release history', async () => {
    nativeState = state({
        stage: 'downloaded',
        received: 4096,
        total: 4096,
        history: {
            stage: 'ready',
            message: null,
            releases: [{ version: '26.1.0', publishedAt: '2026-10-20', notes: '历史版本说明' }],
        },
    });
    renderUpdate(<Version />, { language: 'zh' });
    await openAbout('zh');
    expect(screen.getByRole('button', { name: '重启并安装' })).toBeEnabled();
    nativeState = { ...nativeState, stage: 'checking', source: 'manual' };
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(screen.getByRole('button', { name: '重启并安装' })).toBeDisabled();

    const timeline = within(screen.getByRole('navigation'));
    fireEvent.click(timeline.getByRole('button', { name: '26.1.0' }));
    expect(screen.getByText('历史版本说明')).toBeVisible();
    fireEvent.click(timeline.getByRole('button', { name: /26\.2\.0\s*最新/ }));
    const readyBanner = screen.getByText('更新包已准备就绪').closest('[role="status"]');
    expect(readyBanner).toBeVisible();
    expect(readyBanner).toHaveClass('success');
    expect(screen.getByRole('button', { name: '稍后提醒' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '重启并安装' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '下载更新包' })).not.toBeInTheDocument();
});

test('checking preserves ready actions only for the explicitly downloaded candidate', async () => {
    const downloaded = state({ stage: 'downloaded', candidate: { ...candidate, version: '26.3.0' }, received: 4096, total: 4096 });
    nativeState = downloaded;
    renderUpdate(<Version />);
    await openAbout();
    act(() => publish({ ...downloaded, stage: 'checking' }));
    expect(screen.getByRole('button', { name: 'Install & restart' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Later' })).toBeDisabled();
    expect(screen.getByText('Update package ready')).toBeVisible();
    const changed = { ...downloaded, candidate: { ...candidate, version: '26.4.0' } };
    act(() => publish({ ...changed, stage: 'checking' }));
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    act(() => publish({ ...changed, stage: 'available' }));
    act(() => publish({ ...changed, stage: 'checking' }));
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Install & restart' })).not.toBeInTheDocument();
    expect(screen.queryByText('Update package ready')).not.toBeInTheDocument();
});

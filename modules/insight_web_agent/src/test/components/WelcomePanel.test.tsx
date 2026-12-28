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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18n from '@insight/lib/i18n';
import * as api from '../../api';
import { ChatStateProvider, useChatState } from '../../hooks/useChatState';
import { WelcomePanel } from '../../components/WelcomePanel';
import { Composer } from '../../components/Composer';

jest.mock('antd', () => ({ message: { error: jest.fn() } }));
jest.mock('@insight/lib/components', () => ({ Select: () => null }), { virtual: true });
jest.mock('../../env', () => ({
    apiUrl: (path: string) => path,
    capabilityAuthHeaders: () => ({}),
    eventsUrl: () => '/api/events',
}));
jest.mock('../../components/welcomeDotsEffect', () => ({ createWelcomeDotsEffect: jest.fn() }));
jest.mock('../../api', () => ({
    fetchState: jest.fn(),
    fetchAgents: jest.fn(),
    fetchSessions: jest.fn(),
    sendPrompt: jest.fn(),
}));

const mockSendPrompt = api.sendPrompt as jest.Mock;
let eventSource: { onmessage?: (event: { data: string }) => void };
const originalEventSource = globalThis.EventSource;

beforeEach(async () => {
    await i18n.changeLanguage('zhCN');
    (api.fetchState as jest.Mock).mockResolvedValue({ initialized: true, configOptions: [] });
    (api.fetchAgents as jest.Mock).mockResolvedValue({ agentServers: [], discoveryLoading: false });
    (api.fetchSessions as jest.Mock).mockResolvedValue([]);
    mockSendPrompt.mockResolvedValue({ ok: true, sessionId: 'session-1' });
    (globalThis as any).EventSource = class {
        constructor() { eventSource = this; }
        onmessage?: (event: { data: string }) => void;
        close = jest.fn();
    };
});

afterEach(async () => {
    jest.clearAllMocks();
    globalThis.EventSource = originalEventSource;
    await i18n.changeLanguage('enUS');
});

const StateProbe = (): JSX.Element => {
    const { createSession, isDraftSession } = useChatState();
    return <button onClick={() => createSession()} type="button">{isDraftSession ? 'New draft' : 'New session'}</button>;
};

const renderWelcome = async (): Promise<void> => {
    render(<ChatStateProvider><WelcomePanel /><Composer /><StateProbe /></ChatStateProvider>);
    await screen.findByRole('button', { name: 'New draft' });
};

const clickGuide = (title: string): void => {
    const button = screen.getByRole('button', { name: new RegExp(`^${title}`) });
    act(() => button.focus());
    fireEvent.click(button);
};

test.each([
    ['内存优化助手', '内存优化助手', 'memory-tuning-assistant'],
    ['快慢卡分析助手', '快慢卡分析助手', 'slow-card-analysis-assistant'],
    ['咨询领域知识', '领域知识库', 'rag'],
])('shows only one label and focuses the composer when clicking %s repeatedly', async (title, label, id) => {
    await renderWelcome();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '问题' } });
    for (let index = 0; index < 2; index += 1) {
        clickGuide(title);
        const input = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(input).toHaveValue('问题');
        expect(document.querySelectorAll('.guide-label')).toHaveLength(1);
        expect(document.querySelector('.guide-label')).toHaveTextContent(label);
        expect(document.querySelector('.guide-label')).toHaveAttribute('data-guide', id);
        expect(document.querySelector('.guide-label > .expert-logo:first-child')).toHaveAttribute('aria-hidden', 'true');
        expect(input).toHaveFocus();
        expect(input.selectionStart).toBe(2);
        expect(input.selectionEnd).toBe(2);
    }
    expect(mockSendPrompt).not.toHaveBeenCalled();
});

test.each([
    ['内存优化助手', 'memory-tuning-assistant'],
    ['快慢卡分析助手', 'slow-card-analysis-assistant'],
])('sends the %s preset with edited input and clears it for the next message', async (title, preset) => {
    await renderWelcome();
    clickGuide(title);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited analysis request' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledWith(
        'edited analysis request', true, undefined, [], undefined, undefined, preset,
        { expectedAgent: undefined }, expect.any(AbortSignal),
    ));

    act(() => eventSource.onmessage?.({ data: JSON.stringify({ type: 'prompt_status', sessionId: 'session-1', pendingPrompt: false }) }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'next question' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenLastCalledWith(
        'next question', false, 'session-1', [], undefined, undefined, undefined,
        { expectedAgent: undefined }, expect.any(AbortSignal),
    ));
});

test.each([
    ['快慢卡分析助手', 'slow-card-analysis-assistant'],
    ['咨询领域知识', undefined],
])('replaces the memory preset when selecting %s', async (title, preset) => {
    await renderWelcome();
    clickGuide('内存优化助手');
    clickGuide(title);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));
    expect(mockSendPrompt.mock.calls[0][6]).toBe(preset);
});

test.each(['内存优化助手', '快慢卡分析助手'])('removing the %s label clears its preset and keeps the question', async (title) => {
    await renderWelcome();
    clickGuide(title);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ordinary question' } });
    fireEvent.click(screen.getByRole('button', { name: `删除 ${title}` }));
    expect(screen.getByRole('textbox')).toHaveValue('ordinary question');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));
    expect(mockSendPrompt.mock.calls[0][6]).toBeUndefined();
});

test.each(['内存优化助手', '快慢卡分析助手'])('starting a new draft removes the %s preset', async (title) => {
    await renderWelcome();
    clickGuide(title);
    fireEvent.click(screen.getByRole('button', { name: 'New draft' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new draft question' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(mockSendPrompt).toHaveBeenCalledTimes(1));
    expect(mockSendPrompt.mock.calls[0][6]).toBeUndefined();
});

test.each([
    ['内存优化助手', '使用内存分析助手帮我分析当前数据', 'memory-tuning-assistant'],
    ['快慢卡分析助手', '使用快慢卡分析助手帮我分析当前集群数据', 'slow-card-analysis-assistant'],
])('keeps the %s preset when a prompt is queued', async (title, prompt, preset) => {
    await renderWelcome();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'first question' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await screen.findByRole('button', { name: 'New session' });
    clickGuide(title);
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Backspace' });
    expect(screen.getByRole('button', { name: '取消' })).toBeVisible();
    clickGuide(title);
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('button', { name: '取消' })).toBeVisible();
    expect(mockSendPrompt).toHaveBeenCalledTimes(1);
    act(() => eventSource.onmessage?.({ data: JSON.stringify({ type: 'prompt_status', sessionId: 'session-1', pendingPrompt: false }) }));
    await waitFor(() => expect(mockSendPrompt).toHaveBeenLastCalledWith(
        prompt, false, 'session-1', [], undefined, undefined, preset,
        { expectedAgent: undefined }, expect.any(AbortSignal),
    ));
});

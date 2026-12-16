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
import { ThemeProvider } from '@emotion/react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { themeInstance } from '@insight/lib/theme';
import { COMMAND_ERROR_CODES, CommandError } from '@insight/lib/FrontendAgentCommand';
import { ActionBlock } from '../../components/ActionBlock';
import type { ChatMessage } from '../../types';

const mockExecuteFrontendCommand = jest.fn();
const mockCancelFrontendCommand = jest.fn();

jest.mock('../../bridge/frontendAgentCommandTransport', () => ({
    executeFrontendCommand: (...args: unknown[]) => mockExecuteFrontendCommand(...args),
    cancelFrontendCommand: (...args: unknown[]) => mockCancelFrontendCommand(...args),
}));

jest.mock('react-markdown', () => ({
    __esModule: true,
    default: ({ children }: { children: string }) => <MockMarkdown text={children} />,
}));

jest.mock('remark-gfm', () => ({
    __esModule: true,
    default: jest.fn(),
}));

import { MessageList, toolCallDisplayName } from '../../components/MessageList';

const noopPermissionDecision = jest.fn();

const displayError = {
    code: 'COMMAND_NOT_FOUND',
    message: 'Command Acceptance.nonexistentCommand is not recognized.',
    retryable: false,
    details: {
        diagnosticId: '00000000-0000-4000-8000-000000000001',
        source: 'command',
        stage: 'validate',
        outcome: 'not_started',
    },
    state: { activeModule: 'Timeline' },
};

test.each([
    ['project error', 'failed', JSON.stringify(displayError), JSON.stringify(displayError, null, 2)],
    ['minimal project error', 'failed', '{"code":"AB_ERROR","message":"AB failure","retryable":false}', '{\n  "code": "AB_ERROR",\n  "message": "AB failure",\n  "retryable": false\n}'],
    ['legacy text', 'failed', 'AB legacy error\nSpecific stderr', 'AB legacy error\nSpecific stderr'],
    ['incomplete JSON', 'failed', '{"code":"AB_ERROR"', '{"code":"AB_ERROR"'],
    ['non-contract JSON', 'failed', '{"message":"AB failure"}', '{"message":"AB failure"}'],
    ['array result', 'failed', '[{"message":"AB failure"}]', '[{"message":"AB failure"}]'],
    ['completed data', 'completed', JSON.stringify(displayError), JSON.stringify(displayError)],
] as const)('formats %s for display only', (_name, status, output, expected) => {
    const input = '{"command":"Acceptance.nonexistentCommand","args":{}}';
    const toolCall = Object.freeze({
        toolCallId: 'display-error',
        name: 'msinsight',
        status,
        input,
        output,
    });
    render(<MessageList messages={[{
        id: 'display-error-message',
        role: 'assistant',
        content: [{ id: 'display-error-block', type: 'tool', toolCall }],
    }]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} />);
    const values = document.querySelectorAll('.tool-value');
    expect(values).toHaveLength(2);
    expect(values[0].textContent).toBe(input);
    expect(values[1].textContent).toBe(expected);
    expect(toolCall.output).toBe(output);
    if (_name === 'project error') expect(JSON.parse(values[1].textContent ?? '')).toEqual(displayError);
});

test.each([2, null])('renders completed process exit %s as a warning, not success', (exitCode) => {
    render(<MessageList messages={[{
        id: 'process',
        role: 'assistant',
        content: [{
            id: 'bash',
            type: 'tool',
            toolCall: {
                toolCallId: 'bash',
                name: 'Bash',
                status: 'completed',
                process: { exitCode },
                output: 'stderr: missing TASK',
            },
        }],
    }]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} />);
    expect(document.querySelector('.timeline-item.tool')).toHaveClass('failed');
    expect(screen.getByText('Bash command ended')).toBeInTheDocument();
    expect(screen.getByText(`Exit code: ${exitCode ?? 'unknown'}`)).toBeInTheDocument();
    fireEvent.click(document.querySelector('.thinking-timeline > summary') as HTMLElement);
    fireEvent.click(document.querySelector('.timeline-tool-details > summary') as HTMLElement);
    expect(screen.getByText('stderr: missing TASK')).toBeVisible();
});
const actionXml = (blockId: number): string => `<insight-action>
{
  "label": "Block #${blockId}",
  "description": "Highlight block #${blockId}.",
  "command": "MemScope.lifecycleGraph.selectBlock",
  "args": { "blockId": ${blockId} }
}
</insight-action>`;

beforeEach(() => {
    mockExecuteFrontendCommand.mockReset();
    mockCancelFrontendCommand.mockReset();
});

const MockMarkdown = ({ text }: { text: string }): JSX.Element => {
    if (text.includes('```')) {
        return <>
            <pre><code>const value = "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz";</code></pre>
            <table><tbody><tr><th>HeaderHeaderHeaderHeader</th><th>OtherHeaderHeaderHeader</th></tr></tbody></table>
        </>;
    }
    if (text.startsWith('A very long token')) {
        return <p>A very long token abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz and <code>/workspace/really/long/path/that/should/wrap/in/the/panel/file.ts</code></p>;
    }
    return <p>{text}</p>;
};

test('shows the msinsight command as the tool card name', () => {
    expect(toolCallDisplayName({
        toolCallId: 'call-1',
        name: 'msinsight',
        status: 'in_progress',
        input: '{"command":"MemScope.table.getDisplayedData","args":{"targetId":"table-1"}}',
    })).toBe('MemScope.table.getDisplayedData');
    expect(toolCallDisplayName({
        toolCallId: 'call-2',
        name: 'msinsight',
        status: 'in_progress',
        input: 'invalid JSON',
    })).toBe('msinsight');
    expect(toolCallDisplayName({
        toolCallId: 'call-3',
        name: 'other-tool',
        status: 'in_progress',
        input: '{"command":"observe"}',
    })).toBe('other-tool');
});

test.each([false, true])('renders sent images outside collapsed prompt text (with text: %s)', (withText) => {
    render(<MessageList
        messages={[{
            id: 'user-images',
            role: 'user',
            content: [
                ...(withText ? [{ id: 'text', type: 'text' as const, text: 'Explain these images' }] : []),
                { id: 'image-1', type: 'image', name: 'chart.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
                { id: 'image-2', type: 'image', name: 'photo.jpg', mimeType: 'image/jpeg', data: '/9j/4AAQSkZJRg==' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.getByRole('img', { name: 'chart.png' })).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getByRole('img', { name: 'photo.jpg' })).toHaveAttribute('src', 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    expect(document.querySelector('.user-prompt-content img')).toBeNull();
    expect(document.querySelectorAll('.message.user .attachments img')).toHaveLength(2);
});

test.each(['click', 'Enter', ' '])('opens the selected sent image with %s and supports switching and closing', async (trigger) => {
    render(<MessageList
        messages={[{
            id: 'user-preview',
            role: 'user',
            content: [
                { id: 'first', type: 'image', name: 'first.png', mimeType: 'image/png', data: 'Zmlyc3Q=' },
                { id: 'second', type: 'image', name: 'second.png', mimeType: 'image/png', data: 'c2Vjb25k' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);
    const thumbnail = screen.getByRole('button', { name: 'second.png' });
    if (trigger === 'click') await userEvent.click(thumbnail);
    else fireEvent.keyDown(thumbnail, { key: trigger });

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,c2Vjb25k');
    await userEvent.click(screen.getByRole('img', { name: 'left' }));
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,Zmlyc3Q=');
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'second.png' })).toBeInTheDocument();
});

test('renders assistant images as answer content', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-image',
            role: 'assistant',
            content: [{ id: 'image', type: 'image', name: 'result.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);
    expect(screen.getByRole('button', { name: 'result.png' })).toBeInTheDocument();
    expect(document.querySelector('.thinking-timeline')).toBeNull();
});

test('renders assistant content blocks in text-tool-text order', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-ordered',
            role: 'assistant',
            content: [
                { id: 'text-before', type: 'text', text: 'before tool' },
                { id: 'call-1', type: 'tool', toolCall: { toolCallId: 'call-1', name: 'Read', status: 'completed', output: 'done' } },
                { id: 'text-after', type: 'text', text: 'after tool' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const message = document.querySelector('.message') as HTMLElement;
    expect(Array.from(message.children).slice(0, 3).map((node) => node.className)).toEqual(['thinking-timeline answer-meta-details', 'rich-text']);
    expect(message.querySelector('.timeline-item.progress')).toBeInTheDocument();
});

test('only assistant text uses citation numbers, both live and after replay', () => {
    const source = (index: number) => ({
        citationId: `r_12345678-1234-1234-1234-123456789abc_${index}`,
        docName: `guide-${index}.md`, title: 'Guide', section: '', sourcePath: `guide-${index}.md`,
        repositoryUrl: '', sourceCommit: '', sourceUrl: null, sourceUrlOrigin: 'unavailable' as const,
    });
    const thought = source(1);
    const answer = source(2);
    const marker = `[[cite:${thought.citationId}]]`;
    const messages: ChatMessage[] = [{
        id: 'user', role: 'user', content: [{ id: 'question', type: 'text', text: `Explain ${marker}` }],
    }, {
        id: 'assistant', role: 'assistant', content: [
            { id: 'thought', type: 'thinking', text: `Checking ${marker}` },
            { id: 'answer', type: 'text', text: `Answer [[cite:${answer.citationId}]]` },
        ],
        citations: { [thought.citationId]: thought, [answer.citationId]: answer },
    }];
    const view = (items: ChatMessage[]): JSX.Element => (
        <MessageList messages={items} onPermissionDecision={noopPermissionDecision} pendingPrompt={false} />
    );
    const { rerender } = render(view(messages));
    expect(screen.getByText(`Explain ${marker}`)).toBeInTheDocument();
    expect(screen.getByText(`Checking ${marker}`)).toBeInTheDocument();
    expect(screen.getByText('Answer [1]')).toBeInTheDocument();

    rerender(view([messages[0], { ...messages[1], citations: { [answer.citationId]: answer } }]));
    expect(screen.getByText(`Checking ${marker}`)).toBeInTheDocument();
    expect(screen.getByText('Answer [1]')).toBeInTheDocument();
});

test('keeps thinking and tool calls in their original execution order', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-interleaved',
            role: 'assistant',
            content: [
                { id: 'thinking-1', type: 'thinking', text: 'Plan the lookup.' },
                { id: 'call-1', type: 'tool', toolCall: { toolCallId: 'call-1', name: 'rag_retrieve', status: 'completed', output: 'first result' } },
                { id: 'thinking-2', type: 'thinking', text: 'Use the first result.' },
                { id: 'call-2', type: 'tool', toolCall: { toolCallId: 'call-2', name: 'rag_retrieve', status: 'completed', output: 'second result' } },
                { id: 'text-1', type: 'text', text: 'Final answer.' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const message = document.querySelector('.message') as HTMLElement;
    expect(Array.from(message.children).map((node) => node.className)).toEqual(['thinking-timeline answer-meta-details', 'rich-text']);
    expect(message.querySelectorAll('.timeline-item')).toHaveLength(4);
    expect(message.querySelectorAll('.timeline-item.completed')).toHaveLength(4);
    expect(Array.from(message.querySelectorAll('.timeline-title')).map((node) => node.textContent)).toEqual([
        'Thought completed',
        'rag_retrieve completed',
        'Thought completed',
        'rag_retrieve completed',
    ]);
});

test('shows per-step durations when thinking timestamps and tool durations are available', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-timed-timeline',
            role: 'assistant',
            startedAt: 1000,
            durationMs: 13000,
            content: [
                { id: 'thinking-1', type: 'thinking', text: 'Plan', startedAt: 1000 },
                { id: 'call-1', type: 'tool', toolCall: { toolCallId: 'call-1', name: 'Read', status: 'completed', startedAt: 3000, durationMs: 5000, output: 'done' } },
                { id: 'thinking-2', type: 'thinking', text: 'Answer', startedAt: 8000 },
                { id: 'text-1', type: 'text', text: 'Final answer.' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(Array.from(document.querySelectorAll('.timeline-duration')).map((node) => node.textContent)).toEqual(['2.0s', '5.0s', '6.0s']);
    const toolHeadingItems = document.querySelectorAll('.timeline-item.tool .timeline-heading > span');
    expect(Array.from(toolHeadingItems, (item) => item.textContent)).toEqual(['Read completed', '5.0s']);
});

test('keeps tool call output collapsed until the output row is expanded', async () => {
    render(<MessageList
        messages={[{
            id: 'assistant-collapsed-tool',
            role: 'assistant',
            content: [
                {
                    id: 'call-1',
                    type: 'tool',
                    toolCall: {
                        toolCallId: 'call-1',
                        name: 'Read',
                        status: 'completed',
                        input: '{"path":"/tmp/example.ts"}',
                        output: 'file contents',
                    },
                },
                { id: 'text-1', type: 'text', text: 'Final answer.' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const timeline = document.querySelector('.thinking-timeline') as HTMLDetailsElement;
    await userEvent.click(timeline.querySelector('summary') as HTMLElement);

    const toolItem = timeline.querySelector('.timeline-item.tool') as HTMLElement;
    const toolDetails = toolItem.querySelector('.timeline-tool-details') as HTMLDetailsElement;
    expect(toolDetails.querySelector('.timeline-tool-target')).toHaveTextContent('/tmp/example.ts');
    expect(toolDetails).not.toHaveAttribute('open');
    expect(Array.from(toolDetails.querySelectorAll('.tool-section')).map((node) => node.textContent)).toEqual([
        'Input{"path":"/tmp/example.ts"}',
        'Outputfile contents',
    ]);

    await userEvent.click(toolDetails.querySelector('.timeline-tool-target') as HTMLElement);
    expect(toolDetails).toHaveAttribute('open');
    expect(timeline).toHaveAttribute('open');
});

test('marks a failed tool call with a red timeline marker', async () => {
    render(<MessageList
        messages={[{
            id: 'assistant-failed-tool',
            role: 'assistant',
            content: [{
                id: 'call-1',
                type: 'tool',
                toolCall: { toolCallId: 'call-1', name: 'Read', status: 'failed', output: 'not found' },
            }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    const toolItem = document.querySelector('.timeline-item.tool') as HTMLElement;
    expect(toolItem).toHaveClass('failed');
    expect(getComputedStyle(toolItem.querySelector('.timeline-marker') as HTMLElement).backgroundColor).not.toBe('rgba(191, 191, 191, 1)');
});

const mockBlockValidation = (sourceId = 'source', ids = [123]) => {
    mockExecuteFrontendCommand.mockImplementation(async (command: string) => {
        if (command === 'help') return { command: {
            name: 'MemScope.lifecycleGraph.selectBlock', title: 'Select memory block', uiEffect: 'workspace',
            description: 'Select one block in the lifecycle graph.',
            inputSchema: { type: 'object', properties: { blockId: { type: 'integer', minimum: 0 } }, required: ['blockId'] },
        } };
        if (command === 'observe') return { app: { reportSourceId: sourceId } };
        if (command === 'MemScope.lifecycleGraph.queryBlocks') return { blocks: ids.map(id => ({ id })) };
        return { accepted: true };
    });
};

const renderBlock = (id: number, sourceId?: string) => render(<MessageList
    messages={[{
        id: 'assistant-actions', role: 'assistant', actionSourceId: sourceId,
        content: [{ id: 'text-1', type: 'text', text: `Found a block.\n${actionXml(id)}` }],
    }]}
    onPermissionDecision={noopPermissionDecision}
    pendingPrompt={false}
/>);

test.each([[-1, 'source'], [999, 'source'], [123, 'old'], [123, undefined]] as const)(
    'rejects invalid or stale block %s from %s before offering a button', async (id, source) => {
        mockBlockValidation();
        renderBlock(id, source);
        expect(await screen.findByText(/Action failed/)).toBeInTheDocument();
        expect(document.querySelector('.action-trigger')).toBeNull();
    },
);

test('rechecks the source after confirmation', async () => {
    mockBlockValidation();
    renderBlock(123, 'source');
    await userEvent.click(await screen.findByRole('button', { name: 'Select memory block · 123' }));
    const approve = await screen.findByRole('button', { name: 'Approve and run' });
    mockBlockValidation('another');
    await userEvent.click(approve);
    expect(await screen.findByText(/Action failed/)).toBeInTheDocument();
    expect(mockExecuteFrontendCommand.mock.calls.map(call => call[0])).not.toContain('MemScope.lifecycleGraph.selectBlock');
});

test('preserves Markdown syntax and whitespace in sent user text', () => {
    const text = '# Heading\n\n  **bold** and [link](https://example.com)\n```js\n  let x = 1;\n```';
    const { container } = render(<MessageList
        messages={[{ id: 'prompt', role: 'user', content: [{ id: 'text', type: 'text', text }] }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const prompt = container.querySelector('.user-prompt-text') as HTMLElement;
    expect(prompt.textContent).toBe(text);
    expect(prompt.childElementCount).toBe(0);
    expect(getComputedStyle(prompt).whiteSpace).toBe('pre-wrap');
    expect(getComputedStyle(prompt).overflowWrap).toBe('anywhere');
});

test.each<[string, string | undefined]>([
    ['/review', 'code'],
    ['/review  **原文**\n下一行', 'code'],
    ['/analyze-memory 参数', 'tool'],
    ['/reviewer 参数', undefined],
    ['/review/file.ts', undefined],
    ['参考 /review', undefined],
])('renders the leading command or skill in sent text %j', (text, icon) => {
    const { container } = render(<MessageList
        completions={[{ name: 'review', kind: 'command' }, { name: 'analyze-memory', kind: 'skill' }]}
        messages={[{ id: 'prompt', role: 'user', content: [{ id: 'text', type: 'text', text }] }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);
    const prompt = container.querySelector('.user-prompt-text');
    expect(prompt?.textContent).toBe(text);
    expect(prompt?.querySelector('.command-chip svg')?.getAttribute('data-icon')).toBe(icon);
    expect(prompt?.querySelector('strong')).toBeNull();
});

test.each([
    ['/rev', 'iew 参数', true],
    ['/review', 'er 参数', false],
] as const)('checks the command boundary across replay blocks %s and %s', (first, second, isCommand) => {
    const { container } = render(<MessageList
        completions={[{ name: 'review', kind: 'command' }]}
        messages={[{
            id: 'prompt',
            role: 'user',
            content: [
                { id: 'a', type: 'text', text: first },
                { id: 'b', type: 'text', text: second },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const prompt = container.querySelector('.user-prompt-text');
    expect(prompt?.textContent).toBe(first + second);
    expect(prompt?.querySelector('.command-chip')?.textContent).toBe(isCommand ? '/review' : undefined);
});

test('does not turn user-authored XML into an action', () => {
    render(<MessageList
        messages={[{
            id: 'user-actions',
            role: 'user',
            content: [{ id: 'text-1', type: 'text', text: actionXml(123) }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.queryByRole('button', { name: 'Block #123' })).not.toBeInTheDocument();
});

test('preflights an action and executes it only after approval', async () => {
    mockBlockValidation();
    renderBlock(123, 'source');
    await userEvent.click(await screen.findByRole('button', { name: 'Select memory block · 123' }));
    expect(await screen.findByText('Select memory block')).toBeInTheDocument();
    expect(mockExecuteFrontendCommand.mock.calls.map(call => call[0])).not.toContain('MemScope.lifecycleGraph.selectBlock');
    const details = document.querySelector('.action-approval-details') as HTMLDetailsElement;
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByText(/"blockId": 123/).closest('details')).toBe(details);
    await userEvent.click(screen.getByText('Command and arguments'));
    expect(details).toHaveAttribute('open');

    await userEvent.click(screen.getByRole('button', { name: 'Approve and run' }));

    const dispatched = mockExecuteFrontendCommand.mock.calls.filter(call => call[0] === 'MemScope.lifecycleGraph.selectBlock');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0][1]).toEqual({ blockId: 123 });
    expect(await screen.findByText('Action completed.')).toBeInTheDocument();
    expect(screen.queryByText(/accepted/)).not.toBeInTheDocument();
});

const repeatAction = { actionId: 'repeat-action', label: 'Observe', description: 'Observe the page.', command: 'observe', args: {} };
const observeHelp = { command: { name: 'observe', title: 'Observe page', description: 'Observe the current page.', inputSchema: { type: 'object' } } };

test('reuses explicit consent but preflights every repeat and prevents duplicate clicks', async () => {
    mockExecuteFrontendCommand.mockImplementation(async (command: string) => command === 'help' ? observeHelp : { accepted: true });
    render(<ActionBlock action={repeatAction} />);
    const trigger = screen.getByRole('button', { name: 'Observe' });
    act(() => {
        fireEvent.click(trigger);
        fireEvent.click(trigger);
    });
    const approve = await screen.findByRole('button', { name: 'Approve and run' });
    expect(screen.getByRole('button', { name: 'Observe' })).toBeDisabled();
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(1);
    act(() => {
        fireEvent.click(approve);
        fireEvent.click(approve);
    });
    await screen.findByText('Action completed.');
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole('button', { name: 'Observe · Action completed.' }));
    await screen.findByText('Action completed.');
    expect(mockExecuteFrontendCommand.mock.calls.map(([command]) => command)).toEqual(['help', 'observe', 'help', 'observe']);
    expect(screen.queryByRole('button', { name: 'Approve and run' })).not.toBeInTheDocument();
});

test.each([
    { label: 'Observe again' },
    { description: 'Inspect a different target.' },
    { args: { target: 'other' } },
    { command: 'other' },
])('invalidates local consent when action content changes: %j', async (change) => {
    mockExecuteFrontendCommand.mockImplementation(async (command: string, args: Record<string, unknown>) => command === 'help'
        ? { command: { ...observeHelp.command, name: args.command } }
        : {});
    const { rerender } = render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    await screen.findByText('Action completed.');
    const changed = { ...repeatAction, ...change };
    rerender(<ActionBlock action={changed} />);
    await userEvent.click(screen.getByRole('button', { name: changed.label }));
    expect(await screen.findByRole('button', { name: 'Approve and run' })).toBeInTheDocument();
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(3);
});

test('requires renewed approval when trusted help changes', async () => {
    mockExecuteFrontendCommand.mockResolvedValueOnce(observeHelp).mockResolvedValueOnce({})
        .mockResolvedValueOnce({ command: { ...observeHelp.command, inputSchema: { type: 'object', required: ['target'] } } });
    render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    await screen.findByText('Action completed.');
    await userEvent.click(screen.getByRole('button', { name: 'Observe · Action completed.' }));
    expect(await screen.findByRole('button', { name: 'Approve and run' })).toBeInTheDocument();
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(3);
});

test('does not dispatch a delayed preflight for replaced action content', async () => {
    let finishHelp: (value: unknown) => void = () => undefined;
    mockExecuteFrontendCommand.mockImplementationOnce(() => new Promise(resolve => { finishHelp = resolve; }));
    const { rerender } = render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    rerender(<ActionBlock action={{ ...repeatAction, args: { target: 'other' } }} />);
    await act(async () => { finishHelp(observeHelp); });
    expect(screen.queryByRole('button', { name: 'Approve and run' })).not.toBeInTheDocument();
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(1);
});

test('reports choice required without raw output or false success', async () => {
    mockExecuteFrontendCommand.mockResolvedValueOnce(observeHelp)
        .mockResolvedValueOnce({ needsChoice: true, choices: [{ id: 'private-target' }] });
    render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    expect(await screen.findByText(/More information is needed to select a target/)).toBeInTheDocument();
    expect(screen.queryByText('Action completed.')).not.toBeInTheDocument();
    expect(screen.queryByText(/private-target|needsChoice/)).not.toBeInTheDocument();
});

test('requires confirmation again after an execution failure without automatically retrying', async () => {
    mockExecuteFrontendCommand.mockResolvedValueOnce(observeHelp).mockRejectedValueOnce(new Error('Try later'))
        .mockResolvedValueOnce(observeHelp).mockResolvedValueOnce({});
    render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    await screen.findByText('Action failed: Try later');
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    const approve = await screen.findByRole('button', { name: 'Approve and run' });
    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(3);
    await userEvent.click(approve);
    await screen.findByText('Action completed.');
    expect(mockExecuteFrontendCommand.mock.calls.map(([command]) => command)).toEqual(['help', 'observe', 'help', 'observe']);
});

test('a failed repeat clears a previous successful execution', async () => {
    mockExecuteFrontendCommand.mockResolvedValueOnce(observeHelp).mockResolvedValueOnce({})
        .mockResolvedValueOnce(observeHelp).mockRejectedValueOnce(new Error('Try later'))
        .mockResolvedValueOnce(observeHelp);
    render(<ActionBlock action={repeatAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    await screen.findByText('Action completed.');
    await userEvent.click(screen.getByRole('button', { name: 'Observe · Action completed.' }));
    await screen.findByText('Action failed: Try later');
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    expect(await screen.findByRole('button', { name: 'Approve and run' })).toBeInTheDocument();
    expect(mockExecuteFrontendCommand.mock.calls.map(([command]) => command)).toEqual(['help', 'observe', 'help', 'observe', 'help']);
});

describe('cross-page action confirmation', () => {
    const action = {
        actionId: 'cross-page', label: 'Block #123', description: 'Highlight block #123.',
        command: 'MemScope.lifecycleGraph.selectBlock', args: { blockId: 123 },
    };
    const definition = {
        name: action.command, title: 'Select memory block', description: 'Select one block in the lifecycle graph.',
        inputSchema: { type: 'object' },
    };
    const inactive = (details = {}, code: string = COMMAND_ERROR_CODES.UNAVAILABLE): CommandError => new CommandError({
        code, message: 'Original command failure', retryable: true,
        details: {
            reason: 'module_not_active', command: action.command, targetModule: ' MemScope ', activeModule: 'Timeline',
            commandDefinition: definition, ...details,
        },
    });
    const calls = (): unknown[][] => mockExecuteFrontendCommand.mock.calls.map(([command, args]) => [command, args]);
    const approveAction = async (): Promise<void> => {
        await userEvent.click(await screen.findByRole('button', { name: 'Approve and run' }));
    };
    const succeeded = async (): Promise<void> => { await screen.findByText('Action completed.'); };
    const switchResult = { activeModule: 'MemScope' };
    const helpResult = { command: definition };
    const queue = (...results: unknown[]): void => {
        results.forEach(result => {
            if (result instanceof Error) mockExecuteFrontendCommand.mockRejectedValueOnce(result);
            else mockExecuteFrontendCommand.mockResolvedValueOnce(result);
        });
    };
    const mount = async (value = action) => {
        const view = render(<ActionBlock action={value} />);
        await userEvent.click(screen.getByRole('button', { name: action.label }));
        const approve = await screen.findByRole('button', { name: 'Approve and run' });
        return { ...view, approve };
    };
    const run = async (): Promise<void> => {
        const { approve } = await mount();
        await userEvent.click(approve);
    };

    test('one inline approval freezes arguments, waits for navigation and excludes double clicks', async () => {
        let finishSwitch!: (value: unknown) => void;
        queue(inactive(), new Promise(resolve => { finishSwitch = resolve; }), helpResult, {});
        const mutableAction = { ...action, args: { ...action.args } };
        const { approve } = await mount(mutableAction);
        mutableAction.args.blockId = 456;
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByText(definition.title)).toBeInTheDocument();
        expect(screen.getByText(/"blockId": 123/)).toBeInTheDocument();
        act(() => {
            fireEvent.click(approve);
            fireEvent.click(approve);
        });
        expect(calls()).toEqual([['help', { command: action.command }], ['framework.switchModule', { moduleId: 'MemScope' }]]);
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        await act(async () => { finishSwitch(switchResult); });
        await succeeded();
        expect(calls().slice(2)).toEqual([['help', { command: action.command }], [action.command, { blockId: 123 }]]);
        expect(screen.queryByRole('button', { name: 'Approve and run' })).not.toBeInTheDocument();
    });

    test('changed definition after navigation renews approval', async () => {
        queue(inactive(), switchResult, { command: { ...definition, title: 'Changed capability' } }, {});
        await run();
        expect(await screen.findByText('Changed capability')).toBeInTheDocument();
        expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(3);
        await approveAction();
        await succeeded();
        expect(calls()[3]).toEqual([action.command, action.args]);
    });

    test('does not retry repeated inactive errors indefinitely', async () => {
        queue(helpResult, inactive(), switchResult, helpResult, inactive());
        await run();
        await screen.findByText('Action failed: Original command failure');
        expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(5);
    });

    test('execution-stage inactive recovers without a second approval', async () => {
        queue(helpResult, inactive({ commandDefinition: undefined }), switchResult, helpResult, {});
        await run();
        await succeeded();
        expect(calls()).toEqual([
            ['help', { command: action.command }], [action.command, action.args],
            ['framework.switchModule', { moduleId: 'MemScope' }], ['help', { command: action.command }], [action.command, action.args],
        ]);
        expect(screen.queryByRole('button', { name: 'Approve and run' })).not.toBeInTheDocument();
    });

    test('successful repeat reuses cross-page consent', async () => {
        let finishSwitch!: (value: unknown) => void;
        queue(inactive(), switchResult, helpResult, {}, inactive(), new Promise(resolve => { finishSwitch = resolve; }), helpResult, {});
        await run();
        await succeeded();
        const firstRunCalls = calls().length;
        await userEvent.click(screen.getByRole('button', { name: `${action.label} · Action completed.` }));
        await waitFor(() => expect(calls().slice(firstRunCalls)).toEqual([
            ['help', { command: action.command }], ['framework.switchModule', { moduleId: 'MemScope' }],
        ]));
        expect(screen.queryByRole('button', { name: 'Approve and run' })).not.toBeInTheDocument();
        await act(async () => { finishSwitch(switchResult); });
        await succeeded();
        expect(calls().slice(firstRunCalls + 2)).toEqual([['help', { command: action.command }], [action.command, action.args]]);
    });

    test.each(['replace', 'unmount'])('discards pending navigation after action %s', async change => {
        let finish!: (value: unknown) => void;
        queue(inactive(), new Promise(resolve => { finish = resolve; }));
        const { rerender, unmount } = await mount();
        await approveAction();
        const requestId = mockExecuteFrontendCommand.mock.calls[1][2];
        if (change === 'unmount') unmount();
        else rerender(<ActionBlock action={{ ...action, args: { blockId: 456 } }} />);
        await act(async () => { finish(switchResult); });
        expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(2);
        expect(mockCancelFrontendCommand).toHaveBeenCalledWith(requestId);
    });

    test.each([inactive({ command: 'Other.command' }), inactive({}, COMMAND_ERROR_CODES.NOT_FOUND)])(
        'does not navigate for an untrusted inactive diagnostic: %j', async error => {
            queue(error);
            render(<ActionBlock action={action} />);
            await userEvent.click(screen.getByRole('button', { name: action.label }));
            await screen.findByText('Action failed: Original command failure');
            expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(1);
        },
    );
});

test('hides an unclosed action while streaming and shows it literally after completion', () => {
    const source = 'Before<insight-action>{"label":"Block';
    const { rerender } = render(<MessageList
        messages={[{ id: 'assistant-actions', role: 'assistant', content: [{ id: 'text-1', type: 'text', text: source }] }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(screen.getByText(/Before/)).toBeInTheDocument();
    expect(screen.queryByText(/insight-action/)).not.toBeInTheDocument();

    rerender(<MessageList
        messages={[{ id: 'assistant-actions', role: 'assistant', content: [{ id: 'text-1', type: 'text', text: source }] }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.getByText(/<insight-action>/)).toBeInTheDocument();
});

test('does not display raw string command output in the local Action UI', async () => {
    mockExecuteFrontendCommand
        .mockResolvedValueOnce({ command: { name: 'observe', title: 'Observe page', description: 'Observe the current page.', inputSchema: { type: 'object' } } })
        .mockResolvedValueOnce('x'.repeat(600));
    render(<ActionBlock action={repeatAction} />);

    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(screen.getByRole('button', { name: 'Approve and run' }));

    expect(await screen.findByText('Action completed.')).toBeInTheDocument();
    expect(screen.queryByText(/xxxx/)).not.toBeInTheDocument();
});

test('allows multiple action approval cards to remain open', async () => {
    mockBlockValidation('source', [1, 2]);
    render(<MessageList
        messages={[{
            id: 'assistant-actions',
            role: 'assistant',
            actionSourceId: 'source',
            content: [{ id: 'text-1', type: 'text', text: `${actionXml(1)}\n${actionXml(2)}` }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    await userEvent.click(await screen.findByRole('button', { name: 'Select memory block · 1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Select memory block · 2' }));

    expect(screen.getAllByText('Confirm page action')).toHaveLength(2);
});

test('cancel closes approval without executing the target command', async () => {
    mockExecuteFrontendCommand.mockResolvedValue({ command: { name: 'observe', title: 'Observe page', description: 'Observe the current page.', inputSchema: { type: 'object' } } });
    render(<ActionBlock action={repeatAction} />);

    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockExecuteFrontendCommand).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Confirm page action')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Observe' }));
    expect(await screen.findByRole('button', { name: 'Approve and run' })).toBeInTheDocument();
    expect(mockExecuteFrontendCommand.mock.calls.map(([command]) => command)).toEqual(['help', 'help']);
});

test('renders generic Tool permission details and only Agent-provided actions', () => {
    render(<MessageList
        messages={[{
            id: 'permission:tool-1',
            role: 'assistant',
            content: [],
            permission: {
                sessionId: 'session-1',
                requestId: 'tool-1',
                kind: 'tool',
                target: 'msinsight-capabilities_msinsight',
                details: { input: { command: 'observe' } },
                actions: ['allow_once', 'deny'],
                state: 'pending',
            },
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.getByText('Allow tool use?')).toBeInTheDocument();
    expect(screen.getByText('msinsight-capabilities_msinsight')).toBeInTheDocument();
    expect(screen.getByText(/"command": "observe"/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow for this session' })).not.toBeInTheDocument();
});

test('wraps long markdown text and inline code inside the message width', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-long-text',
            role: 'assistant',
            content: [{ id: 'text-1', type: 'text', text: 'A very long token abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz and `/workspace/really/long/path/that/should/wrap/in/the/panel/file.ts`' }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const message = screen.getByText(/A very long token/).closest('.message') as HTMLElement;
    const richText = message.querySelector('.rich-text') as HTMLElement;
    const paragraph = richText.querySelector('p') as HTMLElement;
    const inlineCode = richText.querySelector('code') as HTMLElement;

    expect(getComputedStyle(message).minWidth).toMatch(/^0(px)?$/);
    expect(getComputedStyle(richText).minWidth).toMatch(/^0(px)?$/);
    expect(getComputedStyle(richText).maxWidth).toBe('100%');
    expect(getComputedStyle(paragraph).overflowWrap).toBe('anywhere');
    expect(getComputedStyle(inlineCode).whiteSpace).toBe('normal');
    expect(getComputedStyle(inlineCode).overflowWrap).toBe('anywhere');
});

test('styles sent user messages from the theme token and keeps a square top-right corner', () => {
    const { rerender } = render(<ThemeProvider theme={themeInstance.getTheme().light}>
        <MessageList
            messages={[{
                id: 'user-style',
                role: 'user',
                content: [{ id: 'text-1', type: 'text', text: 'Hello' }],
            }]}
            onPermissionDecision={noopPermissionDecision}
            pendingPrompt={false}
        />
    </ThemeProvider>);

    const message = document.querySelector('.message.user') as HTMLElement;
    expect(getComputedStyle(message).backgroundColor).toBe('rgb(235, 244, 255)');
    expect(getComputedStyle(message).borderRadius).toBe('16px 0 16px 16px');

    rerender(<ThemeProvider theme={themeInstance.getTheme().dark}>
        <MessageList
            messages={[{
                id: 'user-style',
                role: 'user',
                content: [{ id: 'text-1', type: 'text', text: 'Hello' }],
            }]}
            onPermissionDecision={noopPermissionDecision}
            pendingPrompt={false}
        />
    </ThemeProvider>);

    expect(getComputedStyle(message).backgroundColor).toBe('rgb(32, 47, 72)');
});

test('shows the prompt fade only while the prompt is pinned above scrolling content', () => {
    render(<div className="messages"><MessageList
        messages={[
            { id: 'user-fade', role: 'user', content: [{ id: 'question', type: 'text', text: 'Question' }] },
            { id: 'assistant-fade', role: 'assistant', content: [{ id: 'answer', type: 'text', text: 'Answer' }] },
        ]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    /></div>);
    const scroller = document.querySelector('.messages') as HTMLElement;
    const turn = document.querySelector('.message-turn') as HTMLElement;
    const sticky = document.querySelector('.user-prompt-sticky') as HTMLElement;
    const fade = document.querySelector('.user-prompt-fade') as HTMLElement;
    jest.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    const turnRect = jest.spyOn(turn, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    const stickyRect = jest.spyOn(sticky, 'getBoundingClientRect').mockReturnValue({ bottom: 180 } as DOMRect);

    fireEvent.scroll(scroller);
    expect(getComputedStyle(fade).visibility).toBe('hidden');
    expect(parseFloat(getComputedStyle(sticky).marginBottom) || 0).toBe(0);

    turnRect.mockReturnValue({ top: 80 } as DOMRect);
    fireEvent.scroll(scroller);
    expect(getComputedStyle(fade).visibility).toBe('visible');

    turnRect.mockReturnValue({ top: 100 } as DOMRect);
    fireEvent.scroll(scroller);
    expect(getComputedStyle(fade).visibility).toBe('hidden');

    turnRect.mockReturnValue({ top: -200 } as DOMRect);
    stickyRect.mockReturnValue({ bottom: 90 } as DOMRect);
    fireEvent.scroll(scroller);
    expect(getComputedStyle(fade).visibility).toBe('hidden');
});

test('keeps user prompts sticky and expands overflowing content', async () => {
    const onOuterWheel = jest.fn();
    render(<div onWheel={onOuterWheel}>
        <MessageList
            messages={[{
                id: 'user-long-prompt',
                role: 'user',
                content: [{ id: 'text-1', type: 'text', text: 'A long user prompt' }],
            }]}
            onPermissionDecision={noopPermissionDecision}
            pendingPrompt={false}
        />
    </div>);

    const message = document.querySelector('.message.user') as HTMLElement;
    const content = message.querySelector('.user-prompt-content') as HTMLElement;
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 120 });
    fireEvent(window, new Event('resize'));

    expect(getComputedStyle(message.closest('.user-prompt-sticky') as HTMLElement).position).toBe('sticky');
    expect(message).toHaveClass('overflowing');

    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(message).toHaveClass('expanded');
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeEnabled();

    Object.defineProperty(content, 'clientHeight', { configurable: true, value: 50 });
    Object.defineProperty(content, 'scrollTop', { configurable: true, writable: true, value: 20 });
    fireEvent.wheel(content, { deltaY: 10 });
    expect(onOuterWheel).not.toHaveBeenCalled();

    content.scrollTop = 70;
    fireEvent.wheel(content, { deltaY: 10 });
    expect(onOuterWheel).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(content.scrollTop).toBe(0);
    expect(message).not.toHaveClass('expanded');
});

test('bounds each sticky prompt to its own conversation turn', () => {
    render(<MessageList
        messages={[
            { id: 'user-1', role: 'user', content: [{ id: 'user-text-1', type: 'text', text: 'Long first prompt' }] },
            { id: 'assistant-1', role: 'assistant', content: [{ id: 'answer-1', type: 'text', text: 'First answer' }] },
            { id: 'user-2', role: 'user', content: [{ id: 'user-text-2', type: 'text', text: 'Short second prompt' }] },
            { id: 'assistant-2', role: 'assistant', content: [{ id: 'answer-2', type: 'text', text: 'Second answer' }] },
        ]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const turns = document.querySelectorAll('.message-turn');
    expect(turns).toHaveLength(2);
    expect(turns[0].querySelector('.message.user')).toBeInTheDocument();
    expect(turns[0].querySelector('.message.assistant')).toBeInTheDocument();
    expect(turns[1].querySelector('.message.user')).toBeInTheDocument();
});

test('shows completed thinking time before the assistant answer', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-with-duration',
            role: 'assistant',
            content: [{ id: 'text-1', type: 'text', text: 'Answer text' }],
            startedAt: 1000,
            durationMs: 126000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const message = document.querySelector('.message.assistant') as HTMLElement;
    const duration = screen.getByText('Time taken 2m06s');
    const richText = message.querySelector('.rich-text') as HTMLElement;

    expect(message.firstElementChild).toHaveClass('thinking-summary');
    expect(message.firstElementChild).toContainElement(duration);
    expect(duration.compareDocumentPosition(richText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getComputedStyle(message).borderTopWidth).toBe('0px');
    expect(getComputedStyle(message).backgroundColor).toBe('transparent');
});

test('keeps the processing title while a reasoning block is active', () => {
    jest.useFakeTimers();
    jest.setSystemTime(5000);

    render(<MessageList
        messages={[{
            id: 'assistant-thinking',
            role: 'assistant',
            content: [{ id: 'reasoning', type: 'thinking', text: 'Reasoning', startedAt: 1000 }],
            startedAt: 1000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(screen.getByText('Processing for 4.0s')).toBeInTheDocument();
    expect(document.querySelector('.thinking-sparkle')).toBeInTheDocument();

    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByText('Processing for 5.0s')).toBeInTheDocument();

    jest.useRealTimers();
});

test('continues processing time while answer text streams', () => {
    jest.useFakeTimers();
    jest.setSystemTime(2000);
    render(<MessageList
        messages={[{
            id: 'assistant-streaming-answer',
            role: 'assistant',
            content: [{ id: 'answer-1', type: 'text', text: 'Partial answer' }],
            startedAt: 1000,
            durationMs: 1000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(screen.queryByText(/^Thinking/)).not.toBeInTheDocument();
    expect(document.querySelector('.thinking-sparkle')).toBeInTheDocument();
    expect(screen.getByText('Processing for 1.0s')).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(2000));
    expect(screen.getByText('Processing for 3.0s')).toBeInTheDocument();
    jest.useRealTimers();
});

test('does not render a second thinking status under the assistant message', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-waiting',
            role: 'assistant',
            content: [],
            startedAt: 1000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(document.querySelectorAll('.thinking-summary')).toHaveLength(1);
    expect(document.querySelector('.thinking-indicator')).not.toBeInTheDocument();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
});

test('shows tool-result analysis as the last live timeline step', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-analyzing',
            role: 'assistant',
            activity: 'analyzing_tool_results',
            content: [
                { id: 'call-1', type: 'tool', toolCall: { toolCallId: 'call-1', name: 'Read', status: 'completed', output: 'done' } },
            ],
            startedAt: 1000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(document.querySelector('.thinking-indicator')).not.toBeInTheDocument();
    const analyzing = document.querySelector('.timeline-item.analyzing') as HTMLElement;
    expect(analyzing).toHaveClass('active');
    expect(analyzing).toHaveTextContent('Analyzing tool results...');
});

test('shows connection retry reason and budget', () => {
    jest.useFakeTimers();
    render(<MessageList messages={[{ id: 'retry', role: 'assistant', content: [], activity: { type: 'model_retry', reason: 'connection', attempt: 2, maxAttempts: 10, retryAt: Date.now() + 4000 } }]} onPermissionDecision={noopPermissionDecision} pendingPrompt />);
    expect(screen.getByRole('status')).toHaveTextContent('Retrying in 4s · attempt 2/10');
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByRole('status')).toHaveTextContent('Retrying in 3s · attempt 2/10');
    act(() => jest.advanceTimersByTime(3000));
    expect(screen.getByRole('status')).toHaveTextContent('Connecting · attempt 2/10');
    jest.useRealTimers();
});

test('renders a rate-limit retry as an alert instead of a thinking indicator', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-retry',
            role: 'assistant',
            activity: { type: 'model_retry', attempt: 2, maxAttempts: 5, retryAfterSeconds: 8 },
            content: [],
            startedAt: 1000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    expect(document.querySelector('.thinking-indicator')).not.toBeInTheDocument();
    expect(document.querySelector('.model-retry-alert')).toHaveTextContent(
        'Retrying in 8s · attempt 2/5',
    );
});

test('shows historical thinking content collapsed by default', async () => {
    render(<MessageList
        messages={[{
            id: 'assistant-with-thinking',
            role: 'assistant',
            content: [
                { id: 'thinking-1', type: 'thinking', text: 'Historical reasoning' },
                { id: 'text-1', type: 'text', text: 'Answer text' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const details = document.querySelector('.thinking-timeline') as HTMLDetailsElement;
    expect(details).not.toHaveAttribute('open');
    expect(details.querySelector('.thinking-content')).toBeInTheDocument();

    await userEvent.click(details.querySelector('summary') as HTMLElement);
    expect(details).toHaveAttribute('open');
});

test('expands thinking while the assistant is working and collapses it after completion', () => {
    const message = {
        id: 'assistant-live-thinking',
        role: 'assistant' as const,
        content: [{ id: 'thinking-1', type: 'thinking' as const, text: 'Live reasoning' }],
        startedAt: 1000,
    };
    const { rerender } = render(<MessageList
        messages={[message]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt
    />);

    const details = document.querySelector('.answer-meta-details') as HTMLDetailsElement;
    expect(details).toHaveAttribute('open');
    expect(details.querySelector('.thinking-sparkle')).toBeInTheDocument();

    rerender(<MessageList
        messages={[{ ...message, durationMs: 5000 }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(details).not.toHaveAttribute('open');
    expect(details.querySelector('.thinking-sparkle')).not.toBeInTheDocument();
});

test('uses the completed thinking status as the details toggle when duration is available', async () => {
    render(<MessageList
        messages={[{
            id: 'assistant-with-duration-and-thinking',
            role: 'assistant',
            content: [
                { id: 'thinking-1', type: 'thinking', text: 'Reasoning details' },
                { id: 'text-1', type: 'text', text: 'Answer text' },
            ],
            startedAt: 1000,
            durationMs: 5000,
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    const details = document.querySelector('.thinking-timeline') as HTMLDetailsElement;
    expect(details.querySelector('.thinking-chevron')).toBeInTheDocument();
    expect(details).not.toHaveAttribute('open');

    await userEvent.click(details.querySelector('summary') as HTMLElement);
    expect(details).toHaveAttribute('open');
});

test('vertically centers timeline markers on the first line of the title', async () => {
    render(<MessageList
        messages={[{
            id: 'assistant-marker-alignment',
            role: 'assistant',
            content: [
                { id: 'thinking-1', type: 'thinking', text: 'Reasoning details' },
                { id: 'text-1', type: 'text', text: 'Answer text' },
            ],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const details = document.querySelector('.thinking-timeline') as HTMLDetailsElement;
    await userEvent.click(details.querySelector('summary') as HTMLElement);

    const item = details.querySelector('.timeline-item.thinking') as HTMLElement;
    const marker = item.querySelector('.timeline-marker') as HTMLElement;
    const heading = item.querySelector('.timeline-heading') as HTMLElement;

    expect(getComputedStyle(heading).fontSize).toBe('14px');
    expect(getComputedStyle(heading).lineHeight).toBe('1.5');
    expect(getComputedStyle(marker).width).toBe('8px');
    expect(getComputedStyle(marker).height).toBe('8px');
});

test('shows a model switch notice at the conversation bottom when there are no messages', () => {
    render(<MessageList
        messages={[]}
        notices={[{ id: 'notice-1', type: 'model_switch', model: 'GLM-4.7' }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    expect(screen.getByRole('status')).toHaveTextContent('Switched model: GLM-4.7');
});

test('keeps a model switch notice after the message that was current when the model changed', () => {
    render(<MessageList
        messages={[
            { id: 'user-1', role: 'user', content: [{ id: 'user-text-1', type: 'text', text: 'first question' }] },
            { id: 'assistant-1', role: 'assistant', content: [{ id: 'text-1', type: 'text', text: 'first answer' }] },
            { id: 'user-2', role: 'user', content: [{ id: 'user-text-2', type: 'text', text: 'second question' }] },
        ]}
        notices={[{ id: 'notice-1', type: 'model_switch', model: 'GLM-4.7', afterMessageId: 'assistant-1' }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const turns = document.querySelectorAll('.message-turn');
    expect(turns).toHaveLength(2);
    expect(turns[0].querySelector('[role="status"]')).toHaveTextContent('Switched model: GLM-4.7');
    expect(turns[1].querySelector('[role="status"]')).toBeNull();
    const assistant = turns[0].querySelector('.message.assistant') as HTMLElement;
    const notice = turns[0].querySelector('[role="status"]') as HTMLElement;
    expect(assistant.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('places an unanchored model switch notice before later messages', () => {
    render(<MessageList
        messages={[{ id: 'user-1', role: 'user', content: [{ id: 'user-text-1', type: 'text', text: 'hello' }] }]}
        notices={[{ id: 'notice-1', type: 'model_switch', model: 'GLM-4.7' }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const status = screen.getByRole('status');
    const prompt = document.querySelector('.user-prompt-sticky') as HTMLElement;
    expect(status.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status).toHaveTextContent('Switched model: GLM-4.7');
});

test('keeps wide code blocks and tables horizontally scrollable inside their own blocks', () => {
    render(<MessageList
        messages={[{
            id: 'assistant-wide-blocks',
            role: 'assistant',
            content: [{ id: 'text-1', type: 'text', text: '```ts\nconst value = "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz";\n```\n\n| HeaderHeaderHeaderHeader | OtherHeaderHeaderHeader |\n| --- | --- |\n| CellCellCellCellCell | OtherCellCellCellCell |' }],
        }]}
        onPermissionDecision={noopPermissionDecision}
        pendingPrompt={false}
    />);

    const pre = document.querySelector('.rich-text pre') as HTMLElement;
    const preCode = pre.querySelector('code') as HTMLElement;
    const table = document.querySelector('.rich-text table') as HTMLElement;

    expect(getComputedStyle(pre).maxWidth).toBe('100%');
    expect(getComputedStyle(pre).overflowX).toBe('auto');
    expect(getComputedStyle(preCode).whiteSpace).toBe('pre');
    expect(getComputedStyle(table).maxWidth).toBe('100%');
    expect(getComputedStyle(table).overflowX).toBe('auto');
});


test('keeps narration between tools in order and completes only when the turn ends', () => {
    const message: ChatMessage = {
        id: 'multi-step', role: 'assistant', startedAt: 1000, durationMs: 1000,
        content: [
            { id: 'reason-1', type: 'thinking', text: 'Plan', startedAt: 1000 },
            { id: 'narration', type: 'text', text: 'I will inspect the profiling files.', startedAt: 2000 },
        ],
    };
    const { rerender } = render(<MessageList messages={[message]} pendingPrompt onPermissionDecision={noopPermissionDecision} />);
    expect(document.querySelector('.thinking-timeline > summary')).toHaveTextContent('Processing for ');
    expect(document.querySelector('.timeline-answer')).not.toBeInTheDocument();

    message.content.push({ id: 'tool', type: 'tool', toolCall: { toolCallId: 'tool', name: 'Read', status: 'in_progress', startedAt: 3000 } });
    rerender(<MessageList messages={[{ ...message }]} pendingPrompt onPermissionDecision={noopPermissionDecision} />);
    const details = document.querySelector('.thinking-timeline') as HTMLDetailsElement;
    expect(details).toHaveAttribute('open');
    expect(Array.from(details.querySelectorAll('.timeline-item')).map((node) => node.classList[1])).toEqual(['thinking', 'progress', 'tool']);
    expect(details.querySelector('.tool')).toHaveClass('active');
    expect(details.querySelector('summary')).not.toHaveTextContent('Analysis completed');

    message.content[2] = { id: 'tool', type: 'tool', toolCall: { toolCallId: 'tool', name: 'Read', status: 'completed', startedAt: 3000, durationMs: 2000 } };
    message.content.push({ id: 'reason-2', type: 'thinking', text: 'Compare ranks', startedAt: 5000 });
    message.content.push({ id: 'answer', type: 'text', text: 'Final analysis', startedAt: 7000 });
    rerender(<MessageList messages={[{ ...message }]} pendingPrompt onPermissionDecision={noopPermissionDecision} />);
    expect(details.querySelector('summary')).toHaveTextContent('Processing for ');
    expect(details).toHaveAttribute('open');

    rerender(<MessageList messages={[{ ...message, completionStatus: 'completed', completedAt: 8000 }]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} />);
    expect(details).not.toHaveAttribute('open');
    expect(details.querySelector('summary')).toHaveTextContent('Time taken 7.0s');
    expect(details.nextElementSibling).toHaveClass('rich-text');
    expect(document.querySelector('.timeline-answer')).not.toBeInTheDocument();
});

test.each([['completed', 'Time taken 2.0s'], ['failed', 'Analysis failed · Time taken 2.0s'], ['cancelled', 'Analysis stopped · Time taken 2.0s']] as const)('freezes processing time after the turn is %s', (completionStatus, label) => {
    jest.useFakeTimers();
    jest.setSystemTime(3000);
    const message: ChatMessage = {
        id: 'terminated', role: 'assistant', startedAt: 1000, completedAt: 3000, completionStatus,
        content: [{ id: 'reason', type: 'thinking', text: 'Reasoning', startedAt: 1000 }],
    };
    const { rerender } = render(<MessageList messages={[message]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} />);
    expect(document.querySelector('.thinking-timeline > summary')).toHaveTextContent(label);
    act(() => jest.advanceTimersByTime(5000));
    rerender(<MessageList messages={[{ ...message }]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} />);
    expect(document.querySelector('.thinking-timeline > summary')).toHaveTextContent(label);
    jest.useRealTimers();
});

test('offers resume only for the current workspace pause, without exposing the interruption count', () => {
    const resume = jest.fn().mockResolvedValue(undefined);
    const paused: ChatMessage = { id: 'paused', role: 'assistant', content: [], startedAt: 1, completionStatus: 'workspace_interference' };
    const permission: ChatMessage = {
        id: 'permission', role: 'assistant', content: [],
        permission: { sessionId: 'a', requestId: 'b', target: 'tool', actions: ['allow_once'], state: 'allowed_once' },
    };
    const { rerender } = render(<MessageList messages={[paused, permission]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} onResumeWorkspace={resume} />);
    expect(screen.getByText('Analysis paused because changes to the workspace affected the current task.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Continue analysis' }));
    expect(resume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('button', { name: 'Continue analysis' })).toBeNull();
    rerender(<MessageList messages={[paused, { id: 'next', role: 'user', content: [] }]} pendingPrompt={false} onPermissionDecision={noopPermissionDecision} onResumeWorkspace={resume} />);
    expect(screen.queryByRole('button', { name: 'Continue analysis' })).toBeNull();
});

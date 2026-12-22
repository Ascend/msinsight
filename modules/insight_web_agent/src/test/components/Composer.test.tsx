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
import { act, fireEvent, render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import '@testing-library/jest-dom';
import { useChatState } from '../../hooks/useChatState';
import { Composer } from '../../components/Composer';

jest.mock('@insight/lib/components', () => ({
    Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
    Select: ({ onChange, options, value }: any) => (
        <select aria-label="config picker" onChange={(event) => onChange(event.target.value)} value={value}>
            {options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
    ),
}), { virtual: true });

jest.mock('../../hooks/useChatState', () => ({
    useChatState: jest.fn(),
}));

const mockUseChatState = useChatState as jest.Mock;

const renderComposer = (overrides: Record<string, unknown> = {}) => {
    const state = {
        addImages: jest.fn(),
        activeAgentName: 'claude',
        agentInfo: undefined,
        availableCommands: [],
        availableSkills: [],
        cancelMessage: jest.fn(),
        clearQueuedPrompts: jest.fn(),
        composerRef: createRef<HTMLTextAreaElement>(),
        configOptions: [],
        images: [],
        input: 'hello',
        browsingInputHistory: false,
        moveInputHistory: jest.fn().mockReturnValue(false),
        pendingPrompt: false,
        queuedCount: 0,
        queuedPrompts: [],
        removeImage: jest.fn(),
        removeQueuedPrompt: jest.fn(),
        sendMessage: jest.fn(),
        setInput: jest.fn(),
        setMode: jest.fn(),
        setModel: jest.fn(),
        setEffort: jest.fn(),
        ...overrides,
    };
    mockUseChatState.mockReturnValue(state);
    const view = render(<Composer />);
    return { ...state, rerender: view.rerender, container: view.container, unmount: view.unmount };
};

afterEach(() => {
    jest.clearAllMocks();
});

const effort = {
    id: 'reasoning_effort',
    type: 'select',
    currentValue: 'medium',
    options: [{ value: 'medium', name: 'Medium' }, { value: 'deep_v2', name: 'Deep V2' }],
};

test('prefers a thought_level select and preserves provider-specific values and groups', async () => {
    const { setEffort } = renderComposer({
        configOptions: [effort, {
            ...effort,
            id: 'custom',
            category: 'thought_level',
            currentValue: 'deep_v2',
            options: [{ name: 'Group', options: effort.options }],
        }],
    });
    fireEvent.click(screen.getByRole('button', { name: /Deep V2/ }));
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2);
    fireEvent.click(options[0]);
    expect(setEffort).toHaveBeenCalledWith('medium');
});

test('shows English effort labels on the trigger and menu without changing ACP values', async () => {
    const { setEffort } = renderComposer({
        configOptions: [{
            ...effort,
            options: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(value => ({ value, name: value })),
        }],
    });
    fireEvent.click(screen.getByRole('button', { name: /Medium/ }));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Default', 'None', 'Minimal', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
    fireEvent.click(screen.getByRole('option', { name: 'Xhigh' }));
    expect(setEffort).toHaveBeenCalledWith('xhigh');
});

test.each(['effort', 'reasoning_effort'])('disables %s while generating', id => {
    const { container } = renderComposer({ pendingPrompt: true, configOptions: [{ ...effort, id }] });
    expect(container.querySelector('.effort-picker button')).toBeDisabled();
});

test('hides unsupported, non-select and single-level effort controls', () => {
    const { container } = renderComposer({
        configOptions: [
            { ...effort, category: 'speed' },
            { ...effort, type: 'boolean' },
            { ...effort, options: effort.options.slice(0, 1) },
        ],
    });
    expect(container.querySelector('.effort-picker')).toBeNull();
});

test('OpenCode aliases show compact names and searchable providers without changing selection values', async () => {
    const { setModel } = renderComposer({
        activeAgentName: 'My gateway',
        agentInfo: { name: 'opencode' },
        configOptions: [{
            id: 'model',
            category: 'model',
            currentValue: 'a/id',
            options: [
                { value: 'a/id', name: 'East / Model' },
                { value: 'b/org/id', name: 'West / Model' },
                { value: 'b/other', name: 'West / Other' },
            ],
        }],
    });
    const button = screen.getByRole('button', { name: 'Model' });
    expect(screen.getByText('Model')).toHaveAttribute('title', 'East / Model');
    fireEvent.click(button);
    const east = await screen.findByRole('group', { name: 'East' });
    expect(east.querySelector('[aria-selected="true"]')).toHaveTextContent('Model');
    const west = screen.getByRole('group', { name: 'West' });
    expect(west.querySelector('small')).toHaveTextContent('2');
    expect(screen.getByRole('option', { name: 'Other' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'org/id' } });
    expect(west.querySelector('small')).toHaveTextContent('1');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'west' } });
    expect(screen.queryByRole('group', { name: 'East' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Model' }));
    expect(setModel).toHaveBeenCalledWith('b/org/id');
});

test('interleaved providers follow first appearance and keyboard navigation skips headers', async () => {
    const { setModel } = renderComposer({
        activeAgentName: 'OpenCode',
        configOptions: [{
            id: 'model',
            currentValue: 'b/1',
            options: [
                { value: 'b/1', name: 'Beta / One' },
                { value: 'a/2', name: 'Alpha / Two' },
                { value: 'b/3', name: 'Beta / Three' },
            ],
        }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'One' }));
    const search = await screen.findByRole('combobox');
    const rows = screen.getAllByRole('option');
    expect(rows.map(row => row.textContent)).toEqual(['One', 'Three', 'Two']);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search).toHaveAttribute('aria-activedescendant', rows[1].id);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(setModel).toHaveBeenCalledWith('a/2');
});

test('other ACP agents keep their labels even when configured as OpenCode', () => {
    renderComposer({
        activeAgentName: 'OpenCode',
        agentInfo: { name: 'codex' },
        configOptions: [{
            id: 'model', currentValue: 'a/m', options: [{ value: 'a/m', name: 'A / Model' }],
        }],
    });
    expect(screen.getByRole('button', { name: 'A / Model' })).toBeInTheDocument();
});

function renderSelection(): { input: HTMLTextAreaElement; setInput: jest.Mock } {
    const { setInput } = renderComposer({
        input: 'a # FP16 b',
        composerChips: [{ start: 2, end: 8, token: '# FP16', selection: { id: 'term', viewKey: 'ui.term' } }],
    });
    return { input: screen.getByRole('textbox') as HTMLTextAreaElement, setInput };
}

test.each([['Backspace', 8], ['Delete', 2]] as const)('IME key 229 still deletes a whole selection with %s', (key, at) => {
    const { input, setInput } = renderSelection();
    input.setSelectionRange(at, at);
    expect(fireEvent.keyDown(input, { key, keyCode: 229 })).toBe(false);
    expect(setInput).toHaveBeenCalledWith('a  b', [2, 8]);
});

test('composition snaps out of the token and real IME backspace is left to the IME', () => {
    const { input, setInput } = renderSelection();
    input.setSelectionRange(7, 7);
    fireEvent.compositionStart(input);
    expect(input.selectionStart).toBe(8);
    fireEvent.compositionUpdate(input, { data: 'pin' });
    expect(fireEvent.keyDown(input, { key: 'Backspace', keyCode: 229 })).toBe(true);
    expect(setInput).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
});

test('native beforeinput, paste and drop cannot split a chip', () => {
    const { input, setInput } = renderSelection();
    input.setSelectionRange(3, 3);
    fireEvent(input, new InputEvent('beforeinput', { inputType: 'insertText', data: 'x' }));
    expect(input.selectionStart).toBe(2);
    input.setSelectionRange(4, 7);
    fireEvent.paste(input, { clipboardData: { files: [], items: [] } });
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8]);
    input.setSelectionRange(7, 7);
    expect(fireEvent.drop(input, { dataTransfer: { getData: () => 'text' } })).toBe(false);
    expect(setInput).toHaveBeenCalledWith('a # FP16text b', [8, 8]);
});

test('beforeinput protects boundary deletion without a keydown', () => {
    const { input, setInput } = renderSelection();
    input.setSelectionRange(8, 8);
    const event = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true });
    expect(fireEvent(input, event)).toBe(false);
    expect(setInput).toHaveBeenCalledWith('a  b', [2, 8]);
});

test('model-only native config does not also render an assistant picker', () => {
    const { container } = renderComposer({
        configOptions: [{
            id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'test-model',
            options: [{ value: 'test-model', name: 'Test Model' }],
        }],
    });
    // One wrapper is always reserved for the model; no preceding mode wrapper.
    expect(container.querySelectorAll('.model-picker')).toHaveLength(1);
});

test('permissions remain enabled during a reply while Full Access uses warning styling', async () => {
    const state = renderComposer({ pendingPrompt: true, configOptions: [
        { id: 'model', category: 'model', currentValue: 'test', options: [{ value: 'test', name: 'Test Model' }] },
        { id: 'mode', category: 'mode', currentValue: 'full-access', options: [
            { value: 'ask', name: 'Ask for Approval' }, { value: 'full-access', name: 'Full Access' },
        ] },
    ] });
    expect(screen.getByRole('button', { name: 'Test Model' })).toBeDisabled();
    const permissions = screen.getByRole('button', { name: 'Full Access' });
    expect(permissions).toBeEnabled();
    expect(permissions).toHaveClass('warning');
    fireEvent.click(permissions);
    expect(await screen.findByRole('option', { name: 'Full Access' })).toHaveClass('warning');
    fireEvent.click(screen.getByRole('option', { name: 'Ask for Approval' }));
    expect(state.setMode).toHaveBeenCalledWith('ask');
});

test('grows with the draft up to eight lines and shrinks after clearing it', () => {
    const state = renderComposer({ input: '' });
    const textarea = screen.getByRole('textbox');
    expect(textarea).toHaveStyle({ height: '60px', overflowY: 'hidden' });

    let contentHeight = 100;
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => contentHeight });
    mockUseChatState.mockReturnValue({ ...state, input: 'line\n'.repeat(4) + 'line' });
    state.rerender(<Composer />);
    expect(textarea).toHaveStyle({ height: '100px', overflowY: 'hidden' });

    contentHeight = 200;
    const longDraft = 'line\n'.repeat(9) + 'line';
    mockUseChatState.mockReturnValue({ ...state, input: longDraft });
    state.rerender(<Composer />);
    expect(textarea).toHaveStyle({ height: '160px', overflowY: 'auto' });
    expect(textarea).toHaveValue(longDraft);

    contentHeight = 20;
    mockUseChatState.mockReturnValue({ ...state, input: '' });
    state.rerender(<Composer />);
    expect(textarea).toHaveStyle({ height: '60px', overflowY: 'hidden' });
});

test('fractional width changes coalesce height measurements into one cancellable frame', () => {
    const original = globalThis.ResizeObserver;
    const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() };
    const resize = jest.fn((_callback: ResizeObserverCallback) => observer);
    globalThis.ResizeObserver = resize;
    const bounds = jest.spyOn(HTMLTextAreaElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 418.4 } as DOMRect);
    const request = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(7);
    const cancel = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
        const { unmount } = renderComposer();
        const textarea = screen.getByRole('textbox');
        Object.defineProperty(textarea, 'clientWidth', { value: 418 });
        const [[notify]] = resize.mock.calls;
        const report = (width: number): void => notify([{ contentRect: { width } } as ResizeObserverEntry], observer);
        report(418.4);
        expect(request).not.toHaveBeenCalled();
        Object.defineProperty(textarea, 'scrollHeight', { value: 80 });
        report(417.6);
        expect(request).toHaveBeenCalledTimes(1);
        report(417.5);
        expect(textarea.style.height).toBe('60px');
        expect(request).toHaveBeenCalledTimes(1);
        act(() => request.mock.calls[0][0](0));
        expect(textarea.style.height).toBe('80px');
        report(417.5);
        expect(request).toHaveBeenCalledTimes(1);
        report(412);
        expect(request).toHaveBeenCalledTimes(2);
        unmount();
        expect(cancel).toHaveBeenCalledWith(7);
        expect(observer.disconnect).toHaveBeenCalledTimes(1);
    } finally {
        bounds.mockRestore();
        request.mockRestore();
        cancel.mockRestore();
        globalThis.ResizeObserver = original;
    }
});

test('shows a disabled loading picker while welcome configuration is being loaded', () => {
    renderComposer({ configOptionsLoading: true });

    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    expect(screen.getByRole('button', { name: 'Loading...' })).toBeDisabled();
});

test('does not keep a loading picker for an agent without configuration options', () => {
    renderComposer({ configOptionsLoading: false });

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('does not send or prevent Enter while IME composition is active', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    fireEvent.compositionStart(input);
    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter' });

    expect(defaultAllowed).toBe(true);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('clicking Send cannot blur and submit active pinyin, and blur resets IME shortcuts', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');
    const button = state.container.querySelector('.send-button') as HTMLButtonElement;
    fireEvent.compositionStart(input);
    expect(fireEvent.mouseDown(button)).toBe(false);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
    expect(state.sendMessage).not.toHaveBeenCalled();
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
});

test('the send button accepts a confirmed phrase before the composition fallback runs', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input, { data: '你好' });
    fireEvent.click(state.container.querySelector('.send-button') as HTMLButtonElement);
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
});

test('does not send or prevent Enter when the key is still owned by IME', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, which: 229 });

    expect(defaultAllowed).toBe(true);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('does not send the leftover Mac Enter that follows IME confirmation', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter' });

    expect(defaultAllowed).toBe(false);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('sends on Enter after IME confirmation has settled', async () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    await Promise.resolve();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(state.sendMessage).toHaveBeenCalledTimes(1);
});

test('sends on normal Enter when not composing', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter' });

    expect(defaultAllowed).toBe(false);
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
});

test('keeps Shift Enter for textarea newline insertion', () => {
    const state = renderComposer();
    const input = screen.getByRole('textbox');

    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });

    expect(defaultAllowed).toBe(true);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('uses Enter to insert command completion without sending when not composing', () => {
    const state = renderComposer({
        input: '/hel',
        availableSkills: [{ name: 'help-me', description: 'Show help' }],
    });
    const input = screen.getByRole('textbox');

    const defaultAllowed = fireEvent.keyDown(input, { key: 'Enter' });

    expect(defaultAllowed).toBe(false);
    expect(state.setInput).toHaveBeenCalledWith('/help-me ');
    expect(state.sendMessage).not.toHaveBeenCalled();
});

const commandOptions = {
    input: '/',
    availableSkills: [{ name: 'analyze-memory' }],
    availableCommands: [{ name: 'help' }, { name: 'status' }],
};

test.each([
    ['help', 'code'],
    ['analyze-memory', 'tool'],
])('shows the menu icon for selected /%s while keeping its draft editable', (name, icon) => {
    const state = renderComposer(commandOptions);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('option', { name }));
    expect(state.setInput).toHaveBeenCalledWith(`/${name} `);
    mockUseChatState.mockReturnValue({ ...state, input: `/${name} ` });
    state.rerender(<Composer />);
    fireEvent.change(input, { target: { value: `/${name}` } });
    expect(state.setInput).toHaveBeenLastCalledWith(`/${name}`);
    mockUseChatState.mockReturnValue({ ...state, input: `/${name}` });
    state.rerender(<Composer />);
    expect(input).toHaveValue(`/${name}`);
    expect(state.container.querySelector('.draft-chip')).toHaveTextContent(name);
    expect(screen.queryByRole('listbox')).toBeNull();

    const draft = `/${name} 参数`;
    mockUseChatState.mockReturnValue({ ...state, input: draft });
    state.rerender(<Composer />);

    const chip = state.container.querySelector('.draft-chip') as HTMLElement;
    expect(chip).toHaveTextContent(name);
    expect(chip.querySelector('svg')).toHaveAttribute('data-icon', icon);
    expect(getComputedStyle(chip).letterSpacing).toBe('normal');
    expect(getComputedStyle(chip).letterSpacing).toBe(getComputedStyle(input).letterSpacing);
    expect(input).toHaveValue(draft);

    act(() => input.focus());
    input.setSelectionRange(1, 1);
    fireEvent.select(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(0);
    expect(state.container.querySelector('.draft-chip')).toHaveAttribute('data-selection', 'start');
    expect(input).toHaveValue(draft);
});

test('moves and selects across a command as one unit while keeping its space separate', () => {
    const state = renderComposer(commandOptions);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('option', { name: 'help' }));
    mockUseChatState.mockReturnValue({ ...state, input: '/help 参数' });
    state.rerender(<Composer />);

    input.setSelectionRange(6, 6);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Backspace' })).toBe(true);
    expect(input.selectionStart).toBe(6);
    expect(input.selectionEnd).toBe(6);

    input.setSelectionRange(5, 5);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft' })).toBe(false);
    expect(input.selectionStart).toBe(0);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight', shiftKey: true })).toBe(false);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft', shiftKey: true })).toBe(false);
    expect(input.selectionEnd).toBe(0);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight' })).toBe(false);
    expect(input.selectionStart).toBe(5);
    expect(input.selectionEnd).toBe(5);

    for (const [key, caret] of [['Backspace', 5], ['Delete', 0]] as const) {
        input.setSelectionRange(caret, caret);
        expect(fireEvent.keyDown(input, { key })).toBe(true);
        expect(input.selectionStart).toBe(0);
        expect(input.selectionEnd).toBe(5);
    }
});

test.each(['Enter', 'Tab'])('uses arrow navigation and %s to insert the highlighted completion', (key) => {
    const state = renderComposer(commandOptions);
    const input = screen.getByRole('textbox');
    act(() => input.focus());
    expect(screen.getByRole('option', { name: 'analyze-memory' })).toHaveAttribute('aria-selected', 'true');
    expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(false);
    const selected = screen.getByRole('option', { name: 'help' });
    expect(selected).toHaveClass('active');
    expect(input).toHaveAttribute('aria-activedescendant', selected.id);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key });
    expect(state.setInput).toHaveBeenCalledWith('/help ');
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('wraps arrow navigation at both ends and scrolls only the command menu', () => {
    renderComposer(commandOptions);
    const input = screen.getByRole('textbox');
    const menu = screen.getByRole('listbox');
    Object.defineProperty(menu, 'clientHeight', { value: 70 });
    screen.getAllByRole('option').forEach((option, index) => {
        Object.defineProperties(option, { offsetTop: { value: index * 50 }, offsetHeight: { value: 50 } });
    });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getByRole('option', { name: 'status' })).toHaveAttribute('aria-selected', 'true');
    expect(menu.scrollTop).toBe(80);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'analyze-memory' })).toHaveAttribute('aria-selected', 'true');
    expect(menu.scrollTop).toBe(0);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(menu.scrollTop).toBe(30);
});

test('resets the highlight when filtering or reopening the command menu', () => {
    const state = renderComposer(commandOptions);
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    mockUseChatState.mockReturnValue({ ...state, input: '/he' });
    state.rerender(<Composer />);
    expect(screen.getByRole('option', { name: 'help' })).toHaveAttribute('aria-selected', 'true');
    mockUseChatState.mockReturnValue({ ...state, input: '/help ' });
    state.rerender(<Composer />);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    mockUseChatState.mockReturnValue({ ...state, input: '/' });
    state.rerender(<Composer />);
    expect(screen.getByRole('option', { name: 'analyze-memory' })).toHaveAttribute('aria-selected', 'true');
});

test('keeps mouse highlighting and keyboard confirmation in sync', () => {
    const state = renderComposer(commandOptions);
    fireEvent.mouseMove(screen.getByRole('option', { name: 'status' }));
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(state.setInput).toHaveBeenCalledWith('/status ');
});

test('leaves arrows and confirmation keys to IME while composing', () => {
    const state = renderComposer(commandOptions);
    const input = screen.getByRole('textbox');
    fireEvent.compositionStart(input);
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Tab']) {
        expect(fireEvent.keyDown(input, { key })).toBe(true);
    }
    expect(screen.getByRole('option', { name: 'analyze-memory' })).toHaveAttribute('aria-selected', 'true');
    expect(state.setInput).not.toHaveBeenCalled();
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('preserves normal arrow keys when there are no command matches', () => {
    renderComposer({ ...commandOptions, input: '/not-found' });
    const input = screen.getByRole('textbox');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true);
});

test('recalls at the top of the draft and leaves multiline editing and IME selections alone', () => {
    const state = renderComposer({ input: 'first\nsecond', moveInputHistory: jest.fn().mockReturnValue(true) });
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.setSelectionRange(8, 8);
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true);
    input.setSelectionRange(0, 1);
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true);
    input.setSelectionRange(0, 0);
    expect(fireEvent.keyDown(input, { key: 'ArrowUp', shiftKey: true })).toBe(true);
    expect(state.moveInputHistory).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(false);
    expect(state.moveInputHistory).toHaveBeenCalledWith(-1);
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true);
    expect(state.moveInputHistory).toHaveBeenCalledTimes(1);
});

test('keeps a recalled slash command editable and lets Down return to the draft', () => {
    const state = renderComposer({ ...commandOptions, input: '/help', browsingInputHistory: true, moveInputHistory: jest.fn().mockReturnValue(true) });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(state.container.querySelector('.draft-chip')).toHaveTextContent('help');
    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' })).toBe(false);
    expect(state.moveInputHistory).toHaveBeenCalledWith(1);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test('shows the command placeholder', () => {
    renderComposer();

    expect(screen.getByPlaceholderText('Type / to use a command')).toBeVisible();
});

test('hides the flow while focused or after draft editing and resets it for the next reply', () => {
    const state = renderComposer({ input: '' });
    const box = state.container.querySelector('.composer-box');
    const flow = box?.querySelector('.composer-flow');
    const setPending = (pendingPrompt: boolean) => {
        mockUseChatState.mockReturnValue({ ...state, pendingPrompt });
        state.rerender(<Composer />);
    };
    expect(flow).toHaveAttribute('aria-hidden', 'true');
    expect(box).toHaveAttribute('data-flowing', 'false');
    setPending(true);
    expect(box).toHaveAttribute('data-flowing', 'true');
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    expect(box).toHaveAttribute('data-input-focused', 'true');
    expect(box).toHaveAttribute('data-flowing', 'false');
    fireEvent.blur(input);
    expect(box).toHaveAttribute('data-flowing', 'true');
    fireEvent.change(input, { target: { value: 'next' } });
    expect(box).toHaveAttribute('data-flowing', 'false');
    setPending(true);
    expect(box).toHaveAttribute('data-flowing', 'false');
    setPending(false);
    setPending(true);
    expect(box).toHaveAttribute('data-flowing', 'true');
    setPending(false);
    expect(box).toHaveAttribute('data-flowing', 'false');
    expect(box?.querySelector('.composer-flow')).toBe(flow);
});

test('returns focus to the input after clicking Send', () => {
    const state = renderComposer();
    const sendButton = screen.getByRole('button', { name: 'Send' });
    sendButton.focus();
    fireEvent.click(sendButton);
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toHaveFocus();
});

test.each(['', '   '])('shows the stop icon and cancels while running with empty input %j', (input) => {
    const state = renderComposer({ pendingPrompt: true, input });
    const cancelButton = screen.getByRole('button', { name: 'Cancel' });

    expect(cancelButton).toHaveClass('executing');
    expect(cancelButton.querySelector('.stop-icon')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(cancelButton);

    expect(state.cancelMessage).toHaveBeenCalledTimes(1);
    expect(state.sendMessage).not.toHaveBeenCalled();
});

test.each([
    { input: 'next question', images: [] },
    { input: '', images: [{ id: 'image-1', name: 'snapshot.png', mimeType: 'image/png', data: 'aW1hZ2U=' }] },
])('sends a draft instead of cancelling the running prompt: %j', (draft) => {
    const state = renderComposer({ pendingPrompt: true, ...draft });
    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeEnabled();
    expect(sendButton).not.toHaveClass('executing');
    expect(sendButton.querySelector('.stop-icon')).not.toBeInTheDocument();
    fireEvent.click(sendButton);
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
    expect(state.cancelMessage).not.toHaveBeenCalled();
});

test('expands, collapses, and removes queued prompts', () => {
    const state = renderComposer({
        queuedCount: 2,
        queuedPrompts: [
            { text: 'first queued prompt', images: [] },
            { text: 'second queued prompt', images: [] },
        ],
    });

    const toggle = screen.getByRole('button', { name: /2 Queued Message/ });
    expect(screen.getByText('first queued prompt')).toBeVisible();

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    expect(state.removeQueuedPrompt).toHaveBeenCalledWith(0);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.closest('.queue-preview')).toHaveClass('collapsed');
    expect(screen.queryByText('first queued prompt')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear All' }));
    expect(state.clearQueuedPrompts).toHaveBeenCalledTimes(1);
});

test.each(['sessionLoading', 'sessionLoadFailed'])('preserves drafts and blocks sending and configuration while %s', (status) => {
    const state = renderComposer({
        [status]: true,
        configOptions: [
            { id: 'mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
            { id: 'model', category: 'model', currentValue: 'test', options: [{ value: 'test', name: 'Test Model' }] },
            effort,
        ],
    });
    expect(screen.getByRole('button', { name: 'Build' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Test Model' })).toBeDisabled();
    expect(state.container.querySelector('.effort-picker button')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', code: 'Enter' });
    expect(state.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('hello');
});

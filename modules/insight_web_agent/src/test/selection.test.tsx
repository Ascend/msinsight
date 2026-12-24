/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React from 'react';
import { ThemeProvider } from '@emotion/react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import i18n from '@insight/lib/i18n';
import { termSelection } from '@insight/lib/selection';
import type { SelectionContext, UiSelection } from '@insight/lib/selection/types';
import { appendSelections, atomicRange, editSelectionText, historyRanges, freezeSelectionPrompt, refreshEvidence, type InlineRef } from '../selectionText';
import { HistorySelections, SelectionOverlay } from '../components/SelectionChips';
import { SelectionBridge } from '../bridge/selectionBridge';
import { SCOPE_PUBLISH_MS, SCOPE_RESYNC_MS } from '@insight/lib/selection/channel';
import { sendSelectionPrompt, UnknownAcceptance } from '../selectionSend';
import { reportSelectionError, useSelectionDraft } from '../hooks/useSelectionDraft';
import { showMessage } from '../components/feedback/showMessage';
import { useChatState } from '../hooks/useChatState';
import { Composer } from '../components/Composer';
import { getProject } from '../connection';
import { fetchPromptStatus, fetchState, sendPrompt } from '../api';
import type { QueuedPrompt } from '../types';

jest.mock('../hooks/useChatState', () => ({ useChatState: jest.fn() }));
jest.mock('../connection', () => ({ getProject: jest.fn() }));
jest.mock('../api', () => ({ fetchState: jest.fn(), sendPrompt: jest.fn(), fetchPromptStatus: jest.fn() }));
jest.mock('../components/feedback/showMessage', () => ({ showMessage: jest.fn() }));

const context: SelectionContext = {
    scopeVersion: 1,
    compareRevision: 1,
    ambient: { activeProjectKey: 'A', activeTab: 'Timeline' },
    projects: ['A', 'B'].map(projectKey => ({ projectKey, projectName: projectKey, generation: 1, parseState: 'ready', dataFormat: 'db' })),
};

function selection(id: string): UiSelection {
    return {
        id,
        title: 'Add',
        module: 'timeline',
        viewKey: 'timeline.slice',
        evidenceState: 'live',
        scope: { mode: 'point' },
        source: { parseState: 'ready', dataFormat: 'db', targets: [{ projectKey: id, generation: 1, role: 'primary' }] },
    };
}

const editor = (): ReturnType<typeof appendSelections> => appendSelections({ text: '🔎', chips: [] }, [selection('A'), selection('B')], context);
const post = sendPrompt as jest.Mock;
const state = fetchState as jest.Mock;
const status = fetchPromptStatus as jest.Mock;
const accepted = { ok: true, sessionId: 'session', messageId: 'message' };

function prompt(): QueuedPrompt {
    const value = editor();
    return {
        text: value.text,
        images: [],
        mode: 'plan',
        promptPreset: 'memory-tuning-assistant',
        pageObservation: { tab: 'Memory' },
        selection: freezeSelectionPrompt(value, context),
        selectionAgent: 'agent-a',
    };
}

beforeEach(() => {
    jest.resetAllMocks();
    state.mockResolvedValue({ selectionProtocolVersion: 2, activeAgentName: 'agent-a' });
});

test('an existing attachment reports the localized duplicate reason without changing the draft', () => {
    const value = editor();
    try {
        appendSelections(value, [selection('A')], context);
    } catch (error) {
        reportSelectionError(error);
    }
    expect(showMessage).toHaveBeenCalledWith('warning', i18n.t('lib:selection.reasons.duplicateSelection'));
    expect(value.chips).toHaveLength(2);
});

test('equal tokens use UTF-16 offsets and retain their own identities during edits', () => {
    const first = editor();
    const [a, b] = first.chips;
    expect(a.start).toBe(3);
    expect(atomicRange(first.chips, a.end, a.end, 'Backspace')).toEqual([a.start, a.end]);
    expect(atomicRange(first.chips, b.start, b.start, 'Delete')).toEqual([b.start, b.end]);
    const text = first.text.slice(0, a.start) + first.text.slice(b.start);
    const after = editSelectionText(first, text, a.start);
    expect(after.chips.map(c => c.selectionId)).toEqual(['B']);
    const prefix = '🐱 ';
    const shifted = editSelectionText(after, prefix + text, prefix.length);
    const [token] = freezeSelectionPrompt(shifted).attachments;
    expect(token.start).toBe(a.start + prefix.length);
    expect(shifted.text.slice(token.start, token.end)).toBe('# Add');
    expect(editSelectionText(first, text, b.start).chips.map(c => c.selectionId)).toEqual(['A']);
});

test.each([
    { cursor: 0, remaining: 'B' },
    { cursor: 2, remaining: 'B' },
    { cursor: 6, remaining: 'A' },
])('deleting a repeated token with cursor $cursor keeps only $remaining', ({ cursor, remaining }) => {
    const before = appendSelections({ text: '', chips: [] }, [selection('A'), selection('B')], context);
    const after = editSelectionText(before, '# Add ', cursor);
    expect(after.text).toBe('# Add ');
    expect(freezeSelectionPrompt(after).attachments).toEqual([{ selectionId: remaining, token: '# Add', start: 0, end: 5 }]);
});

test('equally close deletions prefer removing literal text over an identical chip', () => {
    const before = appendSelections({ text: '', chips: [] }, [{ ...selection('A'), title: 'FP16' }], context);
    const after = editSelectionText({ ...before, text: before.text.repeat(2) }, before.text, 3);
    expect(after).toEqual(before);
});

test.each(['中文', 'text', 'dd'])('typing %s against the chip after removing its space keeps the attachment', suffix => {
    const before = appendSelections({ text: '', chips: [] }, [selection('A')], context);
    const [chip] = before.chips;
    const trimmed = editSelectionText(before, chip.token, chip.end);
    const after = editSelectionText(trimmed, chip.token + suffix, chip.end);
    expect(after.text).toBe(chip.token + suffix);
    expect(freezeSelectionPrompt(after).attachments).toEqual(freezeSelectionPrompt(before).attachments);
});

test('inserting between chips with the caret at the insertion start shifts only the later attachment', () => {
    const before = editor();
    const [a, b] = freezeSelectionPrompt(before).attachments;
    const text = before.text.slice(0, a.end) + '比较' + before.text.slice(a.end);
    const after = editSelectionText(before, text, a.end);
    expect(after.text).toBe(text);
    expect(freezeSelectionPrompt(after).attachments).toEqual([a, { ...b, start: b.start + 2, end: b.end + 2 }]);
});

test('adjacent Chinese chips use one plain space and keep exact UTF-16 offsets', () => {
    const first = { ...selection('A'), title: '计算/通信概览' };
    const second = { ...selection('B'), title: '计算详情 ( Rank 8 )' };
    const initial = { text: '🔎', chips: [] };
    const value = appendSelections(initial, [first, second], context);
    expect(value.text).toBe(`🔎 # ${first.title} # ${second.title} `);
    expect(appendSelections(appendSelections(initial, [first], context), [second], context)).toEqual(value);
    for (const { start, end, token } of freezeSelectionPrompt(value).attachments) {
        expect(value.text.slice(start, end)).toBe(token);
    }
});

test.each(['', ' ', '  ', '\n'])('appending after %j adds a space only if needed', suffix => {
    const value = appendSelections({ text: '', chips: [] }, [selection('A')], context);
    const text = value.chips[0].token + suffix;
    const result = appendSelections({ ...value, text }, [selection('B')], context);
    expect(result.text).toBe('# Add' + (suffix || ' ') + '# Add ');
    expect(result.chips[1].start).toBe(result.text.length - 6);
});

test('native partial edits leave no damaged tokens and keep unaffected chips aligned', () => {
    const before = editor();
    const [a, b] = before.chips;
    const partial = before.text.slice(0, a.end - 1) + before.text.slice(a.end);
    const after = editSelectionText(before, partial, a.end - 1);
    expect(after.text).toBe(before.text.slice(0, a.start) + before.text.slice(a.end));
    expect(freezeSelectionPrompt(after).attachments.map(item => item.selectionId)).toEqual(['B']);
    const inside = before.text.slice(0, b.start + 1) + '中' + before.text.slice(b.start + 1);
    const inserted = editSelectionText(before, inside, b.start + 2);
    expect(inserted.text).toContain('中# Add');
    expect(freezeSelectionPrompt(inserted).attachments).toHaveLength(2);
});

test.each(['BF16', '# new text'])('a whole chip replacement preserves shared text in %s', replacement => {
    const before = appendSelections({ text: '', chips: [] }, [{ ...selection('A'), title: 'FP16' }], context);
    const [chip] = before.chips;
    const expected = { text: replacement, chips: [] };
    expect(editSelectionText(before, replacement, replacement.length, [chip.start, before.text.length])).toEqual(expected);
    expect(editSelectionText(before, replacement + ' ', replacement.length, [chip.start, chip.end])).toEqual({ text: replacement + ' ', chips: [] });
    expect(editSelectionText(before, replacement, replacement.length)).toEqual(expected);
});

test('a replacement spanning chips preserves both shared ends and aligns later evidence', () => {
    const before = appendSelections(editor(), [selection('C')], context);
    const [a, b] = before.chips;
    const replacement = '# new Add';
    const text = before.text.slice(0, a.start) + replacement + before.text.slice(b.end);
    const result = editSelectionText(before, text, a.start + replacement.length, [a.start, b.end]);
    expect(result.text).toBe(text);
    expect(freezeSelectionPrompt(result).attachments.map(c => c.selectionId)).toEqual(['C']);
});

function renderDraft(items: Array<string | UiSelection>, mode: 'light' | 'dark' = 'light'): { input: HTMLTextAreaElement; chips: () => string[]; draft: () => ReturnType<typeof editor> } {
    const selections = items.map(item => typeof item === 'string' ? { ...selection(item), title: 'FP16' } : item);
    const initial = selections.length ? appendSelections({ text: '', chips: [] }, selections, context) : { text: '', chips: [] };
    let current = initial;
    (useChatState as jest.Mock).mockImplementation(function useDraftState() {
        const composerRef = React.useRef<HTMLTextAreaElement>(null);
        const state = useSelectionDraft(composerRef);
        React.useLayoutEffect(() => state.setDraft(initial), []);
        current = state.preview ?? state.draft;
        return {
            composerRef,
            composition: state.composition,
            hasDraftChips: state.draft.chips.length > 0,
            input: current.text,
            composerChips: current.chips,
            setInput: state.setInput,
            undoSelectionEdit: state.undoEdit,
            redoSelectionEdit: state.redoEdit,
            canUndoSelection: state.canUndoSelection,
            canRedoSelection: state.canRedoSelection,
            configOptions: [],
            availableCommands: [],
            availableSkills: [],
            queuedPrompts: [],
            images: [],
        };
    });
    const { container, getByRole } = render(<ThemeProvider theme={{ mode, primaryColor: '#1677ff' }}><Composer /></ThemeProvider>);
    return {
        input: getByRole('textbox') as HTMLTextAreaElement,
        chips: () => Array.from(container.querySelectorAll('[data-chip]'), el => el.getAttribute('data-chip') ?? ''),
        draft: () => current,
    };
}

test('selecting a space leaves both chips untouched; partial token selections expand only to the token', () => {
    const { input, draft } = renderDraft(['A', 'B']);
    const [a, b] = draft().chips;
    expect(input.value).toBe('# FP16 # FP16 ');
    act(() => input.focus());
    input.setSelectionRange(a.end, b.start);
    fireEvent.select(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([a.end, b.start]);
    input.setSelectionRange(a.start + 1, b.end - 1);
    fireEvent.select(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([a.start, b.end]);
});

test('Backspace deletes the trailing space first, then the chip; Ctrl+Z restores both separately', () => {
    const { input, draft, chips } = renderDraft(['A']);
    const original = draft();
    const [chip] = original.chips;
    expect(input.value).toBe('# FP16 ');
    input.setSelectionRange(input.value.length, input.value.length);
    expect(fireEvent.keyDown(input, { key: 'Backspace' })).toBe(true);
    expect(beforeInput(input, 'deleteContentBackward')).toBe(true);
    fireEvent.input(input, { inputType: 'deleteContentBackward', target: { value: chip.token, selectionStart: chip.end } });
    expect(chips()).toEqual(['A']);
    expect(freezeSelectionPrompt(draft()).attachments[0]).toMatchObject({ start: 0, end: 6 });
    expect(fireEvent.keyDown(input, { key: 'Backspace' })).toBe(false);
    expect(input.value).toBe('');
    expect(chips()).toEqual([]);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(chip.token);
    expect(chips()).toEqual(['A']);
    expect(draft().chips).toEqual(original.chips);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(draft()).toMatchObject(original);
});

test.each(['Backspace', 'Delete'])('%s at joined chips removes only the intended token', key => {
    const { input, draft, chips } = renderDraft(['A', 'B']);
    const [a, b] = draft().chips;
    input.setSelectionRange(a.end, a.end);
    expect(fireEvent.keyDown(input, { key: 'Delete' })).toBe(true);
    fireEvent.change(input, { target: { value: a.token + b.token + ' ', selectionStart: a.end, selectionEnd: a.end } });
    expect(freezeSelectionPrompt(draft()).attachments.map(c => [c.start, c.end])).toEqual([[0, 6], [6, 12]]);
    expect(fireEvent.keyDown(input, { key })).toBe(false);
    expect(input.value).toBe('# FP16 ');
    expect(chips()).toEqual([key === 'Backspace' ? 'B' : 'A']);
    expect(freezeSelectionPrompt(draft()).attachments[0]).toMatchObject({ start: 0, end: 6 });
});

test('arrows skip the chip but leave its space to native caret movement', () => {
    const { input, draft } = renderDraft(['A', 'B']);
    const [a, b] = draft().chips;
    input.setSelectionRange(a.start, a.start);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight' })).toBe(false);
    expect(input.selectionStart).toBe(a.end);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight' })).toBe(true);
    input.setSelectionRange(b.start, b.start);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft' })).toBe(true);
    input.setSelectionRange(a.end, a.end);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft' })).toBe(false);
    expect(input.selectionStart).toBe(a.start);
});

test('pinyin updates with selectionStart at 7 keep the highlight and attachment through commit', () => {
    const { input, draft, chips } = renderDraft(['A']);
    const prefix = input.value;
    const { attachments } = freezeSelectionPrompt(draft());
    input.setSelectionRange(7, 7);
    fireEvent.compositionStart(input);
    for (const data of ['n', 'ni', 'nihao', '你好']) {
        fireEvent.compositionUpdate(input, { data });
        const event = { inputType: 'insertCompositionText', data, isComposing: true, bubbles: true };
        fireEvent(input, new InputEvent('beforeinput', event));
        fireEvent.input(input, { ...event, target: { value: prefix + data, selectionStart: 7, selectionEnd: 7 + data.length } });
        expect(input.value).toBe(prefix + data);
        expect(chips()).toEqual(['A']);
        expect(freezeSelectionPrompt(draft()).attachments).toEqual(attachments);
    }
    fireEvent.compositionEnd(input, { data: '你好' });
    expect(input.value).toBe('# FP16 你好');
    expect(chips()).toEqual(['A']);
    expect(freezeSelectionPrompt(draft()).attachments).toEqual(attachments);
});

test('plain beforeinput after a missing compositionend moves the caret out of the ellipsis before insertion', () => {
    const item = termSelection('timeline', 'A'.repeat(61));
    const { input, draft, chips } = renderDraft([item]);
    const { attachments } = freezeSelectionPrompt(draft());
    const [{ token, end }] = attachments;
    const prefix = input.value;
    input.setSelectionRange(prefix.length, prefix.length);
    fireEvent.compositionStart(input);
    fireEvent.input(input, { isComposing: true, inputType: 'insertCompositionText', target: { value: prefix + 'ni' } });
    input.setSelectionRange(end - 1, end - 1);
    const event = { inputType: 'insertText', isComposing: false, data: '/', bubbles: true };
    fireEvent(input, new InputEvent('beforeinput', event));
    expect([input.selectionStart, input.selectionEnd]).toEqual([end, end]);
    fireEvent.input(input, { ...event, target: { value: token + '/ ni', selectionStart: end + 1 } });
    expect(input.value).toBe('# ' + 'A'.repeat(60) + '.../ ni');
    expect(chips()).toEqual([item.id]);
    expect(freezeSelectionPrompt(draft()).attachments).toEqual(attachments);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(prefix + 'ni');
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(prefix);
});

test('plain input alone settles a missing compositionend and restores chip navigation', () => {
    const { input, draft } = renderDraft(['A']);
    const prefix = input.value;
    const [chip] = draft().chips;
    input.setSelectionRange(prefix.length, prefix.length);
    fireEvent.compositionStart(input);
    fireEvent.input(input, { isComposing: true, target: { value: prefix + 'ni' } });
    fireEvent.input(input, { isComposing: false, inputType: 'insertText', target: { value: prefix + 'nix' } });
    input.setSelectionRange(chip.end, chip.end);
    expect(fireEvent.keyDown(input, { key: 'ArrowLeft' })).toBe(false);
    expect(input.selectionStart).toBe(chip.start);
    fireEvent.blur(input);
    expect(input.value).toBe(prefix + 'nix');
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(prefix + 'ni');
});

test('composition input types and events without isComposing do not force a commit', () => {
    const { input } = renderDraft(['A']);
    const prefix = input.value;
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: prefix + 'n' } });
    fireEvent(input, new Event('beforeinput', { bubbles: true }));
    fireEvent.input(input, { inputType: 'insertCompositionText', isComposing: false, target: { value: prefix + 'ni' } });
    fireEvent.blur(input);
    expect(input.value).toBe(prefix);
});

function compose(input: HTMLTextAreaElement, updates: string[], webkit = false): void {
    const prefix = input.value;
    input.setSelectionRange(prefix.length, prefix.length);
    fireEvent.compositionStart(input);
    const final = updates[updates.length - 1];
    for (const data of updates) {
        const commit = webkit && data === final;
        if (commit) fireEvent.compositionEnd(input, { data });
        else fireEvent.compositionUpdate(input, { data });
        const inputType = commit ? 'insertFromComposition' : 'insertCompositionText';
        fireEvent(input, new InputEvent('beforeinput', { inputType, isComposing: !commit, bubbles: true }));
        fireEvent.input(input, { inputType, isComposing: !commit, target: { value: prefix + data } });
    }
    if (!webkit) fireEvent.compositionEnd(input, { data: final });
}

test.each([{ webkit: false, ctrlKey: true }, { webkit: true, metaKey: true }])('one undo per confirmed phrase (WebKit: $webkit)', ({ webkit, ...modifier }) => {
    const { input, chips } = renderDraft(['A']);
    const prefix = input.value;
    compose(input, ['n', 'ni', 'nihao', '你好'], webkit);
    compose(input, ['s', 'shijie', '世界'], webkit);
    expect(input.value).toBe(prefix + '你好世界');
    for (const text of ['你好', '']) {
        fireEvent.keyDown(input, { ...modifier, key: 'z' });
        expect(input.value).toBe(prefix + text);
    }
    for (const text of ['你好', '你好世界']) {
        fireEvent.keyDown(input, { ...modifier, key: 'z', shiftKey: true });
        expect(input.value).toBe(prefix + text);
        expect(chips()).toEqual(['A']);
    }
});

test('cancelling over a selected chip preserves its identity and the prior redo entry', () => {
    const { input, chips, draft } = renderDraft(['A']);
    const original = draft();
    fireEvent.change(input, { target: { value: original.text + 'next' } });
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    input.setSelectionRange(1, 4);
    fireEvent.compositionStart(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6]);
    fireEvent.input(input, { isComposing: true, target: { value: 'pin ' } });
    expect(chips()).toEqual([]);
    fireEvent.input(input, { isComposing: true, target: { value: original.text } });
    fireEvent.compositionEnd(input, { data: '' });
    expect(chips()).toEqual(['A']);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
    expect(input.value).toBe(original.text + 'next');
    expect(draft().chips).toEqual(original.chips);
});

test('blur discards unfinished pinyin, but confirms an ending phrase before the next edit', () => {
    const { input } = renderDraft(['A']);
    const prefix = input.value;
    fireEvent.compositionStart(input);
    fireEvent.input(input, { isComposing: true, target: { value: prefix + 'pin' } });
    fireEvent.blur(input);
    expect(input.value).toBe(prefix);
    compose(input, ['ni', '你']);
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: prefix + '你!' } });
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(prefix + '你');
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(prefix);
});

function renderInsertedDraft(): ReturnType<typeof renderDraft> & { handlers: Parameters<SelectionBridge['connect']>[0] } {
    const connect = jest.spyOn(SelectionBridge.prototype, 'connect');
    const view = renderDraft([]);
    const [handlers] = connect.mock.calls[0];
    connect.mockRestore();
    act(() => handlers.insert([selection('A')], context));
    return { ...view, handlers };
}

function previewPinyin(input: HTMLTextAreaElement): void {
    const prefix = input.value;
    input.setSelectionRange(prefix.length, prefix.length);
    fireEvent.compositionStart(input);
    fireEvent.input(input, { isComposing: true, target: { value: prefix + 'ni' } });
}

describe('IME history across missing or late events', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test.each(['Ctrl+Z', 'Cmd+Z', 'beforeinput+input', 'beforeinput', 'input'])('%s cancels only the preview without compositionend', path => {
        const { input, chips, draft } = renderInsertedDraft();
        const original = draft();
        expect(original.text).toBe('# Add ');
        previewPinyin(input);
        expect(input.value).toBe(original.text + 'ni');
        if (path === 'Ctrl+Z' || path === 'Cmd+Z') {
            fireEvent.keyDown(input, { key: 'z', ctrlKey: path === 'Ctrl+Z', metaKey: path === 'Cmd+Z' });
        } else {
            if (path !== 'input') beforeInput(input, 'historyUndo');
            if (path !== 'beforeinput') fireEvent.input(input, { inputType: 'historyUndo', target: { value: '' } });
            act(() => { jest.runOnlyPendingTimers(); });
        }
        expect(input.value).toBe(original.text);
        expect(draft().chips).toEqual(original.chips);
        fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
        expect(input.value).toBe('');
        expect(chips()).toEqual([]);
        for (let i = 0; i < 2; i++) {
            fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
            expect(input.value).toBe(original.text);
            expect(chips()).toEqual(['A']);
        }
    });

    test.each(['historyUndo', 'late cancellation'])('%s preserves the original attachment and prior Redo', path => {
        const { input, draft } = renderInsertedDraft();
        const original = draft();
        fireEvent.change(input, { target: { value: original.text + 'next' } });
        fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
        previewPinyin(input);
        if (path === 'historyUndo') {
            beforeInput(input, 'historyUndo');
            act(() => { jest.runOnlyPendingTimers(); });
        } else {
            fireEvent.compositionEnd(input, { data: '' });
            act(() => { jest.runOnlyPendingTimers(); });
            fireEvent.input(input, { inputType: 'insertFromComposition', target: { value: original.text } });
        }
        expect(draft()).toMatchObject(original);
        fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
        expect(input.value).toBe(original.text + 'next');
        expect(draft().chips).toEqual(original.chips);
    });

    test.each(['pinyin', 'deleteCompositionText'])('a late WebKit insertFromComposition still replaces pinyin after the fallback (%s)', stage => {
        const { input, chips } = renderDraft(['A']);
        const prefix = input.value;
        previewPinyin(input);
        if (stage === 'deleteCompositionText') {
            fireEvent.input(input, { inputType: stage, isComposing: true, target: { value: prefix } });
        }
        fireEvent.compositionEnd(input, { data: '你' });
        act(() => { jest.runOnlyPendingTimers(); });
        fireEvent.input(input, { inputType: 'insertFromComposition', target: { value: prefix + '你' } });
        expect(input.value).toBe(prefix + '你');
        expect(chips()).toEqual(['A']);
        fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
        expect(input.value).toBe(prefix);
        expect(chips()).toEqual(['A']);
        fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
        expect(input.value).toBe(prefix + '你');
        expect(chips()).toEqual(['A']);
    });

    test.each(['你', ''])('evidence refresh survives a late WebKit result %j and history replay', result => {
        const { input, draft, handlers } = renderInsertedDraft();
        const prefix = input.value;
        fireEvent.change(input, { target: { value: prefix + 'next' } });
        fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
        previewPinyin(input);
        fireEvent.compositionEnd(input, { data: result });
        act(() => { jest.runOnlyPendingTimers(); });
        act(() => handlers.update({ ...context, projects: [] }));
        fireEvent.input(input, { inputType: 'insertFromComposition', target: { value: prefix + result } });
        expect(input.value).toBe(prefix + result);
        expect(draft().chips[0].selection.evidenceState).toBe('snapshot');
        fireEvent.keyDown(input, { ctrlKey: true, key: result ? 'z' : 'y' });
        expect(input.value).toBe(result ? prefix : prefix + 'next');
        expect(draft().chips[0].selection.evidenceState).toBe('snapshot');
    });

    test('a stale insertFromComposition cannot overwrite a newer ordinary input', () => {
        const { input, chips } = renderInsertedDraft();
        const prefix = input.value;
        previewPinyin(input);
        fireEvent.compositionEnd(input, { data: '你' });
        act(() => { jest.runOnlyPendingTimers(); });
        fireEvent.input(input, { inputType: 'insertText', target: { value: prefix + 'nix' } });
        fireEvent.input(input, { inputType: 'insertFromComposition', target: { value: prefix + '你' } });
        expect(input.value).toBe(prefix + 'nix');
        expect(chips()).toEqual(['A']);
    });

    test.each(['edit', 'session switch', 'history navigation'])('a late commit cannot replace the draft after an intervening %s', action => {
        const composer = { current: document.createElement('textarea') };
        const { result, rerender } = renderHook(session => useSelectionDraft(composer, 'agent', session), { initialProps: 'one' });
        const { composition } = result.current;
        act(() => {
            composition.begin();
            composition.update('ni');
            composition.end('ni');
            jest.runOnlyPendingTimers();
        });
        expect(result.current.draft.text).toBe('ni');
        if (action === 'edit') act(() => result.current.setInput('nix'));
        else if (action === 'session switch') rerender('two');
        else {
            const history = { agent: 'agent', sessionId: 'one', index: 0, entries: ['earlier'] };
            act(() => result.current.setDraft({ ...result.current.draft, history }));
        }
        const current = result.current.draft;
        composer.current.value = '你';
        act(() => { expect(result.current.composition.update('你', true)).toBe(true); });
        expect(composer.current.value).toBe(action === 'history navigation' ? 'earlier' : current.text);
        expect(result.current.draft).toBe(current);
        expect(result.current.canUndoSelection).toBe(false);
        expect(result.current.composition.update('你', true)).toBe(false);
    });
});

test('native history replays the confirmed phrase, not the IME buffer', () => {
    const { input } = renderDraft(['A']);
    const prefix = input.value;
    compose(input, ['n', 'ni', '你']);
    fireEvent.input(input, { inputType: 'historyUndo', target: { value: prefix + 'ni' } });
    expect(input.value).toBe(prefix);
    fireEvent.input(input, { inputType: 'historyRedo', target: { value: prefix + 'ni' } });
    expect(input.value).toBe(prefix + '你');
});

test('a pending Chromium commit does not swallow native Undo when beforeinput has no input', () => {
    jest.useFakeTimers();
    try {
        const { input } = renderDraft(['A']);
        const prefix = input.value;
        compose(input, ['ni', '你']);
        beforeInput(input, 'historyUndo');
        act(() => { jest.runOnlyPendingTimers(); });
        expect(input.value).toBe(prefix);
        fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
        expect(input.value).toBe(prefix + '你');
    } finally {
        jest.useRealTimers();
    }
});

test('the fallback commits once, preserves metadata during preview and leaves plain undo native', () => {
    jest.useFakeTimers();
    try {
        const { result } = renderHook(() => useSelectionDraft({ current: null }));
        const base = { ...editor(), uncertain: prompt(), promptPreset: 'memory-tuning-assistant' as const };
        act(() => result.current.setDraft(base));
        const renew = jest.spyOn(result.current.bridge, 'renew');
        const { composition } = result.current;
        act(() => {
            composition.begin([0, base.text.length]);
            composition.update('');
            composition.update('ni');
        });
        expect(result.current.current.current).toBe(base);
        expect(result.current.preview?.text).toBe('ni');
        expect(result.current.canUndoSelection).toBe(false);
        expect(result.current.consume()).toBe(false);
        expect(renew).not.toHaveBeenCalled();
        act(() => composition.end('你'));
        act(() => { jest.runOnlyPendingTimers(); });
        expect(result.current.preview).toBeUndefined();
        expect(result.current.draft).toMatchObject({ text: '你', chips: [], promptPreset: base.promptPreset });
        expect(result.current.draft.uncertain).toBeUndefined();
        act(() => { result.current.undoEdit(); });
        expect(result.current.draft).toMatchObject(base);
        expect(result.current.canUndoSelection).toBe(false);
        act(() => {
            result.current.replace({ text: '', chips: [] });
            composition.begin();
            composition.update('ni');
            composition.end('你');
            result.current.setInput('你!');
        });
        expect(result.current.draft.text).toBe('你!');
        expect(result.current.canUndoSelection).toBe(false);
    } finally {
        jest.useRealTimers();
    }
});

test('Chinese composition after a space survives undo and redo', () => {
    const { input, draft } = renderDraft(['A', 'B']);
    const original = draft();
    const [a, b] = original.chips;
    input.setSelectionRange(b.start, b.start);
    fireEvent.compositionStart(input);
    expect(input.selectionStart).toBe(b.start);
    const text = original.text.slice(0, b.start) + '此次' + original.text.slice(b.start);
    fireEvent.change(input, { target: { value: text, selectionStart: b.start + 2 } });
    fireEvent.compositionEnd(input, { data: '此次' });
    expect(input.value).toBe(a.token + ' 此次' + b.token + ' ');
    expect(freezeSelectionPrompt(draft()).attachments.map(c => [c.start, c.end])).toEqual([[0, a.end], [b.start + 2, b.end + 2]]);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe(original.text);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'y' });
    expect(input.value).toBe(text);
    expect(draft().chips[1].start).toBe(b.start + 2);
});

test.each(['', '此次', '\n', '粘贴文本'])('replacing the space with %j keeps both attachments aligned', replacement => {
    const before = editor();
    const [a, b] = before.chips;
    const text = before.text.slice(0, a.end) + replacement + before.text.slice(b.start);
    const result = editSelectionText(before, text, a.end + replacement.length);
    expect(result.text).toBe(text);
    const attachments = freezeSelectionPrompt(result).attachments;
    expect(attachments.map(c => c.selectionId)).toEqual(['A', 'B']);
    expect(attachments[1].start).toBe(a.end + replacement.length);
});

test('a wrapped draft chip shows only a read-only card on the hovered line', () => {
    const { input } = renderDraft(['A'], 'dark');
    const tag = document.querySelector('[data-chip="A"]') as HTMLElement;
    input.getBoundingClientRect = () => ({ top: 60, bottom: 120, left: 0, right: 200, height: 60 } as DOMRect);
    const head = { left: 160, right: 200, top: 60, bottom: 80, width: 40, height: 20 };
    const tail = { left: 0, right: 80, top: 80, bottom: 100, width: 80, height: 20 };
    tag.getClientRects = () => [head, tail] as unknown as DOMRectList;
    for (const rect of [head, tail]) {
        fireEvent.mouseMove(input, { clientX: rect.left + 10, clientY: rect.top + 5 });
        const card = document.querySelector('.selection-hover-card') as HTMLElement;
        expect(card.querySelector('strong')).toHaveTextContent('FP16');
        expect(card).toHaveStyle({ top: `${rect.top - 8}px`, pointerEvents: 'none' });
        expect(card.querySelector('button')).toBeNull();
        expect(document.querySelector('.selection-chip-remove')).toBeNull();
    }
    fireEvent.mouseLeave(input);
    expect(document.querySelector('.selection-hover-card')).toBeNull();
});

function beforeInput(input: HTMLTextAreaElement, inputType: string): boolean {
    return fireEvent(input, new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
}

test.each([{ ids: ['A'] }, { ids: ['A', 'B'] }])('native Undo/Redo restores structured chips and highlights for $ids', ({ ids }) => {
    const { input, chips, draft } = renderDraft(ids);
    const original = draft();
    input.setSelectionRange(0, ids.length === 1 ? input.value.length : original.chips[1].start);
    beforeInput(input, 'deleteContentBackward');
    fireEvent.change(input, { target: { value: input.value.slice(input.selectionEnd), selectionStart: 0 } });
    expect(chips()).toEqual(ids.slice(1));
    const deleted = input.value;
    // Chromium execCommand dispatches input without beforeinput.
    fireEvent.input(input, { inputType: 'historyUndo', target: { value: original.text } });
    expect(chips()).toEqual(ids);
    expect(draft().chips).toEqual(original.chips);
    expect(freezeSelectionPrompt(draft()).attachments.map(a => a.selectionId)).toEqual(ids);
    fireEvent.input(input, { inputType: 'historyRedo', target: { value: deleted } });
    expect(chips()).toEqual(ids.slice(1));
    expect(draft().chips.map(c => c.selectionId)).toEqual(ids.slice(1));
});

test('native beforeinput allows Redo, replays once with input and falls back without it', () => {
    jest.useFakeTimers();
    try {
        const { input, chips, draft } = renderDraft(['A']);
        const original = input.value;
        fireEvent.change(input, { target: { value: original + 'x' } });
        fireEvent.change(input, { target: { value: '' } });
        expect(beforeInput(input, 'historyUndo')).toBe(true);
        fireEvent.input(input, { inputType: 'historyUndo', target: { value: original + 'x' } });
        act(() => { jest.runOnlyPendingTimers(); });
        expect(draft().text).toBe(original + 'x');
        expect(chips()).toEqual(['A']);
        expect(beforeInput(input, 'historyRedo')).toBe(true);
        fireEvent.input(input, { inputType: 'historyRedo', target: { value: '' } });
        expect(chips()).toEqual([]);
        expect(beforeInput(input, 'historyUndo')).toBe(true);
        act(() => { jest.runOnlyPendingTimers(); });
        expect(chips()).toEqual(['A']);
        expect(draft().text).toBe(original + 'x');
    } finally {
        jest.useRealTimers();
    }
});

test('paste, keyboard undo/redo and a new edit keep structured history separate from literal text', () => {
    const { input, chips } = renderDraft(['A']);
    const original = input.value;
    const pasted = '# new text ';
    input.setSelectionRange(0, 5);
    fireEvent.paste(input, { clipboardData: { files: [], items: [] } });
    expect(input.selectionEnd).toBe(6);
    fireEvent.change(input, { target: { value: pasted } });
    expect(input.value).toBe(pasted);
    expect(chips()).toEqual([]);
    for (const redo of [{ key: 'y' }, { key: 'Z', shiftKey: true }]) {
        expect(fireEvent.keyDown(input, { ctrlKey: true, key: 'z' })).toBe(false);
        expect(chips()).toEqual(['A']);
        expect(fireEvent.keyDown(input, { ctrlKey: true, ...redo })).toBe(false);
        expect(input.value).toBe(pasted);
        expect(chips()).toEqual([]);
    }
    fireEvent.input(input, { inputType: 'historyUndo', target: { value: original } });
    input.setSelectionRange(0, original.length);
    beforeInput(input, 'insertText');
    expect(input.selectionEnd).toBe(original.length);
    fireEvent.change(input, { target: { value: 'BF16' } });
    // New edits invalidate Redo. Native text must not replace the trusted draft.
    fireEvent.input(input, { inputType: 'historyRedo', target: { value: pasted } });
    expect(input.value).toBe('BF16');
    expect(chips()).toEqual([]);
});

test('history reserves exact offsets before recovering only unambiguous shifted tokens', () => {
    const token = '# Add';
    const shifted = { token, start: 2, end: 7 };
    const exact = { token, start: 6, end: 11 };
    expect(historyRanges(token, [shifted])).toEqual({ ranges: [{ start: 0, end: 5, ref: shifted }], extra: [] });
    const twice = token + ' ' + token;
    expect(historyRanges(twice, [shifted])).toEqual({ ranges: [], extra: [shifted] });
    expect(historyRanges(twice, [shifted, exact]).ranges.map(r => r.start)).toEqual([0, 6]);
});

test('switching agents while browsing releases history but retains chips on the next edit', () => {
    const { result, rerender } = renderHook(agent => useSelectionDraft({ current: null }, agent, 's'), { initialProps: 'a' });
    const before = editor();
    act(() => result.current.setDraft({ ...before, history: { sessionId: 's', agent: 'a', index: 0, entries: ['old'] } }));
    act(() => {
        result.current.composition.begin();
        result.current.composition.update('oldpin');
    });
    rerender('b');
    expect(result.current.preview).toBeUndefined();
    expect(result.current.draft.history).toBeUndefined();
    act(() => result.current.setInput(before.text + 'new'));
    expect(result.current.draft.chips).toEqual(before.chips);
});

test('static terms use normal chips and the same hover card before and after sending', () => {
    const term: UiSelection = {
        id: 'term',
        title: 'FP16',
        viewKey: 'ui.term',
        module: 'ui',
        evidenceState: 'snapshot',
        scope: { mode: 'view_only', params: { sourceModule: 'timeline' } },
        source: { dataFormat: 'unknown', parseState: 'unknown', targets: [] },
        evidence: { selectedText: { text: 'FP16' } },
    };
    const card = hoverDraft(term);
    expect(card).not.toHaveTextContent(i18n.t('insightWebAgent:selection.snapshot'));
    expect(Array.from(card.children, node => node.textContent)).toEqual([term.title, 'UI term', 'Source: Timeline']);
    expect(card.querySelector('p')).toBeNull();
    expectMatchingHistory(card, { title: term.title, viewKey: term.viewKey, evidenceState: 'snapshot', sourceModule: 'timeline', previewText: 'FP16' });
    expect(document.querySelector('[data-state="snapshot"]')).toBeNull();
});

test.each(['timeline', ''])('term cards show a separate source line only for a known page (%s)', async sourceModule => {
    await i18n.changeLanguage('zhCN');
    try {
        const title = 'pretrain_gpt.py(257): <module>';
        const text = '  pretrain_gpt.py(257):\n  <module>  ';
        const card = hoverDraft(termSelection(sourceModule, text));
        const lines = sourceModule ? [title, '界面术语', '来源：时间线'] : [title, '界面术语'];
        expect(Array.from(card.children, node => node.textContent)).toEqual(lines);
        expectMatchingHistory(card, { title, viewKey: 'ui.term', sourceModule, previewText: text });
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test.each(['timeline', ''])('long terms keep full evidence without a draft or history preview (%s)', sourceModule => {
    const text = 'A'.repeat(60) + ' extra context';
    const item = termSelection(sourceModule, text);
    expect(item.title).toBe('A'.repeat(60) + '...');
    expect(item.evidence?.selectedText?.text).toBe(text);
    const card = hoverDraft(item);
    const lines = sourceModule ? [item.title, 'UI term', 'Source: Timeline'] : [item.title, 'UI term'];
    expect(Array.from(card.children, node => node.textContent)).toEqual(lines);
    expect(card.querySelector('p')).toBeNull();
    expectMatchingHistory(card, { title: item.title, viewKey: 'ui.term', sourceModule, previewText: text });
});

test('Backspace removes the entire long term including its ellipsis', () => {
    const item = termSelection('timeline', 'A'.repeat(500));
    const { input, chips, draft } = renderDraft([item]);
    const [attachment] = freezeSelectionPrompt(draft()).attachments;
    expect(input.value).toBe('# ' + 'A'.repeat(60) + '... ');
    input.setSelectionRange(attachment.end, attachment.end);
    expect(fireEvent.keyDown(input, { key: 'Backspace' })).toBe(false);
    expect(input.value).toBe(' ');
    expect(chips()).toEqual([]);
});

test('undo recovers full references; a double click consumes the render only once', () => {
    const { result } = renderHook(() => useSelectionDraft({ current: null }, 'agent', 'session'));
    act(() => result.current.setDraft(editor()));
    act(() => result.current.setInput(''));
    expect(result.current.draft.chips).toHaveLength(0);
    act(() => { expect(result.current.undoEdit()).toBe(true); });
    expect(result.current.draft.chips.map(c => c.selectionId)).toEqual(['A', 'B']);
    const consume = result.current.consume;
    act(() => {
        expect(consume()).toBe(true);
        expect(consume()).toBe(false);
    });
});

test('unrelated Compare changes preserve primary chips but invalidate comparison evidence', () => {
    const before = editor();
    before.chips[1].selection.source.targets[0].role = 'baseline';
    const changed = refreshEvidence(before, { ...context, compareRevision: context.compareRevision + 1 });
    expect(changed.chips.map(c => c.selection.evidenceState)).toEqual(['live', 'snapshot']);
    const compared = editor();
    compared.chips[0].selection.source.targetScope = 'compare';
    expect(refreshEvidence(compared, { ...context, compareRevision: 2 }).chips[0].selection.evidenceState).toBe('snapshot');
});

test('resync stays pending through two publish budgets and still has a finite timeout', async () => {
    const parent = window.parent;
    Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: jest.fn() } });
    jest.useFakeTimers();
    try {
        const bridge = new SelectionBridge();
        Object.assign(bridge, { generation: 'g', draftId: 'd' });
        const done = jest.fn();
        const pending = bridge.resync().then(done);
        jest.advanceTimersByTime(2 * SCOPE_PUBLISH_MS);
        await Promise.resolve();
        expect(done).not.toHaveBeenCalled();
        jest.advanceTimersByTime(SCOPE_RESYNC_MS - 2 * SCOPE_PUBLISH_MS);
        await pending;
        expect(done).toHaveBeenCalledWith(false);
    } finally {
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        jest.useRealTimers();
    }
});

test('a mixed live/snapshot turn sends immediately; a frozen queue item is not rewritten by later context', async () => {
    const before = editor();
    const revision = { ...context, projects: context.projects.slice(1) };
    const mixed = refreshEvidence(before, revision);
    const frozen = freezeSelectionPrompt(mixed, revision);
    const send = { ...prompt(), text: mixed.text, selection: frozen };
    const task = sendSelectionPrompt(send, true, undefined, jest.fn());
    post.mockResolvedValue(accepted);
    send.text = 'later edit';
    expect(await task).toEqual(accepted);
    expect(post).toHaveBeenCalledWith(mixed.text, true, undefined, [], 'plan', { tab: 'Memory' }, 'memory-tuning-assistant',
        { ...frozen, expectedAgent: 'agent-a' }, undefined);
    expect(post.mock.calls[0][7].selections.map((s: UiSelection) => s.evidenceState)).toEqual(['snapshot', 'live']);
    expect(before.chips[0].selection.evidenceState).toBe('live');
});

test('a host project switch during scope resync cannot rebind a frozen send', async () => {
    const parent = window.parent;
    Object.defineProperty(window, 'parent', { configurable: true, value: {} });
    try {
        const project = { name: 'demo', path: '/a', sourceId: 'source' };
        (getProject as jest.Mock).mockResolvedValueOnce(project).mockResolvedValueOnce({ ...project, path: '/b' });
        post.mockRejectedValueOnce({ status: 409, body: { code: 'PROJECT_SCOPE_MISSING' } });
        const send = { ...prompt(), selectionProject: project };
        await expect(sendSelectionPrompt(send, true, undefined, async () => true)).rejects.toThrow(i18n.t('insightWebAgent:projectChanging'));
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][7].project).toEqual(project);
        expect(status).not.toHaveBeenCalled();
    } finally {
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
    }
});

test('switching agents while getting the project aborts the old send before POST', async () => {
    const parent = window.parent;
    Object.defineProperty(window, 'parent', { configurable: true, value: {} });
    try {
        const controller = new AbortController();
        (getProject as jest.Mock).mockImplementationOnce(async () => {
            controller.abort();
            return { name: 'demo', path: '/a' };
        });
        await expect(sendSelectionPrompt(prompt(), true, undefined, jest.fn(), controller.signal))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(post).not.toHaveBeenCalled();
        expect(status).not.toHaveBeenCalled();
    } finally {
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
    }
});

test('older servers never receive an attachment-free fallback', async () => {
    state.mockResolvedValue({});
    await expect(sendSelectionPrompt(prompt(), true, undefined, jest.fn())).rejects.toThrow(i18n.t('insightWebAgent:selection.protocol'));
    expect(post).not.toHaveBeenCalled();
});

test('cancelling a scope resync suppresses the retry and acceptance polling', async () => {
    const controller = new AbortController();
    post.mockRejectedValueOnce({ status: 409, body: { code: 'PROJECT_SCOPE_MISSING' } });
    const sync = jest.fn(async () => { controller.abort(); return true; });
    await expect(sendSelectionPrompt(prompt(), false, 'session', sync, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });
    expect(sync).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
});

test('only live scope-missing retries once with the same sendId and body', async () => {
    const sync = jest.fn().mockResolvedValue(true);
    const missing = { status: 409, body: { code: 'PROJECT_SCOPE_MISSING' } };
    post.mockRejectedValueOnce(missing).mockResolvedValueOnce(accepted);
    await sendSelectionPrompt(prompt(), false, 'session', sync);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    const snapshot = prompt();
    if (!snapshot.selection) throw new Error('Missing selection');
    snapshot.selection.selections.forEach(item => { item.evidenceState = 'snapshot'; });
    post.mockRejectedValue(missing);
    await expect(sendSelectionPrompt(snapshot, true, undefined, sync)).rejects.toThrow();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(3);
    await expect(sendSelectionPrompt(prompt(), true, undefined, sync)).rejects.toThrow();
    expect(sync).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(5);
});

test.each([new Error('offline'), { status: 503 }])('lost response: look up receipt, never repost (%p)', async failure => {
    const request = prompt();
    post.mockRejectedValue(failure);
    status.mockResolvedValue({ ...accepted, status: 'accepted' });
    expect(await sendSelectionPrompt(request, true, undefined, jest.fn())).toEqual(accepted);
    expect(status).toHaveBeenCalledWith(request.selection?.sendId, expect.any(AbortSignal));
    expect(post).toHaveBeenCalledTimes(1);
});

test('receipt recovery uses the frozen project path without requesting it from status', async () => {
    const request = { ...prompt(), selectionProject: { name: 'demo', path: '/a' } };
    post.mockRejectedValueOnce(new Error('offline'));
    status.mockResolvedValueOnce({ ...accepted, status: 'accepted', projectName: 'demo' });
    expect(await sendSelectionPrompt(request, true, undefined, jest.fn())).toMatchObject({ projectName: 'demo', projectPath: '/a' });
    expect(post).toHaveBeenCalledTimes(1);
});

test('bad acknowledgement polls pending status and does not dispatch again', async () => {
    const request = prompt();
    post.mockResolvedValue({ ok: true, sessionId: 'session', messageId: '  ' });
    status.mockResolvedValueOnce({ status: 'pending' }).mockResolvedValueOnce({ ...accepted, status: 'accepted' });
    await expect(sendSelectionPrompt(request, false, 'session', jest.fn())).resolves.toEqual(accepted);
    expect(status).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
});

test('an unresolved receipt restores refs without recycling the old sendId after an edit', async () => {
    const request = prompt();
    post.mockRejectedValue(new Error('offline'));
    status.mockResolvedValue({ status: 'not_found' });
    jest.useFakeTimers();
    try {
        const failure = sendSelectionPrompt(request, true, undefined, jest.fn()).catch(error => error);
        for (let i = 0; i < 5; i++) {
            await act(async () => { jest.runOnlyPendingTimers(); });
        }
        expect(await failure).toBeInstanceOf(UnknownAcceptance);
        expect(post).toHaveBeenCalledTimes(1);
        const { result } = renderHook(() => useSelectionDraft({ current: null }));
        act(() => result.current.restore(request, true));
        expect(result.current.draft.uncertain).toBe(request);
        expect(result.current.draft.chips.map(c => c.selectionId)).toEqual(['A', 'B']);
        act(() => result.current.setInput(request.text + 'next'));
        expect(result.current.draft.uncertain).toBeUndefined();
        expect(freezeSelectionPrompt(result.current.draft).sendId).not.toBe(request.selection?.sendId);
    } finally {
        jest.useRealTimers();
    }
});

test('a conflicting send never resyncs, polls or retries', async () => {
    const sync = jest.fn();
    const conflict = { status: 409, body: { code: 'SEND_CONFLICT' } };
    post.mockRejectedValue(conflict);
    await expect(sendSelectionPrompt(prompt(), false, 'session', sync)).rejects.toBe(conflict);
    expect(sync).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
});

test('legacy token-only and title-only references are read-only previews', () => {
    const screen = render(<HistorySelections text="compare # Add" refs={[{ token: '# Add' }, { title: 'Old view' }]} />);
    const { container } = screen;
    expect(container.textContent).toBe('compare # Add # Old view');
    expect(container.querySelector('[title],button')).toBeNull();
    const [token, title] = container.querySelectorAll('span');
    fireEvent.mouseEnter(token);
    expect(screen.getByRole('tooltip')).toHaveClass('selection-hover-card');
    expect(screen.getByRole('tooltip')).toHaveTextContent('# Add');
    fireEvent.mouseLeave(token);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(title);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Old view');
    fireEvent.blur(title);
    expect(screen.queryByRole('tooltip')).toBeNull();
});

test('history shows snapshot metadata immediately, flips below the top edge and closes on scroll', () => {
    const screen = render(<HistorySelections text="# timeline.slice · All" refs={[{
        token: '# timeline.slice · All', title: 'timeline.slice · All', viewKey: 'timeline.slice', count: 0, evidenceState: 'snapshot',
    }]} />);
    const { container } = screen;
    const tag = screen.getByText('# Timeline slice · All');
    tag.getBoundingClientRect = () => ({ left: 0, right: 12, top: 2, bottom: 20 } as DOMRect);
    fireEvent.mouseEnter(tag);
    const card = screen.getByRole('tooltip');
    expect(tag).toHaveTextContent('# Timeline slice · All');
    expect(card).not.toHaveTextContent('timeline.slice');
    expect(card).toHaveTextContent('Timeline slice · All');
    expect(card).not.toHaveTextContent('× 0');
    expect(card).toHaveTextContent(i18n.t('insightWebAgent:selection.snapshot'));
    expect(card.style.top).toBe('28px');
    expect(card.style.left).toBe('8px');
    fireEvent.scroll(container);
    expect(screen.queryByRole('tooltip')).toBeNull();
});

function hoverRows(title: string, names: string[], selectedCount?: number): HTMLElement {
    const item: UiSelection = {
        ...selection('A'),
        module: 'timeline',
        viewKey: 'timeline.lane',
        title,
        scope: { mode: 'explicit', selectedCount },
        rows: {
            columns: [{ key: 'name', label: 'Op' }, { key: 'size' }, { key: 'stream' }, { key: 'extra' }],
            values: names.map((name, i) => [name, i, null, 'hidden']),
        },
    };
    return hoverDraft(item);
}

function hoverDraft(item: UiSelection): HTMLElement {
    const { chips, text } = appendSelections({ text: '', chips: [] }, [item], context);
    const composer = React.createRef<HTMLTextAreaElement>();
    const screen = render(<><textarea ref={composer} /><SelectionOverlay composer={composer} chips={chips} text={text} /></>);
    const [tag] = screen.container.querySelectorAll('[data-chip]');
    tag.getClientRects = () => [{ left: 0, right: 40, top: 80, bottom: 100, width: 40, height: 20 }] as unknown as DOMRectList;
    fireEvent.mouseMove(screen.getByRole('textbox'), { clientX: 10, clientY: 90 });
    return screen.getByRole('tooltip');
}

function expectMatchingHistory(draft: HTMLElement, ref: InlineRef): void {
    const expected = draft.innerHTML;
    const text = `# ${ref.title}`;
    const screen = render(<HistorySelections text={text} refs={[{ ...ref, token: text, start: 0, end: text.length }]} />);
    fireEvent.mouseLeave(screen.getByRole('textbox'));
    fireEvent.mouseEnter(screen.getByText(text, { selector: 'span:not([data-chip])' }));
    expect(screen.getByRole('tooltip').innerHTML).toBe(expected);
    expect(screen.getByRole('tooltip')).toHaveStyle({ pointerEvents: 'none' });
    expect(document.querySelector('.selection-chip-remove')).toBeNull();
}

test('whole lanes deduplicate fresh captures but keep different sources, partial ranges and snapshots', () => {
    const item = { ...selection('A'), viewKey: 'timeline.lane', evidence: { lanes: [{ laneKey: 'Stream 2', targetIndex: 0 }] } };
    item.scope = { mode: 'range', params: { wholeLane: true }, timeRange: { startNs: '0', endNs: '500' } };
    const draft = appendSelections({ text: '', chips: [] }, [item], context);
    const again = { ...item, id: 'recaptured' };
    expect(() => appendSelections(draft, [again], context)).toThrow(expect.objectContaining({ detail: 'duplicateSelection' }));
    const next = appendSelections(draft, [
        { ...again, source: selection('B').source },
        { ...item, id: 'partial', scope: { ...item.scope, params: {} } },
        { ...item, id: 'snapshot', evidenceState: 'snapshot' },
    ], context);
    expect(next.chips).toHaveLength(4);
});

test('rechecking lanes in reverse order cannot add the same selection twice', () => {
    const a = { laneKey: 'Stream 1', tid: '1', targetIndex: 0 };
    const b = { laneKey: 'Stream 2', tid: '2', targetIndex: 0 };
    const item: UiSelection = {
        ...selection('A'),
        viewKey: 'timeline.lane',
        evidence: { lanes: [a, b] },
        scope: { mode: 'range', params: { wholeLane: true }, timeRange: { startNs: '0', endNs: '500' } },
    };
    const draft = appendSelections({ text: '', chips: [] }, [item], context);
    const reversed = { ...item, id: 'second', evidence: { lanes: [b, a] } };
    expect(() => appendSelections(draft, [reversed], context)).toThrow(expect.objectContaining({ detail: 'duplicateSelection' }));
    expect(draft.chips[0].selection.evidence?.lanes).toEqual([a, b]);
    expect(reversed.evidence.lanes).toEqual([b, a]);
});

test.each(['timeline.lane', 'timeline.counter'])('whole %s identity binds lanes, merged threads and offsets to their sources', viewKey => {
    function makeItem(reverse: boolean, change?: 'lane' | 'thread'): UiSelection {
        const item = selection(reverse ? 'reverse' : 'first');
        item.viewKey = viewKey;
        const targets = ['0', '1'].map(rankId => ({ ...item.source.targets[0], projectKey: 'A', rankId }));
        item.source.targets = reverse ? targets.reverse() : targets;
        const a = reverse ? 1 : 0;
        const b = 1 - a;
        const threads = [{ pid: 'p', tid: '1', targetIndex: a }, { pid: 'p', tid: '2', targetIndex: change === 'thread' ? a : b }];
        const lanes = [{ laneKey: 'merged', targetIndex: a, threads: reverse ? threads.reverse() : threads },
            { laneKey: 'Stream 2', targetIndex: change === 'lane' ? a : b }];
        item.evidence = { lanes: reverse ? lanes.reverse() : lanes };
        const cardOffsets = targets.map(({ rankId }, targetIndex) => JSON.stringify({ targetIndex, deviceOffsetNs: rankId, hostOffsetNs: '0' }));
        item.scope = { mode: 'range', clock: 'relative', params: { wholeLane: true, mixedOffsets: true, cardOffsets } };
        if (viewKey === 'timeline.counter' && item.scope.params) item.scope.params.series = reverse ? ['write', 'read'] : ['read', 'write'];
        return item;
    }
    const first = makeItem(false);
    const draft = appendSelections({ text: '', chips: [] }, [first], context);
    const reversed = makeItem(true);
    expect(() => appendSelections(draft, [reversed], context)).toThrow(expect.objectContaining({ detail: 'duplicateSelection' }));
    const wrongOffset = makeItem(true);
    wrongOffset.scope.params = first.scope.params;
    for (const different of [wrongOffset, makeItem(true, 'lane'), makeItem(true, 'thread')]) {
        expect(appendSelections(draft, [different], context).chips).toHaveLength(2);
    }
});

test('whole lane hover exposes bounded lane labels without physical source paths', () => {
    const item = { ...selection('A'), viewKey: 'timeline.lane', title: 'Lane · Full timeline · 4 lanes' };
    item.scope = { mode: 'range', params: { wholeLane: true }, timeRange: { startNs: '0', endNs: '500' } };
    Object.assign(item.source.targets[0], { rankId: '0', deviceId: '3', sourceHint: '/data/private.db' });
    item.evidence = { lanes: [1, 2, 3, 4].map(i => ({ laneKey: `Stream ${i}`, targetIndex: 0 })) };
    const card = hoverDraft(item);
    expect(card).toHaveTextContent('Rank 0 · Device 3 · Stream 1');
    expect(card).not.toHaveTextContent(/private|Stream 4/);
    expect(card.querySelectorAll('.preview-row')).toHaveLength(3);
});

test('slice cards show display time without a count', () => {
    const item = selection('A');
    item.locators = [{ displayStartNs: '12345000', durationNs: '1893000' }];
    item.scope.timeRange = { startNs: '1700000000000000000', endNs: '1700000000001893000' };
    const card = hoverDraft(item);
    expect(card).not.toHaveTextContent(/Count:|数量|× \d/);
    expect(card).toHaveTextContent('Time range: 12.345 ms ~ 14.238 ms (1.893 ms)');
    expectMatchingHistory(card, {
        title: item.title,
        viewKey: item.viewKey,
        count: 1,
        timeRange: { startNs: '12345000', endNs: '14238000' },
    });
});

test.each([
    { viewKey: 'timeline.lane', lanes: 2, levels: false, lang: 'zhCN' },
    { viewKey: 'timeline.lane', lanes: 1, levels: true, lang: 'zhCN' },
    { viewKey: 'timeline.lane', lanes: 1, levels: true, lang: 'enUS' },
    { viewKey: 'timeline.metadata', lanes: 0, levels: false, lang: 'zhCN' },
])('range cards agree before and after sending ($lang, $viewKey, lanes=$lanes)', async ({ viewKey, lanes, levels, lang }) => {
    await i18n.changeLanguage(lang);
    try {
        const item = { ...selection('A'), viewKey };
        const depthRange = levels ? { startDepth: 0, endDepth: 3 } : undefined;
        item.scope = {
            mode: 'range',
            params: { displayStartNs: '0', displayEndNs: '2500', ...depthRange },
            timeRange: { startNs: '100', endNs: '2600' },
        };
        if (lanes) item.evidence = { lanes: Array.from({ length: lanes }, (_, i) => ({ laneKey: String(i) })) };
        const card = hoverDraft(item);
        expect(card).not.toHaveTextContent(/Count:|数量|× \d/);
        const lines = Array.from(card.children, child => child.textContent);
        if (levels) expect(lines).toContain(lang === 'zhCN' ? '层级：0–3' : 'Depth: 0–3');
        else expect(card).not.toHaveTextContent(/层级|Depth:/);
        expect(lines).toContain(lang === 'zhCN' ? '时间范围：0 μs ~ 2.5 μs（2.5 μs）' : 'Time range: 0 μs ~ 2.5 μs (2.5 μs)');
        expectMatchingHistory(card, {
            title: item.title,
            viewKey,
            count: lanes || 1,
            depthRange,
            timeRange: { startNs: '0', endNs: '2500' },
        });
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test.each([
    ['956562991', '3604732114', '956.562991 ms ~ 3604.732114 ms（2648.169123 ms）'],
    ['0', '500000000', '0 ms ~ 500 ms（500 ms）'],
    ['1234567000', '1234571000', '1.234567 s ~ 1.234571 s（4 μs）'],
    ['100', '200', '100 ns ~ 200 ns（100 ns）'],
    ['-1500', '1000000', '-1.5 μs ~ 1000 μs（1001.5 μs）'],
    ['-1500', '0', '-1.5 μs ~ 0 μs（1.5 μs）'],
    ['1234567890', '1234567890', '1.23456789 s ~ 1.23456789 s（0 s）'],
])('range endpoints use the smaller nonzero unit without losing precision: %s to %s', async (startNs, endNs, expected) => {
    await i18n.changeLanguage('zhCN');
    try {
        const item = selection('A');
        item.scope.timeRange = { startNs, endNs };
        const card = hoverDraft(item);
        expect(card).toHaveTextContent('时间范围：' + expected);
        expectMatchingHistory(card, { title: item.title, viewKey: item.viewKey, timeRange: item.scope.timeRange });
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test('time fallback preserves nanosecond precision beyond Number.MAX_SAFE_INTEGER', () => {
    const item = selection('A');
    const timeRange = { startNs: '1700000000000000001', endNs: '1700000000000000008' };
    item.scope.timeRange = timeRange;
    const card = hoverDraft(item);
    expect(card).toHaveTextContent('Time range: 1700000000.000000001 s ~ 1700000000.000000008 s (7 ns)');
    expectMatchingHistory(card, { title: item.title, viewKey: item.viewKey, count: 1, timeRange });
});

test('history matches all three draft row summaries, clipping and remaining count', () => {
    const title = 'Lane · 4';
    const draft = hoverRows(title, ['A', 'B', 'C'.repeat(90), 'D']);
    expect(draft).toHaveTextContent('+1 more…');
    expectMatchingHistory(draft, {
        title,
        viewKey: 'timeline.lane',
        count: 4,
        previewRows: ['Op: A · size: 0 · stream: —', 'Op: B · size: 1 · stream: —', 'Op: ' + 'C'.repeat(76) + '…'],
    });
});

test('history matches the clipped draft text and prefers it over rows', () => {
    const item = selection('A');
    item.evidence = { selectedText: { text: 'x'.repeat(90) } };
    const draft = hoverDraft(item);
    expectMatchingHistory(draft, {
        title: item.title, viewKey: item.viewKey, count: 1, previewText: 'x'.repeat(80) + '…', previewRows: ['ignored'],
    });
});

test('history preserves the all-filtered snapshot warning without inventing row previews', () => {
    const item = selection('A');
    item.scope = { mode: 'all_filtered', selectedCount: 7 };
    item.evidenceState = 'snapshot';
    const draft = hoverDraft(item);
    expect(draft).toHaveTextContent(i18n.t('insightWebAgent:selection.filteredSnapshot'));
    expectMatchingHistory(draft, {
        title: item.title, viewKey: item.viewKey, count: 7, scopeMode: 'all_filtered', evidenceState: 'snapshot',
    });
});

test.each([3, 5])('shows three summaries without repeating the localized title or count (%i selected)', async count => {
    await i18n.changeLanguage('zhCN');
    try {
        const title = `泳道 · ${count}`;
        const card = hoverRows(title, ['A', 'B', 'C'], count);
        expect(Array.from(card.children, child => child.textContent)).toEqual([
            title,
            'Op: A · size: 0 · stream: —',
            'Op: B · size: 1 · stream: —',
            'Op: C · size: 2 · stream: —',
            ...(count === 5 ? ['另有 2 条…'] : []),
        ]);
    } finally {
        await act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test('a five-row selection previews only three rows and reports the remainder', () => {
    const card = hoverRows('Lane', ['A'.repeat(90), 'B', 'C', 'D', 'E']);
    expect(Array.from(card.children, child => child.textContent)).toEqual([
        'Lane', 'Op: ' + 'A'.repeat(76) + '…',
        'Op: B · size: 1 · stream: —', 'Op: C · size: 2 · stream: —', '+2 more…',
    ]);
});

test('the remainder uses selectedCount even when only three rows were retained', () => {
    const card = hoverRows('Graph × 5', ['A', 'B', 'C'], 5);
    expect(card.children[1].textContent).toBe('Lane');
    expect(card.lastElementChild).toHaveTextContent('+2 more…');
});

test('a single named Timeline row adds only the missing view label', () => {
    const card = hoverRows('Graph_50', ['A'], 1);
    expect(Array.from(card.children, child => child.textContent)).toEqual([
        'Graph_50', 'Lane', 'Op: A · size: 0 · stream: —',
    ]);
});

test('the overlay keeps fractional content width through edits, scrolling and scrollbar changes', () => {
    const original = globalThis.ResizeObserver;
    const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() };
    const resize = jest.fn((_callback: ResizeObserverCallback) => observer);
    globalThis.ResizeObserver = resize;
    try {
        const { text, chips } = editor();
        const composer = React.createRef<HTMLTextAreaElement>();
        const view = (value: string): JSX.Element => <>
            <textarea ref={composer} />
            <SelectionOverlay composer={composer} text={value} chips={chips} />
        </>;
        const { container, getByRole, rerender, unmount } = render(view(text));
        const input = getByRole('textbox');
        const mirror = container.querySelector('.selection-overlay') as HTMLElement;
        Object.defineProperty(input, 'clientWidth', { value: 418 });
        const [[notify]] = resize.mock.calls;
        const report = (width: number): void => notify([{ contentRect: { width } } as ResizeObserverEntry], observer);
        expect(mirror.style.width).toBe('');
        report(418.4);
        expect(mirror.style.width).toBe('418.4px');
        input.scrollTop = 20;
        rerender(view(text + '中'));
        expect(mirror.style.transform).toBe('translate(0px,-20px)');
        expect(mirror.style.width).toBe('418.4px');
        expect(resize).toHaveBeenCalledTimes(1);
        report(412);
        fireEvent.scroll(input, { target: { scrollLeft: 2, scrollTop: 40 } });
        expect(mirror.style.transform).toBe('translate(-2px,-40px)');
        expect(mirror.style.width).toBe('412px');
        unmount();
        expect(observer.disconnect).toHaveBeenCalledTimes(1);
    } finally {
        globalThis.ResizeObserver = original;
    }
});

test('draft hover tracks chip changes without native titles or repeated renders', () => {
    const value = editor();
    value.chips[0].selection.rows = { columns: [{ key: 'duration' }], values: [[0]] };
    value.chips[1].selection.rows = { columns: [{ key: 'duration' }], values: [[1], [2], [3], [4]] };
    value.chips[1].selection.evidence = { selectedText: { text: 'selected code'.repeat(8) } };
    const composer = React.createRef<HTMLTextAreaElement>();
    const commits = jest.fn();
    const view = (text: string): JSX.Element => <>
        <textarea ref={composer} />
        <React.Profiler id="overlay" onRender={commits}>
            <SelectionOverlay composer={composer} chips={value.chips} text={text} />
        </React.Profiler>
    </>;
    const screen = render(view(value.text));
    const { container, rerender } = screen;
    const input = screen.getByRole('textbox');
    container.querySelectorAll('[data-chip]').forEach((tag, i) => {
        tag.getClientRects = () => [{ left: i * 50, right: i * 50 + 40, top: 80, bottom: 100, width: 40, height: 20 }] as unknown as DOMRectList;
    });
    const move = (clientX: number): boolean => fireEvent.mouseMove(input, { clientX, clientY: 90 });
    move(10);
    expect(container.querySelector('[title]')).toBeNull();
    const card = screen.getByRole('tooltip');
    expect(card).toHaveClass('selection-hover-card');
    expect(card).toHaveTextContent('Timeline slice');
    expect(card).not.toHaveTextContent('× 1');
    expect(card).toHaveTextContent('duration: 0');
    expect(card.style.top).toBe('72px');
    commits.mockClear();
    move(20);
    expect(commits).not.toHaveBeenCalled();
    move(60);
    expect(card.querySelector('p')?.textContent).toBe('selected code'.repeat(8).slice(0, 80) + '…');
    expect(card).not.toHaveTextContent('duration:');
    expect(card).not.toHaveTextContent('more…');
    move(45);
    expect(screen.queryByRole('tooltip')).toBeNull();
    for (const dismiss of [fireEvent.mouseLeave, fireEvent.scroll, fireEvent.blur]) {
        move(10);
        expect(screen.getByRole('tooltip')).toBeInTheDocument();
        dismiss(input);
        expect(screen.queryByRole('tooltip')).toBeNull();
    }
    move(10);
    rerender(view(value.text + '!'));
    expect(screen.queryByRole('tooltip')).toBeNull();
});

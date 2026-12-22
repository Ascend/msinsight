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
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { t } from 'i18next';
import { selectionErrorI18nKey } from '@insight/lib/selection/selection';
import type { SelectionContext } from '@insight/lib/selection/types';
import { SelectionBridge } from '../bridge/selectionBridge';
import { appendSelections, editSelectionText, refreshEvidence, type EditorValue } from '../selectionText';
import { showMessage } from '../components/feedback/showMessage';
import type { QueuedPrompt } from '../types';

interface Draft extends EditorValue {
    promptPreset?: QueuedPrompt['promptPreset'];
    history?: { entries: string[]; index: number; sessionId?: string; agent?: string };
    uncertain?: QueuedPrompt;
}

type Recovery = Array<{ prompt: QueuedPrompt; uncertain: boolean }>;
interface DraftEditor {
    draft: Draft;
    current: React.MutableRefObject<Draft>;
    bridge: SelectionBridge;
    setDraft: (next: Draft) => void;
    setInput: (text: string, replacedRange?: [number, number]) => void;
    appendText: (snippet: string) => void;
    replace: (next: Draft) => void;
    consume: () => boolean;
    undoEdit: () => boolean;
    redoEdit: () => boolean;
    canUndoSelection: boolean;
    canRedoSelection: boolean;
    recovery: Recovery;
    setRecovery: React.Dispatch<React.SetStateAction<Recovery>>;
    restore: (prompt: QueuedPrompt, uncertain: boolean) => void;
}

function remember(stack: Draft[], value: Draft): void {
    stack.push({ ...value, history: undefined });
    if (stack.length > 40) stack.shift();
}

const empty = (): Draft => ({ text: '', chips: [] });

export function reportSelectionError(error: unknown): void {
    showMessage('warning', t(selectionErrorI18nKey(error)));
}

function recoverDraft(prompt: QueuedPrompt, context: SelectionContext | undefined, uncertain: boolean): Draft {
    const { text, promptPreset, selection, selectionRevision } = prompt;
    if (!selection) return { text, chips: [], promptPreset };
    const chips = selection.attachments.map((attachment, i) => ({
        ...attachment, selection: selection.selections[i], compareRevision: selectionRevision ?? -1,
    }));
    const value = context ? refreshEvidence({ text, chips }, context) : { text, chips };
    return { ...value, promptPreset, uncertain: uncertain ? prompt : undefined };
}

export function useSelectionDraft(composer: RefObject<HTMLTextAreaElement>, agent?: string, session?: string): DraftEditor {
    const [draft, render] = useState<Draft>(empty);
    const current = useRef(draft);
    const [bridge] = useState(() => new SelectionBridge());
    const undo = useRef<Draft[]>([]);
    const redo = useRef<Draft[]>([]);
    const pendingCaret = useRef<number>();
    const [recovery, setRecovery] = useState<Recovery>([]);

    const setDraft = useCallback((next: Draft): void => {
        current.current = next;
        render(next);
    }, []);

    const replace = useCallback((next: Draft): void => {
        undo.current = [];
        redo.current = [];
        bridge.renew();
        setDraft(next);
    }, [bridge, setDraft]);

    const edit = useCallback((next: Draft): void => {
        const previous = current.current;
        if (previous.chips.length || next.chips.length || undo.current.length || redo.current.length || pendingCaret.current !== undefined) {
            remember(undo.current, previous);
        }
        redo.current = [];
        if (!next.text && previous.text) bridge.renew();
        setDraft(next);
    }, [bridge, setDraft]);

    useLayoutEffect(() => {
        const caret = pendingCaret.current;
        if (caret === undefined) return;
        pendingCaret.current = undefined;
        composer.current?.focus();
        composer.current?.setSelectionRange(caret, caret);
    }, [composer, draft]);

    useLayoutEffect(() => {
        bridge.renew();
        const hadEdits = undo.current.length || redo.current.length;
        undo.current = [];
        redo.current = [];
        const { history } = current.current;
        if (hadEdits || (history && (history.sessionId !== session || history.agent !== agent))) {
            setDraft({ ...current.current, history: undefined });
        }
    }, [agent, session, bridge, setDraft]);

    useEffect(() => bridge.connect({
        insert(items, context) {
            const value = current.current;
            const next = appendSelections(value, items, context);
            pendingCaret.current = next.text.length;
            edit({ ...next, promptPreset: value.promptPreset });
        },
        update(context) {
            const refresh = (value: Draft): Draft => {
                const next = refreshEvidence(value, context);
                return next === value ? value : { ...value, chips: next.chips };
            };
            undo.current = undo.current.map(refresh);
            redo.current = redo.current.map(refresh);
            const next = refresh(current.current);
            if (next !== current.current) setDraft(next);
        },
        error: reportSelectionError,
    }), [bridge, edit, setDraft]);

    const appendText = useCallback((snippet: string): void => {
        const value = current.current;
        const separator = value.text && !/\s$/.test(value.text) && !/^\s/.test(snippet) ? '\n' : '';
        const text = value.text + separator + snippet;
        pendingCaret.current = text.length;
        edit({ ...editSelectionText(value, text, text.length), promptPreset: value.promptPreset });
    }, [edit]);

    function setInput(text: string, replacedRange?: [number, number]): void {
        const previous = current.current;
        const browsing = previous.history && previous.history.sessionId === session && previous.history.agent === agent;
        const cursor = composer.current?.value === text ? composer.current.selectionStart : undefined;
        const next = browsing ? { text, chips: [] } : editSelectionText(previous, text, cursor, replacedRange);
        edit({ text: next.text, chips: next.chips, promptPreset: next.text.trim() && !browsing ? previous.promptPreset : undefined });
    }

    function replay(from: Draft[], to: Draft[]): boolean {
        const value = from.pop();
        if (!value) return false;
        remember(to, current.current);
        pendingCaret.current = value.text.length;
        setDraft(value);
        return true;
    }

    // Clear synchronously before any state fetch or queue mutation. A second click
    // with the previous render's closure cannot consume the same draft again.
    function consume(): boolean {
        if (draft !== current.current) return false;
        replace(empty());
        return true;
    }

    const restore = useCallback((prompt: QueuedPrompt, uncertain: boolean): void => {
        replace(recoverDraft(prompt, bridge.context, uncertain));
        pendingCaret.current = prompt.text.length;
    }, [bridge, replace]);

    return {
        draft,
        current,
        bridge,
        setDraft,
        setInput,
        appendText,
        replace,
        consume,
        recovery,
        setRecovery,
        restore,
        undoEdit: () => replay(undo.current, redo.current),
        redoEdit: () => replay(redo.current, undo.current),
        canUndoSelection: undo.current.length > 0,
        canRedoSelection: redo.current.length > 0,
    };
}

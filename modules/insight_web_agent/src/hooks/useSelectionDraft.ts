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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { t } from 'i18next';
import { selectionErrorI18nKey } from '@insight/lib/selection/selection';
import type { SelectionContext } from '@insight/lib/selection/types';
import { SelectionBridge } from '../bridge/selectionBridge';
import { appendSelections, editSelectionText, refreshEvidence, type EditorValue } from '../selectionText';
import { showMessage } from '../components/feedback/showMessage';
import type { QueuedPrompt, WelcomeGuide } from '../types';

interface Draft extends EditorValue {
    guide?: WelcomeGuide;
    promptPreset?: QueuedPrompt['promptPreset'];
    history?: { entries: string[]; index: number; sessionId?: string; agent?: string };
    uncertain?: QueuedPrompt;
}

interface Composition {
    base: Draft;
    initialText: string;
    range?: [number, number];
    phase: 'active' | 'ending';
    text: string;
    timer?: number;
}

interface FallbackCommit {
    committed: Draft;
    base: Draft;
    initialText: string;
    range?: [number, number];
    undo: Draft[];
    redo: Draft[];
}

type Recovery = Array<{ prompt: QueuedPrompt; uncertain: boolean }>;
interface DraftEditor {
    draft: Draft;
    preview?: EditorValue;
    composition: {
        begin: (range?: [number, number]) => void;
        update: (text: string, allowLate?: boolean) => boolean;
        end: (text: string) => void;
        flush: (force?: boolean) => void;
        cancel: () => void;
        blur: () => void;
        isActive: () => boolean;
        hasPending: () => boolean;
    };
    current: React.MutableRefObject<Draft>;
    bridge: SelectionBridge;
    setDraft: (next: Draft) => void;
    setInput: (text: string, replacedRange?: [number, number]) => void;
    appendText: (snippet: string) => void;
    setGuide: (guide?: WelcomeGuide, preset?: Draft['promptPreset']) => void;
    replace: (next: Draft) => void;
    consume: (expected?: Draft) => boolean;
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
    const { guide, promptPreset, selection, selectionRevision } = prompt;
    const text = guide?.draftText ?? prompt.text;
    if (!selection) return { text, chips: [], promptPreset, guide };
    // The knowledge-base prefix exists only in the outgoing message.
    const offset = prompt.text.length - text.length;
    const chips = selection.attachments.map((attachment, i) => ({
        ...attachment, start: attachment.start - offset, end: attachment.end - offset,
        selection: selection.selections[i], compareRevision: selectionRevision ?? -1,
    }));
    const value = context ? refreshEvidence({ text, chips }, context) : { text, chips };
    return { ...value, promptPreset, guide, uncertain: uncertain ? prompt : undefined };
}

export function useSelectionDraft(composer: RefObject<HTMLTextAreaElement>, agent?: string, session?: string): DraftEditor {
    const [draft, render] = useState<Draft>(empty);
    const current = useRef(draft);
    const [bridge] = useState(() => new SelectionBridge());
    const undo = useRef<Draft[]>([]);
    const redo = useRef<Draft[]>([]);
    const pendingCaret = useRef<number>();
    const [recovery, setRecovery] = useState<Recovery>([]);
    const compositionRef = useRef<Composition>();
    const fallbackCommitRef = useRef<FallbackCommit>();
    const staleFallbackRef = useRef(false);
    const [preview, setPreview] = useState<EditorValue>();

    const cancelComposition = useCallback((): void => {
        if (!compositionRef.current) return;
        window.clearTimeout(compositionRef.current.timer);
        compositionRef.current = undefined;
        setPreview(undefined);
    }, []);

    const discardFallback = useCallback((): void => {
        if (!fallbackCommitRef.current) return;
        staleFallbackRef.current = true;
        fallbackCommitRef.current = undefined;
    }, []);

    const setDraft = useCallback((next: Draft): void => {
        discardFallback();
        cancelComposition();
        current.current = next;
        render(next);
    }, [cancelComposition, discardFallback]);

    const replace = useCallback((next: Draft): void => {
        undo.current = [];
        redo.current = [];
        bridge.renew();
        setDraft(next);
    }, [bridge, setDraft]);

    const edit = useCallback((next: Draft): void => {
        const previous = current.current;
        if (previous.guide || next.guide || previous.chips.length || next.chips.length || undo.current.length || redo.current.length || pendingCaret.current !== undefined) {
            remember(undo.current, previous);
        }
        redo.current = [];
        if (!next.text && previous.text) bridge.renew();
        setDraft(next);
    }, [bridge, setDraft]);

    const inputValue = useCallback((base: Draft, text: string, range?: [number, number]): Draft => {
        const browsing = base.history && base.history.sessionId === session && base.history.agent === agent;
        const cursor = composer.current?.value === text ? composer.current.selectionStart : undefined;
        const next = browsing ? { text, chips: [] } : editSelectionText(base, text, cursor, range);
        return {
            text: next.text, chips: next.chips, guide: browsing ? undefined : base.guide,
            promptPreset: !browsing && (base.guide || next.text.trim()) ? base.promptPreset : undefined,
        };
    }, [agent, session, composer]);

    const composition = useMemo<DraftEditor['composition']>(() => {
        function flush(force = false, fromTimer = false): void {
            const pending = compositionRef.current;
            if (!pending || (pending.phase === 'active' && !force)) return;
            const { text, base, initialText, range } = pending;
            if (text === initialText) {
                cancelComposition();
                return;
            }
            const next = inputValue(base, text, range);
            // Only a timer commit can still be replaced or cancelled by a late WebKit event.
            const fallback = fromTimer
                ? { committed: next, base, initialText, range, undo: [...undo.current], redo: [...redo.current] }
                : undefined;
            edit(next);
            if (fallback) fallbackCommitRef.current = fallback;
        }

        return {
            begin(range) {
                flush();
                fallbackCommitRef.current = undefined;
                staleFallbackRef.current = false;
                const base = current.current;
                const initialText = base.history?.entries[base.history.index] ?? base.text;
                compositionRef.current = { base, initialText, range, phase: 'active', text: initialText };
            },
            update(text, allowLate = false) {
                const pending = compositionRef.current;
                if (pending) {
                    pending.text = text;
                    if (pending.phase === 'ending') flush();
                    else setPreview(text === pending.initialText ? undefined : inputValue(pending.base, text, pending.range));
                    return true;
                }
                if (!allowLate) return false;
                if (staleFallbackRef.current) {
                    // The browser already changed the textarea, but ignoring this event won't trigger a render.
                    staleFallbackRef.current = false;
                    const expected = current.current.history?.entries[current.current.history.index] ?? current.current.text;
                    if (composer.current && composer.current.value !== expected) composer.current.value = expected;
                    return true;
                }
                const fallback = fallbackCommitRef.current;
                if (fallback?.committed !== current.current) return false;
                fallbackCommitRef.current = undefined;
                if (text === fallback.initialText) {
                    undo.current = fallback.undo;
                    redo.current = fallback.redo;
                    setDraft(fallback.base);
                } else {
                    redo.current = [];
                    setDraft(inputValue(fallback.base, text, fallback.range));
                }
                return true;
            },
            end(text) {
                const pending = compositionRef.current;
                if (pending?.phase !== 'active') return;
                pending.phase = 'ending';
                pending.text = text;
                // WebKit may still deliver insertFromComposition; Chromium may already be done.
                pending.timer = window.setTimeout(() => flush(false, true), 0);
            },
            flush,
            cancel: cancelComposition,
            blur() {
                if (compositionRef.current?.phase === 'active') cancelComposition();
                else flush();
            },
            isActive: () => compositionRef.current?.phase === 'active',
            hasPending: () => compositionRef.current !== undefined,
        };
    }, [cancelComposition, composer, edit, inputValue, setDraft]);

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
        return () => {
            discardFallback();
            cancelComposition();
        };
    }, [agent, session, bridge, setDraft, cancelComposition, discardFallback]);

    useEffect(() => bridge.connect({
        insert(items, context) {
            const value = current.current;
            const next = appendSelections(value, items, context);
            pendingCaret.current = next.text.length;
            edit({ ...next, guide: value.guide, promptPreset: value.promptPreset });
        },
        update(context) {
            const refresh = (value: Draft): Draft => {
                const next = refreshEvidence(value, context);
                return next === value ? value : { ...value, chips: next.chips };
            };
            undo.current = undo.current.map(refresh);
            redo.current = redo.current.map(refresh);
            const next = refresh(current.current);
            const fallback = fallbackCommitRef.current;
            if (fallback) {
                fallback.committed = next;
                fallback.base = refresh(fallback.base);
                fallback.undo = fallback.undo.map(refresh);
                fallback.redo = fallback.redo.map(refresh);
            }
            if (compositionRef.current) {
                compositionRef.current.base = next;
                setPreview(value => value && refreshEvidence(value, context));
            }
            if (next !== current.current) {
                current.current = next;
                render(next);
            }
        },
        error: reportSelectionError,
    }), [bridge, edit]);

    const appendText = useCallback((snippet: string): void => {
        composition.flush();
        const value = current.current;
        const separator = value.text && !/\s$/.test(value.text) && !/^\s/.test(snippet) ? '\n' : '';
        const text = value.text + separator + snippet;
        pendingCaret.current = text.length;
        edit({ ...editSelectionText(value, text, text.length), guide: value.guide, promptPreset: value.promptPreset });
    }, [composition, edit]);

    function setInput(text: string, replacedRange?: [number, number]): void {
        composition.flush();
        edit(inputValue(current.current, text, replacedRange));
    }

    function replay(forward: boolean): boolean {
        if (!forward && compositionRef.current?.phase === 'active') {
            const hadPreview = compositionRef.current.text !== compositionRef.current.initialText;
            cancelComposition();
            if (hadPreview) return true;
        } else {
            composition.blur();
        }
        const value = (forward ? redo : undo).current.pop();
        if (!value) return false;
        remember((forward ? undo : redo).current, current.current);
        pendingCaret.current = value.text.length;
        setDraft(value);
        return true;
    }

    // Clear synchronously before any state fetch or queue mutation. A second click
    // with the previous render's closure cannot consume the same draft again.
    function consume(expected = draft): boolean {
        if (composition.hasPending() || expected !== current.current) return false;
        replace(empty());
        return true;
    }

    const restore = useCallback((prompt: QueuedPrompt, uncertain: boolean): void => {
        replace(recoverDraft(prompt, bridge.context, uncertain));
        pendingCaret.current = current.current.text.length;
    }, [bridge, replace]);

    return {
        draft,
        preview,
        composition,
        current,
        bridge,
        setDraft,
        setInput,
        appendText,
        setGuide(guide, promptPreset) {
            composition.flush();
            const { text, chips, guide: previous, history } = current.current;
            pendingCaret.current = guide ? text.length : composer.current?.selectionEnd ?? text.length;
            if (guide && !history && guide.title === previous?.title && guide.prompt === previous.prompt &&
                promptPreset === current.current.promptPreset) {
                setDraft({ ...current.current });
                return;
            }
            edit({ text, chips, guide, promptPreset });
        },
        replace,
        consume,
        recovery,
        setRecovery,
        restore,
        undoEdit: () => replay(false),
        redoEdit: () => replay(true),
        canUndoSelection: undo.current.length > 0,
        canRedoSelection: redo.current.length > 0,
    };
}

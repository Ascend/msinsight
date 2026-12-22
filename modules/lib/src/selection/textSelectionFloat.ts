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
import { createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { message } from 'antd';
import { t } from 'i18next';
import { emitSelectionItems, getSelectionSession, subscribeSelectionContext } from './channel';
import { buildSelection, SelectionError, selectionErrorI18nKey, selectionTitle } from './selection';
import { SelectionFloatBar, type SelectionAnchor } from './SelectionFloatBar';
import { allowedTextRange, isTerm } from './termFilter';
import type { UiSelection } from './types';

const MAX_TERM_TITLE_LENGTH = 60;

type TextOptions = { root: HTMLElement } & ({ sourceModule: string } | { onSelectText: (text: string) => void });

function selectionAnchor(range: Range, root: HTMLElement): SelectionAnchor {
    const { left, right, top, bottom } = range.getBoundingClientRect?.() ?? root.getBoundingClientRect();
    const rects = Array.from(range.getClientRects?.() ?? []).filter(rect => rect.width > 0 && rect.height > 0 &&
        [rect.left, rect.right, rect.top, rect.bottom, rect.width, rect.height].every(Number.isFinite));
    if (!rects.length) return { left, right, top, bottom };

    // Inline spans on the same line can have different font sizes and vertical bounds.
    const lineLeft = (base: DOMRect): number => {
        const center = (base.top + base.bottom) / 2;
        return rects.reduce((min, rect) => rect.top <= center && center <= rect.bottom ? Math.min(min, rect.left) : min, base.left);
    };
    return { left, right, top, bottom, firstLeft: lineLeft(rects[0]), lastLeft: lineLeft(rects[rects.length - 1]) };
}

export function termSelection(sourceModule: string, text: string): UiSelection {
    const label = selectionTitle(text);
    const title = label.length > MAX_TERM_TITLE_LENGTH
        ? label.slice(0, MAX_TERM_TITLE_LENGTH).replace(/[\ud800-\udbff]$/, '').trimEnd() + '...'
        : label;
    return buildSelection({
        module: 'ui',
        viewKey: 'ui.term',
        evidenceState: 'snapshot',
        title,
        source: { dataFormat: 'unknown', parseState: 'unknown', targets: [] },
        scope: { mode: 'view_only', params: { sourceModule } },
        evidence: { selectedText: { text } },
    });
}

export function useTermSelectionFloat(sourceModule: string): void {
    useEffect(() => attachTextSelectionFloat({ root: document.body, sourceModule }), [sourceModule]);
}

export function attachTextSelectionFloat(options: TextOptions): () => void {
    const { root } = options;
    const doc = root.ownerDocument;
    let popup: Root | undefined;
    let startedInRoot = false;
    let previous: Range | undefined;
    const hide = (): void => popup?.render(null);
    const unsubscribe = 'sourceModule' in options ? subscribeSelectionContext(hide) : undefined;
    const start = (event: MouseEvent): void => {
        if (event.target instanceof Element && event.target.closest('.insight-selection-popup')) {
            startedInRoot = false;
            previous = undefined;
            return;
        }
        startedInRoot = event.button === 0;
        const selection = doc.getSelection();
        previous = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
        if (event.button === 2) hide();
    };
    const show = (event: MouseEvent): void => {
        const started = startedInRoot;
        startedInRoot = false;
        if (!started || event.button !== 0 || event.defaultPrevented ||
            (event.target instanceof Element && event.target.closest('.insight-selection-popup'))) return;
        hide();
        const selection = doc.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (!root.contains(range.commonAncestorContainer)) return;
        if (previous && previous.startContainer === range.startContainer && previous.startOffset === range.startOffset &&
            previous.endContainer === range.endContainer && previous.endOffset === range.endOffset) return;
        const text = selection.toString();
        const bot = 'onSelectText' in options;
        if (bot ? !text.trim() || !allowedTextRange(range, true) : !isTerm(text, range)) return;
        const session = getSelectionSession();
        const anchor = selectionAnchor(range, root);
        const onInsert = (): void => {
            try {
                if (!root.contains(range.commonAncestorContainer) || doc.getSelection()?.toString() !== text) throw new SelectionError('changed');
                if ('onSelectText' in options) options.onSelectText(text);
                else emitSelectionItems([termSelection(options.sourceModule, text)], session);
            } catch (error) {
                message.warning(t(selectionErrorI18nKey(error)));
            }
        };
        popup ??= createRoot(doc.createElement('div'));
        popup.render(createElement(SelectionFloatBar, { mode: 'term', rawText: text, append: bot, anchor, onInsert, onClose: hide }));
    };
    const clear = (): void => { if (doc.getSelection()?.isCollapsed) hide(); };
    const link = (event: MouseEvent): void => { if (event.target instanceof Element && event.target.closest('a')) hide(); };
    root.addEventListener('mousedown', start, true);
    doc.addEventListener('mouseup', show);
    root.addEventListener('click', link, true);
    doc.addEventListener('selectionchange', clear);
    return () => {
        unsubscribe?.();
        if (popup) queueMicrotask(() => popup?.unmount());
        root.removeEventListener('mousedown', start, true);
        doc.removeEventListener('mouseup', show);
        root.removeEventListener('click', link, true);
        doc.removeEventListener('selectionchange', clear);
    };
}

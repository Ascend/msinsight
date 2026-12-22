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
import React, { Fragment, useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { displaySelectionTitle, inlinePreview, moduleLabel, selectionCount, viewLabel } from '@insight/lib/selection';
import { historyRanges, type ComposerChip, type InlineRef } from '../selectionText';

const MAX_PREVIEW_ROWS = 3;

function displayState(ref: InlineRef): string | undefined {
    return ref.viewKey === 'ui.term' ? undefined : ref.evidenceState;
}

function unitOf(value: bigint): number {
    const digits = (value < 0n ? -value : value).toString().length;
    return Math.min(3, Math.floor((digits - 1) / 3));
}

function formatNs(value: bigint, unit: number): string {
    const raw = (value < 0n ? -value : value).toString();
    const digits = raw.padStart(unit * 3 + 1, '0');
    const split = digits.length - unit * 3;
    const fraction = digits.slice(split).replace(/0+$/, '');
    const number = digits.slice(0, split) + (fraction ? '.' + fraction : '');
    return `${value < 0n ? '-' : ''}${number} ${['ns', 'μs', 'ms', 's'][unit]}`;
}

function formatRange(range: InlineRef['timeRange']): { start: string; end: string; duration: string } | undefined {
    if (!range || ![range.startNs, range.endNs].every(n => typeof n === 'string' && /^-?\d{1,20}$/.test(n))) return;
    const start = BigInt(range.startNs);
    const end = BigInt(range.endNs);
    if (end < start) return;
    const duration = end - start;
    const endpointUnit = start === 0n
        ? unitOf(end)
        : end === 0n ? unitOf(start) : Math.min(unitOf(start), unitOf(end));
    const durationUnit = duration === 0n ? endpointUnit : Math.min(endpointUnit, unitOf(duration));
    return {
        start: formatNs(start, endpointUnit),
        end: formatNs(end, endpointUnit),
        duration: formatNs(duration, durationUnit),
    };
}

function previewText(text: string): string {
    return text.length > 80 ? text.slice(0, 80) + '…' : text;
}

const Tag = styled.span`
    border-radius: 4px;
    color: ${props => props.theme.primaryColor};
    background: color-mix(in srgb, currentColor 12%, transparent);
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
    &[data-state="snapshot"] {
        color: ${props => props.theme.textColorSecondary};
        background: #8882;
        text-decoration: underline dotted;
    }
`;

const Card = styled.div`
    position: fixed; z-index: 10001; pointer-events: none;
    box-sizing: border-box; width: max-content; max-width: min(340px, 100vw - 16px);
    max-height: calc(100vh - 16px); overflow: hidden; overflow-wrap: anywhere;
    padding: 9px 12px; border: 1px solid #8884; border-radius: 8px;
    background: ${p => p.theme.mode === 'dark' ? '#292d35' : '#fff'};
    color: ${p => p.theme.mode === 'dark' ? '#eef0f5' : '#242730'};
    box-shadow: 0 4px 16px #0002; font-size: 12px; line-height: 18px;
    strong, p { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; margin: 0; }
    .preview-row { display: block; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    div { opacity: .75; }
`;

type Item = InlineRef | ComposerChip;

function useHoverCard(): { show: (item: Item, rect: DOMRect) => void; hide: () => void; card: React.ReactPortal | null } {
    const { t } = useTranslation('insightWebAgent');
    const card = useRef<HTMLDivElement>(null);
    const [hover, setHover] = useState<{ item: Item; rect: DOMRect }>();
    const active = useRef<typeof hover>();
    const show = useCallback((item: Item, rect: DOMRect) => {
        const current = active.current;
        if (current?.item === item && current.rect.top === rect.top && current.rect.right === rect.right) return;
        active.current = { item, rect };
        setHover(active.current);
    }, []);
    const hide = useCallback(() => {
        if (!active.current) return;
        active.current = undefined;
        setHover(undefined);
    }, []);

    useLayoutEffect(() => {
        if (!hover || !card.current) return;
        const { rect } = hover;
        const { offsetWidth: width, offsetHeight: height, style } = card.current;
        const top = rect.top >= height + 16 ? rect.top - height - 8 : rect.bottom + 8;
        style.left = `${Math.max(8, Math.min((rect.left + rect.right - width) / 2, window.innerWidth - width - 8))}px`;
        style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
        window.addEventListener('scroll', hide, true);
        window.addEventListener('resize', hide);
        window.addEventListener('blur', hide);
        return () => {
            window.removeEventListener('scroll', hide, true);
            window.removeEventListener('resize', hide);
            window.removeEventListener('blur', hide);
        };
    }, [hover, hide]);

    if (!hover) return { show, hide, card: null };
    const { item } = hover;
    const draft = 'selection' in item ? item.selection : undefined;
    const ref: InlineRef = draft ?? item;
    const preview = draft ? inlinePreview(draft) : ref;
    const count = draft ? selectionCount(draft) : ref.count;
    const title = displaySelectionTitle([ref.title, item.token].find(Boolean) ?? '');
    const term = ref.viewKey === 'ui.term';
    const timeline = ref.module === 'timeline' || ref.viewKey?.startsWith('timeline.');
    const label = ref.viewKey ? viewLabel(ref.viewKey) : '';
    const hasCount = count !== undefined && (title.endsWith(`· ${count}`) || title.endsWith(`× ${count}`));
    const showCount = count !== undefined && count > 1 && !hasCount && !timeline;
    const subtitle = term
        ? label
        : [!title.startsWith(label) && label, showCount && `× ${count}`].filter(Boolean).join(' ');
    const source = term ? moduleLabel(preview.sourceModule ?? '') : '';
    const time = timeline ? formatRange(preview.timeRange) : undefined;
    const { depthRange, previewText: selectedText, scopeMode } = preview;
    const previewRows = !selectedText && preview.previewRows ? preview.previewRows.slice(0, MAX_PREVIEW_ROWS) : [];
    const total = count ?? previewRows.length;
    const rest = previewRows.length ? total - previewRows.length : 0;
    return {
        show,
        hide,
        card: createPortal(<Card className="selection-hover-card" role="tooltip" ref={card}>
            <strong>{title}</strong>
            {subtitle && <div>{subtitle}</div>}
            {source && <div>{t('selection.source', { source })}</div>}
            {timeline && depthRange && <div>{t('selection.depthRange', depthRange)}</div>}
            {time && <div>{t('selection.timeRange', time)}</div>}
            {selectedText && !term && <p>{previewText(selectedText)}</p>}
            {previewRows.map((row, index) => <span key={index} className="preview-row">{previewText(row)}</span>)}
            {rest > 0 && <div>{t('selection.moreItems', { count: rest })}</div>}
            {displayState(ref) === 'snapshot' && <div>{t(scopeMode === 'all_filtered' ? 'selection.filteredSnapshot' : 'selection.snapshot')}</div>}
        </Card>, document.body),
    };
}

export function HistorySelections({ text, refs, offset = 0 }: {
    text: string; refs: InlineRef[]; offset?: number;
}): JSX.Element {
    const { show, hide, card } = useHoverCard();
    const { ranges, extra } = historyRanges(text, refs);
    let cursor = offset;
    const tag = (ref: InlineRef, label: string): JSX.Element => <Tag data-state={displayState(ref)} tabIndex={0}
        onMouseEnter={e => show(ref, e.currentTarget.getBoundingClientRect())} onMouseLeave={hide}
        onFocus={e => show(ref, e.currentTarget.getBoundingClientRect())} onBlur={hide}>{displaySelectionTitle(label)}</Tag>;
    return <>
        {ranges.map(({ ref, start, end }) => {
            if (start < cursor) return null;
            const prefix = text.slice(cursor, start);
            cursor = end;
            return <Fragment key={start}>{prefix}{tag(ref, text.slice(start, end))}</Fragment>;
        })}
        {text.slice(cursor)}
        {extra.map((ref, i) => <Fragment key={i}> {tag(ref, ref.token?.length ? ref.token : `# ${ref.title}`)}</Fragment>)}
        {card}
    </>;
}

// The textarea remains the only input. Mirror its text metrics without padding
// inside the tags, so browser selection, wrapping, IME and UTF-16 offsets agree.
export function SelectionOverlay({ text, chips, composer }: {
    text: string; chips: ComposerChip[]; composer: RefObject<HTMLTextAreaElement>;
}): JSX.Element {
    const layer = useRef<HTMLDivElement>(null);
    const { show, hide, card } = useHoverCard();
    const syncScroll = useCallback(() => {
        const editor = composer.current;
        const mirror = layer.current;
        if (editor && mirror) mirror.style.transform = `translate(${-editor.scrollLeft}px,${-editor.scrollTop}px)`;
    }, [composer]);

    useLayoutEffect(() => {
        const editor = composer.current;
        const mirror = layer.current;
        if (!editor || !mirror) return;
        const syncWidth = (entries: ResizeObserverEntry[]): void => {
            // Keep subpixel wrapping in sync and exclude the textarea's scrollbar.
            const width = entries[entries.length - 1]?.contentRect.width;
            if (width > 0) mirror.style.width = `${width}px`;
            syncScroll();
        };
        const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncWidth);
        resize?.observe(editor);
        editor.addEventListener('scroll', syncScroll);
        return () => {
            resize?.disconnect();
            editor.removeEventListener('scroll', syncScroll);
        };
    }, [composer, syncScroll]);

    useLayoutEffect(() => {
        hide();
        syncScroll();
        const editor = composer.current;
        const mirror = layer.current;
        if (!editor || !mirror) return;
        const tags = mirror.querySelectorAll('[data-chip]');
        const hover = (event: MouseEvent): void => {
            for (let i = 0; i < tags.length; i++) {
                const rect = Array.from(tags[i].getClientRects()).find(r => r.width > 0 && r.height > 0 &&
                    event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom);
                if (!rect) continue;
                const bounds = editor.getBoundingClientRect();
                if (!bounds.height || (rect.bottom > bounds.top && rect.top < bounds.bottom &&
                    rect.right > bounds.left && rect.left < bounds.right)) return show(chips[i], rect);
                break;
            }
            hide();
        };
        editor.addEventListener('mousemove', hover);
        editor.addEventListener('mouseleave', hide);
        editor.addEventListener('blur', hide);
        return () => {
            editor.removeEventListener('mousemove', hover);
            editor.removeEventListener('mouseleave', hide);
            editor.removeEventListener('blur', hide);
        };
    }, [composer, text, chips, show, hide, syncScroll]);

    let cursor = 0;
    return <div ref={layer} className="selection-overlay" aria-hidden="true">
        {chips.map(({ selection, start, end, token }) => {
            const prefix = text.slice(cursor, start);
            cursor = end;
            return <Fragment key={selection.id}>{prefix}<Tag data-chip={selection.id} data-state={displayState(selection)}>{token}</Tag></Fragment>;
        })}
        {text.slice(cursor)}
        {card}
    </div>;
}

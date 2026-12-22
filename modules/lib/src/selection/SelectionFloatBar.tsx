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
import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { t } from 'i18next';
import InsightBotLogo from '../icon/img/logo_insight.svg';
import { CopyOutlinedIcon } from '../icon/Icon';
import { copyToClipboard } from '../utils/Common';
import './selection.css';

export interface SelectionAnchor extends Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> {
    firstLeft?: number;
    lastLeft?: number;
}

interface DragState {
    pointerId: number;
    target: HTMLSpanElement;
    startX: number;
    startY: number;
    left: number;
    top: number;
    width: number;
    height: number;
    captured: boolean;
}

interface FloatProps {
    mode: 'term';
    rawText: string;
    append?: boolean;
    anchor: SelectionAnchor;
    onInsert: () => void;
    onClose: () => void;
}

const MARGIN = 8;
const GAP = 8;

function fitPosition(position: number, freeSpace: number): number {
    const margin = Math.max(0, Math.min(MARGIN, Math.floor(freeSpace / 2)));
    return margin < MARGIN ? margin : Math.max(margin, Math.min(position, freeSpace - margin));
}

function viewportWidth(): number {
    return document.documentElement.clientWidth || window.innerWidth;
}

function viewportHeight(): number {
    return document.documentElement.clientHeight || window.innerHeight;
}

function barRect(node: HTMLElement): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> {
    const { left, top, width, height } = node.getBoundingClientRect();
    return { left, top, width: Math.ceil(width), height: Math.ceil(height) };
}

function positionBar(node: HTMLElement, left: number, top: number, width: number, height: number): void {
    node.style.left = `${fitPosition(left, viewportWidth() - width)}px`;
    node.style.top = `${fitPosition(top, viewportHeight() - height)}px`;
}

function tryCapture(target: HTMLSpanElement, pointerId: number): boolean {
    if (!target.setPointerCapture) return false;
    try {
        target.setPointerCapture(pointerId);
        return target.hasPointerCapture?.(pointerId) ?? true;
    } catch {
        return false;
    }
}

export function SelectionFloatBar(props: FloatProps): JSX.Element {
    const { anchor, onClose, onInsert } = props;
    const bar = useRef<HTMLDivElement>(null);
    const dragRef = useRef<DragState | null>(null);
    // Keep the fallback listener identities stable across renders and cleanup.
    const { moveDrag, finishDrag } = useMemo(() => {
        function finishDrag(event?: PointerEvent): void {
            const drag = dragRef.current;
            if (!drag || (event && event.pointerId !== drag.pointerId)) return;
            dragRef.current = null;
            const { target, pointerId } = drag;
            target.classList.remove('is-dragging');
            if (drag.captured) {
                if (target.hasPointerCapture?.(pointerId) ?? true) target.releasePointerCapture?.(pointerId);
            } else {
                window.removeEventListener('pointermove', moveDrag, true);
                window.removeEventListener('pointerup', finishDrag, true);
                window.removeEventListener('pointercancel', finishDrag, true);
            }
        }

        function moveDrag(event: PointerEvent): void {
            const drag = dragRef.current;
            const node = bar.current;
            if (!drag || !node || event.pointerId !== drag.pointerId) return;
            if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) return finishDrag();
            const left = drag.left + event.clientX - drag.startX;
            const top = drag.top + event.clientY - drag.startY;
            positionBar(node, left, top, drag.width, drag.height);
        }
        return { moveDrag, finishDrag };
    }, []);

    const startDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
        const node = bar.current;
        if (!node || event.button !== 0 || !event.isPrimary || dragRef.current) return;
        event.preventDefault();
        const { currentTarget: target, pointerId, clientX: startX, clientY: startY } = event;
        const { left, top, width, height } = barRect(node);
        const captured = tryCapture(target, pointerId);
        dragRef.current = { pointerId, target, startX, startY, left, top, width, height, captured };
        target.classList.add('is-dragging');
        if (!captured) {
            window.addEventListener('pointermove', moveDrag, true);
            window.addEventListener('pointerup', finishDrag, true);
            window.addEventListener('pointercancel', finishDrag, true);
        }
    };
    const endCapture = (event: React.PointerEvent): void => {
        if (dragRef.current?.captured) finishDrag(event.nativeEvent);
    };

    useLayoutEffect(() => {
        finishDrag();
        const node = bar.current;
        if (!node) return;
        const available = Math.max(0, viewportWidth() - MARGIN * 2);
        node.dataset.layout = 'normal';
        node.style.width = '';
        node.style.maxWidth = 'none';
        if (node.getBoundingClientRect().width > available) {
            node.dataset.layout = 'compact';
            if (node.getBoundingClientRect().width > available) node.dataset.layout = 'overflow';
        }
        node.style.maxWidth = `${available}px`;
        node.style.width = node.dataset.layout === 'overflow' ? `${available}px` : '';
        const { width, height } = barRect(node);
        const above = anchor.top;
        const below = viewportHeight() - anchor.bottom;
        const required = height + GAP + MARGIN;
        const placeAbove = above >= required || (below < required && above >= below);
        const preferredLeft = (placeAbove ? anchor.firstLeft : anchor.lastLeft) ?? anchor.left;
        const preferredTop = placeAbove ? anchor.top - height - GAP : anchor.bottom + GAP;
        positionBar(node, preferredLeft, preferredTop, width, height);
    }, [anchor, finishDrag]);

    useLayoutEffect(() => {
        const close = (): void => {
            finishDrag();
            onClose();
        };
        const outside = (event: MouseEvent): void => {
            if (event.button === 2 || !bar.current?.contains(event.target as Node)) close();
        };
        const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') close(); };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('contextmenu', close, true);
        document.addEventListener('keydown', escape, true);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        window.addEventListener('blur', close);
        return () => {
            finishDrag();
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('contextmenu', close, true);
            document.removeEventListener('keydown', escape, true);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('blur', close);
        };
    }, [finishDrag, onClose]);

    return createPortal(<div className="insight-selection-popup" ref={bar}
        onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}>
        <span className="insight-selection-drag-handle" aria-hidden="true" onPointerDown={startDrag}
            onPointerMove={event => { if (dragRef.current?.captured) moveDrag(event.nativeEvent); }}
            onPointerUp={endCapture} onPointerCancel={endCapture} onLostPointerCapture={endCapture} />
        <button type="button" className="insight-insert-selection"
            title={props.append ? t('lib:selection.append') : undefined}
            onClick={() => { onClose(); onInsert(); }}>
            <img width={16} height={16} src={InsightBotLogo} alt="" draggable={false} />
            <span className="insight-selection-label">{t('lib:selection.insert')}</span>
        </button>
        <span className="insight-selection-divider" />
        <button type="button" onClick={() => { onClose(); void copyToClipboard(props.rawText); }}>
            <CopyOutlinedIcon style={{ fontSize: 14 }} />
            <span className="insight-selection-label">{t('lib:selection.copy')}</span>
        </button>
    </div>, document.body);
}

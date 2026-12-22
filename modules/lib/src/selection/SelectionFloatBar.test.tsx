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
import { webcrypto } from 'crypto';
import { message } from 'antd';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { SelectionFloatBar } from './SelectionFloatBar';
import { attachTextSelectionFloat, termSelection, useTermSelectionFloat } from './textSelectionFloat';
import { emitSelectionItems } from './channel';
import * as common from '../utils/Common';

jest.mock('./channel', () => ({
    emitSelectionItems: jest.fn(),
    getSelectionSession: () => ({ draftId: 'draft' }),
    subscribeSelectionContext: () => jest.fn(),
}));

// jsdom does not expose PointerEvent or native pointer capture.
const originalPointerEvent = window.PointerEvent;
class PointerEventFixture extends MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;

    constructor(type: string, options: PointerEventInit = {}) {
        super(type, options);
        this.pointerId = options.pointerId ?? 1;
        this.pointerType = options.pointerType ?? 'mouse';
        this.isPrimary = options.isPrimary ?? true;
    }
}
beforeAll(() => { window.PointerEvent = PointerEventFixture as typeof PointerEvent; });
afterAll(() => { window.PointerEvent = originalPointerEvent; });

const buttons = (): NodeListOf<HTMLButtonElement> => document.querySelectorAll('.insight-selection-popup button');
const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
beforeEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
});
afterEach(() => {
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    else Reflect.deleteProperty(globalThis, 'crypto');
    window.getSelection()?.removeAllRanges();
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

function select(node: HTMLElement, release: HTMLElement = node, geometry?: { bounds: DOMRect; rects: DOMRect[] }): void {
    window.getSelection()?.removeAllRanges();
    fireEvent.mouseDown(node, { button: 0 });
    const range = document.createRange();
    range.selectNodeContents(node);
    if (geometry) {
        range.getBoundingClientRect = () => geometry.bounds;
        range.getClientRects = () => geometry.rects as unknown as DOMRectList;
    }
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(release, { button: 0, detail: 2 });
}

function rect(left: number, top: number, width = 40, height = 20): DOMRect {
    return Object.create({ left, top, right: left + width, bottom: top + height, width, height });
}

function expectPosition(bar: HTMLElement | null, left: string, top: string): void {
    expect([bar?.style.left, bar?.style.top]).toEqual([left, top]);
}

function dimensions(width = 320, height = 200, normal = 120, compact = normal, barHeight = 32): void {
    jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
    jest.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height);
    const original = HTMLElement.prototype.getBoundingClientRect;
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains('insight-selection-popup')) return original.call(this);
        const natural = this.dataset.layout === 'normal' ? normal : compact;
        const size = this.style.width ? parseFloat(this.style.width) : natural;
        const measured = this.style.maxWidth === 'none' ? size : Math.min(size, parseFloat(this.style.maxWidth));
        return rect(parseFloat(this.style.left) || 0, parseFloat(this.style.top) || 0, measured, barHeight);
    });
}

test.each([
    { height: 160, x: 56, y: 80, bottom: 100, left: 56, top: 40 },
    { height: 100, x: 2, y: 12, bottom: 20, left: 8, top: 28 },
    { height: 100, x: 218, y: 80, bottom: 95, left: 92, top: 40 },
    { height: 35, x: 110, y: 12, bottom: 30, left: 92, top: 1 },
    { width: 123, height: 32, x: 0, y: 12, bottom: 30, left: 8, top: 0 },
    { width: 120, height: 32, x: 120, y: 12, bottom: 30, left: 8, top: 0 },
])('term popup fits the viewport at x=$x, height=$height', ({ width = 220, height, x, y, bottom, left, top }) => {
    dimensions(width, height);
    render(<SelectionFloatBar mode="term" rawText="SDMA" onInsert={jest.fn()} onClose={jest.fn()}
        anchor={{ left: x, right: x + 2, top: y, bottom }} />);
    expectPosition(buttons()[0].parentElement, `${left}px`, `${top}px`);
});

test.each([
    { y: 60, height: 200, left: 70, top: 20 },
    { y: 10, height: 200, left: 40, top: 78 },
    { y: 30, height: 110, left: 70, top: 8 },
    { y: 20, height: 110, left: 40, top: 70 },
    { y: 25, height: 110, left: 70, top: 8 },
])('multiline selection at y=$y uses the nearest visual line, including adjacent spans', async ({ y, height, left, top }) => {
    dimensions(320, height);
    const { container } = render(<p>Timeline</p>);
    const detach = attachTextSelectionFloat({ root: document.body, sourceModule: 'timeline' });
    try {
        const rects = [
            rect(0, y, 0), rect(100, y), rect(70, y + 2, 30, 14), rect(10, y + 20),
            rect(40, y + 42, 30, 14), rect(80, y + 40), rect(1, y + 40, 1, 0), rect(NaN, y + 40),
        ];
        select(container, container, { bounds: rect(10, y, 130, 60), rects });
        expectPosition(buttons()[0].parentElement, `${left}px`, `${top}px`);
    } finally {
        await act(async () => detach());
    }
});

test.each([{ rects: [] }, { rects: [rect(0, 10, 0), rect(40, Infinity)] }])('invalid or empty fragments use the whole range', async ({ rects }) => {
    dimensions();
    const { container } = render(<p>SDMA</p>);
    const detach = attachTextSelectionFloat({ root: document.body, sourceModule: 'timeline' });
    try {
        select(container, container, { bounds: rect(60, 100), rects });
        expectPosition(buttons()[0].parentElement, '60px', '60px');
    } finally {
        await act(async () => detach());
    }
});

function dragElements(): { bar: HTMLElement; handle: HTMLElement } {
    const bar = document.querySelector('.insight-selection-popup') as HTMLElement;
    const handle = bar.querySelector('.insight-selection-drag-handle') as HTMLElement;
    return { bar, handle };
}

function popup(): ReturnType<typeof dragElements> & { close: jest.Mock; insert: jest.Mock; unmount: () => void; reanchor: () => void } {
    dimensions();
    const insert = jest.fn();
    const close = jest.fn();
    const view = (x: number): JSX.Element => <SelectionFloatBar mode="term" rawText="SDMA" onInsert={insert} onClose={close} anchor={rect(x, 100)} />;
    const { rerender, unmount } = render(view(60));
    return { ...dragElements(), close, insert, unmount, reanchor: () => rerender(view(100)) };
}

function capture(handle: HTMLElement): jest.Mock {
    const release = jest.fn();
    handle.setPointerCapture = jest.fn();
    handle.hasPointerCapture = () => true;
    handle.releasePointerCapture = release;
    return release;
}

const press = { clientX: 65, clientY: 70, button: 0, buttons: 1 };

test.each([
    { width: 231, normal: 215, compact: 179, layout: 'normal', left: 8 },
    { width: 231, normal: 215.25, compact: 179.25, layout: 'compact', left: 43 },
    { width: 285, normal: 268.5, compact: 232.5, layout: 'normal', left: 8 },
    { width: 249, normal: 269, compact: 233, layout: 'compact', left: 8 },
    { width: 249, normal: 269.25, compact: 233.25, layout: 'overflow', left: 8 },
    { width: 80, normal: 215, compact: 179, layout: 'overflow', left: 8 },
])('natural widths $normal/$compact select $layout in a $width px viewport', ({ width, normal, compact, layout, left }) => {
    dimensions(width, 200, normal, compact, 32.25);
    const close = jest.fn();
    render(<SelectionFloatBar mode="term" rawText="SDMA" onInsert={jest.fn()} onClose={close} anchor={rect(width - 2, 100)} />);
    const { bar, handle } = dragElements();
    expect(bar.dataset.layout).toBe(layout);
    expect(bar.style.maxWidth).toBe(`${width - 16}px`);
    expect(bar.style.width).toBe(layout === 'overflow' ? `${width - 16}px` : '');
    expectPosition(bar, `${left}px`, '59px');
    capture(handle);
    fireEvent.pointerDown(handle, press);
    fireEvent.pointerMove(handle, { ...press, clientX: 500, clientY: 500 });
    expectPosition(bar, `${left}px`, '159px');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
    expect(handle.classList.contains('is-dragging')).toBe(false);
});

test('overflow excludes the scrollbar and reanchoring measures natural widths again', () => {
    dimensions(180, 200, 215, 179);
    expect(window.innerWidth).toBeGreaterThan(document.documentElement.clientWidth);
    const view = (): JSX.Element => <SelectionFloatBar mode="term" rawText="SDMA" onInsert={jest.fn()} onClose={jest.fn()} anchor={rect(300, 100)} />;
    const { rerender } = render(view());
    const { bar } = dragElements();
    expect(bar.dataset.layout).toBe('overflow');
    expect([bar.style.width, bar.style.maxWidth]).toEqual(['164px', '164px']);

    const clientWidth = jest.spyOn(document.documentElement, 'clientWidth', 'get');
    clientWidth.mockReturnValue(210);
    rerender(view());
    expect(bar.dataset.layout).toBe('compact');
    expect(bar.style.width).toBe('');
    clientWidth.mockReturnValue(320);
    rerender(view());
    expect(bar.dataset.layout).toBe('normal');
    expect([bar.style.width, bar.style.maxWidth]).toEqual(['', '304px']);
    expectPosition(bar, '97px', '60px');
});

test('only the primary left pointer can drag the handle; captured moves clamp all four corners without window listeners', () => {
    const { bar, handle } = popup();
    const release = capture(handle);
    const add = jest.spyOn(window, 'addEventListener');
    expect(handle.getAttribute('aria-hidden')).toBe('true');
    expect(handle.hasAttribute('tabindex')).toBe(false);
    fireEvent.pointerDown(handle, { ...press, button: 2 });
    fireEvent.pointerDown(handle, { ...press, isPrimary: false });
    expect(handle.setPointerCapture).not.toHaveBeenCalled();
    expect(fireEvent.pointerDown(handle, press)).toBe(false);
    fireEvent.pointerDown(handle, { ...press, pointerId: 2 });
    expect(handle.setPointerCapture).toHaveBeenCalledTimes(1);
    expect(handle.classList.contains('is-dragging')).toBe(true);
    expect(add.mock.calls.some(([type]) => type.startsWith('pointer'))).toBe(false);
    fireEvent.pointerMove(handle, { ...press, clientX: 66 });
    expect(bar.style.left).toBe('61px');
    fireEvent.pointerUp(handle, { pointerId: 2 });
    fireEvent.pointerMove(handle, { ...press, pointerId: 2, clientY: 150 });
    expect(bar.style.top).toBe('60px');
    for (const [clientX, left] of [[-100, 8], [500, 192]]) {
        for (const [clientY, top] of [[-100, 8], [500, 160]]) {
            fireEvent.pointerMove(handle, { clientX, clientY, buttons: 1 });
            expectPosition(bar, `${left}px`, `${top}px`);
        }
    }
    fireEvent.pointerUp(handle);
    expect(release).toHaveBeenCalledWith(1);
    expect(handle.classList.contains('is-dragging')).toBe(false);
    fireEvent.pointerDown(handle, { ...press, clientX: 200, clientY: 170 });
    fireEvent.pointerMove(handle, { buttons: 1, clientX: 180, clientY: 150 });
    expectPosition(bar, '172px', '140px');
    fireEvent.pointerUp(handle);
});

test.each(['cancel', 'lost', 'buttons', 'unmount', 'anchor'])('captured drag stops on %s', action => {
    const { bar, handle, unmount, reanchor } = popup();
    const release = capture(handle);
    fireEvent.pointerDown(handle, press);
    fireEvent.pointerMove(handle, { ...press, clientX: 85 });
    if (action === 'cancel') fireEvent.pointerCancel(handle);
    if (action === 'lost') {
        handle.hasPointerCapture = () => false;
        fireEvent.lostPointerCapture(handle);
    }
    if (action === 'buttons') fireEvent.pointerMove(handle, { buttons: 0 });
    if (action === 'unmount') unmount();
    if (action === 'anchor') reanchor();
    expect(handle.classList.contains('is-dragging')).toBe(false);
    fireEvent.pointerMove(handle, { ...press, clientX: 110 });
    fireEvent.pointerUp(handle);
    expect(bar.style.left).toBe(action === 'anchor' ? '100px' : '80px');
    expect(release).toHaveBeenCalledTimes(action === 'lost' ? 0 : 1);
});

test.each(['escape', 'scroll', 'blur', 'resize', 'contextmenu', 'cancel', 'up', 'unmount'])('fallback listeners are removed on %s', action => {
    const { bar, handle, close, unmount } = popup();
    handle.setPointerCapture = () => { throw new Error('capture unavailable'); };
    const remove = jest.spyOn(window, 'removeEventListener');
    fireEvent.pointerDown(handle, press);
    fireEvent.pointerMove(window, { ...press, clientX: 85 });
    expect(bar.style.left).toBe('80px');
    switch (action) {
        case 'escape': fireEvent.keyDown(document, { key: 'Escape' }); break;
        case 'scroll': fireEvent.scroll(document.body); break;
        case 'blur': fireEvent.blur(window); break;
        case 'resize': fireEvent.resize(window); break;
        case 'contextmenu': fireEvent.contextMenu(handle); break;
        case 'cancel': fireEvent.pointerCancel(window); break;
        case 'up': fireEvent.pointerUp(window); break;
        case 'unmount': unmount(); break;
    }
    expect(close).toHaveBeenCalledTimes(['cancel', 'up', 'unmount'].includes(action) ? 0 : 1);
    expect(handle.classList.contains('is-dragging')).toBe(false);
    fireEvent.pointerMove(window, { ...press, clientX: 125 });
    expect(bar.style.left).toBe('80px');
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
        expect(remove.mock.calls.filter(([name]) => name === type)).toHaveLength(1);
    }
});

test.each(['insert', 'copy', 'bot'])('dragging outside preserves the selection and allows %s without making buttons draggable', async action => {
    dimensions();
    const copy = jest.spyOn(common, 'copyToClipboard').mockResolvedValue(undefined);
    const append = jest.fn();
    const text = 'SDMA 带宽低于 14.4GB/s';
    const { container } = render(<p>{text}</p>);
    const detach = action === 'bot'
        ? attachTextSelectionFloat({ root: container, onSelectText: append })
        : attachTextSelectionFloat({ root: document.body, sourceModule: 'timeline' });
    try {
        select(container, container, { bounds: rect(60, 100), rects: [] });
        const { bar, handle } = dragElements();
        const bodySelect = document.body.style.userSelect;
        fireEvent.pointerDown(handle, press);
        expect(fireEvent.mouseDown(handle, press)).toBe(false);
        fireEvent.pointerMove(document.body, { ...press, clientX: 175 });
        fireEvent.pointerUp(document.body);
        fireEvent.mouseUp(document.body);
        expect(bar.isConnected).toBe(true);
        expect(bar.style.left).toBe('170px');
        expect(document.body.style.userSelect).toBe(bodySelect);
        expect(window.getSelection()?.toString()).toBe(text);
        const button = buttons()[action === 'copy' ? 1 : 0];
        fireEvent.pointerDown(button, press);
        expect(fireEvent.mouseDown(button, press)).toBe(false);
        fireEvent.pointerMove(button, { ...press, clientX: 85 });
        fireEvent.pointerUp(button);
        fireEvent.mouseUp(button);
        expect(bar.style.left).toBe('170px');
        fireEvent.click(button);
        if (action === 'bot') expect(append).toHaveBeenCalledWith(text);
        if (action === 'copy') expect(copy).toHaveBeenCalledWith(text);
        if (action === 'insert') {
            expect(emitSelectionItems).toHaveBeenCalledWith([expect.objectContaining({
                evidence: { selectedText: { text } },
            })], { draftId: 'draft' });
        }
        expect(buttons()).toHaveLength(0);
    } finally {
        await act(async () => detach());
    }
});

test('a new text selection repositions the open popup, and Escape ends a captured drag', async () => {
    dimensions();
    const { container } = render(<><p>SDMA</p><p>FP16</p></>);
    const detach = attachTextSelectionFloat({ root: document.body, sourceModule: 'timeline' });
    try {
        const [first, second] = container.querySelectorAll('p');
        select(first, first, { bounds: rect(60, 100), rects: [] });
        const { bar, handle } = dragElements();
        fireEvent.pointerDown(handle, press);
        fireEvent.pointerMove(window, { ...press, clientX: 85 });
        fireEvent.pointerUp(window);
        expect(bar.style.left).toBe('80px');
        select(second, second, { bounds: rect(20, 120), rects: [] });
        const next = dragElements();
        expectPosition(next.bar, '20px', '80px');
        const release = capture(next.handle);
        fireEvent.pointerDown(next.handle, press);
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(release).toHaveBeenCalledTimes(1);
        expect(buttons()).toHaveLength(0);
    } finally {
        await act(async () => detach());
    }
});

test.each([
    { text: 'A'.repeat(59), title: 'A'.repeat(59) },
    { text: 'A'.repeat(60), title: 'A'.repeat(60) },
    { text: 'A'.repeat(61), title: 'A'.repeat(60) + '...' },
    { text: 'A'.repeat(500), title: 'A'.repeat(60) + '...' },
    { text: 'A'.repeat(59) + '🔎', title: 'A'.repeat(59) + '...' },
    { text: 'A'.repeat(59) + ' B', title: 'A'.repeat(59) + '...' },
    { text: 'A'.repeat(58) + '  \n  B', title: 'A'.repeat(58) + ' B' },
])('term titles normalize before clipping and keep the original evidence (case $#)', ({ text, title }) => {
    const item = termSelection('timeline', text);
    expect(item.title).toBe(title);
    expect(item.evidence?.selectedText?.text).toBe(text);
});

test('mouseup captures a static term without a project and the copy action keeps line breaks', async () => {
    const copy = jest.spyOn(common, 'copyToClipboard').mockResolvedValue(undefined);
    const { container } = render(<p>{'L2\nCache'}</p>);
    const { unmount } = renderHook(() => useTermSelectionFloat('memory'));
    select(container);
    expect(buttons()).toHaveLength(2);
    expect(fireEvent.mouseDown(buttons()[1])).toBe(false);
    fireEvent.click(buttons()[1]);
    expect(copy).toHaveBeenCalledWith('L2\nCache');
    select(container);
    fireEvent.click(buttons()[0]);
    expect(emitSelectionItems).toHaveBeenCalledWith([expect.objectContaining({
        module: 'ui',
        viewKey: 'ui.term',
        evidenceState: 'snapshot',
        source: { dataFormat: 'unknown', parseState: 'unknown', targets: [] },
        scope: { mode: 'view_only', params: { sourceModule: 'memory' } },
        evidence: { selectedText: { text: 'L2\nCache' } },
    })], { draftId: 'draft' });
    await act(async () => unmount());
});

test('clipboard fallback restores the original text selection and focus', async () => {
    const { container } = render(<p tabIndex={0}>Duration(us)</p>);
    jest.spyOn(message, 'success').mockImplementation(jest.fn());
    const target = container.children[0] as HTMLElement;
    target.focus();
    select(target);
    const original = Object.getOwnPropertyDescriptor(document, 'execCommand');
    const copy = jest.fn(() => {
        window.getSelection()?.removeAllRanges();
        return true;
    });
    Object.defineProperty(document, 'execCommand', { value: copy, configurable: true });
    try {
        await common.copyToClipboard('Duration(us)');
        expect(copy).toHaveBeenCalledWith('copy');
        expect(document.activeElement).toBe(target);
        expect(window.getSelection()?.toString()).toBe('Duration(us)');
        expect(document.querySelector('textarea')).toBeNull();
    } finally {
        if (original) Object.defineProperty(document, 'execCommand', original);
        else Reflect.deleteProperty(document, 'execCommand');
    }
});

test('right click, collapse and outside actions dismiss without consuming context menus', async () => {
    const { container } = render(<p>FP16</p>);
    const { unmount } = renderHook(() => useTermSelectionFloat('timeline'));
    for (const dismiss of [
        () => expect(fireEvent.contextMenu(container)).toBe(true),
        () => fireEvent.pointerDown(document.body),
        () => fireEvent.scroll(container),
        () => fireEvent.resize(window),
        () => fireEvent.blur(window),
        () => fireEvent.keyDown(document, { key: 'Escape' }),
        () => { window.getSelection()?.removeAllRanges(); fireEvent(document, new Event('selectionchange')); },
    ]) {
        select(container);
        expect(buttons()).toHaveLength(2);
        dismiss();
        expect(buttons()).toHaveLength(0);
    }
    await act(async () => unmount());
});

test('a drag can end outside the root, but an unrelated mouseup cannot reopen it', async () => {
    const { container } = render(<p>FP16</p>);
    const append = jest.fn();
    const error = jest.spyOn(console, 'error');
    const { unmount } = renderHook(() => React.useEffect(() =>
        attachTextSelectionFloat({ root: container, onSelectText: append }), []));
    try {
        select(container, document.body);
        fireEvent.click(buttons()[0]);
        expect(append).toHaveBeenCalledWith('FP16');
        expect(buttons()).toHaveLength(0);
        fireEvent.mouseUp(container);
        expect(buttons()).toHaveLength(0);
        select(container, document.body);
        fireEvent.click(buttons()[0]);
        expect(append).toHaveBeenCalledTimes(2);
        select(container, document.body);
        expect(buttons()).toHaveLength(2);
    } finally {
        await act(async () => unmount());
    }
    expect(buttons()).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
});

test('Bot accepts long numeric text but excludes citations and menu portals', async () => {
    const text = '0123456789'.repeat(30);
    const append = jest.fn();
    const { container } = render(<p>{text}</p>);
    const detach = attachTextSelectionFloat({ root: container, onSelectText: append });
    try {
        const paragraph = container.children[0] as HTMLElement;
        for (const name of ['rag-citation-badge', 'rag-citation-popup', 'bot-link-menu']) {
            paragraph.className = name;
            select(paragraph);
            expect(buttons()).toHaveLength(0);
        }
        paragraph.className = '';
        select(paragraph);
        fireEvent.click(buttons()[0]);
        expect(append).toHaveBeenCalledWith(text);
        expect(emitSelectionItems).not.toHaveBeenCalled();
    } finally {
        await act(async () => detach());
    }
});

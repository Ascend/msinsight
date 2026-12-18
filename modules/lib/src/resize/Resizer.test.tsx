/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { Resizer } from './Resizer';

const originalPointerEvent = window.PointerEvent;
class PointerEventFixture extends MouseEvent {
    pointerId: number;
    isPrimary: boolean;
    constructor(type: string, options: PointerEventInit = {}) {
        super(type, options);
        this.pointerId = options.pointerId ?? 1;
        this.isPrimary = options.isPrimary ?? true;
    }
}
beforeAll(() => { window.PointerEvent = PointerEventFixture as typeof PointerEvent; });
afterAll(() => { window.PointerEvent = originalPointerEvent; });

function fixture(): ReturnType<typeof render> & {
    handle: HTMLDivElement;
    calls: number[][];
    captures: Set<number>;
    down: () => boolean;
    move: () => boolean;
} {
    const calls: number[][] = [];
    const view = render(<Resizer callback={(dx, dy) => calls.push([dx, dy])} />);
    const handle = view.container.firstElementChild as HTMLDivElement;
    const captures = new Set<number>();
    handle.setPointerCapture = (id) => { captures.add(id); };
    handle.hasPointerCapture = (id) => captures.has(id);
    handle.releasePointerCapture = (id) => { captures.delete(id); };
    const down = (): boolean => fireEvent.pointerDown(handle, { pointerId: 1, button: 0, buttons: 1, screenX: 100, screenY: 100 });
    const move = (): boolean => fireEvent.pointerMove(handle, { pointerId: 1, buttons: 1, screenX: 120, screenY: 110 });
    return { ...view, handle, calls, captures, down, move };
}

test('pointer capture survives rerenders and uses the latest callback', () => {
    const f = fixture();
    f.down();
    expect(f.captures.has(1)).toBe(true);
    f.move();
    expect(f.calls).toEqual([[20, 10]]);
    const next: number[][] = [];
    f.rerender(<Resizer callback={(dx, dy) => next.push([dx, dy])} />);
    fireEvent.pointerMove(f.handle, { pointerId: 1, buttons: 1, screenX: 125, screenY: 130 });
    expect(next).toEqual([[5, 20]]);
    fireEvent.pointerUp(f.handle, { pointerId: 1 });
    expect(f.captures.size).toBe(0);
    f.move();
    expect(next).toEqual([[5, 20]]);
});

for (const end of ['pointerUp', 'pointerCancel', 'lostPointerCapture', 'blur', 'unmount', 'releasedButtons']) {
    test(`${end} ends the drag without stale movement`, () => {
        const f = fixture();
        f.down();
        if (end === 'blur') fireEvent.blur(window);
        else if (end === 'unmount') f.unmount();
        else if (end === 'releasedButtons') fireEvent.pointerMove(f.handle, { pointerId: 1, buttons: 0 });
        else if (end === 'pointerUp') fireEvent.pointerUp(f.handle, { pointerId: 1 });
        else if (end === 'pointerCancel') fireEvent.pointerCancel(f.handle, { pointerId: 1 });
        else fireEvent.lostPointerCapture(f.handle, { pointerId: 1 });
        expect(f.captures.size).toBe(0);
        f.move();
        expect(f.calls).toEqual([]);
    });
}

test('right button and unrelated pointers cannot start, move or end the active drag', () => {
    const f = fixture();
    fireEvent.pointerDown(f.handle, { pointerId: 1, button: 2 });
    expect(f.captures.size).toBe(0);
    fireEvent.pointerDown(f.handle, { pointerId: 2, button: 0, isPrimary: false });
    expect(f.captures.size).toBe(0);
    f.down();
    fireEvent.pointerUp(f.handle, { pointerId: 2 });
    fireEvent.pointerMove(f.handle, { pointerId: 2, buttons: 1, screenX: 200 });
    expect(f.captures.has(1)).toBe(true);
    expect(f.calls).toEqual([]);
    f.move();
    expect(f.calls).toEqual([[20, 10]]);
});

test('idle movement and wheel events are not prevented', () => {
    const f = fixture();
    const move = new PointerEventFixture('pointermove', { bubbles: true, cancelable: true });
    f.handle.dispatchEvent(move);
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    f.handle.dispatchEvent(wheel);
    expect(move.defaultPrevented).toBe(false);
    expect(wheel.defaultPrevented).toBe(false);
});

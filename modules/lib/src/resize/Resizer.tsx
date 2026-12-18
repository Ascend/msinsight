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

import React, { useCallback, useEffect, useRef } from 'react';

export type ResizerType = {
    className?: string;
    style?: React.CSSProperties;
    callback?: (moveWidthLength: number, moveHeightLength: number) => void;
};

export const Resizer = ({ className, style, callback }: ResizerType): JSX.Element => {
    const drag = useRef<{ element: HTMLDivElement; pointerId: number; x: number; y: number }>();
    const finishDrag = useCallback((): void => {
        const current = drag.current;
        drag.current = undefined;
        if (current?.element.hasPointerCapture(current.pointerId)) {
            current.element.releasePointerCapture(current.pointerId);
        }
    }, []);

    useEffect(() => {
        // A window blur may not be followed by pointerup (for example, Alt+Tab).
        window.addEventListener('blur', finishDrag);
        return () => {
            window.removeEventListener('blur', finishDrag);
            finishDrag();
        };
    }, [finishDrag]);

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return;
        event.preventDefault();
        // Capture keeps moves and release on this handle even across an iframe.
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { element: event.currentTarget, pointerId: event.pointerId, x: event.screenX, y: event.screenY };
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (event.buttons === 0) {
            finishDrag();
            return;
        }
        event.preventDefault();
        const dx = event.screenX - current.x;
        const dy = event.screenY - current.y;
        current.x = event.screenX;
        current.y = event.screenY;
        callback?.(dx, dy);
    };

    const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.pointerId === drag.current?.pointerId) finishDrag();
    };

    return <div className={className} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd} onPointerCancel={handlePointerEnd} onLostPointerCapture={handlePointerEnd}
        style={{
            position: 'absolute',
            width: 3,
            height: '100%',
            cursor: 'w-resize',
            touchAction: 'none',
            ...(style?.left !== undefined ? {} : { right: -1 }),
            ...(style?.bottom !== undefined ? {} : { top: 0 }),
            ...style,
        }}
    />;
};

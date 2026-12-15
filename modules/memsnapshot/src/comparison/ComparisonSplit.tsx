import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { css } from '@emotion/react';
import styled from '@emotion/styled';

export const STACKED_LIFECYCLE_CONTAINER = 'stacked-lifecycle';
export const EXPANDED_LIFECYCLE_CONTAINER = 'expanded-lifecycle';
export const SIDE_BY_SIDE_LIFECYCLE_PANE = `${EXPANDED_LIFECYCLE_CONTAINER} (min-width: 0px)`;
export const STACKED_LIFECYCLE_PANE = `${STACKED_LIFECYCLE_CONTAINER} (min-width: 0px)`;
const DIVIDER_WIDTH = 10;
const MIN_COLUMN_WIDTH = 280;

const Handle = styled.div<{ $axis: 'horizontal' | 'vertical' }>`
    display: grid;
    place-items: center;
    flex: none;
    min-width: 0;
    min-height: 0;
    touch-action: none;
    user-select: none;
    cursor: ${props => props.$axis === 'horizontal' ? 'ns-resize' : 'ew-resize'};
    &::after {
        content: '';
        width: ${props => props.$axis === 'horizontal' ? '100%' : '3px'};
        height: ${props => props.$axis === 'horizontal' ? '3px' : '100%'};
        background: transparent;
    }

    &:hover::after, &:focus-visible::after, &:active::after {
        background: ${props => props.theme.primaryColor};
    }
`;

export const SplitHandle = ({ axis, label, onMove, onToggle, onStart, className }: {
    axis: 'horizontal' | 'vertical';
    label: string;
    onMove: (delta: number) => void;
    onToggle?: () => void;
    onStart?: () => void;
    className?: string;
}): React.ReactElement => {
    const previous = useRef<number>();
    const horizontal = axis === 'horizontal';
    return <Handle $axis={axis} className={className} role="separator" aria-label={label} aria-orientation={axis} tabIndex={0}
        onDoubleClick={onToggle}
        onPointerDown={event => {
            if (event.button !== 0 || previous.current !== undefined) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            onStart?.();
            previous.current = horizontal ? event.clientY : event.clientX;
            event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
            if (previous.current === undefined || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const current = horizontal ? event.clientY : event.clientX;
            onMove(current - previous.current);
            previous.current = current;
        }}
        onLostPointerCapture={() => { previous.current = undefined; }}
        onKeyDown={event => {
            if (event.key === 'Enter' && onToggle) {
                event.preventDefault();
                if (!event.repeat) onToggle();
                return;
            }
            const decrease = horizontal ? 'ArrowUp' : 'ArrowLeft';
            const increase = horizontal ? 'ArrowDown' : 'ArrowRight';
            if (event.key !== decrease && event.key !== increase) return;
            event.preventDefault();
            if (!event.repeat) onStart?.();
            onMove(event.key === decrease ? -24 : 24);
        }} />;
};

const stackedColumns = css`
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: 10px;
    > [role="separator"] { display: none; }
`;

const Columns = styled.div<{ $left: number; $stackBelow: number }>`
    display: grid;
    grid-template-columns:
        clamp(${MIN_COLUMN_WIDTH}px, calc((100% - ${DIVIDER_WIDTH}px) * ${props => props.$left}), 100% - ${MIN_COLUMN_WIDTH + DIVIDER_WIDTH}px)
        ${DIVIDER_WIDTH}px minmax(0, 1fr);
    align-items: stretch;
    min-width: ${props => props.$stackBelow ? 0 : 2 * MIN_COLUMN_WIDTH + DIVIDER_WIDTH}px;

    ${props => props.$stackBelow > 0 && css`
        @container (max-width: ${props.$stackBelow}px) {
            ${stackedColumns}
        }
    `}
    &[data-stacked] {
        min-width: 0;
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: minmax(0, ${props => props.$left}fr) 10px minmax(0, ${props => 1 - props.$left}fr);
        gap: 0;
        > div:not([role="separator"]) { min-height: 0; overflow: auto; }
    }
`;

const StackedSides = createContext(false);
export const ComparisonColumnProvider = StackedSides.Provider;

export const ComparisonSplit = ({ label, left, right, stackOnNarrow = true, stackBelow = 700 }: {
    label: string;
    left: React.ReactNode;
    right: React.ReactNode;
    stackOnNarrow?: boolean;
    stackBelow?: number;
}): React.ReactElement => {
    const row = useRef<HTMLDivElement>(null);
    const first = useRef<HTMLDivElement>(null);
    const stacked = useContext(StackedSides);
    const columnShare = useState(0.5);
    const rowShare = useState(0.5);
    const [share, setShare] = stacked ? rowShare : columnShare;
    const dragSize = useRef(0);
    return <Columns data-comparison-split ref={row} $left={share} data-stacked={stacked || undefined} $stackBelow={stackOnNarrow && !stacked ? stackBelow : 0}>
        <div ref={first} style={{ minWidth: 0, display: 'grid' }}>{left}</div>
        <SplitHandle axis={stacked ? 'horizontal' : 'vertical'} label={label} onStart={() => {
            dragSize.current = (stacked ? first.current?.clientHeight : first.current?.clientWidth) ?? 0;
        }} onMove={delta => {
            const size = ((stacked ? row.current?.clientHeight : row.current?.clientWidth) ?? 0) - DIVIDER_WIDTH;
            const min = stacked ? Math.min(120, size / 3) : MIN_COLUMN_WIDTH;
            if (size <= min * 2) return;
            const adjusted = Math.max(min, Math.min(size - min, dragSize.current + delta));
            dragSize.current = adjusted;
            setShare(adjusted / size);
        }} />
        <div style={{ minWidth: 0, display: 'grid' }}>{right}</div>
    </Columns>;
};

export const FOLDED_RAIL_SIZE = 40;

export const FoldedRail = styled.div<{ $vertical: boolean }>`
    box-sizing: border-box;
    display: flex;
    flex: none;
    flex-direction: ${props => props.$vertical ? 'column' : 'row'};
    align-items: center;
    gap: 2px;
    padding: 3px;
    min-height: 0;
    min-width: 0;
    overflow: auto;
    width: ${props => props.$vertical ? `${FOLDED_RAIL_SIZE}px` : 'auto'};
    border: 1px solid ${props => props.theme.borderColorLighter};
    background: ${props => props.theme.bgColorLight};
    > button {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 32px;
        min-width: 32px;
        padding: 0 6px;
        border: 0;
        border-radius: 3px;
        color: ${props => props.theme.textColorSecondary};
        background: transparent;
        cursor: pointer;
        .anticon { font-size: 17px; }
        &:hover { background: ${props => props.theme.borderColorLight}; }
        &[aria-current="true"] {
            background: color-mix(in srgb, ${props => props.theme.primaryColor} 16%, ${props => props.theme.bgColor});
            color: ${props => props.theme.primaryColor};
        }
        &:focus-visible { outline: 2px solid ${props => props.theme.primaryColor}; outline-offset: -2px; }
    }
`;

const SidebarFrame = styled.div`
    display: flex;
    height: 100%;
    min-height: 0;
    min-width: 0;
    > [role="separator"] {
        flex: 0 0 10px;
        background: linear-gradient(to right, transparent calc(50% - .5px), ${p => p.theme.borderColorLighter} 0 calc(50% + .5px), transparent 0);
    }
    > aside { flex: none; min-width: 0; max-width: 70%; min-height: 0; overflow: auto; }
    > div:last-child { flex: 1; display: grid; min-width: 0; min-height: 0; overflow: auto; }
`;

export const SidebarSplit = ({ sidebar, children, label, icon, initialWidth, reveal }: {
    sidebar: React.ReactNode;
    icon: React.ReactElement;
    children: React.ReactNode;
    label: string;
    initialWidth: string;
    reveal?: unknown;
}): React.ReactElement => {
    const panel = useRef<HTMLElement>(null);
    const [width, setWidth] = useState<number>();
    const [collapsed, setCollapsed] = useState(false);
    const previous = useRef<number>();
    const dragWidth = useRef(0);
    useEffect(() => { if (reveal) setCollapsed(false); }, [reveal]);
    const toggle = (): void => {
        if (collapsed) setWidth(previous.current);
        else previous.current = panel.current?.clientWidth;
        setCollapsed(!collapsed);
    };
    return <SidebarFrame>
        {collapsed && <FoldedRail $vertical>
            <button type="button" title={label} aria-label={label} aria-expanded={false} onClick={() => {
                toggle();
                (panel.current?.nextElementSibling as HTMLElement | null)?.focus();
            }}>{icon}</button>
        </FoldedRail>}
        <aside ref={panel} hidden={collapsed} style={{ width: width ?? initialWidth }}>{sidebar}</aside>
        <SplitHandle axis="vertical" label={label} onToggle={toggle} onStart={() => {
            dragWidth.current = collapsed ? FOLDED_RAIL_SIZE : panel.current?.clientWidth ?? 0;
            if (!collapsed) previous.current = dragWidth.current;
        }} onMove={delta => {
            const max = (panel.current?.parentElement?.clientWidth ?? 0) * 0.7;
            dragWidth.current = Math.max(0, Math.min(dragWidth.current + delta, max));
            const nextCollapsed = collapsed ? dragWidth.current < FOLDED_RAIL_SIZE + 16 : dragWidth.current < 16;
            setCollapsed(nextCollapsed);
            if (!nextCollapsed) setWidth(dragWidth.current);
        }} />
        <div data-sidebar-content>{children}</div>
    </SidebarFrame>;
};

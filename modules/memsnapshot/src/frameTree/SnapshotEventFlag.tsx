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
import type { BlockHitPoint } from '../common/types/blockPicking';
import React, { useEffect, useState } from 'react';
import styled from '@emotion/styled';
import { observer } from 'mobx-react';
import { useTranslation } from 'react-i18next';
import type { MemoryContext } from '../common/shared/state/MemoryContext';
import { getBlockRenderer } from '../common/leaksWorker/blockWorker/worker';
import { TimelineFlagIcon } from '../common/components/leaks/TimelineFlagIcon';
import { MarkerDeleteBadge } from '../common/components/leaks/LifecycleMemoryMarkerOverlay';
import { DeleteOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';
import { eventCoordinateToX, screenXToEventCoordinate } from './timeline';
import type { SnapshotEventMarker } from './timeline';

export const SNAPSHOT_EVENT_AXIS_OFFSET = 38;
const AXIS_HEIGHT = 30;

const MarkerAxis = styled.div`
    position: absolute;
    top: -${SNAPSHOT_EVENT_AXIS_OFFSET}px;
    left: 0;
    width: 100%;
    height: ${AXIS_HEIGHT}px;
    box-sizing: border-box;
    z-index: 4;
    background: ${(p): string => p.theme.bgColorLight};
    border: 1px solid ${(p): string => p.theme.borderColorLight};
`;
const CreateSurface = styled.button`
    position: absolute;
    inset: 0;
    width: 100%;
    padding: 0;
    background: transparent;
    border: 0;
    cursor: default;
    touch-action: none;
    &:hover { background: ${(p): string => p.theme.bgColorCommon}; box-shadow: inset 0 -2px 0 ${(p): string => p.theme.borderColor}; }
    &:focus-visible { outline: 2px solid ${(p): string => p.theme.primaryColor}; outline-offset: -2px; }
    &[data-on-plot] {
        --corner-offset: -4px;
        cursor: crosshair; z-index: 4; overflow: visible;
        box-sizing: border-box; background: transparent;
        border: 1px solid color-mix(in srgb, var(--pick-accent) 42%, transparent);
        box-shadow: inset 0 0 9px 1px color-mix(in srgb, var(--pick-accent) 23%, transparent);
        &::before, &::after {
            content: ''; position: absolute; inset-inline: var(--corner-offset); height: 12px; opacity: .65;
            border-inline: 2px solid var(--pick-accent); pointer-events: none;
            background: linear-gradient(var(--pick-accent), var(--pick-accent)) left top / 14px 2px no-repeat,
                linear-gradient(var(--pick-accent), var(--pick-accent)) right top / 14px 2px no-repeat;
        }
        &::before { top: var(--corner-offset); }
        &::after { bottom: var(--corner-offset); transform: scaleY(-1); }
        @media (prefers-reduced-motion: no-preference) {
            &::before, &::after { animation: guide-pick-corners 2.6s ease-in-out infinite; }
            @keyframes guide-pick-corners {
                0%, 75%, 100% { height: 8px; background-size: 10px 2px; opacity: .45; }
                35% { height: 15px; background-size: 17px 2px; opacity: .82; }
            }
        }
        &:focus-visible { outline: 1px dashed var(--pick-accent); }
    }
`;
const AxisRail = styled.div`
    position: absolute;
    top: 0;
    left: 4px;
    right: 4px;
    height: 8px;
    background: ${(p): string => p.theme.bgColorCommon};
    border-bottom: 1px solid ${(p): string => p.theme.borderColor};
    opacity: .68;
    pointer-events: none;
`;
const AxisFlag = styled.button<{ $preview: boolean }>`
    position: absolute;
    top: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    box-sizing: border-box;
    padding: 0;
    cursor: pointer;
    color: ${(p): string => p.theme.primaryColor};
    background: ${(p): string => p.theme.bgColorCommon};
    border: 1px ${(p): string => p.$preview ? 'dashed' : 'solid'} currentColor;
    border-radius: 3px;
    opacity: ${(p): number => p.$preview ? 0.65 : 1};
    transform: translateX(-50%);
    pointer-events: ${(p): string => p.$preview ? 'none' : 'auto'};
    &:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    svg { width: 19px; height: auto; }
`;
const AxisMarker = styled.div`
    position: absolute; top: 4px; width: 22px; height: 22px; transform: translateX(-50%);
    &:hover, &:focus-within { z-index: 2; }
    > [data-marker-delete] { top: -4px; }
    &:hover > [data-marker-delete], &:focus-within > [data-marker-delete] { opacity: 1; visibility: visible; }
`;

const MENU_MARKER_TARGET = 28;
const MenuMarker = styled.span`
    position: absolute; top: 0; z-index: 1; display: grid; place-items: center; box-sizing: border-box;
    width: ${MENU_MARKER_TARGET}px; height: ${MENU_MARKER_TARGET}px; pointer-events: auto;
    .anticon { display: grid; place-items: center; box-sizing: border-box; width: 20px; height: 20px; font-size: 15px;
        border: 1px solid currentColor; border-radius: 4px; background: ${p => p.theme.bgColorCommon}; }
    svg { color: ${p => p.theme.textColorPrimary}; }
    &:focus-visible { outline: none; }
    &:focus-visible .anticon { outline: 2px solid currentColor; outline-offset: 1px; }
`;
const Flag = styled.div`
    position: absolute;
    top: 0;
    width: 0;
    z-index: 4;
    color: ${(p): string => p.theme.primaryColor};
    border-left: 1px dashed currentColor;
    pointer-events: none;
    > span:where(:not([data-menu-marker])) { position: absolute; top: 0; left: -4px; pointer-events: auto; background: ${(p): string => p.theme.bgColorCommon}; border-radius: 2px; }
    &[data-plot-preview] {
        color: var(--pick-accent); z-index: 5;
        span { left: 2px; padding-inline: 3px; white-space: nowrap; font-variant-numeric: tabular-nums; pointer-events: none; }
        &[data-align-end] span { left: auto; right: 2px; }
    }
`;
export const SnapshotEventFlag = observer(({ session, markers = [], pickOnPlot = false, previewAllocation, plotSurfaceRef, onSelect, onActivate, onRemove }: {
    session: MemoryContext;
    pickOnPlot?: boolean;
    previewAllocation?: number;
    plotSurfaceRef?: React.Ref<HTMLButtonElement>;
    markers?: readonly SnapshotEventMarker[];
    onSelect?: (coordinate: number, point?: BlockHitPoint) => void;
    onActivate?: (id: number) => void;
    onRemove?: (id: number) => void;
}): JSX.Element | null => {
    const { t } = useTranslation('leaks');
    const [preview, setPreview] = useState<{ key: string; x: number; hitTest?: boolean } | null>(null);
    const { sizeInfo, renderOptions: { transform, viewport, zoom } } = session.leaksWorkerInfo;
    const projection = {
        minEventId: sizeInfo.minTimestamp,
        maxEventId: sizeInfo.maxTimestamp,
        width: viewport.width,
        scaleX: transform.scaleX,
        transformX: transform.x,
        zoomX: zoom.x,
    };
    // Keep the cursor's screen position when zooming or panning, and project it through the updated transform.
    const previewRange = pickOnPlot ? [projection.minEventId, projection.maxEventId, projection.width] : Object.values(projection);
    const projectionKey = JSON.stringify([session.deviceId, ...previewRange]);
    const visible = markers.flatMap(marker => {
        if (marker.hidden) return [];
        const x = eventCoordinateToX(marker.eventId ?? Math.floor(marker.coordinate), projection);
        return x === null ? [] : [{ marker, x }];
    });
    const markedBlockId = !session.loadingBlocks ? visible.find(({ marker }) => marker.blockId !== undefined)?.marker.blockId : undefined;
    useEffect(() => {
        if (markedBlockId === undefined) return;
        const renderer = getBlockRenderer(session);
        void renderer.setEventMarkerBlock(markedBlockId);
        return () => { void renderer.setEventMarkerBlock(); };
    }, [session, markedBlockId]);
    const overBlock = preview?.hitTest && session.leaksWorkerInfo.hoverItem != null;
    const pointerCoordinate = preview?.key === projectionKey ? screenXToEventCoordinate(preview.x, projection) : null;
    const previewCoordinate = overBlock ? previewAllocation ?? null : pointerCoordinate;
    const projectedX = overBlock && previewCoordinate !== null ? eventCoordinateToX(previewCoordinate, projection) : null;
    // A block may start before the visible window. Keep its real event ID at the leading edge.
    const offscreenStart = overBlock && previewCoordinate !== null && projectedX === null;
    const previewX = overBlock ? projectedX ?? 0 : preview?.x ?? 0;
    const showPreview = onSelect !== undefined && pointerCoordinate !== null && previewCoordinate !== null &&
        (pickOnPlot || visible.every(({ x }) => Math.abs(previewX - x) > 0.5));
    const hint = t(pickOnPlot ? 'snapshotComparison.pickOnPlotHint' : 'frameTree.selectEventFromAxis');
    const label = (marker: SnapshotEventMarker): string =>
        `${marker.label} \u00b7 ${t('frameTree.event')} ${marker.eventId ?? Math.floor(marker.coordinate)}`;
    const menuBadge = (marker: SnapshotEventMarker, x: number, inPicker: boolean): React.ReactElement => {
        const left = Math.max(0, Math.min(x - MENU_MARKER_TARGET / 2, viewport.width - MENU_MARKER_TARGET));
        const description = `${marker.label} #${marker.eventId ?? Math.floor(marker.coordinate)}`;
        return <Tooltip key={marker.id} title={description} trigger={['hover', 'focus']} placement="top">
            <MenuMarker data-menu-marker role="img" aria-label={description} tabIndex={inPicker ? undefined : 0}
                style={{ left: inPicker ? left : left - x, color: marker.color }}>{marker.icon}</MenuMarker>
        </Tooltip>;
    };
    const projectPointer = (surface: HTMLButtonElement, clientX: number): { coordinate: number; x: number } | null => {
        const rect = surface.getBoundingClientRect();
        if (rect.width <= 0) return null;
        const screenX = Math.min(Math.max(clientX - rect.left, 0), rect.width) * viewport.width / rect.width;
        const maxX = eventCoordinateToX(projection.maxEventId, projection);
        // The last event sits on the border; keep its final CSS pixel clickable.
        if (maxX !== null && Math.abs(screenX - maxX) <= viewport.width / rect.width) {
            return { coordinate: projection.maxEventId, x: maxX };
        }
        const coordinate = screenXToEventCoordinate(screenX, projection);
        return coordinate === null ? null : { coordinate, x: screenX };
    };
    if (onSelect === undefined && visible.length === 0) return null;
    const surface = onSelect && <CreateSurface ref={pickOnPlot ? plotSurfaceRef : undefined} type="button" aria-label={hint} title={pickOnPlot ? undefined : hint}
        data-testid={pickOnPlot ? 'snapshot-event-pick-surface' : undefined}
        data-on-plot={pickOnPlot || undefined}
        style={pickOnPlot ? { height: viewport.height } : undefined}
        onKeyDown={event => {
            if (pickOnPlot && event.key === 'Shift') setPreview(value => value && { ...value, hitTest: false });
            if (!pickOnPlot || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            const x = preview?.key === projectionKey ? preview.x : viewport.width / 2;
            const step = Math.max(1, projection.zoomX * projection.scaleX);
            const next = Math.max(0, Math.min(viewport.width, x + (event.key === 'ArrowLeft' ? -step : step)));
            if (screenXToEventCoordinate(next, projection) !== null) setPreview({ key: projectionKey, x: next });
        }}
        onMouseMove={(event): void => {
            const candidate = projectPointer(event.currentTarget, event.clientX);
            setPreview(candidate === null || event.buttons !== 0 ? null : { key: projectionKey, x: candidate.x, hitTest: pickOnPlot && !event.shiftKey });
        }}
        onBlur={() => setPreview(null)}
        onKeyUp={event => {
            if (pickOnPlot && event.key === 'Shift') setPreview(value => value && { ...value, hitTest: true });
        }}
        onMouseLeave={(): void => setPreview(null)}
        onClick={(event): void => {
            event.stopPropagation();
            if (event.defaultPrevented) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const keyboardX = pickOnPlot && preview?.key === projectionKey ? preview.x / viewport.width : 0.5;
            const candidate = projectPointer(event.currentTarget, event.detail === 0 ? rect.left + rect.width * keyboardX : event.clientX);
            setPreview(null);
            if (candidate === null) return;
            if (pickOnPlot && event.detail > 0 && !event.shiftKey && rect.height > 0) {
                onSelect(candidate.coordinate, {
                    clientX: (event.clientX - rect.left) * viewport.width / rect.width,
                    clientY: (rect.bottom - event.clientY) * viewport.height / rect.height,
                });
            } else {
                onSelect(candidate.coordinate);
            }
        }}>
        {pickOnPlot && visible.map(({ marker, x }) => marker.icon && menuBadge(marker, x, true))}
    </CreateSurface>;
    return <>
        {pickOnPlot
            ? surface
            : onSelect && <MarkerAxis data-testid="snapshot-event-marker-axis">
                {surface}
                <AxisRail />
                {visible.map(({ marker, x }) => <AxisMarker key={marker.id} style={{ left: x }} data-time-marker={marker.id}>
                    <AxisFlag type="button" $preview={false} data-time-marker-select
                        style={{ left: '50%', top: 0, color: marker.color }} title={label(marker)} aria-label={label(marker)}
                        onClick={(event): void => { event.stopPropagation(); onActivate?.(marker.id); }}><TimelineFlagIcon /></AxisFlag>
                    {onRemove
                        ? <MarkerDeleteBadge type="button" data-marker-delete
                            aria-label={t('frameTree.removeMarker', { name: marker.label })}
                            title={t('frameTree.removeMarker', { name: marker.label })}
                            onMouseDown={(event): void => event.stopPropagation()}
                            onClick={(event): void => { event.stopPropagation(); onRemove(marker.id); }}><DeleteOutlined /></MarkerDeleteBadge>
                        : null}
                </AxisMarker>)}
                {!showPreview || visible.length > 0
                    ? null
                    : <AxisFlag type="button" $preview style={{ left: previewX }} tabIndex={-1} aria-hidden="true"><TimelineFlagIcon /></AxisFlag>}
            </MarkerAxis>}
        {visible.map(({ marker, x }) => <Flag key={marker.id} data-testid="snapshot-event-flag"
            data-marker-id={marker.id} data-block-id={marker.blockId} style={{ left: x, height: viewport.height, color: marker.color }} aria-label={label(marker)}>
            {marker.icon
                ? !(pickOnPlot && onSelect) && menuBadge(marker, x, false)
                : onSelect === undefined && <span title={label(marker)}><TimelineFlagIcon /></span>}
        </Flag>)}
        {!showPreview
            ? null
            : <Flag data-testid="snapshot-event-preview" data-block-id={overBlock ? session.leaksWorkerInfo.hoverItem?.id : undefined}
                data-plot-preview={pickOnPlot || undefined} data-align-end={previewX > viewport.width / 2 || undefined}
                style={{ left: previewX, height: viewport.height, opacity: pickOnPlot ? 1 : 0.45 }} aria-hidden="true">
                {pickOnPlot && previewCoordinate !== null && <span>
                    {offscreenStart ? '← ' : ''}#{Math.floor(previewCoordinate)}
                </span>}
            </Flag>}
    </>;
});

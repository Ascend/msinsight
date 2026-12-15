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

import type { BlockHitPoint } from '../../types/blockPicking';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getBlockRenderer } from '../../leaksWorker/blockWorker/worker';

import type { MemoryContext as Session } from '../../shared/state/MemoryContext';
import { runInAction } from 'mobx';
import {
    Axis,
    graphToolbarTooltipClassName,
    GraphKeycap,
    GraphMouseIcon,
    GraphShortcutActions,
    GraphShortcutTip,
    GraphShortcutTitle,
    GraphToolbar,
    GraphToolbarTooltipStyle,
    HoverItem,
    Loading,
    MarkLineBlock,
} from './tools';
import { observer } from 'mobx-react';
import { useTranslation } from 'react-i18next';
import styled from '@emotion/styled';
import { Spin } from '@insight/lib';
import { Tooltip } from '@insight/lib/components';
import { OneToOneOutlined } from '@ant-design/icons';
import {
    calculateLifecyclePanTransform,
    calculateLifecycleZoomTransform,
    getLifecycleZoomLimits,
    getLifecycleMarkerBaseline,
    isEditableKeyboardTarget,
    isLifecycleHostZoomShortcut,
    resolveLifecycleKeyboardAction,
    scaleViewportTranslation,
} from './lifecycleNavigation';
import { LifecycleMemoryMarkerOverlay } from './LifecycleMemoryMarkerOverlay';
import { LifecycleMemoryMarkerManager } from './LifecycleMemoryMarkerManager';
import { TimelineFlagIcon } from './TimelineFlagIcon';
import { getColorStringByAddr } from '../../leaksWorker/tools/color';
import {
    DEFAULT_LIFECYCLE_MEMORY_MARKER_COLOR,
    findLifecycleBlockMarkerAtMemory,
    type LifecycleMemoryMarkerSource,
} from '../../entity/lifecycleMemoryMarkers';
import {
    LifecycleGraphToolbar,
    LifecycleZoomModeIcon,
    LifecycleZoomModeTooltip,
    type LifecycleZoomMode,
} from './LifecycleGraphToolbar';
import {
    type LifecycleGraphLayer,
    type LifecycleGraphLayerVisibility,
} from './LifecycleGraphLayerPanel';
import {
    ALLOCATION_LINE_STYLES,
    DEFAULT_ALLOCATION_LINE_VISIBILITY,
    type AllocationLineKey,
} from '../../leaksWorker/blockWorker/allocationLineStyles';
import { isHostMemoryEventType } from '../../utils/utils';
import { SnapshotEventFlag, SNAPSHOT_EVENT_AXIS_OFFSET } from '../../../frameTree/SnapshotEventFlag';
import { SnapshotEventMarkerManager } from '../../../frameTree/SnapshotEventMarkerManager';
import type { SnapshotEventMarker } from '../../../frameTree/timeline';

const BASE_MOVE_STEP = 5;
const TOOLBAR_HEIGHT = 36;
export const COMPACT_GRAPH_LAYOUT = { left: 68, right: 6, top: 9, bottom: 26, toolbar: 24 };
export const COMPACT_AXIS_LEFT = `var(--lifecycle-axis-left, ${COMPACT_GRAPH_LAYOUT.left}px)`;
const BLOCK_DIAGRAM_OFFSET_LEFT = 100;
const BLOCK_DIAGRAM_OFFSET_RIGHT = 105;
const DEFAULT_TRANSFORM: RenderOptions['transform'] = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const DEFAULT_X_ZOOM_MODE = false;
const DEFAULT_LAYER_VISIBILITY: LifecycleGraphLayerVisibility = {
    blocks: true,
    overview: true,
    markers: true,
    timeMarkers: true,
};
type TransformChangeSource = 'wheel' | 'keyboard' | 'drag';

const ProgressiveLoadingStatus = styled.div`
    position: absolute;
    top: 8px;
    right: 48px;
    z-index: 2;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    min-width: 72px;
    min-height: 28px;
    padding: 4px 8px;
    box-sizing: border-box;
    border: 1px solid ${(props): string => props.theme.borderColor};
    border-radius: 4px;
    background: ${(props): string => props.theme.bgColorCommon};
    box-shadow: ${(props): string => props.theme.boxShadow};
    color: ${(props): string => props.theme.textColorSecondary};
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    line-height: 18px;
    pointer-events: none;
    user-select: none;
`;

const LifecycleCanvas = styled.canvas`
    display: block;
    width: 100%;
    image-rendering: pixelated;
    touch-action: none;
    outline: none;
`;

const AllocationLineLegend = styled.div<{ $compact: boolean }>`
    position: ${props => props.$compact ? 'static' : 'absolute'};
    top: 8px;
    left: 8px;
    width: fit-content;
    max-width: calc(100% - 16px);
    flex-wrap: wrap;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: ${props => props.$compact ? '2px 6px' : '5px 9px'};
    color: ${(props): string => props.theme.textColorSecondary};
    font-size: ${props => props.$compact ? 'clamp(9px, 1.8cqw, 12px)' : '11px'};
    line-height: 1.4;
    background: ${(props): string => props.theme.bgColorCommon};
    border: 1px solid ${(props): string => props.theme.borderColorLight};
    border-radius: 4px;
    box-shadow: ${props => props.$compact ? 'none' : props.theme.boxShadow};
    user-select: none;
`;

const AllocationLineLegendItem = styled.button<{ $visible: boolean }>`
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0;
    color: inherit;
    font: inherit;
    line-height: inherit;
    white-space: nowrap;
    background: transparent;
    border: none;
    cursor: pointer;
    opacity: ${(props): number => props.$visible ? 1 : 0.4};

    &:hover { opacity: ${(props): number => props.$visible ? 0.75 : 0.55}; }
    &:focus-visible { outline: 2px solid ${(props): string => props.theme.primaryColor}; outline-offset: 2px; }
`;

const AllocationLineLegendMark = styled.span<{ $color: string }>`
    width: 18px;
    border-top: 2px solid ${(props): string => props.$color};
`;

const BlockMarkerShortcutHint = styled.div<{ $markerColor: string }>`
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 4;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 26px;
    padding: 3px 8px;
    box-sizing: border-box;
    color: ${(props): string => props.theme.textColorSecondary};
    font-size: 11px;
    line-height: 18px;
    background: ${(props): string => props.theme.bgColorCommon};
    border: 1px solid ${(props): string => props.theme.borderColorLight};
    border-radius: 4px;
    box-shadow: ${(props): string => props.theme.boxShadow};
    pointer-events: none;
    user-select: none;

    svg {
        width: 17px;
        height: 16px;
        color: ${(props): string => props.$markerColor};
        flex: 0 0 auto;
    }
`;

const ShortcutKey = styled.kbd`
    min-width: 18px;
    padding: 0 4px;
    color: ${(props): string => props.theme.textColorPrimary};
    font-family: inherit;
    font-size: 10px;
    font-weight: 600;
    line-height: 16px;
    text-align: center;
    background: ${(props): string => props.theme.bgColorLight};
    border: 1px solid ${(props): string => props.theme.borderColor};
    border-radius: 3px;
`;

export const MemoryBlockDiagram = observer(({
    session,
    onResetTransform,
    enhancedControls = false,
    plotAspectRatio,
    compact = false,
    compactToolbarAction,
    windowKey = -1,
    onSelectBlock,
    onSelectTimestamp,
    pickEventOnPlot = false,
    previewAllocation,
    timeMarkers = [],
    onRemoveTimeMarker = (): void => undefined,
    onUpdateTimeMarker = (): void => undefined,
    onLocateTimeMarker = (): void => undefined,
    onClearTimeMarkers = (): void => undefined,
    onTransformChange,
}: {
    session: Session;
    enhancedControls?: boolean;
    plotAspectRatio?: number;
    compact?: boolean;
    compactToolbarAction?: React.ReactNode;
    windowKey?: number;
    onSelectBlock?: (selectionVersion: number, source: 'click' | 'locate') => void;
    pickEventOnPlot?: boolean;
    previewAllocation?: number;
    onSelectTimestamp?: (timestamp: number, point?: BlockHitPoint) => void;
    timeMarkers?: readonly SnapshotEventMarker[];
    onRemoveTimeMarker?: (id: number) => void;
    onUpdateTimeMarker?: (id: number, updates: Partial<Pick<SnapshotEventMarker, 'label' | 'color' | 'hidden'>>) => void;
    onLocateTimeMarker?: (id: number) => void;
    onClearTimeMarkers?: () => void;
    onResetTransform?: () => void;
    onTransformChange?: (transform: RenderOptions['transform'], source?: TransformChangeSource) => void;
}): JSX.Element => {
    const { hoverItem: workerHoverItem, setMarkerHoverHighlight: workerSetMarkerHoverHighlight, setBlockGraphLayerVisibility: workerSetBlockGraphLayerVisibility, transform: workerTransform, resizeCanvas: workerResizeCanvas, clickItem: workerClickItem, selectBlockById: workerSelectBlockById, initCanvas: workerInitCanvas } = getBlockRenderer(session);

    const { t } = useTranslation('leaks');
    const containerRef = useRef<HTMLDivElement>(null);
    const ref = useRef<HTMLCanvasElement>(null);
    const [pickSurface, setPickSurface] = useState<HTMLButtonElement | null>(null);
    const eventAxisOffset = onSelectTimestamp === undefined || pickEventOnPlot ? 0 : SNAPSHOT_EVENT_AXIS_OFFSET;
    const eventAxisOffsetRef = useRef(eventAxisOffset);
    eventAxisOffsetRef.current = eventAxisOffset;
    const [xZoomMode, setXZoomMode] = useState(DEFAULT_X_ZOOM_MODE);
    const xZoomModeRef = useRef(DEFAULT_X_ZOOM_MODE);
    const lifecycleDataContextKey = session.getLifecycleMemoryMarkerContextKey();
    const lifecycleGraphDataContextKey = `${lifecycleDataContextKey}:${windowKey}`;
    const previousDataContextKeyRef = useRef<string | null>(null);
    const [markerManagerContextKey, setMarkerManagerContextKey] = useState<string | null>(null);
    const markerManagerOpen = markerManagerContextKey === lifecycleDataContextKey;
    const closeMarkerManagement = useCallback((): void => setMarkerManagerContextKey(null), []);
    const [timeMarkerManagerKey, setTimeMarkerManagerKey] = useState<string | null>(null);
    const timeMarkerManagerOpen = timeMarkerManagerKey === lifecycleGraphDataContextKey;
    const closeTimeMarkerManagement = useCallback((): void => setTimeMarkerManagerKey(null), []);
    const [layerVisibility, setLayerVisibility] = useState<LifecycleGraphLayerVisibility>({
        ...DEFAULT_LAYER_VISIBILITY,
    });
    const [allocationLineVisibility, setAllocationLineVisibility] = useState<AllocationLineVisibility>({
        ...DEFAULT_ALLOCATION_LINE_VISIBILITY,
    });
    const visibleAllocationLineStyles = ALLOCATION_LINE_STYLES.filter(
        style => session.allocationData.allocationLineAvailability?.[style.key] === true,
    ).map(style => (
        // HOST 的 reservedLine 存的是 used（采集累计用量），不是 PTA 缓存；旧版 total 已在解析时刷为 used。
        style.key === 'reservedLine' && isHostMemoryEventType(session.eventType)
            ? { ...style, labelKey: 'hostUsedLineLegend' }
            : style
    ));
    const layerVisibilityRef = useRef(layerVisibility);
    const allocationLineVisibilityRef = useRef(allocationLineVisibility);
    const isDragging = useRef(false);
    const isClick = useRef(false);
    const dragStartPoint = useRef({ x: 0, y: 0 });
    const lastPointerPosition = useRef<{ x: number; y: number } | null>(null);
    const markerIdSequence = useRef(0);
    const plotInteractionActive = useRef(false);
    const [pointerInsidePlot, setPointerInsidePlot] = useState(false);
    const progressiveRenderPercent = session.progressiveTotalEventCount > 0
        ? Math.min(session.loadingBlocks ? 99 : 100, Math.floor(
            session.progressiveRenderedEventCount * 100 / session.progressiveTotalEventCount,
        ))
        : 0;
    const pointerInsideCurrentData = pointerInsidePlot &&
        previousDataContextKeyRef.current === lifecycleGraphDataContextKey;
    const hoveredBlockBaseline = pointerInsideCurrentData && enhancedControls &&
        layerVisibility.blocks && layerVisibility.markers
        ? getLifecycleMarkerBaseline(session.leaksWorkerInfo.hoverItem)
        : null;
    const hoveredBlockMarker = hoveredBlockBaseline === null
        ? null
        : findLifecycleBlockMarkerAtMemory(
            session.getLifecycleMemoryMarkers(),
            hoveredBlockBaseline,
            session.leaksWorkerInfo.hoverItem?.id,
        );
    const hoveredBlockMarkerHint = hoveredBlockMarker === null
        ? 'createHoveredBlockMarkerHint'
        : hoveredBlockMarker.hidden === true
            ? 'restoreHoveredBlockMarkerHint'
            : 'removeHoveredBlockMarkerHint';
    const hoveredBlockColor = hoveredBlockBaseline === null || session.leaksWorkerInfo.hoverItem === null
        ? null
        : getColorStringByAddr(session.leaksWorkerInfo.hoverItem.addr);

    const openMarkerManagement = (): void => {
        closeTimeMarkerManagement();
        setMarkerManagerContextKey(lifecycleDataContextKey);
    };

    const clearBlockHover = (): void => {
        plotInteractionActive.current = false;
        setPointerInsidePlot(false);
        isDragging.current = false;
        isClick.current = false;
        lastPointerPosition.current = null;
        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = null;
            session.markLineInfo.block = { x: -1, y: -1 };
            session.markLineInfo.stack = { x: -1, y: -1 };
        });
        workerHoverItem({ clientX: -1, clientY: -1 });
        workerSetMarkerHoverHighlight({ active: false });
    };

    const publishCanvasLayerVisibility = (
        layers: LifecycleGraphLayerVisibility = layerVisibilityRef.current,
        allocationLines: AllocationLineVisibility = allocationLineVisibilityRef.current,
    ): void => {
        workerSetBlockGraphLayerVisibility({
            visibility: {
                blocks: layers.blocks,
                overview: layers.overview,
                allocationLines,
            },
        });
    };

    const toggleLayerVisibility = (layer: LifecycleGraphLayer): void => {
        const next = { ...layerVisibilityRef.current, [layer]: !layerVisibilityRef.current[layer] };
        layerVisibilityRef.current = next;
        setLayerVisibility(next);
        if (layer === 'blocks' && !next.blocks) {
            clearBlockHover();
        }
        if (layer === 'blocks' || layer === 'overview') {
            publishCanvasLayerVisibility(next);
        }
        if (layer === 'markers' && !next.markers) {
            closeMarkerManagement();
            workerSetMarkerHoverHighlight({ active: false });
        }
        if (layer === 'timeMarkers' && !next.timeMarkers) {
            closeTimeMarkerManagement();
        }
    };

    const toggleAllocationLineVisibility = (key: AllocationLineKey): void => {
        const next = {
            ...allocationLineVisibilityRef.current,
            [key]: !allocationLineVisibilityRef.current[key],
        };
        allocationLineVisibilityRef.current = next;
        setAllocationLineVisibility(next);
        publishCanvasLayerVisibility(layerVisibilityRef.current, next);
    };

    const createMemoryMarker = (
        memoryBytes: number,
        source: LifecycleMemoryMarkerSource = 'custom',
        color?: string,
        blockId?: number,
    ): void => {
        const { minSize, maxSize } = session.leaksWorkerInfo.sizeInfo;
        if (
            !Number.isFinite(memoryBytes) ||
            memoryBytes < minSize ||
            memoryBytes > maxSize
        ) {
            return;
        }
        markerIdSequence.current += 1;
        session.addLifecycleMemoryMarker(
            memoryBytes,
            `memory-marker-${Date.now()}-${markerIdSequence.current}`,
            source,
            color,
            blockId,
        );
    };

    const resetTransform = (): void => {
        runInAction(() => {
            session.leaksWorkerInfo.renderOptions.transform = { ...DEFAULT_TRANSFORM };
            session.markLineInfo.block = { x: -1, y: -1 };
            session.markLineInfo.stack = { x: -1, y: -1 };
        });
        workerTransform({ transform: { ...DEFAULT_TRANSFORM } });
        workerHoverItem({ clientX: -1, clientY: -1 });
        onResetTransform?.();
    };

    const toggleXZoomMode = (): void => {
        setXZoomMode(mode => {
            const nextMode = !mode;
            xZoomModeRef.current = nextMode;
            return nextMode;
        });
    };

    const setZoomMode = (mode: LifecycleZoomMode): void => {
        const horizontal = mode === 'horizontal';
        xZoomModeRef.current = horizontal;
        setXZoomMode(horizontal);
    };

    const applyTransform = (transform: RenderOptions['transform'], source: TransformChangeSource): void => {
        runInAction(() => {
            session.leaksWorkerInfo.renderOptions.transform = transform;
        });
        workerTransform({ transform });
        onTransformChange?.(transform, source);
    };

    const leftInset = compact ? COMPACT_AXIS_LEFT : `${BLOCK_DIAGRAM_OFFSET_LEFT}px`;
    const rightInset = compact ? COMPACT_GRAPH_LAYOUT.right : BLOCK_DIAGRAM_OFFSET_RIGHT;
    const axisHeight = compact ? COMPACT_GRAPH_LAYOUT.top + COMPACT_GRAPH_LAYOUT.bottom : 50;
    const plotWidth = (container: HTMLDivElement, width: number): number => {
        const padding = compact
            ? parseFloat(getComputedStyle(container).getPropertyValue('--lifecycle-axis-left')) || COMPACT_GRAPH_LAYOUT.left
            : BLOCK_DIAGRAM_OFFSET_LEFT;
        return Math.floor(width - padding - rightInset);
    };
    const handleResize = (): void => {
        if (ref.current === null || containerRef.current === null) {
            return;
        }
        const containerRect = containerRef.current.getBoundingClientRect();
        const width = plotWidth(containerRef.current, containerRect.width);
        const height = Math.floor(containerRect.height - axisHeight - eventAxisOffsetRef.current);
        if (compact && (width <= 0 || height <= 0)) return;
        const viewport = { width: Math.max(1, width), height: Math.max(1, height) };
        const options = session.leaksWorkerInfo.renderOptions;
        if (compact && options.viewport.width === width && options.viewport.height === height) return;
        const transform = compact ? scaleViewportTranslation(options.transform, options.viewport, viewport) : undefined;
        runInAction(() => {
            options.viewport = viewport;
            if (transform) options.transform = transform;
        });
        workerResizeCanvas(viewport);
        if (transform) workerTransform({ transform });
    };

    const previewPickBlock = (x: number, y: number, rect: DOMRect, positionOnly: boolean): void => {
        const { viewport } = session.leaksWorkerInfo.renderOptions;
        if (positionOnly || rect.width <= 0 || rect.height <= 0) {
            workerHoverItem({ clientX: -1, clientY: -1 });
            return;
        }
        workerHoverItem({
            clientX: x * viewport.width / rect.width,
            clientY: (rect.height - y) * viewport.height / rect.height,
        });
    };

    const handlePickModifier = (ev: KeyboardEvent): void => {
        const pointer = lastPointerPosition.current;
        if (pickSurface && ev.key === 'Shift' && !ev.repeat && pointer && ref.current) {
            previewPickBlock(pointer.x, pointer.y, ref.current.getBoundingClientRect(), ev.shiftKey);
        }
    };

    const handleWheel = (ev: WheelEvent): void => {
        ev.preventDefault();

        if (ref.current === null) {
            return;
        }

        const rect = ref.current.getBoundingClientRect();

        // 计算鼠标相对于画布的坐标
        const mouseX = ev.clientX - rect.left;
        const mouseY = rect.height - (ev.clientY - rect.top);

        const currentTransform = session.leaksWorkerInfo.renderOptions.transform;
        const onlyScaleX = ev.shiftKey || (!ev.ctrlKey && xZoomModeRef.current);
        const direction = ev.deltaY > 0 ? -1 : 1; // -1: 缩小, +1: 放大
        const transform = calculateLifecycleZoomTransform({
            transform: currentTransform,
            limits: getLifecycleZoomLimits(session.leaksWorkerInfo.renderOptions.viewport,
                session.leaksWorkerInfo.renderOptions.zoom, session.leaksWorkerInfo.sizeInfo.minSize),
            viewport: { width: rect.width, height: rect.height },
            anchorX: mouseX,
            anchorY: mouseY,
            direction,
            onlyScaleX,
        });
        lastPointerPosition.current = { x: mouseX, y: rect.height - mouseY };
        applyTransform(transform, 'wheel');
        if (ev.currentTarget === pickSurface) previewPickBlock(mouseX, rect.height - mouseY, rect, ev.shiftKey);
    };

    const handleMouseDown = (ev: MouseEvent): void => {
        if (ref.current === null) {
            return;
        }
        if (ev.button === 1) {
            ev.preventDefault();
            (ev.currentTarget as HTMLElement).focus({ preventScroll: true });
            resetTransform();
            return;
        }
        if (ev.button !== 0) {
            return;
        }
        (ev.currentTarget as HTMLElement).focus({ preventScroll: true });
        isClick.current = true;
        const rect = ref.current.getBoundingClientRect();
        dragStartPoint.current = {
            x: ev.clientX - rect.left,
            y: ev.clientY - rect.top,
        };
    };

    const handleMouseUp = (): void => {
        isDragging.current = false;
    };

    const handleCanvasFocus = (): void => {
        plotInteractionActive.current = true;
    };

    const handleCanvasMouseEnter = (): void => {
        plotInteractionActive.current = true;
        setPointerInsidePlot(true);
    };

    const handleMouseLeave = (ev: MouseEvent): void => {
        (ev.currentTarget as HTMLElement).blur();
        clearBlockHover();
    };

    const handleMouseMove = (ev: MouseEvent): void => {
        if (ref.current === null) {
            return;
        }
        (ev.currentTarget as HTMLElement).focus({ preventScroll: true });
        const rect = ref.current.getBoundingClientRect();
        const currentX = ev.clientX - rect.left;
        const currentY = ev.clientY - rect.top;
        lastPointerPosition.current = { x: currentX, y: currentY };
        plotInteractionActive.current = true;
        setPointerInsidePlot(true);

        if (isClick.current) {
            const moved = Math.abs(currentX - dragStartPoint.current.x) > 1 ||
                          Math.abs(currentY - dragStartPoint.current.y) > 1;
            if (moved) {
                isClick.current = false;
                isDragging.current = true;
            }
        }
        if (!isDragging.current) {
            if (ev.currentTarget === pickSurface) {
                previewPickBlock(currentX, currentY, rect, ev.shiftKey);
                return;
            }
            if (layerVisibilityRef.current.blocks) {
                workerHoverItem({ clientX: currentX, clientY: rect.height - currentY });
            }
            runInAction(() => {
                session.markLineInfo.block = { x: currentX, y: currentY };
            });
            return;
        }
        runInAction(() => {
            session.markLineInfo.block = { x: -1, y: -1 };
        });

        const currentTransform = session.leaksWorkerInfo.renderOptions.transform;
        const deltaX = currentX - dragStartPoint.current.x;
        const deltaY = currentY - dragStartPoint.current.y;
        const transform = calculateLifecyclePanTransform(
            currentTransform,
            { width: rect.width, height: rect.height },
            deltaX,
            -deltaY,
        );
        applyTransform(transform, 'drag');

        dragStartPoint.current = { x: currentX, y: currentY };
    };

    const handleClick = (ev: MouseEvent): void => {
        if (ref.current === null) {
            return;
        }
        if (ev.currentTarget === pickSurface) {
            // The picker consumes primary clicks. A drag only moves the viewport.
            if (!isClick.current && ev.detail > 0) ev.preventDefault();
            isClick.current = false;
            return;
        }
        if (isClick.current) {
            isClick.current = false;
            if (!layerVisibilityRef.current.blocks) {
                return;
            }
            const rect = ref.current.getBoundingClientRect();
            const selectionVersion = session.selectionVersion + 1;
            onSelectBlock?.(selectionVersion, 'click');
            runInAction(() => {
                session.selectionVersion = selectionVersion;
            });
            workerClickItem({ clientX: ev.clientX - rect.left, clientY: rect.height - (ev.clientY - rect.top), selectionVersion });
        }
    };

    const handleKeyDown = (ev: KeyboardEvent): void => {
        if (ref.current === null || isEditableKeyboardTarget(ev.target) || ev.isComposing) {
            return;
        }

        const rect = ref.current.getBoundingClientRect();
        if ((ev.ctrlKey || ev.shiftKey) && ['+', '=', '-', '_'].includes(ev.key)) {
            ev.preventDefault();
            const direction = ev.key === '-' || ev.key === '_' ? -1 : 1;
            const onlyScaleX = ev.shiftKey && !ev.ctrlKey;
            const pointer = lastPointerPosition.current;
            const mouseX = pointer?.x ?? rect.width / 2;
            const mouseY = pointer === null ? rect.height / 2 : rect.height - pointer.y;
            const currentTransform = session.leaksWorkerInfo.renderOptions.transform;
            const transform = calculateLifecycleZoomTransform({
                transform: currentTransform,
                limits: getLifecycleZoomLimits(session.leaksWorkerInfo.renderOptions.viewport,
                    session.leaksWorkerInfo.renderOptions.zoom, session.leaksWorkerInfo.sizeInfo.minSize),
                viewport: { width: rect.width, height: rect.height },
                anchorX: mouseX,
                anchorY: mouseY,
                direction,
                onlyScaleX,
            });
            applyTransform(transform, 'keyboard');
            return;
        }

        const hasModifier = ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey;
        if (!hasModifier && ev.currentTarget === pickSurface && ['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
        if (!hasModifier && ev.key.toLowerCase() === 'r') {
            ev.preventDefault();
            resetTransform();
            return;
        }
        if (!hasModifier && ev.key.toLowerCase() === 'h') {
            ev.preventDefault();
            toggleXZoomMode();
            return;
        }

        const currentTransform = session.leaksWorkerInfo.renderOptions.transform;
        let newTransformX = 0;
        let newTransformY = 0;
        const action = resolveLifecycleKeyboardAction(ev, enhancedControls);
        if (action === 'add-marker') {
            const baseline = getLifecycleMarkerBaseline(session.leaksWorkerInfo.hoverItem);
            if (!layerVisibilityRef.current.blocks || !layerVisibilityRef.current.markers ||
                !plotInteractionActive.current || baseline === null) {
                return;
            }
            ev.preventDefault();
            const existingMarker = findLifecycleBlockMarkerAtMemory(
                session.getLifecycleMemoryMarkers(),
                baseline,
                session.leaksWorkerInfo.hoverItem?.id,
            );
            if (existingMarker === null) {
                createMemoryMarker(
                    baseline,
                    'block',
                    hoveredBlockColor ?? undefined,
                    session.leaksWorkerInfo.hoverItem?.id,
                );
            } else if (existingMarker.hidden === true) {
                session.updateLifecycleMemoryMarkerPresentation(existingMarker.id, { hidden: false });
            } else {
                session.deleteLifecycleMemoryMarker(existingMarker.id);
            }
            return;
        }
        if (action === 'zoom-x-in' || action === 'zoom-x-out' || action === 'zoom-all-in' || action === 'zoom-all-out') {
            ev.preventDefault();
            const pointer = lastPointerPosition.current;
            const transform = calculateLifecycleZoomTransform({
                transform: currentTransform,
                limits: getLifecycleZoomLimits(session.leaksWorkerInfo.renderOptions.viewport,
                    session.leaksWorkerInfo.renderOptions.zoom, session.leaksWorkerInfo.sizeInfo.minSize),
                viewport: { width: rect.width, height: rect.height },
                anchorX: pointer?.x ?? rect.width / 2,
                anchorY: pointer === null ? rect.height / 2 : rect.height - pointer.y,
                direction: action === 'zoom-x-in' || action === 'zoom-all-in' ? 1 : -1,
                onlyScaleX: action === 'zoom-x-in' || action === 'zoom-x-out',
            });
            applyTransform(transform, 'keyboard');
            return;
        }

        if (action !== null) {
            ev.preventDefault();
            if (action === 'pan-left') newTransformX = BASE_MOVE_STEP * currentTransform.scaleX;
            if (action === 'pan-right') newTransformX = -BASE_MOVE_STEP * currentTransform.scaleX;
            if (action === 'pan-up') newTransformY = -BASE_MOVE_STEP * currentTransform.scaleY;
            if (action === 'pan-down') newTransformY = BASE_MOVE_STEP * currentTransform.scaleY;
        } else {
            return;
        }

        const currentMousePosition = session.markLineInfo.block;
        workerHoverItem({ clientX: currentMousePosition.x, clientY: rect.height - currentMousePosition.y });
        runInAction(() => {
            session.markLineInfo.block = { ...currentMousePosition };
        });
        const transform = calculateLifecyclePanTransform(
            currentTransform,
            { width: rect.width, height: rect.height },
            newTransformX,
            newTransformY,
        );
        applyTransform(transform, 'keyboard');
    };

    const handleHostZoomShortcut = (ev: KeyboardEvent): void => {
        if (
            !isLifecycleHostZoomShortcut(ev, plotInteractionActive.current) ||
            isEditableKeyboardTarget(ev.target) ||
            ev.isComposing
        ) {
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        handleKeyDown(ev);
    };

    useEffect(() => {
        xZoomModeRef.current = xZoomMode;
    }, [xZoomMode]);

    useEffect(() => {
        if (previousDataContextKeyRef.current === lifecycleGraphDataContextKey) {
            return;
        }
        previousDataContextKeyRef.current = lifecycleGraphDataContextKey;
        const defaultLayerVisibility = { ...DEFAULT_LAYER_VISIBILITY };
        const defaultAllocationLineVisibility = { ...DEFAULT_ALLOCATION_LINE_VISIBILITY };
        layerVisibilityRef.current = defaultLayerVisibility;
        allocationLineVisibilityRef.current = defaultAllocationLineVisibility;
        setLayerVisibility(defaultLayerVisibility);
        setAllocationLineVisibility(defaultAllocationLineVisibility);
        xZoomModeRef.current = DEFAULT_X_ZOOM_MODE;
        setXZoomMode(DEFAULT_X_ZOOM_MODE);
        publishCanvasLayerVisibility(defaultLayerVisibility, defaultAllocationLineVisibility);
        resetTransform();
        closeMarkerManagement();
        clearBlockHover();
    }, [lifecycleGraphDataContextKey]);
    const renderResetTooltip = (): JSX.Element => <GraphShortcutTip>
        <GraphShortcutTitle>
            {t('resetView')}
            <GraphShortcutActions><GraphKeycap>R</GraphKeycap><span>/</span><GraphMouseIcon /></GraphShortcutActions>
        </GraphShortcutTitle>
    </GraphShortcutTip>;

    useEffect(() => {
        const targetBlockId = session.pendingBlockLocateId;
        if (targetBlockId === null) {
            return;
        }
        if (!compact) {
            document.querySelector('[data-testid="blockDiagramPanel"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        const selectionVersion = session.selectionVersion + 1;
        onSelectBlock?.(selectionVersion, 'locate');
        runInAction(() => {
            session.selectionVersion = selectionVersion;
            session.pendingBlockLocateId = null;
        });
        workerSelectBlockById({ blockId: targetBlockId, selectionVersion });
    }, [session.pendingBlockLocateId]);

    useEffect(() => {
        if (ref.current === null || containerRef.current === null) {
            return;
        }
        const canvas = ref.current;
        try {
            const containerRect = containerRef.current.getBoundingClientRect();
            const width = Math.max(1, plotWidth(containerRef.current, containerRect.width));
            const height = Math.max(1, Math.floor(containerRect.height - axisHeight - eventAxisOffsetRef.current));

            runInAction(() => {
                session.leaksWorkerInfo.renderOptions.viewport = { width, height };
            });
            workerInitCanvas({ canvas, width, height });
            if (compact) workerResizeCanvas({ width, height });
        } catch (_e) {
            // 进入这里，说明画布已经离屏代理，不需要做额外处理
        }
        handleResize();
        if (!compact || typeof ResizeObserver === 'undefined') return;
        const resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(containerRef.current);
        return () => resizeObserver.disconnect();
    }, []);

    useEffect(() => {
        if (ref.current === null || containerRef.current === null) {
            return;
        }
        // The event picker covers the canvas. Bind the same navigation gestures to the active input surface.
        const inputSurface: HTMLElement = pickSurface ?? ref.current;
        inputSurface.tabIndex = 0;
        pickSurface?.focus({ preventScroll: true });

        window.addEventListener('resize', handleResize);
        window.addEventListener('blur', clearBlockHover);
        window.addEventListener('keydown', handleHostZoomShortcut, true);
        const clearWhenDocumentHidden = (): void => {
            if (document.visibilityState === 'hidden') {
                clearBlockHover();
            }
        };
        document.addEventListener('visibilitychange', clearWhenDocumentHidden);

        inputSurface.addEventListener('wheel', handleWheel, { passive: false, capture: true });
        inputSurface.addEventListener('mousedown', handleMouseDown);
        inputSurface.addEventListener('auxclick', handleMouseDown);
        inputSurface.addEventListener('mousemove', handleMouseMove);
        inputSurface.addEventListener('mouseenter', handleCanvasMouseEnter);
        inputSurface.addEventListener('mouseup', handleMouseUp);
        inputSurface.addEventListener('mouseleave', handleMouseLeave);
        inputSurface.addEventListener('blur', clearBlockHover);
        inputSurface.addEventListener('focus', handleCanvasFocus);
        inputSurface.addEventListener('click', handleClick);
        inputSurface.addEventListener('keydown', handleKeyDown);
        pickSurface?.addEventListener('keydown', handlePickModifier);
        pickSurface?.addEventListener('keyup', handlePickModifier);

        return () => {
            plotInteractionActive.current = false;
            isClick.current = false;
            isDragging.current = false;
            lastPointerPosition.current = null;
            if (pickSurface) clearBlockHover();
            else workerSetMarkerHoverHighlight({ active: false });
            window.removeEventListener('resize', handleResize);
            window.removeEventListener('blur', clearBlockHover);
            window.removeEventListener('keydown', handleHostZoomShortcut, true);
            document.removeEventListener('visibilitychange', clearWhenDocumentHidden);

            inputSurface.removeEventListener('wheel', handleWheel, { capture: true });
            inputSurface.removeEventListener('mousedown', handleMouseDown);
            inputSurface.removeEventListener('auxclick', handleMouseDown);
            inputSurface.removeEventListener('mousemove', handleMouseMove);
            inputSurface.removeEventListener('mouseenter', handleCanvasMouseEnter);
            inputSurface.removeEventListener('mouseup', handleMouseUp);
            inputSurface.removeEventListener('mouseleave', handleMouseLeave);
            inputSurface.removeEventListener('blur', clearBlockHover);
            inputSurface.removeEventListener('focus', handleCanvasFocus);
            inputSurface.removeEventListener('click', handleClick);
            inputSurface.removeEventListener('keydown', handleKeyDown);
            pickSurface?.removeEventListener('keydown', handlePickModifier);
            pickSurface?.removeEventListener('keyup', handlePickModifier);
        };
    }, [pickSurface]);

    const legend = layerVisibility.overview && visibleAllocationLineStyles.length > 0
        ? <AllocationLineLegend $compact={compact} data-testid="allocationLineLegend">
            {visibleAllocationLineStyles.map(style => {
                const visible = allocationLineVisibility[style.key];
                return <AllocationLineLegendItem
                    key={style.key}
                    type="button"
                    $visible={visible}
                    aria-pressed={visible}
                    data-testid={`allocationLineLegend-${style.key}`}
                    onClick={(event): void => {
                        event.stopPropagation();
                        toggleAllocationLineVisibility(style.key);
                    }}
                >
                    <AllocationLineLegendMark $color={style.color} aria-hidden="true" />
                    <span>{t(style.labelKey)}</span>
                </AllocationLineLegendItem>;
            })}
        </AllocationLineLegend>
        : <></>;
    const legacyToolbarHeight = enhancedControls ? 0 : compact ? COMPACT_GRAPH_LAYOUT.toolbar : TOOLBAR_HEIGHT;

    const height = plotAspectRatio === undefined
        ? `${530 + eventAxisOffset}px`
        : `calc(${axisHeight + eventAxisOffset}px + max(1px, (100cqw - ${leftInset} - ${rightInset}px) / ${plotAspectRatio}))`;
    const graphHeight = `calc(${height} + ${legacyToolbarHeight}px)`;
    return <div style={{ width: '100%', height: graphHeight, boxSizing: 'border-box' }}>
        {!enhancedControls
            ? <>
                <GraphToolbarTooltipStyle />
                <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, height: legacyToolbarHeight }}>
                    {compact && <div style={{ flex: 1, minWidth: 0, paddingLeft: 4 }}>{legend}</div>}
                    <GraphToolbar style={{ position: 'static' }}>
                        <Tooltip title={renderResetTooltip()} placement="topRight" overlayClassName={graphToolbarTooltipClassName} mouseEnterDelay={0} mouseLeaveDelay={0}>
                            <button type="button" aria-label={`${t('resetView')}`} onClick={resetTransform}>
                                <OneToOneOutlined />
                            </button>
                        </Tooltip>
                        <Tooltip title={<LifecycleZoomModeTooltip zoomMode={xZoomMode ? 'horizontal' : 'proportional'} />} placement="topRight" overlayClassName={graphToolbarTooltipClassName} mouseEnterDelay={0} mouseLeaveDelay={0}>
                            <button
                                type="button"
                                aria-label={xZoomMode ? t('switchToProportionalZoom') : t('switchToHorizontalZoom')}
                                onClick={toggleXZoomMode}
                            >
                                <LifecycleZoomModeIcon zoomMode={xZoomMode ? 'horizontal' : 'proportional'} />
                            </button>
                        </Tooltip>
                    </GraphToolbar>
                    {compactToolbarAction}
                </div>
            </>
            : <></>}
        <div
            data-testid="blockDiagramSection"
            data-loading-blocks={String(session.loadingBlocks)}
            data-loading-overview={String(session.loadingOverview)}
            data-blocking-spinner-visible={String(session.loadingBlocks && !session.progressiveBlocksVisible)}
            data-progressive-loading-visible={String(session.loadingBlocks && session.progressiveBlocksVisible)}
            data-graph-max-size={String(session.leaksWorkerInfo.sizeInfo.maxSize)}
            data-progressive-visible={String(session.progressiveBlocksVisible)}
            data-progressive-batch-count={String(session.progressiveRenderedBatchCount)}
            data-progressive-instance-count={String(session.progressiveRenderedInstanceCount)}
            data-progressive-rendered-event-count={String(session.progressiveRenderedEventCount)}
            data-progressive-total-event-count={String(session.progressiveTotalEventCount)}
            data-progressive-render-percent={String(progressiveRenderPercent)}
            data-progressive-first-batch-count={String(session.progressiveFirstRenderedBatchCount)}
            data-progressive-first-instance-count={String(session.progressiveFirstRenderedInstanceCount)}
            data-block-layer-visible={String(layerVisibility.blocks)}
            data-overview-layer-visible={String(layerVisibility.overview)}
            data-marker-layer-visible={String(layerVisibility.markers)}
            ref={containerRef}
            style={{
                width: '100%',
                height,
                paddingLeft: leftInset,
                paddingRight: rightInset,
                paddingTop: (compact ? COMPACT_GRAPH_LAYOUT.top : 20) + eventAxisOffset,
                boxSizing: 'border-box',
            }}
        >
            <div style={{ position: 'relative' }}>
                {enhancedControls
                    ? <LifecycleGraphToolbar
                        key={lifecycleDataContextKey}
                        zoomMode={xZoomMode ? 'horizontal' : 'proportional'}
                        layerVisibility={layerVisibility}
                        onZoomModeChange={setZoomMode}
                        onReset={resetTransform}
                        onLayerVisibilityChange={toggleLayerVisibility}
                        markerManagerOpen={markerManagerOpen}
                        onMarkerManagementOpen={openMarkerManagement}
                        onMarkerManagementClose={closeMarkerManagement}
                        timeMarkerManagerOpen={timeMarkerManagerOpen}
                        onTimeMarkerManagementOpen={onSelectTimestamp === undefined
                            ? undefined
                            : (): void => {
                                closeMarkerManagement();
                                setTimeMarkerManagerKey(lifecycleGraphDataContextKey);
                            }}
                        onTimeMarkerManagementClose={closeTimeMarkerManagement}
                    />
                    : <></>}
                <Axis session={session} compact={compact} />
                <LifecycleCanvas
                    data-lifecycle-canvas
                    ref={ref}
                />
                {!compact && legend}
                <MarkLineBlock session={session} />
                {layerVisibility.timeMarkers && (onSelectTimestamp !== undefined || timeMarkers.length > 0)
                    ? <SnapshotEventFlag key={lifecycleGraphDataContextKey} session={session} markers={timeMarkers} pickOnPlot={pickEventOnPlot}
                        plotSurfaceRef={setPickSurface} previewAllocation={previewAllocation}
                        onSelect={onSelectTimestamp} onActivate={onLocateTimeMarker} onRemove={onRemoveTimeMarker} />
                    : null}
                {enhancedControls && layerVisibility.markers
                    ? <LifecycleMemoryMarkerOverlay
                        session={session}
                        onCreateMarker={createMemoryMarker}
                        onMarkerHoverChange={(marker): void => {
                            workerSetMarkerHoverHighlight({
                                active: marker !== null,
                                blockId: marker?.source === 'block' ? marker.blockId : undefined,
                            });
                        }}
                        onGapHoverChange={(active, blockIds): void => {
                            workerSetMarkerHoverHighlight({ active, blockIds });
                        }}
                        blockPreview={hoveredBlockBaseline === null || hoveredBlockColor === null ||
                            (hoveredBlockMarker !== null && hoveredBlockMarker.hidden !== true)
                            ? null
                            : { memoryBytes: hoveredBlockBaseline, color: hoveredBlockColor }}
                    />
                    : <></>}
                {enhancedControls && markerManagerOpen
                    ? <LifecycleMemoryMarkerManager session={session} onClose={closeMarkerManagement} />
                    : <></>}
                {enhancedControls && timeMarkerManagerOpen
                    ? <SnapshotEventMarkerManager markers={timeMarkers} onClose={closeTimeMarkerManagement}
                        onRemove={onRemoveTimeMarker} onUpdate={onUpdateTimeMarker} onClear={onClearTimeMarkers} />
                    : null}
                {layerVisibility.blocks ? <HoverItem session={session} /> : <></>}
                {hoveredBlockBaseline === null
                    ? <></>
                    : <BlockMarkerShortcutHint
                        data-testid="blockMarkerShortcutHint"
                        $markerColor={hoveredBlockColor ?? DEFAULT_LIFECYCLE_MEMORY_MARKER_COLOR}
                        aria-label={`${t('blockMarkerShortcutPress')} K ${t(hoveredBlockMarkerHint)}`}
                    >
                        <span>{t('blockMarkerShortcutPress')}</span>
                        <ShortcutKey>K</ShortcutKey>
                        <span>{t(hoveredBlockMarkerHint)}</span>
                        <TimelineFlagIcon aria-hidden="true" />
                    </BlockMarkerShortcutHint>}
                {session.loadingBlocks && session.progressiveBlocksVisible
                    ? <ProgressiveLoadingStatus
                        data-testid="progressiveBlockLoading"
                        role="progressbar"
                        aria-label={t('rendering')}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progressiveRenderPercent}
                    >
                        <Spin size="small" />
                        <span>{`${t('rendering')} ${progressiveRenderPercent}%`}</span>
                    </ProgressiveLoadingStatus>
                    : <></>}
                <Loading
                    style={{
                        position: 'absolute',
                        inset: 0,
                        boxSizing: 'border-box',
                        background: session.progressiveBlocksVisible ? 'transparent' : undefined,
                    }}
                    loading={session.loadingBlocks && !session.progressiveBlocksVisible}
                />
            </div>
        </div>
    </div>;
});

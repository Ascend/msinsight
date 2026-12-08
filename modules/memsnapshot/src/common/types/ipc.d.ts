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

interface InitCanvasPayload {
    type: 'initCanvas';
    canvas: OffscreenCanvas | HTMLCanvasElement;
    width: number;
    height: number;
    devicePixelRatio: number;
};

interface SetMemoryBlocksDataPayload {
    type: 'setMemoryBlockData';
    generation: number;
    data: RenderData | PackedRenderData;
    fileHash?: string;
};

interface LoadMemoryBlockCachePayload {
    type: 'loadMemoryBlockCache';
    generation: number;
    fileHash?: string;
};

interface RemoveMemoryBlockCachesPayload {
    type: 'removeMemoryBlockCaches';
    requestId: number;
    fileHash: string;
}

type BlockPathCacheLoadStatus = 'hit' | 'miss' | 'transient' | 'unavailable';
type OpfsAvailabilityStatus = 'available' | 'transient' | 'unavailable';

interface CheckOpfsAvailabilityPayload {
    type: 'checkOpfsAvailability';
    requestId: number;
};

interface SetAllocationLinesPayload {
    type: 'setAllocationLines';
    generation: number;
    reservedLine?: ReservedLinePoint[];
    processUsedLine?: ProcessUsedLinePoint[];
    deviceUsedLine?: DeviceUsedLinePoint[];
};

interface SetBlockGraphGlobalMaxSizePayload {
    type: 'setBlockGraphGlobalMaxSize';
    maxSize: number;
};

interface ReservedLinePoint {
    timestamp: number;
    reservedSize: number;
};

interface ProcessUsedLinePoint {
    timestamp: number;
    processUsed: number;
};

interface DeviceUsedLinePoint {
    timestamp: number;
    deviceUsed: number;
};

interface DestroyPayload {
    type: 'destroy';
    generation: number;
};

interface DisposeBlockRendererPayload {
    type: 'dispose';
    generation: number;
};

interface ResizeCanvasPayload {
    type: 'resizeCanvas';
    width: number;
    height: number;
};

interface TransformPayload {
    type: 'transform';
    transform: RenderOptions['transform'];
};

interface AllocationLineVisibility {
    reservedLine: boolean;
    processUsedLine: boolean;
    deviceUsedLine: boolean;
}

interface BlockGraphLayerVisibility {
    blocks: boolean;
    overview: boolean;
    allocationLines?: AllocationLineVisibility;
}

interface SetBlockGraphLayerVisibilityPayload {
    type: 'setBlockGraphLayerVisibility';
    visibility: BlockGraphLayerVisibility;
}

interface SetMarkerHoverHighlightPayload {
    type: 'setMarkerHoverHighlight';
    active: boolean;
    blockId?: number;
    blockIds?: number[];
}

interface HoverItemPayload {
    type: 'hoverItem';
    clientX: number;
    clientY: number;
    selectionVersion?: number;
};

interface ClickItemPayload {
    type: 'clickItem';
    clientX: number;
    clientY: number;
    selectionVersion?: number;
};

interface SelectBlockItemPayload {
    type: 'selectBlockItem';
    item: Block | null;
    selectionVersion?: number;
};

interface SelectBlockByIdPayload {
    type: 'selectBlockById';
    blockId: number;
    selectionVersion?: number;
};

interface QueryBlocksPayload {
    type: 'queryBlocks';
    requestId: string;
    query: BlockQuery;
};

interface BlockWorkerResponsePayload {
    type?: string;
    generation?: number;
    error?: string;
    hit?: boolean;
    requestId?: string;
    result?: BlockQueryResult;
}

interface SelectStateItemPayload {
    type: 'selectStateItem';
    item: StateDataHoverResult | null;
    selectionVersion?: number;
};

interface SetMemoryStateDataPayload {
    type: 'setMemoryStateData';
    data: Segment[];
};

type Payload =
    | InitCanvasPayload
    | CheckOpfsAvailabilityPayload
    | LoadMemoryBlockCachePayload
    | RemoveMemoryBlockCachesPayload
    | SetMemoryBlocksDataPayload
    | SetAllocationLinesPayload
    | SetBlockGraphGlobalMaxSizePayload
    | ResizeCanvasPayload
    | TransformPayload
    | SetBlockGraphLayerVisibilityPayload
    | SetMarkerHoverHighlightPayload
    | HoverItemPayload
    | ClickItemPayload
    | SelectBlockItemPayload
    | SelectBlockByIdPayload
    | QueryBlocksPayload
    | SelectStateItemPayload
    | SetMemoryStateDataPayload
    | DestroyPayload
    | DisposeBlockRendererPayload;

type PayloadHandlers = Partial<{
    [K in Payload['type']]: (payload: Extract<Payload, { type: K }>) => void | Promise<void>;
}>;

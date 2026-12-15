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

import { WebGLRenderer } from './webgl/WebGLRenderer';
import {
    BlockPathBuildCancelledError,
    BlockPathBuildProgress,
    buildBlockViewPath,
    buildBlockViewPathAndWriteToOPFS,
    getInitialBlockGraphMetadata,
    getZoom,
    processAllocationLines,
    searchBlockDataByPoint,
    searchBlockDataByPointFromOPFS,
} from '../tools/dataProcess';
import { debounce } from 'lodash';
import { getCenteredBlockTransform } from '../tools/blockTransform';
import { BlockDataOPFS } from '../tools/BlockDataOPFS';
import {
    checkLeaksOpfsSyncAvailability,
    createLeaksOpfsRuntimeId,
    isLeaksOpfsEnabled,
} from '../tools/opfsConfig';
import { isPackedRenderData, unpackRenderData } from '../tools/packedBlockData';

let canvas: OffscreenCanvas;
let useOpfs = false;
let memoryBlockData: RenderData | undefined;
let memoryBlockMetadata: BlockGraphMetadata | undefined;
let blockDataOPFS: BlockDataOPFS;
let allocationLines: AllocationLineData = { reservedLine: [], processUsedLine: [], deviceUsedLine: [] };
let blockGraphGlobalMaxSize = 0;
let transform: RenderOptions['transform'] = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
let viewport: RenderOptions['viewport'];
let zoom: RenderOptions['zoom'];
let renderer: WebGLRenderer | null;
let hoverItem: Block | null = null;
let selectionVisible = true;
let clickItem: Block | null = null;
let markerHoverBlocks: Block[] = [];
let eventMarkerBlock: Block | null = null;
let eventMarkerVersion = 0;
let markerHoverActive = false;
let markerHoverVersion = 0;
let latestDataGeneration = 0;
let activeDataGeneration = 0;
let storageReadyGeneration = 0;
let dataLoadQueue: Promise<void> = Promise.resolve();
let cacheMaintenanceQueue: Promise<void> = Promise.resolve();
let hoverSearchVersion = 0;
let useTemporaryStorageForNextBuild = false;
const opfsRuntimeId = createLeaksOpfsRuntimeId();
const temporaryBlockDataStorageKey = `main-${opfsRuntimeId}`;
let resolveInitialization: () => void = () => undefined;
let initializationError: Error | undefined;
// 首次加载数据前必须等待渲染器和 OPFS 初始化完成，避免异步初始化期间访问未赋值的存储实例。
const initializationTask = new Promise<void>(resolve => {
    resolveInitialization = resolve;
});
const waitForInitialization = async (): Promise<void> => {
    await initializationTask;
    if (initializationError !== undefined) {
        throw initializationError;
    }
};

let allocationLinesOverride: {
    generation: number;
    lines: AllocationLineData;
    reservedSizeMax: number;
} | null = null;

const PROGRESSIVE_RENDER_FRAME_BUDGET_MS = 8;
const PROGRESSIVE_FRAME_TIMEOUT_MS = 40;

interface ProgressiveRenderState {
    enabled: boolean;
    framePublished: boolean;
    sliceStartedAt: number;
}

const getNow = (): number => typeof performance === 'undefined' ? Date.now() : performance.now();
const waitForProgressiveFrame = async (): Promise<void> => {
    if (typeof requestAnimationFrame !== 'function') {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        return;
    }
    await new Promise<void>(resolve => {
        let settled = false;
        const finish = (): void => {
            if (settled) {
                return;
            }
            settled = true;
            resolve();
        };
        const timeoutId = setTimeout(finish, PROGRESSIVE_FRAME_TIMEOUT_MS);
        requestAnimationFrame(() => {
            clearTimeout(timeoutId);
            finish();
        });
    });
};

const applyAllocationLinesOverride = (metadata: BlockGraphMetadata, generation: number): BlockGraphMetadata => {
    if (allocationLinesOverride?.generation !== generation) {
        return metadata;
    }
    return {
        ...metadata,
        reservedLine: allocationLinesOverride.lines.reservedLine,
        reservedSizeMax: allocationLinesOverride.reservedSizeMax,
    };
};

const resolveAllocationLines = (generation: number, reservedLine: Array<[number, number]>): AllocationLineData => {
    if (allocationLinesOverride?.generation === generation) return allocationLinesOverride.lines;
    return { reservedLine, processUsedLine: [], deviceUsedLine: [] };
};

const isSamePathFragment = (first: Block | null, second: Block | null): boolean => {
    if (first === null || second === null) {
        return first === second;
    }
    const firstStart = first.path[0];
    const secondStart = second.path[0];
    const firstEnd = first.path[first.path.length - 1];
    const secondEnd = second.path[second.path.length - 1];
    return first.id === second.id && first.path.length === second.path.length &&
        firstStart?.[0] === secondStart?.[0] && firstStart?.[1] === secondStart?.[1] &&
        firstEnd?.[0] === secondEnd?.[0] && firstEnd?.[1] === secondEnd?.[1];
};

const getSizeInfo = (): { maxTimestamp: number; minTimestamp: number; maxSize: number; minSize: number } => {
    if (useOpfs && memoryBlockMetadata) {
        const maxSize = Math.max(
            memoryBlockMetadata.maxSize,
            memoryBlockMetadata.reservedSizeMax ?? memoryBlockMetadata.maxSize,
            blockGraphGlobalMaxSize,
        );
        return {
            maxTimestamp: memoryBlockMetadata.maxTimestamp,
            minTimestamp: memoryBlockMetadata.minTimestamp,
            maxSize,
            minSize: memoryBlockMetadata.minSize,
        };
    }
    if (memoryBlockData) {
        const maxSize = Math.max(
            memoryBlockData.maxSize,
            memoryBlockData.reservedSizeMax ?? memoryBlockData.maxSize,
            blockGraphGlobalMaxSize,
        );
        return {
            maxTimestamp: memoryBlockData.maxTimestamp,
            minTimestamp: memoryBlockData.minTimestamp,
            maxSize,
            minSize: memoryBlockData.minSize,
        };
    }
    return { maxTimestamp: 0, minTimestamp: 0, maxSize: 0, minSize: 0 };
};

const resolveHitBlock = async (payload: Omit<HoverItemPayload, 'type'>): Promise<Block | null> => {
    if (useOpfs && memoryBlockMetadata?.batchCount && blockDataOPFS) {
        return searchBlockDataByPointFromOPFS(blockDataOPFS, payload, transform, zoom);
    }
    if (memoryBlockData?.blocks?.length) {
        return searchBlockDataByPoint(memoryBlockData, payload, transform, zoom);
    }
    return null;
};

const initCanvasHandler = async (payload: InitCanvasPayload): Promise<void> => {
    try {
        canvas = payload.canvas as OffscreenCanvas;
        renderer = new WebGLRenderer(canvas, payload.devicePixelRatio, opfsRuntimeId);
        viewport = { width: payload.width, height: payload.height };
        await renderer.initialize();
        blockDataOPFS = new BlockDataOPFS(temporaryBlockDataStorageKey);
        if (isLeaksOpfsEnabled()) {
            await blockDataOPFS.init();
        }
        resolveInitialization();
    } catch (error) {
        initializationError = error instanceof Error ? error : new Error(String(error));
        resolveInitialization();
        throw initializationError;
    }
};

const selectBlockDataStorage = async (
    fileHash: unknown,
): Promise<{ fileHash: string; available: boolean }> => {
    const result = await BlockDataOPFS.prepareStorage({
        fileHash,
        temporaryStorageKey: temporaryBlockDataStorageKey,
        blockDataOPFS,
        beforeStorageChange: async () => {
            await renderer?.setDataFromOPFS(
                null, 0, { reservedLine: [], processUsedLine: [], deviceUsedLine: [] }, false,
            );
        },
    });
    blockDataOPFS = result.blockDataOPFS;
    return { fileHash: result.fileHash, available: result.available };
};

const resetMemoryBlockDataState = (generation: number): void => {
    activeDataGeneration = generation;
    storageReadyGeneration = 0;
    hoverSearchVersion++;
    debouncedSearchBlockData.cancel();
    hoverItem = null;
    clickItem = null;
};

const updateMetadataView = (metadata: BlockGraphMetadata, generation: number): void => {
    memoryBlockMetadata = applyAllocationLinesOverride(metadata, generation);
    allocationLines = resolveAllocationLines(generation, memoryBlockMetadata.reservedLine ?? []);
    zoom = getZoom(memoryBlockMetadata, canvas, blockGraphGlobalMaxSize);
    self.postMessage({ type: 'dataInfo', sizeInfo: getSizeInfo(), zoom, generation });
    renderer?.setZoom(zoom, false);
};

const initializeProgressiveStorage = async (generation: number): Promise<void> => {
    storageReadyGeneration = generation;
    await renderer?.beginProgressiveDataFromOPFS(blockDataOPFS, allocationLines);
};

const renderProgressiveBatch = async (
    generation: number,
    startBatch: number,
    endBatch: number,
    progress: BlockPathBuildProgress,
    state: ProgressiveRenderState,
    shouldCancel: () => boolean,
): Promise<void> => {
    if (shouldCancel()) {
        return;
    }
    if (memoryBlockMetadata) {
        memoryBlockMetadata.batchCount = endBatch;
    }
    if (!state.enabled) {
        return;
    }
    const renderedInstanceCount = renderer?.appendDataFromOPFS(startBatch, endBatch) ?? 0;
    self.postMessage({
        type: 'progressiveRenderProgress',
        generation,
        batchCount: endBatch,
        renderedInstanceCount,
        ...progress,
    });
    if (!state.framePublished && renderedInstanceCount > 0) {
        await waitForProgressiveFrame();
        if (shouldCancel()) {
            return;
        }
        state.framePublished = true;
        self.postMessage({
            type: 'progressiveRenderStarted',
            generation,
            batchCount: endBatch,
            renderedInstanceCount,
            ...progress,
        });
        await waitForProgressiveFrame();
        state.sliceStartedAt = getNow();
        return;
    }
    if (getNow() - state.sliceStartedAt >= PROGRESSIVE_RENDER_FRAME_BUDGET_MS) {
        await waitForProgressiveFrame();
        state.sliceStartedAt = getNow();
    }
};

const setMemoryBlockDataFromOPFS = async (
    payload: SetMemoryBlocksDataPayload,
    shouldCancel: () => boolean,
): Promise<boolean> => BlockDataOPFS.withStorageOperationLock(payload.fileHash, async () => {
    if (shouldCancel()) {
        throw new BlockPathBuildCancelledError();
    }
    const releaseCacheProtection = BlockDataOPFS.protectPersistentCache(payload.fileHash);
    try {
        useOpfs = true;
        memoryBlockData = undefined;
        const forceTemporaryStorage = useTemporaryStorageForNextBuild;
        useTemporaryStorageForNextBuild = false;
        const storage = await selectBlockDataStorage(forceTemporaryStorage ? undefined : payload.fileHash);
        if (!storage.available) {
            useOpfs = false;
            if (isLeaksOpfsEnabled()) {
                throw new Error('Temporary OPFS storage is unavailable');
            }
            return false;
        }
        const { fileHash } = storage;
        memoryBlockMetadata = getInitialBlockGraphMetadata(payload.data);
        allocationLines = resolveAllocationLines(payload.generation, memoryBlockMetadata.reservedLine ?? []);
        const cachedMetadata = await blockDataOPFS.loadCompleteCacheForBuild(fileHash);
        if (cachedMetadata) {
            if (shouldCancel()) {
                throw new BlockPathBuildCancelledError();
            }
            storageReadyGeneration = payload.generation;
            updateMetadataView(cachedMetadata, payload.generation);
            await renderer?.setDataFromOPFS(
                blockDataOPFS,
                cachedMetadata.batchCount,
                allocationLines,
                false,
            );
            return true;
        }
        const progressiveState: ProgressiveRenderState = {
            enabled: false,
            framePublished: false,
            sliceStartedAt: getNow(),
        };
        try {
            const builtMetadata = await buildBlockViewPathAndWriteToOPFS(payload.data, blockDataOPFS, {
                generation: payload.generation,
                shouldCancel,
                onGraphMetadataReady: metadata => {
                    updateMetadataView(metadata, payload.generation);
                    progressiveState.enabled = Number.isFinite(zoom.x) && Number.isFinite(zoom.y);
                },
                onStorageReady: async () => {
                    await blockDataOPFS.tryMarkCacheBuilding(fileHash);
                    await initializeProgressiveStorage(payload.generation);
                },
                onBatchesCommitted: (startBatch, endBatch, progress) =>
                    renderProgressiveBatch(
                        payload.generation,
                        startBatch,
                        endBatch,
                        progress,
                        progressiveState,
                        shouldCancel,
                    ),
            });
            memoryBlockMetadata = applyAllocationLinesOverride(builtMetadata, payload.generation);
            if (shouldCancel()) {
                throw new BlockPathBuildCancelledError();
            }
            await blockDataOPFS.trySaveCompleteCache(fileHash, builtMetadata);
            updateMetadataView(memoryBlockMetadata, payload.generation);
            await renderer?.setDataFromOPFS(blockDataOPFS, memoryBlockMetadata.batchCount, allocationLines, false);
            return true;
        } catch (error) {
            if (error instanceof BlockPathBuildCancelledError) {
                try {
                    await blockDataOPFS.removeStorage();
                } catch {
                    // 清理失败不应覆盖原始取消状态，残留 building 缓存会在下次加载时继续失效重建。
                }
            }
            throw error;
        }
    } finally {
        releaseCacheProtection();
    }
});

const setMemoryBlockDataInMemory = async (payload: SetMemoryBlocksDataPayload): Promise<void> => {
    useOpfs = false;
    memoryBlockMetadata = undefined;
    const renderData = isPackedRenderData(payload.data) ? unpackRenderData(payload.data) : payload.data;
    memoryBlockData = buildBlockViewPath(renderData);
    allocationLines = resolveAllocationLines(payload.generation, memoryBlockData.reservedLine ?? []);
    zoom = getZoom(memoryBlockData, canvas, blockGraphGlobalMaxSize);
    self.postMessage({ type: 'dataInfo', sizeInfo: getSizeInfo(), zoom, generation: payload.generation });
    renderer?.setZoom(zoom, false);
    await renderer?.setData(memoryBlockData.blocks, allocationLines);
};

const completeMemoryBlockDataRender = async (
    payload: Pick<SetMemoryBlocksDataPayload, 'generation'>,
): Promise<void> => {
    await renderHighlightData(false);
    renderer?.updateCanvasSize(viewport);
    renderer?.renderFrame();
    if (memoryBlockMetadata?.metrics) {
        self.postMessage({ type: 'memoryMetrics', metrics: memoryBlockMetadata.metrics, generation: payload.generation });
    }
    self.postMessage({
        type: 'renderCompleted',
        generation: payload.generation,
        batchCount: memoryBlockMetadata?.batchCount ?? 0,
    });
};

const loadMemoryBlockCacheHandler = async (
    payload: LoadMemoryBlockCachePayload,
    shouldCancel: () => boolean,
): Promise<BlockPathCacheLoadStatus> => {
    await waitForInitialization();
    return BlockDataOPFS.withStorageOperationLock(payload.fileHash, async () => {
        if (shouldCancel()) {
            throw new BlockPathBuildCancelledError();
        }
        useTemporaryStorageForNextBuild = false;
        if (!isLeaksOpfsEnabled()) {
            return 'unavailable';
        }
        const storage = await selectBlockDataStorage(payload.fileHash);
        if (!storage.available) {
            if (isLeaksOpfsEnabled()) {
                useTemporaryStorageForNextBuild = true;
                return 'transient';
            }
            return 'unavailable';
        }
        if (!storage.fileHash) {
            return 'miss';
        }
        const { fileHash } = storage;
        const cachedMetadata = await blockDataOPFS.loadCompleteCache(fileHash);
        if (!cachedMetadata) {
            const cacheAccessFailed = blockDataOPFS.consumeCacheAccessFailure();
            useTemporaryStorageForNextBuild = cacheAccessFailed;
            if (!isLeaksOpfsEnabled()) {
                return 'unavailable';
            }
            return cacheAccessFailed ? 'transient' : 'miss';
        }
        if (shouldCancel()) {
            throw new BlockPathBuildCancelledError();
        }
        resetMemoryBlockDataState(payload.generation);
        useOpfs = true;
        memoryBlockData = undefined;
        storageReadyGeneration = payload.generation;
        updateMetadataView(cachedMetadata, payload.generation);
        await renderer?.setDataFromOPFS(blockDataOPFS, cachedMetadata.batchCount, allocationLines, false);
        if (shouldCancel()) {
            throw new BlockPathBuildCancelledError();
        }
        await completeMemoryBlockDataRender(payload);
        return 'hit';
    });
};

const setMemoryBlockDataHandler = async (
    payload: SetMemoryBlocksDataPayload,
    shouldCancel: () => boolean,
): Promise<void> => {
    await waitForInitialization();
    resetMemoryBlockDataState(payload.generation);
    let renderedFromOpfs = false;
    if (isLeaksOpfsEnabled()) {
        try {
            renderedFromOpfs = await setMemoryBlockDataFromOPFS(payload, shouldCancel);
        } catch (error) {
            // A legacy worker can acquire the path after the probe but before the first write.
            // Retry once in this worker's private storage using the already fetched blocks.
            if (payload.fileHash && error instanceof DOMException && error.name === 'NoModificationAllowedError' && !shouldCancel()) {
                renderedFromOpfs = await setMemoryBlockDataFromOPFS({ ...payload, fileHash: '' }, shouldCancel);
            } else if (error instanceof BlockPathBuildCancelledError || isLeaksOpfsEnabled()) {
                throw error;
            }
        }
    }
    if (!renderedFromOpfs) {
        if (shouldCancel()) {
            throw new BlockPathBuildCancelledError();
        }
        await setMemoryBlockDataInMemory(payload);
    }
    await completeMemoryBlockDataRender(payload);
};

const setAllocationLinesHandler = (payload: SetAllocationLinesPayload): void => {
    if (payload.generation !== latestDataGeneration) {
        return;
    }
    const { lines, allocationLineSizeMax } = processAllocationLines(payload);
    allocationLinesOverride = {
        generation: payload.generation,
        lines,
        reservedSizeMax: allocationLineSizeMax,
    };
    if (payload.generation !== activeDataGeneration) {
        return;
    }
    allocationLines = lines;
    if (memoryBlockMetadata) {
        memoryBlockMetadata.reservedLine = lines.reservedLine;
        memoryBlockMetadata.reservedSizeMax = allocationLineSizeMax;
        zoom = getZoom(memoryBlockMetadata, canvas, blockGraphGlobalMaxSize);
    } else if (memoryBlockData) {
        memoryBlockData.reservedLine = lines.reservedLine;
        memoryBlockData.reservedSizeMax = allocationLineSizeMax;
        zoom = getZoom(memoryBlockData, canvas, blockGraphGlobalMaxSize);
    } else {
        return;
    }
    if (!Number.isFinite(zoom.x) || !Number.isFinite(zoom.y)) {
        return;
    }
    renderer?.setAllocationLines(allocationLines).setZoom(
        zoom,
        !useOpfs || storageReadyGeneration === payload.generation,
    );
    self.postMessage({ type: 'dataInfo', sizeInfo: getSizeInfo(), zoom, generation: payload.generation });
};

const setBlockGraphGlobalMaxSizeHandler = (payload: SetBlockGraphGlobalMaxSizePayload): void => {
    blockGraphGlobalMaxSize = Math.max(0, payload.maxSize);
    const zoomSource = useOpfs ? memoryBlockMetadata : memoryBlockData;
    if (!zoomSource) {
        return;
    }
    zoom = getZoom(zoomSource, canvas, blockGraphGlobalMaxSize);
    if (!Number.isFinite(zoom.x) || !Number.isFinite(zoom.y)) {
        return;
    }
    renderer?.setZoom(zoom);
    self.postMessage({ type: 'dataInfo', sizeInfo: getSizeInfo(), zoom, generation: activeDataGeneration });
};

const resizeCanvasHandler = (payload: ResizeCanvasPayload): void => {
    viewport = { width: payload.width, height: payload.height };
    renderer?.updateCanvasSize(viewport);
    if (!useOpfs && memoryBlockData === undefined) {
        return;
    }
    if (useOpfs && memoryBlockMetadata === undefined) {
        return;
    }
    const zoomSource = useOpfs ? memoryBlockMetadata : memoryBlockData;
    if (!zoomSource) {
        return;
    }
    zoom = getZoom(zoomSource, canvas, blockGraphGlobalMaxSize);
    self.postMessage({ type: 'dataInfo', sizeInfo: getSizeInfo(), zoom, generation: activeDataGeneration });
    renderer?.setZoom(zoom);
};

const transformHandler = (payload: TransformPayload): void => {
    transform = payload.transform;
    renderer?.setTransform(transform);
};

const setBlockGraphLayerVisibilityHandler = (payload: SetBlockGraphLayerVisibilityPayload): void => {
    renderer?.setLayerVisibility(payload.visibility);
};

const setMarkerHoverHighlightHandler = async (payload: SetMarkerHoverHighlightPayload): Promise<void> => {
    const requestVersion = ++markerHoverVersion;
    markerHoverActive = payload.active;
    let nextMarkerHoverBlocks: Block[] = [];
    if (payload.active) {
        hoverSearchVersion++;
        debouncedSearchBlockData.cancel();
        hoverItem = null;
        self.postMessage({ type: 'hoverItemResult', result: null });
        const blockIds = Array.from(new Set([
            ...(payload.blockIds ?? []),
            ...(payload.blockId === undefined ? [] : [payload.blockId]),
        ]));
        if (useOpfs && blockDataOPFS) {
            const resolvedBlocks = await Promise.all(blockIds.map(blockId => blockDataOPFS?.findBlockById(blockId)));
            nextMarkerHoverBlocks = resolvedBlocks.filter((block): block is Block => block !== null && block !== undefined);
        } else if (blockIds.length > 0) {
            const blockIdSet = new Set(blockIds);
            nextMarkerHoverBlocks = memoryBlockData?.blocks?.filter(block => blockIdSet.has(block.id)) ?? [];
        }
    }
    if (requestVersion !== markerHoverVersion) {
        return;
    }
    markerHoverBlocks = nextMarkerHoverBlocks;
    await renderHighlightData();
};

const debouncedSearchBlockData = debounce(async (
    payload: HoverItemPayload,
    requestVersion: number,
): Promise<void> => {
    const nextHoverItem = await resolveHitBlock(payload);
    if (requestVersion !== hoverSearchVersion) {
        return;
    }
    if (isSamePathFragment(hoverItem, nextHoverItem)) {
        return;
    }
    hoverItem = nextHoverItem;
    await renderHighlightData();
    self.postMessage({ type: 'hoverItemResult', result: hoverItem });
}, 10);

const clickItemHandler = async (payload: ClickItemPayload): Promise<void> => {
    clickItem = await resolveHitBlock(payload);
    await renderHighlightData();
    self.postMessage({ type: 'clickItemResult', result: clickItem, selectionVersion: payload.selectionVersion });
};

const selectItemHandler = async (payload: SelectBlockItemPayload): Promise<void> => {
    clickItem = payload.item;
    if (useOpfs && blockDataOPFS && clickItem !== null) {
        clickItem = await blockDataOPFS.findBlockById(clickItem.id) ?? clickItem;
    }
    await renderHighlightData();
    self.postMessage({ type: 'clickItemResult', result: clickItem, selectionVersion: payload.selectionVersion });
};

const findBlockById = async (blockId: number): Promise<Block | null> => {
    return useOpfs && blockDataOPFS
        ? blockDataOPFS.findBlockById(blockId)
        : memoryBlockData?.blocks.find(block => block.id === blockId) ?? null;
};

const setEventMarkerBlock = async (blockId?: number): Promise<void> => {
    const version = ++eventMarkerVersion;
    const block = blockId === undefined ? null : await findBlockById(blockId);
    if (version !== eventMarkerVersion) return;
    eventMarkerBlock = block;
    await renderHighlightData();
};

const selectBlockByIdHandler = async (payload: SelectBlockByIdPayload): Promise<void> => {
    clickItem = await findBlockById(payload.blockId);
    const centeredTransform = clickItem === null || viewport === undefined || zoom === undefined
        ? null
        : getCenteredBlockTransform(clickItem, viewport, zoom);
    if (centeredTransform !== null) {
        transform = centeredTransform;
        renderer?.setTransform(transform);
        self.postMessage({ type: 'transformResult', transform });
    }
    await renderHighlightData();
    self.postMessage({ type: 'clickItemResult', result: clickItem, selectionVersion: payload.selectionVersion });
};

const hoverItemHandler = (payload: HoverItemPayload): void => {
    const requestVersion = ++hoverSearchVersion;
    debouncedSearchBlockData(payload, requestVersion);
};

const renderHighlightData = async (render: boolean = true): Promise<void> => {
    const result: Block[] = [];
    if (selectionVisible && clickItem !== null) {
        result.push(clickItem);
    }
    if (hoverItem !== null && (!selectionVisible || hoverItem.id !== clickItem?.id)) {
        result.push(hoverItem);
    }
    if (eventMarkerBlock && !result.some(block => block.id === eventMarkerBlock?.id)) {
        result.push(eventMarkerBlock);
    }
    for (const markerHoverBlock of markerHoverBlocks) {
        if (!result.some(block => block.id === markerHoverBlock.id)) {
            result.push(markerHoverBlock);
        }
    }
    renderer?.setBaseDimmed((selectionVisible && clickItem !== null) || markerHoverActive, false);
    await renderer?.setHighlightData(result, render);
};

const destroyHandler = async (): Promise<void> => {
    hoverSearchVersion++;
    debouncedSearchBlockData.cancel();
    useTemporaryStorageForNextBuild = false;
    useOpfs = false;
    memoryBlockData = { maxTimestamp: 0, minTimestamp: 0, maxSize: 0, minSize: 0, blocks: [] };
    memoryBlockMetadata = { maxTimestamp: 0, minTimestamp: 0, maxSize: 0, minSize: 0, batchCount: 0 };
    allocationLines = { reservedLine: [], processUsedLine: [], deviceUsedLine: [] };
    // 全局上限是文件级配置，分窗重建不能清零；切换文件/设备时由状态同步显式更新。
    transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
    zoom = { x: 1, y: 1, offset: 0 };
    hoverItem = null;
    clickItem = null;
    markerHoverBlocks = [];
    eventMarkerBlock = null;
    eventMarkerVersion++;
    markerHoverActive = false;
    markerHoverVersion++;
    self.postMessage({
        type: 'dataInfo',
        sizeInfo: { maxTimestamp: 0, minTimestamp: 0, maxSize: 0, minSize: 0 },
        zoom,
    });
    self.postMessage({ type: 'clickItemResult', result: null });
    await renderHighlightData(false);
    await renderer?.setDataFromOPFS(
        null, 0, { reservedLine: [], processUsedLine: [], deviceUsedLine: [] }, false,
    );
    if (isLeaksOpfsEnabled()) {
        await blockDataOPFS?.release(temporaryBlockDataStorageKey);
    }
    renderer?.setTransform(transform).setZoom(zoom, false).updateCanvasSize(viewport);
};

const Handlers: PayloadHandlers = {
    setSelectionVisible: payload => {
        selectionVisible = payload.visible;
        void renderHighlightData();
    },
    initCanvas: initCanvasHandler,
    setAllocationLines: setAllocationLinesHandler,
    setBlockGraphGlobalMaxSize: setBlockGraphGlobalMaxSizeHandler,
    resizeCanvas: resizeCanvasHandler,
    transform: transformHandler,
    setBlockGraphLayerVisibility: setBlockGraphLayerVisibilityHandler,
    setMarkerHoverHighlight: setMarkerHoverHighlightHandler,
    hoverItem: hoverItemHandler,
    clickItem: clickItemHandler,
    findBlock: async payload => {
        try {
            const block = await resolveHitBlock(payload);
            self.postMessage({ type: 'blockHitResult', requestId: payload.requestId, blockId: block?.id ?? null });
        } catch (error) {
            self.postMessage({ type: 'blockHitResult', requestId: payload.requestId, error: String(error) });
        }
    },
    setEventMarkerBlock: payload => setEventMarkerBlock(payload.blockId),
    selectBlockItem: selectItemHandler,
    selectBlockById: selectBlockByIdHandler,
    destroy: destroyHandler,
};

self.onmessage = (ev: MessageEvent<Payload>): void => {
    const payload = ev.data;
    if (payload.type === 'dispose') {
        latestDataGeneration = payload.generation;
        void dataLoadQueue.catch(() => undefined)
            .then(() => cacheMaintenanceQueue.catch(() => undefined))
            .then(destroyHandler)
            .finally(() => { self.postMessage({ type: 'disposed' }); self.close(); }).catch(() => undefined);
        return;
    }
    if (payload.type === 'checkOpfsAvailability') {
        checkLeaksOpfsSyncAvailability().then(availabilityStatus => {
            self.postMessage({ type: 'opfsAvailabilityChecked', requestId: payload.requestId, availabilityStatus });
        });
        return;
    }
    if (payload.type === 'loadMemoryBlockCache') {
        latestDataGeneration = payload.generation;
        if (allocationLinesOverride?.generation !== payload.generation) {
            allocationLinesOverride = null;
        }
        const generation = payload.generation;
        dataLoadQueue = dataLoadQueue.catch(() => undefined).then(async () => {
            if (generation !== latestDataGeneration) {
                self.postMessage({ type: 'renderCancelled', generation });
                return;
            }
            try {
                const status = await loadMemoryBlockCacheHandler(payload, () => generation !== latestDataGeneration);
                self.postMessage({
                    type: 'blockPathCacheLoadCompleted',
                    generation,
                    status,
                });
            } catch (error) {
                if (error instanceof BlockPathBuildCancelledError || generation !== latestDataGeneration) {
                    self.postMessage({ type: 'renderCancelled', generation });
                    return;
                }
                // eslint-disable-next-line no-console
                console.error('Block worker cache load error:', error);
                self.postMessage({ type: 'renderFailed', generation, error: String(error) });
            }
        });
        return;
    }
    if (payload.type === 'setMemoryBlockData') {
        latestDataGeneration = payload.generation;
        if (allocationLinesOverride?.generation !== payload.generation) {
            allocationLinesOverride = null;
        }
        const generation = payload.generation;
        dataLoadQueue = dataLoadQueue.catch(() => undefined).then(async () => {
            if (generation !== latestDataGeneration) {
                self.postMessage({ type: 'renderCancelled', generation });
                return;
            }
            try {
                await setMemoryBlockDataHandler(payload, () => generation !== latestDataGeneration);
            } catch (error) {
                if (error instanceof BlockPathBuildCancelledError || generation !== latestDataGeneration) {
                    self.postMessage({ type: 'renderCancelled', generation });
                    return;
                }
                // eslint-disable-next-line no-console
                console.error('Block worker data load error:', error);
                self.postMessage({ type: 'renderFailed', generation, error: String(error) });
            }
        });
        return;
    }
    if (payload.type === 'removeMemoryBlockCaches') {
        cacheMaintenanceQueue = cacheMaintenanceQueue.catch(() => undefined).then(async () => {
            try {
                let foregroundQueue: Promise<void>;
                do {
                    foregroundQueue = dataLoadQueue;
                    await foregroundQueue.catch(() => undefined);
                } while (foregroundQueue !== dataLoadQueue);
                await BlockDataOPFS.removePersistentCachesBySourceHash(payload.fileHash);
                self.postMessage({ type: 'blockPathCacheRemovalCompleted', requestId: payload.requestId });
            } catch (error) {
                self.postMessage({
                    type: 'blockPathCacheRemovalFailed',
                    requestId: payload.requestId,
                    error: String(error),
                });
            }
        });
        return;
    }
    if (payload.type === 'destroy') {
        latestDataGeneration = payload.generation;
        dataLoadQueue = dataLoadQueue.catch(() => undefined).then(destroyHandler);
        return;
    }
    const handler = Handlers[payload.type];
    if (typeof handler === 'function') {
        Promise.resolve(handler(payload as never)).catch(error => {
            // eslint-disable-next-line no-console
            console.error('Block worker handler error:', error);
        });
    }
};

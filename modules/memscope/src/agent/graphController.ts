/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { runInAction } from 'mobx';
import { COMMAND_ERROR_CODES, CommandError, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import type { ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import type { MemScopeSession as Session } from '../application/session';
import { workerHoverItem as workerHoverBlock, workerQueryBlocks, workerTransform as workerTransformBlock } from '../common/leaksWorker/blockWorker/worker';
import { createMemoryBlockContextKey, isMemoryBlockLoadReady } from '../common/components/blockLoadState';
import { computeVisibleRange, hasLoadedGraphDomain, type VisibleRangeAxis } from '../common/components/leaks/visibleRange';

const DEFAULT_TRANSFORM: RenderOptions['transform'] = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

let activeSession: Session | undefined;
let sessionGeneration = 0;
export const setMemScopeAgentSession = (session: Session | undefined): void => {
    if (activeSession !== session) {
        sessionGeneration++;
    }
    activeSession = session;
};

export const registerMemScopeGraphCommands = (client: ModuleAgentCommandClient): (() => void) => {
    const unregister = [
        client.registerCommand({
            name: 'MemScope.lifecycleGraph.getSummary',
            uiEffect: 'none',
            title: 'Get memory lifecycle graph summary',
            description: 'Returns bounded lifecycle graph metadata and the selected block without returning block paths or full graph data.',
            inputSchema: emptySchema(),
        }, lifecycleSummary),
        client.registerCommand({
            name: 'MemScope.lifecycleGraph.getVisibleRange',
            uiEffect: 'none',
            title: 'Get visible lifecycle graph data range',
            description: [
                'Returns the data-coordinate range covered by the current lifecycle graph window after intersecting it with the loaded graph domain.',
                'Online leaks values are relative nanoseconds from the dataset minimum (the same raw timestamps as sizeInfo and allocation metadata, not formatTime millisecond labels).',
                'Snapshot values are closed integer event IDs on the X axis, not worker order or array indexes.',
                'This is not the full timestampRange, not the selected block, and not the debounced session min/max.',
                'available is true only when a session exists.',
                'status is ready with a finite closed visibleRange, unavailable when the viewport, transform, or domain is not computable (visibleRange null), or empty when the window has no domain overlap or no integer event ID (visibleRange null).',
            ].join(' '),
            inputSchema: emptySchema(),
        }, lifecycleVisibleRange),
        client.registerCommand({
            name: 'MemScope.lifecycleGraph.selectBlock',
            uiEffect: 'workspace',
            title: 'Select a block in the lifecycle graph',
            description: 'Locates and selects one memory block by its numeric block ID.',
            inputSchema: objectSchema({ blockId: { type: 'integer', minimum: 0 } }, ['blockId']),
        }, (args) => selectBlock(args)),
        client.registerCommand({
            name: 'MemScope.lifecycleGraph.queryBlocks',
            uiEffect: 'none',
            title: 'Query lifecycle block candidates',
            description: 'Scans lifecycle metadata inside the graph worker and returns at most 20 block summaries ranked by size or lifetime. Block paths are never returned.',
            inputSchema: objectSchema({
                blockId: { type: 'integer', minimum: 0 },
                sortBy: { type: 'string', enum: ['size', 'lifetime'] },
                limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 },
                address: { type: 'string' },
                minSize: { type: 'number', minimum: 0 },
                minLifetime: { type: 'number', minimum: 0 },
            }, ['sortBy']),
        }, async (args) => queryBlocks(args)),
        client.registerCommand({
            name: 'MemScope.lifecycleGraph.resetView',
            uiEffect: 'workspace',
            title: 'Reset memory lifecycle graph view',
            description: 'Resets lifecycle graph pan and zoom to the default view.',
            inputSchema: emptySchema(),
        }, resetLifecycleView),
    ];
    return () => unregister.forEach(stop => stop());
};

const lifecycleVisibleRange = (): JsonObject => {
    if (!activeSession) return { available: false };
    const session = activeSession;
    const info = session.leaksWorkerInfo;
    const axis: VisibleRangeAxis = 'timestamp';
    const { viewport, zoom, transform } = info.renderOptions;
    const result = computeVisibleRange(
        { viewport, zoom, transform },
        {
            blockMinTimestamp: info.sizeInfo.minTimestamp,
            blockMaxTimestamp: info.sizeInfo.maxTimestamp,
            allocationMinTimestamp: session.allocationData.minTimestamp,
            allocationMaxTimestamp: session.allocationData.maxTimestamp,
            funcMinTimestamp: session.funcData.minTimestamp,
            funcMaxTimestamp: session.funcData.maxTimestamp,
        },
        axis,
        hasLoadedGraphDomain({
            blockMinTimestamp: info.sizeInfo.minTimestamp,
            blockMaxTimestamp: info.sizeInfo.maxTimestamp,
            allocationCount: Array.isArray(session.allocationData.allocations)
                ? session.allocationData.allocations.length
                : 0,
            funcTraceCount: Array.isArray(session.funcData.traces) ? session.funcData.traces.length : 0,
            progressiveTotalEventCount: session.progressiveTotalEventCount,
        }),
    );
    return {
        available: true,
        axis,
        status: result.status,
        visibleRange: result.visibleRange,
    };
};

const lifecycleSummary = (): JsonObject => {
    if (!activeSession) return { available: false };
    const session = activeSession;
    const info = session.leaksWorkerInfo;
    const selected = info.clickItem;
    const metrics = (globalThis as { __LEAKS_MEMORY_METRICS__?: BlockGraphBuildMetrics }).__LEAKS_MEMORY_METRICS__;
    return {
        available: true,
        ready: isLifecycleGraphReady(session),
        timestampRange: { min: finite(info.sizeInfo.minTimestamp), max: finite(info.sizeInfo.maxTimestamp) },
        sizeRangeBytes: { min: finite(info.sizeInfo.minSize), max: finite(info.sizeInfo.maxSize) },
        reservedSizeMaxBytes: finite(info.sizeInfo.reservedSizeMax),
        build: metrics
            ? {
                blockCount: metrics.blockCount,
                eventCount: metrics.eventCount,
                pathPoints: metrics.pathPoints,
                droppedPathPoints: metrics.droppedPathPoints,
                buildDurationMs: metrics.buildDurationMs,
                lodApplied: metrics.lodApplied,
            }
            : null,
        selectedBlock: selected ? blockSummary(selected) : null,
        view: { ...info.renderOptions.transform },
    };
};

const selectBlock = async (args: JsonObject): Promise<JsonObject> => {
    const session = requireSession();
    const blockId = integerArg(args.blockId, 'blockId');
    requireLifecycleGraphReady(session);
    const isCurrentContext = captureSessionContext(session);
    const result = await workerQueryBlocks({ blockId, sortBy: 'size', limit: 1 }, session);
    requireCurrentContext(isCurrentContext);
    requireLifecycleGraphReady(session);
    if (result.blocks[0]?.id !== blockId) throw unavailable('The selected memory block is no longer available.');
    runInAction(() => { session.pendingBlockLocateId = blockId; });
    return { accepted: true, blockId };
};

const queryBlocks = async (args: JsonObject): Promise<JsonObject> => {
    const session = requireSession();
    requireLifecycleGraphReady(session);
    const blockId = args.blockId === undefined ? undefined : integerArg(args.blockId, 'blockId');
    const sortBy = args.sortBy;
    if (sortBy !== 'size' && sortBy !== 'lifetime') throw invalid('sortBy must be size or lifetime.');
    const limit = optionalIntegerArg(args.limit, 'limit', 10, 1, 20);
    const address = args.address === undefined ? undefined : stringArg(args.address, 'address');
    const minSize = optionalNonNegativeNumber(args.minSize, 'minSize');
    const minLifetime = optionalNonNegativeNumber(args.minLifetime, 'minLifetime');
    const isCurrentContext = captureSessionContext(session);
    let result: BlockQueryResult;
    try {
        result = await workerQueryBlocks({ blockId, sortBy, limit, address, minSize, minLifetime }, session);
    } finally {
        requireCurrentContext(isCurrentContext);
        requireLifecycleGraphReady(session);
    }
    return {
        blocks: result.blocks.slice(0, limit).map(block => ({
            id: block.id,
            address: String(block.address).slice(0, 2000),
            startTimestamp: finite(block.startTimestamp),
            endTimestamp: finite(block.endTimestamp),
            lifetime: finite(block.lifetime),
            sizeBytes: finite(block.sizeBytes),
        })),
        scannedEntries: finite(result.scannedEntries),
        matchedEntries: finite(result.matchedEntries),
        limit,
        sortBy,
    };
};

const resetLifecycleView = (): JsonObject => {
    const session = requireSession();
    runInAction(() => { session.leaksWorkerInfo.renderOptions.transform = { ...DEFAULT_TRANSFORM }; });
    workerTransformBlock({ transform: { ...DEFAULT_TRANSFORM } }, session);
    workerHoverBlock({ clientX: -1, clientY: -1 }, session);
    document.querySelector('[data-testid="blockDiagramPanel"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return { reset: true };
};

const blockSummary = (block: Block): JsonObject => ({
    id: block.id,
    address: block.addr,
    startTimestamp: block._startTimestamp,
    endTimestamp: block._endTimestamp,
    lifetime: Math.max(0, block._endTimestamp - block._startTimestamp),
    sizeBytes: block.size,
});

const requireSession = (): Session => {
    if (!activeSession) throw unavailable('MemScope has no active analysis session.');
    return activeSession;
};
const isLifecycleGraphReady = (session: Session): boolean => (
    session.deviceId !== '' && !session.loadingBlocks &&
    isMemoryBlockLoadReady(session) && session.loadedMemoryBlockContextKey === createMemoryBlockContextKey(session)
);
const requireLifecycleGraphReady = (session: Session): void => {
    if (!isLifecycleGraphReady(session)) throw unavailable('The lifecycle graph is not ready for the current memory context.');
};
const captureSessionContext = (session: Session): (() => boolean) => {
    const contextKey = createMemoryBlockContextKey(session);
    const { dbPath, deviceIds } = session;
    const generation = sessionGeneration;
    return () => activeSession === session && sessionGeneration === generation &&
        createMemoryBlockContextKey(session) === contextKey && session.dbPath === dbPath && session.deviceIds === deviceIds;
};
const requireCurrentContext = (isCurrentContext: () => boolean): void => {
    if (!isCurrentContext()) {
        throw new CommandError({
            code: COMMAND_ERROR_CODES.CANCELLED,
            message: 'The memory context changed before the command completed.',
            retryable: true,
            details: { reason: 'context_changed' },
        });
    }
};
const integerArg = (value: unknown, name: string): number => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) throw invalid(`${name} must be a non-negative integer.`);
    return number;
};
const stringArg = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw invalid(`${name} must be a non-empty string.`);
    return value.trim();
};
const optionalIntegerArg = (
    value: unknown,
    name: string,
    fallback: number,
    minimum: number,
    maximum: number,
): number => {
    if (value === undefined) return fallback;
    const number = Number(value);
    if (!Number.isInteger(number) || number < minimum || number > maximum) {
        throw invalid(`${name} must be an integer between ${minimum} and ${maximum}.`);
    }
    return number;
};
const optionalNonNegativeNumber = (value: unknown, name: string): number | undefined => {
    if (value === undefined) return undefined;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) throw invalid(`${name} must be a non-negative number.`);
    return number;
};
const finite = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0;
const emptySchema = (): JsonObject => objectSchema({}, []);
const objectSchema = (properties: JsonObject, required: string[]): JsonObject => ({
    type: 'object', properties, required, additionalProperties: false,
});
const invalid = (message: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.INVALID, message, retryable: false,
});
const unavailable = (message: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.UNAVAILABLE, message, retryable: true,
});

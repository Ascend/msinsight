/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { runInAction } from 'mobx';
import { COMMAND_ERROR_CODES, type CommandHandler, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import { ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import { createSession } from '../application/session';
import { createMemoryBlockContextKey } from '../common/components/blockLoadState';
import { workerQueryBlocks } from '../common/leaksWorker/blockWorker/worker';
import { registerMemScopeGraphCommands, setMemScopeAgentSession } from './graphController';

jest.mock('../common/leaksWorker/blockWorker/worker', () => ({ workerQueryBlocks: jest.fn(), workerTransform: jest.fn(), workerHoverItem: jest.fn() }));
const handlers = new Map<string, CommandHandler>();
let session = createSession();
let stop: () => void;
const invoke = async (name: string, args: JsonObject = {}): Promise<JsonObject> => {
    const handler = handlers.get(`MemScope.lifecycleGraph.${name}`);
    if (!handler) {
        throw new Error('Missing graph command');
    }
    return await handler(args, { requestId: 'test', signal: new AbortController().signal, deadline: Date.now() + 1000 }) as JsonObject;
};
beforeEach(() => {
    session = createSession();
    runInAction(() => {
        session.deviceId = '0';
        session.fileHash = 'a';
        session.loadedMemoryBlockContextKey = createMemoryBlockContextKey(session);
        session.leaksWorkerInfo.sizeInfo = { minTimestamp: 0, maxTimestamp: 100, minSize: 0, maxSize: 100 };
        session.leaksWorkerInfo.renderOptions.viewport = { width: 100, height: 100 };
        session.leaksWorkerInfo.renderOptions.zoom = { x: 1, y: 1, offset: 0 };
    });
    setMemScopeAgentSession(session);
    const client = new ModuleAgentCommandClient({ moduleId: 'MemScope', observe: () => ({}) });
    jest.spyOn(client, 'registerCommand').mockImplementation((definition, handler) => {
        handlers.set(definition.name, handler);
        return () => { handlers.delete(definition.name); };
    });
    stop = registerMemScopeGraphCommands(client);
    (workerQueryBlocks as jest.Mock).mockResolvedValue({ blocks: [], scannedEntries: 0, matchedEntries: 0 });
});
afterEach(() => {
    stop();
    setMemScopeAgentSession(undefined);
    jest.restoreAllMocks();
    jest.clearAllMocks();
});
test('registers only online graph commands, never snapshot pool commands', () => {
    expect([...handlers.keys()].map(name => name.split('.').pop()).sort()).toEqual(['getSummary', 'getVisibleRange', 'queryBlocks', 'resetView', 'selectBlock']);
});
test('reports the online time axis, independently of session min/max', async () => {
    expect(await invoke('getVisibleRange')).toMatchObject({ available: true, axis: 'timestamp', status: 'ready', visibleRange: { min: 0, max: 100 } });
});
test('reports no session and does not use a detached session', async () => {
    setMemScopeAgentSession(undefined);
    expect(await invoke('getSummary')).toEqual({ available: false });
    expect(await invoke('getVisibleRange')).toEqual({ available: false });
    await expect(invoke('selectBlock', { blockId: 1 })).rejects.toMatchObject({ code: COMMAND_ERROR_CODES.UNAVAILABLE });
});
test.each([0, -1, Number.NaN])('rejects an invalid viewport width %s', async width => {
    runInAction(() => { session.leaksWorkerInfo.renderOptions.viewport.width = width; });
    expect(await invoke('getVisibleRange')).toMatchObject({ status: 'unavailable', visibleRange: null });
});
test.each([-1, 1.5, 'bad'])('validates selected block IDs: %s', async blockId => {
    await expect(invoke('selectBlock', { blockId })).rejects.toMatchObject({ code: COMMAND_ERROR_CODES.INVALID });
});
test('does not dispatch a missing memory block to the UI', async () => {
    const previous = session.pendingBlockLocateId;
    await expect(invoke('selectBlock', { blockId: 17 })).rejects.toMatchObject({ code: COMMAND_ERROR_CODES.UNAVAILABLE });
    expect(session.pendingBlockLocateId).toBe(previous);
});
test('selects a block through the real UI pending location state', async () => {
    (workerQueryBlocks as jest.Mock).mockResolvedValue({ blocks: [{ id: 17 }] });
    expect(await invoke('selectBlock', { blockId: 17 })).toEqual({ accepted: true, blockId: 17 });
    expect(session.pendingBlockLocateId).toBe(17);
});
test.each([0, 21, 1.5])('bounds result counts: %s', async limit => {
    await expect(invoke('queryBlocks', { sortBy: 'size', limit })).rejects.toMatchObject({ code: COMMAND_ERROR_CODES.INVALID });
    expect(workerQueryBlocks).not.toHaveBeenCalled();
});
test('passes the actual session to its private renderer and strips paths', async () => {
    (workerQueryBlocks as jest.Mock).mockResolvedValue({
        blocks: Array.from({ length: 30 }, (_, id) => ({ id, address: '0x1', startTimestamp: 0, endTimestamp: 1, lifetime: 1, sizeBytes: 2, path: [[0, 1]] })),
        scannedEntries: 30, matchedEntries: 30,
    });
    const result = await invoke('queryBlocks', { sortBy: 'size', limit: 20 });
    expect(result.blocks).toHaveLength(20);
    expect((result.blocks as JsonObject[])[0]).not.toHaveProperty('path');
    expect(workerQueryBlocks).toHaveBeenCalledWith(expect.objectContaining({ limit: 20 }), session);
});
test.each(['device', 'file', 'session'])('rejects a late query after changing %s', async change => {
    let resolve!: (value: BlockQueryResult) => void;
    (workerQueryBlocks as jest.Mock).mockReturnValue(new Promise<BlockQueryResult>(yes => { resolve = yes; }));
    const pending = invoke('queryBlocks', { sortBy: 'size' });
    if (change === 'session') {
        setMemScopeAgentSession(createSession());
    } else {
        runInAction(() => {
            if (change === 'device') {
                session.deviceId = '1';
            } else {
                session.fileHash = 'b';
            }
        });
    }
    resolve({ blocks: [], scannedEntries: 0, matchedEntries: 0, limit: 10, sortBy: 'size' });
    await expect(pending).rejects.toMatchObject({ code: COMMAND_ERROR_CODES.CANCELLED });
});
test('unregisters its own commands on disposal', () => {
    stop();
    expect(handlers.size).toBe(0);
});

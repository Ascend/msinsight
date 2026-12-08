/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
import { createSession } from '../../../application/session';
import { createRendererRegistry } from '../../shared/workers/RendererRegistry';
import type { BlockRenderer } from './worker';

const query: BlockQuery = { sortBy: 'size', limit: 5 };
const result: BlockQueryResult = { blocks: [], scannedEntries: 0, matchedEntries: 0, limit: 5, sortBy: 'size' };
const harness = (native = true) => {
    const listeners = new Map<string, Set<(event: { data: unknown }) => void>>();
    const worker = {
        postMessage: jest.fn(), terminate: jest.fn(),
        addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
            const group = listeners.get(type) ?? new Set();
            group.add(listener);
            listeners.set(type, group);
        },
        removeEventListener: (type: string, listener: (event: { data: unknown }) => void) => { listeners.get(type)?.delete(listener); },
    };
    const main = { queryBlocksHandler: jest.fn(() => result), destroyHandler: jest.fn() };
    const deps: Record<string, unknown> = {
        '../tools/detection': { isWebGL2Supported: () => native },
        '../tools/opfsConfig': { checkLeaksOpfsAvailability: jest.fn() },
        '../tools/packedBlockData': { packRenderData: jest.fn(value => value), getPackedRenderDataTransferList: () => [] },
        '../tools/BlockDataOPFS': { BlockDataOPFS: {} },
        './mainThreadindex': { MainThreadRender: class { constructor() { return main; } } },
        './createWorker': { createNativeWorker: () => worker },
        '../../shared/workers/RendererRegistry': { createRendererRegistry },
    };
    let disposeAll = (): void => undefined;
    const source = readFileSync(join(__dirname, 'worker.ts'), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const exports = {};
    new Function('require', 'module', 'exports', compiled)((name: string) => {
        if (!(name in deps)) {
            throw new Error(`Unknown worker dependency: ${name}`);
        }
        return deps[name];
    }, { exports, hot: { dispose: (callback: () => void) => { disposeAll = callback; } } }, exports);
    const api = exports as { getBlockRenderer: (session: ReturnType<typeof createSession>) => BlockRenderer };
    const session = createSession();
    return {
        renderer: api.getBlockRenderer(session), api, session, worker, main,
        emit: (data: unknown) => { listeners.get('message')?.forEach(listener => listener({ data })); },
        request: () => worker.postMessage.mock.calls[worker.postMessage.mock.calls.length - 1][0],
        dispose: () => {
            disposeAll();
            listeners.get('message')?.forEach(listener => listener({ data: { type: 'disposed' } }));
        },
    };
};
test('correlates concurrent string query IDs without confusing numeric cache IDs', async () => {
    const h = harness();
    const first = h.renderer.queryBlocks(query);
    const firstId = h.request().requestId;
    const second = h.renderer.queryBlocks(query);
    const secondId = h.request().requestId;
    expect(typeof firstId).toBe('string');
    expect(secondId).not.toBe(firstId);
    h.emit({ type: 'queryBlocksResult', requestId: secondId, result });
    h.emit({ type: 'queryBlocksResult', requestId: firstId, result });
    await expect(first).resolves.toBe(result);
    await expect(second).resolves.toBe(result);
    h.dispose();
});
test.each([{ error: 'query failed' }, {}])('rejects worker query errors and malformed responses: %s', async payload => {
    const h = harness();
    const pending = h.renderer.queryBlocks(query);
    h.emit({ type: 'queryBlocksResult', requestId: h.request().requestId, ...payload });
    await expect(pending).rejects.toThrow();
    h.dispose();
});
test('numeric cache completion keeps its independent correlation', async () => {
    const h = harness();
    const pending = h.renderer.loadMemoryBlockCache({ fileHash: 'fixture' });
    const generation = h.request().generation;
    h.emit({ type: 'blockPathCacheLoadCompleted', generation, status: 'hit' });
    await expect(pending).resolves.toBe('hit');
    h.dispose();
});
test('disposal rejects queries rather than leaving loading promises pending', async () => {
    const h = harness();
    const pending = h.renderer.queryBlocks(query);
    h.dispose();
    await expect(pending).rejects.toThrow('Renderer disposed');
    await expect(h.renderer.queryBlocks(query)).rejects.toThrow('Renderer disposed');
});
test('one session cannot reuse another session renderer', () => {
    const h = harness();
    expect(h.api.getBlockRenderer(createSession())).not.toBe(h.renderer);
    expect(h.api.getBlockRenderer(h.session)).toBe(h.renderer);
    h.dispose();
});
test('main-thread fallback performs the same bounded query', async () => {
    const h = harness(false);
    await expect(h.renderer.queryBlocks(query)).resolves.toBe(result);
    expect(h.main.queryBlocksHandler).toHaveBeenCalledWith(query);
    h.dispose();
});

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

import { MainThreadRender } from '../common/leaksWorker/blockWorker/mainThreadindex';

jest.mock('../common/leaksWorker/tools/opfsConfig', () => ({
    isLeaksOpfsEnabled: () => false,
    createLeaksOpfsRuntimeId: () => 'global-max-test',
}));
jest.mock('../common/leaksWorker/tools/BlockDataOPFS', () => ({
    BlockDataOPFS: class {
        async release(): Promise<void> {}
    },
}));
jest.mock('../common/leaksWorker/tools/dataProcess', () => ({
    ...jest.requireActual('../common/leaksWorker/tools/dataProcess'),
    buildBlockViewPath: (data: RenderData) => data,
}));
jest.mock('../common/leaksWorker/blockWorker/webgl/WebGLRenderer', () => ({
    WebGLRenderer: class {
        async initialize(): Promise<void> {}
        async setDataFromOPFS(): Promise<void> {}
        setBaseDimmed(): this { return this; }
        async setHighlightData(): Promise<void> {}
        setTransform(): this { return this; }
        setZoom(): this { return this; }
        updateCanvasSize(): this { return this; }
        setData(): this { return this; }
        renderFrame(): void {}
    },
}));

const smallerWindow = (): RenderData => ({
    blocks: [], minTimestamp: 0, maxTimestamp: 10, minSize: 0, maxSize: 50,
});
const transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const flush = async (): Promise<void> => {
    for (let index = 0; index < 40; index++) { await Promise.resolve(); }
};

describe('file-level graph maximum survives window rebuilds', () => {
    it('preserves the fallback maximum after reset and accepts an explicit new-file reset', async () => {
        const renderer = new MainThreadRender();
        renderer.canvas.width = 100;
        renderer.canvas.height = 100;
        renderer.setBlockGraphGlobalMaxSizeHandler({ maxSize: 100 });
        await renderer.destroyHandler();
        renderer.memoryBlockData = smallerWindow();
        renderer.transformHandler({ transform });
        expect(renderer.blockGraphGlobalMaxSize).toBe(100);
        expect(renderer.zoom.y).toBe(1);

        renderer.setBlockGraphGlobalMaxSizeHandler({ maxSize: 0 });
        expect(renderer.zoom.y).toBe(2);
        expect(new MainThreadRender().blockGraphGlobalMaxSize).toBe(0);
    });

    it('preserves the Worker maximum across queued reset and a smaller window load', async () => {
        const originalHandler = self.onmessage;
        const post = jest.spyOn(self, 'postMessage').mockImplementation(() => undefined);
        try {
            jest.isolateModules(() => { require('../common/leaksWorker/blockWorker/index'); });
            const send = (data: object): void => {
                self.onmessage?.(new MessageEvent('message', { data }));
            };
            const canvas = document.createElement('canvas');
            canvas.width = 100;
            canvas.height = 100;
            send({ type: 'initCanvas', canvas, width: 100, height: 100, devicePixelRatio: 1 });
            await flush();
            send({ type: 'setBlockGraphGlobalMaxSize', maxSize: 100 });
            send({ type: 'destroy', generation: 1 });
            send({ type: 'setMemoryBlockData', generation: 2, data: smallerWindow() });
            await flush();
            const messages = post.mock.calls.map(([data]) => data);
            expect(messages).toContainEqual(expect.objectContaining({ type: 'renderCompleted', generation: 2 }));
            expect(messages.filter(data => data.type === 'dataInfo').at(-1))
                .toEqual(expect.objectContaining({ sizeInfo: expect.objectContaining({ maxSize: 100 }), zoom: expect.objectContaining({ y: 1 }) }));

            send({ type: 'setBlockGraphGlobalMaxSize', maxSize: 0 });
            expect(post.mock.calls.at(-1)?.[0])
                .toEqual(expect.objectContaining({ sizeInfo: expect.objectContaining({ maxSize: 50 }), zoom: expect.objectContaining({ y: 2 }) }));
        } finally {
            self.onmessage = originalHandler;
            post.mockRestore();
        }
    });
});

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

import { Painter } from './Painter';

export class WebGLRenderer {
    readonly canvas: OffscreenCanvas;
    readonly devicePixelRatio: number;
    private transform: RenderOptions['transform'] = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
    readonly painter: Painter;
    private rafPending: boolean = false;
    private zoom: RenderOptions['zoom'] = { x: 0, y: 0, offset: 0 };
    private data: Segment[] = [];
    private dimBase: boolean = false;

    constructor(canvas: OffscreenCanvas, devicePixelRatio: number) {
        this.canvas = canvas;
        this.devicePixelRatio = devicePixelRatio;
        this.painter = new Painter(this.canvas);
    }

    async initialize(): Promise<void> {
        await this.painter.initialize();
    }

    setZoom(zoom: RenderOptions['zoom']): this {
        this.zoom = zoom;
        this.renderFrame();
        return this;
    }

    setData(data: Segment[] = []): this {
        this.data = data;
        this.painter.memoryStateProgram?.processData(data, this.dimBase);
        this.painter.memoryStateBorderProgram?.processData(data);
        this.renderFrame();
        return this;
    }

    setBaseDimmed(dimBase: boolean): this {
        if (this.dimBase === dimBase) {
            return this;
        }
        this.dimBase = dimBase;
        this.painter.memoryStateProgram?.setDimBase(this.dimBase);
        this.renderFrame();
        return this;
    }

    setHighlightData(highlightData: StateDataHoverResult | StateDataHoverResult[] | null): this {
        this.painter.memoryStateHighlightFillProgram?.processData(this.getHighlightSegments(highlightData));
        this.painter.memoryStateHighlightProgram?.processHighlightData(highlightData);
        this.renderFrame();
        return this;
    }

    private getHighlightSegments(highlightData: StateDataHoverResult | StateDataHoverResult[] | null): Segment[] {
        if (highlightData === null) {
            return [];
        }
        if (Array.isArray(highlightData)) {
            return highlightData.flatMap(item => this.getHighlightSegments(item));
        }
        const { type, data } = highlightData;
        if (type === 'segment') {
            return [data];
        }
        return [{
            ...data,
            size: data.blocks[0]?.size ?? 0,
            offsetX: data.offsetX + (data.blocks[0]?.offset ?? 0),
            blocks: data.blocks.length > 0 ? [{ ...data.blocks[0], offset: 0, colorIndex: data.blocks[0].colorIndex ?? 0 }] : [],
        }];
    }

    setTransform(transform: RenderOptions['transform']): this {
        this.transform = transform;
        this.requestRender();
        return this;
    }

    updateCanvasSize(viewport: RenderOptions['viewport']): this {
        const width = Math.max(1, Math.floor(viewport.width));
        const height = Math.max(1, Math.floor(viewport.height));
        if (this.canvas.width !== width) this.canvas.width = width;
        if (this.canvas.height !== height) this.canvas.height = height;
        this.requestRender();
        return this;
    }

    requestRender(): void {
        if (this.rafPending) {
            return;
        }
        this.rafPending = true;
        requestAnimationFrame(() => {
            this.rafPending = false;
            this.renderFrame();
        });
    }

    renderFrame(): void {
        const viewport = { width: this.canvas.width, height: this.canvas.height };
        this.painter.render({ transform: this.transform, viewport, zoom: this.zoom });
    }

    destroy(): void {
    }
}

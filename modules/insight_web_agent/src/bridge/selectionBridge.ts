/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { listenToHost, SCOPE_RESYNC_MS, sendToHost } from '@insight/lib/selection/channel';
import { captureBatch, selectionId } from '@insight/lib/selection/selection';
import type { SelectionContext, UiSelection } from '@insight/lib/selection/types';
import { publishProjectScope } from '../api';

interface SelectionHandlers {
    insert: (items: UiSelection[], context: SelectionContext) => void;
    update: (context: SelectionContext) => void;
    error: (error: unknown) => void;
}

export class SelectionBridge {
    private generation = '';
    private draftId = '';
    private readonly waiting = new Map<string, (ok: boolean) => void>();
    public context?: SelectionContext;

    public connect(handlers: SelectionHandlers): () => void {
        if (window.parent === window) return () => {};
        const stop = listenToHost(data => {
            if (data.event === 'ready') return;
            if (data.event === 'hello') {
                if (this.generation !== data.generation) {
                    this.generation = data.generation;
                    this.draftId = '';
                    this.context = undefined;
                    this.renew();
                }
                return;
            }
            if (!this.generation || data.generation !== this.generation) return;
            switch (data.event) {
                case 'publish': {
                    const { scope, generation, requestId } = data;
                    void publishProjectScope(scope).then(receipt => {
                        if (this.generation !== generation) return;
                        sendToHost({ event: 'confirmed', generation, requestId, version: receipt?.ok ? receipt.scopeVersion : undefined });
                    }).catch(error => {
                        if (this.generation !== generation) return;
                        const retired = error?.status === 409 && error.body?.code === 'STALE_PROJECT_GENERATION'
                            ? error.body.retired
                            : undefined;
                        const stale = error?.status === 409 && (error.body?.code === 'STALE_PROJECT_SCOPE' || Boolean(retired));
                        const serverVersion = typeof error?.body?.scopeVersion === 'number' ? error.body.scopeVersion : undefined;
                        sendToHost({ event: 'confirmed', generation, requestId, stale, serverVersion, retired });
                    });
                    break;
                }
                case 'context':
                    if (data.draftId !== this.draftId || (this.context && data.context.scopeVersion < this.context.scopeVersion)) return;
                    this.context = data.context;
                    handlers.update(data.context);
                    break;
                case 'insert':
                    if (!this.draftId || this.draftId !== data.draftId || !this.context || this.context.scopeVersion !== data.scopeVersion) return;
                    try {
                        handlers.insert(captureBatch(data.items), this.context);
                    } catch (error) {
                        handlers.error(error);
                    }
                    break;
                case 'synced':
                    this.waiting.get(data.requestId)?.(data.ok && data.draftId === this.draftId);
                    break;
            }
        });
        sendToHost({ event: 'ready' });
        return () => {
            stop();
            this.waiting.forEach(finish => finish(false));
            this.generation = '';
            this.context = undefined;
        };
    }

    public renew(): void {
        if (!this.generation) return;
        const previous = this.draftId;
        this.draftId = selectionId();
        sendToHost({ event: 'draft', generation: this.generation, draftId: this.draftId, previous });
    }

    public resync(): Promise<boolean> {
        if (!this.generation) return Promise.resolve(false);
        const requestId = selectionId();
        return new Promise(resolve => {
            const timer = setTimeout(() => finish(false), SCOPE_RESYNC_MS);
            const finish = (ok: boolean): void => {
                clearTimeout(timer);
                this.waiting.delete(requestId);
                resolve(ok);
            };
            this.waiting.set(requestId, finish);
            sendToHost({ event: 'sync', requestId, generation: this.generation, draftId: this.draftId });
        });
    }
}

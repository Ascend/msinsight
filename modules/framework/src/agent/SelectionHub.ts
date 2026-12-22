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
import { autorun } from 'mobx';
import { frameWindowMessageOrigin, getWindowMessageRouter, isWindowMessageChannel, matchesWindowMessageOrigin } from '@insight/lib/WindowMessageRouter';
import { postSelection, SCOPE_PUBLISH_MS, SELECTION_CHANNEL, type SelectionMessage } from '@insight/lib/selection/channel';
import { captureBatch, selectionId } from '@insight/lib/selection/selection';
import type { ProjectScope } from '@insight/lib/selection/types';
import { ProjectScopeSync, type ScopeReceipt, type ScopeSession } from './ProjectScopeSync';

interface Peer {
    frame: HTMLIFrameElement;
    generation: string;
    origin: string;
}

interface Confirmation {
    requestId: string;
    finish: (receipt: ScopeReceipt) => void;
}

function send(peer: Peer, data: SelectionMessage): void {
    const target = peer.frame.contentWindow;
    if (target) postSelection(target, peer.origin, data);
}

export class SelectionHub {
    private readonly peers = new Set<Peer>();
    private readonly scopes = new ProjectScopeSync(scope => this.publish(scope), () => this.broadcast());
    private bot?: Peer;
    private draftId = '';
    private confirmation?: Confirmation;
    private onOpen = (): void => {};
    private stop?: () => void;

    public connect(session: ScopeSession, activeTab: string, onOpen: () => void): () => void {
        this.onOpen = onOpen;
        const unsubscribe = getWindowMessageRouter().subscribe(e => this.receive(e), isWindowMessageChannel(SELECTION_CHANNEL));
        const dispose = autorun(() => {
            if (!this.scopes.update(session, activeTab)) return;
            this.broadcast();
            if (this.draftId) void this.scopes.sync();
        });
        if (this.bot && !this.draftId) this.handshake(this.bot);
        return () => {
            dispose();
            unsubscribe();
        };
    }

    public attachModule(frame: HTMLIFrameElement): () => void {
        return this.attach(frame, false);
    }

    public attachBot(frame: HTMLIFrameElement): () => void {
        this.stop?.();
        const release = this.attach(frame, true);
        this.stop = release;
        return release;
    }

    private attach(frame: HTMLIFrameElement, agent: boolean): () => void {
        const peer: Peer = { frame, generation: '', origin: '' };
        this.peers.add(peer);
        if (agent) this.bot = peer;
        const load = (): void => {
            peer.origin = frameWindowMessageOrigin(frame.src);
            peer.generation = selectionId();
            if (this.bot === peer) this.invalidateDraft();
            this.handshake(peer);
        };
        frame.addEventListener('load', load);
        load();
        return () => {
            frame.removeEventListener('load', load);
            this.peers.delete(peer);
            if (this.bot === peer) {
                this.bot = undefined;
                this.invalidateDraft();
                this.stop = undefined;
            }
        };
    }

    private invalidateDraft(): void {
        this.draftId = '';
        this.confirmation?.finish({});
        this.broadcast();
    }

    private handshake(peer: Peer): void {
        if (peer === this.bot) send(peer, { event: 'hello', generation: peer.generation });
        else this.sendContext(peer);
    }

    private sendContext(peer: Peer): void {
        const context = this.scopes.context;
        if (!context) return;
        send(peer, {
            event: 'context',
            context,
            generation: peer.generation,
            draftId: this.draftId,
        });
    }

    private broadcast(): void {
        for (const peer of this.peers) this.sendContext(peer);
    }

    private receive(event: MessageEvent<SelectionMessage>): void {
        const data = event.data;
        const peer = [...this.peers].find(p => event.source && p.frame.contentWindow === event.source);
        if (!peer || !matchesWindowMessageOrigin(event.origin, peer.origin)) return;
        if (data.event === 'ready') {
            this.handshake(peer);
            return;
        }
        if (data.generation !== peer.generation) return;
        if (peer === this.bot) this.receiveBot(peer, data);
        else if (data.event === 'insert') this.insert(data);
    }

    private receiveBot(peer: Peer, data: SelectionMessage): void {
        switch (data.event) {
            case 'draft':
                if (data.previous !== this.draftId || !data.draftId) return;
                this.draftId = data.draftId;
                this.broadcast();
                if (!data.previous) void this.scopes.sync(true);
                break;
            case 'confirmed':
                if (this.confirmation && data.requestId === this.confirmation.requestId) {
                    this.confirmation.finish(data);
                }
                break;
            case 'sync': {
                if (!this.draftId || data.draftId !== this.draftId) return;
                const generation = peer.generation;
                void this.scopes.sync(true).then(ok => {
                    if (this.bot !== peer || peer.generation !== generation) return;
                    send(peer, { event: 'synced', generation, draftId: data.draftId, requestId: data.requestId, ok });
                });
                break;
            }
        }
    }

    private insert(data: Extract<SelectionMessage, { event: 'insert' }>): void {
        const context = this.scopes.context;
        if (!context || !this.bot || !this.draftId || data.draftId !== this.draftId ||
            data.scopeVersion !== context.scopeVersion) return;
        try {
            const items = captureBatch(data.items);
            if (items.some(item => item.evidenceState === 'live' && (
                (item.source.scopeVersion !== undefined && item.source.scopeVersion !== context.scopeVersion) ||
                item.source.targets.some(target => this.scopes.findScopeInfoByKey(target.projectKey)?.generation !== target.generation)
            ))) return;
            this.onOpen();
            send(this.bot, { ...data, items, generation: this.bot.generation });
        } catch {
            // Reject a malformed child message as a unit, never insert a partial batch.
        }
    }

    // Only the Agent iframe owns API credentials and is an allowed origin in development.
    private publish(scope: ProjectScope): Promise<ScopeReceipt> {
        const bot = this.bot;
        if (!bot || !this.draftId) return Promise.resolve({});
        return new Promise(resolve => {
            const requestId = selectionId();
            const finish = (receipt: ScopeReceipt): void => {
                clearTimeout(timer);
                if (this.confirmation?.requestId === requestId) this.confirmation = undefined;
                resolve(receipt);
            };
            const timer = setTimeout(() => finish({}), SCOPE_PUBLISH_MS);
            this.confirmation = { requestId, finish };
            send(bot, { event: 'publish', generation: bot.generation, requestId, scope });
        });
    }
}

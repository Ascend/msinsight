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
import {
    getWindowMessageRouter, isWindowMessageChannel, matchesWindowMessageOrigin, parentWindowMessageOrigin,
    withWindowMessageChannel,
} from '../WindowMessageRouter';
import { captureBatch, SelectionError } from './selection';
import type { ProjectScope, SelectionContext, SelectionSession, UiSelection } from './types';

export const SELECTION_CHANNEL = 'insight/selection/v2';
export const SCOPE_PUBLISH_MS = 10000;
// One initial publish, one conflict recovery, plus the host/iframe round trip.
export const SCOPE_RESYNC_MS = 2 * SCOPE_PUBLISH_MS + 2000;
type Address = Pick<SelectionSession, 'generation' | 'draftId'>;
export type SelectionMessage =
    | { event: 'ready' }
    | { event: 'hello'; generation: string }
    | { event: 'draft'; generation: string; draftId: string; previous: string }
    | ({ event: 'context'; context: SelectionContext } & Address)
    | ({ event: 'insert'; items: UiSelection[]; scopeVersion: number } & Address)
    | { event: 'publish'; generation: string; requestId: string; scope: ProjectScope }
    | { event: 'confirmed'; generation: string; requestId: string; version?: number; stale?: boolean; serverVersion?: number; retired?: Record<string, number> }
    | ({ event: 'sync'; requestId: string } & Address)
    | ({ event: 'synced'; requestId: string; ok: boolean } & Address);

export function postSelection(target: Window, origin: string, data: SelectionMessage): void {
    target.postMessage(withWindowMessageChannel(SELECTION_CHANNEL, data), origin);
}

export function sendToHost(data: SelectionMessage): void {
    if (window.parent === window) throw new SelectionError('unavailable');
    postSelection(window.parent, parentWindowMessageOrigin(), data);
}

export function listenToHost(receive: (message: SelectionMessage) => void): () => void {
    return getWindowMessageRouter().subscribe(event => {
        if (event.source === window.parent && matchesWindowMessageOrigin(event.origin, parentWindowMessageOrigin())) receive(event.data);
    }, isWindowMessageChannel(SELECTION_CHANNEL));
}

let current: SelectionSession | undefined;
const listeners = new Set<() => void>();
let disconnect: (() => void) | undefined;

export function subscribeSelectionContext(listener: () => void): () => void {
    listeners.add(listener);
    if (!disconnect && window.parent !== window) {
        disconnect = listenToHost(data => {
            if (data.event !== 'context') return;
            current = data;
            listeners.forEach(notify => notify());
        });
        sendToHost({ event: 'ready' });
    }
    return () => {
        listeners.delete(listener);
        if (!listeners.size) {
            disconnect?.();
            disconnect = undefined;
            current = undefined;
        }
    };
}

export const getSelectionSession = (): SelectionSession | undefined => current;

export function getSelectionContext(): SelectionContext {
    if (!current) throw new SelectionError('unavailable');
    return current.context;
}

// Pass the session captured when opening the menu, never retarget a delayed action.
export function emitSelectionItems(items: UiSelection[], session = current): void {
    if (!session?.draftId) throw new SelectionError('unavailable');
    if (session !== current) throw new SelectionError('changed');
    const { generation, draftId, context } = session;
    sendToHost({ event: 'insert', items: captureBatch(items), scopeVersion: context.scopeVersion, generation, draftId });
}

export interface BaselineCard {
    rankId: string;
    dbPath: string;
    deviceId?: string;
    isFtrace?: boolean;
}

export function parseBaselineMessage(
    event: Pick<MessageEvent, 'source' | 'origin' | 'data'>,
    cards: ReadonlyArray<{ rankInfo: { rankId: string; deviceId?: string }; dbPath: string }>,
    parent: Window = window.parent, origin = parentWindowMessageOrigin(),
): BaselineCard | null | undefined {
    // undefined: unrelated message. null: clear a removed, malformed or ambiguous baseline.
    if (event.source !== parent || !matchesWindowMessageOrigin(event.origin, origin)) return undefined;
    if (event.data?.event === 'baseline/remove') return null;
    if (event.data?.event !== 'baseline/add') return undefined;
    const incoming = event.data.body?.baseLine;
    const card = Array.isArray(incoming) && incoming.length === 1 ? incoming[0] : undefined;
    if (!card?.result || typeof card.rankId !== 'string' || !card.rankId || typeof card.dbPath !== 'string' || !card.dbPath) return null;
    const matches = cards.filter(c => c.rankInfo.rankId === card.rankId && c.dbPath === card.dbPath);
    if (matches.length > 1) return null;
    return { rankId: card.rankId, dbPath: card.dbPath, deviceId: matches[0]?.rankInfo.deviceId, isFtrace: card.isFtrace === true };
}

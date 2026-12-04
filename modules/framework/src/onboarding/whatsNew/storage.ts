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
import { localStorageService, LocalStorageKey } from '@insight/lib';
import { compareContentVersions, highestContentVersion, normalizeContentVersion, normalizeLegacyVersion } from './version';

export type WhatsNewStateRequest = (input: { kind: 'read' } | { kind: 'merge'; version: string }) => Promise<unknown>;

export interface WhatsNewStorage {
    shouldAutoShow: (version: string) => Promise<boolean>;
    markShown: (version: string) => Promise<void>;
}

type StoredState =
    | { state: 'ready'; highestShownVersion: string }
    | { state: 'missing' | 'invalid'; highestShownVersion: null };

class InvalidReleaseStateError extends Error {}

function persistenceErrorKind(error: unknown): string {
    if (error instanceof InvalidReleaseStateError) return 'invalid-response';
    if (!(error instanceof Error)) return 'other';
    // Match known transport/backend diagnostics without logging the raw error.
    switch (error.message) {
        case 'no connection':
        case 'connection is not initialized': return 'no-connection';
        case 'Request timed out': return 'timeout';
        case 'What\'s New state schema is unsupported.': return 'unsupported-schema';
        case 'What\'s New state storage is unavailable.': return 'storage-unavailable';
        default: return 'other';
    }
}

function parseState(value: unknown): StoredState {
    if (!value || typeof value !== 'object' || !('state' in value) || !('highestShownVersion' in value)) {
        throw new InvalidReleaseStateError();
    }
    if ((value.state === 'missing' || value.state === 'invalid') && value.highestShownVersion === null) {
        return { state: value.state, highestShownVersion: null };
    }
    const version = normalizeContentVersion(value.highestShownVersion);
    if (value.state !== 'ready' || !version) throw new InvalidReleaseStateError();
    return { state: 'ready', highestShownVersion: version };
}

function readLegacyHighest(): string | undefined {
    const stored: unknown = localStorageService.getItem(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS);
    const versions: unknown[] = Array.isArray(stored) ? stored : [];
    const legacy: unknown = localStorageService.getItem(LocalStorageKey.WHATS_NEW_SHOWN);
    return [...versions, legacy].reduce<string | undefined>((highest, value) =>
        highestContentVersion(highest, normalizeLegacyVersion(value)), undefined);
}

export function createWhatsNewStorage(request: WhatsNewStateRequest): WhatsNewStorage {
    let highest: string | undefined;
    let loading: Promise<void> | undefined;
    let writing = Promise.resolve();
    const reported = new Set<string>();
    const diagnose = (phase: 'read' | 'migrate' | 'write', error: unknown): void => {
        const kind = persistenceErrorKind(error);
        const key = `${phase}:${kind}`;
        if (reported.has(key)) return;
        reported.add(key);
        // eslint-disable-next-line no-console -- This local diagnostic contains only allowlisted categories.
        console.warn('[WhatsNew] persistence degraded', { phase, kind });
    };

    const merge = async (version: string): Promise<void> => {
        const state = parseState(await request({ kind: 'merge', version }));
        if (state.state !== 'ready' || compareContentVersions(state.highestShownVersion, version) < 0) {
            throw new InvalidReleaseStateError();
        }
        highest = highestContentVersion(highest, state.highestShownVersion);
    };
    const load = (): Promise<void> => {
        loading ??= (async (): Promise<void> => {
            const state = parseState(await request({ kind: 'read' }));
            if (state.state === 'ready') {
                highest = highestContentVersion(highest, state.highestShownVersion);
            } else if (state.state === 'missing') {
                const legacy = readLegacyHighest();
                highest = highestContentVersion(highest, legacy);
                if (legacy) await merge(legacy).catch(error => diagnose('migrate', error));
            }
        })().catch(error => diagnose('read', error));
        return loading;
    };

    return {
        async shouldAutoShow(version): Promise<boolean> {
            const release = normalizeContentVersion(version);
            if (!release) return false;
            await load();
            return !highest || compareContentVersions(release, highest) > 0;
        },
        async markShown(version): Promise<void> {
            const release = normalizeContentVersion(version);
            if (!release) return;
            highest = highestContentVersion(highest, release);
            writing = writing.then(async () => {
                await load();
                if (highest) await merge(highest);
            }).catch(error => diagnose('write', error));
            await writing;
        },
    };
}

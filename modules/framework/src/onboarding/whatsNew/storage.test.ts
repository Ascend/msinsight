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
import { createWhatsNewStorage, type WhatsNewStateRequest } from './storage';

jest.mock('@insight/lib', () => {
    const store = new Map<string, unknown>();
    return {
        LocalStorageKey: {
            WHATS_NEW_SHOWN: 'insight_whats_new_seen_version',
            WHATS_NEW_SHOWN_VERSIONS: 'insight_whats_new_seen_versions',
        },
        localStorageService: {
            __store: store,
            getItem: (key: string): unknown => (store.has(key) ? store.get(key) : null),
            setItem: (key: string, value: unknown): boolean => {
                store.set(key, value);
                return true;
            },
            removeItem: (key: string): void => { store.delete(key); },
        },
    };
});

const service = localStorageService as unknown as {
    __store: Map<string, unknown>;
    setItem: (key: string, value: unknown) => boolean;
};

const missing = { state: 'missing', highestShownVersion: null };
const ready = (version: string): object => ({ state: 'ready', highestShownVersion: version });

describe('What\'s New persistent highest version', () => {
    beforeEach(() => {
        service.__store.clear();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('shows new content without writing a record before rendering', async () => {
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockResolvedValue(missing);
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('26.2.1')).toBe(true);
        expect(request.mock.calls).toEqual([[{ kind: 'read' }]]);
        expect(service.__store.size).toBe(0);
    });

    it('does not show same or older content and compares numeric segments', async () => {
        const request = jest.fn(async () => ready('26.9.0'));
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('V26.9.0.beta')).toBe(false);
        expect(await storage.shouldAutoShow('26.8.9')).toBe(false);
        expect(await storage.shouldAutoShow('26.10.0')).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('migrates only the highest valid old version and keeps old keys untouched', async () => {
        const history = [true, {}, 'bad', '26.2.2', 'V26.10.0.beta', 'javascript:alert(1)'];
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN, '26.9.0.B102');
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS, history);
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockResolvedValueOnce(missing).mockResolvedValue(ready('26.10.0'));
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('26.9.1')).toBe(false);
        expect(request.mock.calls).toEqual([[{ kind: 'read' }], [{ kind: 'merge', version: '26.10.0' }]]);
        expect(service.__store.get(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS)).toBe(history);
        expect(service.__store.get(LocalStorageKey.WHATS_NEW_SHOWN)).toBe('26.9.0.B102');
    });

    it.each([ready('26.2.1'), { state: 'invalid', highestShownVersion: null }])(
        'does not resurrect old browser records when a state file exists: %j', async (state) => {
            service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS, ['99.0.0']);
            const request = jest.fn(async () => state);
            const storage = createWhatsNewStorage(request);
            expect(await storage.shouldAutoShow('26.2.2')).toBe(true);
            expect(request).toHaveBeenCalledTimes(1);
        });

    it('ignores unversioned legacy flags and invalid content versions', async () => {
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN, true);
        const request = jest.fn(async () => missing);
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('not-a-version')).toBe(false);
        await storage.markShown('not-a-version');
        expect(request).not.toHaveBeenCalled();
        expect(await storage.shouldAutoShow('26.2.1')).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('keeps the file highest value when manually displaying older content', async () => {
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockResolvedValue(ready('26.10.0'));
        const storage = createWhatsNewStorage(request);
        await storage.markShown('26.2.1');
        expect(request).toHaveBeenLastCalledWith({ kind: 'merge', version: '26.10.0' });
        expect(await storage.shouldAutoShow('26.9.0')).toBe(false);
        expect(service.__store.size).toBe(0);
    });

    it('does not let a delayed read undo a newer manual display', async () => {
        let resolveRead: (value: unknown) => void = () => {};
        const pending = new Promise<unknown>(resolve => { resolveRead = resolve; });
        const request: WhatsNewStateRequest = async input =>
            input.kind === 'read' ? pending : ready(input.version);
        const storage = createWhatsNewStorage(request);
        const checking = storage.shouldAutoShow('26.2.2');
        const recording = storage.markShown('26.3.0');
        resolveRead(ready('26.1.0'));
        expect(await checking).toBe(false);
        await recording;
        expect(await storage.shouldAutoShow('26.3.0')).toBe(false);
    });

    it('preserves fail-open reads and in-memory deduplication after failed writes', async () => {
        const request = jest.fn(async () => { throw new Error('unavailable'); });
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('26.2.1')).toBe(true);
        await expect(storage.markShown('26.2.1')).resolves.toBeUndefined();
        expect(await storage.shouldAutoShow('26.2.1')).toBe(false);
        expect(await storage.shouldAutoShow('26.1.0')).toBe(false);
    });

    it('reports only sanitized, deduplicated persistence categories while keeping the fallback', async () => {
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockRejectedValueOnce(new Error('Request timed out'))
            .mockRejectedValueOnce(new Error('What\'s New state schema is unsupported.'))
            .mockRejectedValueOnce(new Error('What\'s New state schema is unsupported.'))
            .mockRejectedValue(new Error('private storage path'));
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('26.2.1')).toBe(true);
        await storage.markShown('26.2.1');
        await storage.markShown('26.2.2');
        await storage.markShown('26.2.3');
        expect(await storage.shouldAutoShow('26.2.3')).toBe(false);
        expect(jest.mocked(console.warn).mock.calls).toEqual([
            ['[WhatsNew] persistence degraded', { phase: 'read', kind: 'timeout' }],
            ['[WhatsNew] persistence degraded', { phase: 'write', kind: 'unsupported-schema' }],
            ['[WhatsNew] persistence degraded', { phase: 'write', kind: 'other' }],
        ]);
    });

    it('retains the legacy highest value if migration fails', async () => {
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN, '26.10.0');
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockResolvedValueOnce(missing).mockRejectedValue(new Error('read-only'));
        const storage = createWhatsNewStorage(request);
        expect(await storage.shouldAutoShow('26.9.0')).toBe(false);
        await storage.markShown('26.2.1');
        expect(request).toHaveBeenLastCalledWith({ kind: 'merge', version: '26.10.0' });
    });

    it.each([null, {}, { state: 'ready', highestShownVersion: 'bad' }])(
        'fails open without importing browser state on a malformed response: %j', async (response) => {
            service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN, '99.0.0');
            const request = jest.fn(async () => response);
            expect(await createWhatsNewStorage(request).shouldAutoShow('26.2.1')).toBe(true);
            expect(request).toHaveBeenCalledTimes(1);
        });

    it('rejects a lower persistence acknowledgement without losing the rendered version', async () => {
        const request = jest.fn<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>()
            .mockResolvedValueOnce(missing).mockResolvedValue(ready('26.1.0'));
        const storage = createWhatsNewStorage(request);
        await storage.markShown('26.3.0');
        expect(await storage.shouldAutoShow('26.2.0')).toBe(false);
    });
});

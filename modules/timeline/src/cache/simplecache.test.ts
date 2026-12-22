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

import { SimpleCache } from './simplecache';
import { threadTraceRequestKey } from './threadTraceCache';

describe('SimpleCache shared range selection', () => {
    it.each(['unit/counter', 'unit/threadTracesSummary'] as const)('preserves boundary neighbors for %s', async method => {
        const cache = new SimpleCache();
        const source = { remote: 'local', port: 9000 };
        const rows = Array.from({ length: 10 }, (_, i) => [i * 10, i]);
        for (const [startTime, endTime, first, last] of [[0, 5, 0, 3], [35, 45, 2, 7], [200, 210, 8, 10]]) {
            const params = { dataSource: source, startTime, endTime, timePerPx: 1 };
            const key = method === 'unit/threadTracesSummary'
                ? threadTraceRequestKey(source, { ...params, requestKey: 'range', timePerPx: undefined })
                : 'range';
            cache.data.get(method).set(key, rows);
            expect((await cache.tryFetchFromCache(method, 'range', params))?.data).toEqual(rows.slice(first, last));
        }
    });
});

describe('SimpleCache summary queries', () => {
    const originalRequest = window.request;
    const params = { dataSource: { remote: 'local', port: 9000 }, processId: 'p', startTime: 0, endTime: 100, timePerPx: 1 };
    const points = [{ startTime: 10, duration: 20 }];
    afterEach(() => { window.request = originalRequest; });

    it('shares concurrent cold queries without duplicating retained payloads', async () => {
        const request = jest.fn().mockResolvedValue({ data: points });
        window.request = request;
        const cache = new SimpleCache();
        const results = await Promise.all(Array.from({ length: 40 }, () =>
            cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params)));
        expect(request).toHaveBeenCalledTimes(1);
        expect([...cache.data.get('unit/threadTracesSummary').values()]).toEqual([points]);
        for (const result of results) { expect(result?.data).toEqual(points); }
    });

    it('does not join a different source or request range', async () => {
        const other = [{ startTime: 30, duration: 10 }];
        window.request = jest.fn().mockResolvedValueOnce({ data: points }).mockResolvedValueOnce({ data: points })
            .mockResolvedValueOnce({ data: other });
        const cache = new SimpleCache();
        const remote = { ...params, dataSource: { remote: 'other' } };
        const results = await Promise.all([
            cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params),
            cache.tryFetchFromCache('unit/threadTracesSummary', 'p', { ...params, endTime: 200 }),
            cache.tryFetchFromCache('unit/threadTracesSummary', 'p', remote),
        ]);
        expect(results.map(r => r?.data)).toEqual([points, points, other]);
        expect((await cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params))?.data).toEqual(points);
        expect((await cache.tryFetchFromCache('unit/threadTracesSummary', 'p', remote))?.data).toEqual(other);
        expect(window.request).toHaveBeenCalledTimes(3);
    });

    it('discards old results on clear without abandoning queued callers or exceeding concurrency', async () => {
        const finish: Array<(value: { data: typeof points }) => void> = [];
        window.request = jest.fn().mockImplementation(() => new Promise(resolve => { finish.push(resolve); }));
        const cache = new SimpleCache();
        const old = Array.from({ length: 24 }, (_, i) => cache.tryFetchFromCache('unit/threadTracesSummary', `old-${i}`, params));
        await Promise.resolve();
        expect(window.request).toHaveBeenCalledTimes(20);
        cache.clear();
        const current = cache.tryFetchFromCache('unit/threadTracesSummary', 'current', params);
        await Promise.resolve();
        expect(window.request).toHaveBeenCalledTimes(20);
        finish.slice(0, 20).forEach(resolve => resolve({ data: points }));
        expect(await Promise.all(old)).toEqual(Array(24).fill(undefined));
        // 只允许新一代请求到达后端。
        expect(window.request).toHaveBeenCalledTimes(21);
        expect(cache.data.get('unit/threadTracesSummary').size).toBe(0);
        finish[20]({ data: points });
        expect((await current)?.data).toEqual(points);
        expect(cache.data.get('unit/threadTracesSummary').size).toBe(1);
    });

    it('retries an incomplete query rather than caching its failure', async () => {
        window.request = jest.fn().mockResolvedValueOnce({ data: undefined }).mockResolvedValue({ data: points });
        const cache = new SimpleCache();
        expect(await cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params)).toBeUndefined();
        expect((await cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params))?.data).toEqual(points);
        expect(window.request).toHaveBeenCalledTimes(2);
    });

    it('does not let an old completion remove the new generation single-flight entry', async () => {
        const finish: Array<(value: { data: typeof points }) => void> = [];
        window.request = jest.fn().mockImplementation(() => new Promise(resolve => { finish.push(resolve); }));
        const cache = new SimpleCache();
        const old = cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params);
        await Promise.resolve();
        cache.clear();
        const current = cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params);
        await Promise.resolve();
        finish[0]({ data: points });
        expect(await old).toBeUndefined();
        const joined = cache.tryFetchFromCache('unit/threadTracesSummary', 'p', params);
        await Promise.resolve();
        expect(window.request).toHaveBeenCalledTimes(2);
        finish[1]({ data: points });
        expect((await current)?.data).toEqual(points);
        expect((await joined)?.data).toEqual(points);
    });
});

describe('SimpleCache raw counter data', () => {
    const originalRequest = window.request;

    afterEach(() => {
        window.request = originalRequest;
    });

    it('keeps the replacement counter response when an old request fails after clear', async () => {
        const cache = new SimpleCache();
        let fail!: (error: Error) => void;
        const data = [{ timestamp: 10, value: { hits: 1 } }];
        window.request = jest.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
            .mockResolvedValueOnce({ data });
        const old = cache.fetchRawCounterData('lane', {});
        cache.clear();
        expect(await cache.fetchRawCounterData('lane', {})).toBe(data);
        fail(new Error('old request'));
        await expect(old).rejects.toThrow('old request');
        expect(await cache.fetchRawCounterData('lane', {})).toBe(data);
        expect(window.request).toHaveBeenCalledTimes(2);
    });

    it('reuses one in-flight and completed request until the session cache is cleared', async () => {
        const request = jest.fn().mockResolvedValue({
            data: [{ timestamp: 10, value: { hits: 9, misses: 1 } }],
        });
        window.request = request;
        const cache = new SimpleCache();
        const params = { dataSource: {} as never, startTime: 0, endTime: 100 };

        const [first, second] = await Promise.all([
            cache.fetchRawCounterData('thread-1-llc', params),
            cache.fetchRawCounterData('thread-1-llc', params),
        ]);

        expect(request).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);

        cache.clear();
        await cache.fetchRawCounterData('thread-1-llc', params);
        expect(request).toHaveBeenCalledTimes(2);
    });
});

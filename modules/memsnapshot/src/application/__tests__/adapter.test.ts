/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { runInAction } from 'mobx';
import { createAdapter } from '../adapter';

jest.mock('../../common/leaksWorker/blockWorker/worker', () => ({ workerDestroy: jest.fn() }));
jest.mock('../../rendering/stateWorker/worker', () => ({ workerDestroy: jest.fn() }));

it('clears dataset state while preserving the mounted viewport on removal', () => {
    const adapter = createAdapter();
    runInAction(() => {
        adapter.session.deviceIds = { 0: ['PTA'] };
        adapter.session.dbPath = '/synthetic/data';
        adapter.session.loadingBlocks = true;
        adapter.session.loadingOverview = true;
        adapter.session.memSnapshotParseLoading = true;
        adapter.session.memSnapshotParseFileId = '/synthetic/data.pickle';
        adapter.session.leaksWorkerInfo.renderOptions.viewport = { width: 1000, height: 480 };
        adapter.session.leaksWorkerInfo.sizeInfo.maxSize = 1024;
    });
    adapter.reset();
    expect(adapter.session.deviceIds).toEqual({});
    expect(adapter.session.dbPath).toBe('');
    expect(adapter.session.loadingBlocks).toBe(false);
    expect(adapter.session.loadingOverview).toBe(false);
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
    expect(adapter.session.memSnapshotParseFileId).toBe('');
    expect(adapter.session.leaksWorkerInfo.renderOptions.viewport).toEqual({ width: 1000, height: 480 });
    expect(adapter.session.leaksWorkerInfo.sizeInfo.maxSize).toBe(0);
});

const originalRequest = window.request;
beforeEach(() => { window.request = jest.fn().mockResolvedValue({}); });
afterEach(() => { window.request = originalRequest; });

it('tracks only the pending candidate and ignores delayed progress after completion', () => {
    const { events, session } = createAdapter();
    const pair = { baselinePath: '/a.pkl', candidatePath: '/b.pkl' };
    events.snapshotComparisonImport(pair);
    expect(window.request).toHaveBeenCalledWith({ command: 'Memory/snapshot/parseComparison', params: { path: '/b.pkl' } });
    events.snapshotComparisonProgress({ fileId: '/a.pkl', progress: 80 });
    expect(session.comparisonImport?.progress).toBeUndefined();
    events.snapshotComparisonProgress({ fileId: '/b.pkl', progress: 62 });
    events.snapshotComparisonProgress({ fileId: '/b.pkl', progress: 40 });
    expect(session.comparisonImport).toMatchObject({ progress: 62 });
    events.memSnapshotComparisonSources({ sources: [{ path: '/b.pkl' }] });
    events.snapshotComparisonProgress({ fileId: '/b.pkl', progress: 90 });
    expect(session.comparisonImport?.status).toBe('ready');
});

it('isolates a failed comparison import and discards late failures after reset', () => {
    const { events, session, reset } = createAdapter();
    const pair = { baselinePath: '/a.pkl', candidatePath: '/b.pkl' };
    events.snapshotComparisonImport(pair);
    events.snapshotComparisonFailed({ rankId: '/c.pkl', error: 'other import' });
    expect(session.comparisonImport?.status).toBe('loading');
    events.snapshotComparisonFailed({ rankId: '/b.pkl', error: 'parse failed' });
    expect(session.comparisonImport).toMatchObject({ status: 'error', reason: 'parse failed' });
    reset();
    events.snapshotComparisonFailed({ rankId: '/b.pkl', error: 'late' });
    expect(session.comparisonImport).toBeUndefined();
});

it('keeps a replacement import active when an earlier parse request fails', async () => {
    const { events, session } = createAdapter();
    let rejectFirst!: (reason: unknown) => void;
    window.request = jest.fn().mockReturnValueOnce(new Promise((_, reject) => { rejectFirst = reject; }))
        .mockResolvedValueOnce({}).mockRejectedValueOnce({ code: 7, message: 'invalid snapshot' });
    const pair = { baselinePath: '/a.pkl', candidatePath: '/b.pkl' };
    events.snapshotComparisonImport(pair);
    events.snapshotComparisonImport(pair);
    rejectFirst(new Error('late'));
    await Promise.resolve();
    expect(session.comparisonImport?.status).toBe('loading');
    events.snapshotComparisonImport(pair);
    await Promise.resolve();
    expect(session.comparisonImport).toMatchObject({ status: 'error', reason: '[7] invalid snapshot' });
});

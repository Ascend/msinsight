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

import { store } from '@/store';
import { updateSession } from '@/connection/notificationHandler';
import { clearTemporarySnapshotCandidate, getSnapshotComparisonSources, authorizeSnapshotRequest, setTemporarySnapshotCandidate } from '../memSnapshotComparisonSources';
import {
    parseLeaksSuccessHandler,
    parseMemSnapshotProgressHandler,
    parseMemSnapshotSliceReadyHandler,
} from './interceptorHandler';

jest.mock('@insight/lib/utils', () => ({
    getIndexByRankNameAndDeviceId: jest.fn(),
    getRankInfoKey: jest.fn((rankInfo: { rankId?: string }) => rankInfo.rankId ?? ''),
}), { virtual: true });

jest.mock('@/store', () => {
    const activeSession = {
        activeDataSource: {
            selectedFilePath: 'C:\\data\\snapshot.pickle',
            projectPath: ['C:\\data\\snapshot.pickle'],
        },
        dataSources: [],
        toBeActivedProject: undefined as { selectedFilePath?: string; projectPath?: string[] } | undefined,
        memSnapshotParseFileId: '',
        memSnapshotParseLoading: false,
        memSnapshotParseProgress: 0,
        fileHash: '',
        snapshotSlices: {} as Record<string, any>,
        snapshotParsingComplete: true,
        deviceIds: {} as Record<string, unknown>,
    };
    return {
        store: {
            sessionStore: {
                activeSession,
            },
        },
    };
}, { virtual: true });

jest.mock('@/connection/notificationHandler', () => ({
    updateSession: jest.fn(),
}), { virtual: true });

const mockedUpdateSession = updateSession as jest.MockedFunction<typeof updateSession>;

const completeSlices = {
    0: {
        sliceCount: 1,
        slices: [{ index: 0, startEventId: 0, endEventId: 99, ready: true }],
        readySlices: [0],
    },
};

describe('framework memsnapshot interceptors', () => {
    beforeEach(() => {
        const session = store.sessionStore.activeSession;
        session.activeDataSource.selectedFilePath = 'C:\\data\\snapshot.pickle';
        session.activeDataSource.projectPath = ['C:\\data\\snapshot.pickle'];
        session.toBeActivedProject = undefined;
        session.memSnapshotParseFileId = '';
        session.memSnapshotParseLoading = false;
        session.memSnapshotParseProgress = 0;
        session.fileHash = '';
        session.snapshotSlices = {};
        session.snapshotParsingComplete = true;
        session.deviceIds = {};
        session.dataSources = [];
        mockedUpdateSession.mockClear();
        mockedUpdateSession.mockImplementation((data: Record<string, unknown>) => {
            Object.assign(session, data);
            return data;
        });
    });

    it('only starts a comparison parse for the current confirmed path and consumes that confirmation', () => {
        const session = store.sessionStore.activeSession;
        const path = 'C:/data/candidate.pkl';
        const parse = (file: string) => authorizeSnapshotRequest(session, 'leaks',
            { command: 'Memory/snapshot/parseComparison', params: { path: file } });
        expect(parse(path)).toBe(false);
        setTemporarySnapshotCandidate(session, path);
        expect(parse('C:/data/other.pkl')).toBe(false);
        expect(parse(path)).toBe(true);
        expect(parse(path)).toBe(false);
        setTemporarySnapshotCandidate(session, path);
        clearTemporarySnapshotCandidate(session);
        expect(parse(path)).toBe(false);
    });

    it('makes the temporary comparison candidate queryable without adding it to the data manager', () => {
        const session = store.sessionStore.activeSession;
        const path = 'C:/data/temporary-comparison.pickle';
        setTemporarySnapshotCandidate(session, path);
        parseLeaksSuccessHandler({
            module: 'memsnapshot',
            dbPath: path,
            fileHash: 'temporary-revision',
            deviceIds: { 0: ['BLOCK'] },
            threadIds: [],
            snapshotParsingComplete: true,
            snapshotSlices: completeSlices,
        });
        expect(getSnapshotComparisonSources(session)).toEqual([expect.objectContaining({ path })]);
        expect(session.dataSources).toEqual([]);
        expect(session.activeDataSource.selectedFilePath).toBe('C:\\data\\snapshot.pickle');
        expect(mockedUpdateSession).not.toHaveBeenCalled();
        setTemporarySnapshotCandidate(session, 'C:/data/replacement.pickle');
        expect(getSnapshotComparisonSources(session)).toEqual([expect.objectContaining({ path })]);
        clearTemporarySnapshotCandidate(session);
        expect(getSnapshotComparisonSources(session)).toEqual([]);
    });

    it('makes an imported snapshot comparable when its final slice arrives while another snapshot is selected', () => {
        const session = store.sessionStore.activeSession;
        const path = 'C:/data/other.pickle';
        session.dataSources = [{ ...session.activeDataSource, children: [], projectPath: [path] }];
        const slice = { index: 0, startEventId: 0, endEventId: 99, ready: false };
        parseLeaksSuccessHandler({
            module: 'memsnapshot',
            dbPath: path,
            fileHash: 'other-revision',
            deviceIds: { 0: ['BLOCK'] },
            threadIds: [],
            snapshotParsingComplete: true,
            snapshotSlices: { 0: { eventCount: 100, sliceCount: 1, readySlices: [], slices: [slice] } },
        });
        expect(getSnapshotComparisonSources(session)).toHaveLength(0);
        parseMemSnapshotSliceReadyHandler({
            fileId: path,
            fileHash: 'other-revision',
            deviceId: '0',
            slice: { ...slice, ready: true },
        });
        expect(getSnapshotComparisonSources(session).map(source => source.path)).toEqual([path]);
        expect(mockedUpdateSession).not.toHaveBeenCalled();
    });

    it('ignores completion events from another data source', () => {
        parseLeaksSuccessHandler({
            module: 'memsnapshot',
            dbPath: 'D:\\other.pickle',
            deviceIds: { 0: ['BLOCK'] },
            threadIds: [],
            snapshotParsingComplete: true,
            snapshotSlices: completeSlices,
        } as any);

        expect(mockedUpdateSession).not.toHaveBeenCalled();
    });

    it('accepts a cache-hit completion while a folder import is still pending', () => {
        store.sessionStore.activeSession.toBeActivedProject = {
            projectName: 'data',
            selectedFilePath: 'C:\\data',
            projectPath: ['C:\\data'],
            children: [],
        };

        parseLeaksSuccessHandler({
            module: 'memsnapshot',
            dbPath: 'C:\\data\\snapshot.pickle',
            deviceIds: { 0: ['BLOCK'] },
            threadIds: [],
            fileHash: 'hash',
            snapshotParsingComplete: true,
            snapshotSlices: completeSlices,
        } as any);

        expect(store.sessionStore.activeSession.memSnapshotParseLoading).toBe(false);
        expect(store.sessionStore.activeSession.memSnapshotParseProgress).toBe(100);
        expect(store.sessionStore.activeSession.memSnapshotParseFileId).toBe('C:\\data\\snapshot.pickle');
    });

    it('ignores stale progress from a previous snapshot file', () => {
        parseMemSnapshotProgressHandler({ fileId: 'D:\\old.pickle', progress: 80 });

        expect(mockedUpdateSession).not.toHaveBeenCalled();
        expect(store.sessionStore.activeSession.memSnapshotParseProgress).toBe(0);
    });

    it('keeps overall parsing visible until every slice is ready', () => {
        parseMemSnapshotProgressHandler({ fileId: 'C:\\data\\snapshot.pickle', progress: 40 });
        expect(store.sessionStore.activeSession.memSnapshotParseLoading).toBe(true);
        expect(store.sessionStore.activeSession.memSnapshotParseProgress).toBe(40);

        const session = store.sessionStore.activeSession;
        session.fileHash = 'hash';
        session.snapshotSlices = {
            0: {
                eventCount: 200,
                sliceCount: 2,
                readySlices: [],
                slices: [
                    { index: 0, startEventId: 0, endEventId: 99, ready: false },
                    { index: 1, startEventId: 100, endEventId: 199, ready: false },
                ],
            },
        };
        parseMemSnapshotSliceReadyHandler({
            fileId: 'C:\\data\\snapshot.pickle',
            fileHash: 'hash',
            deviceId: '0',
            slice: { index: 0, startEventId: 0, endEventId: 99, ready: true },
        });

        expect(session.memSnapshotParseLoading).toBe(true);
        expect(session.snapshotSlices[0].readySlices).toEqual([0]);
    });
});

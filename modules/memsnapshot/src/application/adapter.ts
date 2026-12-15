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
import { type MemoryApplicationAdapter } from '../common/application/notifications';
import { workerDestroy } from '../common/leaksWorker/blockWorker/worker';
import { resetMemoryApplication } from '../common/shared/state/reset';
import { createSession, type MemSnapshotSession } from './session';
import * as snapshot from '../notifications/controller';
import { peakErrorDetails } from '../comparison/stackComparison';
import { normalizeSnapshotPath } from '../comparison/queries';
import { workerDestroy as stateWorkerDestroy } from '../rendering/stateWorker/worker';

export const createAdapter = (): MemoryApplicationAdapter<MemSnapshotSession> => {
    const session = createSession();
    let importAttempt = 0;
    const dispose = (): void => { workerDestroy(session); stateWorkerDestroy(session); };
    return {
        session,
        requests: ['language', 'theme', 'directory', 'memSnapshotSession'],
        dispose,
        reset: () => {
            dispose();
            runInAction(() => {
                session.comparisonImport = undefined;
                resetMemoryApplication(session);
                snapshot.removeMemSnapshot(session);
            });
        },
        reconcile: data => { snapshot.reconcileMemSnapshotSession(session, data); },
        isParsing: () => snapshot.isMemSnapshotParsing(session),
        events: {
            snapshotComparisonFailed: data => {
                const pending = session.comparisonImport;
                if (!pending || pending.status !== 'loading' || typeof data.rankId !== 'string' ||
                    normalizeSnapshotPath(data.rankId) !== normalizeSnapshotPath(pending.candidatePath)) return;
                runInAction(() => { session.comparisonImport = { ...pending, status: 'error', reason: data.error }; });
            },
            snapshotComparisonImport: ({ baselinePath, candidatePath }) => {
                const attempt = ++importAttempt;
                runInAction(() => { session.comparisonImport = { baselinePath, candidatePath, status: 'loading' }; });
                void window.request({ command: 'Memory/snapshot/parseComparison', params: { path: candidatePath } }).catch(reason => {
                    const pending = session.comparisonImport;
                    if (attempt !== importAttempt || pending?.status !== 'loading' ||
                        pending.baselinePath !== baselinePath || pending.candidatePath !== candidatePath) return;
                    runInAction(() => { session.comparisonImport = { ...pending, status: 'error', reason: peakErrorDetails(reason) }; });
                });
            },
            memSnapshotComparisonSources: data => {
                runInAction(() => {
                    session.comparisonSources = data.sources ?? [];
                    const pair = session.comparisonImport;
                    if (pair?.status === 'loading' && session.comparisonSources.some(source =>
                        normalizeSnapshotPath(source.path) === normalizeSnapshotPath(pair.candidatePath))) {
                        session.comparisonImport = { ...pair, status: 'ready' };
                    }
                });
            },
            'parse/leaksMemoryCompleted': data => {
                if (data.module === 'memsnapshot') snapshot.parseCompletedHandler(session, data);
            },
            'frame/loaded': data => { snapshot.frameLoadedHandler(session, data); },
            switchDirectory: data => { snapshot.switchDirectoryHandler(session, data); },
            'remote/import': data => { snapshot.importRemoteHandler(session, data); },
            snapshotComparisonProgress: data => {
                const pair = session.comparisonImport;
                if (pair?.status === 'loading' && typeof data.fileId === 'string' &&
                    normalizeSnapshotPath(data.fileId) === normalizeSnapshotPath(pair.candidatePath)) {
                    if (Number.isFinite(data.progress)) {
                        const progress = Math.min(100, Math.max(pair.progress ?? 0, Math.round(data.progress)));
                        runInAction(() => { session.comparisonImport = { ...pair, progress }; });
                    }
                }
            },
            'parse/memSnapshotProgress': data => { snapshot.parseProgressHandler(session, data); },
            'parse/memSnapshotSliceReady': data => { snapshot.parseSliceReadyHandler(session, data); },
        },
    };
};

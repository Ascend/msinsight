/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { createSession } from '../application/session';
import { frameLoadedHandler, importRemoteHandler, parseCompletedHandler, parseFailedHandler, parseProgressHandler, updateSessionHandler } from '../notifications/controller';

jest.mock('../common/leaksWorker/blockWorker/worker', () => ({ workerDestroy: jest.fn() }));
jest.mock('../rendering/stateWorker/worker', () => ({ workerDestroy: jest.fn() }));
jest.mock('@insight/lib', () => ({ errorCenter: { handleError: jest.fn() }, ErrorCode: { PARSE_FAIL: 1 }, WsError: class {} }));

const begin = () => {
    const session = createSession();
    importRemoteHandler(session, { projectPath: '/a.pkl', memSnapshotParseAttempt: 1, memSnapshotSourcePaths: ['/a.pkl'] });
    return session;
};
test('preserves the 2.0 snapshot parse-failure terminal state', () => {
    const session = begin();
    expect(session.memSnapshotParseLoading).toBe(true);
    parseFailedHandler(session, { fileId: '/a.pkl', error: 'broken snapshot' });
    expect(session.memSnapshotParseLoading).toBe(false);
    expect(session.memSnapshotParseFailure).toEqual({ fileId: '/a.pkl', error: 'broken snapshot' });
    parseProgressHandler(session, { fileId: '/a.pkl', progress: 95 });
    parseCompletedHandler(session, { dbPath: '/a.pkl', module: 'memsnapshot', fileHash: 'late', deviceIds: { '0': ['BLOCK'] } });
    expect(session.memSnapshotParseLoading).toBe(false);
    expect(session.fileHash).toBe('');
});
test('cold iframe metadata cannot clear a terminal failure from the same attempt', () => {
    const session = begin();
    parseFailedHandler(session, { fileId: '/a.pkl', error: 'broken snapshot' });
    updateSessionHandler(session, { module: 'memsnapshot', memSnapshotParseAttempt: 1, memSnapshotParseFailure: null, fileHash: 'old' });
    frameLoadedHandler(session, { selectedFilePath: '/a.pkl', memSnapshotParseAttempt: 1, memSnapshotParseFailure: null });
    expect(session.memSnapshotParseFailure?.error).toBe('broken snapshot');
    expect(session.memSnapshotParseLoading).toBe(false);
    expect(session.fileHash).toBe('');
});
test('a newer import attempt allows retry and rejects older metadata', () => {
    const session = begin();
    parseFailedHandler(session, { fileId: '/a.pkl', error: 'broken snapshot' });
    importRemoteHandler(session, { projectPath: '/a.pkl', memSnapshotParseAttempt: 2, memSnapshotSourcePaths: ['/a.pkl'] });
    expect(session.memSnapshotParseFailure).toBeNull();
    expect(session.memSnapshotParseLoading).toBe(true);
    updateSessionHandler(session, { module: 'memsnapshot', memSnapshotParseAttempt: 1, fileHash: 'old' });
    expect(session.memSnapshotParseAttempt).toBe(2);
    expect(session.fileHash).toBe('');
});
test('another source file cannot fail the selected snapshot', () => {
    const session = begin();
    parseFailedHandler(session, { fileId: '/b.pkl', error: 'other failure' });
    expect(session.memSnapshotParseFailure).toBeNull();
    expect(session.memSnapshotParseLoading).toBe(true);
});

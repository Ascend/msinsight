/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { createAdapter } from '../application/adapter';
import { errorCenter } from '@insight/lib';

jest.mock('../common/leaksWorker/blockWorker/worker', () => ({ workerDestroy: jest.fn() }));
jest.mock('../rendering/stateWorker/worker', () => ({ workerDestroy: jest.fn() }));
jest.mock('@insight/lib', () => ({
    errorCenter: { handleError: jest.fn() }, ErrorCode: { PARSE_FAIL: 1 }, WsError: Error,
}));

const startSelectedSnapshot = (): ReturnType<typeof createAdapter> => {
    const adapter = createAdapter();
    adapter.events['remote/import']({
        projectPath: '/selected.pkl',
        memSnapshotParseAttempt: 1,
        memSnapshotSourcePaths: ['/selected.pkl'],
    });
    return adapter;
};

test('backend rankId identifies a selected snapshot parse failure', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/fail']({ rankId: '/selected.pkl', error: 'selected parse failed' });
    expect(adapter.session.memSnapshotParseFailure).toEqual({ fileId: '/selected.pkl', error: 'selected parse failed' });
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
});

test('a late backend failure for another rankId cannot fail the selected snapshot', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/fail']({ rankId: '/previous.pkl', error: 'late unrelated failure' });
    expect(adapter.session.memSnapshotParseFailure).toBeNull();
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
});

test('an early backend failure is retained before the import response identifies the selected file', () => {
    const adapter = createAdapter();
    adapter.events.updateSession({
        memSnapshotParseAttempt: 1, memSnapshotSourcePaths: ['/pending.pkl'], memSnapshotImportPending: true,
    });
    adapter.events['parse/fail']({ rankId: '/pending.pkl', error: 'early parse failure' });
    expect(adapter.session.memSnapshotParseFailure).toEqual({ fileId: '/pending.pkl', error: 'early parse failure' });
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
    adapter.events['remote/import']({
        projectPath: ['/pending.pkl'],
        memSnapshotParseAttempt: 1,
        memSnapshotImportPending: false,
        memSnapshotSourcePaths: ['/pending.pkl'],
        memSnapshotParseFailure: null,
    });
    expect(adapter.session.memSnapshotParseFailure?.error).toBe('early parse failure');
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
    expect(errorCenter.handleError).toHaveBeenCalledTimes(1);
});

test.each([
    {}, { rankId: '' }, { rankId: '0' }, { fileId: '/trace.db' },
    { rankId: '/previous.pkl', fileId: '/selected.pkl' },
    { rankId: '/selected.pkl', fileId: '/previous.pkl' },
])('does not guess a snapshot for missing, ambiguous or unrelated identifiers: %p', ids => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/memSnapshotProgress']({ fileId: '/selected.pkl', progress: 37 });
    adapter.events['parse/fail']({ ...ids, error: 'unrelated' });
    expect(adapter.session.memSnapshotParseFailure).toBeNull();
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
    expect(adapter.session.memSnapshotParseProgress).toBe(37);
    expect(errorCenter.handleError).not.toHaveBeenCalled();
});

test('equivalent Windows identifiers preserve the backend spelling and report the failure once', () => {
    const adapter = createAdapter();
    adapter.events['remote/import']({ selectedFilePath: 'D:/Data/Test.PICKLE' });
    const failure = { rankId: 'D:\\Data\\Test.PICKLE', fileId: 'd:/data/test.pickle', error: '  failed  ' };
    adapter.events['parse/fail'](failure);
    adapter.events['parse/fail'](failure);
    expect(adapter.session.memSnapshotParseFailure).toEqual({ fileId: failure.rankId, error: 'failed' });
    expect(errorCenter.handleError).toHaveBeenCalledTimes(1);
});

test('ordinary import releases snapshot ownership and rejects delayed failures', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/fail']({ fileId: '/selected.pkl', error: 'previous' });
    expect(adapter.session.memSnapshotParseFailure?.error).toBe('previous');
    adapter.events['remote/import']({ dataSource: { projectPath: ['/trace.json'] }, importResult: { children: [] } });
    adapter.events['parse/fail']({ rankId: '/selected.pkl', error: 'late failure' });
    expect(adapter.session.memSnapshotSourcePaths).toEqual([]);
    expect(adapter.session.memSnapshotParseFailure).toBeNull();
    expect(adapter.session.memSnapshotParseFileId).toBe('');
    expect(adapter.session.memSnapshotParseAttempt).toBe(1);
});

test('a late ordinary response and previous directory cannot displace a pending snapshot', () => {
    const adapter = createAdapter();
    adapter.events.updateSession({
        memSnapshotParseAttempt: 2, memSnapshotSourcePaths: ['/pending.pkl'], memSnapshotImportPending: true,
    });
    adapter.events['remote/import']({ dataSource: { projectPath: ['/trace.json'] }, memSnapshotImportPending: true });
    adapter.events.switchDirectory({ selectedFilePath: '/old.pkl', memSnapshotImportPending: true });
    adapter.events['frame/loaded']({ selectedFilePath: '/old.pkl', memSnapshotParseAttempt: 2 });
    expect(adapter.session.memSnapshotParseFileId).toBe('');
    expect(adapter.session.memSnapshotImportPending).toBe(true);
    expect(adapter.session.memSnapshotSourcePaths).toEqual(['/pending.pkl']);
    adapter.events['parse/fail']({ rankId: '/pending.pkl', error: 'failed' });
    expect(adapter.session.memSnapshotParseFailure?.fileId).toBe('/pending.pkl');
});

test('a resolved directory owns only the selected snapshot, not sibling failures', () => {
    const adapter = createAdapter();
    adapter.events.updateSession({ memSnapshotParseAttempt: 1, memSnapshotSourcePaths: ['/folder'], memSnapshotImportPending: true });
    adapter.events['remote/import']({
        memSnapshotParseAttempt: 1,
        memSnapshotImportPending: false,
        projectPath: ['/folder'],
        importResult: { children: [{ filePath: '/folder/selected.pkl' }] },
    });
    adapter.events['parse/fail']({ rankId: '/folder/previous.pkl', error: 'sibling' });
    expect(adapter.session.memSnapshotParseFailure).toBeNull();
    expect(adapter.session.memSnapshotParseFileId).toBe('/folder/selected.pkl');
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
});

test('a failed sibling cannot keep ownership after an explicit selection', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/fail']({ rankId: '/selected.pkl', error: 'failed' });
    adapter.events.switchDirectory({ selectedFilePath: '/next.pkl' });
    expect(adapter.session.memSnapshotParseFileId).toBe('/next.pkl');
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
    adapter.events['parse/fail']({ rankId: '/selected.pkl', error: 'late' });
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
    adapter.events['parse/fail']({ rankId: '/next.pkl', error: 'current' });
    expect(adapter.session.memSnapshotParseFailure).toEqual({ fileId: '/next.pkl', error: 'current' });
});

test('same-generation or older metadata cannot clear a terminal failure', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/fail']({ rankId: '/selected.pkl', error: 'failed' });
    adapter.events['remote/import']({ memSnapshotParseAttempt: 1, memSnapshotParseFailure: null, importResult: { children: [] } });
    adapter.events['remote/import']({ memSnapshotParseAttempt: 0, selectedFilePath: '/old.db' });
    expect(adapter.session.memSnapshotParseFailure).toEqual({ fileId: '/selected.pkl', error: 'failed' });
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
    expect(adapter.session.memSnapshotSourcePaths).toEqual(['/selected.pkl']);
});

test('ordinary import clears completion metadata so later session updates cannot revive the previous file', () => {
    const adapter = startSelectedSnapshot();
    adapter.events['parse/leaksMemoryCompleted']({
        dbPath: '/selected.pkl',
        module: 'memsnapshot',
        fileHash: 'old',
        deviceIds: { 0: ['BLOCK'] },
        snapshotParsingComplete: true,
        snapshotSlices: { 0: { sliceCount: 1, readySlices: [0], slices: [{ ready: true }] } },
    });
    expect(adapter.session.fileHash).toBe('old');
    adapter.events['remote/import']({ selectedFilePath: '/trace.db' });
    adapter.events.updateSession({ memSnapshotImportPending: false });
    expect(adapter.session.memSnapshotParseFileId).toBe('');
    expect(adapter.session.memSnapshotParseLoading).toBe(false);
    expect(adapter.session.fileHash).toBe('');
    adapter.events['remote/import']({ selectedFilePath: '/selected.pkl' });
    expect(adapter.session.memSnapshotParseLoading).toBe(true);
    expect(adapter.session.fileHash).toBe('');
});

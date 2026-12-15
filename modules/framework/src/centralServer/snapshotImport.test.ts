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
import { addDataPath, CONNECTION_MAP } from './server';
import { GLOBAL_HOST } from './websocket/defs';
import type { Project } from './websocket/defs';
import type { Session } from '../entity/session';
import { importProject } from '@/utils/Request';
import { updateProject } from '@/utils/Project';
import { updateSession } from '@/connection/notificationHandler';
import connector from '@/connection';
import { ProjectAction } from '@/utils/enum';

jest.mock('./websocket/connection', () => ({ Connection: jest.fn() }));
jest.mock('@/connection', () => ({ __esModule: true, default: { send: jest.fn() } }));
jest.mock('@/utils/Request', () => ({ importProject: jest.fn() }));
jest.mock('@/utils/Rank', () => ({ updateRankMap: jest.fn() }));
jest.mock('@/utils/Project', () => ({ transformFile: jest.fn(), updateProject: jest.fn() }));
jest.mock('@/utils/useLoading', () => ({ closeLoading: jest.fn() }));
jest.mock('@/components/TabPane/Index', () => ({ updateDataScene: jest.fn() }));
jest.mock('@/connection/notificationHandler', () => ({ updateSession: jest.fn() }));
jest.mock('@/entity/session', () => ({ Session: jest.fn() }));
jest.mock('@insight/lib', () => ({ errorCenter: { handleError: jest.fn() }, WsError: Error }));
jest.mock('@/vscode-adapter', () => ({ isVscodeEnv: () => false }));

it.each([true, false])('restores early snapshot completion only for the selected file: %s', async matching => {
    const fileId = '/first.pickle';
    const selectedFilePath = matching ? fileId : '/another.pickle';
    const session = {
        module: 'memsnapshot',
        dbPath: fileId,
        fileHash: 'early-hash',
        deviceIds: { 0: ['BLOCK'] },
        memSnapshotParseFileId: fileId,
        memSnapshotParseLoading: false,
        memSnapshotParseProgress: 100,
        snapshotParsingComplete: true,
        snapshotSlices: { 0: { sliceCount: 1, readySlices: [0], slices: [{ index: 0, ready: true }] } },
        activeDataSource: { selectedFilePath: '', projectName: '' },
        actionListener: {},
        resetActionListener: jest.fn(),
        reset: jest.fn(function (this: any) { this.fileHash = ''; this.deviceIds = {}; this.snapshotSlices = {}; this.memSnapshotParseFileId = ''; }),
    } as unknown as Session;
    (importProject as jest.Mock).mockResolvedValue({ body: { reset: true, isLeaks: true, children: [{ type: 'RANK', filePath: selectedFilePath }] } });
    (updateProject as jest.Mock).mockImplementation(() => { session.activeDataSource.selectedFilePath = selectedFilePath; });
    (updateSession as jest.Mock).mockImplementation(data => Object.assign(session, data));
    CONNECTION_MAP.set(`${GLOBAL_HOST.remote}:${GLOBAL_HOST.port}`, {} as any);
    await addDataPath({ projectName: 'first', projectPath: [selectedFilePath] } as Project, ProjectAction.ADD_FILE, false, session);
    expect(session.reset).toHaveBeenCalled();
    expect(session.fileHash).toBe(matching ? 'early-hash' : '');
    if (matching) expect(connector.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'MemSnapshot', body: expect.objectContaining({ fileHash: 'early-hash', memSnapshotParseLoading: false }) }));
    CONNECTION_MAP.clear();
});

it.each([['/busy.pkl', false], ['/trace.json', true]] as const)(
    'handles a declined import with a response body for %s', async (path, expected) => {
        const session = { activeDataSource: {}, actionListener: {}, resetActionListener: jest.fn() } as unknown as Session;
        (importProject as jest.Mock).mockResolvedValue({ result: false, body: { children: [] } });
        (updateProject as jest.Mock).mockImplementation(() => {});
        CONNECTION_MAP.set(`${GLOBAL_HOST.remote}:${GLOBAL_HOST.port}`, {} as any);
        try {
            await expect(addDataPath({ projectName: 'test', projectPath: [path] } as Project,
                ProjectAction.ADD_FILE, false, session)).resolves.toBe(expected);
            expect(session.resetActionListener).toHaveBeenCalledTimes(expected ? 1 : 0);
        } finally {
            CONNECTION_MAP.clear();
        }
    });

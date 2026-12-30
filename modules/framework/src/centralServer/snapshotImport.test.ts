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
import { ProjectType } from '../utils/enum';
import { updateDataScene } from '@/components/TabPane/Index';
import { errorCenter } from '@insight/lib';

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

it('keeps the current project when a rejected import includes a response body', async () => {
    const session = { reset: jest.fn(), resetActionListener: jest.fn() } as unknown as Session;
    const project = { projectName: 'training', projectPath: ['/gpu.nsys-rep'] } as Project;
    (importProject as jest.Mock).mockResolvedValue({
        result: false,
        error: { code: 4112, message: 'Cannot start Nsight report import' },
        body: { reset: true, children: [], result: [] },
    });
    CONNECTION_MAP.set(`${GLOBAL_HOST.remote}:${GLOBAL_HOST.port}`, {} as any);
    try {
        await expect(addDataPath(project, ProjectAction.ADD_FILE, true, session)).resolves.toBe(false);
        expect(errorCenter.handleError).toHaveBeenCalled();
        expect(session.reset).not.toHaveBeenCalled();
        expect(session.resetActionListener).not.toHaveBeenCalled();
        expect(updateProject).not.toHaveBeenCalled();
    } finally {
        CONNECTION_MAP.clear();
    }
});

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

it.each([
    ['RANK', '/npu/cluster/rank0'],
    ['PROJECT', '/npu'],
])('preserves the NPU scene and selected %s node when a GPU report is appended', async (selectedFileType, selectedFilePath) => {
    const activeDataSource = {
        projectName: 'training',
        children: [{ type: 'CLUSTER', path: '/npu/cluster', projectType: ProjectType.DB_CLUSTER }],
        selectedFileType,
        selectedFilePath,
        selectedRankId: '0',
    };
    const session = { activeDataSource, actionListener: {}, resetActionListener: jest.fn() } as unknown as Session;
    const report = { type: 'RANK', projectType: ProjectType.NSYS_REP, filePath: '/gpu.nsys-rep', rankId: 'nsys:gpu', children: [] };
    (importProject as jest.Mock).mockResolvedValue({ body: { reset: false, children: [report] } });
    (updateDataScene as jest.Mock).mockClear();
    (updateProject as jest.Mock).mockReset();
    CONNECTION_MAP.set(`${GLOBAL_HOST.remote}:${GLOBAL_HOST.port}`, {} as any);
    await addDataPath({ projectName: 'training', projectPath: [report.filePath] } as Project, ProjectAction.ADD_FILE, false, session);
    expect(updateDataScene).not.toHaveBeenCalled();
    expect(updateProject).toHaveBeenCalledWith(expect.objectContaining({ selectedFileType, selectedFilePath, selectedRankId: '0' }));
    CONNECTION_MAP.clear();
});

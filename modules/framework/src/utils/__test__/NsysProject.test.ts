/* Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { store } from '@/store';
import { getHistoryProject } from '@/utils/Request';
import { addDataPath } from '@/centralServer/server';
import { Session } from '@/entity/session';
import { deleteProjectDataPath, getProjectFirstFile, handleProjectAction, loadHistoryProject, updateProject } from '../Project';
import { ProjectAction, ProjectType } from '../enum';
import { GLOBAL_HOST, type DataSource, type FileOrDirectory, type Project } from '../../centralServer/websocket/defs';

jest.mock('@/store', () => ({ store: { sessionStore: { activeSession: {} } } }));
jest.mock('@/connection', () => ({}));
jest.mock('@/utils/Request', () => ({ getHistoryProject: jest.fn() }));
jest.mock('@/centralServer/server', () => ({ addDataPath: jest.fn() }));
jest.mock('@/utils/Resource', () => ({}));
jest.mock('@/connection/sendNotification', () => ({}));
jest.mock('@/utils/Compare', () => ({ cancelBaselineData: jest.fn() }));
jest.mock('@/utils/Rank', () => ({}));
jest.mock('@/utils/useLoading', () => ({ openLoading: jest.fn(), closeLoading: jest.fn() }));

const npuPath = '/measurements';
const gpuPath = '/measurements/model.nsys-rep';
const rank = (path: string, projectType: ProjectType): FileOrDirectory => ({ path, name: path, type: 'RANK', projectType, children: [] });
const npu = rank(npuPath, ProjectType.DB);
const gpu = rank(gpuPath, ProjectType.NSYS_REP);
const historyRoot = (node: FileOrDirectory): object => ({
    type: 'PROJECT',
    projectType: node.projectType,
    filePath: node.path,
    children: [{ type: 'RANK', fileDir: node.name, filePath: node.path, rankId: node.rankId, projectType: node.projectType, children: [] }],
});

it('retains both roots when the GPU report is stored under the NPU directory, including replay and removal', async () => {
    const session = store.sessionStore.activeSession;
    Object.assign(session, {
        dataSources: [],
        activeDataSource: { projectName: '', selectedFilePath: '' },
        getDataSourceByProjectName: (name: string): DataSource | undefined => session.dataSources.find(source => source.projectName === name),
    });
    const addSource = (node: FileOrDirectory): void => updateProject({
        projectAction: ProjectAction.ADD_FILE,
        projectName: 'study',
        projectPath: [node.path],
        selectedFileType: 'RANK',
        selectedFilePath: node.path,
        children: [node],
        hasConflict: false,
    });
    addSource(npu);
    addSource(gpu);
    expect(session.activeDataSource.projectPath).toEqual([npuPath, gpuPath]);
    expect(session.activeDataSource.children.map(child => child.path)).toEqual([npuPath, gpuPath]);

    (getHistoryProject as jest.Mock).mockResolvedValue({ projectDirectoryList: [{ projectName: 'study', children: [historyRoot(npu), historyRoot(gpu)] }] });
    await loadHistoryProject();
    const reopened = session.dataSources[0];
    expect(reopened.projectPath).toEqual([npuPath, gpuPath]);
    deleteProjectDataPath(reopened, npuPath);
    expect(reopened.children.map(child => child.path)).toEqual([gpuPath]);
    expect(reopened.projectPath).toEqual([gpuPath]);
});

it.each(['/data/', 'C:\\data\\'])('keeps reopened NPU sibling directories under %s when appending a GPU report', async parent => {
    const session = store.sessionStore.activeSession;
    const sourcePaths = [`${parent}run1`, `${parent}run10`];
    const report = rank(`${parent}model.nsys-rep`, ProjectType.NSYS_REP);
    (getHistoryProject as jest.Mock).mockResolvedValue({
        projectDirectoryList: [{ projectName: 'study', children: sourcePaths.map(path => historyRoot(rank(path, ProjectType.DB))) }],
    });
    await loadHistoryProject();
    Object.assign(session, {
        activeDataSource: { ...session.dataSources[0], selectedFilePath: sourcePaths[0] },
        getDataSourceByProjectName: (name: string): DataSource | undefined => session.dataSources.find(source => source.projectName === name),
    });
    updateProject({
        projectAction: ProjectAction.ADD_FILE,
        projectName: 'study',
        projectPath: [report.path],
        selectedFileType: 'RANK',
        selectedFilePath: sourcePaths[0],
        children: [report],
        hasConflict: false,
    });
    expect(session.activeDataSource.children.map(child => child.path)).toEqual([...sourcePaths, report.path]);
});

const gpuRank = { ...gpu, rankId: 'nsys:gpu' };
const npuRank = { ...npu, path: '/measurements/rank0', rankId: '0', projectType: ProjectType.DB_CLUSTER };
const cluster: FileOrDirectory = { ...npu, type: 'CLUSTER', projectType: ProjectType.DB_CLUSTER, children: [npuRank] };
const mixed: Project = { projectName: 'study', projectPath: [gpuPath, npuPath], children: [gpuRank, cluster] };

it('defaults a mixed project tree to its first profiling leaf in either source order', () => {
    expect(getProjectFirstFile(mixed)).toBe(npuRank);
    expect(getProjectFirstFile({ ...mixed, children: [cluster, gpuRank] })).toBe(npuRank);
    expect(getProjectFirstFile({ ...mixed, children: [gpuRank] })).toBe(gpuRank);
});

it.each([
    { source: mixed, explicit: undefined, path: npuRank.path, rankId: '0', type: 'RANK' },
    { source: mixed, explicit: gpuRank, path: gpuPath, rankId: gpuRank.rankId, type: 'RANK' },
    { source: mixed, explicit: cluster, path: npuPath, rankId: undefined, type: 'CLUSTER' },
    { source: { ...mixed, projectPath: [npuPath], children: [cluster] }, explicit: undefined, path: npuPath, rankId: undefined, type: 'PROJECT' },
    { source: { ...mixed, projectPath: ['/reports'], children: [gpuRank] }, explicit: undefined, path: '/reports', rankId: undefined, type: 'PROJECT' },
])('uses $type $path for rank $rankId when switching projects', async ({ source, explicit, path, rankId, type }) => {
    const session = store.sessionStore.activeSession;
    Object.assign(session, { dataSources: [source], activeDataSource: { projectName: 'other' } });
    (addDataPath as jest.Mock).mockResolvedValue(false);
    await handleProjectAction({
        action: ProjectAction.SWITCH_PROJECT,
        project: { projectName: source.projectName, projectPath: [source.projectPath[0]], children: [] },
        isConflict: false,
        selectedFileType: explicit?.type,
        selectedFilePath: explicit?.path,
        selectedRankId: explicit?.rankId,
    });
    expect(addDataPath).toHaveBeenLastCalledWith(expect.objectContaining({
        selectedFileType: type, selectedFilePath: path, selectedRankId: rankId, projectPath: source.projectPath,
    }), ProjectAction.SWITCH_PROJECT, false, session);
});

describe('mixed project sessions', () => {
    const previous = store.sessionStore.activeSession;
    let session: Session;
    beforeEach(() => {
        session = new Session();
        Object.assign(store.sessionStore, { activeSession: session });
    });
    afterEach(() => {
        Object.assign(store.sessionStore, { activeSession: previous });
    });

    const add = (source: FileOrDirectory, root: string): void => updateProject({
        projectAction: ProjectAction.ADD_FILE,
        projectName: mixed.projectName,
        projectPath: [root],
        children: [source],
        selectedFileType: 'RANK',
        selectedFilePath: source.path,
        selectedRankId: source.rankId,
        hasConflict: false,
    });

    it.each([true, false])('keeps completion events on the flat profiling cluster (GPU first = %s)', gpuFirst => {
        if (gpuFirst) {
            add(gpuRank, gpuPath);
            expect(session.clusterPageInfo.clusterList).toEqual([]);
        }
        add(npuRank, npuPath);
        session.setClusterParsed(npuPath);
        session.setClusterDurationParsed(npuPath);
        if (!gpuFirst) { add(gpuRank, gpuPath); }
        expect(session.clusterPageInfo).toEqual({
            clusterList: [expect.objectContaining({ path: npuPath, parsed: true, durationParsed: true })],
            selectedClusterPath: npuPath,
        });
    });

    it('uses the original Windows root of the profiling rank when appending to a selected report project', () => {
        const reportRoot = 'C:\\Data\\Run1';
        const profilingRoot = 'C:\\Data\\Run10\\';
        add({ ...gpuRank, path: 'C:/data/run1/a.nsys-rep' }, reportRoot);
        session.activeDataSource = { ...session.activeDataSource, selectedFileType: 'PROJECT', selectedFilePath: '' };
        add({ ...npuRank, path: 'C:/data/run10/rank0', projectType: ProjectType.TEXT_CLUSTER }, profilingRoot);
        expect(session.clusterPageInfo.selectedClusterPath).toBe(profilingRoot);
    });

    it('keeps the active explicit cluster when selecting a sibling GPU report', () => {
        const secondRank = { ...npuRank, path: '/other/rank0' };
        const second = { ...cluster, path: '/other', children: [secondRank] };
        session.activeDataSource = {
            ...GLOBAL_HOST, ...mixed, children: [gpuRank, cluster, second], selectedFileType: 'RANK', selectedFilePath: secondRank.path,
        };
        session.setClusterParsed(second.path);
        session.activeDataSource = { ...session.activeDataSource, selectedFilePath: gpuPath, selectedRankId: gpuRank.rankId };
        expect(session.clusterPageInfo.selectedClusterPath).toBe(second.path);
        expect(session.clusterPageInfo.clusterList[1].parsed).toBe(true);

        session.reset();
        session.activeDataSource = { ...GLOBAL_HOST, ...mixed, selectedFileType: 'RANK', selectedFilePath: gpuPath };
        expect(session.clusterPageInfo.selectedClusterPath).toBe(cluster.path);
    });

    it('retains all import roots and profiling ranks but lists overlapping reports once on replay and switch', async () => {
        const directory = '/measurements/reports';
        const secondRank = { ...npuRank, path: '/measurements/rank1', rankId: '1' };
        const report = { ...gpuRank, path: `${directory}/model.nsys-rep` };
        const roots = [directory, report.path, npuPath];
        (getHistoryProject as jest.Mock).mockResolvedValue({
            projectDirectoryList: [{
                projectName: mixed.projectName,
                children: [
                    { ...historyRoot(report), filePath: directory }, historyRoot(report),
                    { ...historyRoot(npuRank), filePath: npuPath }, { ...historyRoot(secondRank), filePath: npuPath },
                ],
            }],
        });
        await loadHistoryProject();
        const expectedPaths = [report.path, npuRank.path, secondRank.path];
        expect(session.dataSources[0].projectPath).toEqual(roots);
        expect(session.dataSources[0].children.map(child => child.path)).toEqual(expectedPaths);
        updateProject({
            projectAction: ProjectAction.SWITCH_PROJECT,
            projectName: mixed.projectName,
            projectPath: roots,
            selectedFileType: 'RANK',
            selectedFilePath: report.path,
            selectedRankId: report.rankId,
            children: [report, { ...report }, npuRank, secondRank],
            hasConflict: false,
        });
        expect(session.activeDataSource.projectPath).toEqual(roots);
        expect(session.activeDataSource.children.map(child => child.path)).toEqual(expectedPaths);
        expect(session.clusterPageInfo.selectedClusterPath).toBe(npuPath);
    });
});

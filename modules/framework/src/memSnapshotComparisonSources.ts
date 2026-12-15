import type { ErrorMsg } from './centralServer/websocket/connection';
import type { Session } from './entity/session';
import type { ConnectHost, DataRequest, FileOrDirectory } from './centralServer/websocket/defs';
import { normalizeFilePath } from './utils/filePath';

interface SnapshotSource {
    path: string;
    revision: string;
    devices: Session['snapshotSlices'];
    types?: Record<string, string[]>;
    remote: string;
    port: number;
    complete: boolean;
}

const snapshots = new WeakMap<Session, Map<string, SnapshotSource>>();
interface CandidateHistory {
    baselineKey: string;
    paths: Set<string>;
    pendingImport?: string;
}
const temporaryCandidates = new WeakMap<Session, CandidateHistory>();
const sourceKey = (remote: string, port: number, path: string): string =>
    JSON.stringify([remote, port, normalizeFilePath(path)]);

export const clearTemporarySnapshotCandidate = (session: Session): void => {
    const history = temporaryCandidates.get(session);
    for (const key of history?.paths ?? []) snapshots.get(session)?.delete(key);
    temporaryCandidates.delete(session);
};

export const setTemporarySnapshotCandidate = (session: Session, path: string): void => {
    const { remote, port, selectedFilePath } = session.activeDataSource;
    const baselineKey = sourceKey(remote, port, selectedFilePath);
    if (temporaryCandidates.get(session)?.baselineKey !== baselineKey) clearTemporarySnapshotCandidate(session);
    const history: CandidateHistory = temporaryCandidates.get(session) ?? { baselineKey, paths: new Set<string>() };
    const key = sourceKey(remote, port, path);
    history.paths.add(key);
    history.pendingImport = path;
    temporaryCandidates.set(session, history);
    snapshots.get(session)?.delete(key);
};

export const isTemporarySnapshotCandidate = (session: Session, path: string, host: ConnectHost = session.activeDataSource): boolean => {
    const active = session.activeDataSource;
    const history = temporaryCandidates.get(session);
    return history?.baselineKey === sourceKey(active.remote, active.port, active.selectedFilePath) &&
        history.paths.has(sourceKey(host.remote, host.port, path));
};
const containsFile = (nodes: FileOrDirectory[], path: string): boolean =>
    nodes.some(node => normalizeFilePath(node.path) === path || containsFile(node.children ?? [], path));

export const rememberSnapshotComparisonSource = (
    session: Session, path: string, revision: string, devices: Session['snapshotSlices'], complete: boolean, types?: Record<string, string[]>,
): void => {
    if (!path) return;
    const { remote, port } = session.activeDataSource;
    const key = sourceKey(remote, port, path);
    const registry = snapshots.get(session) ?? new Map<string, SnapshotSource>();
    snapshots.set(session, registry);
    registry.set(key, { path, revision, devices, types, remote, port, complete });
};

export const updateSnapshotComparisonSlice = (
    session: Session, path: string, revision: string, deviceId: string, slice: Session['snapshotSlices'][string]['slices'][number],
): void => {
    const { remote, port } = session.activeDataSource;
    const source = snapshots.get(session)?.get(sourceKey(remote, port, path));
    const device = source?.devices[deviceId];
    if (!source || !device || source.revision !== revision || slice.index < 0 || slice.index >= device.sliceCount) return;
    const slices = [...device.slices];
    slices[slice.index] = { ...slice };
    source.devices = {
        ...source.devices,
        [deviceId]: { ...device, slices, readySlices: slices.filter(item => item?.ready).map(item => item.index) },
    };
};

export const getSnapshotComparisonSources = (session: Session): SnapshotSource[] => {
    const active = session.activeDataSource;
    if (session.module === 'memsnapshot' && session.dbPath && session.snapshotParsingComplete &&
        !session.memSnapshotParseLoading && normalizeFilePath(session.dbPath) === normalizeFilePath(active.selectedFilePath)) {
        rememberSnapshotComparisonSource(session, session.dbPath, session.fileHash, session.snapshotSlices, true, session.deviceIds);
    }
    const projects = session.dataSources.filter(project => project.remote === active.remote && project.port === active.port);
    return [...(snapshots.get(session)?.values() ?? [])].flatMap(source => {
        const path = normalizeFilePath(source.path);
        const imported = source.remote === active.remote && source.port === active.port &&
            projects.some(project => project.projectPath.some(item => normalizeFilePath(item) === path) ||
                containsFile(project.children, path));
        const temporary = source.remote === active.remote && source.port === active.port &&
            isTemporarySnapshotCandidate(session, source.path);
        if ((!imported && !temporary) || !source.complete) return [];
        const devices = Object.fromEntries(Object.entries(source.devices).filter(([, device]) =>
            device.sliceCount > 0 && device.slices.length === device.sliceCount &&
            device.slices.filter(slice => slice?.ready).length === device.sliceCount));
        return Object.keys(devices).length > 0 ? [{ ...source, devices }] : [];
    });
};

const previewCommands = new Set(['allocations', 'allocationLines', 'state', 'frameTree', 'detail', 'events', 'blocks']
    .map(name => `Memory/snapshot/${name}`));

export const isSnapshotComparisonRequest = ({ command, params }: DataRequest): boolean =>
    command === 'Memory/snapshot/parseComparison' || params?.snapshotComparisonFile !== undefined;

export const authorizeSnapshotRequest = (session: Session, moduleName: string, { command, params }: DataRequest): boolean => {
    const file = params?.snapshotComparisonFile;
    if (command === 'Memory/snapshot/parseComparison') {
        const path = params?.path;
        const history = temporaryCandidates.get(session);
        if (moduleName !== 'leaks' || file !== undefined || typeof path !== 'string' || !history ||
            path !== history.pendingImport || !isTemporarySnapshotCandidate(session, path)) return false;
        // Only a fresh confirmation in the host file picker authorizes a parse.
        history.pendingImport = undefined;
        return true;
    }
    return file === undefined || (moduleName === 'leaks' && previewCommands.has(command) &&
        getSnapshotComparisonSources(session).some(source => source.path === file && source.revision === params?.snapshotComparisonRevision));
};

export async function requestSnapshotComparison<T>(
    session: Session | undefined, moduleName: string, args: DataRequest, send: () => Promise<T>,
): Promise<T | ErrorMsg> {
    if (!session || !authorizeSnapshotRequest(session, moduleName, args)) {
        return { error: { code: -1, message: 'Snapshot comparison source is unavailable.' } };
    }
    try {
        return await send();
    } catch (reason) {
        return { error: { code: -1, message: reason instanceof Error ? reason.message : String(reason) } };
    }
}

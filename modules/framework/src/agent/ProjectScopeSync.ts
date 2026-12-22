/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import type { DataFormat, ProjectScope, ScopeInfo, SelectionContext } from '@insight/lib/selection/types';
import type { Session } from '../entity/session';

export interface ScopeReceipt {
    version?: number;
    stale?: boolean;
    serverVersion?: number;
    retired?: Record<string, number>;
}

export type ScopePublisher = (scope: ProjectScope) => Promise<ScopeReceipt>;
export type ScopeSession = Pick<Session, 'dataSources' | 'activeDataSource' | 'projectImports' | 'parseCompleted' |
'isFullDb' | 'isHybridParse' | 'isBinary' | 'isOnlyTraceJson' | 'loading' | 'clusterPageInfo' | 'compareSet' |
'isCompareStatus' | 'operatorCardInfos' | 'memoryCardInfos' | 'statisticDbPaths' | 'memSnapshotParseFailure' |
'memSnapshotParseLoading' | 'memSnapshotImportPending' | 'memSnapshotParseFileId'>;

type Project = ProjectScope['projects'][number];
interface Resident {
    info: ScopeInfo;
    fingerprint: string;
    // At most one selected rank, not a mirror of the project's card registry.
    binding?: Project['cardDbMap'];
}

// A returning window advances past the server clock only on an explicit conflict.
let clock = Math.floor((performance.timeOrigin || Date.now()) * 1024);
const nextVersion = (): number => ++clock;

function formatOf(session: ScopeSession, roots: string[]): DataFormat {
    if (session.isHybridParse) return 'mixed';
    if (session.memSnapshotParseFileId || /\.(pkl|pickle)$/i.test(session.activeDataSource.selectedFilePath)) return 'pkl';
    if (session.isBinary) return 'bin';
    if (session.isFullDb) return 'db';
    if (session.isOnlyTraceJson) return 'text';
    const file = session.activeDataSource.selectedFilePath || roots[0] || '';
    if (/\.bin$/i.test(file)) return 'bin';
    if (/\.(pkl|pickle)$/i.test(file)) return 'pkl';
    if (/\.json$|(?:^|[\\/_])mindstudio_insight_data\.db$/i.test(file)) return 'text';
    if (/\.(db|sqlite|sqlite3)$/i.test(file)) return 'db';
    // Ordinary profiler directories are TEXT too; isOnlyTraceJson covers just a subset.
    if (session.parseCompleted && Object.is(session.isFullDb, false) && Object.is(session.isBinary, false) &&
        file && !/\.[^\\/.]+$/.test(file)) return 'text';
    return 'unknown';
}

// Derive bindings from existing completed notifications, never from a filename guess.
// Only the active project owns these ephemeral session fields.
function runtimeBindings(session: ScopeSession): Project['cardDbMap'] {
    const rank = session.activeDataSource.selectedRankId;
    const entries = new Map<string, Set<string>>();
    const statisticPaths = session.statisticDbPaths ?? {};
    function add(id: string, dbPath: string): void {
        if (!id || !dbPath || (rank && rank !== id)) return;
        const paths = entries.get(id) ?? new Set<string>();
        paths.add(dbPath);
        entries.set(id, paths);
    }
    for (const { rankInfo, dbPath } of [...(session.operatorCardInfos ?? []), ...(session.memoryCardInfos ?? [])]) {
        add(rankInfo.rankId, dbPath);
    }
    for (const [id, path] of Object.entries(statisticPaths)) add(id, path);
    // Multiple ranks without an explicit active card are discovery-only. Do not
    // mirror an entire cluster or promote one arbitrary card as its source.
    if (entries.size !== 1) return undefined;
    const [[id, paths]] = entries;
    const unverified = paths.size !== 1 || statisticPaths[id] === '';
    return { [id]: [...paths].sort().map(dbPath => ({ dbPath, unverified })) };
}

export class ProjectScopeSync {
    private residents = new Map<string, Resident>();
    private scope?: ProjectScope;
    private signature = '';
    private compareSignature = '';
    private compareRevision = 0;
    private activeTab = '';
    private confirmed = -1;
    private publishing?: Promise<boolean>;

    constructor(private readonly publish: ScopePublisher, private readonly onRecovery?: () => void) {}

    public findScopeInfoByKey(key: string): ScopeInfo | undefined {
        for (const { info } of this.residents.values()) if (info.projectKey === key) return info;
        return undefined;
    }

    public update(session: ScopeSession, activeTab: string): boolean {
        const active = session.activeDataSource;
        const next = new Map<string, Resident>();
        const projects: Project[] = [];
        for (const source of session.dataSources ?? []) {
            const { projectName } = source;
            if (!projectName) continue;
            const isActive = active?.projectName === projectName;
            const roots = [...new Set([...(source.projectPath ?? []), ...(source.children ?? []).map(child => child.path)].filter(Boolean))];
            const previous = this.residents.get(projectName);
            const fingerprint = JSON.stringify([source.remote, source.port, session.projectImports?.get(projectName), [...roots].sort()]);
            const ready = isActive && session.parseCompleted && !session.loading && !session.memSnapshotParseLoading &&
                !session.memSnapshotImportPending && !session.memSnapshotParseFailure;
            const binding = ready ? runtimeBindings(session) : undefined;
            const rank = binding && Object.keys(binding)[0];
            const replaced = rank && previous?.binding?.[rank] && JSON.stringify(previous.binding) !== JSON.stringify(binding);
            const same = previous?.fingerprint === fingerprint && !replaced;
            const generation = same && previous ? previous.info.generation : nextVersion();
            const info: ScopeInfo = same && previous
                ? { ...previous.info }
                : {
                    projectKey: previous?.info.projectKey ?? 'proj_' + generation.toString(36),
                    generation,
                    projectName,
                    dataFormat: 'unknown',
                    parseState: 'unknown',
                };
            if (isActive) {
                info.parseState = session.memSnapshotParseFailure ? 'failed' : ready ? 'ready' : 'pending';
                info.dataFormat = formatOf(session, roots);
                info.selectedClusterPath = session.clusterPageInfo?.selectedClusterPath || undefined;
            }
            // Keep the last binding while focus moves, but never publish it as ready
            // during a parse or carry it across a new import.
            const retained = binding ?? (same ? previous?.binding : undefined);
            next.set(projectName, { fingerprint, info, binding: retained });
            const cardDbMap = isActive ? binding : retained;
            projects.push({ ...info, roots, cardDbMap: info.parseState === 'ready' ? cardDbMap : undefined });
        }
        this.residents = next;
        const activeProjectKey = next.get(active?.projectName)?.info.projectKey;
        const baseline = session.compareSet?.baseline;
        const comparison = session.compareSet?.comparison;
        const compareSet = {
            enabled: Boolean(session.isCompareStatus),
            baselineProjectKey: next.get(baseline?.projectName)?.info.projectKey,
            comparisonProjectKey: session.isCompareStatus ? next.get(comparison?.projectName)?.info.projectKey : undefined,
        };
        const signature = JSON.stringify([compareSet, baseline?.filePath, baseline?.rankId, baseline?.isFtrace,
            compareSet.enabled && comparison?.filePath, compareSet.enabled && comparison?.rankId]);
        const changedCompare = signature !== this.compareSignature;
        if (changedCompare) {
            this.compareRevision = nextVersion();
            this.compareSignature = signature;
        }
        const tabChanged = this.activeTab !== activeTab;
        this.activeTab = activeTab;
        const payload = { activeProjectKey, compareSet, projects };
        const content = JSON.stringify(payload);
        if (content === this.signature && !changedCompare) return tabChanged;
        this.signature = content;
        this.scope = { ...payload, scopeVersion: nextVersion() };
        return true;
    }

    public get context(): SelectionContext | undefined {
        if (!this.scope) return undefined;
        const { activeProjectKey, compareSet, scopeVersion } = this.scope;
        return {
            scopeVersion,
            compareRevision: this.compareRevision,
            comparisonProjectKey: compareSet.comparisonProjectKey,
            projects: [...this.residents.values()].map(p => p.info),
            ambient: {
                activeProjectKey,
                activeTab: this.activeTab,
                compareEnabled: compareSet.enabled,
                activeProjectName: activeProjectKey ? this.findScopeInfoByKey(activeProjectKey)?.projectName : undefined,
                baselineProjectKey: compareSet.baselineProjectKey,
            },
        };
    }

    public sync(force = false): Promise<boolean> {
        if (!this.scope) return Promise.resolve(false);
        if (this.publishing) return this.publishing;
        if (!force && this.confirmed === this.scope.scopeVersion) return Promise.resolve(true);
        this.publishing = this.flush().finally(() => { this.publishing = undefined; });
        return this.publishing;
    }

    private async flush(): Promise<boolean> {
        // A newer complete snapshot supersedes intermediate versions while an ACK is pending.
        let retry: ProjectScope | undefined;
        while (this.scope) {
            const request = this.scope;
            const receipt = await this.publish(request).catch(() => undefined);
            if (this.scope !== request) continue;
            if (!receipt?.stale) {
                if (receipt?.version !== request.scopeVersion) return false;
                this.confirmed = request.scopeVersion;
                return true;
            }
            if (request === retry) return false;
            const { serverVersion, retired } = receipt;
            if (typeof serverVersion === 'number' && Number.isSafeInteger(serverVersion)) clock = Math.max(clock, serverVersion);
            const { activeProjectKey, compareSet } = request;
            const projects = request.projects.map(project => {
                const last = retired?.[project.projectKey];
                if (last === undefined || !Number.isSafeInteger(last) || last < project.generation) return project;
                clock = Math.max(clock, last);
                const resident = this.residents.get(project.projectName);
                if (!resident) return project;
                const generation = nextVersion();
                resident.info = { ...resident.info, generation };
                return { ...project, generation };
            });
            const payload = { activeProjectKey, compareSet, projects };
            this.signature = JSON.stringify(payload);
            retry = { ...payload, scopeVersion: nextVersion() };
            this.scope = retry;
            this.onRecovery?.();
        }
        return false;
    }
}

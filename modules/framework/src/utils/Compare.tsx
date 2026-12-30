/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
import { clusterView } from '@/cluster/viewVersion';
import { message as Message } from 'antd';
import { runInAction } from 'mobx';
import i18n from '@insight/lib/i18n';
import connector from '@/connection';
import { FileOrDirectory, GLOBAL_HOST } from '@/centralServer/websocket/defs';
import type { ClusterFile, File, Session } from '@/entity/session';
import { store } from '@/store';
import { cancelBaseline, setBaseline } from '@/utils/Request';
import { sendClusterBaselineStatus } from '@/connection/sendNotification';
import { notNull } from '@insight/lib/utils';
import { getRankInfo } from '@/utils/Rank';
import { ProjectType } from '@/utils/enum';
import { getProfilingImportRoot, hasNsysReport, hasOnlyNsysReports } from './nsysReports';

export interface CompareData extends File {
    rankId: string;
    cardId?: string;
    dbPath?: string;
    host?: string;
    cardName?: string;
    isCluster?: boolean;
    isFtrace?: boolean;
}

export interface TimelineCard {
    cardName: string;
    cardPath: string;
    host: string;
    rankId: string;
    cardId: string;
    dbPath?: string;
    result: boolean;
    isFtrace?: boolean;
}

const sendTabAddBaseline = function(dataSource: any, baseLine: TimelineCard[]): void {
    connector.send({
        event: 'baseline/add',
        body: { dataSource, baseLine },
    });
};

export const sendTabRemoveBaseline = function(dataSource: any, singleDataPath: string): void {
    connector.send({
        event: 'baseline/remove',
        body: { dataSource, singleDataPath },
    });
};

const findSource = (files: FileOrDirectory[], target: File): FileOrDirectory | undefined => {
    for (const file of files) {
        if (file.path === target.filePath && (!target.rankId || file.rankId === target.rankId)) {
            return file;
        }
        const child = findSource(file.children ?? [], target);
        if (child) { return child; }
    }
    return undefined;
};

// The project tree keeps the first import path as its identity, even when a GPU report was added first.
export function getComparisonSource(session: Session, target: File): { path: string; projectType?: ProjectType } | undefined {
    const active = session.activeDataSource;
    if (hasOnlyNsysReports(active.children)) { return undefined; }
    const project = target.projectName === active.projectName ? active : session.getDataSourceByProjectName(target.projectName);
    if (target.fileType === 'PROJECT') {
        if (project && hasNsysReport(project.children)) {
            const path = getProfilingImportRoot(project);
            return path === undefined ? undefined : { path };
        }
        return { path: target.filePath };
    }
    const source = findSource(project?.children ?? [], target);
    if (source?.projectType === ProjectType.NSYS_REP) { return undefined; }
    return { path: target.filePath, projectType: source?.projectType };
}

/**
 * 设置基线数据，处理新版限制并在请求结束后释放版本切换锁。
 * @param params 基线工程、文件及当前集群上下文
 */
export const setBaselineData = async (params: ClusterFile): Promise<void> => {
    const session = store.sessionStore.activeSession;
    const { fileType } = params;
    const source = getComparisonSource(session, params);
    if (!source) { return; }
    // Reject cluster comparisons before changing an existing baseline (rank comparisons stay available).
    if (clusterView.versionFor(session) === 'modern' && (fileType === 'PROJECT' || fileType === 'CLUSTER')) {
        Message.warning(i18n.t('clusterView.compareUnavailable', { ns: 'framework' }));
        return;
    }
    clusterView.setComparisonPending(true);
    try {
        await applyBaselineData(params, source.path);
    } finally {
        clusterView.setComparisonPending(false);
    }
};

const applyBaselineData = async ({ projectName, fileType, filePath, rankId, baselineClusterPath, currentClusterPath }: ClusterFile,
    sourcePath: string): Promise<void> => {
    const session = store.sessionStore.activeSession;
    // 取消原来的基线数据
    await cancelBaselineData();

    // 设置新的基线
    // 通知后台
    const result = await setBaseline({
        projectName,
        fileType,
        filePath: sourcePath,
        rankId,
        currentClusterPath,
        baselineClusterPath: baselineClusterPath === filePath ? sourcePath : baselineClusterPath,
    });
    // 基线是工程或者集群文件(cluster_analysis_output)，进入集群对比
    const isProject = projectName !== '' && fileType === 'PROJECT';
    const isClusterCompare = isProject || result.isCluster === true;
    if (notNull(result.errorMessage) || notNull(result?.error?.code)) {
        Message.warning(result.errorMessage as string ?? result.error?.code);
    } else if (isClusterCompare) {
        if (clusterView.versionFor(session) === 'modern') {
            await cancelBaseline({ projectName, filePath });
            Message.warning(i18n.t('clusterView.compareUnavailable', { ns: 'framework' }));
            return;
        }
        handleClusterCompare({ projectName, fileType, filePath, ...result } as CompareData);
    } else {
        const { rankId: resultRankId, cardId: resultCardId, dbPath, cardName, host, isFtrace } = result as CompareData;
        const resolvedCardId = typeof resultCardId === 'string' && resultCardId.trim() !== '' ? resultCardId : resultRankId;
        if (typeof resolvedCardId !== 'string' || resolvedCardId.trim() === '') {
            Message.warning(i18n.t('FileCheckFailedDescribe', { ns: 'framework' }));
            return;
        }
        const timelineCard: TimelineCard = {
            rankId: resultRankId,
            cardId: resolvedCardId,
            dbPath,
            result: true,
            cardName: cardName ?? '',
            host: host ?? '',
            cardPath: filePath,
            isFtrace,
        };
        const dataSourceForTimeline = { ...GLOBAL_HOST, projectName, dataPath: [filePath] };
        // 通知页签
        sendTabAddBaseline(dataSourceForTimeline, [timelineCard]);
        // 选中基线
        runInAction(() => {
            // compareSet 用于匹配项目树节点，应保留用户选中的原始 rankId；
            // resultRankId 是后端解析基线使用的独立标识，仅用于页签数据请求。
            session.compareSet.baseline = { projectName, fileType, filePath, rankId: rankId ?? resultRankId, isFtrace };
        });
    }
};
/**
 * 集群对比
 */
const handleClusterCompare = async(data: CompareData): Promise<void> => {
    const session = store.sessionStore.activeSession;
    const { activeDataSource } = session;
    // 如果没有打开的工程，告警
    if (activeDataSource.projectName === '') {
        Message.warning(i18n.t('Open a Project as Comparison Data', { ns: 'framework' }));
        return;
    }
    // 如果基线没有集群数据，告警
    if (!data.isCluster) {
        Message.warning(i18n.t('No cluster data available in Baseline', { ns: 'framework' }));
        return;
    }
    // 如果对比没有集群数据，告警
    if (!session.isCluster) {
        Message.warning(i18n.t('No cluster data available in Comparison', { ns: 'framework' }));
        return;
    }
    // 选中基线
    runInAction(() => {
        session.compareSet.baseline = { projectName: data.projectName, fileType: data.fileType, filePath: data.filePath, rankId: '' };
    });
    // 发送通知
    sendClusterBaselineStatus(true);
};

export const isInClusterCompare = (): boolean => {
    const session = store.sessionStore.activeSession;
    const { projectName, rankId } = session.compareSet.baseline;
    return projectName !== '' && rankId === '';
};

/**
 * 取消基线数据
 */
export const cancelBaselineData = async (): Promise<void> => {
    const session = store.sessionStore.activeSession;
    const { projectName, filePath } = session.compareSet.baseline;
    // 通知页签
    const dataSourceForTimeline = { ...GLOBAL_HOST, projectName, dataPath: [filePath] };
    sendTabRemoveBaseline(dataSourceForTimeline, filePath);
    sendClusterBaselineStatus(false);
    // 通知后台
    await cancelBaseline({ projectName, filePath });
    // 取消基线文件，同时也取消对比文件
    runInAction(() => {
        session.compareSet = {
            baseline: { projectName: '', fileType: 'UNKNOWN', filePath: '', rankId: '' },
            comparison: { projectName: '', fileType: 'UNKNOWN', filePath: '', rankId: '' },
        };
    });
};

const getFtraceType = (projectType?: ProjectType): boolean | undefined => {
    switch (projectType) {
        case ProjectType.DB_FTRACE:
            return true;
        case ProjectType.DB:
        case ProjectType.DB_CLUSTER:
        case ProjectType.DB_NPUMONITOR:
            return false;
        default:
            // JSON 的 projectType 无法区分 Ftrace 和 profiling，保留原有行为。
            return undefined;
    }
};

/**
 * 设置对比数据
 * @param target 选中的工程或文件
 */
export const setCompareData = (target: File): void => {
    const { projectName, fileType, filePath, rankId } = target;
    const session = store.sessionStore.activeSession;
    const { activeDataSource } = session;
    if (clusterView.versionFor(session) === 'modern' && (fileType === 'PROJECT' || fileType === 'CLUSTER')) {
        Message.warning(i18n.t('clusterView.compareUnavailable', { ns: 'framework' }));
        return;
    }
    if (projectName !== activeDataSource.projectName) {
        Message.warning(i18n.t('Set Comparsion Data Out Of Range', { ns: 'framework' }));
        return;
    };
    const source = getComparisonSource(session, target);
    if (!source) { return; }
    // 选中对比文件
    if (fileType === 'PROJECT' || fileType === 'CLUSTER') {
        runInAction(() => {
            session.compareSet.comparison = {
                projectName,
                fileType,
                filePath,
                rankId: '',
                host: '',
                cardName: '',
            };
        });
    } else {
        const isFtrace = getFtraceType(source.projectType);
        const baselineIsFtrace = session.compareSet.baseline.isFtrace;
        if (isFtrace !== undefined && baselineIsFtrace !== undefined && isFtrace !== baselineIsFtrace) {
            Message.warning('Comparison is not allowed for different data types.');
            return;
        }
        runInAction(() => {
            const rank = getRankInfo({ projectName, filePath, rankId });
            session.compareSet.comparison = {
                projectName,
                fileType,
                filePath,
                rankId: rank?.rankId ?? '',
                host: rank?.host ?? '',
                cardName: rank?.cardName ?? '',
            };
        });
    }
};

/**
 * 取消对比数据
 */
export const cancelCompareData = (): void => {
    const session = store.sessionStore.activeSession;
    runInAction(() => {
        session.compareSet.comparison = { projectName: '', fileType: 'UNKNOWN', filePath: '', rankId: '' };
    });
    // 发送通知
    sendClusterBaselineStatus(false);
};

/**
 * 更新对比数据
 * @param oldProjectName 原工程名
 * @param newProjectName 新工程名
 */
export const updateProjectNameHandler = (oldProjectName: string, newProjectName: string): void => {
    const session = store.sessionStore.activeSession;
    // 选中对比文件
    runInAction(() => {
        const { compareSet } = session;
        if (compareSet.baseline.projectName === oldProjectName) {
            compareSet.baseline.projectName = newProjectName;
        }
        if (compareSet.comparison.projectName === oldProjectName) {
            compareSet.comparison.projectName = newProjectName;
        }
    });
};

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
import { store } from '../store';
import type { CardMetaData, ThreadMetaData, ThreadTrace } from '../entity/data';
import { action, runInAction } from 'mobx';
import { updateDataSourceAndParentMetaDataMap, recursiveExpandUnit, clearParentMap } from '../insight/units/unitFunc';
import { setUnitPhaseByCardId, setUnitProgressByFileId } from '../entity/insight';
import { ProjectType, type InsightUnit } from '../entity/insight';
import { CardUnit, ROOT_UNIT, ThreadUnit } from '../insight/units/AscendUnit';
import type { ImportCardInfo } from '../components/ImportSelect';
import { Session } from '../entity/session';
import { ImportResult, NotificationHandler } from './defs';
import connector from '../connection/index';
import { message } from 'antd';
import { getTimeOffset } from '../insight/units/utils';
import { getCardSideOffset, getOffsetSide, initializeCardOffsets } from '../insight/units/offset';
import { calculateDomainRange } from '../components/CategorySearch';
import i18n from '@insight/lib/i18n';
import { forEach, groupBy, isEmpty, cloneDeep } from 'lodash';
import { savePageSetting, recoverPageSetting, updatePageSetting } from '../utils/PageSetting';
import { removeSliceMarksForUnits } from '../utils/sliceMark';
import { errorCenter, getRankInfoKey, WsError, ErrorCode } from '@insight/lib/utils';
import type { RankInfo } from '../api/interface';
import { queryOneKernel } from '../components/detailViews/Common';
import { TIME_MAKER_DEFAULT } from '../entity/timeMaker';
import { MAX_INITIAL_DURATION } from '../entity/domain';
import { mergeUnitsWhenLoadProject } from '../actions/actionMergeUnits';
import { buildBaselineCardMetadata, type TimelineCard } from './baseline';
import { normalizeFtraceCapabilities } from '../utils/ftraceCapabilities';
import { isMsprofFtraceCard } from '../utils/msprofFtraceLayout';
import { cardCapabilities, findCard, getImportedSourcePath, hasGpuActivity, isGpuCard } from '../utils/cardCapabilities';

const DEFAULT_EXPAND_UNIT_NUMBER = 1;
const MAX_PARSE_SIZE = 32;
const getPropFromData = function <T extends keyof U, U extends Record<string, unknown>>(data: U, key: T): U[T] {
    if (data[key] === undefined) {
        console.warn(`cannot get ${key.toString()} of `, data);
        throw new Error('missed key');
    }
    return data[key];
};

interface KernelMfuClusterPageInfo {
    selectedClusterPath?: string;
    clusterList?: Array<{ path: string; durationParsed: boolean }>;
}

interface KernelMfuPageNotification {
    selectedProjectName?: string;
    pageInfo?: {
        cluster?: KernelMfuClusterPageInfo;
    };
}

const updateKernelMfuClusterContext = (data: KernelMfuPageNotification): void => {
    const session = store.sessionStore.activeSession;
    const clusterPageInfo = data.pageInfo?.cluster;
    const clusterPath = clusterPageInfo?.selectedClusterPath;
    if (session === undefined || clusterPageInfo === undefined || typeof clusterPath !== 'string') {
        return;
    }
    runInAction(() => {
        session.updateKernelMfuClusterContext(
            data.selectedProjectName ?? session.kernelMfuProjectName,
            clusterPath,
        );
        session.kernelMfuClusterCompleted = clusterPageInfo.clusterList?.find(
            cluster => cluster.path === clusterPath,
        )?.durationParsed ?? session.kernelMfuClusterCompleted;
    });
};

function updateRankDbPathMap(rankList: RankInfo[], dbPath: string, isFtrace?: boolean,
    ftraceCapabilities?: string[], isFullDb?: boolean): void {
    const { sessionStore } = store;
    const session = sessionStore.activeSession;
    runInAction(() => {
        if (!session) {
            return;
        }
        rankList.forEach((rankInfo) => {
            const key = isMsprofFtraceCard(rankInfo)
                ? JSON.stringify(['msprof-ftrace', rankInfo.rankId, dbPath])
                : isGpuCard(findCard(session, rankInfo.rankId)) ? rankInfo.rankId : getRankInfoKey(rankInfo);
            session.rankCardInfoMap.set(key, { rankInfo, dbPath, isFtrace, ftraceCapabilities, isFullDb });
        });
    });
}

/**
 * 更新 dbPath label 到 unit
 * @param unit
 * @param unitData
 */
function updateDbPathAndLabelForCardUnit(unit: InsightUnit, unitData: any): void {
    (unit.metadata as CardMetaData).label = unitData.unit.metadata.cardAlias;
    (unit.metadata as CardMetaData).dbPath = unitData.dbPath;
    unitData.unit.metadata.dbPath = unitData.dbPath;
}

const setObserveAction = (session: Session): void => {
    let start = 0;
    function next(): void {
        const end = Math.min(start + MAX_PARSE_SIZE, session.parseQueue.length);
        for (let i = start; i < end; i++) {
            session.parseQueue[i]?.();
        }
        start = end;
        if (start < session.parseQueue.length) {
            setTimeout(next, 0);
        } else {
            completeAction(session);
        }
    }
    next();
};

const completeAction = (session: Session): void => {
    session.parseQueue = [];
    clearParentMap();
};

/**
 * 处理解析成功的通知，更新会话状态和相关数据。
 *
 * @param data - 包含解析结果的数据对象
 * @returns void
 */
export const parseSuccessHandler: NotificationHandler = (data): void => {
    try {
        // 将数据转换为 any 类型
        const unitData = data as any;
        // 从数据中获取数据源
        const dataSource = getPropFromData(data, 'dataSource') as DataSource;
        // 从 store 中获取 sessionStore
        const { sessionStore } = store;
        // 获取当前活跃的会话
        const session = sessionStore.activeSession;
        // 如果没有活跃的会话，直接返回
        if (!session) { return; }
        // Reparse/append may change payloads even when request parameters are unchanged.
        session.simpleCache?.clearThreadTraces?.();
        // 第一次 parse/success 返回时，更新 isRL 字段
        session.rankCardInfoMap.size === 0 && connector.send({ event: 'updateSession', body: { isRL: data.isRl } });
        const isFtrace = unitData.isFtrace === true;
        const isFullDb = unitData.isFullDb === true;
        const ftraceCapabilities = normalizeFtraceCapabilities(unitData.ftraceCapabilities);
        // 更新排名数据库路径映射
        const parsedUnit = findCard(session, unitData.unit.metadata.cardId);
        const { singleClockOffset, eventsOnly } = cardCapabilities(parsedUnit);
        updateRankDbPathMap(unitData.rankList ?? [], unitData.dbPath, isFtrace, ftraceCapabilities, isFullDb);
        if (isGpuCard(parsedUnit) && !hasGpuActivity(unitData.unit)) {
            message.warning(i18n.t('timeline:noGpuActivities', { name: parsedUnit?.metadata.cardName }));
        }
        runInAction(() => {
            // 更新会话的 isFullDb 和 startTime 属性
            session.isFullDb = Array.from(session.rankCardInfoMap.values()).some(info => info.isFullDb === true);
            if (!singleClockOffset) {
                session.startTime = unitData.startTime;
            }
            if (isFtrace) {
                session.hasFtraceData = true;
            } else if (!eventsOnly) {
                session.hasNonFtraceData = true;
            }
            // 判断是否为全局解析模式
            const isGlobal = session.modeOfParse === 'global_parse';
            // 卡片结果已返回，退出等待状态并关闭进度条
            if (parsedUnit) {
                parsedUnit.isWaitingParseSuccessEvent = false;
            }
            setUnitProgressByFileId(unitData, session);
            session.units.forEach((unit) => {
                // 如果 unit 的 cardId 与 unitData 的 cardId 匹配
                if ((unit.metadata as CardMetaData).cardId === unitData.unit.metadata.cardId) {
                    // 更新数据库路径和标签
                    updateDbPathAndLabelForCardUnit(unit, unitData);
                    (unit.metadata as CardMetaData).isFtrace = isFtrace;
                    (unit.metadata as CardMetaData).isFullDb = isFullDb;
                    (unit.metadata as CardMetaData).ftraceCapabilities = ftraceCapabilities;
                    // 更新卡默认对齐时间，并仅补充缺失的 Host/Device 偏移量
                    unit.alignStartTimestamp = unitData.offset as number;
                    const nextOffset = initializeCardOffsets(
                        session.unitsConfig.offsetConfig.timestampOffset,
                        unit,
                        unit.alignStartTimestamp,
                    );
                    session.replaceTimestampOffsets(nextOffset);
                    // 更新数据源和父元数据映射
                    updateDataSourceAndParentMetaDataMap(unitData.unit, (unit.metadata as CardMetaData).dataSource, !isGlobal);
                    // 根据是否为全局解析模式，决定是否将解析任务推入队列
                    const expandParsedUnits = (): void => {
                        recursiveExpandUnit(unitData.unit.children ?? [], unit, 0);
                    };
                    isGlobal ? session.parseQueue.push(expandParsedUnits) : expandParsedUnits();
                }
            });
            // 重置记录时间
            session.startRecordTime = 0;
            // 计算默认结束时间  如果时间超出 MAX_SAFE_INTEGER , 会取 MAX_SAFE_INTEGER *1.1（*1.1是为了给右侧一些空间） 为最大值
            const defaultEndTimeAll = (typeof unitData.maxTimeStamp === 'number' ? Math.min(Number.MAX_SAFE_INTEGER, unitData.maxTimeStamp) : 1000000000) * 1.1;
            // 如果 defaultEndTimeAll 等于最大值（MAX_SAFE_INTEGER *2） 给出提示
            if (defaultEndTimeAll === Number.MAX_SAFE_INTEGER * 1.1) {
                session.isOverflowMaxSafeNumber = true;
            }
            // 更新会话的 endTimeAll 属性
            session.includeCaptureEndTime(defaultEndTimeAll);
            // 更新远程属性
            const remoteAttrs = session.remoteAttrs.get(dataSource.remote);
            if (remoteAttrs === undefined) {
                session.remoteAttrs.set(dataSource.remote, { maxTimeStamp: defaultEndTimeAll });
            } else {
                remoteAttrs.maxTimeStamp = defaultEndTimeAll;
            }
            // 在同一个同步 action 中清除等待标志并切到 download；即使 allPagesSuccess 随后到达，也不会重新标记此卡。
            setUnitPhaseByCardId(unitData.unit.metadata.cardId, session, 'download');
            // 如果 startTimeUpdated 为 true，清除缓存
            if (unitData.startTimeUpdated === true) {
                session.simpleCache.clear();
            }
            session.pmuCounterCache?.clear();
            session.pmuCounterGeneration = (session.pmuCounterGeneration ?? 0) + 1;
            // 设置会话的域范围
            let domainEnd = session.endTimeAll ?? session.domain.defaultDuration;
            if (domainEnd > MAX_INITIAL_DURATION) {
                domainEnd = MAX_INITIAL_DURATION;
            }
            session.setDomainWithoutHistory({ domainStart: 0, domainEnd });
            // 设置各卡的默认合并泳道
            session.mergedThreadData.registerAutoThreadGroups(unitData.threadGroupList);

            // 检查所有卡是否解析完成
            const parseCompleted = !(session.units.find(item => item.phase === 'analyzing'));
            if (parseCompleted) {
                // 如果存在超出最大值的情况添加message解释
                if (session.isOverflowMaxSafeNumber) {
                    message.warning(i18n.t('timeline:InterceptedMaximum'));
                    session.isOverflowMaxSafeNumber = false;
                }
                // 如果是全局解析模式，设置观察动作
                isGlobal && setObserveAction(session);
                // 发送更新会话通知
                connector.send({ event: 'updateSession', body: { parseCompleted, isFullDb: session.isFullDb } });
                // 恢复上次页面设置，包括历史合并泳道
                recoverPageSetting();
                // 初始化合并泳道
                mergeUnitsWhenLoadProject(session);
            }
        });
    } catch (error) {
        console.error(error);
    }
};

export const parseProgressHandler: NotificationHandler = (data): void => {
    try {
        const unitData = data as any;
        const { sessionStore } = store;
        const session = sessionStore.activeSession;
        runInAction(() => {
            if (!session) {
                return;
            }
            session.units.forEach((unit) => {
                if ((unit.metadata as CardMetaData).cardId === unitData.fileId) {
                    unit.progress = unitData.progress;
                    unit.showProgress = true;
                }
            });
        });
    } catch (error) {
        console.error(error);
    }
};
export const parseFailHandler: NotificationHandler = (data): void => {
    const { sessionStore } = store;
    const session = sessionStore.activeSession;
    runInAction(() => {
        if (!session) {
            return;
        }
        const failedUnit = session.units.find(unit => unit.metadata.cardId === (data as any).rankId);
        if (failedUnit) {
            failedUnit.isWaitingParseSuccessEvent = false;
            failedUnit.isParseLoading = false;
            const metadata = failedUnit.metadata as CardMetaData;
            const hasPreviousMsprofResult = failedUnit.phase === 'download' && metadata.isFtrace === true &&
                metadata.ftraceCapabilities !== undefined &&
                ((data as any).dbPath === undefined || (data as any).dbPath === metadata.dbPath) &&
                Array.from(session.rankCardInfoMap.values()).some(info =>
                    info.rankInfo.rankId === metadata.cardId && info.dbPath === metadata.dbPath &&
                    info.isFtrace === true && info.ftraceCapabilities !== undefined,
                );
            if (hasPreviousMsprofResult) {
                return;
            }
        }
        setUnitPhaseByCardId((data as any).rankId, session, 'error');
    });
    errorCenter.handleError(new WsError(ErrorCode.PARSE_FAIL, data.error as string));
};

const getRootUnit = (session: Session, host: string, dataSource: DataSource): InsightUnit | undefined => {
    if (isEmpty(host)) {
        return undefined;
    }
    const insightUnit = session.units.map(unit => unit.parent).find(parent => parent?.metadata.host === host);
    return insightUnit !== undefined ? insightUnit : new ROOT_UNIT({ dataSource, host });
};

const initUnitSessionInfo = (session: Session, result: ImportResult, dataSource: DataSource, switchProject: boolean): void => {
    const append = !switchProject && !result.reset && session.units.length > 0;
    const hasReport = session.units.some(isGpuCard);
    const incomingReport = result.result.some(isGpuCard);
    session.projectName = dataSource.projectName;
    session.phase = 'download';
    if (!append || (!hasReport && !incomingReport)) {
        session.endTimeAll = undefined;
    }
    session.isPending = result.isPending as boolean;
    session.isParserLoading = !(result.isPending as boolean);
    if (append && incomingReport && result.result.every(isGpuCard)) {
        return;
    }
    session.isSimulation = result.isSimulation;
    session.isIE = result.isIE;
    session.isIpynb = result.isIpynb;
    session.isCluster = result.isCluster;
    session.isMultiCluster = new Set(result.result.filter(card => !isGpuCard(card)).map(({ cluster }) => cluster)).size > 1;
    session.isMultiDevice = result.isMultiDevice;
};

const resetImportedDataTypeState = (session: Session, result: ImportResult, isNeedResetRankId: boolean): void => {
    if (result.reset || isNeedResetRankId) {
        session.hasFtraceData = false;
        session.hasNonFtraceData = false;
    }
};

const initUnitInfo = (session: Session | undefined, result: ImportResult, dataSource: DataSource, isNeedResetRankId: boolean): void => {
    if (!session) { return; }
    session.simpleCache?.clearThreadTraces?.();
    if (result.reset as boolean) { resetPage({ dataSource }); }
    resetImportedDataTypeState(session, result, isNeedResetRankId);
    // Cached units can be reused below, but their old registrations do not
    // belong to the incoming project. Wait for its parse/success registrations.
    if (isNeedResetRankId) {
        session.rankCardInfoMap.clear();
        session.pmuCounterCache?.clear();
        session.pmuCounterGeneration = (session.pmuCounterGeneration ?? 0) + 1;
    }
    if (!session.units.length) {
        session.threadsToFetch.clear();
    }
    initUnitSessionInfo(session, result, dataSource, isNeedResetRankId);
    // 更新 units
    const hostInfo = groupBy(result.result, (item: ImportCardInfo) =>
        isMsprofFtraceCard(item) || isGpuCard(item) ? '' : item.host ?? '');
    forEach(hostInfo, (cards, host) => {
        const unit = getRootUnit(session, host, dataSource);
        const cardUnits: InsightUnit[] = [];
        if (unit?.children !== undefined) {
            cardUnits.push(...unit.children);
        }
        forEach(cards, (item: ImportCardInfo) => {
            const oldUnit = findCard(session, item.rankId);
            if (oldUnit !== undefined) {
                oldUnit.metadata.clockDomain = item.clockDomain;
                if (isMsprofFtraceCard(item)) {
                    oldUnit.metadata.host = item.host;
                }
                return;
            }
            const curDataSource = cloneDeep(dataSource);
            curDataSource.dataPath = item.dataPathList;
            const { rankId, dbPath, cluster, cardName, cardPath } = item;
            const cardUnit = new CardUnit({
                dataSource: curDataSource,
                cardId: rankId,
                clockDomain: item.clockDomain,
                dbPath,
                cluster,
                cardName,
                cardPath,
                importedSourcePath: getImportedSourcePath(dataSource.projectPath ?? [], [dbPath ?? '', ...(item.dataPathList ?? [])]),
                host: item.host,
            }, item.projectType);
            if (item.result as boolean) {
                cardUnit.isParseLoading = !(result.isPending as boolean);
                cardUnit.shouldParse = item.cardName !== 'Host';
                cardUnit.phase = 'analyzing';
                // DB 导入目前没有逐步的 parse/progress；用 20% 表示解析中的占位进度，而非实际完成比例。
                cardUnit.progress = item.projectType === ProjectType.DB || item.projectType === ProjectType.DB_CLUSTER ? 20 : 0;
                cardUnit.showProgress = true;
            } else {
                cardUnit.phase = 'error';
            }
            cardUnits.push(cardUnit);
            session.units = session.units.concat([cardUnit]);
        });
        if (unit) {
            unit.isExpanded = cardUnits.length > 0 ? cardUnits[0].isExpanded : false;
            unit.children = cardUnits;
        }
    });
    if (result.reset || isNeedResetRankId) {
        session.mergedThreadData.clear(); // units 完全刷新，清空合并数据
    }

    if (session?.units?.[0]) {
        const firstUnit = session.units[0];
        firstUnit.isExpanded = true;
        const rootUnit = firstUnit.parent ?? (isMsprofFtraceCard(firstUnit.metadata) || isGpuCard(firstUnit)
            ? session.units.find(unit => unit.parent !== undefined)?.parent
            : undefined);
        if (rootUnit) {
            rootUnit.isExpanded = true;
        }
        if (session.units.some(isGpuCard)) {
            session.units.filter(isGpuCard).forEach(unit => { unit.isExpanded = true; });
            const firstProfilingCard = session.units.find(unit => !isGpuCard(unit) && !isMsprofFtraceCard(unit.metadata));
            if (firstProfilingCard !== undefined) {
                firstProfilingCard.isExpanded = true;
            }
        }
    }
    session.updateUnitsForMultiDevice();
};

export const createBaselineCard = (session: Session | undefined, result: TimelineCard[], dataSource: DataSource): void => {
    if (!session) { return; }
    const singleDataPath = dataSource.dataPath[0];
    const isFtraceBaseline = result.length > 0 && result.every(item => item.isFtrace === true);
    const isSamePath = isFtraceBaseline
        ? result.every(item => session.units.some(unit => {
            const metadata = unit.metadata as CardMetaData;
            return metadata.cardId === (item.cardId ?? item.rankId) && metadata.dbPath === item.dbPath;
        }))
        : session.units.some((unit) => {
            const metadata = unit.metadata as any;
            if ((metadata.dataSource.dataPath as string[]) === undefined) {
                return false;
            }
            // metadata.dbPath===singleDataPath的判断仅用于npumonitor场景
            return metadata.dataSource.remote !== dataSource.remote || (metadata.dataSource.dataPath as string[]).includes(singleDataPath) || metadata.dbPath === singleDataPath;
        });
    if (isSamePath) { return; }
    session.phase = 'download';
    const hostInfo = groupBy(result, (item: TimelineCard) =>
        isMsprofFtraceCard(item) ? '' : item.host ?? '');
    forEach(hostInfo, (cards, host) => {
        const unit = isEmpty(host) ? undefined : new ROOT_UNIT({ dataSource, host });
        const cardUnits: InsightUnit[] = [];
        forEach(cards, (item: TimelineCard) => {
            const cardUnit = new CardUnit(buildBaselineCardMetadata(item, dataSource), item.projectType);
            if (item.result as boolean) {
                cardUnit.isParseLoading = true;
                cardUnit.shouldParse = true;
                cardUnit.phase = 'analyzing';
                cardUnit.progress = 0;
                cardUnit.showProgress = true;
            } else {
                cardUnit.phase = 'error';
            }
            if (session.units.length < DEFAULT_EXPAND_UNIT_NUMBER) {
                cardUnit.isExpanded = true;
            }
            cardUnits.push(cardUnit);
            session.units.push(cardUnit);
        });
        if (unit) {
            unit.isExpanded = cardUnits.length > 0 ? cardUnits[0].isExpanded : false;
            unit.children = cardUnits;
        }
    });
    session.updateUnitsForMultiDevice();
    session.baselineCardInfo = result[0];
};
export const savePageSettingRemoteHandler: NotificationHandler = async (): Promise<unknown> => {
    const { sessionStore } = store;
    const session = sessionStore.activeSession;
    if (!session) {
        return;
    }
    // 导入新Remote前，保存当前页面
    // 所有卡解析完成
    const parseCompleted = !(session.units.some(item => item.phase !== 'download'));
    if (parseCompleted) {
        savePageSetting();
    }
};

export const parseUnitCompletedHandler: NotificationHandler = action((data: Record<string, unknown>): void => {
    const session = store.sessionStore.activeSession as Session;
    const dbId = data.dbId as string;
    if (dbId && !session.asyncDataLoadingList[dbId]) {
        session.asyncDataLoadingList[dbId] = {
            WAIT_TIME: false,
            OVERLAP_ANALYSIS: false,
            CONNECTION_CATEGORY: false,
        };
    }

    switch (data.unitName) {
        case 'WAIT_TIME':
            session.asyncDataLoadingList[dbId].WAIT_TIME = true;
            // 发送更新等待时间消息，更新所有表格
            connector.send({
                event: 'updateAllTable',
                body: { data },
                to: 'Operator',
            });
            break;
        case 'OVERLAP_ANALYSIS':
            session.simpleCache?.clearThreadTraces?.(dbId);
            session.asyncDataLoadingList[dbId].OVERLAP_ANALYSIS = true;
            // The same source can complete again while its previous completion flag is still true.
            session.asyncDataLoadingList[dbId].OVERLAP_ANALYSIS_VERSION =
                (session.asyncDataLoadingList[dbId].OVERLAP_ANALYSIS_VERSION ?? 0) + 1;
            // 发送更新泳道loading消息
            connector.send({
                event: 'updateAnalysisLoading',
                body: { data },
                to: 'Timeline',
            });

            // 发送更新泳道内容消息
            connector.send({
                event: 'updateAnalysisData',
                body: { data },
                to: 'Timeline',
            });

            // 发送更新综合指标消息
            connector.send({
                event: 'OverallMetrics',
                body: { data },
                to: 'Timeline',
            });
            break;
        default:
            // 发送更新连线消息
            session.asyncDataLoadingList[dbId].CONNECTION_CATEGORY = true;
            connector.send({
                event: 'updateCategory',
                body: { data: false },
                to: 'Timeline',
            });
            break;
    }
});

export const importRemoteHandler: NotificationHandler = async (data): Promise<void> => {
    try {
        const dataSource = getPropFromData(data, 'dataSource') as DataSource;
        const result = getPropFromData(data, 'importResult') as ImportResult;
        const isNeedResetRankId = getPropFromData(data, 'switchProject') as boolean;
        const { sessionStore } = store;
        const session = sessionStore.activeSession;
        if (!session) {
            return;
        }
        session.isNeedResetRankId = isNeedResetRankId;
        runInAction(() => {
            if (result.reset || isNeedResetRankId) {
                session.resetKernelMfuState();
            }
            initUnitInfo(session, result, dataSource, isNeedResetRankId);
            clearTimeMarkerFlags(session);
        });
        sendSessionUpdate(result, session);
        connector.send({
            event: 'updateCategory',
            body: { data: true },
            to: 'Timeline',
        });
    } catch (error) {
        console.error(error);
    }
};

/**
 * 处理基线添加通知的异步函数
 * @param data - 包含数据源和基线信息的数据对象
 * @returns void
 */
export const baselineAddHandler: NotificationHandler = async (data): Promise<void> => {
    try {
        const dataSource = getPropFromData(data, 'dataSource') as DataSource;
        const baseLineInfo = getPropFromData(data, 'baseLine') as TimelineCard[];
        const { sessionStore } = store;
        const session = sessionStore.activeSession;
        runInAction(() => {
            session?.simpleCache?.clearThreadTraces?.();
            createBaselineCard(session, baseLineInfo, dataSource);
        });
    } catch (error) {
        console.error(error);
    }
};

/**
 * 发送会话更新信息的函数
 * @param result - 包含更新信息的对象
 * @param session - 当前会话对象
 * @returns void
 */
const sendSessionUpdate = (result: any, session: any): void => {
    connector.send({
        event: 'updateSession',
        body: {
            isCluster: session.isCluster,
            isReset: result.reset,
            isIpynb: session.isIpynb,
            ipynbUrl: '',
            startTime: 0,
            endTimeAll: session?.endTimeAll,
            unitcount: session.units.length,
            isBinary: result.isBinary,
            coreList: result.coreList,
            sourceList: result.sourceList,
        },
    });
};

/**
 * 清除Ipynb Notebook相关信息的函数
 * @param session - 当前会话对象
 * @returns 无返回值。
 */
const clearIpynbInfo = (session: Session): void => {
    session.isIpynb = false;
    session.ipynbUrl = '';
    connector.send({
        event: 'updateSession',
        body: { isIpynb: session.isIpynb, ipynbUrl: session.ipynbUrl },
    });
};

const pruneMergedThreadDataForRemovedUnits = (session: Session, removedUnits: InsightUnit[]): void => {
    if (session.units.length === 0) {
        session.mergedThreadData.clear();
        return;
    }
    const remainingCardIds = new Set(session.units.map(unit => (unit.metadata as CardMetaData).cardId));
    const removedCardIds = Array.from(new Set(removedUnits.map(unit => (unit.metadata as CardMetaData).cardId)))
        .filter(cardId => typeof cardId === 'string' && !remainingCardIds.has(cardId));
    session.mergedThreadData.removeThreadGroupsByCardIds(removedCardIds);
};

export const removeRemoteHandler: NotificationHandler = async (data): Promise<void> => {
    resetPage(data);
    updatePageSetting({ type: 'removeDataSource', data: getPropFromData(data, 'dataSource') });
};

export const resetRemoteHandler: NotificationHandler = async (): Promise<void> => {
    resetPage();
    updatePageSetting({ type: 'reset' });
};

/**
 * 清除会话中的泳道信息的函数
 * @param session
 * @param data
 * @returns 无返回值
 */
const clearUnits = (session: Session, data?: Record<string, unknown>): void => {
    let dataSource: DataSource | null = null;
    if (data) {
        dataSource = getPropFromData(data, 'dataSource') as DataSource;
    }
    if (dataSource !== null && dataSource !== undefined) {
        const unitsBeforeRemoval = [...session.units];
        const removeUnits = session.pinnedUnits.concat(session.units).filter((unit) => {
            const metadata = unit.metadata as any;
            if (metadata.dataSource.dataPath === undefined) {
                return true;
            }
            const isSameDataPath = dataSource?.dataPath?.filter((item) => metadata.dataSource.dataPath.includes(item)).length !== 0;
            return metadata.dataSource.remote === dataSource?.remote && isSameDataPath;
        });
        for (const unit of removeUnits) {
            const metadata = unit.metadata as any;
            session.remoteAttrs.delete(metadata.dataSource.remote);
        }
        session.units = session?.units.filter((unit) => {
            const metadata = unit.metadata as any;
            return metadata.dataSource.remote !== dataSource?.remote && !removeUnits.includes(unit);
        });
        pruneMergedThreadDataForRemovedUnits(session, unitsBeforeRemoval.filter(unit => !session.units.includes(unit)));
        session.pinnedUnits = session?.pinnedUnits.filter((unit) => {
            const metadata = unit.metadata as any;
            return metadata.dataSource.remote !== dataSource?.remote && !removeUnits.includes(unit);
        });
    } else {
        session.remoteAttrs.clear();
        session.units = [];
        session.pinnedUnits = [];
        session.mergedThreadData.clear(); // 当 session.units 清空时，触发 clear
    }
    if (session.isNeedResetRankId) {
        session.rankCardInfoMap.clear();
    }
};

/**
 * 重置页面的函数。
 * @param data - 可选的数据对象，包含数据源信息
 * @returns void
 */
const resetPage = (data?: Record<string, unknown>): void => {
    runInAction(() => {
        const session = store.sessionStore.activeSession;
        if (!session) {
            return;
        }
        session.isMultiDevice = false;
        session.isFullDb = false;
        session.hasFtraceData = false;
        session.hasNonFtraceData = false;
        session.isNeedResetRankId = true;
        clearUnits(session, data);
        session.simpleCache.clear();
        session.pmuCounterCache?.clear();
        session.pmuCounterGeneration = (session.pmuCounterGeneration ?? 0) + 1;
        let remoteMaxTimeStamps = 0;
        session.remoteAttrs.forEach((attrs) => {
            remoteMaxTimeStamps = Math.max(<number>attrs.maxTimeStamp, remoteMaxTimeStamps);
        });
        session.endTimeAll = remoteMaxTimeStamps;
        if (session.selectedUnits[0] !== undefined && !session.units.includes(session.selectedUnits[0])) {
            session.selectedUnits = [];
        }
        if (session.eventUnits[0] !== undefined) {
            session.eventUnits = [];
        }
        if (session.units.length === 0) {
            session.selectedRange = undefined;
        }
        clearIpynbInfo(session);
        clearTimeMarkerFlags(session);
        resetSession();
    });
};

/**
 * 重置会话的函数
 * @returns void
 */
function resetSession(): void {
    runInAction(() => {
        const defaultSessionData = new Session();
        const session = store.sessionStore.activeSession as Session;
        Object.assign(session, {
            doReset: !session.doReset,
            expandedUnitKeys: [],
            contextMenu: defaultSessionData.contextMenu,
            unitsConfig: defaultSessionData.unitsConfig,
            scrollTop: 0,
            selectedDetailKeys: [],
            selectedDetails: [],
            searchData: undefined,
            linkLines: {},
            benchMarkData: undefined,
            alignSliceData: [],
            alignRender: !session.alignRender,
        });
        session.clearSelectionLock();
        session.singleLinkLine = {};
        session.isTimeAnalysisMode = false;
        session.timeAnalysisRange = undefined;
        // 因为时间范围分析利用了M键的竖向遮罩，所以移除时需要清空
        session.mKeyRender = false;
        session.mMaskRange = [];
        session.ridLineType = '';
        session.drawLineMode = 'all';
        session.selectedData = undefined;
        session.sliceMarks.clear();
    });
}

const clearTimeMarkerFlags = (session: Session): void => {
    session.timelineMaker = {
        ...TIME_MAKER_DEFAULT,
        refreshTrigger: (session.timelineMaker.refreshTrigger + 1) % 10,
    };
};

/**
 * 执行远程删除请求，处理卡片信息并更新会话属性, async异步函数
 *
 * @param session - 当前会话对象，用于管理远程属性和时间戳。
 * @param dataSource - 数据源对象，用于发送请求。
 * @param removeCardInfos - 要删除的卡片信息数组，每个元素包含卡片ID和数据库路径。
 * @returns void
 */
const remoteDeleteRequest = async (session: Session, dataSource: DataSource, removeCardInfos: Array<{ cardId: string; dbPath: string }>): Promise<void> => {
    const [removeCardIds, removeCardDbPaths] = removeCardInfos.reduce((acc, { cardId, dbPath }) => {
        acc[0].push(cardId);
        acc[1].push(dbPath);
        return acc;
    }, [[] as string[], [] as string[]]);
    const result = await window.request(dataSource, { command: 'remote/delete', params: { rankId: removeCardIds, dbPaths: removeCardDbPaths } });
    if (result?.startTimeUpdated as boolean) {
        session.simpleCache?.clearThreadTraces?.();
        session.remoteAttrs.set(dataSource.remote, { maxTimeStamp: result.maxTimeStamp });

        let remoteMaxTimeStamps = 0;
        session.remoteAttrs.forEach((attrs) => {
            remoteMaxTimeStamps = Math.max(<number>attrs.maxTimeStamp, remoteMaxTimeStamps);
        });
        session.endTimeAll = remoteMaxTimeStamps;
    }
};

/**
 * 处理移除基线数据的函数
 * @param data - 包含数据源和单个数据路径的对象
 * @returns Promise<void>
 */
export const removeBaselineHandler: NotificationHandler = async (data): Promise<void> => {
    try {
        runInAction(() => {
            const dataSource = getPropFromData(data, 'dataSource') as DataSource;
            const singleDataPath = getPropFromData(data, 'singleDataPath') as string;
            const session = store.sessionStore.activeSession as Session;
            const unitsBeforeRemoval = session.units;
            session.units = session?.units.filter((unit) => {
                const metadata = unit.metadata as any;
                if (!((metadata.cardName.startsWith('Baseline')) as boolean)) {
                    return true;
                }
                if ((metadata.dataSource.dataPath as string[]) === undefined) {
                    return false;
                }
                return metadata.dataSource.remote !== dataSource.remote || !(metadata.dataSource.dataPath as string[]).includes(singleDataPath);
            });
            const removeUnits = unitsBeforeRemoval.filter(unit => !session.units.includes(unit));
            pruneMergedThreadDataForRemovedUnits(session, removeUnits);
            session.pmuCounterCache?.clear();
            session.pmuCounterGeneration = (session.pmuCounterGeneration ?? 0) + 1;
            if (session.selectedUnits[0] !== undefined && !session.units.includes(session.selectedUnits[0])) {
                session.selectedUnits = [];
            }
            if (session.units.length === 0) {
                session.selectedRange = undefined;
            }
            if (session.eventUnits[0] !== undefined) {
                session.eventUnits = [];
            }
            session.doReset = !session.doReset;
            for (const unit of removeUnits) {
                const metadata = unit.metadata as any;
                const remote = metadata.dataSource.remote;
                if (session.remoteAttrs.has(remote) && !session.units.find(item => (item.metadata as any)?.dataSource.remote === remote)) {
                    session.remoteAttrs.delete(remote);
                }
            }
            // A reused source and its baseline may share an import path. Only unpin removed cards and their lanes.
            session.pinnedUnits = session.pinnedUnits.filter(unit => !removeUnits.some(removed => {
                const metadata = unit.metadata as CardMetaData;
                const removedMetadata = removed.metadata as CardMetaData;
                return metadata.cardId === removedMetadata.cardId &&
                    metadata.dataSource.remote === removedMetadata.dataSource.remote;
            }));
            removeSliceMarksForUnits(session, removeUnits.map((unit) => {
                const metadata = unit.metadata as any;
                return { cardId: metadata.cardId as string, dbPath: metadata.dbPath as string };
            }));
            clearTimeMarkerFlags(session);
            // 取消对比时，删除底部面板Rank ID下拉框对比卡的数据选项
            for (const [key, info] of session.rankCardInfoMap) {
                if (session.baselineCardInfo?.isFtrace) {
                    if (info.rankInfo.rankId === session.baselineCardInfo.rankId &&
                        info.dbPath === session.baselineCardInfo.dbPath) {
                        session.rankCardInfoMap.delete(key);
                    }
                    continue;
                }
                if (!session.baselineCardInfo && isMsprofFtraceCard(info.rankInfo)) {
                    continue;
                }
                // text数据比对情形，基线卡显式含有"Baseline"
                if (!session.isFullDb) {
                    if (key.includes('_Baseline')) {
                        session.rankCardInfoMap.delete(key);
                    }
                }
                // db数据比对情形，基线卡的信息保存在baselineCardInfo中
                // 仅跨工程比对会进入以下逻辑，同工程比对timeline不会新增baseline卡，因此baselineCardInfo值为null
                if (session.isFullDb && session.baselineCardInfo) {
                    const { cardName, host } = session.baselineCardInfo;
                    if (cardName?.includes('Baseline') && key.includes(host)) {
                        session.rankCardInfoMap.delete(key);
                    }
                }
            }
            session.baselineCardInfo = null;
        });
    } catch (error) {
        console.error(error);
    }
};

/**
 * 处理移除单个远程数据的函数
 * @param data - 包含数据源和单个数据路径的对象
 * @returns Promise<void>
 */
export const removeSingleRemoteHandler: NotificationHandler = async (data): Promise<void> => {
    try {
        const dataSource = getPropFromData(data, 'dataSource') as DataSource;
        const singleDataPath = getPropFromData(data, 'singleDataPath') as string;
        const session = store.sessionStore.activeSession as Session;
        const removeUnits = getRemoveUnits(session, dataSource, singleDataPath);
        const removeCardInfos = getRemoveCardInfos(removeUnits);
        session.units = session?.units.filter((unit) => {
            const metadata = unit.metadata as any;
            if ((metadata.dataSource.dataPath as string[]) === undefined) {
                return true;
            }
            return metadata.dataSource.remote !== dataSource.remote || !(metadata.dataSource.dataPath as string[]).includes(singleDataPath);
        });
        pruneMergedThreadDataForRemovedUnits(session, removeUnits);
        session.pmuCounterCache?.clear();
        session.pmuCounterGeneration = (session.pmuCounterGeneration ?? 0) + 1;
        if (session.selectedUnits[0] !== undefined && !session.units.includes(session.selectedUnits[0])) {
            session.selectedUnits = [];
        }
        if (session.units.length === 0) {
            session.selectedRange = undefined;
        }
        if (session.eventUnits[0] !== undefined) {
            session.eventUnits = [];
        }
        session.doReset = !session.doReset;
        for (const unit of removeUnits) {
            const metadata = unit.metadata as any;
            const remote = metadata.dataSource.remote;
            if (session.remoteAttrs.has(remote) && !session.units.find(item => (item.metadata as any)?.dataSource.remote === remote)) {
                session.remoteAttrs.delete(remote);
            }
            session.deleteRankCardInfoMapItemByDbPath(metadata.dbPath);
        }
        session.pinnedUnits = session?.pinnedUnits.filter((unit) => {
            const metadata = unit.metadata as any;
            return metadata.dataSource.remote !== dataSource.remote || !(metadata.dataSource.dataPath as string[]).includes(singleDataPath);
        });
        await remoteDeleteRequest(session, dataSource, removeCardInfos);
        removeSliceMarksForUnits(session, removeUnits.map((unit) => {
            const metadata = unit.metadata as any;
            return { cardId: metadata.cardId as string, dbPath: metadata.dbPath as string };
        }));
        clearTimeMarkerFlags(session);
        clearIpynbInfo(session);
        connector.send({ event: 'deleteCard', body: { info: removeCardInfos } });
        // 更新已保存的页面设置
        updatePageSetting({ type: 'removeSingleDataPath', data });
    } catch (error) {
        console.error(error);
    }
    connector.send({ event: 'updateSession', body: { loading: false } });
};

const getRemoveUnits = (session: Session, dataSource: DataSource, singleDataPath: string): InsightUnit[] => {
    return session.units.filter((unit) => {
        const metadata = unit.metadata as any;
        if ((metadata.dataSource.dataPath as string[]) === undefined) {
            return true;
        }
        const isSameDataPath = metadata.dataSource.dataPath.includes(singleDataPath);
        return metadata.dataSource.remote === dataSource.remote && isSameDataPath;
    });
};

const getRemoveCardInfos = (removeUnits: any[]): Array<{ cardId: string; dbPath: string }> => {
    return removeUnits.map((unit) => {
        const metadata = unit.metadata as any;
        return { cardId: metadata.cardId, dbPath: metadata.dbPath };
    });
};

/**
 * 设置主题的处理函数。
 * @param data - 包含主题信息的对象，其中 `isDark` 表示是否为暗黑模式。
 * @returns 无返回值。
 */
export const setTheme: NotificationHandler = (data): void => {
    window.setTheme(Boolean(data.isDark)); // 将 `isDark` 转换为布尔值并设置主题
};

export const frameLoadedHandler: NotificationHandler = (data): void => {
    updateKernelMfuClusterContext(data as KernelMfuPageNotification);
};

export const switchDirectoryHandler: NotificationHandler = (data): void => {
    updateKernelMfuClusterContext(data as KernelMfuPageNotification);
};

export const updateClusterPageInfoHandler: NotificationHandler = (data): void => {
    updateKernelMfuClusterContext({ pageInfo: { cluster: data as KernelMfuClusterPageInfo } });
};

/**
 * 集群完成处理函数。
 * @param data - 包含集群解析结果和路径的对象。
 * @returns 无返回值。
 */
export const clusterCompletedHandler: NotificationHandler = (data): void => {
    // 检查解析结果是否为 'ok' 或 'none'
    const clusterRes = (data?.parseResult === 'ok' || data?.parseResult === 'none');
    // 获取集群路径，若不存在则设为空字符串
    const clusterPath = data?.clusterPath as string ?? '';
    // 获取是否显示集群的标志
    const isShowCluster = data?.isShowCluster as boolean;
    const session = store.sessionStore.activeSession as Session;
    // 更新会话中的集群显示状态
    runInAction(() => {
        session.isCluster = isShowCluster;
    });
    // 判断集群是否完成
    const clusterCompleted = isShowCluster && clusterRes;
    connector.send({ // 发送集群完成事件
        event: 'frame:parseClusterCompleted',
        body: { isCluster: clusterCompleted, clusterPath },
    });
};

/**
 * 集群持续时间完成处理函数。
 * @param data - 包含集群解析结果和路径的对象。
 * @returns void
 */
export const clusterDurationCompletedHandler: NotificationHandler = (data): void => {
    const clusterRes = data?.parseResult === 'ok';
    // 获取集群路径，若不存在则设为空字符串
    const clusterPath = data?.clusterPath as string ?? '';
    const session = store.sessionStore.activeSession;
    if (session !== undefined && clusterPath === session.selectedClusterPath) {
        runInAction(() => {
            session.kernelMfuClusterCompleted = clusterRes;
        });
    }
    // 发送集群持续时间完成事件
    connector.send({
        event: 'frame:parseClusterDurationCompleted',
        body: { isCluster: clusterRes, clusterPath },
    });
};

/**
 * 查找块的处理函数。
 * @param data - 包含块信息的对象，包括 `rankId`, `dbPath`, `name`, `startTime` 等。
 * @returns void
 */
export const findBlock: NotificationHandler = (data): void => {
    try {
        // 查询内核
        queryOneKernel({
            rankId: data.rankId as string,
            dbPath: undefined,
            name: data.name as string,
            timestamp: data.startTime as number,
            duration: 0,
        }).then(res => {
            const temp = res as Record<string, any>; // 将结果转换为记录类型
            const input = {
                id: temp.id as string,
                processId: temp.pid as string,
                depth: temp.depth as number,
                rankId: temp.rankId as string,
                threadId: temp.threadId as string,
                name: data.name as string,
                startTime: parseInt(data.startTime as string),
                duration: temp.duration,
            };
            locateUnitHandler(input); // 调用定位单元处理函数
        });
    } catch (err) {
        console.error(err);
    }
};

/**
 * 定位单元处理函数。
 * @param data - 包含定位信息的对象
 * @returns void
 */
export const locateUnitHandler: NotificationHandler = (data): void => {
    const { sessionStore } = store; // 获取会话存储
    const session = sessionStore.activeSession as Session; // 获取当前会话
    const slice = data as ThreadTrace; // 将数据转换为线程追踪类型
    runInAction(() => { // 在动作中执行
        session.locateUnit = { // 设置定位单元
            target: (unit: InsightUnit): boolean => { // 定位目标
                return unit instanceof ThreadUnit && (Boolean(unit.metadata.cardId.includes(slice.rankId))) &&
                    unit.metadata.processId === slice.processId && unit.metadata.threadId === slice.threadId;
            },
            onSuccess: (unit): void => { // 定位成功后的操作
                const unitMetadata = unit.metadata as ThreadMetaData;
                const startTime = slice.startTime - getTimeOffset(session, unitMetadata); // 计算开始时间
                const [rangeStart, rangeEnd] = calculateDomainRange(session, startTime, slice.duration); // 计算域范围
                session.domainRange = { domainStart: rangeStart, domainEnd: rangeEnd }; // 更新域范围
                session.selectedData = { // 更新选中数据
                    id: slice.id,
                    name: slice.name,
                    startTime,
                    duration: slice.duration,
                    depth: slice.depth,
                    threadId: slice.threadId,
                    processId: slice.processId as string,
                    cardId: slice.rankId as string,
                    metaType: unitMetadata.metaType,
                    offsetSide: getOffsetSide(unitMetadata.metaType, unitMetadata.offsetSide),
                    showSelectedData: (slice.showSelectedData as boolean) ?? false,
                };
                session.selectedDataUnit = unit;
            },
            showDetail: true, // 显示详细信息
        };
    });
};

/**
 * 切换语言处理函数。
 * @param data - 包含语言信息的对象，其中 `lang` 表示语言类型。
 * @returns void。
 */
export const switchLanguageHandler: NotificationHandler = (data): void => {
    const session = store.sessionStore.activeSession;
    const lang = data.lang as 'zhCN' | 'enUS';
    if (session) {
        runInAction(() => {
            session.language = lang;
        });
    }
    i18n.changeLanguage(lang);
};

/**
 * 卡片偏移接口，包含卡片 ID 和偏移量。
 */
interface CardOffset {
    cardId: string;
    offset: number;
}

/**
 * 所有成功处理函数。
 * @param data - 包含卡片偏移信息和解析状态的对象。
 * @returns 无返回值。
 */
export const allSuccessHandler: NotificationHandler = async (data): Promise<void> => {
    try {
        const { sessionStore } = store;
        const session = sessionStore.activeSession;
        // 获取卡片偏移信息
        const cardOffSets = data.cardOffsets as CardOffset[];
        // 创建偏移量映射
        const offsetMap: Map<string, number> = new Map();
        // 遍历卡片偏移信息
        cardOffSets.forEach((value) => {
            // 将偏移量存入映射
            offsetMap.set(value.cardId, value.offset);
        });
        runInAction(() => {
            if (!session) {
                return;
            }
            if (data.isAllPageParsed as boolean) {
                session.isPending = false;
                // 后端先标记全部解析完成，再逐卡生成 parse/success；两种事件也可能反序到达。
                // 已处理成功的卡已在同步 action 中切到 download，失败的卡为 error，只有仍在解析的卡进入等待。
                const waitingUnits = session.units.filter(unit => unit.phase === 'analyzing' && unit.shouldParse && unit.isParseLoading);
                waitingUnits.forEach(unit => {
                    unit.isWaitingParseSuccessEvent = true;
                });
                // 全局解析任务已结束；各卡等待结果的 loading 由 isWaitingParseSuccessEvent 单独维持。
                session.isParserLoading = false;
                session.startTime = data.minTime as string;
            }
            let nextOffsets = { ...session.unitsConfig.offsetConfig.timestampOffset };
            session.units.forEach((unit) => {
                const { cardId, isFullDb, isFtrace } = unit.metadata as CardMetaData;
                const offset = offsetMap.get(cardId);
                if (offset === undefined) { return; }
                const previous = unit.alignStartTimestamp;
                // An early JSON rank can publish before all overlapping time ranges have been merged.
                const isJsonRank = isFullDb === false && !isFtrace && !cardCapabilities(unit).singleClockOffset;
                if (data.isAllPageParsed && isJsonRank && previous !== undefined && previous !== offset) {
                    for (const side of ['host', 'device']) {
                        const key = `${cardId}__${side}`;
                        if (nextOffsets[key] === previous) { nextOffsets[key] = offset; }
                    }
                }
                unit.alignStartTimestamp = offset;
                nextOffsets = initializeCardOffsets(nextOffsets, unit, offset);
            });
            session.replaceTimestampOffsets(nextOffsets);
        });
    } catch (error) {
        console.error(error);
    }
};

/**
 * 更新项目名称处理函数。
 * @param data - 包含旧项目名称和新项目名称的对象。
 * @returns 无返回值。
 */
export const updateProjectNameHandler: NotificationHandler = (data): void => {
    const session = store.sessionStore.activeSession;
    if (session === undefined) {
        return;
    }
    const { oldProjectName, newProjectName } = (data ?? {}) as Record<string, string>;
    if (session.projectName === oldProjectName) {
        session.projectName = newProjectName;
    }
    updatePageSetting({ type: 'updateProjectName', data });
};

/**
 * 获取timeline模块的rangeFlagList，通过触发事件返回。
 * @returns 无返回值。
 */
export const getTimelineRangeFlagListHandler: NotificationHandler = (): void => {
    const session = store.sessionStore.activeSession;
    if (session === undefined) {
        return;
    }
    connector.send({
        event: 'updateRangeFlagList',
        to: 'Memory',
        body: {
            timelineFlagList: session.timelineMaker.timelineFlagList.filter(item => item.type === 'range'),
        },
    });
};

/**
 * 获取指定卡分类的偏移量，通过事件返回。
 * @param data.cardId 卡 ID。
 * @param data.side 偏移分类，Memory 当前固定请求 Device。
 * @returns 无返回值。
 */
export const getTimelineCardOffsetHandler: NotificationHandler = (data): void => {
    const session = store.sessionStore.activeSession;
    const cardId = data.cardId as string;
    const side = data.side;
    if (session === undefined) {
        return;
    }
    const offset = side === 'device' && cardId
        ? getCardSideOffset(session, cardId, 'device')
        : 0;
    connector.send({
        event: 'updateTimelineOffset',
        to: 'Memory',
        body: { offset },
    });
};

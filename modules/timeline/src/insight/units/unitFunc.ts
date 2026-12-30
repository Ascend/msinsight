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
import type {
    InsightMetaData,
    MetaDataEnumType,
    ProcessMetaData,
    ThreadTraceRequest,
    ThreadMetaData,
    CounterRequest,
    MetaDataInnerBase,
    LabelMetaData,
    CounterMetaData,
} from '../../entity/data';
import type { StatusData } from '../../entity/chart';
import { UnitHeight } from '../../entity/insight';
import type { ChartDesc, InsightUnit } from '../../entity/insight';
import { OFFSET_SIDE } from './offset';
import {
    CounterUnit,
    ProcessUnit,
    ThreadUnit,
    LabelUnit,
    ThreadingProcessUnit,
    ThreadingLlcCacheUnit,
    ThreadingStateUnit,
    ThreadingThreadUnit,
} from './AscendUnit';
import { LLC_CACHE_METRIC_GROUP } from './llcCache';
import { THREADING_STATE_METRIC_GROUP } from './threadingAnalysis';
import { PmuCounterUnit, PmuGroupUnit } from './PmuCounterUnit';
import { getPmuSourceIdentityKey, getPmuUnitIdentityKey, type PmuLaneMetadata } from '../../entity/pmuCounter';
import { isNsysDisplayRow, isNsysStreamOverview, NSYS_GPU, NSYS_GROUP } from '../../utils/cardCapabilities';
import { hideInitialSource, hideSiblingUnits } from './hiddenUnits';

const DEFAULT_NSYS_PROCESS_COUNT = 5;
const DEFAULT_NSYS_THREAD_COUNT = 5;
const THREADING_ANALYSIS_META_TYPE = 'THREADING_ANALYSIS';

const parentMetaDataTree = new Map();

const MAX_RECURSIVE_COUNT = 10;

function initializeNsysThreads(group: InsightUnit): void {
    const threads = group.children ?? [];
    const active = threads.filter(thread => thread.metadata.nsysTrackKind !== 'profiler_thread' &&
        thread.children?.some(lane => lane.metadata.nsysTrackKind !== 'profiler_overhead'));
    // Keep the most relevant thread accessible even for reports containing only profiler overhead.
    const visible = active.length ? active.slice(0, DEFAULT_NSYS_THREAD_COUNT) : threads.slice(0, 1);
    hideSiblingUnits(threads, threads.filter(thread => !visible.includes(thread)), 'initial');
    const traced = visible.filter(thread => thread.children?.some(lane =>
        lane.metadata.nsysTrackKind === 'cuda_api' || lane.metadata.nsysTrackKind === 'nvtx'));
    for (const thread of traced.length ? traced : visible.slice(0, 1)) {
        thread.isExpanded = true;
    }
}

// The report supplies processes and threads in relevance order. Apply defaults only on first import.
function initializeNsysProcesses(root: InsightUnit): void {
    const processes = root.children ?? [];
    const visible = processes.slice(0, DEFAULT_NSYS_PROCESS_COUNT);
    hideSiblingUnits(processes, processes.slice(DEFAULT_NSYS_PROCESS_COUNT), 'initial');
    const isDevice = (unit: InsightUnit): boolean => unit.metadata.metaType === NSYS_GPU;
    const process = visible.find(child => child.children?.some(isDevice)) ?? visible[0];
    const hardware = process?.children?.find(isDevice);
    for (const owner of visible) {
        const threads = owner.children?.find(child => child.metadata.metaType === NSYS_GROUP);
        if (threads?.children?.length) {
            initializeNsysThreads(threads);
            threads.isExpanded = owner === process;
        }
    }
    for (const group of [root, process, hardware]) {
        if (group?.children?.length) {
            group.isExpanded = true;
        }
    }
}

function containsPythonStack(metaData: InsightMetaData<keyof MetaDataEnumType>): boolean {
    return metaData.metadata.metaType === 'PYTORCH_API_PYTHON_STACK' ||
        (metaData.children?.some(child => containsPythonStack(child)) ?? false);
}

function inheritOffsetSide(
    metaData: MetaDataInnerBase,
    parentMetaData: MetaDataInnerBase,
    subtreeOffsetSide?: typeof OFFSET_SIDE.HOST,
): void {
    if (subtreeOffsetSide !== undefined || metaData.metaType === 'PYTORCH_API_PYTHON_STACK' ||
        (metaData as ProcessMetaData).label === 'CPU') {
        metaData.offsetSide = OFFSET_SIDE.HOST;
    } else if (parentMetaData.offsetSide !== undefined) {
        metaData.offsetSide = parentMetaData.offsetSide;
    } else if (metaData.metaType === 'NPU_METRICS') {
        metaData.offsetSide = OFFSET_SIDE.DEVICE;
    } else if (metaData.metaType === 'CPU_METRICS') {
        metaData.offsetSide = OFFSET_SIDE.HOST;
    } else if (metaData.metaType === undefined || metaData.metaType === '') {
        metaData.offsetSide = OFFSET_SIDE.DEVICE;
    }
}

export function recursiveExpandUnit<T extends keyof MetaDataEnumType>(metaDataList: Array<InsightMetaData<T>>, parentUnit: InsightUnit, depth: number = 0): void {
    if (depth >= MAX_RECURSIVE_COUNT || metaDataList === undefined || parentUnit === undefined) {
        return;
    }
    for (const metaData of metaDataList) {
        if (!metaData.metadata.dbPath) {
            metaData.metadata.dbPath = parentUnit.metadata.dbPath as string;
        }
        const subtreeOffsetSide = containsPythonStack(metaData) ? OFFSET_SIDE.HOST : undefined;
        const existingUnit = parentUnit?.children?.find(unit => checkMetaData(unit.metadata, metaData));
        if (existingUnit) {
            if (metaData.metadata.pmu !== undefined) {
                Object.assign(existingUnit.metadata, metaData.metadata, { offsetSide: OFFSET_SIDE.HOST });
            }
            // Late Python Stack metadata also reclassifies lanes that were expanded earlier.
            if (subtreeOffsetSide !== undefined || parentUnit.metadata.offsetSide === OFFSET_SIDE.HOST) {
                existingUnit.metadata.offsetSide = OFFSET_SIDE.HOST;
            }
            recursiveExpandUnit(metaData.children ?? [], existingUnit, depth + 1);
        } else {
            const newUnit = newLane(metaData, parentUnit.metadata, subtreeOffsetSide);
            if (newUnit !== undefined) {
                parentUnit.children = parentUnit.children ?? [];
                parentUnit.children.push(newUnit);
                recursiveExpandUnit(metaData.children ?? [], newUnit, depth + 1);
                if (depth === 0 && newUnit.metadata.metaType === NSYS_GROUP && newUnit.metadata.processId === 'processes') {
                    initializeNsysProcesses(newUnit);
                }
            }
        }
    }
    if (depth === 0) {
        reorderMultiSourceCardLanes(parentUnit);
    }
}

export function getHardwareSummaryDbPaths(unit: InsightUnit | undefined): string[] {
    const paths: string[] = [];
    const seen = new Set<string>();
    unit?.children?.forEach(child => {
        const dbPath = child.metadata.dbPath as string | undefined;
        if (dbPath !== undefined && dbPath !== '' && !seen.has(dbPath)) {
            seen.add(dbPath);
            paths.push(dbPath);
        }
    });
    return paths;
}

export function mergeSummaryStatusData(data: StatusData[]): StatusData[] {
    const sorted = [...data].filter(item => item.duration > 0).sort((left, right) => left.startTime - right.startTime);
    const merged: StatusData[] = [];
    sorted.forEach(item => {
        const previous = merged[merged.length - 1];
        if (previous === undefined || item.startTime > previous.startTime + previous.duration) {
            merged.push({ ...item });
            return;
        }
        const endTime = Math.max(previous.startTime + previous.duration, item.startTime + item.duration);
        previous.duration = endTime - previous.startTime;
    });
    return merged;
}

export function convertSummaryProcessData(
    data: Array<{ startTime: number; duration: number }> | undefined, timestampOffset: number,
): StatusData[] {
    return (data ?? []).map(item => ({
        startTime: item.startTime - timestampOffset,
        duration: item.duration,
        name: '',
        type: '',
    }));
}

export function reorderMultiSourceCardLanes(cardUnit: InsightUnit): void {
    const children = cardUnit.children;
    if (children === undefined) {
        return;
    }
    const hardware = children.find(unit => unit.metadata.metaType === 'Ascend Hardware');
    if (getHardwareSummaryDbPaths(hardware).length <= 1) {
        return;
    }
    const processUnits: InsightUnit[] = [];
    const otherUnits: InsightUnit[] = [];
    children.forEach(unit => {
        const processName = unit.metadata.processName as string | undefined;
        if (unit.name === 'Process' && processName?.startsWith('Process ') === true) {
            processUnits.push(unit);
        } else {
            otherUnits.push(unit);
        }
    });
    cardUnit.children = [...processUnits, ...otherUnits];
}

export function clearParentMap(): void {
    parentMetaDataTree.clear();
}

export function updateDataSourceAndParentMetaDataMap<T extends keyof MetaDataEnumType>(insightMetaData: InsightMetaData<T>, dataSource: DataSource, isClear = true): void {
    isClear && parentMetaDataTree.clear();
    insightMetaData.children?.forEach(processInfo => {
        const processMetadata = (processInfo.metadata as ProcessMetaData);
        processMetadata.dataSource = dataSource;
        insightMetaData.metadata.dataSource = dataSource;
        parentMetaDataTree.set(processMetadata, insightMetaData.metadata);
        handleChildren(processInfo, dataSource);
    });
}

function handleChildren<T extends keyof MetaDataEnumType>(processInfo: InsightMetaData<T>, dataSource: DataSource): void {
    processInfo.children?.forEach(threadInfo => {
        const threadMetadata = (threadInfo.metadata as ThreadMetaData);
        threadMetadata.dataSource = dataSource;
        parentMetaDataTree.set(threadInfo.metadata, processInfo.metadata);
        if (threadInfo.children && threadInfo.children.length > 0) {
            handleChildren(threadInfo, dataSource);
        }
    });
};

function newLane(
    insightMetaData: InsightMetaData<any>,
    parentMetaData: any,
    subtreeOffsetSide?: typeof OFFSET_SIDE.HOST,
): InsightUnit | undefined {
    if (insightMetaData.metadata.metaType === 'PMU_COUNTER' && insightMetaData.metadata.pmu !== undefined) {
        const metadata: PmuLaneMetadata = {
            ...insightMetaData.metadata,
            cardId: insightMetaData.metadata.cardId || parentMetaData.cardId,
            dbPath: insightMetaData.metadata.dbPath || parentMetaData.dbPath,
            dataSource: insightMetaData.metadata.dataSource ?? parentMetaData.dataSource,
            offsetSide: OFFSET_SIDE.HOST,
        };
        if (metadata.pmu.kind === 'event' && insightMetaData.type === 'counter') {
            return new PmuCounterUnit(metadata);
        }
        if (insightMetaData.type === 'label' && (metadata.pmu.kind === 'group' || metadata.pmu.kind === 'cpu')) {
            return new PmuGroupUnit(metadata);
        }
        return undefined;
    }
    switch (insightMetaData.type) {
        case 'label': {
            const parentMetaDataFromTree = parentMetaDataTree.get(insightMetaData.metadata);
            const dbPath = insightMetaData.metadata.metaType === 'CPU_METRICS'
                ? insightMetaData.metadata.dbPath || parentMetaDataFromTree.dbPath
                : parentMetaDataFromTree.dbPath;
            const meta = generateMetaData<LabelMetaData>({ cardId: parentMetaDataFromTree.cardId, dbPath },
                insightMetaData.metadata.processId, insightMetaData.metadata.processName);
            meta.dataSource = parentMetaDataFromTree.dataSource;
            meta.metaType = insightMetaData.metadata.metaType;
            inheritOffsetSide(meta, parentMetaData, subtreeOffsetSide);
            return new LabelUnit(meta);
        }
        case 'process': {
            const meta = generateMetaData<ProcessMetaData>({ cardId: insightMetaData.metadata.cardId, dbPath: insightMetaData.metadata.dbPath ?? parentMetaData.dbPath },
                insightMetaData.metadata.processId, insightMetaData.metadata.processName, insightMetaData.metadata.threadId);
            meta.dataSource = parentMetaDataTree.get(insightMetaData.metadata).dataSource;
            meta.label = insightMetaData.metadata.label;
            meta.metaType = insightMetaData.metadata.metaType;
            meta.nsysTrackKind = insightMetaData.metadata.nsysTrackKind;
            inheritOffsetSide(meta, parentMetaData, subtreeOffsetSide);
            meta.bucketWidthNs = insightMetaData.metadata.bucketWidthNs;
            if (meta.metaType === THREADING_ANALYSIS_META_TYPE) {
                return new ThreadingProcessUnit(meta);
            }
            return new ProcessUnit(meta);
        }
        case 'thread': {
            const meta = generateMetaData<ThreadMetaData>({ cardId: insightMetaData.metadata.cardId, dbPath: insightMetaData.metadata.dbPath ?? parentMetaData.dbPath },
                insightMetaData.metadata.processId || (parentMetaData as ProcessMetaData).processId,
                insightMetaData.metadata.processName || (parentMetaData as ProcessMetaData).processName,
                insightMetaData.metadata.threadId, insightMetaData.metadata.threadName);
            meta.dataSource = parentMetaDataTree.get(insightMetaData.metadata).dataSource;
            meta.metaType = insightMetaData.metadata.metaType;
            inheritOffsetSide(meta, parentMetaData, subtreeOffsetSide);
            meta.sourceLabel = insightMetaData.metadata.sourceLabel;
            meta.nsysTrackKind = insightMetaData.metadata.nsysTrackKind;
            meta.nsysSourceThreadId = insightMetaData.metadata.nsysSourceThreadId;
            meta.groupNameValue = insightMetaData.metadata.groupNameValue;
            meta.rankList = insightMetaData.metadata.rankList;
            meta.headerTooltip = insightMetaData.metadata.headerTooltip;
            meta.bucketWidthNs = insightMetaData.metadata.bucketWidthNs;
            if (meta.metaType === THREADING_ANALYSIS_META_TYPE) {
                return new ThreadingThreadUnit(meta);
            }
            const threadUnit = new ThreadUnit(meta);
            if (meta.nsysTrackKind === 'gpu_sync_source') {
                hideInitialSource(threadUnit);
            }
            const chart = threadUnit.chart as ChartDesc<'stackStatus'>;
            if (isNsysStreamOverview(meta.metaType) || insightMetaData.metadata.maxDepth === 1 || insightMetaData.metadata.maxDepth === 0) {
                chart.height = UnitHeight.STANDARD;
                (chart.config as any).isCollapse = false;
                threadUnit.collapsible = false;
            }
            if (isNsysStreamOverview(meta.metaType)) {
                // Expanding an overview reveals categories. Its concurrent events stay visible in either state.
                threadUnit.collapseAction = undefined;
            }
            (chart.config as any).maxDepth = insightMetaData.metadata.maxDepth;
            return threadUnit;
        }
        case 'counter': {
            if (insightMetaData.metadata.metaType === THREADING_ANALYSIS_META_TYPE) {
                const sourceMetaData = parentMetaDataTree.get(insightMetaData.metadata);
                const meta = generateMetaData<CounterMetaData>(
                    { cardId: insightMetaData.metadata.cardId, dbPath: parentMetaData.dbPath },
                    insightMetaData.metadata.processId ?? '', insightMetaData.metadata.processName ?? 'Threading Analysis',
                    insightMetaData.metadata.threadId, insightMetaData.metadata.threadName,
                );
                meta.dataSource = sourceMetaData.dataSource;
                meta.dataType = insightMetaData.metadata.dataType;
                meta.metaType = insightMetaData.metadata.metaType;
                meta.bucketWidthNs = insightMetaData.metadata.bucketWidthNs;
                meta.metricGroup = insightMetaData.metadata.metricGroup;
                return meta.metricGroup === LLC_CACHE_METRIC_GROUP
                    ? new ThreadingLlcCacheUnit(meta)
                    : meta.metricGroup === THREADING_STATE_METRIC_GROUP ? new ThreadingStateUnit(meta) : undefined;
            }
            const grandParentMetaData = parentMetaDataTree.get(parentMetaDataTree.get(insightMetaData.metadata));
            const meta = generateMetaData<CounterMetaData>({ cardId: grandParentMetaData.cardId, dbPath: grandParentMetaData.dbPath },
                (parentMetaData as ProcessMetaData).processId, insightMetaData.metadata.processName, insightMetaData.metadata.threadId,
                insightMetaData.metadata.threadName,
            );
            meta.dataSource = parentMetaDataTree.get(insightMetaData.metadata).dataSource;
            meta.dataType = insightMetaData.metadata.dataType;
            meta.metaType = insightMetaData.metadata.metaType;
            inheritOffsetSide(meta, parentMetaData, subtreeOffsetSide);
            meta.headerTooltip = insightMetaData.metadata.headerTooltip;
            meta.maxValue = insightMetaData.metadata.maxValue;
            return new CounterUnit(meta);
        }
        default:
            return undefined;
    }
}

function generateMetaData<T extends MetaDataInnerBase = MetaDataInnerBase>(
    cardInfo: { cardId: string; dbPath: string }, processId: string, processName: string, threadId: string = '', threadName: string = ''): T {
    return {
        cardId: cardInfo.cardId,
        dbPath: cardInfo.dbPath,
        metaType: '',
        processId,
        processName,
        threadId,
        threadName,
    } as T;
}

function checkMetaData<T extends keyof MetaDataEnumType>(unitMetaData: any, paramMetaData: InsightMetaData<T>): boolean {
    if (unitMetaData.pmu !== undefined || paramMetaData.metadata.pmu !== undefined) {
        return unitMetaData.pmu !== undefined && paramMetaData.metadata.pmu !== undefined &&
            getPmuUnitIdentityKey(unitMetaData) === getPmuUnitIdentityKey(paramMetaData.metadata);
    }
    const sameDbPath = unitMetaData.dbPath === paramMetaData.metadata.dbPath;
    if (isNsysDisplayRow(paramMetaData.metadata.metaType)) {
        return sameDbPath && unitMetaData.metaType === paramMetaData.metadata.metaType &&
            unitMetaData.processId === paramMetaData.metadata.processId;
    }
    if (paramMetaData.type === 'label' && paramMetaData.metadata.metaType === 'CPU_METRICS') {
        return unitMetaData.metaType === 'CPU_METRICS' && sameDbPath &&
            getPmuSourceIdentityKey(unitMetaData) === getPmuSourceIdentityKey(paramMetaData.metadata);
    }
    if (paramMetaData.type === 'thread' && sameDbPath &&
        (unitMetaData as ThreadMetaData).threadId === (paramMetaData.metadata as ThreadMetaData).threadId) {
        return true;
    } else if (unitMetaData.type === 'process' && paramMetaData.type === 'process' && sameDbPath &&
        (unitMetaData as ProcessMetaData).processId === (paramMetaData.metadata as ProcessMetaData).processId) {
        return true;
    } else {
        return false;
    }
}

export function createStatusParam(method: string, params: Record<string, unknown>): string {
    const processParams = params as unknown as ThreadTraceRequest;
    const threadIds = processParams.threadIdList?.join(',') ?? '';
    return `cardId${processParams.cardId}&dbPath${processParams.dbPath ?? ''}&processId${processParams.processId}` +
        `&threadId${processParams.threadId ?? ''}&threadIdList${threadIds}&metaType${processParams.metaType}` +
        `&unitType${processParams.unitType}&s${processParams.startTime}&e${processParams.endTime}`;
}

export function createCounterParam(method: string, params: Record<string, unknown>): string {
    const counterParams = params as unknown as CounterRequest;
    return [
        method,
        counterParams.rankId,
        counterParams.dbPath ?? '',
        counterParams.pid,
        counterParams.threadId ?? '',
        counterParams.metricGroup ?? '',
        counterParams.metaType ?? '',
        counterParams.startTime,
        counterParams.endTime,
    ].join('&');
}

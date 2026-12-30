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
import { useTranslation } from 'react-i18next';
import {
    chart,
    on,
    singleData,
    unit,
    UnitHeight,
} from '../../entity/insight';
import type {
    ChartDesc, InsightUnit, LinkLine, LinkLines,
} from '../../entity/insight';
import type { ForegroundTarget, MapValueOfLinkLines, SearchData, SelectedDataType, Session } from '../../entity/session';
import { hashToNumber } from '../../utils/colorUtils';
import { logger } from '../../utils/Logger';
import type {
    AscendSliceDetail,
    CardMetaData,
    CounterMetaData,
    ProcessData,
    ProcessMetaData,
    ThreadMetaData,
    HostMetaData, SliceMeta, SliceData, LabelMetaData,
} from '../../entity/data';
import { getFlowPointIdentity, getLaneIdentity } from '../../entity/data';
import { isGpuCard, isNsysStreamOverview, NSYS_ALL_STREAMS, NSYS_GPU_NVTX } from '../../utils/cardCapabilities';
import {
    convertSummaryProcessData, createCounterParam, createStatusParam,
    getHardwareSummaryDbPaths, mergeSummaryStatusData,
} from './unitFunc';
import { SelectedDataBottomPanel } from '../../components/SelectedDataBottomPanel';
import { SelectSimpleTabularDetail } from '../../components/details/SelectSimpleDetail';
import { renderRadiusBorder } from '../../components/details/utils';
import { generateFlowParam, slicesListDetail } from './details';
import { colorPalette, getTimeOffset } from './utils';
import React, { useEffect, useState, useMemo } from 'react';
import { observer } from 'mobx-react-lite';
import _ from 'lodash';
import { runInAction } from 'mobx';
import { cardOffsetConfig } from './config/offsetConfig';
import { isPinned, isSonPinned } from '../../components/ChartContainer/unitPin';
import type { Theme } from '@emotion/react';
import { hasTextTraceSource, isNativeLane, isTextTrace } from '../../cache/threadTraceCache';
import type {
    ChartHandle,
    ChartRequestContext,
    ChartType,
    Scale,
    StackStatusConfig,
    StackStatusData,
    StatusData,
} from '../../entity/chart';
import { ResizeTable } from '@insight/lib/resize';
import { getDefaultColumData, getPageData, PageType } from '../../components/detailViews/Common';
import { safeJSONParse } from '@insight/lib/utils';
import { SorterResult } from 'antd/lib/table/interface';
import jumpToUnitOperator from '../../utils/jumpToUnitOperator';
import { findOperatorUnit, matchesNsysSource } from '../../utils/operatorUnit';
import { getSelectedThreadId } from '../../utils/selectionContext';
import { getUnitFlows, queryAllSameOperatorsDuration } from '../../api/request';
import { type FlowItem, GetUnitFlowsParams, OpData } from '../../api/interface';
import connector from '../../connection';
import { getCounterLaneDisplayName, getCounterLegend, getCounterSeriesMode } from './counterUnit';
import {
    getThreadingBucketWidthNs,
    mapThreadingCounterData,
    THREADING_STATE_COLORS,
    type ThreadingCounterData,
    type ThreadingStackedBarData,
} from './threadingAnalysis';
import { ThreadingTooltip } from './ThreadingTooltip';
import {
    DEFAULT_LLC_BUCKET_WIDTH_NS,
    getLlcBucketWidthNs,
    LLC_CACHE_COLORS,
    mapLlcCacheCounterData,
    type LlcCacheCounterData,
    type LlcCacheStackedBarData,
} from './llcCache';
import { LlcCacheTooltip } from './LlcCacheTooltip';

const MAX_UNIT_CANVAS_HEIGHT = 50_000; // 画布高度上限
const MAX_UNIT_DEPTH = Math.floor(MAX_UNIT_CANVAS_HEIGHT / UnitHeight.STANDARD); // 泳道深度上限

const isHiddenTitle = (data: AscendSliceDetail): boolean => {
    return data.title === undefined;
};

const isHiddenStartTime = (data: AscendSliceDetail): boolean => {
    return data.startTime === undefined;
};

const isHiddenRawStartTime = (data: AscendSliceDetail): boolean => {
    return data.rawStartTime === undefined;
};

const isHiddenRawEndTime = (data: AscendSliceDetail): boolean => {
    return data.rawEndTime === undefined;
};

const isHiddenDuration = (data: AscendSliceDetail): boolean => {
    return data.duration === undefined;
};

const isHiddenSelfTime = (data: AscendSliceDetail, session?: Session): boolean => {
    if (session?.isSimulation) {
        return true;
    }
    return data.selfTime === undefined || data.selfTime === 0;
};

const nsToMs = (ns: number): number => {
    return ns / 1000000;
};

const nsToNs = (ns: number | string | bigint): string => {
    const value = typeof ns === 'number' ? String(Math.trunc(ns)) : ns.toString().trim().split('.')[0];
    if (!/^-?\d+$/.test(value)) {
        return '-';
    }
    const sign = value.startsWith('-') && value !== '-0' ? '-' : '';
    const digits = value.replace(/^-/, '');
    // Split decimal digits without converting the full timestamp to a Number.
    const ms = digits.slice(0, -6);
    const us = Number(digits.slice(-6, -3));
    const remainder = Number(digits.slice(-3));
    if (ms !== '') {
        return `${sign}${ms}ms${us}us${remainder}ns`;
    }
    return us > 0 ? `${sign}${us}us${remainder}ns` : `${sign}${remainder}ns`;
};

export const getSliceTimeDisplay = (startTime: number | undefined): string => {
    if (startTime === undefined) {
        return '';
    }
    return `${nsToMs(startTime).toFixed(6).toString()}`;
};

export const getDetailTimeDisplay = (startTime: number | undefined): string => {
    if (startTime === undefined) {
        return '';
    }
    return nsToNs(startTime);
};

export const getDisplay = (val: string | undefined): string => {
    return val === undefined ? '' : val;
};

const isHidden = (val: string | undefined): boolean => {
    return val === undefined || val === '';
};

const singleSliceDetail = singleData({
    name: 'SingleSlice',
    renderFields: [
        ['Title', (data): string => data.title === undefined ? '' : `${data.title}`, isHiddenTitle],
        ['Start', (data: AscendSliceDetail): string => getDetailTimeDisplay(data.startTime ?? 0), isHiddenStartTime],
        ['Raw Start', (data: AscendSliceDetail): string => `${data.rawStartTime ?? ''}ns`, isHiddenRawStartTime],
        ['Raw End', (data: AscendSliceDetail): string => `${data.rawEndTime ?? '0'}ns`, isHiddenRawEndTime],
        ['Wall Duration', (data): string => getDetailTimeDisplay(data.duration as number), isHiddenDuration],
        [
            'Transit Time(ms)',
            (data: AscendSliceDetail): string => data.transitTime === undefined ? '' : `${data.transitTime}`,
            (data: AscendSliceDetail): boolean => data.transitTime === undefined,
        ],
        [
            'Wait Time(ms)',
            (data: AscendSliceDetail): string => data.waitTime === undefined ? '' : `${data.waitTime}`,
            (data: AscendSliceDetail): boolean => data.waitTime === undefined,
        ],
        ['Self Time', (data): string => getDetailTimeDisplay(data.selfTime as number), isHiddenSelfTime],
        ['Input Shapes', (data: AscendSliceDetail): string => getDisplay(data.inputShapes), (data: AscendSliceDetail): boolean => isHidden(data.inputShapes)],
        ['Input Data Types', (data: AscendSliceDetail): string => getDisplay(data.inputDataTypes), (data: AscendSliceDetail): boolean => isHidden(data.inputDataTypes)],
        ['Input Formats', (data: AscendSliceDetail): string => getDisplay(data.inputFormats), (data: AscendSliceDetail): boolean => isHidden(data.inputDataTypes)],
        ['Output Shapes', (data: AscendSliceDetail): string => getDisplay(data.outputShapes), (data: AscendSliceDetail): boolean => isHidden(data.inputDataTypes)],
        ['Output Data Types', (data: AscendSliceDetail): string => getDisplay(data.outputDataTypes), (data: AscendSliceDetail): boolean => isHidden(data.inputDataTypes)],
        ['Output Formats', (data: AscendSliceDetail): string => getDisplay(data.outputFormats), (data: AscendSliceDetail): boolean => isHidden(data.inputDataTypes)],
        ['Attr Info', (data: AscendSliceDetail): string => getDisplay(data.attrInfo), (data: AscendSliceDetail): boolean => isHidden(data.attrInfo)],
    ],
    fetchData: async (session: Session, metadata: ThreadMetaData) => {
        const selectedSliceData = session.selectedData as SelectedDataType;
        const selectedDataUnit = session.selectedDataUnit;
        const selectedMetaType = selectedSliceData.metaType ?? '';
        const selectedProcessId = selectedSliceData.processId ?? '';
        const selectedThreadId = selectedSliceData.threadId ?? '';
        const selectedMetadata = {
            ...metadata,
            cardId: selectedSliceData.cardId ?? metadata.cardId,
            dbPath: selectedSliceData.dbPath ?? metadata.dbPath,
            metaType: selectedMetaType === '' ? metadata.metaType : selectedMetaType,
            processId: selectedProcessId === '' ? metadata.processId : selectedProcessId,
            threadId: selectedThreadId === '' ? metadata.threadId : selectedThreadId,
        } as ThreadMetaData;
        const timestampOffset = getTimeOffset(session, selectedMetadata);
        // 因为泳道chart数据减去了偏移，所有点选的时候得把偏移加回来
        const params = {
            rankId: selectedMetadata.cardId,
            dbPath: selectedMetadata.dbPath,
            metaType: selectedMetadata.metaType,
            pid: selectedMetadata.processId,
            tid: selectedMetadata.threadId,
            id: selectedSliceData.id,
            startTime: Math.floor(selectedSliceData.startTime + timestampOffset),
            depth: selectedSliceData.depth,
            timePerPx: session.domain.timePerPx,
        };
        const result = await window.request(selectedMetadata.dataSource, { command: 'unit/threadDetail', params });
        const res = result?.data ?? {};
        const data: AscendSliceDetail = {
            pid: selectedMetadata.processId,
            tid: selectedMetadata.threadId,
            startTime: selectedSliceData?.startTime,
            depth: selectedSliceData?.depth,
            ...res,
        };
        if (data.rawStartTime !== undefined && session.selectedData === selectedSliceData &&
            session.selectedDataUnit === selectedDataUnit) {
            runInAction(() => {
                (session.selectedData as SelectedDataType).rawStartTime = data.rawStartTime;
            });
        }
        return data;
    },
});

const EmptyJSXElement = (): JSX.Element | null => {
    return <></>;
};

export interface FlowPoint {
    depth: number;
    duration: number;
    id: string;
    name: string;
    pid: string;
    tid: string;
    timestamp: number;
    rankId: string;
    dbPath?: string;
    metaType: string;
}

interface FlowEvent {
    cat: string;
    from: FlowPoint;
    to: FlowPoint;
    id: string;
    title: string;
}

interface SliceRectData {
    startTime: number;
    duration: number;
    depth: number;
}

const drawRectBorder = (selectedData: SliceRectData,
    session: Session, xScale: (num: number) => number, yScale: (num: number) => number, ctx: CanvasRenderingContext2D): void => {
    const duration = selectedData.duration < 0 ? session.endTimeAll as number : selectedData.startTime + selectedData.duration;
    const bottomRight = xScale(duration) - xScale(selectedData.startTime);
    renderRadiusBorder({
        topLeft: xScale(selectedData.startTime),
        topRight: yScale(0),
        bottomRight,
        bottomLeft: yScale(1),
        depth: selectedData.depth,
        ctx,
    });
};

const PYTHON_STACK_THREAD_ID_PREFIX = 'python_stack:';
const PYTHON_STACK_THREAD_NAME_PREFIX = 'Python Stack ';

const getPythonStackThreadId = (threadId: string): string | undefined => {
    if (threadId.startsWith(PYTHON_STACK_THREAD_ID_PREFIX)) {
        return threadId.slice(PYTHON_STACK_THREAD_ID_PREFIX.length);
    }
    if (threadId.startsWith(PYTHON_STACK_THREAD_NAME_PREFIX)) {
        return threadId.slice(PYTHON_STACK_THREAD_NAME_PREFIX.length);
    }
    return undefined;
};

function isSameThreadId(selectedThreadId: string, currentMeta: ThreadMetaData): boolean {
    if (currentMeta.threadIdList) {
        return currentMeta.threadIdList.includes(selectedThreadId);
    }
    if (selectedThreadId === currentMeta.threadId) {
        return true;
    }
    if (selectedThreadId === currentMeta.threadName) {
        return true;
    }
    const currentPythonStackThreadId = getPythonStackThreadId(currentMeta.threadId);
    const selectedPythonStackThreadId = getPythonStackThreadId(selectedThreadId) ?? selectedThreadId;
    return currentPythonStackThreadId !== undefined && currentPythonStackThreadId === selectedPythonStackThreadId;
}

const matchesSliceLane = (metadata: ThreadMetaData, slice: SliceMeta): boolean =>
    (slice.metaType === metadata.metaType && isSameThreadId(slice.threadId, metadata)) ||
    matchesNsysSource(metadata, slice.threadId, slice.metaType);

interface DrawBorderArgs {
    item?: SliceData;
    handle: ChartHandle<'stackStatus'>;
    threadMetaData: ThreadMetaData;
    session: Session;
    xScale: (num: number) => number;
    yScale: (num: number) => number;
    ctx: CanvasRenderingContext2D;
};

const getVisibleSlice = (handle: ChartHandle<'stackStatus'>, id?: string, threadId?: string): StackStatusData | undefined =>
    id === undefined ? undefined : handle.findAll(item => item.id === id && item.threadId === threadId).find(row => row.length > 0)?.[0];

const drawSingleAlignSlice = ({ item, threadMetaData, session, xScale, yScale, ctx, handle }: DrawBorderArgs): void => {
    const singleSliceData = item;
    if (singleSliceData === undefined) {
        return;
    }
    const singleMeta = item as unknown as SliceMeta;
    const alignCheck = singleMeta.cardId === threadMetaData.cardId &&
        (singleMeta.dbPath === undefined || singleMeta.dbPath === threadMetaData.dbPath) &&
        singleMeta.processId === threadMetaData.processId &&
        matchesSliceLane(threadMetaData, singleMeta);
    if (alignCheck) {
        const aligned = threadMetaData.metaType === NSYS_GPU_NVTX ? getVisibleSlice(handle, item?.id, singleMeta.threadId) : singleSliceData;
        if (aligned !== undefined) { drawRectBorder(aligned, session, xScale, yScale, ctx); }
    }
};

const getThreadTracesRequestParams = (session: Session, threadMetaData: ThreadMetaData, timestampOffset: number): Record<string, unknown> => {
    const filterConfig = session?.unitsConfig.filterConfig.pythonFunction as Record<string, boolean>;
    const key = getLaneIdentity(threadMetaData);
    const legacyKey = `${threadMetaData.cardId}_${threadMetaData.threadName}`;
    const isFilterPythonFunction = filterConfig?.[key] ?? filterConfig?.[legacyKey] ?? false;
    return {
        cardId: threadMetaData.cardId,
        dbPath: threadMetaData.dbPath,
        processId: threadMetaData.processId,
        threadId: threadMetaData.threadId,
        threadIdList: threadMetaData.threadIdList,
        metaType: threadMetaData.metaType,
        startTime: Math.max(0, Math.floor(session.domainRange.domainStart + timestampOffset)),
        endTime: Math.max(0, Math.ceil(session.domainRange.domainEnd + timestampOffset)),
        dataSource: threadMetaData.dataSource,
        timePerPx: session.domain.timePerPx,
        isFilterPythonFunction,
        isHideFlagEvents: session.areFlagEventsHidden,
    };
};

function isSameUnit(selectedMeta?: SelectedDataType, currentMeta?: ThreadMetaData): boolean {
    if (!selectedMeta || !currentMeta) {
        return false;
    }

    return isSameThreadId(selectedMeta.threadId, currentMeta) &&
        selectedMeta.processId === currentMeta.processId &&
        selectedMeta.cardId === currentMeta.cardId &&
        selectedMeta.metaType === currentMeta.metaType;
}

/**
 * 获取连线算子的关联算子
 * @param session
 * @param flow
 * @param referFlow
 */
export function handleLinkLinesMap(session: Session, flow: FlowEvent, referFlow: { rankId: string; dbPath: string },
    preserveFlowCategory = false): void {
    const normalizedFlow = normalizeFlowEventSource(flow, referFlow, true);
    flow.from = normalizedFlow.from;
    flow.to = normalizedFlow.to;
    const setLinkLinesMap = (lineType: 'from' | 'to'): void => {
        const mKey = getFlowPointIdentity(flow[lineType]);
        const mVal = (session.mapOfLinkLines.get(mKey) ?? { cat: flow.cat, from: [], to: [], current: flow[lineType] }) as MapValueOfLinkLines;
        const attr = lineType === 'from' ? 'to' : 'from';
        const targetKey = getFlowPointIdentity(flow[attr]);
        // 仅 DB Graph 混合响应按边保存类别；JSON 和其他响应保持原端点去重及菜单语义。
        if (!mVal[attr].some(item => (!preserveFlowCategory || (item.flowCategory ?? mVal.cat) === flow.cat) &&
            getFlowPointIdentity(item) === targetKey)) {
            mVal[attr].push(preserveFlowCategory ? { ...flow[attr], flowCategory: flow.cat } : flow[attr]);
            session.mapOfLinkLines.set(mKey, mVal);
        }
    };
    setLinkLinesMap('from');
    setLinkLinesMap('to');
}

interface FlowSourcePoint {
    rankId?: string;
    dbPath?: string;
    metaType?: string;
}

export function normalizeFlowEventSource<T extends { from: FlowSourcePoint; to: FlowSourcePoint }>(
    flow: T, referFlow: { rankId: string; dbPath?: string }, forceRankId = false,
): T {
    const normalizePoint = <P extends FlowSourcePoint>(point: P): P => ({
        ...point,
        rankId: forceRankId || point.rankId === undefined || point.rankId === '' ? referFlow.rankId : point.rankId,
        dbPath: point.dbPath === undefined || point.dbPath === '' ? referFlow.dbPath : point.dbPath,
    } as P);
    return {
        ...flow,
        from: normalizePoint(flow.from),
        to: normalizePoint(flow.to),
    } as T;
}

export function normalizeCategoryFlowEvent<T extends { from: FlowSourcePoint; to: FlowSourcePoint }>(
    flow: T, referFlow: { rankId: string; dbPath?: string }, isDbGraph = false,
): T {
    const normalized = normalizeFlowEventSource(flow, referFlow, true);
    // 全量接口不返回端点类型；只由明确的 DB Graph 查询上下文补充，不按 JSON 类别猜测。
    if (isDbGraph) {
        normalized.from.metaType = 'CANN_API';
    }
    return normalized;
}

export function buildSingleLinkLines(session: Session, categoryFlowEvents: FlowItem[],
    referFlow: { rankId: string; dbPath: string }): LinkLines {
    const newLines: LinkLines = {};
    // JSON 端点由 TEXT 路径标记，不能仅凭类别名称启用 DB 的关联展示规则。
    const preserveFlowCategory = categoryFlowEvents.some(group => group.cat === 'HostToDevice(Graph)' &&
        group.flows[0]?.cat === group.cat && group.flows[0]?.from.metaType === 'CANN_API');
    session.mapOfLinkLines.clear();
    for (const categoryFlowEvent of categoryFlowEvents) {
        const singleCatLinkLine: LinkLine = [];
        for (const flow of categoryFlowEvent.flows) {
            handleLinkLinesMap(session, flow, referFlow, preserveFlowCategory);
            singleCatLinkLine.push({
                category: flow.cat,
                cardId: referFlow.rankId,
                from: flow.from,
                to: flow.to,
            });
        }
        newLines[categoryFlowEvent.cat] = singleCatLinkLine;
    }
    return newLines;
}

const ThreadingStateChart: ChartDesc<ChartType> = chart({
    type: 'stackedBar',
    height: UnitHeight.UPPER,
    mapFunc: async (session: Session, metadata: unknown) => {
        const threadingMetadata = metadata as CounterMetaData;
        const timestampOffset = getTimeOffset(session, threadingMetadata);
        const requestParam = {
            rankId: threadingMetadata.cardId,
            dbPath: threadingMetadata.dbPath,
            pid: threadingMetadata.processId,
            threadName: threadingMetadata.threadName ?? '',
            threadId: threadingMetadata.threadId ?? '',
            metaType: threadingMetadata.metaType,
            metricGroup: threadingMetadata.metricGroup,
            startTime: Math.floor(Math.max(0, (session.domain?.startTimeAll ?? 0) + timestampOffset)),
            endTime: Math.ceil(Math.max(0, (session.endTimeAll ?? 0) + timestampOffset)),
            dataSource: threadingMetadata.dataSource,
            timePerPx: session.domain.timePerPx,
        };
        const requestKey = createCounterParam('unit/counter', requestParam);
        const data = await session.simpleCache.fetchRawCounterData(requestKey, requestParam);
        return mapThreadingCounterData(data as ThreadingCounterData[], timestampOffset,
            getThreadingBucketWidthNs(threadingMetadata.bucketWidthNs));
    },
    config: (session: Session, metadata: unknown) => ({
        radius: 0,
        yScaleType: 'linear',
        barWidth: getThreadingBucketWidthNs((metadata as CounterMetaData).bucketWidthNs),
        valueRange: [0, 100],
        palette: THREADING_STATE_COLORS,
        renderStyle: 'continuousArea',
    }),
    renderTooltip: (rawData) => {
        const data = rawData as ThreadingStackedBarData;
        return <ThreadingTooltip data={data}/>;
    },
});

const LlcCacheChart: ChartDesc<ChartType> = chart({
    type: 'stackedBar',
    height: UnitHeight.UPPER,
    mapFunc: async (session: Session, metadata: unknown) => {
        const llcMetadata = metadata as CounterMetaData;
        const timestampOffset = getTimeOffset(session, llcMetadata);
        const requestParam = {
            rankId: llcMetadata.cardId,
            dbPath: llcMetadata.dbPath,
            pid: llcMetadata.processId,
            threadName: llcMetadata.threadName ?? '',
            threadId: llcMetadata.threadId ?? '',
            metaType: llcMetadata.metaType,
            metricGroup: llcMetadata.metricGroup,
            startTime: Math.floor(Math.max(0, (session.domain?.startTimeAll ?? 0) + timestampOffset)),
            endTime: Math.ceil(Math.max(0, (session.endTimeAll ?? 0) + timestampOffset)),
            dataSource: llcMetadata.dataSource,
            timePerPx: session.domain.timePerPx,
        };
        const requestKey = createCounterParam('unit/counter', requestParam);
        const data = await session.simpleCache.fetchRawCounterData(requestKey, requestParam);
        return mapLlcCacheCounterData(
            data as LlcCacheCounterData[],
            timestampOffset,
            getLlcBucketWidthNs(llcMetadata.bucketWidthNs, DEFAULT_LLC_BUCKET_WIDTH_NS),
        );
    },
    config: (session: Session, metadata: unknown) => ({
        radius: 0,
        yScaleType: 'linear',
        barWidth: getLlcBucketWidthNs(
            (metadata as CounterMetaData).bucketWidthNs,
            DEFAULT_LLC_BUCKET_WIDTH_NS,
        ),
        barTimestampPosition: 'start',
        palette: LLC_CACHE_COLORS,
        autoScaleHeadroom: 1.05,
        renderStyle: 'bars',
    }),
    renderTooltip: (rawData) => <LlcCacheTooltip data={rawData as LlcCacheStackedBarData}/>,
});

export const ThreadingProcessUnit = unit<ProcessMetaData>({
    name: 'Process',
    pinType: 'copied',
    renderInfo: (session: Session, metadata: ProcessMetaData, thisUnit) => {
        return isPinned(thisUnit) && !isSonPinned(thisUnit)
            ? `${metadata.cardId}_${metadata.processName}`
            : metadata.processName;
    },
});

export const ThreadingThreadUnit = unit<ThreadMetaData>({
    name: 'Thread',
    pinType: 'copied',
    renderInfo: (session: Session, metadata: ThreadMetaData, thisUnit) => {
        return isPinned(thisUnit) && !isSonPinned(thisUnit)
            ? `${metadata.threadName}_${metadata.processName} (${metadata.processId})_${metadata.cardId}`
            : metadata.threadName;
    },
});

export const ThreadingStateUnit = unit<CounterMetaData>({
    name: 'Thread State',
    pinType: 'copied',
    collapsible: false,
    description: 'Active / Sync Wait / Preemption / Unknown',
    chart: ThreadingStateChart,
    renderInfo: () => 'Thread State',
});

export const ThreadingLlcCacheUnit = unit<CounterMetaData>({
    name: 'LLC Cache',
    pinType: 'copied',
    collapsible: false,
    description: 'LLC Hits / LLC Misses',
    chart: LlcCacheChart,
    renderInfo: () => 'LLC Cache',
});

// Virtual remounts may overlap with an earlier request for the same unit.
const latestTraceRequests = new WeakMap<InsightUnit, object>();

export const ThreadUnit = unit<ThreadMetaData>({
    name: 'Thread',
    pinType: 'copied',
    renderInfo: (session: Session, thread: ThreadMetaData, thisUnit: InsightUnit) => {
        const displayName = thread.sourceLabel === undefined || thread.sourceLabel === ''
            ? thread.threadName
            : `${thread.threadName} [${thread.sourceLabel}]`;
        return isPinned(thisUnit) && !isSonPinned(thisUnit)
            ? `${displayName}_${thread.processName} (${thread.processId})_${thread.cardId}`
            : displayName;
    },
    chart: chart({
        type: 'stackStatus',
        height: UnitHeight.COLL,
        mapFunc: async (session: Session, metaData: unknown, thisUnit?: InsightUnit, _theme?: Theme, request?: ChartRequestContext) => {
            if (thisUnit === undefined) { return []; }
            const threadMetaData = metaData as ThreadMetaData;
            const guarded = hasTextTraceSource(threadMetaData) || request !== undefined;
            const isCurrent = (): boolean => !guarded || request?.isCurrent() !== false;
            if (!isCurrent()) { return []; }
            // 查询泳道chart参数加上时间偏移
            const timestampOffset = getTimeOffset(session, threadMetaData);
            const requestParams = getThreadTracesRequestParams(session, threadMetaData, timestampOffset);
            const token = {};
            if (guarded) { latestTraceRequests.set(thisUnit, token); }
            const fetchTraces = (source: DataSource, params: Record<string, unknown>): Promise<any> => {
                // Parsing/recording results must never become stable cache entries.
                if ((isTextTrace(params) || (session.isFullDb && isNativeLane(params))) &&
                    session.phase === 'download' && !session.isParserLoading && !session.isPending &&
                    thisUnit.phase === 'download' && session.simpleCache?.fetchThreadTraces !== undefined) {
                    return session.simpleCache.fetchThreadTraces(source, params, session.isFullDb);
                }
                return window.request(source, { command: 'unit/threadTraces', params }, { silent: true });
            };
            try {
                thisUnit.isTraceLoading = true;
                const sources = threadMetaData.threadSourceList ?? [{
                    cardId: threadMetaData.cardId ?? '',
                    dbPath: threadMetaData.dbPath ?? '',
                    processId: threadMetaData.processId,
                    threadId: threadMetaData.threadId,
                    threadName: threadMetaData.threadName,
                    metaType: threadMetaData.metaType,
                }];
                const requests: any[] = await Promise.all(sources.map(async source => {
                    try {
                        if (threadMetaData.threadSourceList === undefined) {
                            return await fetchTraces(threadMetaData.dataSource, requestParams);
                        }
                        return await fetchTraces(
                            (source.dbPath === '' ? threadMetaData.dataSource : source.dbPath) as DataSource,
                            {
                                ...requestParams,
                                cardId: source.cardId,
                                dbPath: source.dbPath,
                                processId: source.processId,
                                threadId: source.threadId,
                                threadIdList: undefined,
                                metaType: source.metaType ?? threadMetaData.metaType,
                            },
                        );
                    } catch (error) {
                        logger('ThreadUnit', `Failed to load merged stream ${source.threadId} from ${source.dbPath}: ${String(error)}`, 'warn');
                        return undefined;
                    }
                })).finally(() => { if (!guarded) { thisUnit.isTraceLoading = false; } });
                if (!isCurrent()) { return []; }
                const validRequests = requests.map((request, index) => ({ request, index }))
                    .filter((item): item is { request: any; index: number } => item.request !== undefined);
                if (validRequests.length === 0) {
                    (thisUnit.chart as ChartDesc<'stackStatus'>).hiddenDepth = 0;
                    return [];
                }
                let { data: threadTraceList, maxDepth, currentMaxDepth, havePythonFunction } = validRequests[0].request;
                const overview = isNsysStreamOverview(threadMetaData.metaType);
                const projection = threadMetaData.metaType === NSYS_GPU_NVTX;
                // Events from different streams can overlap even when their source depths are identical.
                if (overview || threadMetaData.threadSourceList !== undefined) {
                    const sourceData = validRequests.flatMap(item => (item.request.data ?? []).flatMap((row: any[]) => row.map((data: any) => ({
                        ...data,
                        dbPath: sources[item.index].dbPath,
                        threadId: data.threadId || sources[item.index].threadId,
                        source: overview
                            ? {
                                processId: threadMetaData.processId,
                                threadId: projection ? threadMetaData.threadId : data.threadId,
                                metaType: projection ? NSYS_GPU_NVTX : 'TEXT',
                                depth: data.depth,
                            }
                            : undefined,
                    }))));
                    sourceData.sort((first: any, second: any) => {
                        if (first.startTime !== second.startTime) { return first.startTime - second.startTime; }
                        if (projection) { return first.depth - second.depth || second.duration - first.duration; }
                        return (first.duration ?? 0) - (second.duration ?? 0);
                    });
                    const depthEndTimes: number[] = [];
                    threadTraceList = [];
                    sourceData.forEach(data => {
                        // The sole stream has no separate row. Keep its physical depths for launch arrows
                        // even when a zoomed or sampled viewport omits events at shallower depths.
                        if (threadMetaData.nsysSourceThreadId) {
                            const depth = Math.min(data.depth, MAX_UNIT_DEPTH);
                            while (threadTraceList.length <= depth) { threadTraceList.push([]); }
                            threadTraceList[depth].push(data);
                            return;
                        }
                        const endTime = data.startTime + data.duration;
                        let depth = depthEndTimes.findIndex(end => end <= data.startTime);
                        if (depth === -1) {
                            depth = depthEndTimes.length;
                            threadTraceList.push([]);
                        }
                        depthEndTimes[depth] = endTime;
                        data.depth = depth;
                        threadTraceList[depth].push(data);
                    });
                    currentMaxDepth = overview ? Math.max(1, threadTraceList.length) : threadTraceList.length;
                    maxDepth = overview
                        ? Math.max(currentMaxDepth, maxDepth ?? 1)
                        : Math.min(MAX_UNIT_DEPTH, Math.max(currentMaxDepth, validRequests.reduce((total, item) => total + (item.request.maxDepth ?? 0), 0)));
                    havePythonFunction = validRequests.some(item => item.request.havePythonFunction);
                }

                // 画布高度渲染上限 50_000 像素左右，超过 MAX_UNIT_DEPTH 层时只绘制前 MAX_UNIT_DEPTH 层，并提示未显示的层数
                if (thisUnit) {
                    const activeMaxDepth = session.autoAdjustUnitHeight ? currentMaxDepth : maxDepth;
                    updateUnitData(thisUnit, Math.min(activeMaxDepth, MAX_UNIT_DEPTH), havePythonFunction);
                    (thisUnit.chart as ChartDesc<'stackStatus'>).hiddenDepth = Math.max(threadTraceList.length - MAX_UNIT_DEPTH, 0);
                }
                // 泳道chart返回数据减去时间偏移；数据按深度分行，前 MAX_UNIT_DEPTH 行即为可绘制的层
                return _.map(threadTraceList.slice(0, MAX_UNIT_DEPTH), (it) => _.map(it, (data) => {
                    let uintColor;
                    if (session.isSimulation) {
                        uintColor = colorPalette[hashToNumber(data.cname, colorPalette.length)];
                    } else {
                        uintColor = colorPalette[hashToNumber(data.name, colorPalette.length)];
                    }
                    return {
                        startTime: data.startTime - timestampOffset,
                        originalStartTime: data.startTime,
                        duration: data.duration,
                        name: data.name,
                        type: data.name,
                        color: uintColor,
                        depth: data.depth,
                        threadId: data.source?.threadId ?? getSelectedThreadId(threadMetaData, data.threadId),
                        source: data.source,
                        cardId: threadMetaData.cardId,
                        dbPath: threadMetaData.dbPath,
                        cname: data.cname,
                        id: data.id,
                    } as StackStatusData;
                }));
            } catch (e) {
                if (isCurrent()) {
                    (thisUnit.chart as ChartDesc<'stackStatus'>).hiddenDepth = 0;
                }
                return [];
            } finally {
                if (guarded && latestTraceRequests.get(thisUnit) === token) {
                    latestTraceRequests.delete(thisUnit);
                    thisUnit.isTraceLoading = false;
                }
            }
        },
        decorator: (session: Session, metaData: unknown) => {
            return {
                action: async (handle, xScale, yScale, theme): Promise<void> => {
                    const threadMetaData = metaData as ThreadMetaData;
                    drawSearchResultLayers(session.searchData, handle, xScale, yScale);
                    // Keep every jumpToUnitOperator target visible, including non-search panel jumps.
                    const foregroundTargetData = drawForegroundTargetLayer(
                        session.foregroundTarget, handle, threadMetaData, xScale, yScale,
                    );
                    const ctx = handle.context;
                    const selectedData = session.selectedData as unknown as SliceData;
                    const selectedUnitMetaData = session.selectedData;
                    if (ctx === null) {
                        return;
                    }

                    const check = selectedData !== undefined && isSameUnit(selectedUnitMetaData, threadMetaData);
                    ctx.strokeStyle = theme.textColorPrimary;
                    if (foregroundTargetData !== undefined) {
                        drawRectBorder(foregroundTargetData, session, xScale, yScale, ctx);
                    }
                    // 来自本泳道点击的数据，给数据描边+画线
                    const isSameForegroundRect = foregroundTargetData !== undefined &&
                        selectedData?.startTime === foregroundTargetData.startTime &&
                        selectedData.duration === foregroundTargetData.duration &&
                        selectedData.depth === foregroundTargetData.depth;
                    if (check && threadMetaData.metaType !== NSYS_GPU_NVTX && !isSameForegroundRect) {
                        drawRectBorder(selectedData, session, xScale, yScale, ctx);
                    }
                    const overviewSelection = threadMetaData.metaType === NSYS_ALL_STREAMS && selectedUnitMetaData?.metaType === 'TEXT';
                    const projectionSelection = threadMetaData.metaType === NSYS_GPU_NVTX && check;
                    if ((overviewSelection || projectionSelection) && selectedData?.id && !foregroundTargetData &&
                        selectedUnitMetaData?.cardId === threadMetaData.cardId && selectedUnitMetaData?.dbPath === threadMetaData.dbPath &&
                        selectedUnitMetaData?.processId === threadMetaData.processId) {
                        const projected = getVisibleSlice(handle, selectedData.id, selectedUnitMetaData?.threadId);
                        if (projected !== undefined) { drawRectBorder(projected, session, xScale, yScale, ctx); }
                    }
                    const benchMarkData = session.benchMarkData as SliceData | undefined;
                    if (benchMarkData === undefined) {
                        return;
                    }
                    const benchMarkMeta = session.benchMarkData as SliceMeta;
                    const benchCheck = benchMarkMeta.cardId === threadMetaData.cardId &&
                        (benchMarkMeta.dbPath === undefined || benchMarkMeta.dbPath === threadMetaData.dbPath) &&
                        benchMarkMeta.processId === threadMetaData.processId &&
                        matchesSliceLane(threadMetaData, benchMarkMeta);
                    if (benchCheck) {
                        const benchmark = threadMetaData.metaType === NSYS_GPU_NVTX ? getVisibleSlice(handle, benchMarkData.id, benchMarkMeta.threadId) : benchMarkData;
                        if (benchmark !== undefined) { drawRectBorder(benchmark, session, xScale, yScale, ctx); }
                    }
                    if (session.alignSliceData === undefined) {
                        return;
                    }
                    session.alignSliceData.forEach((item: SliceData) => {
                        drawSingleAlignSlice({ item, threadMetaData, session, xScale, yScale, ctx, handle });
                    });
                },
                triggers: [
                    session.selectedData,
                    session.selectedData?.duration,
                    session?.searchData,
                    session.foregroundTarget,
                    session.alignRender,
                ],
            };
        },
        onClick: async (data, session, metadata) => {
            if (data === undefined) { return; }
            const linkFlow = generateFlowParam(metadata as ThreadMetaData, data);
            linkFlow.isSimulation = session.isSimulation;
            const timestampOffset = getTimeOffset(session, metadata as ThreadMetaData);
            linkFlow.startTime = timestampOffset + (linkFlow.startTime as number);
            linkFlow.endTime = timestampOffset + (linkFlow.endTime as number);
            // Projected NVTX ranges describe multiple GPU activities and have no single launch flow.
            const categoryFlowEvents = (metadata as ThreadMetaData).metaType === NSYS_GPU_NVTX
                ? []
                : (await getUnitFlows(linkFlow as GetUnitFlowsParams)).unitAllFlows as FlowItem[] ?? [];
            const newLines = buildSingleLinkLines(session, categoryFlowEvents, {
                rankId: linkFlow.rankId as string,
                dbPath: linkFlow.dbPath as string,
            });
            runInAction(() => {
                session.drawLineMode = 'single';
                session.linkLines = {};
                session.singleLinkLine = newLines;
                session.renderTrigger = !session.renderTrigger;
            });
        },
        onHover: (data, session: Session): void => {
            runInAction(() => {
                session.sharedState.threadTrace = data;
            });
        },
        renderTooltip: (data) => new Map([
            ['Name', data.name],
            ['Duration', getDetailTimeDisplay(data.duration as number)],
        ]),
        config: {
            rowHeight: UnitHeight.STANDARD,
            isCollapse: true,
        },
    }),
    bottomPanelRender: (newSession: Session, metadata) => {
        return [
            {
                Detail: ({ session, height }): JSX.Element => <SelectedDataBottomPanel
                    session={session} height={height} detail={singleSliceDetail}>{EmptyJSXElement}</SelectedDataBottomPanel>,
            },
            {
                Detail: ({ session, height }): JSX.Element => <SelectSimpleTabularDetail
                    session={session} height={height} detail={slicesListDetail}></SelectSimpleTabularDetail>,
                More: (): JSX.Element => <SameOperatorsList session={newSession} metadata={metadata} updater={useSliceListMoreUpdater} />,
                moreWh: 320,
            },
        ];
    },
    collapseAction: (insightUnit) => {
        const chartDesc = (insightUnit.chart as ChartDesc<ChartType>);
        const config = (insightUnit.chart as ChartDesc<ChartType>).config;
        runInAction(() => {
            (config as any).isCollapse = !((config as any).isCollapse as boolean);
            const collapseHeight = UnitHeight.COLL;
            const expandedHeight = (config as any).maxDepth * (config as any).rowHeight;
            chartDesc.height = ((config as any).isCollapse as boolean) ? collapseHeight : expandedHeight;
        });
    },
});

const recoverHistory = (currentUnit: InsightUnit, threadTraceMaxDepth: number): void => {
    const currentChart = currentUnit.chart as ChartDesc<'stackStatus'>;
    const config = currentChart.config as StackStatusConfig;
    if (currentUnit.onceExpand !== undefined) {
        currentUnit.isExpanded = currentUnit.onceExpand;
        if (currentUnit.collapsible) {
            config.isCollapse = !currentUnit.onceExpand;
        }
        delete currentUnit.onceExpand;
        currentChart.height = config.isCollapse ? UnitHeight.COLL : threadTraceMaxDepth * config.rowHeight;
        config.maxDepth = threadTraceMaxDepth;
    }
};

const updateUnitData = (currentUnit: InsightUnit, threadTraceMaxDepth: number, havePythonFunction: boolean): void => {
    const currentChart = currentUnit.chart as ChartDesc<'stackStatus'>;
    const config = currentChart.config as StackStatusConfig;
    runInAction(() => {
        if (threadTraceMaxDepth) {
            // 根据该接口返回的最大深度重新渲染泳道高度
            if (threadTraceMaxDepth > 1 && !currentUnit.collapsible && !isNsysStreamOverview(currentUnit.metadata.metaType)) {
                currentUnit.collapsible = true;
                currentUnit.isExpanded = true;
            }
            // 恢复历史数据
            recoverHistory(currentUnit, threadTraceMaxDepth);
            if (threadTraceMaxDepth !== config.maxDepth) {
                currentChart.height = config.isCollapse ? UnitHeight.COLL : threadTraceMaxDepth * config.rowHeight;
                config.maxDepth = threadTraceMaxDepth;
            }
            currentUnit.havePythonFunction = havePythonFunction;
        }
    });
};

export function isSearchMatched(searchData: SearchData, item: { name?: string | null }): boolean {
    const { content, isMatchCase, isMatchExact } = searchData;
    if (typeof content !== 'string' || content === '' || typeof item.name !== 'string') {
        return false;
    }
    const itemName = isMatchCase ? item.name : item.name.toLocaleLowerCase();
    const searchContent = isMatchCase ? content : content.toLocaleLowerCase();
    return isMatchExact ? itemName === searchContent : itemName.includes(searchContent);
}

export function isForegroundTargetSlice(item: StackStatusData,
    target: ForegroundTarget | null | undefined): boolean {
    if (target === undefined || target === null || typeof target.tid !== 'string' || target.tid === '' ||
        item.threadId !== target.tid) {
        return false;
    }
    if (target.id !== undefined && target.id !== '') {
        return item.id === target.id;
    }
    if (!Number.isFinite(target.startTime) || !Number.isFinite(target.depth) || !Number.isFinite(target.duration) ||
        typeof target.name !== 'string') {
        return false;
    }
    return item.originalStartTime === target.startTime &&
        item.depth === target.depth &&
        item.duration === target.duration &&
        item.name === target.name;
}

function isForegroundTargetInUnit(target: ForegroundTarget, threadMetaData: ThreadMetaData): boolean {
    if (typeof target.rankId !== 'string' || typeof target.dbPath !== 'string' ||
        typeof target.pid !== 'string' || typeof target.tid !== 'string' || target.tid === '') {
        return false;
    }
    const isSameDbPath = target.dbPath === '' || target.dbPath === threadMetaData.dbPath;
    const isSameMetaType = target.metaType === undefined || target.metaType === '' || target.metaType === threadMetaData.metaType;
    return target.rankId === threadMetaData.cardId &&
        target.pid === threadMetaData.processId &&
        isSameDbPath &&
        ((isSameMetaType && isSameThreadId(target.tid, threadMetaData)) || matchesNsysSource(threadMetaData, target.tid, target.metaType));
}

export function drawSearchResultLayers(searchData: SearchData | undefined, handle: ChartHandle<'stackStatus'>,
    xScale: Scale, yScale: Scale): void {
    if (searchData === undefined || typeof searchData.content !== 'string' || searchData.content === '') {
        return;
    }

    const maskedData = handle.findAll(item => !isSearchMatched(searchData, item)).map(row => row.map(item => ({
        ...item,
        color: 'transparentMask' as const,
    })));
    handle.draw(maskedData, xScale, yScale);

    const matchedData = handle.findAll(item => isSearchMatched(searchData, item));
    handle.draw(matchedData, xScale, yScale);
}

export function drawForegroundTargetLayer(target: ForegroundTarget | null | undefined,
    handle: ChartHandle<'stackStatus'>, threadMetaData: ThreadMetaData,
    xScale: Scale, yScale: Scale): StackStatusData | undefined {
    if (target === undefined || target === null || !isForegroundTargetInUnit(target, threadMetaData)) {
        return undefined;
    }
    const targetData = handle.findAll(item => isForegroundTargetSlice(item, target));
    const targetItem = targetData.find(row => row.length > 0)?.[0];
    if (targetItem !== undefined) {
        handle.draw(targetData, xScale, yScale);
    }
    return targetItem;
}

function isCounterOnlyUnit(unit: InsightUnit): boolean {
    if (unit.name === 'Counter') {
        return true;
    }
    const children = unit.children;
    return children !== undefined && children.length > 0 && children.every(isCounterOnlyUnit);
}

async function createSummaryChart<T extends ProcessMetaData | LabelMetaData>(
    metaData: T,
    session: Session,
    unitType: string,
    unit?: InsightUnit,
): Promise<StatusData[]> {
    const timestampOffset = getTimeOffset(session, metaData);

    const requestParam = {
        cardId: metaData.cardId,
        dbPath: metaData.dbPath,
        processId: metaData.processId,
        metaType: metaData.metaType,
        unitType,
        startTime: Math.floor(Math.max(0, (session.domain?.startTimeAll ?? 0) + timestampOffset)),
        endTime: Math.ceil(Math.max(0, (session.endTimeAll ?? 0) + timestampOffset)),
        dataSource: metaData.dataSource,
        timePerPx: session.domain.timePerPx,
    };

    const requestKey = createStatusParam('unit/threadTracesSummary', requestParam);
    try {
        // 仅包含 Counter 的层级不支持缩略图，跳过无效请求
        if (unit !== undefined && isCounterOnlyUnit(unit)) {
            return [];
        }
        if (unit !== undefined) {
            runInAction(() => { unit.isSummaryLoading = true; });
        }
        const hardwareDbPaths = metaData.metaType === 'Ascend Hardware' ? getHardwareSummaryDbPaths(unit) : [];
        if (hardwareDbPaths.length > 1) {
            const sourceData = await Promise.all(hardwareDbPaths.map(async dbPath => {
                const sourceParam = { ...requestParam, dbPath };
                const sourceKey = createStatusParam('unit/threadTracesSummary', sourceParam);
                try {
                    const result = await session.simpleCache.tryFetchFromCache(
                        'unit/threadTracesSummary', sourceKey, sourceParam,
                    );
                    return convertSummaryProcessData(result?.data as ProcessData[] | undefined, timestampOffset);
                } catch (e) {
                    return [];
                }
            }));
            return mergeSummaryStatusData(sourceData.flat());
        }
        const request: any = await session.simpleCache.tryFetchFromCache('unit/threadTracesSummary', requestKey, requestParam);
        const resProcess = (result: any): StatusData[] => {
            if (result === undefined) {
                return [];
            }
            const threadTraceList = result.data as ProcessData[];
            const res: StatusData[] = [];
            // 泳道chart返回数据减去时间偏移
            threadTraceList.forEach((data) => {
                res.push({
                    startTime: data.startTime - timestampOffset,
                    duration: data.duration,
                    name: '',
                    type: '',
                });
            });
            return res;
        };

        if (requestParam.processId === 'OVERLAP_ANALYSIS' && request === undefined) {
            return new Promise((resolve) => {
                connector.addListener('updateAnalysisData', async (e) => {
                    if (e?.data?.body?.data?.dbId !== requestParam.dbPath) {
                        return;
                    }
                    const result = await session.simpleCache.tryFetchFromCache('unit/threadTracesSummary', requestKey, { ...requestParam });
                    return resolve(resProcess(result));
                });
            });
        }

        return resProcess(request);
    } catch (e) {
        return [];
    } finally {
        if (unit !== undefined) {
            runInAction(() => { unit.isSummaryLoading = false; });
        }
    }
}

const ProcessSummaryChart = chart({
    type: 'status',
    mapFunc: async (session: Session, metaData: unknown, unit: InsightUnit | undefined) => {
        return await createSummaryChart(metaData as ProcessMetaData, session, 'process', unit);
    },
    config: {
        rowHeight: UnitHeight.STANDARD,
    },
    height: UnitHeight.UPPER,
});

const LabelSummaryChart = chart({
    type: 'status',
    mapFunc: async (session: Session, metaData: unknown, unit: InsightUnit | undefined) => {
        return await createSummaryChart(metaData as LabelMetaData, session, 'label', unit);
    },
    config: {
        rowHeight: UnitHeight.STANDARD,
    },
    height: UnitHeight.UPPER,
});

export const ProcessUnit = unit<ProcessMetaData>({
    name: 'Process',
    tag: (session: Session, metadata: { label?: string }) => metadata.label === undefined ? '' : `${metadata.label}`,
    pinType: 'copied',
    chart: ProcessSummaryChart,
    renderInfo: (session: Session, metadata: ProcessMetaData, thisUnit) => {
        return isPinned(thisUnit) && !isSonPinned(thisUnit) ? `${metadata.cardId}_${metadata.processName}` : `${metadata.processName}`;
    },
});

export const LabelUnit = unit<LabelMetaData>({
    name: 'Label',
    tag: (session: Session, metadata: { label?: string }) => metadata.label === undefined ? '' : `${metadata.label}`,
    pinType: 'copied',
    chart: LabelSummaryChart,
    renderInfo: (session: Session, metadata: LabelMetaData, thisUnit) => {
        return isPinned(thisUnit) && !isSonPinned(thisUnit) ? `${metadata.cardId}_${metadata.processName}` : `${metadata.processName}`;
    },
});

export const CardUnit = unit<CardMetaData>({
    name: 'Card',
    configBar: cardOffsetConfig,
    pinType: 'copied',
    renderInfo: (session: Session, metadata: CardMetaData, thisUnit) =>
        <span style={{ marginLeft: 6 }}>
            {isGpuCard(thisUnit) && 'GPU · '}
            {(session.isMultiCluster && metadata.cluster !== undefined ? `${metadata.cluster} ` : '') + metadata.cardName}
        </span>,
    spreadUnits: on(
        'create',
        async (self): Promise<void> => {
        }),
});

export const ROOT_UNIT = unit<HostMetaData>({
    name: 'Root',
    pinType: 'copied',
    renderInfo: (session: Session, metadata: { host: string }) => metadata.host,
});

export const CounterUnit = unit<CounterMetaData>({
    name: 'Counter',
    pinType: 'copied',
    collapsible: false,
    renderInfo: (session: Session, metadata, thisUnit) => {
        const displayName = getCounterLaneDisplayName(metadata);
        if (!isPinned(thisUnit) || isSonPinned(thisUnit)) {
            return displayName;
        }
        const parentMetaData = thisUnit.parent?.metadata as { processName?: string; threadName?: string } | undefined;
        const parentName = parentMetaData?.processName ?? parentMetaData?.threadName ?? metadata.processName ?? metadata.processId;
        return [metadata.cardId, parentName, displayName].filter(Boolean).join('_');
    },
    chart: chart({
        type: 'filledLine',
        height: UnitHeight.SUPER_UPPER,
        mapFunc: async (session: Session, metadata) => {
            const countMetaData = metadata as CounterMetaData;
            const timestampOffset = getTimeOffset(session, countMetaData);
            // 查询泳道chart参数加上时间偏移
            const requestParam = {
                rankId: countMetaData.cardId,
                dbPath: countMetaData.dbPath,
                pid: countMetaData.processId,
                threadName: countMetaData.threadName,
                threadId: countMetaData.threadId,
                metaType: countMetaData.metaType,
                startTime: Math.floor(Math.max(0, (session.domain?.startTimeAll ?? 0) + timestampOffset)),
                endTime: Math.ceil(Math.max(0, (session.endTimeAll ?? 0) + timestampOffset)),
                dataSource: countMetaData.dataSource,
                timePerPx: session.domain.timePerPx,
            };
            const requestKey = createCounterParam('unit/counter', requestParam);
            const request = await session.simpleCache.tryFetchFromCache('unit/counter', requestKey, requestParam, metadata);
            const res = request?.data as number[][];
            return res.map(([timestamp, ...rest]) => [timestamp - timestampOffset, ...rest]);
        },
        config: (session: Session, metadata) => {
            const palette: Array<keyof Theme['colorPalette']> = [];
            const countMetaData = metadata as CounterMetaData;
            countMetaData.dataType.forEach((item, index): void => {
                const colorIndex = hashToNumber(`${item}${countMetaData.threadName}`, colorPalette.length);
                const color = colorPalette[colorIndex];
                if (color === palette[index - 1]) {
                    // 相邻色值不能相同，否则堆叠图无法区分数据
                    palette.push(colorPalette[(colorIndex + 1) % colorPalette.length]);
                } else {
                    palette.push(color);
                }
            });
            return {
                palette,
                valueRange: countMetaData.maxValue ? [0, countMetaData.maxValue] : undefined,
                seriesMode: getCounterSeriesMode(countMetaData),
                legend: getCounterLegend(countMetaData),
            };
        },
        renderTooltip: (data, metadata) => {
            const tooltipMap = new Map();
            (metadata as CounterMetaData).dataType.forEach((item, index) => {
                tooltipMap.set(item, `${data[index + 1]}`);
            });
            return tooltipMap;
        },
    }),
});

const useColumns = (): any => {
    const { t } = useTranslation('timeline', { keyPrefix: 'sliceList' });
    return [
        { title: t('Index'), dataIndex: 'index', ellipsis: true, width: 60 },
        { title: t('Start Time'), dataIndex: 'startTime', ...getDefaultColumData('time') },
        {
            title: t('Duration(ms)'),
            dataIndex: 'duration',
            ...getDefaultColumData('duration'),
            render: (text: number): string => {
                return (text / 1e6).toFixed(6);
            },
        },
    ];
};

export type SameOperatorsUpdaterType = (session: Session, metadata: unknown) => ({
    page: PageType;
    setPage: (args: PageType) => void;
    sorter: SorterResult<OpData>;
    setSorter: React.Dispatch<React.SetStateAction<SorterResult<OpData>>>;
    slice: any;
    defaultPage: PageType;
    defaultSorter: SorterResult<OpData>;
});

const useSliceListMoreUpdater: SameOperatorsUpdaterType = (session) => {
    const defaultPage = { current: 1, pageSize: 10, total: 0 };
    const defaultSorter: SorterResult<OpData> = { field: 'duration', order: 'descend' };
    const [page, setPage] = useState(defaultPage);
    const [sorter, setSorter] = useState(defaultSorter);
    const slice = useMemo(() => session.selectedMultiSlice === '' ? undefined : safeJSONParse(session.selectedMultiSlice), [session.selectedMultiSlice]);
    return { page, setPage, sorter, setSorter, slice, defaultPage, defaultSorter };
};

const getOperatorRowKey = ({ pid, tid, id }: OpData): string => JSON.stringify([pid, tid, id]);

export const SameOperatorsList = observer(({ session, metadata, updater }: { session: Session; metadata: unknown; updater: SameOperatorsUpdaterType }) => {
    const { page, setPage, sorter, setSorter, slice, defaultPage, defaultSorter } = updater(session, metadata);
    const [selectedRowKey, setSelectedRowKey] = useState('');
    const [dataSource, setDataSource] = useState<OpData[]>([]);
    const [loading, setLoading] = useState(false);

    const loadData = React.useCallback(_.debounce(async (slice: any, page: PageType, sorter: SorterResult<OpData>): Promise<void> => {
        setLoading(true);
        if (slice === undefined || slice.name === 'Totals') {
            setDataSource([]);
            setPage(defaultPage);
            setLoading(false);
            return;
        }
        const orderBy = sorter.field === 'startTime' ? 'timestamp' : sorter.field;
        const { searchOfSlice, rangeOfLevels } = session.sliceSelection;
        const paramsOfDepth = searchOfSlice ? { startDepth: rangeOfLevels[0].toString(), endDepth: rangeOfLevels[1].toString() } : {};
        const params = { ...slice, ...sorter, ...page, ...paramsOfDepth, orderBy };
        try {
            const res = await queryAllSameOperatorsDuration(params);
            const { currentPage, pageSize, sameOperatorsDetails } = res;
            const data = sameOperatorsDetails as OpData[];
            data.forEach(item => {
                const fallbackMetadata = metadata as ThreadMetaData;
                const sourceUnit = findOperatorUnit(session.selectedUnits, {
                    cardId: slice.rankId ?? fallbackMetadata.cardId ?? '',
                    pid: item.pid,
                    tid: item.tid,
                    metaType: item.metaType,
                });
                const timestampoffset = getTimeOffset(session, (sourceUnit?.metadata ?? fallbackMetadata) as ThreadMetaData);
                item.startTime = getDetailTimeDisplay(item.timestamp - timestampoffset);
            });
            setDataSource((data).map((item, index) => ({ ...item, index: ((currentPage - 1) * pageSize) + index + 1 })));
            setPage({ total: slice.count, current: currentPage, pageSize });
        } finally {
            setLoading(false);
        }
    }, 100), []);

    useEffect(() => {
        setDataSource([]);
        setPage(defaultPage);
        setSorter(defaultSorter);
    }, [slice]);

    useEffect(() => {
        loadData(slice, page, sorter);
    }, [slice, sorter.field, sorter.order, page.current, page.pageSize]);

    return <div style={{ height: '100%', overflow: 'auto', padding: '5px 5px 15px 5px' }}>
        <ResizeTable<OpData>
            rowKey={getOperatorRowKey}
            onChange={(pagination, filters, newSorter, extra): void => {
                if (extra.action === 'sort') {
                    setSorter(newSorter as SorterResult<OpData>);
                }
            }}
            pagination={getPageData(page, setPage)}
            dataSource={dataSource}
            columns={useColumns()}
            size="small"
            loading = {loading}
            onRow={(record: OpData): {onClick: () => void} => {
                return {
                    onClick: (): void => {
                        const fallbackMetadata = metadata as ThreadMetaData;
                        const sourceUnit = findOperatorUnit(session.selectedUnits, {
                            cardId: slice?.rankId ?? fallbackMetadata.cardId ?? '',
                            pid: record.pid,
                            tid: record.tid,
                            metaType: record.metaType,
                        });
                        const sourceMetadata = sourceUnit?.metadata as ThreadMetaData | undefined;
                        jumpToUnitOperator({
                            ...record,
                            name: slice?.name,
                            cardId: sourceMetadata?.cardId ?? slice?.rankId ?? fallbackMetadata.cardId ?? '',
                            dbPath: sourceMetadata?.dbPath ?? slice?.dbPath ?? fallbackMetadata.dbPath,
                            metaType: sourceMetadata?.metaType ?? record.metaType,
                        });
                        setSelectedRowKey(getOperatorRowKey(record));
                    },
                };
            }}
            rowClassName={(record: OpData): string => {
                return getOperatorRowKey(record) === selectedRowKey ? 'selected-row' : 'click-able';
            }}
        />
    </div>;
});

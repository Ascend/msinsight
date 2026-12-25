/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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

import { message } from 'antd';
import type { ChartHandle, Scale, StackStatusConfig, StackStatusData } from '../../../entity/chart';
import { getFlowPointIdentity, type LabelMetaData, type ThreadMetaData } from '../../../entity/data';
import type { ChartDesc, InsightUnit, SingleDataDesc } from '../../../entity/insight';
import type { ReactElement } from 'react';
import type { Theme } from '@emotion/react';
import { Session, type ForegroundTarget, type SearchData, type SelectedDataType } from '../../../entity/session';
import { actionAlignToBenchmarkLeft, actionAlignToBenchmarkRight, actionSetBenchmarkSlice } from '../../../actions/actionSetBenchmarkSlice';
import { actionAlignByOperatorLeft, actionAlignByOperatorRight } from '../../../actions/actionAlignByOperator';
import { queryTimelineOffset } from '../../../api/request';
import type { OffsetSide } from '../offset';
import { renderRadiusBorder } from '../../../components/details/utils';
import { actionJumpToLinkSlice } from '../../../actions/actionJumpToLinkSlice';
import jumpToUnitOperator from '../../../utils/jumpToUnitOperator';
import type { ThreadTraceResponse } from '../../../cache/threadTraceCache';
import {
    drawForegroundTargetLayer,
    drawSearchResultLayers,
    buildSingleLinkLines,
    handleLinkLinesMap,
    isForegroundTargetSlice,
    isSearchMatched,
    LabelUnit,
    normalizeCategoryFlowEvent,
    normalizeFlowEventSource,
    ThreadUnit,
} from '../AscendUnit';

jest.mock('@insight/lib/resize', () => ({
    ResizeTable: (): null => null,
    fetchColumnFilterProps: (): Record<string, never> => ({}),
}), { virtual: true });
jest.mock('@insight/lib', () => ({
    DragDirection: {},
    useDraggableContainer: jest.fn(),
}), { virtual: true });
jest.mock('../../../components/SelectedDataBottomPanel', () => ({
    SelectedDataBottomPanel: (): null => null,
}));
jest.mock('../../../components/details/SelectSimpleDetail', () => ({
    SelectSimpleTabularDetail: (): null => null,
}));
jest.mock('../../../components/details/utils', () => ({ renderRadiusBorder: jest.fn() }));
jest.mock('../../../components/ChartContainer/unitPin', () => ({
    isPinned: (): boolean => false,
    isSonPinned: (): boolean => false,
}));
jest.mock('../../../components/detailViews/Common', () => ({
    getDefaultColumData: (): Record<string, never> => ({}),
    getPageData: (): Record<string, never> => ({}),
    PageType: {},
}));
jest.mock('../details', () => ({
    generateFlowParam: (): Record<string, never> => ({}),
    slicesListDetail: {},
}));
jest.mock('../unitFunc', () => ({
    createCounterParam: (): string => '',
    createStatusParam: (): string => '',
}));
jest.mock('../config/offsetConfig', () => ({ cardOffsetConfig: jest.fn() }));
jest.mock('../../../utils/jumpToUnitOperator', () => jest.fn());
jest.mock('../../../components/ContextMenu', () => ({ CONTEXT_MENU_SEPARATOR: 'separator' }));
jest.mock('../../../utils/operatorUnit', () => ({ findOperatorUnit: jest.fn() }));
jest.mock('../../../api/request', () => ({
    getUnitFlows: jest.fn(),
    queryAllSameOperatorsDuration: jest.fn(),
    queryTimelineOffset: jest.fn(),
}));
jest.mock('../../../connection', () => ({
    __esModule: true,
    default: { addListener: jest.fn() },
}));
jest.mock('../counterUnit', () => ({ getCounterLaneDisplayName: jest.fn() }));

const createStackStatusData = (overrides: Partial<StackStatusData> = {}): StackStatusData => ({
    id: 'slice',
    startTime: 0,
    originalStartTime: 100,
    duration: 20,
    name: 'operator',
    type: 'operator',
    color: 'deepBlue',
    depth: 0,
    cname: '',
    threadId: '2',
    ...overrides,
});

describe('AscendUnit link line identity', () => {
    const createFlow = (): Parameters<typeof handleLinkLinesMap>[1] => ({
        cat: 'HostToDevice',
        id: 'flow',
        title: 'flow',
        from: { depth: 0, duration: 1, id: 'from', name: 'from', pid: '10', tid: '20', timestamp: 100, rankId: '', metaType: 'PROCESS' },
        to: { depth: 1, duration: 1, id: 'to', name: 'to', pid: '30', tid: '40', timestamp: 200, rankId: '', metaType: 'Ascend Hardware' },
    });

    it('keeps equal flow endpoints from different databases separate', () => {
        const session = { mapOfLinkLines: new Map() } as unknown as import('../../../entity/session').Session;

        handleLinkLinesMap(session, createFlow(), { rankId: 'rank0', dbPath: 'thread-1.db' });
        handleLinkLinesMap(session, createFlow(), { rankId: 'rank0', dbPath: 'thread-2.db' });

        expect(session.mapOfLinkLines.size).toBe(4);
        expect(Array.from(session.mapOfLinkLines.values()).every(value => value.current.dbPath !== undefined)).toBe(true);
    });

    it('maps backend endpoint ranks to the clicked frontend card identity', () => {
        const session = { mapOfLinkLines: new Map() } as unknown as import('../../../entity/session').Session;
        const flow = createFlow();
        flow.from.rankId = 'device-0';
        flow.to.rankId = 'device-0';

        handleLinkLinesMap(session, flow, { rankId: 'merged-card', dbPath: 'thread-1.db' });

        expect(flow.from.rankId).toBe('merged-card');
        expect(flow.to.rankId).toBe('merged-card');
    });

    it('fills missing TEXT flow endpoint sources without overwriting explicit sources', () => {
        const flow = createFlow();
        flow.from.rankId = '';
        flow.from.dbPath = undefined;
        flow.to.rankId = 'remote-card';
        flow.to.dbPath = 'remote.db';

        const result = normalizeFlowEventSource(flow, {
            rankId: 'rank0',
            dbPath: 'profile.text',
        });

        expect(result).toMatchObject({
            from: { rankId: 'rank0', dbPath: 'profile.text' },
            to: { rankId: 'remote-card', dbPath: 'remote.db' },
        });
    });

    it('fills empty endpoint database paths from the request source', () => {
        const flow = createFlow();
        flow.from.dbPath = '';
        flow.to.dbPath = '';

        const result = normalizeFlowEventSource(flow, {
            rankId: 'rank0',
            dbPath: 'trace.db',
        });

        expect(result.from.dbPath).toBe('trace.db');
        expect(result.to.dbPath).toBe('trace.db');
    });

    it('maps category endpoint ranks to the requested frontend card identity', () => {
        const flow = createFlow();
        flow.from.rankId = 'backend-file-id';
        flow.to.rankId = 'backend-file-id';

        const result = normalizeCategoryFlowEvent(flow, {
            rankId: 'host0 0',
            dbPath: 'trace.db',
        });

        expect(result.from.rankId).toBe('host0 0');
        expect(result.to.rankId).toBe('host0 0');
        expect(result.from.dbPath).toBe('trace.db');
        expect(result.to.dbPath).toBe('trace.db');
    });

    it('rebuilds the bidirectional link index from refreshed single-flow data', () => {
        const session = { mapOfLinkLines: new Map([['stale', {}]]) } as unknown as Session;
        const flow = createFlow();

        buildSingleLinkLines(session, [{ cat: flow.cat, flows: [flow] }], {
            rankId: 'rank0',
            dbPath: 'profile.text',
        });

        expect(session.mapOfLinkLines.has('stale')).toBe(false);
        expect(session.mapOfLinkLines.size).toBe(2);
        expect(Array.from(session.mapOfLinkLines.values()).every(value => value.current.dbPath === 'profile.text')).toBe(true);
    });

    it.each([false, true])('keeps mixed response menu categories in both directions (Graph first: %s)', graphFirst => {
        const base = createFlow();
        const cann = { ...base.from, name: 'aclmdlRIExecuteAsync', tid: '20000', metaType: 'CANN_API' };
        const hardware = { ...base.to, name: 'MODEL_EXECUTE', tid: '46' };
        const python = { ...cann, id: 'python', name: 'aten::add', tid: 'pytorch', timestamp: 90, metaType: 'PYTORCH_API' };
        const communication = { ...hardware, id: 'comm', name: 'hcom', pid: 'HCCL', tid: 'group', timestamp: 250, metaType: 'HCCL' };
        const relation = (cat: string, from: typeof cann, to: typeof hardware): ReturnType<typeof createFlow> => ({ ...base, cat, from, to });
        const graph = relation('HostToDevice(Graph)', cann, hardware);
        const cannComm = relation('HostToDevice', cann, communication);
        const pythonHardware = relation('async_npu', python, hardware);
        const pythonComm = relation('async_npu', python, communication);
        const legacy = [{ cat: 'HostToDevice', flows: [cannComm] }, { cat: 'async_npu', flows: [pythonHardware, pythonComm] }];
        const graphGroup = { cat: graph.cat, flows: [graph] };
        const session = { mapOfLinkLines: new Map() } as unknown as Session;
        const source = { rankId: 'rank0', dbPath: 'mixed.db' };
        const lines = buildSingleLinkLines(session, graphFirst ? [graphGroup, ...legacy] : [...legacy, graphGroup], source);
        expect(lines.HostToDevice).toHaveLength(1);
        expect(lines.async_npu).toHaveLength(2);
        expect(lines['HostToDevice(Graph)']).toHaveLength(1);

        for (const flow of [cannComm, pythonHardware, pythonComm, graph]) {
            for (const [selected, target] of [[flow.from, flow.to], [flow.to, flow.from]]) {
                session.selectedData = {
                    ...selected, startTime: selected.timestamp, cardId: selected.rankId, processId: selected.pid, threadId: selected.tid,
                } as SelectedDataType;
                const expectedLabel = `${target.name}(${flow.cat})`;
                const matches = actionJumpToLinkSlice.subMenus?.(session).filter(item =>
                    typeof item === 'object' && item.label === expectedLabel) ?? [];
                expect(matches).toHaveLength(1);
                const menu = matches[0];
                if (typeof menu === 'object') {
                    menu.perform?.(session);
                }
                expect(jumpToUnitOperator).toHaveBeenLastCalledWith({ ...target, cardId: target.rankId });
            }
        }
        expect(graph.from).not.toHaveProperty('flowCategory');
        expect(graph.to).not.toHaveProperty('flowCategory');
    });

    it('deduplicates endpoint pairs within a category without merging distinct categories', () => {
        const session = { mapOfLinkLines: new Map() } as unknown as Session;
        const ordinary = createFlow();
        const graph = { ...createFlow(), cat: 'HostToDevice(Graph)' };
        graph.from.metaType = 'CANN_API';
        const source = { rankId: 'rank0', dbPath: 'mixed.db' };
        buildSingleLinkLines(session, [{ cat: ordinary.cat, flows: [ordinary] }, { cat: graph.cat, flows: [graph] }], source);
        handleLinkLinesMap(session, graph, source, true);
        expect(session.mapOfLinkLines.get(getFlowPointIdentity(graph.from))?.to).toHaveLength(2);
        expect(session.mapOfLinkLines.get(getFlowPointIdentity(graph.to))?.from).toHaveLength(2);
    });

    it.each([false, true])('marks category source only for an explicit DB Graph query (%s)', isDbGraph => {
        const flow = createFlow();
        flow.cat = 'HostToDevice(Graph)';
        flow.from.metaType = 'TEXT';
        const result = normalizeCategoryFlowEvent(flow, { rankId: 'rank0', dbPath: 'source.db' }, isDbGraph);
        expect(result.from.metaType).toBe(isDbGraph ? 'CANN_API' : 'TEXT');
        expect(result.to.metaType).toBe(flow.to.metaType);
        expect(flow.from.metaType).toBe('TEXT');
        expect(result.cat).toBe(flow.cat);
    });

    it.each(['ModelExecute', 'MODEL_EXECUTE', 'Model Execute', 'HostToDevice(Graph)'])(
        'keeps JSON category %s, endpoint deduplication and menu semantics unchanged', category => {
            const ordinary = createFlow();
            ordinary.from.metaType = 'TEXT';
            ordinary.to.metaType = 'TEXT';
            const graph = { ...ordinary, cat: category, from: { ...ordinary.from }, to: { ...ordinary.to } };
            const session = { mapOfLinkLines: new Map() } as unknown as Session;
            const lines = buildSingleLinkLines(session, [
                { cat: ordinary.cat, flows: [ordinary] }, { cat: category, flows: [graph] },
            ], { rankId: 'rank0', dbPath: 'profile.json' });

            expect(Object.keys(lines)).toEqual([ordinary.cat, category]);
            expect(lines[category]).toHaveLength(1);
            expect(lines[category]?.[0].from).toBe(graph.from);
            expect(lines[category]?.[0].to).toBe(graph.to);
            // 与 master 一致：共享端点仅按端点去重，菜单仍使用首次关联类别。
            for (const [selected, target, direction] of [
                [ordinary.from, ordinary.to, 'to'], [ordinary.to, ordinary.from, 'from'],
            ] as const) {
                const value = session.mapOfLinkLines.get(getFlowPointIdentity(selected));
                expect(value?.[direction]).toEqual([target]);
                expect(value?.[direction][0]).not.toHaveProperty('flowCategory');
                session.selectedData = {
                    ...selected, startTime: selected.timestamp, cardId: selected.rankId, processId: selected.pid, threadId: selected.tid,
                } as SelectedDataType;
                const menus = actionJumpToLinkSlice.subMenus?.(session) ?? [];
                expect(menus.filter(item => typeof item === 'object' && item.label === `${target.name}(${ordinary.cat})`)).toHaveLength(1);
            }
            expect(graph.cat).toBe(category);
        });
});

const createForegroundTarget = (overrides: Partial<ForegroundTarget> = {}): ForegroundTarget => ({
    rankId: '0',
    dbPath: 'trace.db',
    pid: '3513236896',
    tid: '2',
    id: 'target',
    name: 'TargetOperator',
    startTime: 100,
    duration: 20,
    depth: 0,
    metaType: 'Ascend Hardware',
    ...overrides,
});

const MERGED_METADATA = {
    cardId: '0',
    dbPath: 'trace.db',
    processId: '3513236896',
    metaType: 'Ascend Hardware',
    threadId: '',
    threadIdList: ['2', '8'],
    threadName: 'Stream Merged (2, 8)',
    groupNameValue: '',
    rankList: [],
} as unknown as ThreadMetaData;

describe('AscendUnit search and foreground drawing', () => {
    it.each([
        [{ content: 'target', isMatchCase: false, isMatchExact: false }, 'MyTargetOperator', true],
        [{ content: 'target', isMatchCase: true, isMatchExact: false }, 'MyTargetOperator', false],
        [{ content: 'targetoperator', isMatchCase: false, isMatchExact: true }, 'TargetOperator', true],
        [{ content: 'Target', isMatchCase: true, isMatchExact: true }, 'TargetOperator', false],
    ] as Array<[SearchData, string, boolean]>)('matches according to case and exact options', (searchData, name, expected) => {
        expect(isSearchMatched(searchData, { name })).toBe(expected);
    });

    it.each([undefined, null])('does not match or throw when the runtime item name is %p', (name) => {
        const searchData: SearchData = {
            content: 'TargetOperator',
            isMatchCase: false,
            isMatchExact: false,
        };
        const runtimeItem = { name } as unknown as Pick<StackStatusData, 'name'>;

        expect(() => isSearchMatched(searchData, runtimeItem)).not.toThrow();
        expect(isSearchMatched(searchData, runtimeItem)).toBe(false);
    });

    it.each([undefined, null])('does not draw search layers when the runtime content is %p', (content) => {
        const handle = {
            context: null,
            draw: jest.fn(),
            findAll: jest.fn(),
        } as unknown as ChartHandle<'stackStatus'>;
        const searchData = {
            content,
            isMatchCase: false,
            isMatchExact: false,
        } as unknown as SearchData;
        const scale: Scale = value => value;

        drawSearchResultLayers(searchData, handle, scale, scale);
        expect(handle.findAll).not.toHaveBeenCalled();
        expect(handle.draw).not.toHaveBeenCalled();
    });

    it('draws mask, matches, and a non-matching foreground target in that order', () => {
        const coveredTarget = createStackStatusData({ id: 'target', name: 'OtherOperator', threadId: '2' });
        const anotherMatch = createStackStatusData({ id: 'another-match', name: 'TargetOperator', threadId: '8' });
        const coveringNonMatch = createStackStatusData({ id: 'cover', name: 'EVENT_WAIT', threadId: '8' });
        const data = [[coveredTarget, anotherMatch, coveringNonMatch]];
        const draw = jest.fn();
        const handle = {
            context: null,
            draw,
            findAll: (predicate): StackStatusData[][] => data.map(row => row.filter(predicate)),
        } as ChartHandle<'stackStatus'>;
        const scale: Scale = value => value;
        const searchData: SearchData = {
            content: 'TargetOperator',
            isMatchCase: true,
            isMatchExact: true,
        };
        const target = createForegroundTarget({ name: coveredTarget.name });

        drawSearchResultLayers(searchData, handle, scale, scale);
        const result = drawForegroundTargetLayer(target, handle, MERGED_METADATA, scale, scale);

        expect(draw).toHaveBeenCalledTimes(3);
        const maskedLayer = draw.mock.calls[0][0] as StackStatusData[][];
        expect(maskedLayer[0]).toEqual([
            expect.objectContaining({ id: 'target', color: 'transparentMask' }),
            expect.objectContaining({ id: 'cover', color: 'transparentMask' }),
        ]);
        expect(draw.mock.calls[1][0]).toEqual([[anotherMatch]]);
        expect(draw.mock.calls[2][0]).toEqual([[coveredTarget]]);
        expect(result).toBe(coveredTarget);
    });

    it('draws the foreground target when there is no active search', () => {
        const coveredTarget = createStackStatusData({ id: 'target', name: 'OtherOperator', threadId: '2' });
        const coveringSlice = createStackStatusData({ id: 'cover', name: 'CoveringOperator', threadId: '8' });
        const data = [[coveredTarget, coveringSlice]];
        const draw = jest.fn();
        const handle = {
            context: null,
            draw,
            findAll: (predicate): StackStatusData[][] => data.map(row => row.filter(predicate)),
        } as ChartHandle<'stackStatus'>;
        const scale: Scale = value => value;

        drawSearchResultLayers(undefined, handle, scale, scale);
        const result = drawForegroundTargetLayer(
            createForegroundTarget({ name: coveredTarget.name }), handle, MERGED_METADATA, scale, scale,
        );

        expect(draw).toHaveBeenCalledTimes(1);
        expect(draw).toHaveBeenCalledWith([[coveredTarget]], scale, scale);
        expect(result).toBe(coveredTarget);
    });

    it('identifies a target without an id by its source thread and slice fields', () => {
        const target = createForegroundTarget({ id: undefined });
        const matchingSlice = createStackStatusData({
            id: undefined,
            name: target.name,
            threadId: target.tid,
            originalStartTime: target.startTime,
            duration: target.duration,
            depth: target.depth,
        });

        expect(isForegroundTargetSlice(matchingSlice, target)).toBe(true);
        expect(isForegroundTargetSlice({ ...matchingSlice, threadId: '8' }, target)).toBe(false);
        expect(isForegroundTargetSlice({ ...matchingSlice, originalStartTime: target.startTime + 1 }, target)).toBe(false);
    });

    it.each([
        ['rank', { rankId: '1' }],
        ['database', { dbPath: 'other.db' }],
        ['process', { pid: 'other-pid' }],
        ['thread', { tid: '99' }],
        ['metadata type', { metaType: 'Other Hardware' }],
    ] as Array<[string, Partial<ForegroundTarget>]>)('does not draw a target from a different %s', (_label, overrides) => {
        const handle = {
            context: null,
            draw: jest.fn(),
            findAll: jest.fn(),
        } as unknown as ChartHandle<'stackStatus'>;
        const scale: Scale = value => value;

        expect(drawForegroundTargetLayer(
            createForegroundTarget(overrides), handle, MERGED_METADATA, scale, scale,
        )).toBeUndefined();
        expect(handle.findAll).not.toHaveBeenCalled();
        expect(handle.draw).not.toHaveBeenCalled();
    });

    it.each([undefined, null])('does not query or draw when the foreground target is %p', (target) => {
        const handle = {
            context: null,
            draw: jest.fn(),
            findAll: jest.fn(),
        } as unknown as ChartHandle<'stackStatus'>;
        const scale: Scale = value => value;

        expect(drawForegroundTargetLayer(target, handle, MERGED_METADATA, scale, scale)).toBeUndefined();
        expect(handle.findAll).not.toHaveBeenCalled();
        expect(handle.draw).not.toHaveBeenCalled();
    });

    it('does not match an id-less target whose composite identity is incomplete', () => {
        const target = createForegroundTarget({ id: undefined, startTime: undefined as unknown as number });
        const item = createStackStatusData({ id: undefined, threadId: target.tid, originalStartTime: undefined });

        expect(isForegroundTargetSlice(item, target)).toBe(false);
    });
});

describe('ThreadUnit benchmark alignment highlighting', () => {
    it.each(['clear', 'replace'])('removes the previous target border when selection is %s', async (selectionChange) => {
        const baseMetadata = {
            ...MERGED_METADATA, cardId: 'base', processId: '3513236896', threadId: '2', threadIdList: undefined,
        };
        const targetMetadata = { ...baseMetadata, cardId: 'target' };
        const baseUnit = new ThreadUnit(baseMetadata);
        const targetUnit = new ThreadUnit(targetMetadata);
        const session = new Session({ units: [baseUnit, targetUnit] });
        session.selectedData = {
            ...createStackStatusData({ id: 'base', startTime: 100, duration: 20 }),
            cardId: baseMetadata.cardId,
            processId: baseMetadata.processId,
            threadId: baseMetadata.threadId,
            metaType: baseMetadata.metaType,
        };
        actionSetBenchmarkSlice.perform(session);
        const targetSlice: SelectedDataType = {
            ...createStackStatusData({ id: 'target', startTime: 300, duration: 50, depth: 1 }),
            cardId: targetMetadata.cardId,
            processId: targetMetadata.processId,
            threadId: targetMetadata.threadId,
            metaType: targetMetadata.metaType,
        };
        session.selectedData = targetSlice;
        session.selectedDataUnit = targetUnit;

        actionAlignToBenchmarkRight.perform(session);

        expect(session.selectedData?.startTime).toBe(70);
        const targetContext = { canvas: { id: 'target' } } as unknown as CanvasRenderingContext2D;
        const baseContext = { canvas: { id: 'base' } } as unknown as CanvasRenderingContext2D;
        const drawBorders = async (): Promise<void> => {
            for (const { unit, metadata, context } of [
                { unit: targetUnit, metadata: targetMetadata, context: targetContext },
                { unit: baseUnit, metadata: baseMetadata, context: baseContext },
            ]) {
                await (unit.chart as ChartDesc<'stackStatus'>).decorator?.(session, metadata).action?.(
                    { context } as ChartHandle<'stackStatus'>, value => value, value => value,
                    { textColorPrimary: 'black' } as Theme,
                );
            }
        };
        const borderMock = renderRadiusBorder as jest.MockedFunction<typeof renderRadiusBorder>;
        borderMock.mockClear();
        await drawBorders();
        expect(borderMock).toHaveBeenCalledWith(expect.objectContaining({
            ctx: targetContext, topLeft: 70, bottomRight: 50, depth: 1,
        }));

        session.selectedData = selectionChange === 'clear'
            ? undefined
            : {
                ...targetSlice, id: 'another', startTime: 500, duration: 30, depth: 2,
            };
        borderMock.mockClear();
        await drawBorders();

        expect(borderMock).not.toHaveBeenCalledWith(expect.objectContaining({ ctx: targetContext, topLeft: 70 }));
        expect(borderMock).toHaveBeenCalledWith(expect.objectContaining({
            ctx: baseContext, topLeft: 100, bottomRight: 20, depth: 0,
        }));
        if (selectionChange === 'replace') {
            expect(borderMock).toHaveBeenCalledWith(expect.objectContaining({
                ctx: targetContext, topLeft: 500, bottomRight: 30, depth: 2,
            }));
        } else {
            expect(borderMock).not.toHaveBeenCalledWith(expect.objectContaining({ ctx: targetContext }));
        }
    });
});

const createLabelMetadata = (overrides: Partial<LabelMetaData> = {}): LabelMetaData => ({
    dataSource: { remote: 'local' } as unknown as DataSource,
    cardId: 'rank0',
    dbPath: 'rank0.db',
    metaType: 'DPU',
    processId: 'DPU',
    processName: 'DPU',
    label: '',
    ...overrides,
});

const createSummarySession = (tryFetchFromCache: jest.Mock): Session => ({
    endTimeAll: 100,
    domain: { timePerPx: 1 },
    units: [],
    unitsConfig: { offsetConfig: { timestampOffset: {} } },
    simpleCache: { tryFetchFromCache },
} as unknown as Session);

describe.each([
    { name: 'benchmark LEFT', action: actionAlignToBenchmarkLeft, useBenchmark: true, expectedStart: 100, referenceEnd: 100, targetEnd: 0 },
    { name: 'benchmark RIGHT', action: actionAlignToBenchmarkRight, useBenchmark: true, expectedStart: 70, referenceEnd: 120, targetEnd: 50 },
    { name: 'automatic LEFT', action: actionAlignByOperatorLeft, useBenchmark: false, expectedStart: 100, referenceEnd: 100, targetEnd: 0 },
    { name: 'automatic RIGHT', action: actionAlignByOperatorRight, useBenchmark: false, expectedStart: 70, referenceEnd: 120, targetEnd: 50 },
])('ThreadUnit TEXT $name positions', ({ action, useBenchmark, expectedStart, referenceEnd, targetEnd }) => {
    let originalRequest: typeof window.request;

    beforeEach(() => {
        originalRequest = window.request;
        const completed = Promise.resolve();
        const hide = Object.assign(jest.fn(), { then: completed.then.bind(completed) });
        jest.spyOn(message, 'loading').mockReturnValue(hide);
    });

    afterEach(() => {
        window.request = originalRequest;
        jest.restoreAllMocks();
    });

    it.each<OffsetSide>(['device', 'host'])('moves the rendered %s bars and preserves the other side', async (side) => {
        const dataSource: DataSource = { remote: 'local', port: 9000, projectName: 'test', dataPath: [], projectPath: [], children: [] };
        const createMetadata = (cardId: string, offsetSide: OffsetSide): ThreadMetaData & { processId: string } => ({
            ...MERGED_METADATA,
            dataSource,
            cardId,
            dbPath: `${cardId}.text`,
            processId: offsetSide === 'host' ? 'python-process' : 'device-process',
            metaType: 'TEXT',
            offsetSide,
            threadId: offsetSide === 'host' ? '123' : '2',
            threadIdList: undefined,
        });
        const otherSide: OffsetSide = side === 'host' ? 'device' : 'host';
        const baseMetadata = createMetadata('base', side);
        const targetMetadata = createMetadata('target', side);
        const otherMetadata = createMetadata('target', otherSide);
        const baseUnit = new ThreadUnit(baseMetadata);
        const targetUnit = new ThreadUnit(targetMetadata);
        const otherUnit = new ThreadUnit(otherMetadata);
        const session = new Session({ units: [baseUnit, targetUnit, otherUnit] });
        session.replaceTimestampOffsets({ base__host: 0, base__device: 0, target__host: 20, target__device: 90 });
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        const originalTargetStart = 300 + (side === 'host' ? 20 : 90);
        window.request = jest.fn().mockResolvedValue({
            data: [[createStackStatusData({ startTime: originalTargetStart, duration: 50 })]], maxDepth: 1, currentMaxDepth: 1,
        });
        const targetChart = targetUnit.chart as ChartDesc<'stackStatus'>;
        const otherChart = otherUnit.chart as ChartDesc<'stackStatus'>;
        const [[targetBefore]] = await targetChart.mapFunc(session, targetMetadata, targetUnit);
        const [[otherBefore]] = await otherChart.mapFunc(session, otherMetadata, otherUnit);
        expect(targetBefore.startTime).toBe(300);

        session.selectedData = {
            id: 'base-operator',
            name: 'operator',
            startTime: 100,
            duration: 20,
            rawStartTime: '100',
            cardId: baseMetadata.cardId,
            processId: baseMetadata.processId,
            threadId: baseMetadata.threadId,
            metaType: 'TEXT',
            offsetSide: side,
        };
        session.selectedDataUnit = baseUnit;
        if (useBenchmark) {
            actionSetBenchmarkSlice.perform(session);
            session.selectedData = {
                ...targetBefore,
                processId: targetMetadata.processId,
                threadId: targetMetadata.threadId,
                metaType: 'TEXT',
                offsetSide: side,
            };
            session.selectedDataUnit = targetUnit;
        }
        const queryOffsetMock = queryTimelineOffset as jest.MockedFunction<typeof queryTimelineOffset>;
        queryOffsetMock.mockReset();
        if (!useBenchmark) {
            queryOffsetMock.mockResolvedValueOnce({
                result: [{ rankId: 'target', offset: originalTargetStart + targetEnd - referenceEnd + 40 }], baseOffset: 40,
            });
        }

        action.perform(session);
        if (!useBenchmark) {
            await queryOffsetMock.mock.results[0].value;
            await Promise.resolve();
            expect(queryOffsetMock).toHaveBeenCalledWith(expect.objectContaining({ metaType: 'TEXT' }));
            expect(session.benchMarkData).toBeUndefined();
        }

        const [[targetAfter]] = await targetChart.mapFunc(session, targetMetadata, targetUnit);
        const [[otherAfter]] = await otherChart.mapFunc(session, otherMetadata, otherUnit);
        expect(targetAfter.startTime).toBe(expectedStart);
        expect(targetAfter.duration).toBe(50);
        expect(targetAfter.originalStartTime).toBe(originalTargetStart);
        expect(otherAfter.startTime).toBe(otherBefore.startTime);
        expect(otherAfter.duration).toBe(otherBefore.duration);
    });
});

describe('ThreadUnit trace layout', () => {
    const dataSource: DataSource = { remote: 'local', port: 9000, projectName: 'test', dataPath: [], projectPath: [], children: [] };
    const createOfflineTrace = (metadata: ThreadMetaData): { unit: InsightUnit; session: Session; chart: ChartDesc<'stackStatus'> } => {
        const unit = new ThreadUnit(metadata);
        unit.phase = 'download';
        const session = new Session({ units: [unit] });
        session.phase = 'download';
        return { unit, session, chart: unit.chart as ChartDesc<'stackStatus'> };
    };
    const createSession = (autoAdjustUnitHeight = false): Session => {
        const session = {
            units: [],
            domain: {
                get timePerPx(): number {
                    return (session.domainRange.domainEnd - session.domainRange.domainStart) / 1000;
                },
            },
            domainRange: { domainStart: 0, domainEnd: 1000 },
            unitsConfig: { offsetConfig: { timestampOffset: {} }, filterConfig: { pythonFunction: {} } },
            autoAdjustUnitHeight,
        };
        return session as unknown as Session;
    };

    it.each([['TEXT', '2', true], ['PYTORCH_API_PYTHON_STACK', 'python_stack:text:2', true],
        ['PYTORCH_API', '2', false], ['PYTORCH_API_PYTHON_STACK', 'python_stack:2', false],
    ])('isolates TEXT reuse from native policy (%s, %s)', async (metaType, threadId, reuse) => {
        const metadata = { ...MERGED_METADATA, threadId, threadIdList: undefined, dataSource, metaType } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        const trace = createStackStatusData({ id: 'stable', startTime: 100, duration: 80, depth: 0 });
        const request = jest.fn().mockResolvedValue({ data: [[trace]], maxDepth: 1, currentMaxDepth: 1 });
        window.request = request;

        const first = await chart.mapFunc(session, metadata, unit);
        const remounted = await chart.mapFunc(session, metadata, unit);
        expect(remounted).toEqual(first);
        expect(remounted[0][0]).toEqual(expect.objectContaining({ id: 'stable', startTime: 100, duration: 80, depth: 0 }));
        expect(request).toHaveBeenCalledTimes(reuse ? 1 : 2);

        session.setDomainWithoutHistory({ domainStart: 100, domainEnd: 1100 });
        await chart.mapFunc(session, metadata, unit);
        expect(request).toHaveBeenCalledTimes(reuse ? 2 : 3);
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        expect(await chart.mapFunc(session, metadata, unit)).toEqual(first);
        expect(request).toHaveBeenCalledTimes(reuse ? 2 : 4);
    });

    it('reuses a stable native viewport on scroll back and refreshes after invalidation', async () => {
        const metadata = { ...MERGED_METADATA, threadId: '7', threadIdList: undefined, dataSource, metaType: 'Ascend Hardware' } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        session.isFullDb = true;
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        const response = (id: string): object => ({ data: [[createStackStatusData({ id, startTime: 1, duration: 2 })]], maxDepth: 1, currentMaxDepth: 1 });
        const request = jest.fn().mockResolvedValueOnce(response('old')).mockResolvedValue(response('fresh'));
        window.request = request;
        const first = await chart.mapFunc(session, metadata, unit);
        expect(first[0][0].id).toBe('old');
        expect(await chart.mapFunc(session, metadata, unit)).toEqual(first);
        expect(request).toHaveBeenCalledTimes(1);
        session.simpleCache.clearThreadTraces();
        expect((await chart.mapFunc(session, metadata, unit))[0][0].id).toBe('fresh');
    });

    it.each(['recording', 'parsing', 'pending', 'unit-loading'])('does not cache mutable %s data', async (state) => {
        const metadata = { ...MERGED_METADATA, metaType: 'TEXT', threadId: '2', threadIdList: undefined, dataSource } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        unit.phase = state === 'unit-loading' ? 'loading' : 'download';
        session.phase = state === 'recording' ? 'recording' : 'download';
        session.isParserLoading = state === 'parsing';
        session.isPending = state === 'pending';
        const data = [[createStackStatusData({ id: 'first' })]];
        const request = jest.fn().mockResolvedValueOnce({ data, maxDepth: 1, currentMaxDepth: 1 })
            .mockResolvedValue({ data: [[{ ...data[0][0], id: 'second' }]], maxDepth: 1, currentMaxDepth: 1 });
        window.request = request;
        await chart.mapFunc(session, metadata, unit);
        expect((await chart.mapFunc(session, metadata, unit))[0][0].id).toBe('second');
        expect(request).toHaveBeenCalledTimes(2);
    });

    it.each(['older-first', 'newer-first'])('isolates obsolete height/flags and loading ownership (%s)', async (order) => {
        const metadata = { ...MERGED_METADATA, metaType: 'TEXT', threadId: '2', threadIdList: undefined, dataSource } as ThreadMetaData;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const pending: Array<(data: ThreadTraceResponse) => void> = [];
        window.request = jest.fn(() => new Promise(resolve => pending.push(resolve)));
        let current = true;
        const session = createSession();
        const old = chart.mapFunc(session, metadata, unit, undefined, { isCurrent: () => current });
        current = false;
        session.domainRange = { domainStart: 100, domainEnd: 200 };
        const fresh = chart.mapFunc(session, metadata, unit, undefined, { isCurrent: () => true });
        const oldData = { data: [[{ ...createStackStatusData({ id: 'old' }), endTime: 20, dbPath: '', threadId: '2', id: 'old' }]], maxDepth: 80, currentMaxDepth: 1, havePythonFunction: false };
        const newData = { data: [[{ ...createStackStatusData({ id: 'new' }), endTime: 20, dbPath: '', threadId: '2', id: 'new' }]], maxDepth: 8, currentMaxDepth: 1, havePythonFunction: true };
        if (order === 'older-first') {
            pending[0](oldData);
            await old;
            expect(unit.isTraceLoading).toBe(true);
            pending[1](newData);
        } else {
            pending[1](newData);
            await fresh;
            expect(unit.isTraceLoading).toBe(false);
            pending[0](oldData);
        }
        expect((await fresh)[0][0].id).toBe('new');
        expect(await old).toEqual([]);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(8);
        expect(unit.havePythonFunction).toBe(true);
        expect(unit.isTraceLoading).toBe(false);
    });

    it('keeps same-card streams from different databases distinct across cache hits and realignment', async () => {
        const metadata = {
            ...MERGED_METADATA,
            dataSource,
            threadSourceList: ['first.db', 'second.db'].map(dbPath => ({
                cardId: '0', dbPath, processId: 'p', threadId: '2', threadName: 'Stream 2', metaType: 'Ascend Hardware',
            })),
        } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        session.isFullDb = true;
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        const offsets = session.unitsConfig.offsetConfig.timestampOffset;
        offsets['0__device'] = 200;
        offsets['0__host'] = 50;
        const request = jest.fn(async (source, { params }) => ({
            data: [[createStackStatusData({ id: '1', name: source, startTime: params.startTime + 10, duration: 20 })]],
            maxDepth: 1,
            currentMaxDepth: 1,
        }));
        window.request = request;
        const first = await chart.mapFunc(session, metadata, unit);
        expect(first.flat().map(item => [item.name, item.dbPath, item.threadId, item.startTime, item.originalStartTime])).toEqual([
            ['first.db', 'first.db', '2', 10, 210], ['second.db', 'second.db', '2', 10, 210],
        ]);
        expect(await chart.mapFunc(session, metadata, unit)).toEqual(first);
        expect(request).toHaveBeenCalledTimes(2);
        offsets['0__device'] = 300;
        const shifted = await chart.mapFunc(session, metadata, unit);
        expect(shifted.flat().map(item => item.originalStartTime)).toEqual([310, 310]);
        expect(request).toHaveBeenCalledTimes(4);
        for (const [source, { params }] of request.mock.calls) {
            expect(params).toMatchObject({ cardId: '0', dbPath: source, processId: 'p', threadId: '2', threadIdList: undefined });
            expect(params.endTime - params.startTime).toBe(1000);
        }
    });

    it('keeps the surviving source clock when a different source fails and offsets change in flight', async () => {
        const metadata = {
            ...MERGED_METADATA,
            threadSourceList: [
                { cardId: '0', dbPath: 'host.db', processId: 'p', threadId: '1', metaType: 'PYTORCH_API', threadName: 'Host' },
                { cardId: '0', dbPath: 'device.db', processId: 'p', threadId: '2', metaType: 'Ascend Hardware', threadName: 'Stream 2' },
            ],
        } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        session.setDomainWithoutHistory({ domainStart: 0, domainEnd: 1000 });
        const offsets = session.unitsConfig.offsetConfig.timestampOffset;
        offsets['0__host'] = 50;
        offsets['0__device'] = 200;
        const pending = createDeferred<unknown>();
        const request = jest.fn().mockRejectedValueOnce(new Error('source unavailable')).mockReturnValueOnce(pending.promise);
        window.request = request;
        const result = chart.mapFunc(session, metadata, unit);
        expect(request.mock.calls.map(([, { params }]) => params.startTime)).toEqual([50, 200]);
        offsets['0__device'] = 500;
        pending.resolve({ data: [[createStackStatusData({ startTime: 210, duration: 20 })]], maxDepth: 1, currentMaxDepth: 1 });
        expect((await result).flat()).toEqual([expect.objectContaining({ dbPath: 'device.db', threadId: '2', startTime: 10, originalStartTime: 210 })]);
    });

    it('does not mutate shared source responses when laying out explicit merged lanes', async () => {
        const metadata = {
            ...MERGED_METADATA,
            dataSource,
            threadSourceList: ['first.db', 'second.db'].map((dbPath, index) => ({
                cardId: 'card', dbPath, processId: 'process', threadId: String(index), threadName: 'Stream', metaType: 'TEXT',
            })),
        } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        const slice = Object.freeze(createStackStatusData({ id: 'frozen', startTime: 10, duration: 20, depth: 0 }));
        const raw = Object.freeze({ data: Object.freeze([Object.freeze([slice])]), maxDepth: 1, currentMaxDepth: 1 });
        const request = jest.fn().mockResolvedValue(raw);
        window.request = request;
        const first = await chart.mapFunc(session, metadata, unit);
        expect(first.map(row => row.map(item => item.depth))).toEqual([[0], [1]]);
        expect(await chart.mapFunc(session, metadata, unit)).toEqual(first);
        expect(slice.depth).toBe(0);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it.each(['TEXT', 'PYTORCH_API'])('gates mixed sources individually, not by outer %s metadata', async metaType => {
        const metadata = {
            ...MERGED_METADATA,
            dataSource,
            metaType,
            threadSourceList: [
                { cardId: 'c', dbPath: 'json.db', processId: 'p', threadId: 'python_stack:text:2', metaType: 'PYTORCH_API_PYTHON_STACK' },
                { cardId: 'c', dbPath: 'native.db', processId: 'p', threadId: '2', metaType: 'PYTORCH_API' },
            ],
        } as ThreadMetaData;
        const { unit, session, chart } = createOfflineTrace(metadata);
        window.request = jest.fn().mockResolvedValue({ data: [], maxDepth: 0, currentMaxDepth: 0 });
        await chart.mapFunc(session, metadata, unit);
        await chart.mapFunc(session, metadata, unit);
        expect((window.request as jest.Mock).mock.calls.map(call => call[0]).sort((a, b) => a.localeCompare(b))).toEqual(['json.db', 'native.db', 'native.db']);
    });

    it('does not clear hidden depth when an obsolete TEXT request finishes without a response', async () => {
        const metadata = { ...MERGED_METADATA, metaType: 'TEXT', threadId: '2', threadIdList: undefined, dataSource } as ThreadMetaData;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        let current = true;
        let finish!: (response: ThreadTraceResponse | undefined) => void;
        window.request = jest.fn(() => new Promise(resolve => { finish = resolve; }));
        const pending = chart.mapFunc(createSession(), metadata, unit, undefined, { isCurrent: () => current });
        current = false;
        chart.hiddenDepth = 7;
        finish(undefined);
        expect(await pending).toEqual([]);
        expect(chart.hiddenDepth).toBe(7);
    });

    it('shares TEXT in-flight work across main/pinned units, retries failure and reloads after clear', async () => {
        const metadata = { ...MERGED_METADATA, metaType: 'TEXT', threadId: '2', threadIdList: undefined, dataSource } as ThreadMetaData;
        const units = [new ThreadUnit(metadata), new ThreadUnit(metadata)];
        units.forEach(unit => { unit.phase = 'download'; });
        const session = new Session({ units });
        session.phase = 'download';
        let finish!: (response: ThreadTraceResponse) => void;
        window.request = jest.fn().mockRejectedValueOnce(new Error('retry')).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValue({ data: [], maxDepth: 0, currentMaxDepth: 0 });
        const load = (unit: InsightUnit): Promise<StackStatusData[][]> => (unit.chart as ChartDesc<'stackStatus'>).mapFunc(session, metadata, unit);
        expect(await load(units[0])).toEqual([]);
        const main = load(units[0]);
        const pinned = load(units[1]);
        await Promise.resolve();
        expect(window.request).toHaveBeenCalledTimes(2);
        expect(units.every(unit => unit.isTraceLoading)).toBe(true);
        finish({ data: [], maxDepth: 0, currentMaxDepth: 0 });
        expect(await main).toEqual(await pinned);
        expect(units.every(unit => !unit.isTraceLoading)).toBe(true);
        await load(units[0]);
        expect(window.request).toHaveBeenCalledTimes(2);
        session.simpleCache.clear();
        await load(units[0]);
        expect(window.request).toHaveBeenCalledTimes(3);
    });

    it.each([
        ['PYTORCH_API_PYTHON_STACK', 'python_stack:text:123', false, 8],
        ['PYTORCH_API_PYTHON_STACK', 'python_stack:100', true, 3],
        ['PYTORCH_API', 'pytorch', false, 8],
        ['Ascend Hardware', '2', true, 3],
    ] as Array<[string, string, boolean, number]>)('preserves backend depths and height for %s (%s)', async (metaType, threadId, autoAdjust, expectedDepth) => {
        const metadata = { ...MERGED_METADATA, metaType, threadId, threadIdList: undefined } as ThreadMetaData;
        metadata.dataSource = dataSource;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const parent = createStackStatusData({ id: 'parent', startTime: 100, duration: 80, depth: 0 });
        const child = createStackStatusData({ id: 'child', startTime: 100, duration: 20, depth: 2 });
        const request = jest.fn().mockResolvedValue({ data: [[parent], [], [child]], maxDepth: 8, currentMaxDepth: 3 });
        window.request = request;

        const result = await chart.mapFunc(createSession(autoAdjust), metadata, unit);

        expect(result).toEqual([
            [expect.objectContaining({ id: 'parent', depth: 0 })], [], [expect.objectContaining({ id: 'child', depth: 2 })],
        ]);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(expectedDepth);
        expect(request).toHaveBeenCalledWith(metadata.dataSource, {
            command: 'unit/threadTraces', params: expect.objectContaining({ threadId }),
        }, { silent: true });
        expect(unit.isTraceLoading).toBe(false);
    });

    const fetchHardwareDetail = (args: string): { session: Session; pending: Promise<Record<string, unknown>> } => {
        const metadata = { ...MERGED_METADATA, threadId: '2', dataSource };
        const unit = new ThreadUnit(metadata);
        const session = createSession();
        session.projectName = 'test';
        session.selectedData = { id: '101', name: 'A', duration: 20, startTime: 100, processId: 'p', threadId: '2' };
        session.selectedDataUnit = unit;
        const Detail = unit.bottomPanelRender?.(session, metadata)[0].Detail;
        const panel = Detail?.({ session, height: 300 }) as ReactElement<{
            detail: SingleDataDesc<Record<string, unknown>, ThreadMetaData>;
        }>;
        window.request = jest.fn().mockResolvedValue({ data: { args, rawStartTime: '1700000000000000100' } });
        return { session, pending: panel.props.detail.fetchData(session, metadata) };
    };

    it.each([
        { args: 'plain text', ids: {} },
        { args: '{"taskId":', ids: {} },
        { args: 'null', ids: {} },
        { args: '[]', ids: {} },
        { args: '123', ids: {} },
        { args: '{"taskId":0,"streamId":2}', ids: { taskId: '0', streamId: '2' } },
        { args: '{"connectionId":"9007199254740993"}', ids: { connectionId: '9007199254740993' } },
        { args: '{"taskId":9007199254740993,"streamId":1.5,"connectionId":true}', ids: {} },
        { args: '{"taskId":{},"streamId":2}', ids: { streamId: '2' } },
    ])('returns hardware detail and copies only valid IDs from $args', async ({ args, ids }) => {
        const { session, pending } = fetchHardwareDetail(args);
        const rawStartTime = '1700000000000000100';
        const expected = { ...session.selectedData, rawStartTime, ...ids };
        await expect(pending).resolves.toMatchObject({ args, rawStartTime });
        expect(session.selectedData).toStrictEqual(expected);
    });

    it.each(['same', 'next', 'project'])('applies late hardware detail only to its original slice and project (%s)', async change => {
        const args = JSON.stringify({ taskId: 0, streamId: 2, connectionId: '9007199254740993', ignoredField: 'ignore' });
        const { session, pending } = fetchHardwareDetail(args);
        const original = session.selectedData;
        if (!original) throw new Error('Missing selected hardware slice');
        if (change === 'next') session.selectedData = { ...original, id: '102', name: 'B' };
        if (change === 'project') session.projectName = 'other';
        await pending;
        expect(window.request).toHaveBeenCalledWith(dataSource, expect.objectContaining({ command: 'unit/threadDetail' }));
        if (change === 'same') {
            expect(original).toMatchObject({ rawStartTime: '1700000000000000100', taskId: '0', streamId: '2', connectionId: '9007199254740993' });
            expect(original).not.toHaveProperty('ignoredField');
        } else {
            expect(original).not.toHaveProperty('rawStartTime');
            expect(session.selectedData).not.toHaveProperty('taskId');
        }
    });

    it('caps a deep lane and clears its hidden-depth notice after zooming to ordinary data', async () => {
        const metadata = { ...MERGED_METADATA, threadId: '2', threadIdList: undefined, dataSource } as ThreadMetaData;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const data = Array.from({ length: 30001 }, (_, depth) => [createStackStatusData({ id: `${depth}`, depth })]);
        window.request = jest.fn().mockResolvedValue({ data, maxDepth: 30001, currentMaxDepth: 30001 });
        const result = await chart.mapFunc(createSession(), metadata, unit);
        expect(result).toHaveLength(2500);
        expect(result[2499][0].depth).toBe(2499);
        expect(chart.error).toBeFalsy();
        expect(chart.hiddenDepth).toBe(27501);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(2500);
        window.request = jest.fn().mockResolvedValue({ data: data.slice(0, 2500), maxDepth: 2500, currentMaxDepth: 2500 });
        expect(await chart.mapFunc(createSession(), metadata, unit)).toHaveLength(2500);
        expect(chart.hiddenDepth).toBe(0);
    });

    it.each([false, true])('respects auto height across zoom levels for merged sources (auto adjust: %s)', async (autoAdjust) => {
        const metadata = {
            ...MERGED_METADATA,
            dataSource,
            threadSourceList: ['first.db', 'second.db'].map((dbPath, index) => ({
                cardId: 'card', dbPath, processId: 'process', threadId: String(index), threadName: 'Stream',
            })),
        } as ThreadMetaData;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const session = createSession(autoAdjust);
        (chart.config as StackStatusConfig).isCollapse = false;
        window.request = jest.fn().mockResolvedValue({
            data: [[createStackStatusData({ startTime: 100, duration: 50 })]], maxDepth: 1, currentMaxDepth: 1,
        });
        await chart.mapFunc(session, metadata, unit);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(2);
        const height = chart.height;
        session.domainRange = { domainStart: 200, domainEnd: 300 };
        expect(session.domain.timePerPx).toBe(0.1);
        window.request = jest.fn().mockResolvedValueOnce({
            data: [[createStackStatusData({ startTime: 210, duration: 10 })]], maxDepth: 1, currentMaxDepth: 1,
        }).mockResolvedValueOnce({ data: [], maxDepth: 1, currentMaxDepth: 0 });
        await chart.mapFunc(session, metadata, unit);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(autoAdjust ? 1 : 2);
        expect(chart.height).toBe(autoAdjust ? (chart.config as StackStatusConfig).rowHeight : height);
    });

    it.each([1, 4, 2500, 2501].flatMap(depth => [false, true].map(autoAdjust => [depth, autoAdjust] as const)))('caps merged lanes by actual layout depth %s (auto adjust: %s)', async (actualDepth, autoAdjust) => {
        const metadata = {
            ...MERGED_METADATA,
            dataSource,
            threadSourceList: ['first.db', 'second.db'].map((dbPath, index) => ({
                cardId: 'card', dbPath, processId: 'process', threadId: String(index), threadName: 'Stream',
            })),
        } as ThreadMetaData;
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const data = Array.from({ length: actualDepth }, (_, index) => createStackStatusData({
            id: String(index), startTime: 100, duration: 50,
        }));
        window.request = jest.fn().mockResolvedValueOnce({ data: [data], maxDepth: 1500 })
            .mockResolvedValueOnce({
                data: [[createStackStatusData({ id: 'staggered', startTime: 200, duration: 50 })]], maxDepth: 1500,
            });

        const result = await chart.mapFunc(createSession(autoAdjust), metadata, unit);

        expect(result).toHaveLength(Math.min(actualDepth, 2500));
        expect(result[0]).toHaveLength(2);
        expect(chart.error).toBeFalsy();
        expect(chart.hiddenDepth).toBe(Math.max(actualDepth - 2500, 0));
        expect((chart.config as StackStatusConfig).maxDepth).toBe(autoAdjust ? Math.min(actualDepth, 2500) : 2500);

        window.request = jest.fn().mockResolvedValueOnce({ data: [[data[0]]], maxDepth: 1500 })
            .mockResolvedValueOnce({ data: [], maxDepth: 1500 });
        const recovered = await chart.mapFunc(createSession(autoAdjust), metadata, unit);
        expect(recovered).toHaveLength(1);
        expect(chart.error).toBeFalsy();
        expect(chart.hiddenDepth).toBe(0);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(autoAdjust ? 1 : 2500);
    });

    it('caps backend maximum height without dropping an unmerged lane', async () => {
        const metadata = { ...MERGED_METADATA, dataSource, threadIdList: undefined };
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        window.request = jest.fn().mockResolvedValue({
            data: [[createStackStatusData()]], maxDepth: 2501, currentMaxDepth: 1,
        });

        expect(await chart.mapFunc(createSession(), metadata, unit)).toHaveLength(1);
        expect(chart.error).toBeFalsy();
        expect(chart.hiddenDepth).toBe(0);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(2500);
    });

    it.each([false, true])('respects auto height across zoom levels for backend merged lanes (auto adjust: %s)', async (autoAdjust) => {
        const metadata = { ...MERGED_METADATA, dataSource };
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const session = createSession(autoAdjust);
        (chart.config as StackStatusConfig).isCollapse = false;
        const request = jest.fn().mockResolvedValueOnce({
            data: [[createStackStatusData()]], maxDepth: 8, currentMaxDepth: 3,
        }).mockResolvedValueOnce({
            data: [[createStackStatusData({ startTime: 210 })]], maxDepth: 8, currentMaxDepth: 1,
        });
        window.request = request;

        await chart.mapFunc(session, metadata, unit);
        expect((chart.config as StackStatusConfig).maxDepth).toBe(autoAdjust ? 3 : 8);
        const height = chart.height;

        session.domainRange = { domainStart: 200, domainEnd: 300 };
        expect(session.domain.timePerPx).toBe(0.1);
        await chart.mapFunc(session, metadata, unit);

        expect((chart.config as StackStatusConfig).maxDepth).toBe(autoAdjust ? 1 : 8);
        expect(chart.height).toBe(autoAdjust ? (chart.config as StackStatusConfig).rowHeight : height);

        expect(request).toHaveBeenCalledWith(metadata.dataSource, {
            command: 'unit/threadTraces', params: expect.objectContaining({ threadIdList: ['2', '8'] }),
        }, { silent: true });
    });

    it.each([
        ['python_stack:text:1704908', '1704908'],
        ['python_stack:100', 'pytorch'],
    ])('preserves %s through rendering, selection highlighting and the detail request', async (threadId, rawThreadId) => {
        const metadata = {
            ...MERGED_METADATA,
            metaType: 'PYTORCH_API_PYTHON_STACK',
            threadId,
            threadIdList: undefined,
            dataSource,
        };
        const unit = new ThreadUnit(metadata);
        const chart = unit.chart as ChartDesc<'stackStatus'>;
        const testSession = createSession();
        const detailResult = { title: 'python function', duration: 20, args: '{"Python id": 1}', rawStartTime: '100' };
        const request = jest.fn().mockResolvedValueOnce({
            data: [[createStackStatusData({ startTime: 100, threadId: rawThreadId })]], maxDepth: 1, currentMaxDepth: 1,
        }).mockResolvedValueOnce({ data: detailResult });
        window.request = request;

        const [[slice]] = await chart.mapFunc(testSession, metadata, unit);
        expect(slice.threadId).toBe(threadId);
        testSession.selectedData = { ...slice, threadId: slice.threadId ?? '', processId: metadata.processId ?? '', metaType: metadata.metaType };
        testSession.selectedDataUnit = unit;
        const ctx = {} as CanvasRenderingContext2D;
        await chart.decorator?.(testSession, metadata).action?.(
            { context: ctx } as ChartHandle<'stackStatus'>, value => value, value => value,
            { textColorPrimary: 'black' } as Theme,
        );
        expect(renderRadiusBorder).toHaveBeenCalledWith(expect.objectContaining({ ctx, depth: slice.depth }));

        const Detail = unit.bottomPanelRender?.(testSession, metadata)[0].Detail;
        const panel = Detail?.({ session: testSession, height: 300 }) as ReactElement<{
            detail: SingleDataDesc<Record<string, unknown>, ThreadMetaData>;
        }>;
        const result = await panel.props.detail.fetchData?.(testSession, metadata);

        expect(request).toHaveBeenLastCalledWith(metadata.dataSource, {
            command: 'unit/threadDetail',
            params: expect.objectContaining({
                tid: threadId, metaType: metadata.metaType, id: slice.id, startTime: 100, depth: slice.depth,
            }),
        });
        expect(result).toMatchObject(detailResult);
        expect(testSession.selectedData.rawStartTime).toBe('100');
    });

    it('lays out overlapping slices from explicit merged sources', async () => {
        const metadata: ThreadMetaData = {
            ...MERGED_METADATA,
            threadSourceList: ['2', '8'].map(threadId => ({
                cardId: '0', dbPath: 'trace.db', processId: '3513236896', threadId, threadName: `Stream ${threadId}`,
            })),
        };
        const unit = new ThreadUnit(metadata);
        const request = jest.fn().mockImplementation(async (_source, { params }) => ({
            data: [[createStackStatusData({ id: params.threadId, startTime: 100, depth: 0, threadId: params.threadId })]],
        }));
        window.request = request;

        const result = await (unit.chart as ChartDesc<'stackStatus'>).mapFunc(createSession(), metadata, unit);

        expect(result).toEqual([
            [expect.objectContaining({ id: '2', threadId: '2', depth: 0 })],
            [expect.objectContaining({ id: '8', threadId: '8', depth: 1 })],
        ]);
        expect(request).toHaveBeenCalledTimes(2);
    });
});

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolvePromise = (_value: T): void => {};
    const promise = new Promise<T>(resolve => {
        resolvePromise = resolve;
    });
    return { promise, resolve: resolvePromise };
}

describe('AscendUnit summary loading', () => {
    it('clears the initial skeleton when the summary request finishes', async () => {
        const metadata = createLabelMetadata();
        const unit = new LabelUnit(metadata);
        unit.children = [{
            name: 'Process',
            children: [{ name: 'Thread' } as unknown as InsightUnit],
        } as unknown as InsightUnit];
        const initialResult = createDeferred<undefined>();
        const tryFetchFromCache = jest.fn().mockReturnValueOnce(initialResult.promise);
        const session = createSummarySession(tryFetchFromCache);
        const summaryChart = unit.chart as ChartDesc<'status'>;

        const initialRequest = summaryChart.mapFunc(session, metadata, unit);
        expect(unit.isSummaryLoading).toBe(true);
        initialResult.resolve(undefined);
        await expect(initialRequest).resolves.toEqual([]);
        expect(unit.isSummaryLoading).toBe(false);
        expect(tryFetchFromCache).toHaveBeenCalledTimes(1);
    });

    it('skips summary requests for nested counter-only labels', async () => {
        const metadata = createLabelMetadata({ metaType: 'NPU_METRICS', processId: 'NPU Metrics', processName: 'NPU Metrics' });
        const unit = new LabelUnit(metadata);
        const metricGroup = new LabelUnit(createLabelMetadata({ processId: 'HBM', processName: 'HBM' }));
        metricGroup.children = [{ name: 'Counter' } as unknown as InsightUnit];
        unit.children = [metricGroup];
        const tryFetchFromCache = jest.fn();
        const session = createSummarySession(tryFetchFromCache);
        const summaryChart = unit.chart as ChartDesc<'status'>;

        const request = summaryChart.mapFunc(session, metadata, unit);
        expect(unit.isSummaryLoading).toBe(false);
        await expect(request).resolves.toEqual([]);
        expect(tryFetchFromCache).not.toHaveBeenCalled();
        expect(unit.isSummaryLoading).toBe(false);
    });
});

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

import { renderHook } from '@testing-library/react';
import { pinnedUnitOrder } from '../ChartContainer/unitPin';
import { ProjectType, type InsightUnit } from '../../entity/insight';
import type { Session } from '../../entity/session';
import {
    doUnitsFilter,
    filterOptionByLabel,
    getUnitFilterName,
    getUnitsFilterOptions,
    normalizeUnitFilterName,
    pruneSelectionByOptions,
    startFilter,
    useApplyUnitFilters,
} from '../UnitsFilter';

const createUnit = (name: string, metadata: Record<string, unknown>, children?: InsightUnit[]): InsightUnit => {
    const unit = {
        name, metadata, children, isDisplay: true, isUnitVisible: true, isExpanded: false, collapsible: true, isMultiDeviceHidden: false,
    } as Partial<InsightUnit> as InsightUnit;
    children?.forEach(child => { child.parent = unit; });
    return unit;
};

const visiblePinnedUnits = (session: Session): InsightUnit[] =>
    pinnedUnitOrder.preOrderFlatten(session.pinnedUnits, 0, pinnedUnitOrder.options);

const createCard = (cardName: string, children: InsightUnit[]): InsightUnit => createUnit('Card', {
    cardName,
    cardId: cardName,
}, children);

const optionValue = (options: Array<{ label: string; value: string }>, label: string): string => {
    const option = options.find(item => item.label === label);
    if (option === undefined) {
        throw new Error(`Missing option: ${label}`);
    }
    return option.value;
};

it('reapplies active filters to new lanes and restores visibility only once when cleared', () => {
    const lanes = [createUnit('Thread', { threadName: 'PyTorch' })];
    const card = createUnit('Card', { cardName: 'rank0' }, lanes);
    const session = { units: [card] } as Partial<Session> as Session;
    let visible = true;
    const setDisplay = jest.fn((value: boolean) => { visible = value; });
    Object.defineProperty(card, 'isDisplay', { get: () => visible, set: setDisplay });
    const empty: string[] = [];
    const { rerender } = renderHook(({ selection, count }) => {
        useApplyUnitFilters(session, empty, selection, count);
    }, { initialProps: { selection: empty, count: 2 } });

    lanes.push(createUnit('Thread', { threadName: 'CANN' }));
    rerender({ selection: empty, count: 3 });
    expect(setDisplay).not.toHaveBeenCalled();

    const selection = [optionValue(getUnitsFilterOptions(session).unitOptions, 'PyTorch')];
    rerender({ selection, count: 3 });
    expect(lanes[1].isDisplay).toBe(false);
    lanes.push(createUnit('Thread', { threadName: 'CANN' }));
    rerender({ selection, count: 4 });
    expect(lanes[2].isDisplay).toBe(false);

    setDisplay.mockClear();
    rerender({ selection: empty, count: 4 });
    expect(lanes.every(lane => lane.isDisplay)).toBe(true);
    lanes.push(createUnit('Thread', { threadName: 'CANN' }));
    rerender({ selection: empty, count: 5 });
    expect(setDisplay.mock.calls).toEqual([[true]]);
});

const createCollapsedThread = (threadName: string, children?: InsightUnit[]): InsightUnit => {
    const thread = createUnit('Thread', { threadName }, children);
    const chart = {
        type: 'stackStatus' as const,
        mapFunc: async (): Promise<[]> => [],
        height: 25,
        config: { isCollapse: true, maxDepth: 3, rowHeight: 20 },
    };
    thread.chart = chart;
    thread.collapseAction = jest.fn(() => {
        chart.config.isCollapse = !chart.config.isCollapse;
        chart.height = chart.config.isCollapse ? 25 : chart.config.maxDepth * chart.config.rowHeight;
    });
    return thread;
};

it('only reapplies lane filters inside selected cards when new lanes arrive', () => {
    const selectedLanes = [createCollapsedThread('CANN')];
    const selected = createUnit('Card', { cardName: 'rank0' }, selectedLanes);
    const pinned = createCollapsedThread('CANN');
    const excludedLanes = [pinned, createCollapsedThread('PyTorch')];
    const excluded = createUnit('Card', { cardName: 'rank1' }, excludedLanes);
    const session = { units: [selected, excluded], pinnedUnits: [pinned] } as Partial<Session> as Session;
    const selection = ['rank0'];
    const units = [optionValue(getUnitsFilterOptions(session).unitOptions, 'PyTorch')];
    const { rerender } = renderHook(({ cards, count }) => {
        useApplyUnitFilters(session, cards, units, count);
    }, { initialProps: { cards: selection, count: 5 } });
    expect(selected.isDisplay).toBe(false);
    expect(visiblePinnedUnits(session)).toEqual([]);

    const selectedMatch = createCollapsedThread('PyTorch');
    const excludedMatch = excludedLanes[1];
    const newMatch = createCollapsedThread('PyTorch');
    const newCard = createUnit('Card', { cardName: 'rank2' }, [newMatch]);
    selectedLanes.push(selectedMatch);
    session.units.push(newCard);
    rerender({ cards: selection, count: 8 });

    expect(selected.isDisplay).toBe(true);
    expect(selectedMatch.collapseAction).toHaveBeenCalledTimes(1);
    expect(excluded.isDisplay).toBe(false);
    expect(newCard.isDisplay).toBe(false);
    expect(excludedMatch.collapseAction).not.toHaveBeenCalled();
    expect(newMatch.collapseAction).not.toHaveBeenCalled();
    expect(excluded.isExpanded).toBe(false);
    expect(visiblePinnedUnits(session)).toEqual([]);

    rerender({ cards: ['rank2'], count: 8 });
    expect(newCard.isDisplay).toBe(true);
    expect(newMatch.collapseAction).toHaveBeenCalledTimes(1);
});

describe('UnitsFilter thread expansion', () => {
    it.each([undefined, []] as Array<InsightUnit[] | undefined>)('expands a matching leaf thread with children=%j', (children) => {
        const thread = createCollapsedThread('PyTorch', children);
        thread.onceExpand = false;
        const hiddenThread = createCollapsedThread('CANN');
        const process = createUnit('Process', { processName: 'process 1' }, [thread, hiddenThread]);
        const card = createUnit('Card', { cardName: 'rank0' }, [process]);

        const { unitOptions } = getUnitsFilterOptions({ units: [card] } as Session);
        const selection = [optionValue(unitOptions, 'process 1 / PyTorch')];
        doUnitsFilter([card], selection);
        doUnitsFilter([card], selection);

        expect(card.isExpanded).toBe(true);
        expect(process.isExpanded).toBe(true);
        expect(thread.isExpanded).toBe(true);
        expect(thread.chart).toMatchObject({ height: 60, config: { isCollapse: false } });
        expect(thread.collapseAction).toHaveBeenCalledTimes(1);
        expect(thread.onceExpand).toBeUndefined();
        expect(hiddenThread.isDisplay).toBe(false);
        expect(hiddenThread.isExpanded).toBe(false);
        expect(hiddenThread.collapseAction).not.toHaveBeenCalled();
    });

    it.each([
        ['CANN', 'acl'],
        ['Ascend Hardware', 'Stream 1'],
    ])('preserves child expansion states when filtering %s', (groupName, threadName) => {
        const thread = createCollapsedThread(threadName);
        thread.onceExpand = false;
        const expandedThread = createCollapsedThread('Expanded thread');
        expandedThread.collapseAction?.(expandedThread);
        expandedThread.isExpanded = true;
        const group = createUnit('Label', { processName: groupName }, [thread, expandedThread]);
        const card = createUnit('Card', { cardName: 'rank0' }, [group]);

        const { unitOptions } = getUnitsFilterOptions({ units: [card] } as Session);
        doUnitsFilter([card], [optionValue(unitOptions, groupName)]);

        expect(card.isExpanded).toBe(true);
        expect(group.isExpanded).toBe(true);
        expect(thread.isDisplay).toBe(true);
        expect(thread.isExpanded).toBe(false);
        expect(thread.chart).toMatchObject({ height: 25, config: { isCollapse: true } });
        expect(thread.collapseAction).not.toHaveBeenCalled();
        expect(thread.onceExpand).toBe(false);
        expect(expandedThread.isDisplay).toBe(true);
        expect(expandedThread.isExpanded).toBe(true);
        expect(expandedThread.chart).toMatchObject({ height: 60, config: { isCollapse: false } });
        expect(expandedThread.collapseAction).toHaveBeenCalledTimes(1);
    });
});

describe('UnitsFilter metrics filtering', () => {
    it('uses normalized label names when collecting options and filtering deep hardware metric children', () => {
        const counter = createUnit('Counter', { threadName: 'LLC 0 Read/Hit Rate' });
        const llc = createUnit('Label', { processName: 'LLC (14083671201)' }, [counter]);
        const npuMetrics = createUnit('Label', { processName: 'NPU Metrics' }, [llc]);
        const card = createUnit('Card', { cardName: 'rank0' }, [npuMetrics]);
        const session = { units: [card] } as Partial<Session> as Session;

        const { unitOptions } = getUnitsFilterOptions(session);
        expect(getUnitFilterName(llc)).toBe('LLC');

        doUnitsFilter(session.units, [optionValue(unitOptions, 'NPU Metrics / LLC')]);

        expect(card.isDisplay).toBe(true);
        expect(npuMetrics.isDisplay).toBe(true);
        expect(llc.isDisplay).toBe(true);
        expect(counter.isDisplay).toBe(true);
        expect(card.isExpanded).toBe(true);
        expect(npuMetrics.isExpanded).toBe(true);
        expect(llc.isExpanded).toBe(true);
        expect(counter.isExpanded).toBe(false);
    });

    it('hides the whole metrics branch when no selected name matches', () => {
        const counter = createUnit('Counter', { threadName: 'HBM 0/Read' });
        const hbm = createUnit('Label', { processName: 'HBM (14083671101)' }, [counter]);
        const npuMetrics = createUnit('Label', { processName: 'NPU Metrics' }, [hbm]);
        const card = createUnit('Card', { cardName: 'rank0' }, [npuMetrics]);

        doUnitsFilter([card], ['Missing metric']);

        expect(card.isDisplay).toBe(false);
        expect(npuMetrics.isDisplay).toBe(false);
        expect(hbm.isDisplay).toBe(false);
        expect(counter.isDisplay).toBe(false);
    });
});

describe('UnitsFilter fine-grained filtering', () => {
    it('normalizes process id suffix consistently', () => {
        expect(normalizeUnitFilterName('LLC (14083671201)')).toBe('LLC');
        expect(normalizeUnitFilterName('NPU_MEM')).toBe('NPU_MEM');
        expect(normalizeUnitFilterName('AI Core Freq (3)')).toBe('AI Core Freq');
    });

    it('searches hierarchy labels with a case-insensitive substring match', () => {
        expect(filterOptionByLabel('llc miss', { label: 'PyTorch / CANN / LLC Miss' })).toBe(true);
        expect(filterOptionByLabel('socket 1', { label: 'NPU Metrics / Socket 0' })).toBe(false);
    });

    it('builds hierarchy options for nested lanes and counter leaves', () => {
        const counter = createUnit('Counter', { threadName: 'LLC Miss' });
        const thread = createUnit('Thread', { threadName: 'CANN' }, [counter]);
        const process = createUnit('Process', { processName: 'worker (123)' }, [thread]);
        const label = createUnit('Label', { processName: 'PyTorch' }, [process]);
        const session = { units: [createCard('rank0', [label])] } as Partial<Session> as Session;

        const { unitOptions } = getUnitsFilterOptions(session);

        expect(unitOptions.map(option => option.label)).toEqual([
            'PyTorch',
            'PyTorch / worker',
            'PyTorch / worker / CANN',
            'PyTorch / worker / CANN / LLC Miss',
        ]);
        expect(getUnitFilterName(counter)).toBe('LLC Miss');
    });

    it('gives repeated sibling names distinct values and labels', () => {
        const firstWorker = createUnit('Thread', { threadName: 'worker', threadId: '1' });
        const secondWorker = createUnit('Thread', { threadName: 'worker', threadId: '2' });
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [firstWorker, secondWorker]);
        const session = { units: [createCard('rank0', [pytorch])] } as Partial<Session> as Session;

        const { unitOptions } = getUnitsFilterOptions(session);
        const workerOptions = unitOptions.filter(option => option.label.startsWith('PyTorch / worker'));

        expect(workerOptions.map(option => option.label)).toEqual([
            'PyTorch / worker [1]',
            'PyTorch / worker [2]',
        ]);
        expect(new Set(workerOptions.map(option => option.value)).size).toBe(2);
    });

    it('skips unnamed structural lanes but keeps their named descendants', () => {
        const counter = createUnit('Counter', { threadName: 'LLC Miss' });
        const unnamedThread = createUnit('Thread', { threadName: '' }, [counter]);
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [unnamedThread]);
        const session = { units: [createCard('rank0', [pytorch])] } as Partial<Session> as Session;

        const { unitOptions } = getUnitsFilterOptions(session);

        expect(unitOptions.map(option => option.label)).toEqual([
            'PyTorch',
            'PyTorch / LLC Miss',
        ]);
    });

    it('keeps only a selected leaf, its ancestors, and its descendants', () => {
        const selectedCounter = createUnit('Counter', { threadName: 'LLC Miss' });
        const selectedThread = createUnit('Thread', { threadName: 'CANN' }, [selectedCounter]);
        const unrelatedThread = createUnit('Thread', { threadName: 'Python GC' });
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [selectedThread, unrelatedThread]);
        const card = createCard('rank0', [pytorch]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'PyTorch / CANN / LLC Miss')]);

        expect(card.isDisplay).toBe(true);
        expect(pytorch.isDisplay).toBe(true);
        expect(selectedThread.isDisplay).toBe(true);
        expect(selectedCounter.isDisplay).toBe(true);
        expect(unrelatedThread.isDisplay).toBe(false);
    });

    it('keeps the complete subtree when a parent lane is selected', () => {
        const firstThread = createUnit('Thread', { threadName: 'CANN' });
        const secondThread = createUnit('Thread', { threadName: 'Python GC' });
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [firstThread, secondThread]);
        const unrelatedCounter = createUnit('Counter', { threadName: 'CPU Frequency' });
        const unrelated = createUnit('Label', { processName: 'NPU Metrics' }, [unrelatedCounter]);
        const card = createCard('rank0', [pytorch, unrelated]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'PyTorch')]);

        expect(pytorch.isDisplay).toBe(true);
        expect(firstThread.isDisplay).toBe(true);
        expect(secondThread.isDisplay).toBe(true);
        expect(unrelated.isDisplay).toBe(false);
        expect(unrelatedCounter.isDisplay).toBe(false);
    });

    it('expands collapsed ancestors of a deep lane added on top of a selected parent', () => {
        const threadState = createUnit('Thread State', { threadName: 'Thread State' });
        const cann = createUnit('Thread', { threadName: 'CANN' }, [threadState]);
        const pythonGc = createUnit('Thread', { threadName: 'Python GC' });
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [cann, pythonGc]);
        const card = createCard('rank0', [pytorch]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        const pytorchKey = optionValue(unitOptions, 'PyTorch');
        const threadStateKey = optionValue(unitOptions, 'PyTorch / CANN / Thread State');

        doUnitsFilter(session.units, [pytorchKey]);
        expect(cann.isDisplay).toBe(true);
        expect(cann.isExpanded).toBe(false);

        doUnitsFilter(session.units, [pytorchKey, threadStateKey]);

        expect(pytorch.isDisplay).toBe(true);
        expect(pytorch.isExpanded).toBe(true);
        expect(cann.isDisplay).toBe(true);
        expect(cann.isExpanded).toBe(true);
        expect(threadState.isDisplay).toBe(true);
        expect(pythonGc.isDisplay).toBe(true);
        expect(pythonGc.isExpanded).toBe(false);
    });

    it('shows the union of multiple selected leaf lanes', () => {
        const cann = createUnit('Thread', { threadName: 'CANN' });
        const pythonGc = createUnit('Thread', { threadName: 'Python GC' });
        const osRuntime = createUnit('Thread', { threadName: 'OS Runtime API' });
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [cann, pythonGc, osRuntime]);
        const card = createCard('rank0', [pytorch]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        doUnitsFilter(session.units, [
            optionValue(unitOptions, 'PyTorch / CANN'),
            optionValue(unitOptions, 'PyTorch / OS Runtime API'),
        ]);

        expect(cann.isDisplay).toBe(true);
        expect(pythonGc.isDisplay).toBe(false);
        expect(osRuntime.isDisplay).toBe(true);
    });

    it('combines card and lane filters by intersection', () => {
        const rank0Pytorch = createUnit('Label', { processName: 'PyTorch' }, [
            createUnit('Thread', { threadName: 'CANN' }),
        ]);
        const rank1Pytorch = createUnit('Label', { processName: 'PyTorch' }, [
            createUnit('Thread', { threadName: 'CANN' }),
        ]);
        const rank0 = createCard('rank0', [rank0Pytorch]);
        const rank1 = createCard('rank1', [rank1Pytorch]);
        const session = {
            units: [rank0, rank1],
            singleLinkLine: {},
        } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        startFilter(session, ['rank0'], [optionValue(unitOptions, 'PyTorch / CANN')]);

        expect(rank0.isDisplay).toBe(true);
        expect(rank1.isDisplay).toBe(false);
        expect(rank0Pytorch.isDisplay).toBe(true);
    });

    it('reuses logical lane keys across cards when no card filter is selected', () => {
        const rank0Thread = createUnit('Thread', { threadName: 'CANN' });
        const rank1Thread = createUnit('Thread', { threadName: 'CANN' });
        const rank0 = createCard('rank0', [createUnit('Label', { processName: 'PyTorch' }, [rank0Thread])]);
        const rank1 = createCard('rank1', [createUnit('Label', { processName: 'PyTorch' }, [rank1Thread])]);
        const session = { units: [rank0, rank1] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        const cannOptions = unitOptions.filter(option => option.label === 'PyTorch / CANN');
        expect(cannOptions).toHaveLength(1);

        doUnitsFilter(session.units, [cannOptions[0].value]);

        expect(rank0.isDisplay).toBe(true);
        expect(rank1.isDisplay).toBe(true);
        expect(rank0Thread.isDisplay).toBe(true);
        expect(rank1Thread.isDisplay).toBe(true);
    });

    it('handles empty data without creating options or throwing', () => {
        const session = { units: [] } as Partial<Session> as Session;

        expect(getUnitsFilterOptions(session)).toEqual({ cardOptions: [], unitOptions: [], unitCount: 0 });
        expect(() => doUnitsFilter(session.units, ['missing-key'])).not.toThrow();
    });

    it('reads lane names from threadName for LLC Cache and processName for Process', () => {
        const llcCache = createUnit('LLC Cache', { threadName: 'LLC Cache', processName: 'worker (123)' });
        const process = createUnit('Process', { threadName: 'CANN', processName: 'worker (123)' });

        expect(getUnitFilterName(llcCache)).toBe('LLC Cache');
        expect(getUnitFilterName(process)).toBe('worker');

        const thread = createUnit('Thread', { threadName: 'CANN' }, [llcCache]);
        const session = { units: [createCard('rank0', [thread])] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        expect(unitOptions.map(option => option.label)).toContain('CANN / LLC Cache');
    });

    it('expands a leaf thread that has no child lanes but multi-level slices', () => {
        const collapseAction = jest.fn();
        const leafThread = createUnit('Thread', { threadName: 'CANN' });
        leafThread.children = undefined;
        leafThread.collapseAction = collapseAction;
        leafThread.onceExpand = false;
        const card = createCard('rank0', [leafThread]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'CANN')]);

        expect(leafThread.isDisplay).toBe(true);
        expect(leafThread.isExpanded).toBe(true);
        expect(leafThread.onceExpand).toBeUndefined();
        expect(collapseAction).toHaveBeenCalledWith(leafThread);
    });

    it('keeps non-collapsible leaf lanes collapsed and draggable when filtered', () => {
        const counter = createUnit('Counter', { threadName: 'Bandwidth' });
        counter.collapsible = false;
        const cann = createUnit('Thread', { threadName: 'CANN' }, [counter]);
        const card = createCard('rank0', [cann]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'CANN / Bandwidth')]);

        expect(cann.isDisplay).toBe(true);
        expect(cann.isExpanded).toBe(true);
        expect(counter.isDisplay).toBe(true);
        expect(counter.isExpanded).toBe(false);
    });

    it('labels counter lanes with their unit and searches the rendered name', () => {
        const bandwidth = createUnit('Counter', {
            metaType: 'UB', threadName: 'Bandwidth', dataType: ['B/s'],
        });
        const cann = createUnit('Thread', { threadName: 'CANN' }, [bandwidth]);
        const session = { units: [createCard('rank0', [cann])] } as Partial<Session> as Session;

        const { unitOptions } = getUnitsFilterOptions(session);
        const option = unitOptions.find(item => item.label === 'CANN / Bandwidth (B/s)');

        expect(option).toBeDefined();
        expect(filterOptionByLabel('bandwidth (b/s)', option)).toBe(true);
        expect(filterOptionByLabel('cann / bandwidth', option)).toBe(true);
    });

    it('keeps same-named threads under anonymous processes independently filterable', () => {
        const workerA = createUnit('Thread', { threadName: 'worker', threadId: '1' });
        const workerB = createUnit('Thread', { threadName: 'worker', threadId: '2' });
        const processA = createUnit('Process', { processName: ' (101)' }, [workerA]);
        const processB = createUnit('Process', { processName: ' (102)' }, [workerB]);
        const card = createCard('rank0', [processA, processB]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        expect(unitOptions.map(option => option.label)).toEqual(['worker [1]', 'worker [2]']);
        expect(unitOptions[0].value).not.toBe(unitOptions[1].value);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'worker [1]')]);

        expect(processA.isDisplay).toBe(true);
        expect(workerA.isDisplay).toBe(true);
        expect(processB.isDisplay).toBe(false);
        expect(workerB.isDisplay).toBe(false);
    });

    it('does not expand or collapse lanes of cards excluded by the card filter', () => {
        const rank0Thread = createUnit('Thread', { threadName: 'CANN' });
        const rank0 = createCard('rank0', [createUnit('Label', { processName: 'PyTorch' }, [rank0Thread])]);
        const rank1Collapse = jest.fn();
        const rank1Thread = createUnit('Thread', { threadName: 'CANN' });
        rank1Thread.collapseAction = rank1Collapse;
        const rank1 = createCard('rank1', [createUnit('Label', { processName: 'PyTorch' }, [rank1Thread])]);
        const session = {
            units: [rank0, rank1],
            singleLinkLine: {},
        } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        startFilter(session, ['rank0'], [optionValue(unitOptions, 'PyTorch / CANN')]);

        expect(rank0.isDisplay).toBe(true);
        expect(rank0Thread.isDisplay).toBe(true);
        expect(rank1.isDisplay).toBe(false);
        expect(rank1Thread.isExpanded).toBe(false);
        expect(rank1Collapse).not.toHaveBeenCalled();
    });

    it('excludes hidden cards and lanes from options and filtering', () => {
        const visibleThread = createUnit('Thread', { threadName: 'CANN' });
        const hiddenThread = createUnit('Thread', { threadName: 'CANN' });
        hiddenThread.isUnitVisible = false;
        const hiddenProcess = createUnit('Process', { processName: 'hidden process' }, [
            createUnit('Thread', { threadName: 'Python GC' }),
        ]);
        hiddenProcess.isUnitVisible = false;
        const pytorch = createUnit('Label', { processName: 'PyTorch' }, [hiddenThread, visibleThread, hiddenProcess]);
        const rank0 = createCard('rank0', [pytorch]);
        const hiddenCard = createCard('rankHidden', [
            createUnit('Thread', { threadName: 'Hidden Only Lane' }),
        ]);
        hiddenCard.isUnitVisible = false;
        const multiDeviceHiddenCard = createCard('rankMultiHidden', [
            createUnit('Thread', { threadName: 'Multi Hidden Lane' }),
        ]);
        multiDeviceHiddenCard.isMultiDeviceHidden = true;
        const session = {
            units: [rank0, hiddenCard, multiDeviceHiddenCard],
            singleLinkLine: {},
        } as Partial<Session> as Session;

        const { cardOptions, unitOptions } = getUnitsFilterOptions(session);

        expect(cardOptions).toEqual([{ label: 'rank0', value: 'rank0' }]);
        expect(unitOptions.map(option => option.label)).toEqual([
            'PyTorch',
            'PyTorch / CANN',
        ]);

        startFilter(session, [], [optionValue(unitOptions, 'PyTorch / CANN')]);

        expect(pytorch.isDisplay).toBe(true);
        expect(visibleThread.isDisplay).toBe(true);
        expect(hiddenThread.isExpanded).toBe(false);
        expect(hiddenThread.isDisplay).toBe(true);
    });

    it('lists merged lanes instead of merged-away source lanes', () => {
        const sourceA = createUnit('Thread', { threadName: 'Stream 2', threadId: '2' });
        sourceA.isMerged = true;
        const sourceB = createUnit('Thread', { threadName: 'Stream 3', threadId: '3' });
        sourceB.isMerged = true;
        const merged = createUnit('Thread', { threadName: 'Stream Merged (2, 3)', threadIdList: ['2', '3'] });
        const hardware = createUnit('Label', { processName: 'Ascend Hardware' }, [sourceA, sourceB, merged]);
        const card = createCard('rank0', [hardware]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        expect(unitOptions.map(option => option.label)).toEqual([
            'Ascend Hardware',
            'Ascend Hardware / Stream Merged (2, 3)',
        ]);

        doUnitsFilter(session.units, [optionValue(unitOptions, 'Ascend Hardware / Stream Merged (2, 3)')]);

        expect(hardware.isDisplay).toBe(true);
        expect(merged.isDisplay).toBe(true);
    });

    it('drops stale selections after unmerging and restores the source lanes', () => {
        const sourceA = createUnit('Thread', { threadName: 'Stream 2' });
        sourceA.isMerged = true;
        const sourceB = createUnit('Thread', { threadName: 'Stream 3' });
        sourceB.isMerged = true;
        const merged = createUnit('Thread', { threadName: 'Stream Merged (2, 3)' });
        const hardware = createUnit('Label', { processName: 'Ascend Hardware' }, [merged, sourceA, sourceB]);
        const card = createCard('rank0', [hardware]);
        const session = {
            units: [card],
            singleLinkLine: {},
        } as Partial<Session> as Session;

        const before = getUnitsFilterOptions(session);
        expect(before.unitOptions.map(option => option.label)).toEqual([
            'Ascend Hardware',
            'Ascend Hardware / Stream Merged (2, 3)',
        ]);
        const mergedKey = optionValue(before.unitOptions, 'Ascend Hardware / Stream Merged (2, 3)');
        startFilter(session, [], [mergedKey]);
        expect(merged.isDisplay).toBe(true);

        // Unmerge: the merged lane is removed and the source lanes become visible again.
        hardware.children = [sourceA, sourceB];
        sourceA.isMerged = false;
        sourceB.isMerged = false;
        const after = getUnitsFilterOptions(session);
        expect(after.unitOptions.map(option => option.label)).toEqual([
            'Ascend Hardware',
            'Ascend Hardware / Stream 2',
            'Ascend Hardware / Stream 3',
        ]);

        const pruned = pruneSelectionByOptions([mergedKey], after.unitOptions);
        expect(pruned).toEqual([]);
        startFilter(session, [], pruned);
        expect(card.isDisplay).toBe(true);
        expect(sourceA.isDisplay).toBe(true);
        expect(sourceB.isDisplay).toBe(true);
    });

    it('prunes selections that no longer have options', () => {
        const options = [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }];
        const selection = ['a', 'b'];

        expect(pruneSelectionByOptions([], options)).toEqual([]);
        expect(pruneSelectionByOptions(selection, options)).toBe(selection);
        expect(pruneSelectionByOptions(['a', 'missing', 'b'], options)).toEqual(['a', 'b']);
        expect(pruneSelectionByOptions(['missing'], options)).toEqual([]);
    });

    it('exposes Thread State as its own filterable lane alongside LLC Cache', () => {
        const threadState = createUnit('Thread State', { threadName: 'Thread State' });
        const llcCache = createUnit('LLC Cache', { threadName: 'LLC Cache' });
        const thread = createUnit('Thread', { threadName: 'CANN' }, [threadState, llcCache]);
        const card = createCard('rank0', [thread]);
        const session = { units: [card] } as Partial<Session> as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        const labels = unitOptions.map(option => option.label);

        expect(labels).toContain('CANN / Thread State');
        expect(labels).toContain('CANN / LLC Cache');

        doUnitsFilter(session.units, [optionValue(unitOptions, 'CANN / Thread State')]);

        expect(threadState.isDisplay).toBe(true);
        expect(llcCache.isDisplay).toBe(false);
        expect(thread.isDisplay).toBe(true);
    });

    it('builds card options with dedup, skipping empty and multi-device-hidden cards', () => {
        const rank0 = createCard('rank0', [createUnit('Thread', { threadName: 'CANN' })]);
        const rank0Duplicate = createCard('rank0', []);
        const unnamedCard = createCard('', []);
        const hiddenCard = createCard('rankHidden', []);
        hiddenCard.isMultiDeviceHidden = true;
        const session = {
            units: [rank0, rank0Duplicate, unnamedCard, hiddenCard],
        } as Partial<Session> as Session;

        const { cardOptions } = getUnitsFilterOptions(session);

        expect(cardOptions).toEqual([{ label: 'rank0', value: 'rank0' }]);
    });

    it('keeps every unit displayed when neither card nor lane is selected', () => {
        const thread = createUnit('Thread', { threadName: 'CANN' });
        thread.isDisplay = false;
        const card = createCard('rank0', [thread]);
        card.isDisplay = false;
        const session = {
            units: [card],
            singleLinkLine: {},
        } as Partial<Session> as Session;

        startFilter(session, [], []);

        expect(card.isDisplay).toBe(true);
        expect(thread.isDisplay).toBe(true);
    });
});

describe('PMU event filtering', () => {
    const createPmuCard = (cpuCount: number, cardName = 'rank0'): InsightUnit => {
        const cpus = Array.from({ length: cpuCount }, (_, cpu) => {
            const names = cpu === cpuCount - 1 ? ['cycles', 'task-clock', 'last-cpu-event'] : ['cycles', 'task-clock'];
            const counters = names.map(eventName => createUnit('Counter', {
                metaType: 'PMU_COUNTER',
                threadName: eventName,
                pmu: { kind: 'event', cpu, eventName },
            }));
            return createUnit('Label', {
                metaType: 'PMU_COUNTER', processName: `CPU ${cpu}`, pmu: { kind: 'cpu', cpu },
            }, counters);
        });
        const pmu = createUnit('Label', {
            metaType: 'PMU_COUNTER', processName: 'PMU', pmu: { kind: 'group' },
        }, cpus);
        return createUnit('Card', { cardName }, [createUnit('Label', { processName: 'CPU Metrics' }, [pmu])]);
    };
    const cpuUnits = (card: InsightUnit): InsightUnit[] => card.children?.[0].children?.[0].children ?? [];

    it('lists distinct events across all 201 CPUs without CPU labels', () => {
        const card = createPmuCard(201);
        const { unitOptions } = getUnitsFilterOptions({ units: [card] } as Session);
        expect(unitOptions.map(option => option.label)).toEqual([
            'CPU Metrics',
            'CPU Metrics / PMU',
            'CPU Metrics / PMU / cycles',
            'CPU Metrics / PMU / task-clock',
            'CPU Metrics / PMU / last-cpu-event',
        ]);
        expect(getUnitFilterName(cpuUnits(card)[0])).toBe('');
    });

    it('keeps CPUs collapsed when only the PMU group is selected', () => {
        const card = createPmuCard(201);
        const session = { units: [card] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        startFilter(session, [], [optionValue(unitOptions, 'CPU Metrics / PMU')]);

        expect(card.isDisplay).toBe(true);
        expect(card.children?.[0].isExpanded).toBe(true);
        for (const cpu of cpuUnits(card)) {
            expect(cpu.isDisplay).toBe(true);
            expect(cpu.isExpanded).toBe(false);
            expect(cpu.children?.every(event => event.isDisplay)).toBe(true);
        }
    });

    it('keeps the selected event and its ancestors on every CPU, then restores every lane when cleared', () => {
        const card = createPmuCard(201);
        const session = { units: [card] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        startFilter(session, [], [optionValue(unitOptions, 'CPU Metrics / PMU / cycles')]);
        expect(card.isDisplay).toBe(true);
        expect(card.children?.[0].isExpanded).toBe(true);
        for (const cpu of cpuUnits(card)) {
            expect(cpu.isDisplay).toBe(true);
            expect(cpu.isExpanded).toBe(true);
            expect(cpu.children?.filter(event => event.isDisplay).map(getUnitFilterName)).toEqual(['cycles']);
        }
        startFilter(session, [], []);
        for (const cpu of cpuUnits(card)) {
            expect(cpu.children?.every(event => event.isDisplay)).toBe(true);
        }
    });

    it('hides CPUs without the selected event and respects the selected card', () => {
        const first = createPmuCard(201, 'rank0');
        const second = createPmuCard(2, 'rank1');
        const session = { units: [first, second] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        startFilter(session, ['rank0'], [optionValue(unitOptions, 'CPU Metrics / PMU / last-cpu-event')]);
        expect(first.isDisplay).toBe(true);
        expect(second.isDisplay).toBe(false);
        expect(cpuUnits(first).filter(cpu => cpu.isDisplay).map(cpu => cpu.metadata.processName)).toEqual(['CPU 200']);
        expect(cpuUnits(first)[200].children?.filter(event => event.isDisplay).map(getUnitFilterName)).toEqual(['last-cpu-event']);
    });

    it('supports selecting hardware and software events together across sources', () => {
        const cards = [createPmuCard(2, 'rank0'), createPmuCard(3, 'rank1')];
        const session = { units: cards } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        const cyclesKey = optionValue(unitOptions, 'CPU Metrics / PMU / cycles');
        const taskClockKey = optionValue(unitOptions, 'CPU Metrics / PMU / task-clock');
        startFilter(session, [], [cyclesKey, taskClockKey]);
        for (const card of cards) {
            expect(card.isDisplay).toBe(true);
            for (const cpu of cpuUnits(card)) {
                expect(cpu.children?.filter(event => event.isDisplay).map(getUnitFilterName)).toEqual(['cycles', 'task-clock']);
            }
        }
    });
});

describe('Nsight lane filtering', () => {
    const report = (): Record<'card' | 'gpu' | 'otherGpu' | 'hidden' | 'placeholder' | 'threads' |
    'api' | 'nvtx' | 'pytorch' | 'stream' | 'overview', InsightUnit> => {
        const group = (processName: string, children: InsightUnit[], metaType = 'NSYS_GROUP'): InsightUnit =>
            createUnit('Process', { processName, metaType }, children);
        const api = createUnit('Thread', { threadName: 'CUDA API', nsysTrackKind: 'cuda_api' });
        const nvtx = createUnit('Thread', { threadName: 'CUDA API', nsysTrackKind: 'nvtx' });
        const pytorch = createUnit('Thread', { threadName: 'PyTorch', nsysTrackKind: 'nvtx' });
        const threads = group('Threads', [group('[432] python', [api, nvtx, pytorch])]);
        const stream = createUnit('Thread', { threadName: 'Stream 7', nsysTrackKind: 'gpu_stream' });
        const overview = createUnit('Thread', { threadName: '[All Streams]', metaType: 'NSYS_ALL_STREAMS' });
        const gpu = group('CUDA Hardware (GPU 0)', [group('Context 1', [overview, stream])], 'NSYS_GPU');
        const otherGpu = group('CUDA Hardware (GPU 1)', [], 'NSYS_GPU');
        const hidden = group('[433] worker', []);
        hidden.isUnitVisible = false;
        const placeholder = createUnit('Empty', { count: 1 });
        const processes = group('Processes', [group('[432] python', [gpu, otherGpu, threads]), hidden, placeholder]);
        const card = createUnit('Card', { cardName: 'GPU report' }, [processes]);
        card.projectType = ProjectType.NSYS_REP;
        return { card, gpu, otherGpu, hidden, placeholder, threads, api, nvtx, pytorch, stream, overview };
    };

    it('only offers categories present in the imported report', () => {
        const { card, gpu, nvtx, api } = report();
        const session = { units: [card] } as Session;
        card.children = [nvtx];
        expect(getUnitsFilterOptions(session).unitOptions.map(option => option.label)).toEqual([]);
        card.children = [nvtx, gpu];
        expect(getUnitsFilterOptions(session).unitOptions.map(option => option.label)).toEqual(['CUDA Hardware']);
        card.children = [nvtx, api];
        expect(getUnitsFilterOptions(session).unitOptions.map(option => option.label)).toEqual(['CUDA API']);
    });

    it('filters all GPU devices or real API tracks while retaining hidden process state', () => {
        const { card, gpu, otherGpu, hidden, placeholder, threads, api, nvtx, stream, overview } = report();
        const session = { units: [card] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        expect(unitOptions.map(option => option.label)).toEqual(['CUDA Hardware', 'CUDA API']);
        const hardware = optionValue(unitOptions, 'CUDA Hardware');
        const cudaApi = optionValue(unitOptions, 'CUDA API');

        startFilter(session, [], [hardware]);
        expect([gpu, otherGpu, stream, overview].every(unit => unit.isDisplay)).toBe(true);
        expect(threads.isDisplay).toBe(false);
        startFilter(session, [], [cudaApi]);
        expect([card, threads, api].every(unit => unit.isDisplay)).toBe(true);
        expect([gpu, otherGpu, nvtx].every(unit => !unit.isDisplay)).toBe(true);
        startFilter(session, [], [hardware, cudaApi]);
        expect([gpu, otherGpu, api, placeholder].every(unit => unit.isDisplay)).toBe(true);
        expect(hidden.isUnitVisible).toBe(false);
        startFilter(session, [], []);
        expect(nvtx.isDisplay).toBe(true);
        expect(placeholder.isDisplay).toBe(true);
        expect(hidden.isUnitVisible).toBe(false);
    });

    it('keeps profiling choices scoped to their source on mixed imports', () => {
        const { card, pytorch, gpu, api } = report();
        const torch = createCollapsedThread('PyTorch');
        const npu = createUnit('Card', { cardName: 'rank0' }, [createUnit('Process', { processName: 'Process 1' }, [torch])]);
        const session = { units: [card, npu] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        expect(unitOptions.map(option => option.label)).toEqual(['CUDA Hardware', 'CUDA API', 'Process 1', 'Process 1 / PyTorch']);
        const hardware = optionValue(unitOptions, 'CUDA Hardware');
        const profiling = optionValue(unitOptions, 'Process 1 / PyTorch');
        startFilter(session, [], [profiling]);
        expect(npu.isDisplay && torch.isDisplay).toBe(true);
        expect(card.isDisplay || pytorch.isDisplay).toBe(false);
        startFilter(session, [], [hardware, profiling]);
        expect([npu, torch, card, gpu].every(unit => unit.isDisplay)).toBe(true);
        expect(pytorch.isDisplay || api.isDisplay).toBe(false);
        startFilter(session, ['rank0'], [hardware, profiling]);
        expect(card.isDisplay).toBe(false);
        expect(npu.isDisplay).toBe(true);
    });

    it('distinguishes an identically named profiling lane from the CUDA API category', () => {
        const { card, api, nvtx } = report();
        const thread = createCollapsedThread('CUDA API');
        const npu = createCard('rank0', [thread]);
        const session = { units: [card, npu] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);

        startFilter(session, [], [optionValue(unitOptions, 'CUDA API [1]')]);
        expect(api.isDisplay).toBe(true);
        expect(nvtx.isDisplay || npu.isDisplay).toBe(false);
        startFilter(session, [], [optionValue(unitOptions, 'CUDA API [2]')]);
        expect(thread.isDisplay && npu.isDisplay).toBe(true);
        expect(card.isDisplay).toBe(false);
    });

    it('keeps a pinned GPU stream scoped to the selected cards', () => {
        const { card, gpu, stream } = report();
        const torch = createCollapsedThread('PyTorch');
        const npu = createUnit('Card', { cardName: 'rank0' }, [torch]);
        const session = { units: [card, npu], pinnedUnits: [stream, torch] } as Session;
        const { unitOptions } = getUnitsFilterOptions(session);
        const categories = [optionValue(unitOptions, 'CUDA Hardware'), optionValue(unitOptions, 'PyTorch')];
        expect(visiblePinnedUnits(session)).toEqual([stream, torch]);

        startFilter(session, ['rank0'], categories);
        expect(visiblePinnedUnits(session)).toEqual([torch]);
        expect(gpu.isExpanded).toBe(false);
        startFilter(session, ['GPU report'], categories);
        expect(visiblePinnedUnits(session)).toEqual([stream]);
        startFilter(session, ['rank0'], []);
        expect(visiblePinnedUnits(session)).toEqual([torch]);
        startFilter(session, [], []);
        expect(visiblePinnedUnits(session)).toEqual([stream, torch]);
    });
});

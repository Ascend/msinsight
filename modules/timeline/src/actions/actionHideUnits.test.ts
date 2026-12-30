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
import { message } from 'antd';
import { runInAction } from 'mobx';
import { useSelectUnits } from '../components/ChartContainer/Units/hooks/useSelectUnit';
import { useJumpTarget } from '../components/ChartContainer/Units/hooks/useLocate';
import { pinnedUnitOrder } from '../components/ChartContainer/unitPin';
import { preOrderFlatten } from '../entity/common';
import type { ThreadMetaData } from '../entity/data';
import { chart, unit, UnitHeight, ProjectType, type InsightUnit } from '../entity/insight';
import { Session } from '../entity/session';
import { hideSiblingUnits } from '../insight/units/hiddenUnits';
import { hasOnlyEventCards } from '../utils/cardCapabilities';
import { getAutoKey } from '../utils/dataAutoKey';
import { actionHideUnits, actionShowHiddenUnits } from './actionHideUnits';
import { actionMergeUnits } from './actionMergeUnits';

const dataSource: DataSource = {
    remote: '', port: 0, projectName: '', dataPath: [], projectPath: [], children: [],
};
const ParentUnit = unit({ name: 'Process' });
const ThreadTestUnit = unit<ThreadMetaData>({
    name: 'Thread',
    chart: chart({
        type: 'stackStatus',
        height: UnitHeight.STANDARD,
        mapFunc: async () => [],
        config: { rowHeight: UnitHeight.STANDARD, isCollapse: false },
    }),
});

const createStream = (threadId: string): InsightUnit => new ThreadTestUnit({
    dataSource,
    cardId: '0',
    dbPath: '',
    metaType: 'Ascend Hardware',
    processId: '1',
    processName: 'Ascend Hardware',
    threadId,
    threadName: `Stream ${threadId}`,
    groupNameValue: '',
    rankList: [],
});

const createLanes = (): { session: Session; parent: InsightUnit; streams: InsightUnit[] } => {
    const parent = new ParentUnit({ dataSource });
    const streams = [createStream('1'), createStream('2')];
    parent.children = streams;
    return { session: new Session({ units: [parent] }), parent, streams };
};

const select = (session: Session, selectedUnit: InsightUnit): void => {
    runInAction(() => { session.selectedUnits = [selectedUnit]; });
};

describe('restoring hidden lanes', () => {
    afterEach(() => jest.restoreAllMocks());

    it('reveals the matching default-hidden process on jump and preserves manual hiding', () => {
        const root = new ParentUnit({ dataSource });
        const processes = [new ParentUnit({ dataSource }), new ParentUnit({ dataSource })];
        const targets = processes.map((process, index) => {
            const stream = createStream(String(index));
            process.children = [stream];
            return stream;
        });
        root.children = processes;
        const session = new Session({ units: [root] });
        hideSiblingUnits(root.children, processes, 'initial');
        const placeholder = root.children[2];
        const jump = (target: InsightUnit): boolean => {
            const onSuccess = jest.fn();
            runInAction(() => { session.locateUnit = { target: lane => lane === target, onSuccess }; });
            const dom = document.createElement('div');
            dom.scrollTo = jest.fn();
            const { unmount } = renderHook(() => useJumpTarget(session, session.units, true, { preOrderFlatten, options: {} }, dom));
            unmount();
            return onSuccess.mock.calls.length > 0;
        };

        expect(jump(targets[1])).toBe(true);
        expect(session.selectedUnits).toEqual([targets[1]]);
        expect(processes[1].isExpanded).toBe(true);
        expect(targets[1].isUnitVisible).toBe(true);
        expect(targets[0].isUnitVisible).toBe(false);
        expect(placeholder.metadata.count).toBe(1);
        expect(jump(targets[0])).toBe(true);
        expect(root.children).not.toContain(placeholder);
        select(session, processes[0]);
        actionHideUnits.perform(session);
        jest.spyOn(message, 'warn').mockImplementation((() => () => {}) as any);
        expect(jump(targets[0])).toBe(false);
        expect(targets[0].isUnitVisible).toBe(false);
    });

    it('keeps hidden processes out of an expanded pinned parent while retaining its placeholder', () => {
        const { parent, streams } = createLanes();
        parent.isExpanded = true;
        hideSiblingUnits(parent.children as InsightUnit[], [streams[1]], 'initial');
        const pinned = pinnedUnitOrder.preOrderFlatten([parent], 0, pinnedUnitOrder.options);
        expect(pinned.map(lane => lane.name)).toEqual(['Process', 'Thread', 'Empty']);
        expect(pinned[1]).toBe(streams[0]);
    });

    it('keeps Events View as the only option when hiding a GPU report adds a root placeholder', () => {
        const Card = unit({ name: 'Card' });
        const cards = [new Card({ dataSource }, ProjectType.NSYS_REP), new Card({ dataSource }, ProjectType.NSYS_REP)];
        const session = new Session({ units: cards });
        select(session, cards[0]);
        actionHideUnits.perform(session);
        expect(session.units.some(lane => lane.name === 'Empty')).toBe(true);
        expect(hasOnlyEventCards(session.units)).toBe(true);
        expect(hasOnlyEventCards([...session.units, new Card({ dataSource }, ProjectType.DB)])).toBe(false);
        expect(hasOnlyEventCards([])).toBe(false);
    });

    it.each([0, 1])('allows hiding and merging after checking stream %i first', (firstIndex) => {
        const { session, parent, streams } = createLanes();
        const warning = jest.spyOn(message, 'warning');
        select(session, streams[0]);
        actionHideUnits.perform(session);
        const emptyUnit = parent.children?.find(child => child.name === 'Empty') as InsightUnit;
        expect(emptyUnit).toBeDefined();
        expect(streams[0].isUnitVisible).toBe(false);
        select(session, emptyUnit);

        actionShowHiddenUnits.perform(session);

        expect(parent.children).not.toContain(emptyUnit);
        expect(streams[0].isUnitVisible).toBe(true);
        const { result } = renderHook(() => useSelectUnits(session));
        result.current(streams[firstIndex]);
        expect(actionHideUnits.visible(session)).toBe(true);
        expect(session.selectedUnits).toEqual([streams[firstIndex]]);
        expect(session.selectedUnitKeys).toEqual([getAutoKey(streams[firstIndex])]);

        result.current(streams[1 - firstIndex]);
        actionMergeUnits.perform(session);

        expect(warning).not.toHaveBeenCalled();
        expect(streams.every(stream => stream.isMerged)).toBe(true);
        expect(session.mergedThreadData.mergedThreadGroupList).toEqual([
            { cardId: '0', processId: '1', threadIds: expect.arrayContaining(['1', '2']) },
        ]);
    });

    it('clears the removed root placeholder from the selection and selection keys', () => {
        const { session, parent } = createLanes();
        select(session, parent);
        actionHideUnits.perform(session);
        const emptyUnit = session.units.find(child => child.name === 'Empty') as InsightUnit;
        expect(emptyUnit).toBeDefined();
        select(session, emptyUnit);

        actionShowHiddenUnits.perform(session);

        expect(session.units).toEqual([parent]);
        expect(parent.isUnitVisible).toBe(true);
        expect(parent.children?.every(child => child.isUnitVisible)).toBe(true);
        expect(session.selectedUnits).toEqual([]);
        expect(session.selectedUnitKeys).toEqual([]);
    });

    it('keeps the parent selected when restoring its hidden children', () => {
        const { session, parent, streams } = createLanes();
        select(session, streams[0]);
        actionHideUnits.perform(session);
        select(session, parent);

        actionShowHiddenUnits.perform(session);

        expect(parent.children).toEqual(streams);
        expect(streams[0].isUnitVisible).toBe(true);
        expect(session.selectedUnits).toEqual([parent]);
        expect(session.selectedUnitKeys).toEqual([getAutoKey(parent)]);
    });

    it('retains lanes added after the hidden placeholder', () => {
        const { session, parent, streams } = createLanes();
        select(session, streams[0]);
        actionHideUnits.perform(session);
        const lateLane = createStream('3');
        runInAction(() => { parent.children?.push(lateLane); });
        select(session, parent);
        actionShowHiddenUnits.perform(session);

        expect(parent.children).toEqual([...streams, lateLane]);
        expect(streams[0].isUnitVisible).toBe(true);
    });
});

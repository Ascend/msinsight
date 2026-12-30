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

import type { InsightUnit } from '../../entity/insight';
import type { Session } from '../../entity/session';
import type { StackStatusData } from '../../entity/chart';
import { getBottomPanelUnit, getSelectedDataUnit, getSliceSourceUnit } from '../selectionContext';

const createUnit = (hasRenderer = true): InsightUnit => ({
    bottomPanelRender: hasRenderer ? jest.fn(() => []) : undefined,
} as unknown as InsightUnit);

describe('selection context', () => {
    it('resolves a promoted category to its single-stream overview without confusing either NVTX projection', () => {
        const common = { processId: 'g:1:1:2', cardId: 'report', dbPath: 'gpu.db', metaType: 'NSYS_ALL_STREAMS' };
        const overview = Object.assign(createUnit(), {
            name: 'Thread',
            metadata: { ...common, threadId: 'all-streams', nsysSourceThreadId: '3' },
        });
        const category = Object.assign(createUnit(), { name: 'Thread', metadata: { ...common, threadId: 'all-kernels' } });
        category.parent = Object.assign(createUnit(), { children: [overview, category], metadata: { metaType: 'NSYS_GPU' } });
        const source = { processId: common.processId, threadId: '3', metaType: 'TEXT', depth: 1 };
        expect(getSliceSourceUnit(category, { source } as StackStatusData)).toBe(overview);
        for (const threadId of ['stream-nvtx:0', 'all-nvtx:0']) {
            const projection = { ...source, threadId, metaType: 'NSYS_GPU_NVTX' };
            const lane = Object.assign(createUnit(), { name: 'Thread', metadata: { ...common, ...projection } });
            expect(getSliceSourceUnit(lane, { source: projection } as StackStatusData)).toBe(lane);
        }
    });

    it('resolves both overview and category selections to the physical stream in the same context', () => {
        const common = { processId: 'g:1:1:2', cardId: 'report', dbPath: 'gpu.db' };
        const lane = (threadId: string, metaType: string): InsightUnit => Object.assign(createUnit(), {
            name: 'Thread', metadata: { ...common, threadId, metaType },
        });
        const stream = lane('7', 'TEXT');
        const overview = lane('all-streams', 'NSYS_ALL_STREAMS');
        const category = lane('all-memory', 'NSYS_ALL_STREAMS');
        overview.parent = Object.assign(createUnit(), { children: [overview, stream], metadata: { metaType: 'NSYS_GPU' } });
        category.parent = overview;
        const slice = { source: { processId: common.processId, threadId: '7', metaType: 'TEXT', depth: 3 } } as StackStatusData;
        expect(getSliceSourceUnit(overview, slice)).toBe(stream);
        expect(getSliceSourceUnit(category, slice)).toBe(stream);
    });

    it('keeps the selected slice source separate from the range-selected lanes', () => {
        const firstRangeUnit = createUnit();
        const selectedDataUnit = createUnit();
        const session = {
            selectedUnits: [firstRangeUnit, selectedDataUnit],
            selectedDataUnit,
        } as unknown as Session;

        expect(getSelectedDataUnit(session)).toBe(selectedDataUnit);
        expect(getBottomPanelUnit(session, true)).toBe(selectedDataUnit);
        expect(getBottomPanelUnit(session, false)).toBe(firstRangeUnit);
    });

    it('falls back to the range selection for legacy selection paths', () => {
        const firstRangeUnit = createUnit();
        const session = { selectedUnits: [firstRangeUnit] } as unknown as Session;

        expect(getSelectedDataUnit(session)).toBe(firstRangeUnit);
        expect(getBottomPanelUnit(session, true)).toBe(firstRangeUnit);
    });

    it('does not mix another lane renderer with a known source that cannot render details', () => {
        const firstRangeUnit = createUnit();
        const selectedDataUnit = createUnit(false);
        const session = {
            selectedUnits: [firstRangeUnit, selectedDataUnit],
            selectedDataUnit,
        } as unknown as Session;

        expect(getBottomPanelUnit(session, true)).toBeUndefined();
    });
});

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
import type { InsightUnit } from '../../../entity/insight';
import type { Session } from '../../../entity/session';
import type { ThreadMetaData } from '../../../entity/data';
import { slicesListDetail } from '../details';
import { resolveShiftedTimeRange } from '../offset';
import { checkIsValidSlice } from '../../../components/charts/ChartInteractor/draw';

jest.mock('../AscendUnit', () => ({
    getSliceTimeDisplay: (value: number): string => String(value),
}));
jest.mock('../../../components/charts/ChartInteractor/draw', () => ({
    checkIsValidSlice: jest.fn(() => false),
}));
jest.mock('../../../components/ChartContainer/Units/UnitInfo', () => ({
    checkIsSameUnit: (): boolean => true,
}));

const createThreadUnit = (dbPath: string, threadId: string): InsightUnit => ({
    metadata: {
        cardId: '0',
        dbPath,
        dataSource: { remote: 'local' },
        metaType: 'AscendCL',
        processId: '100',
        threadId,
        threadName: `thread-${threadId}`,
    },
} as unknown as InsightUnit);

describe('slicesListDetail', () => {
    it.each([['all-memory', 'NSYS_ALL_STREAMS'], ['all-nvtx:7', 'NSYS_GPU_NVTX'], ['7', 'TEXT']])('keeps the brush on %s and applies only physical depth filters', async (tid, metaType) => {
        const target = createThreadUnit('gpu.db', tid);
        Object.assign(target.metadata, { processId: 'g:1:1:2', metaType });
        const other = createThreadUnit('gpu.db', '9');
        const session = {
            selectedUnits: [target, other],
            selectedRange: [10, 20],
            units: [target, other],
            sliceSelection: { targetUnit: target, rangeOfLevels: [0, 0] },
            unitsConfig: { filterConfig: { pythonFunction: {} }, offsetConfig: { timestampOffset: {} } },
        } as unknown as Session;
        (checkIsValidSlice as jest.Mock).mockReturnValueOnce(true);
        const request = jest.fn().mockResolvedValue({ data: [{ title: 'same-name' }] });
        window.request = request;
        const rows = await slicesListDetail.fetchData(session, target.metadata as ThreadMetaData);
        const params = request.mock.calls[0][1].params;
        expect(params.metadataList).toEqual([expect.objectContaining({ pid: 'g:1:1:2', tid, metaType })]);
        expect(params.startDepth).toBe(metaType === 'TEXT' ? '0' : undefined);
        expect(params.endDepth).toBe(params.startDepth);
        expect(session.sliceSelection.searchOfSlice).toBe(metaType === 'TEXT');
        expect(rows[0]).toMatchObject({ selectionMetadataList: metaType === 'TEXT' ? undefined : params.metadataList });
    });

    it('distinguishes a disabled filter from an empty or partially visible selection', () => {
        expect(resolveShiftedTimeRange(undefined, -30.5)).toEqual({ kind: 'all', startTime: 0, endTime: 0 });
        expect(resolveShiftedTimeRange([10, 30], -30)).toEqual({ kind: 'empty' });
        expect(resolveShiftedTimeRange([10, 10], 1.5)).toEqual({ kind: 'empty' });
        expect(resolveShiftedTimeRange([10, 30], -20.5)).toEqual({ kind: 'range', startTime: 0, endTime: 10 });
    });

    it.each([true, false])('applies independent offsets in the same database (host first: %s)', async hostFirst => {
        const host = createThreadUnit('shared.db', '101');
        const device = createThreadUnit('shared.db', '202');
        (device.metadata as ThreadMetaData).metaType = 'Ascend Hardware';
        const session = {
            selectedRange: [-80, -20],
            selectedUnits: hostFirst ? [host, device] : [device, host],
            units: [host, device],
            sliceSelection: { rangeOfLevels: [0, 0] },
            unitsConfig: { filterConfig: { pythonFunction: {} }, offsetConfig: { timestampOffset: { '0__device': 100 } } },
        } as unknown as Session;
        const request = jest.fn().mockResolvedValue({ data: [] });
        window.request = request;
        await slicesListDetail.fetchData(session, host.metadata as ThreadMetaData);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][1].params).toMatchObject({
            dbPath: 'shared.db', startTime: 20, endTime: 80, metadataList: [{ tid: '202' }],
        });
    });

    it('queries and combines every selected database', async () => {
        const firstUnit = createThreadUnit('first.db', '101');
        const secondUnit = createThreadUnit('second.db', '202');
        const session = {
            selectedRange: [10, 20],
            selectedUnits: [firstUnit, secondUnit],
            units: [firstUnit, secondUnit],
            sliceSelection: { rangeOfLevels: [0, 0] },
            unitsConfig: { filterConfig: { pythonFunction: {} }, offsetConfig: { timestampOffset: {} } },
        } as unknown as Session;
        const request = jest.fn(async (_dataSource, requestData) => ({
            data: [{ title: `${requestData.params.dbPath}-slice`, occurrences: 1 }],
        }));
        window.request = request;

        const result = await slicesListDetail.fetchData(session, firstUnit.metadata as ThreadMetaData);

        expect(result).toEqual([
            expect.objectContaining({ title: 'first.db-slice', dbPath: 'first.db' }),
            expect.objectContaining({ title: 'second.db-slice', dbPath: 'second.db' }),
        ]);
        expect(request.mock.calls.map(([, data]) => data.params)).toEqual([
            expect.objectContaining({ dbPath: 'first.db', metadataList: [expect.objectContaining({ tid: '101' })] }),
            expect.objectContaining({ dbPath: 'second.db', metadataList: [expect.objectContaining({ tid: '202' })] }),
        ]);
    });
});

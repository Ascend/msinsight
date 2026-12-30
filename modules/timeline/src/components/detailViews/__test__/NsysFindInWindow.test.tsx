/* Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
// eslint-disable-next-line import/named -- re-exported from @testing-library/dom.
import { act, render, waitFor } from '@testing-library/react';
import { ResizeTable } from '@insight/lib/resize';
import { ProjectType } from '../../../entity/insight';
import type { Session } from '../../../entity/session';
import jumpToUnitOperator from '../../../utils/jumpToUnitOperator';
import { searchAllSlicesByBatch } from '../Common';
import { FindDetailView } from '../FindInWindow';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string): string => key }) }));
jest.mock('@insight/lib/resize', () => ({ ResizeTable: jest.fn(() => null), fetchColumnFilterProps: () => ({}) }));
jest.mock('../SystemView', () => ({ DEFAULT_CARD_VALUE: { cardId: 'gpu', dbPath: 'gpu.db' }, RankFilter: () => null }));
jest.mock('../Common', () => ({ searchAllSlicesByBatch: jest.fn(), getPageData: jest.fn(), getDefaultColumData: () => ({}) }));
jest.mock('../../../utils/jumpToUnitOperator', () => jest.fn());
jest.mock('../../../insight/units/utils', () => jest.requireActual('../../../insight/units/offset'));
jest.mock('../../../insight/units/AscendUnit', () => ({ getDetailTimeDisplay: (time: number): string => String(time) }));

it('selects and locates a GPU NVTX projection independently of its host slice in a mixed locked search', async () => {
    const host = {
        name: 'step',
        rankId: 'gpu',
        dbPath: 'gpu.db',
        id: '12',
        depth: 0,
        tid: 'nvtx:9',
        pid: 't:7',
        timestamp: 10,
        duration: 3,
        metaType: 'TEXT',
    };
    const gpu = { ...host, tid: 'all-nvtx:9', pid: 'g:1:0:2', timestamp: 20, duration: 8, metaType: 'NSYS_GPU_NVTX' };
    const session = {
        units: [{ projectType: ProjectType.NSYS_REP, metadata: { cardId: 'gpu', dbPath: 'gpu.db' } }],
        lockUnit: [host, gpu].map(row => ({ metadata: { cardId: row.rankId, dbPath: row.dbPath, processId: row.pid, threadId: row.tid, metaType: row.metaType } })),
        lockRange: [5, 30],
        unitsConfig: { offsetConfig: { timestampOffset: {} } },
        searchData: { content: 'step' },
    } as unknown as Session;
    (searchAllSlicesByBatch as jest.Mock).mockResolvedValue({ count: 2, searchAllSlicesDetails: [host, gpu] });
    const table = (): any => (ResizeTable as jest.Mock).mock.calls.slice(-1)[0][0];
    render(<FindDetailView session={session} bottomHeight={400}/>);
    await waitFor(() => expect(table().dataSource).toHaveLength(2));
    expect(searchAllSlicesByBatch).toHaveBeenCalledWith(expect.objectContaining({
        metadataList: [host, gpu].map(row => expect.objectContaining({
            pid: row.pid, tid: row.tid, metaType: row.metaType, lockStartTime: 5, lockEndTime: 30,
        })),
    }), 10);
    const [projectedRow, hostRow] = table().dataSource;
    expect(table().rowKey(projectedRow)).not.toEqual(table().rowKey(hostRow));
    act(() => table().columns.find((column: any) => column.dataIndex === 'click').render(null, projectedRow).props.onClick());
    expect(jumpToUnitOperator).toHaveBeenCalledWith(expect.objectContaining(gpu));
    expect(table().rowClassName(projectedRow)).toBe('selected-row');
    expect(table().rowClassName(hostRow)).toBe('click-able');
});

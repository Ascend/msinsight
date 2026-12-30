/* Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { observable, runInAction } from 'mobx';
// eslint-disable-next-line import/named -- re-exported from @testing-library/dom.
import { act, render, waitFor } from '@testing-library/react';
import { ResizeTable } from '@insight/lib/resize';
import { eventViewData, queryOneKernel } from '../Common';
import jumpToUnitOperator from '../../../utils/jumpToUnitOperator';
import { EventView } from '../EventsView';
import { ProjectType } from '../../../entity/insight';
import type { SelectContentViewProps } from '../SystemView';

jest.mock('react-i18next', () => { const t = (key: string): string => key; return { useTranslation: () => ({ t }) }; });
jest.mock('@insight/lib/i18n', () => ({ t: (key: string): string => key }));
jest.mock('@insight/lib/resize', () => ({ ResizeTable: jest.fn(() => null), fetchColumnFilterProps: () => ({}) }));
jest.mock('../Common', () => ({ eventViewData: jest.fn(), queryOneKernel: jest.fn(), getPageData: jest.fn(), getDefaultColumData: () => ({}) }));
jest.mock('../SystemView', () => ({ DETAIL_HEADER_HEIGHT_ETC_PX: 120 }));
jest.mock('../../../utils/jumpToUnitOperator', () => jest.fn());
jest.mock('../../../insight/units/utils', () => jest.requireActual('../../../insight/units/offset'));
jest.mock('../../../insight/units/AscendUnit', () => ({ getDetailTimeDisplay: (value: number): string => String(value) }));

it.each([
    ['TEXT', '7'], ['NSYS_ALL_STREAMS', 'all-streams'], ['NSYS_ALL_STREAMS', 'all-memory'],
    ['NSYS_ALL_STREAMS', 'all-kernels'], ['NSYS_GPU_NVTX', 'all-nvtx:9'],
])('applies report alignment and jumps from %s / %s to the exact GPU slice', async (metaType, threadId) => {
    const cardId = 'report-one';
    const metadata = { cardId, dbPath: 'gpu.db', threadId, processId: '8', metaType };
    const props = {
        card: { cardId: '0', dbPath: 'other.db' },
        bottomHeight: 400,
        session: observable({
            eventUnits: [{ metadata }],
            timeAnalysisRange: [0, 15],
            units: [{ projectType: ProjectType.NSYS_REP, metadata: { cardId } }],
            unitsConfig: { offsetConfig: { timestampOffset: { 'report-one__report': 90 } } },
        }),
    } as unknown as SelectContentViewProps;
    const projection = metaType === 'NSYS_GPU_NVTX';
    const event = { start: 100, name: 'matmul', duration: 12, processId: '8', threadId: projection ? threadId : '7', id: '12', depth: 0 };
    (eventViewData as jest.Mock).mockResolvedValue({ eventDetails: [event], count: 1, columnList: [{ key: 'start', name: 'Start Time' }] });
    const table = (): any => (ResizeTable as jest.Mock).mock.calls.slice(-1)[0][0];
    render(<EventView {...props}/>);
    await waitFor(() => expect(table().dataSource[0]?.startTime).toBe('10'));
    expect(eventViewData).toHaveBeenCalledWith(expect.objectContaining({ rankId: cardId, dbPath: 'gpu.db', tid: threadId, metaType, startTime: 90, endTime: 105 }));
    act(() => runInAction(() => { props.session.unitsConfig.offsetConfig.timestampOffset['report-one__report'] = 50; }));
    await waitFor(() => expect(table().dataSource[0]?.startTime).toBe('50'));
    expect(eventViewData).toHaveBeenLastCalledWith(expect.objectContaining({ startTime: 50, endTime: 65 }));
    const row = table().dataSource[0];
    act(() => table().columns.find((column: any) => column.key === 'click').render(null, row).props.onClick());
    await waitFor(() => expect(jumpToUnitOperator).toHaveBeenCalledWith(expect.objectContaining({
        cardId, dbPath: 'gpu.db', pid: '8', tid: event.threadId, id: '12', depth: 0, timestamp: 100, metaType: projection ? metaType : 'TEXT',
    })));
    expect(queryOneKernel).not.toHaveBeenCalled();
});

it('clears the selected host NVTX event when its GPU projection shares the slice ID', async () => {
    const cardId = 'report-one';
    const metadata = { cardId, dbPath: 'gpu.db', threadId: 'cpu:7', processId: 'h:8', metaType: 'TEXT' };
    const session = observable({
        showEvent: false,
        eventUnits: [{ metadata }],
        units: [{ projectType: ProjectType.NSYS_REP, metadata: { cardId } }],
        unitsConfig: { offsetConfig: { timestampOffset: {} } },
    });
    const props = { session, bottomHeight: 400 } as unknown as SelectContentViewProps;
    (eventViewData as jest.Mock).mockImplementation(async ({ pid, tid }) => ({
        eventDetails: [{ start: 100, name: 'NVTX', duration: 12, processId: pid, threadId: tid, id: '12', depth: 0 }],
        count: 1,
        columnList: [{ key: 'start', name: 'Start Time' }],
    }));
    const table = (): any => (ResizeTable as jest.Mock).mock.calls.slice(-1)[0][0];
    render(<EventView {...props}/>);
    await waitFor(() => expect(table().dataSource[0]?.threadId).toBe('cpu:7'));
    const host = table().dataSource[0];
    act(() => table().columns.find((column: any) => column.key === 'click').render(null, host).props.onClick());
    expect(table().rowClassName(host)).toBe('selected-row');
    act(() => runInAction(() => {
        session.eventUnits = [{ metadata: { ...metadata, threadId: 'all-nvtx:9', processId: 'g:8:0:1', metaType: 'NSYS_GPU_NVTX' } }];
        session.showEvent = true;
    }));
    await waitFor(() => expect(table().dataSource[0]?.threadId).toBe('all-nvtx:9'));
    expect(table().rowClassName(table().dataSource[0])).toBe('click-able');
});

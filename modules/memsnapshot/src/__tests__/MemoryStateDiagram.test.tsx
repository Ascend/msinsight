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
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { EventList, MemoryStateDiagram } from '../components/MemoryStateDiagram';
import { getSnapshotEvent } from '../api/requests';

jest.mock('../api/requests', () => ({
    getSnapshotEvent: jest.fn(),
    getMemoryStateData: jest.fn().mockResolvedValue({ segments: [] }),
}));
jest.mock('../common/utils/utils', () => ({ formatBytes: String }), { virtual: true });
jest.mock('../rendering/stateWorker/worker', () => {
    const api = {
        workerInitCanvas: jest.fn(),
        workerResizeCanvas: jest.fn(),
        workerTransform: jest.fn(),
        workerHoverItem: jest.fn(),
        workerClickItem: jest.fn(),
        workerSetMemoryStateData: jest.fn(),
        workerSelectItem: jest.fn(),
    }; return { ...api, getStateRenderer: (session: any) => ({ initCanvas: (...args: any[]) => api.workerInitCanvas(...args, session), resizeCanvas: (...args: any[]) => api.workerResizeCanvas(...args, session), transform: (...args: any[]) => api.workerTransform(...args, session), hoverItem: (...args: any[]) => api.workerHoverItem(...args, session), clickItem: (...args: any[]) => api.workerClickItem(...args, session), setMemoryStateData: (...args: any[]) => api.workerSetMemoryStateData(...args, session), selectItem: (...args: any[]) => api.workerSelectItem(...args, session) }) };
}, { virtual: true });
jest.mock('../common/leaksWorker/blockWorker/worker', () => { const api = { workerSelectItem: jest.fn() }; return { ...api, getBlockRenderer: (session: any) => ({ selectItem: (...args: any[]) => api.workerSelectItem(...args, session) }) }; }, { virtual: true });
jest.mock('@insight/lib', () => ({
    Progress: () => null,
    ResizeTable: jest.requireActual('react').forwardRef(() => null),
}), { virtual: true });
jest.mock('@insight/lib/components', () => ({ Tooltip: () => null }), { virtual: true });
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('antd', () => ({ message: { warning: jest.fn() } }));
jest.mock('@ant-design/icons', () => ({
    BorderOutlined: () => null,
    LineChartOutlined: () => null,
    FlagOutlined: () => null,
    FieldTimeOutlined: () => null,
    ArrowDownOutlined: () => null,
    ArrowUpOutlined: () => null,
    CloseCircleFilled: () => null,
    ColumnWidthOutlined: () => null,
    OneToOneOutlined: () => null,
    SearchOutlined: () => null,
}));
jest.mock('../common/components/leaks/tools', () => ({
    graphToolbarTooltipClassName: '',
    GraphKeycap: () => null,
    GraphMouseIcon: () => null,
    GraphShortcutActions: () => null,
    GraphShortcutRow: () => null,
    GraphShortcutTip: () => null,
    GraphShortcutTitle: () => null,
    GraphToolbar: () => null,
    GraphToolbarTooltipStyle: () => null,
    GraphWheelCombo: () => null,
    GraphWheelIcon: () => null,
    Loading: () => null,
    StateHoverItem: () => null,
}));

describe('snapshot event pagination during project switching', () => {
    it('finishes locating a comparison event without changing the custom event selection', async () => {
        (getSnapshotEvent as jest.Mock).mockResolvedValueOnce({ events: [{ id: 10, action: 'alloc' }], total: 1 });
        const session: any = {
            module: 'memsnapshot', deviceId: '0', deviceIds: { 0: ['BLOCK'] }, selectedSliceIndex: 0,
            snapshotSlices: { 0: { slices: [{ startEventId: 0, endEventId: 12, ready: true }] } },
            pendingEventLocate: { eventId: 10, deviceId: '0' }, leaksWorkerInfo: { clickItem: null },
        };
        const pick = jest.fn();
        render(<EventList session={session} selectedEventId={10} onSelectEvent={pick} />);
        await waitFor(() => expect(session.pendingEventLocate).toBeNull());
        expect(pick).not.toHaveBeenCalled();
    });
    it.each(['reset', 'unmount'])('stops requesting pages after %s', async transition => {
        let resolvePage: (value: any) => void = () => undefined;
        const request = getSnapshotEvent as jest.Mock;
        request.mockReset();
        request.mockReturnValueOnce(new Promise(resolve => { resolvePage = resolve; }));
        request.mockResolvedValue({ events: [], total: 0 });
        const session: any = {
            module: 'memsnapshot',
            deviceId: '0',
            deviceIds: { 0: ['BLOCK'] },
            fileHash: 'snapshot-a',
            eventType: 'BLOCK',
            selectedSliceIndex: 0,
            loadedMemoryBlockContextKey: JSON.stringify(['snapshot-a', 'memsnapshot', '0', 'BLOCK', 0]),
            pendingEventLocate: null,
            leaksWorkerInfo: { clickItem: null },
            stateWorkerInfo: {
                renderOptions: {
                    viewport: { width: 0, height: 0 },
                    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1 },
                    zoom: { x: 1, y: 1, offset: 0 },
                },
            },
        };
        const view = render(<MemoryStateDiagram session={session} />);
        expect(request).toHaveBeenCalledTimes(1);
        if (transition === 'unmount') {
            view.unmount();
        } else {
            // Reset is synchronous; an old response may arrive before React effects rerun.
            session.deviceId = '';
            session.module = 'leaks';
        }
        await act(async () => {
            resolvePage({ events: [{ id: 1, action: 'alloc' }], total: 2000 });
        });
        expect(request).toHaveBeenCalledTimes(1);
    });
});

jest.mock('../../../memscope/src/common/leaksWorker/blockWorker/worker', () => jest.requireMock('../common/leaksWorker/blockWorker/worker'));

import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { getSnapshotBlockTable, getSnapshotDetail } from '../api/requests';
import { findEventBlock, useComparisonEvent } from './useComparisonEvent';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

jest.mock('../api/requests', () => ({ getSnapshotDetail: jest.fn(), getSnapshotBlockTable: jest.fn() }));

it('starts empty regardless of the pool cursor and retains an explicit zero event within its snapshot', () => {
    const slice = { index: 0, ready: true, startEventId: 0, endEventId: 49999 };
    function Probe({ path }: { path: string }): React.ReactElement {
        const side = { path, eventId: 49999, deviceId: '0', slice, slices: [slice] } as SnapshotComparisonSide;
        const target = useComparisonEvent(side, true);
        return <button onClick={() => target.pickEvent(0)}>{target.eventId ?? 'empty'}</button>;
    }
    const view = render(<Probe path="before" />);
    fireEvent.click(view.getByText('empty'));
    expect(view.getByText('0')).toBeTruthy();
    view.rerender(<Probe path="after" />);
    expect(view.getByText('empty')).toBeTruthy();
});

describe('event marker block association', () => {
    const session = { deviceId: '0', eventType: 'BLOCK' } as NonNullable<SnapshotComparisonSide['session']>;
    const detail = jest.mocked(getSnapshotDetail);
    const table = jest.mocked(getSnapshotBlockTable);
    beforeEach(() => jest.resetAllMocks());

    it.each([['alloc', 'allocEventId'], ['free_completed', 'freeEventId']])('resolves %s by event ID', async (action, column) => {
        detail.mockResolvedValue({ ID: 12, Action: action });
        table.mockResolvedValue({ blocks: [{ id: 0 }], total: 1 } as Awaited<ReturnType<typeof getSnapshotBlockTable>>);
        await expect(findEventBlock(session, 2, 12)).resolves.toBe(0);
        expect(table).toHaveBeenCalledWith(expect.objectContaining({ sliceIndex: 2, rangeFilters: { [column]: [12, 12] } }));
    });

    it('verifies the release request on the exact live block when addresses are reused', async () => {
        detail.mockResolvedValueOnce({ ID: 12, Action: 'free_requested', Address: '0x80' })
            .mockResolvedValueOnce({ 'Free Requested Event': { ID: 12 } });
        table.mockResolvedValue({ blocks: [{ id: 1, address: '1280' }, { id: 3, address: '128' }], total: 2 } as Awaited<ReturnType<typeof getSnapshotBlockTable>>);
        await expect(findEventBlock(session, 2, 12)).resolves.toBe(3);
        expect(table).toHaveBeenCalledWith(expect.objectContaining({ startTimestamp: 12, endTimestamp: 12 }));
        expect(detail).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'block', id: 3 }));
    });

    it('leaves a segment event unassociated', async () => {
        detail.mockResolvedValue({ ID: 0, Action: 'segment_alloc' });
        await expect(findEventBlock(session, 2, 0)).resolves.toBeUndefined();
        expect(table).not.toHaveBeenCalled();
    });
});

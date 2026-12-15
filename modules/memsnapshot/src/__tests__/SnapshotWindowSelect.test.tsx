import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { SnapshotWindowSelect } from '../components/SnapshotWindowSelect';
import type { MemSnapshotContext } from '../state/MemSnapshotContext';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@insight/lib/resize', () => ({ ResizeTable: () => null }), { virtual: true });
jest.mock('@insight/lib/utils', () => ({ safeJSONParse: JSON.parse }), { virtual: true });
jest.mock('../common/leaksWorker/blockWorker/nativeCanvas/Painter', () => ({ Painter: jest.fn() }));

function setup(count: number): ReturnType<typeof render> & { select: jest.Mock } {
    const slices = Array.from({ length: count }, (_, index) => ({
        index, startEventId: index * 100, endEventId: index * 100 + 99, ready: index < 2,
    }));
    const session = {
        snapshotSlices: { 0: { slices } }, eventType: 'BLOCK',
        sliceOverviewData: { 0: Object.fromEntries(slices.map(s => [s.index, {
            allocations: [{ timestamp: s.startEventId, totalSize: 2 }, { timestamp: s.endEventId, totalSize: 12 }],
        }])) },
    } as unknown as MemSnapshotContext;
    const select = jest.fn();
    return { ...render(<SnapshotWindowSelect session={session} deviceId="0" index={0} width={120} label="window" onSelect={select} />), select };
}

it('omits the switcher when the device has no windows', () => {
    expect(setup(0).queryByRole('button')).toBeNull();
});

it('shows the current window even when it is the only one', async () => {
    const view = setup(1);
    fireEvent.click(view.getByRole('button', { name: 'window 1' }));
    const onlyWindow = await view.findByRole('button', { name: 'snapshotWindow 1' });
    expect(onlyWindow.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(onlyWindow);
    expect(view.select).toHaveBeenCalledWith(0);
});

it('previews all windows and switches only when a ready window is chosen', async () => {
    const view = setup(3);
    const trigger = view.getByRole('button', { name: 'window 1' });
    fireEvent.click(trigger);
    const next = await view.findByRole('button', { name: 'snapshotWindow 2' });
    expect(view.getByRole('button', { name: 'snapshotWindow 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(next.querySelector('polyline')).not.toBeNull();
    fireEvent.mouseEnter(next);
    expect(view.getByText(/#100 – #199 · overviewPeak/)).toBeTruthy();
    expect(view.select).not.toHaveBeenCalled();
    expect(view.queryByRole('option')).toBeNull();
    fireEvent.mouseLeave(next.parentElement!);
    expect(view.getByText(/#0 – #99 · overviewPeak/)).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'snapshotWindow 3' }));
    expect(view.select).not.toHaveBeenCalled();
    fireEvent.click(next);
    expect(view.select).toHaveBeenCalledWith(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
});

it('previews with arrow keys and dismisses without changing the window', async () => {
    const view = setup(3);
    const trigger = view.getByRole('button');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const first = await view.findByRole('button', { name: 'snapshotWindow 1' });
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const next = view.getByRole('button', { name: 'snapshotWindow 2' });
    expect(document.activeElement).toBe(next);
    expect(view.getByText(/#100 – #199 · overviewPeak/)).toBeTruthy();
    fireEvent.keyDown(next, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(view.select).not.toHaveBeenCalled();
});

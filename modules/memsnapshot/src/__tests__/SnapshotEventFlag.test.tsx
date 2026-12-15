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
import { act, fireEvent, render } from '@testing-library/react';
import { ThemeProvider } from '@emotion/react';
import { runInAction } from 'mobx';
import { createSession } from '../application/session';
import { SnapshotEventFlag } from '../frameTree/SnapshotEventFlag';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const mockSetEventMarkerBlock = jest.fn();
jest.mock('../common/leaksWorker/blockWorker/worker', () => ({
    getBlockRenderer: () => ({ setEventMarkerBlock: mockSetEventMarkerBlock }),
}));
const theme = { bgColorCommon: '#fff', bgColorLight: '#f5f5f5', borderColorLight: '#ddd', primaryColor: '#0074d9' } as any;
const sessionForAxis = (): ReturnType<typeof createSession> => {
    const session = createSession();
    runInAction(() => {
        session.deviceId = '0';
        session.leaksWorkerInfo.sizeInfo.minTimestamp = 100;
        session.leaksWorkerInfo.sizeInfo.maxTimestamp = 200;
        session.leaksWorkerInfo.renderOptions.viewport = { width: 1000, height: 480 };
        session.leaksWorkerInfo.renderOptions.zoom.x = 10;
        session.leaksWorkerInfo.renderOptions.transform = { x: -200, y: 0, scaleX: 2, scaleY: 1 };
    });
    return session;
};
const bounds = (width = 1000): DOMRect => ({
    left: 0, top: 0, right: width, bottom: 30, width, height: 30, x: 0, y: 0, toJSON: () => ({}),
});

it('colors flags and vertical lines together and restores hidden markers without changing their positions', () => {
    const content = (hidden: boolean): JSX.Element => <ThemeProvider theme={theme}>
        <SnapshotEventFlag session={sessionForAxis()} markers={[
            { id: 125, eventId: 125, coordinate: 125, label: 'Checkpoint', color: '#2FA87C', hidden },
            { id: 145, eventId: 145, coordinate: 145, label: 'Other' },
        ]} onSelect={jest.fn()} />
    </ThemeProvider>;
    const view = render(content(false));
    const flag = (): HTMLElement => view.container.querySelector('[data-time-marker="125"] [data-time-marker-select]') as HTMLElement;
    const line = (): HTMLElement => view.container.querySelector('[data-testid="snapshot-event-flag"][data-marker-id="125"]') as HTMLElement;
    expect(flag().style.color).toBe('rgb(47, 168, 124)');
    expect(line().style.color).toBe('rgb(47, 168, 124)');
    expect(line().style.left).toBe('300px');
    view.rerender(content(true));
    expect(view.getAllByTestId('snapshot-event-flag')).toHaveLength(1);
    expect(view.container.querySelector('[data-time-marker="125"]')).toBeNull();
    expect(view.getByTestId('snapshot-event-marker-axis')).toBeTruthy();
    view.rerender(content(false));
    expect(view.getAllByTestId('snapshot-event-flag')).toHaveLength(2);
    expect(line().style.left).toBe('300px');
    expect(flag().style.color).toBe('rgb(47, 168, 124)');
});

it('previews without committing and retains multiple independently selectable event markers', () => {
    const session = sessionForAxis();
    const select = jest.fn();
    const locate = jest.fn();
    const content = (eventIds: number[] = []): JSX.Element => <ThemeProvider theme={theme}>
        <SnapshotEventFlag session={session} markers={eventIds.map(eventId => ({
            id: eventId, eventId, coordinate: eventId, label: `Event ${eventId}`,
        }))} onSelect={select} onActivate={locate} />
    </ThemeProvider>;
    const view = render(content());
    const axis = view.getByRole('button', { name: 'frameTree.selectEventFromAxis' });
    jest.spyOn(axis, 'getBoundingClientRect').mockReturnValue(bounds());
    fireEvent.mouseMove(axis, { clientX: 300 });
    expect(view.getByTestId('snapshot-event-preview')).toBeTruthy();
    expect(select).not.toHaveBeenCalled();
    expect(view.queryByTestId('snapshot-event-flag')).toBeNull();
    fireEvent.click(axis, { clientX: 300, detail: 1 });
    expect(select).toHaveBeenLastCalledWith(125);
    view.rerender(content([125]));
    expect(view.getAllByTestId('snapshot-event-flag')).toHaveLength(1);
    expect(view.getByTestId('snapshot-event-flag').style.left).toBe('300px');
    fireEvent.click(axis, { clientX: 700, detail: 1 });
    expect(select).toHaveBeenLastCalledWith(145);
    view.rerender(content([125, 145]));
    expect(view.getAllByTestId('snapshot-event-flag').map(flag => flag.style.left)).toEqual(['300px', '700px']);
    fireEvent.click(view.getByRole('button', { name: /Event 125/ }));
    expect(locate).toHaveBeenCalledWith(125);
    fireEvent.mouseMove(axis, { clientX: 300 });
    expect(view.queryByTestId('snapshot-event-preview')).toBeNull();
    expect(view.container.querySelectorAll('svg')).toHaveLength(2);
    expect(select).toHaveBeenCalledTimes(2);
});

it('projects scaled marker surfaces and keyboard activation through the current viewport', () => {
    const session = sessionForAxis();
    const select = jest.fn();
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={session} onSelect={select} /></ThemeProvider>);
    const axis = view.getByRole('button', { name: 'frameTree.selectEventFromAxis' });
    jest.spyOn(axis, 'getBoundingClientRect').mockReturnValue(bounds(500));
    fireEvent.click(axis, { clientX: 250, detail: 1 });
    expect(select).toHaveBeenLastCalledWith(135);
    fireEvent.click(axis, { detail: 0 });
    expect(select).toHaveBeenLastCalledWith(135);
    expect(select).toHaveBeenCalledTimes(2);
});

it('maps a plotted click to renderer coordinates and lets Shift select the timeline at the same pixel', () => {
    const select = jest.fn();
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={sessionForAxis()} pickOnPlot onSelect={select} /></ThemeProvider>);
    const surface = view.getByTestId('snapshot-event-pick-surface');
    jest.spyOn(surface, 'getBoundingClientRect').mockReturnValue(bounds(500));
    const pointer = { clientX: 250, clientY: 10, detail: 1 };
    fireEvent.click(surface, pointer);
    expect(select).toHaveBeenLastCalledWith(135, { clientX: 500, clientY: 320 });
    fireEvent.click(surface, { ...pointer, shiftKey: true });
    expect(select).toHaveBeenLastCalledWith(135);
});

it('previews the allocation of a hovered block, including when it starts offscreen', () => {
    const session = sessionForAxis();
    runInAction(() => {
        session.leaksWorkerInfo.hoverItem = { id: 7, _startTimestamp: 125, _endTimestamp: 150, addr: '0', size: 10, path: [] };
    });
    const content = (allocation: number): JSX.Element => <ThemeProvider theme={theme}>
        <SnapshotEventFlag session={session} pickOnPlot previewAllocation={allocation} onSelect={jest.fn()} />
    </ThemeProvider>;
    const view = render(content(125));
    const surface = view.getByTestId('snapshot-event-pick-surface');
    jest.spyOn(surface, 'getBoundingClientRect').mockReturnValue(bounds());
    fireEvent.mouseMove(surface, { clientX: 700, clientY: 12 });
    const line = (): HTMLElement => view.getByTestId('snapshot-event-preview');
    expect(line().textContent).toBe('#125');
    expect(line().style.left).toBe('300px');
    fireEvent.keyDown(surface, { key: 'Shift' });
    expect(line().textContent).toBe('#145');
    expect(line().style.left).toBe('700px');
    fireEvent.keyUp(surface, { key: 'Shift' });
    view.rerender(content(95));
    expect(line().textContent).toBe('← #95');
    expect(line().style.left).toBe('0px');
    fireEvent.mouseLeave(surface);
    expect(view.queryByTestId('snapshot-event-preview')).toBeNull();
});

it('selects the maximum event from the last pixel without snapping a zoomed viewport to an offscreen maximum', () => {
    const session = sessionForAxis();
    runInAction(() => { session.leaksWorkerInfo.renderOptions.transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 }; });
    const select = jest.fn();
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={session} onSelect={select} /></ThemeProvider>);
    const axis = view.getByRole('button', { name: 'frameTree.selectEventFromAxis' });
    jest.spyOn(axis, 'getBoundingClientRect').mockReturnValue(bounds(500));
    fireEvent.click(axis, { clientX: 499, detail: 1 });
    expect(select).toHaveBeenLastCalledWith(200);
    act(() => runInAction(() => { session.leaksWorkerInfo.renderOptions.transform = { x: -200, y: 0, scaleX: 2, scaleY: 1 }; }));
    fireEvent.click(axis, { clientX: 499, detail: 1 });
    expect(select).toHaveBeenLastCalledWith(159.9);
});

it('deletes only the targeted marker without selecting a point or activating a tab', () => {
    const select = jest.fn();
    const locate = jest.fn();
    const remove = jest.fn();
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={sessionForAxis()}
        markers={[{ id: 125, eventId: 125, coordinate: 125, label: 'Checkpoint' }]}
        onSelect={select} onActivate={locate} onRemove={remove} /></ThemeProvider>);
    fireEvent.click(view.getByLabelText('frameTree.removeMarker'));
    expect(remove).toHaveBeenCalledWith(125);
    expect(select).not.toHaveBeenCalled();
    expect(locate).not.toHaveBeenCalled();
});

it('invalidates transient previews on pan and keeps the selection strip when the selected event is offscreen', () => {
    const session = sessionForAxis();
    const select = jest.fn();
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={session}
        markers={[{ id: 1, eventId: 135, coordinate: 135, label: 'Event 135' }]} onSelect={select} /></ThemeProvider>);
    const axis = view.getByRole('button', { name: 'frameTree.selectEventFromAxis' });
    jest.spyOn(axis, 'getBoundingClientRect').mockReturnValue(bounds());
    fireEvent.mouseMove(axis, { clientX: 300 });
    expect(view.getByTestId('snapshot-event-preview')).toBeTruthy();
    act(() => runInAction(() => { session.leaksWorkerInfo.renderOptions.transform.x = 1000; }));
    expect(view.queryByTestId('snapshot-event-preview')).toBeNull();
    expect(view.queryByTestId('snapshot-event-flag')).toBeNull();
    expect(view.getByRole('button', { name: 'frameTree.selectEventFromAxis' })).toBeTruthy();
    fireEvent.click(axis, { clientX: 0, detail: 1 });
    expect(select).not.toHaveBeenCalled();
});

it('keeps the block outline tied to the visible marker across pointer movement, zoom and unmount', () => {
    const session = sessionForAxis();
    runInAction(() => { session.loadingBlocks = false; });
    const marker = { id: 125, eventId: 125, coordinate: 125, label: 'Overview', blockId: 0 };
    const view = render(<ThemeProvider theme={theme}><SnapshotEventFlag session={session} markers={[marker]} /></ThemeProvider>);
    expect(mockSetEventMarkerBlock).toHaveBeenLastCalledWith(0);
    fireEvent.mouseLeave(view.getByTestId('snapshot-event-flag'));
    expect(mockSetEventMarkerBlock).toHaveBeenCalledTimes(1);
    act(() => runInAction(() => { session.leaksWorkerInfo.renderOptions.transform.x = -1000; }));
    expect(mockSetEventMarkerBlock).toHaveBeenLastCalledWith();
    act(() => runInAction(() => { session.leaksWorkerInfo.renderOptions.transform.x = -200; }));
    expect(mockSetEventMarkerBlock).toHaveBeenLastCalledWith(0);
    view.unmount();
    expect(mockSetEventMarkerBlock).toHaveBeenLastCalledWith();
});

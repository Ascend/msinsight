/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React from 'react';
import { webcrypto } from 'crypto';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { observable, runInAction } from 'mobx';
import {
    emitSelectionItems, getSelectionContext, getSelectionSession, SelectionError, type SelectionContext, type UiSelection,
} from '@insight/lib/selection';
import { message } from '@insight/lib/components';
import i18n from '@insight/lib/i18n';
import type { Session } from '../entity/session';
import type { ThreadMetaData } from '../entity/data';
import type { ChartDesc } from '../entity/insight';
import { ThreadUnit } from '../insight/units/AscendUnit';
import { selectRenderedSlice } from '../utils/selectRenderedSlice';
import { logger } from '../utils/Logger';
import { captureRange, captureWholeLanes, laneHeaders, slice } from './timeline';
import { ContextMenu } from '../components/ContextMenu';
import { useClick } from '../components/charts/hooks';
import { useSelectUnit } from '../components/ChartContainer/Units/hooks/useSelectUnit';
import { mouseDownAction, mouseUpAction } from '../components/charts/ChartInteractor/actions';
import type { InteractorMouseState, InteractorParams } from '../components/charts/ChartInteractor/ChartInteractor';

jest.mock('../components/SelectedDataBottomPanel', () => ({}));
jest.mock('../components/details/SelectSimpleDetail', () => ({}));
jest.mock('../components/detailViews/Common', () => ({ PageType: {} }));
jest.mock('../insight/units/details', () => ({}));
jest.mock('../utils/Logger', () => ({ logger: jest.fn() }));
jest.mock('@insight/lib/components', () => ({ message: { warning: jest.fn() } }));
jest.mock('@insight/lib/selection', () => ({
    ...jest.requireActual('@insight/lib/selection'),
    emitSelectionItems: jest.fn(),
    getSelectionContext: jest.fn(),
    getSelectionSession: jest.fn(),
}));
jest.mock('../components/TimelineMarker', () => ({ changeRangeMarkerTimestamp: jest.fn() }));
jest.mock('../components/charts/TimelineAxis', () => ({ getTextParser: jest.fn() }));
jest.mock('../components/ChartContainer/ChartContainer', () => ({ TIME_LINE_AXIS_HEIGHT_PX: 30 }));
jest.mock('../components/ChartContainer/Units/Units', () => ({ getClassNameByMetadata: jest.fn() }));

const context: SelectionContext = {
    scopeVersion: 1,
    compareRevision: 0,
    ambient: { activeProjectKey: 'p' },
    projects: [{ projectKey: 'p', projectName: 'test', generation: 1, dataFormat: 'db', parseState: 'ready' }],
};
const card = { cardId: '0', dbPath: 'card.db' };
const lane = { ...card, metaType: 'Ascend Hardware', processId: 'p', threadId: '2', threadName: 'Stream 2' };
const data = { id: '101', name: 'A', duration: 7, startTime: 100, threadId: '2', processId: 'p', depth: 0 };
const emit = emitSelectionItems as jest.Mock;
const buttons = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('.menu-item'))
    .filter(item => item.textContent === i18n.t('lib:selection.insert'));

beforeEach(() => {
    jest.clearAllMocks();
    (getSelectionContext as jest.Mock).mockReturnValue(context);
    (getSelectionSession as jest.Mock).mockReturnValue({ generation: 'frame', draftId: 'draft', context });
    if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
});

function fixture(): { session: Session; canvas: HTMLElement } {
    const session = observable({
        projectName: 'test',
        phase: 'download',
        startTime: '1700000000000000000',
        endTimeAll: 500,
        units: [{ name: 'Card', metadata: card, phase: 'download' }],
        mapOfLinkLines: new Map(),
        rankCardInfoMap: new Map([['key', { dbPath: card.dbPath, rankInfo: { rankId: '0', deviceId: '3' } }]]),
        unitsConfig: { offsetConfig: { timestampOffset: { '0__device': 20 } } },
        selectedUnits: [{ name: 'Thread', metadata: lane }],
        sliceSelection: { active: false, targetUnit: null, rangeOfLevels: [] },
        domainRange: { domainStart: 0, domainEnd: 300 },
        contextMenu: { isVisible: false, activeMenuPath: [], zoomHistory: [] },
        timeAnalysisRange: [0, 300],
        timelineMaker: { selectedFlag: { timeStamp: 123 } },
    }) as unknown as Session;
    const view = render(<>
        <div className="laneWrapper"><canvas data-testid="canvas" /><input /><textarea /><div contentEditable /></div>
        <div className="timeStamp"><canvas /><button>Guide</button></div>
        <ContextMenu session={session} chartInteractorRef={{ current: null }}
            interactorMouseState={{ clickPos: { current: undefined }, lastPos: { current: undefined } }} />
    </>);
    return { session, canvas: view.getByTestId('canvas') };
}

function hit(session: Session, target: HTMLElement, id = '101'): void {
    runInAction(() => {
        session.selectedData = { ...data, id };
        session.selectedDataUnit = session.selectedUnits[0];
    });
    fireEvent.contextMenu(target);
}

function insert(): UiSelection {
    expect(buttons()).toHaveLength(1);
    expect(fireEvent.mouseDown(buttons()[0])).toBe(false);
    fireEvent.click(buttons()[0]);
    expect(buttons()).toHaveLength(0);
    expect(emit).toHaveBeenCalledTimes(1);
    return emit.mock.calls[0][0][0];
}

// Use the real chart handlers in DOM order: useClick on the canvas, then the enclosing chart interactor.
function interactiveLane(session: Session, threadId: string): HTMLCanvasElement {
    const target = observable(unit('Thread', { ...lane, threadId }));
    const metadata = target.metadata as ThreadMetaData;
    const canvas = React.createRef<HTMLCanvasElement>();
    const state: InteractorMouseState = { clickPos: { current: undefined }, lastPos: { current: undefined } };
    const scale = (x: number): number => x;
    const params = {
        session, normalCanvas: canvas, hoverCanvas: { current: null }, xScale: scale, xReverseScaleRef: { current: scale },
    } as unknown as InteractorParams;
    const position = (x: number): void => {
        state.lastPos.current = { x, y: 60, absoluteX: x, absoluteY: 60 };
    };
    const { result } = renderHook(() => useSelectUnit(session));
    render(<div className="laneWrapper" onMouseDown={e => {
        if (e.button === 0 || (!session.selectedRange && !session.selectedUnits.includes(target))) result.current(target);
        position(e.clientX);
        mouseDownAction({
            session,
            interactorMouseState: state,
            e,
            xReverseScaleRef: params.xReverseScaleRef,
            splitLineRef: { current: null },
            interactorParams: params,
        });
    }} onMouseMove={e => position(e.clientX)} onMouseUp={e => mouseUpAction(params, state, e.nativeEvent)}>
        <div className="unit">
            <div className="unit-info" ref={el => { if (el) laneHeaders.set(el, { session, unit: target }); }} />
            <div className="chart-selected"><canvas ref={canvas} /></div>
        </div>
    </div>);
    const element = canvas.current as HTMLCanvasElement;
    jest.spyOn(element, 'getContext').mockReturnValue(null);
    renderHook(() => useClick<'stackStatus'>({
        canvasContainer: canvas,
        session,
        metadata,
        dataState: [],
        rangeAndDomain: [],
        handleMouseUp: e => selectRenderedSlice(session, metadata, e.clientX === 300 || e.clientX === 420
            ? undefined
            : {
                ...data,
                ...card,
                threadId,
                id: e.clientX === 100 ? '101' : '102',
                startTime: e.clientX,
                type: 'task',
                color: 'deepBlue',
                cname: '',
            }, undefined, target),
    }));
    return element;
}

function drag(canvas: HTMLCanvasElement, start: number, end: number): void {
    for (const [type, x] of [['mousedown', start], ['mousemove', end], ['mouseup', end]] as const) {
        const event = new MouseEvent(type, { bubbles: true, clientX: x });
        Object.defineProperty(event, 'offsetX', { value: x });
        fireEvent(canvas, event);
    }
}

function clickSlice(canvas: HTMLCanvasElement, clientX: number, order?: string): void {
    const event = { button: order ? 2 : 0, clientX };
    fireEvent.mouseDown(canvas, event);
    if (order === 'Linux/macOS') fireEvent.contextMenu(canvas, event);
    fireEvent.mouseUp(canvas, event);
    if (order === 'Windows') fireEvent.contextMenu(canvas, event);
}

test.each(['slice', 'range'])('outside mousedown starts a fresh %s on tid=9 before the old menu blurs', kind => {
    const { session } = fixture();
    const first = interactiveLane(session, '2');
    const second = interactiveLane(session, '9');
    drag(first, 176, 304);
    expect(session.selectedRange).toEqual([176, 304]);
    clickSlice(first, 200, 'Windows');
    expect(buttons()).toHaveLength(1);
    if (kind === 'slice') clickSlice(second, 100);
    else drag(second, 42, 135);
    expect(session.contextMenu.isVisible).toBe(false);
    clickSlice(second, 100, 'Windows');
    const item = insert();
    if (kind === 'slice') {
        expect(item.locators?.[0]).toMatchObject({ id: '101', tid: '9' });
    } else {
        expect(item.evidence?.lanes?.[0].tid).toBe('9');
        expect(item.scope.params).toMatchObject({ displayStartNs: '42', displayEndNs: '135' });
    }
});

const detail = { rawStartTime: '1700000000000000123', taskId: '0', streamId: '2', connectionId: '8' };
function rightJitter(canvas: HTMLElement, start: number, peak: number, end: number, interrupt?: string): void {
    const dispatch = (type: string, x: number): void => {
        const event = new MouseEvent(type, { bubbles: true, button: 2, buttons: type === 'mouseup' ? 0 : 2, clientX: x });
        Object.defineProperty(event, 'offsetX', { value: x });
        fireEvent(canvas, event);
    };
    dispatch('mousedown', start);
    if (interrupt === 'early Escape') fireEvent.keyDown(canvas, { key: 'Escape' });
    dispatch('mousemove', peak);
    dispatch('mousemove', end);
    switch (interrupt) {
        case 'contextmenu': dispatch('contextmenu', end); break;
        case 'Escape': fireEvent.keyDown(canvas, { key: 'Escape' }); break;
        case 'wheel': fireEvent.wheel(canvas); break;
        case 'blur': fireEvent.blur(window); break;
    }
    dispatch('mouseup', end);
}

test.each([[340, 342, 340], [340, 342, 341], [420, 422, 420]])(
    'Windows right click %i → %i → %i never offers the stale slice', (start, peak, end) => {
        const { session } = fixture();
        const canvas = interactiveLane(session, '2');
        clickSlice(canvas, 100);
        Object.assign(session.selectedData ?? {}, { taskId: '900' });
        rightJitter(canvas, start, peak, end);
        expect(session.selectedData).toMatchObject({ id: '101', taskId: '900' });
        fireEvent.contextMenu(canvas, { button: 2, clientX: end });
        expect(session.contextMenu.isVisible).toBe(true);
        expect(document.querySelector('.menu-item')).not.toBeNull();
        expect(buttons()).toHaveLength(0);
        expect(emit).not.toHaveBeenCalled();
    },
);

test.each(['Escape', 'early Escape', 'wheel', 'blur'])('Windows keeps tracking two-pixel jitter across %s before release', interrupt => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    rightJitter(canvas, 340, 342, 340, interrupt);
    expect(session.selectedData?.id).toBe('101');
    fireEvent.contextMenu(canvas, { button: 2, clientX: 340 });
    expect(session.contextMenu.isVisible).toBe(true);
    expect(buttons()).toHaveLength(0);
    expect(emit).not.toHaveBeenCalled();
});

test.each([undefined, 'Escape'])('Windows one-pixel jitter still hits the new slice (interrupt=%s)', interrupt => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    rightJitter(canvas, 340, 341, 340, interrupt);
    fireEvent.contextMenu(canvas, { button: 2, clientX: 340 });
    expect(insert().locators?.[0]).toMatchObject({ id: '102', displayStartNs: '340' });
});

test('Windows also checks the release position when no mousemove was delivered', () => {
    const { session, canvas } = fixture();
    hit(session, canvas);
    fireEvent.mouseDown(canvas, { button: 2, clientX: 340 });
    fireEvent.mouseUp(canvas, { button: 2, clientX: 342 });
    fireEvent.contextMenu(canvas, { button: 2, clientX: 342 });
    expect(buttons()).toHaveLength(0);
});

test.each(['keydown', 'Escape', 'Shift+F10', 'mousedown', 'blur', 'wheel', 'consumed'])('%s clears the Windows release before a later menu', reason => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    rightJitter(canvas, 340, 342, 340);
    switch (reason) {
        case 'keydown': fireEvent.keyDown(canvas, { key: 'ContextMenu' }); break;
        case 'Escape': fireEvent.keyDown(canvas, { key: 'Escape' }); break;
        case 'Shift+F10': fireEvent.keyDown(canvas, { key: 'F10', shiftKey: true }); break;
        case 'mousedown': fireEvent.mouseDown(document.body); break;
        case 'blur': fireEvent.blur(window); break;
        case 'wheel': fireEvent.wheel(canvas); break;
        case 'consumed': fireEvent.contextMenu(canvas, { button: 2, clientX: 340 }); break;
    }
    fireEvent.contextMenu(canvas);
    expect(insert().locators?.[0].id).toBe('101');
});

test.each(['ContextMenu', 'F10'])('a release outside the blurred window cannot block the %s keyboard menu', key => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    fireEvent.mouseDown(canvas, { button: 2, clientX: 340 });
    fireEvent.blur(window);
    fireEvent.focus(window);
    fireEvent.keyDown(canvas, { key, shiftKey: key === 'F10' });
    fireEvent.contextMenu(canvas);
    expect(insert().locators?.[0].id).toBe('101');
});

test('movement before the Linux/macOS contextmenu cannot offer the previous slice either', () => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    rightJitter(canvas, 340, 342, 340, 'contextmenu');
    expect(buttons()).toHaveLength(0);
});

function beginRightClick(canvas: HTMLElement, clientX = 200): void {
    const event = { button: 2, buttons: 2, clientX, clientY: 60 };
    fireEvent.mouseDown(canvas, event);
    fireEvent.contextMenu(canvas, event);
}

test.each([0, 1])('the pending menu cannot cover the canvas before release (movement %ipx)', dx => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    const viewportWidth = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(dx ? 600 : 210);
    const menuWidth = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(120);
    try {
        clickSlice(canvas, 100);
        Object.assign(session.selectedData ?? {}, detail);
        beginRightClick(canvas);
        expect(session.contextMenu.isVisible).toBe(false);
        expect(document.querySelector('.menu-item')).toBeNull();
        const release = { button: 2, clientX: 200 + dx, clientY: 60 };
        fireEvent.mouseMove(canvas, { ...release, buttons: 2 });
        fireEvent.mouseUp(canvas, release);
        expect(buttons()[0].parentElement?.style.left).toBe(dx ? '201px' : '81px');
        const locator = insert().locators?.[0];
        expect(locator).toMatchObject({ id: '102', displayStartNs: String(200 + dx) });
        expect(locator).not.toHaveProperty('taskId');
    } finally {
        viewportWidth.mockRestore();
        menuWidth.mockRestore();
    }
});

test.each([[false, false], [false, true], [true, false], [true, true]])('preserves the selected range (box=%s, Windows jitter=%s)', (box, windows) => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    drag(canvas, 176, 304);
    if (box) {
        session.sliceSelection.active = true;
        session.sliceSelection.targetUnit = session.selectedUnits[0];
        session.sliceSelection.rangeOfLevels = [2, 4];
    }
    if (windows) {
        rightJitter(canvas, 340, 342, 340);
        fireEvent.contextMenu(canvas, { button: 2, clientX: 340 });
    } else {
        beginRightClick(canvas);
        expect(session.contextMenu.isVisible).toBe(false);
        fireEvent.mouseUp(canvas, { button: 2, clientX: 200, clientY: 60 });
    }
    const item = insert();
    expect(item.scope.params).toMatchObject({ displayStartNs: '176', displayEndNs: '304' });
    if (box) expect(item.scope.params).toMatchObject({ startDepth: 2, endDepth: 4 });
});

test('a canvas without a fresh hit cannot insert the previous slice', () => {
    const { session, canvas } = fixture();
    hit(session, canvas);
    beginRightClick(canvas);
    fireEvent.mouseUp(canvas, { button: 2, clientX: 200, clientY: 60 });
    expect(session.contextMenu.isVisible).toBe(true);
    expect(buttons()).toHaveLength(0);
});

test.each(['Windows', 'Linux/macOS'])('right-clicking empty chart space attaches the selected lane after a stale slice (%s)', order => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 100);
    clickSlice(canvas, 300, order);
    const item = insert();
    expect(item.scope.params).toEqual({ wholeLane: true, displayStartNs: '0', displayEndNs: '500' });
    expect(item.evidence?.lanes?.[0].tid).toBe('2');
    expect(item.locators).toBeUndefined();
});

test.each(['Windows', 'Linux/macOS'])('a left click on the chart then right click on empty space retains checked lanes (%s)', order => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 300);
    clickSlice(canvas, 300, order);
    fireEvent.click(menuAction('insert') as HTMLElement);
    expect(emit.mock.calls[0][0][0].viewKey).toBe('timeline.lane');
    act(() => runInAction(() => { session.selectedUnits.push(unit('Thread', { ...lane, threadId: '9' })); }));
    clickSlice(canvas, 300, order);
    fireEvent.click(menuAction('insert') as HTMLElement);
    const item: UiSelection = emit.mock.calls[1][0][0];
    expect(item.evidence?.lanes?.map(l => l.tid)).toEqual(['2', '9']);
    clickSlice(canvas, 100, order);
    expect(buttons()).toHaveLength(1);
});

test('right drag or a chart outside the selection cannot attach a whole lane', () => {
    const { session } = fixture();
    const canvas = interactiveLane(session, '2');
    clickSlice(canvas, 300);
    rightJitter(canvas, 300, 304, 300);
    fireEvent.contextMenu(canvas, { button: 2, clientX: 300 });
    expect(menuAction('insert')).toBeUndefined();
    const other = interactiveLane(session, '9');
    fireEvent.contextMenu(other);
    expect(menuAction('insert')).toBeUndefined();
    expect(emit).not.toHaveBeenCalled();
});

test.each(['owner', 'draft', 'frame', 'context', 'scope', 'activeKey', 'project', 'generation', 'name', 'time', 'unavailable'])(
    'a pending right click cannot bind to a changed %s', change => {
        const { session } = fixture();
        const canvas = interactiveLane(session, '2');
        if (change === 'scope') drag(canvas, 176, 304);
        const project = { ...context.projects[0] };
        const scope = { ...context, ambient: { ...context.ambient }, projects: [project] };
        const owner = { context: scope, generation: 'frame', draftId: 'draft' };
        (getSelectionSession as jest.Mock).mockReturnValue(change === 'unavailable' ? undefined : owner);
        (getSelectionContext as jest.Mock).mockReturnValue(scope);
        beginRightClick(canvas);
        switch (change) {
            case 'owner': (getSelectionSession as jest.Mock).mockReturnValue({ ...owner }); break;
            case 'draft': owner.draftId = 'next'; break;
            case 'frame': owner.generation = 'next'; break;
            case 'context': owner.context = { ...scope }; break;
            case 'scope': scope.scopeVersion++; break;
            case 'activeKey': scope.ambient.activeProjectKey = 'other'; break;
            case 'project': scope.projects = [{ ...project }]; break;
            case 'generation': project.generation++; break;
            case 'name': Object.assign(project, { projectName: 'other' }); session.projectName = 'other'; break;
            case 'time': session.startTime = '0'; break;
            case 'unavailable': (getSelectionSession as jest.Mock).mockReturnValue(owner); break;
        }
        fireEvent.mouseUp(canvas, { button: 2, clientX: 200, clientY: 60 });
        expect(buttons()).toHaveLength(0);
        expect(emit).not.toHaveBeenCalled();
    },
);

test.each(['mismatch', 'move', 'drag', 'cancel', 'blur', 'escape', 'wheel', 'new press'])(
    '%s discards a pending menu even if another right mouseup follows', reason => {
        const { session } = fixture();
        const canvas = interactiveLane(session, '2');
        clickSlice(canvas, 100);
        beginRightClick(canvas);
        const end = { button: 2, clientX: 200, clientY: 60 };
        switch (reason) {
            case 'mismatch': fireEvent.mouseUp(document.body, end); break;
            case 'move': fireEvent.mouseMove(canvas, { ...end, buttons: 2, clientX: 240 }); break;
            case 'drag': fireEvent.mouseUp(canvas, { ...end, clientX: 240 }); break;
            case 'cancel': fireEvent.pointerCancel(canvas); break;
            case 'blur': fireEvent.blur(window); break;
            case 'escape': fireEvent.keyDown(document, { key: 'Escape' }); break;
            case 'wheel': fireEvent.wheel(canvas); break;
            case 'new press': fireEvent.mouseDown(canvas, end); break;
        }
        fireEvent.mouseUp(canvas, end);
        expect(session.contextMenu.isVisible).toBe(false);
        expect(buttons()).toHaveLength(0);
    },
);

describe.each(['Windows', 'Linux/macOS'])('%s right-button order', order => {
    test.each(['same', 'direct', 'other'])('inserts the released slice (%s) with only its own detail', kind => {
        const { session } = fixture();
        const canvas = interactiveLane(session, '2');
        if (kind !== 'direct') {
            clickSlice(canvas, 100);
            Object.assign(session.selectedData ?? {}, detail);
        }
        clickSlice(canvas, kind === 'other' ? 200 : 100, order);
        if (kind === 'same') clickSlice(canvas, 100, order);
        const locator = insert().locators?.[0];
        expect(locator?.id).toBe(kind === 'other' ? '102' : '101');
        if (kind === 'same') {
            expect(locator).toMatchObject({ rawStartTimeNs: detail.rawStartTime, taskId: '0', streamId: '2', connectionId: '8' });
        } else {
            expect(locator).not.toHaveProperty('taskId');
            expect(locator?.rawStartTimeNs).not.toBe(detail.rawStartTime);
        }
        expect(message.warning).not.toHaveBeenCalled();
    });

    test.each(['project', 'selection'])('an unmatched release cannot recapture a changed %s', change => {
        const { session } = fixture();
        const canvas = interactiveLane(session, '2');
        clickSlice(canvas, 100);
        clickSlice(canvas, 100, order);
        if (change === 'project') {
            const next = { ...context, projects: [{ ...context.projects[0], generation: 2 }] };
            (getSelectionSession as jest.Mock).mockReturnValue({ ...getSelectionSession(), context: next });
            (getSelectionContext as jest.Mock).mockReturnValue(next);
        } else {
            session.selectedData = { ...data, id: '102' };
            fireEvent.mouseUp(canvas, { button: 2, clientX: 200 });
        }
        fireEvent.click(buttons()[0]);
        expect(emit).not.toHaveBeenCalled();
        expect(message.warning).toHaveBeenCalledWith(i18n.t('lib:selection.changed'));
    });
});

test('the first menu item inserts late detail on the same slice, never a late Flow', () => {
    const { session, canvas } = fixture();
    hit(session, canvas);
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].previousElementSibling).toBeNull();
    expect(buttons()[0].nextElementSibling?.tagName).toBe('HR');
    expect(buttons()[0].querySelector('img')).not.toBeNull();
    const onEmit = jest.fn(() => session.contextMenu.isVisible);
    emit.mockImplementationOnce(onEmit);
    runInAction(() => {
        Object.assign(session.selectedData ?? {}, { rawStartTime: '1700000000000000123', taskId: '0', streamId: '2', connectionId: '8' });
        session.singleLinkLine = { flow: [{ from: data, to: data }] } as unknown as Session['singleLinkLine'];
    });
    const item = insert();
    expect(onEmit).toHaveReturnedWith(false);
    expect(item.viewKey).toBe('timeline.slice');
    expect(item.locators?.[0]).toMatchObject({ displayStartNs: '100', durationNs: '7' });
    expect(item.locators?.[0]).toMatchObject({
        id: '101', rawStartTimeNs: '1700000000000000123', taskId: '0', streamId: '2', connectionId: '8',
    });
    expect(item.source.targets[0]).toMatchObject({ generation: 1, rankId: '0', unverified: false });
    session.singleLinkLine = {};
    expect(buttons()).toHaveLength(0);
});

test.each([
    { id: '102' }, { metaType: 'TEXT' }, { cardId: '1' }, { dbPath: 'other.db' },
    { processId: 'q' }, { threadId: '9' }, { startTime: 101 }, { duration: 8 },
])('a different physical slice never inherits threadDetail (%j)', difference => {
    const { session } = fixture();
    const target = session.selectedUnits[0];
    const metadata = target.metadata as ThreadMetaData;
    const original = { ...data, ...card, type: 'task', color: 'deepBlue' as const, cname: '' };
    selectRenderedSlice(session, metadata, original, undefined, target);
    Object.assign(session.selectedData ?? {}, detail);
    selectRenderedSlice(session, metadata, { ...original, ...difference }, undefined, target);
    for (const key of Object.keys(detail)) expect(session.selectedData).not.toHaveProperty(key);
});

test.each([
    { threadId: '2', processId: 'p', cardId: '0' },
    { threadId: '3', processId: 'q', cardId: '1' },
])('merged click inserts the second database slice with tid=$threadId', async source => {
    const { session, canvas } = fixture();
    const second = { ...lane, ...source, dbPath: 'second.db', metaType: 'TEXT' };
    const metadata = { ...lane, threadId: '', threadSourceList: [lane, second] } as ThreadMetaData;
    const merged = new ThreadUnit(metadata);
    Object.assign(session.unitsConfig, { filterConfig: {} });
    Object.assign(session, { domain: { timePerPx: 1 } });
    const request = window.request;
    try {
        window.request = jest.fn().mockResolvedValueOnce({ data: [[data]] })
            .mockResolvedValueOnce({ data: [[{ ...data, id: '202', startTime: 200 }]] });
        const chart = merged.chart as ChartDesc<'stackStatus'>;
        const [[first, clicked]] = await chart.mapFunc(session, metadata, merged);
        expect(first.startTime).toBe(80);
        expect(clicked).toMatchObject({ dbPath: second.dbPath, startTime: 200, originalStartTime: 200 });
        expect(window.request).toHaveBeenNthCalledWith(2, second.dbPath, expect.objectContaining({
            params: expect.objectContaining({ startTime: 0, endTime: 300, dbPath: second.dbPath }),
        }), { silent: true });
        const onClick = jest.fn();
        selectRenderedSlice(session, metadata, clicked, onClick, merged);
        expect(onClick.mock.calls[0][2]).toMatchObject({ ...source, dbPath: second.dbPath, metaType: second.metaType });
        fireEvent.contextMenu(canvas);
        const item = insert();
        expect(item.source.targets[0]).toMatchObject({ sourceHint: second.dbPath, rankId: second.cardId });
        expect(item.locators?.[0]).toMatchObject({ id: '202', pid: second.processId, tid: second.threadId, metaType: second.metaType });
        expect(message.warning).not.toHaveBeenCalled();
    } finally {
        window.request = request;
    }
});

test('merged clicks reject ambiguous and foreign source tuples', () => {
    const { session } = fixture();
    session.selectedDataUnit = unit('Thread', { ...lane, threadSourceList: [lane, { ...lane, dbPath: 'second.db' }] });
    for (const fields of [{}, { dbPath: 'other.db' }, { dbPath: 'second.db', processId: 'q' }, { threadId: '9' }]) {
        session.selectedData = { ...data, ...fields };
        expect(() => slice(session)).toThrow(expect.objectContaining({ detail: 'sliceSourceMismatch' }));
    }
});

test('repeated and rapid A to B clicks retain only B, without inventing missing hardware IDs', () => {
    const { session, canvas } = fixture();
    hit(session, canvas);
    hit(session, canvas);
    expect(buttons()).toHaveLength(1);
    const previous = session.selectedData;
    hit(session, canvas, '102');
    Object.assign(previous ?? {}, { taskId: '1', rawStartTime: '999' });
    const item = insert();
    expect(item.locators?.[0]).toMatchObject({ id: '102', rawStartTimeNs: '1700000000000000120' });
    expect(item.locators?.[0]).not.toHaveProperty('taskId');
    expect(item.note).toMatch(/硬件切片详情.*界面显示时间.*TASK.*同源/);
});

test.each([false, true])('a right click prefers the completed range over residual slice data and keeps depths (box=%s)', box => {
    const { session, canvas } = fixture();
    session.sliceSelection.active = box;
    session.selectedData = data;
    session.selectedDataUnit = session.selectedUnits[0];
    runInAction(() => {
        session.selectedRange = [100, 200];
        if (box) {
            session.sliceSelection.targetUnit = session.selectedUnits[0];
            session.sliceSelection.rangeOfLevels = [2, 4];
        }
    });
    fireEvent.mouseUp(canvas);
    expect(buttons()).toHaveLength(0);
    fireEvent.contextMenu(canvas);
    const item = insert();
    expect(item.viewKey).toBe('timeline.lane');
    expect(item.scope.timeRange?.startNs).toBe('1700000000000000120');
    expect(item.scope.params).toMatchObject({ displayStartNs: '100', displayEndNs: '200' });
    expect(item.evidence?.lanes).toHaveLength(1);
    if (box) expect(item.scope.params).toMatchObject({ startDepth: 2, endDepth: 4 });
    else expect(item.scope.params).not.toHaveProperty('startDepth');
});

test('a top axis brush without selected lanes inserts only a derived project time range', () => {
    const { session } = fixture();
    session.selectedUnits = [];
    const axis = document.querySelector('.timeStamp canvas') as HTMLElement;
    session.selectedRange = [100.5, 199.5];
    fireEvent.contextMenu(axis);
    expect(buttons()[0].nextElementSibling).toBeNull();
    const item = insert();
    expect(item.viewKey).toBe('timeline.metadata');
    expect(item.source.targets).toEqual([{ derived: true, projectKey: 'p', generation: 1, role: 'primary' }]);
    expect(item.scope).toEqual({
        mode: 'range',
        clock: 'relative',
        timeRange: { startNs: '1700000000000000100', endNs: '1700000000000000200', unit: 'ns' },
        params: { displayStartNs: '100', displayEndNs: '200' },
    });
    expect(item.evidence).toBeUndefined();
    expect(item.locators).toBeUndefined();
});

function unit(name: string, metadata: object): Session['selectedUnits'][number] {
    return { name, metadata } as Session['selectedUnits'][number];
}

function laneHeader(session: Session, target = session.selectedUnits[0]): HTMLElement {
    const view = render(<div className="laneWrapper pinnedScrollArea"><div className="unit-info">
        <span>Stream 2</span><div className="insight-lane-configbar" />
    </div></div>);
    const name = view.getByText('Stream 2');
    laneHeaders.set(name.parentElement as HTMLElement, { session, unit: target });
    return name;
}

function menuAction(key: string): HTMLElement | undefined {
    return Array.from(document.querySelectorAll<HTMLElement>('.menu-item'))
        .find(item => item.textContent === i18n.t(`lib:selection.${key}`));
}

test.each([[false, false], [false, true], [true, true]])('a different header cannot hide or merge the range owners (locked=%s, multi=%s)', (locked, multi) => {
    const { session } = fixture();
    if (multi) session.selectedUnits.push(unit('Thread', { ...lane, threadId: '3' }));
    session.selectedRange = [10, 50];
    session.selectedRangeIsLock = locked;
    const name = laneHeader(session);
    const labels = (): string[] => Array.from(document.querySelectorAll('.menu-item__label'), el => el.textContent ?? '');
    const hide = i18n.t('timeline:contextMenu.Hide');
    const merge = i18n.t('timeline:contextMenu.Merge Units');
    fireEvent.contextMenu(name);
    expect(labels()).toContain(hide);
    if (multi) expect(labels()).toContain(merge);
    const other = unit('Thread', { ...lane, threadId: '9' });
    laneHeaders.set(name.parentElement as HTMLElement, { session, unit: other });
    fireEvent.contextMenu(name);
    expect(labels()).not.toContain(hide);
    expect(labels()).not.toContain(merge);
    expect(menuAction('insertRange')).toBeDefined();
    const item = insert();
    expect(item.evidence?.lanes?.map(l => l.tid)).toEqual(['9']);
    expect(session.selectedRange).toEqual([10, 50]);
    expect(session.selectedUnits).toHaveLength(multi ? 2 : 1);
});

test.each(['child to parent', 'parent to child', 'different row'])('Windows cancels a cross-element right drag: %s', direction => {
    const { session, canvas } = fixture();
    const name = laneHeader(session);
    const parent = name.parentElement as HTMLElement;
    const from = direction === 'parent to child' ? parent : name;
    const to = direction === 'different row' ? canvas : direction === 'parent to child' ? name : parent;
    fireEvent.mouseDown(from, { button: 2, clientX: 10 });
    fireEvent.mouseMove(to, { buttons: 2, clientX: 40 });
    fireEvent.mouseUp(to, { button: 2, clientX: 40 });
    fireEvent.contextMenu(to, { button: 2, clientX: 40 });
    expect(session.contextMenu.isVisible).toBe(false);
    expect(emit).not.toHaveBeenCalled();
    fireEvent.mouseDown(name, { button: 2 });
    fireEvent.mouseUp(name, { button: 2 });
    fireEvent.contextMenu(name, { button: 2 });
    expect(insert().scope.params?.wholeLane).toBe(true);
});

test('a cancelled release does not suppress a keyboard menu', () => {
    const { session } = fixture();
    const name = laneHeader(session);
    fireEvent.mouseDown(name, { button: 2 });
    fireEvent.mouseUp(name.parentElement as HTMLElement, { button: 2 });
    fireEvent.keyDown(name, { key: 'ContextMenu' });
    fireEvent.contextMenu(name);
    expect(insert().scope.params?.wholeLane).toBe(true);
});

test.each(['Windows', 'Linux/macOS'])('header attaches the whole lane instead of a stale slice (%s)', order => {
    const { session } = fixture();
    session.selectedData = { ...data } as Session['selectedData'];
    session.selectedDataUnit = session.selectedUnits[0];
    const name = laneHeader(session);
    fireEvent.mouseDown(name, { button: 2 });
    if (order === 'Linux/macOS') {
        fireEvent.contextMenu(name);
        expect(menuAction('insert')).toBeUndefined();
    }
    fireEvent.mouseUp(name, { button: 2 });
    if (order === 'Windows') fireEvent.contextMenu(name);
    const item = insert();
    expect(item.viewKey).toBe('timeline.lane');
    expect(item.title).toContain(i18n.t('lib:selection.fullTime'));
    expect(item.title).toContain('Stream 2');
    expect(item.scope.params).toEqual({ wholeLane: true, displayStartNs: '0', displayEndNs: '500' });
    expect(item.scope.timeRange).toMatchObject({ startNs: '1700000000000000020', endNs: '1700000000000000520' });
    expect(session.selectedRange).toBeUndefined();
});

test.each(['insert', 'insertRange'])('locked box and whole lane have independent scopes: %s', action => {
    const { session } = fixture();
    session.selectedRange = [15, 42];
    session.selectedRangeIsLock = true;
    Object.assign(session.sliceSelection, { active: true, targetUnit: session.selectedUnits[0], rangeOfLevels: [2, 3] });
    const other = unit('Thread', { ...lane, threadId: '9' });
    fireEvent.contextMenu(laneHeader(session, other));
    expect(menuAction('insert')).toBeDefined();
    expect(menuAction('insertRange')).toBeDefined();
    fireEvent.click(menuAction(action) as HTMLElement);
    const item: UiSelection = emit.mock.calls[0][0][0];
    expect(item.evidence?.lanes?.[0].tid).toBe(action === 'insert' ? '9' : '2');
    expect(item.scope.params).toEqual(action === 'insert'
        ? { wholeLane: true, displayStartNs: '0', displayEndNs: '500' }
        : { startDepth: 2, endDepth: 3, displayStartNs: '15', displayEndNs: '42' });
    expect(session.selectedRange).toEqual([15, 42]);
    expect(session.selectedRangeIsLock).toBe(true);
});

test('mixed whole lanes retain cross-rank sources, merged threads and counter series through normalization', () => {
    globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
    const { normalizeSelection } = jest.requireActual('../../../insight_web_agent/server/services/selectionProjection.mjs');
    const { session } = fixture();
    const second = { ...lane, cardId: '1', dbPath: 'second.db' };
    session.selectedUnits.push(unit('Thread', { ...second, threadSourceList: [second, lane] }),
        unit('Counter', { ...card, threadName: 'HBM', dataType: ['read', 'write'] }));
    fireEvent.contextMenu(laneHeader(session, session.selectedUnits[1]));
    fireEvent.click(menuAction('insert') as HTMLElement);
    expect(emit).toHaveBeenCalledTimes(1);
    const items: UiSelection[] = emit.mock.calls[0][0].map((item: UiSelection) => normalizeSelection(JSON.parse(JSON.stringify(item))));
    expect(items.map(item => item.viewKey)).toEqual(['timeline.lane', 'timeline.counter']);
    expect(items[0].evidence?.lanes?.map(l => l.targetIndex)).toEqual([0, 1]);
    expect(items[0].evidence?.lanes?.[1].threads?.map(t => t.targetIndex)).toEqual([1, 0]);
    expect(items[0].scope.params).toMatchObject({ wholeLane: true, mixedOffsets: true });
    expect(items[1].scope.params).toMatchObject({ wholeLane: true, viewport: false, series: ['read', 'write'] });
});

test.each(['owner', 'duration', 'threads', 'offset', 'targets', 'unmounted'])('whole lane refuses stale %s', change => {
    const { session } = fixture();
    const metadata = session.selectedUnits[0].metadata as ThreadMetaData;
    metadata.threadIdList = ['2', '3'];
    const name = laneHeader(session);
    fireEvent.contextMenu(name);
    act(() => runInAction(() => {
        if (change === 'owner') (getSelectionSession as jest.Mock).mockReturnValue(undefined);
        if (change === 'duration') session.endTimeAll = 600;
        if (change === 'threads') metadata.threadIdList?.push('4');
        if (change === 'offset') session.unitsConfig.offsetConfig.timestampOffset['0__device'] = 30;
        if (change === 'targets') session.selectedUnits.push(unit('Thread', lane));
        if (change === 'unmounted') name.parentElement?.remove();
    }));
    fireEvent.click(menuAction('insert') as HTMLElement);
    expect(emit).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenCalledWith(i18n.t('lib:selection.changed'));
});

test('header controls, drags, grouping rows and unavailable chat do not expose whole lanes', () => {
    const { session } = fixture();
    const name = laneHeader(session);
    fireEvent.contextMenu(name.nextElementSibling as Element);
    expect(menuAction('insert')).toBeUndefined();
    fireEvent.mouseDown(name, { button: 2, clientX: 1 });
    fireEvent.mouseUp(name, { button: 2, clientX: 12 });
    fireEvent.contextMenu(name);
    expect(menuAction('insert')).toBeUndefined();
    (getSelectionSession as jest.Mock).mockReturnValueOnce(undefined);
    fireEvent.contextMenu(name);
    expect(menuAction('insert')).toBeUndefined();
    laneHeaders.set(name.parentElement as HTMLElement, { session, unit: unit('Process', lane) });
    fireEvent.contextMenu(name);
    expect(menuAction('insert')).toBeUndefined();
});

test('whole lane batches reject incomplete data, mixed containers and overflow without partial results', () => {
    const { session } = fixture();
    const thread = session.selectedUnits[0];
    expect(() => captureWholeLanes(session, [thread, unit('Card', card)])).toThrow(expect.objectContaining({ detail: 'unsupportedLane' }));
    expect(() => captureWholeLanes(session, Array(65).fill(thread))).toThrow(expect.objectContaining({ detail: 'tooManyLanes' }));
    session.endTimeAll = undefined;
    expect(() => captureWholeLanes(session, [thread])).toThrow(expect.objectContaining({ detail: 'laneNotReady' }));
});

test.each([{ metaType: 'CANN_API' }, { cardId: '1' }])('mixed clock or offset brush inserts relative time with per-card shifts (%j)', other => {
    const { session, canvas } = fixture();
    session.selectedUnits.push(unit('Thread', { ...lane, ...other }));
    session.selectedRange = [100, 200];
    fireEvent.contextMenu(canvas);
    const item = insert();
    expect(item.scope.clock).toBe('relative');
    expect(item.scope.timeRange).toEqual({ startNs: '1700000000000000100', endNs: '1700000000000000200', unit: 'ns' });
    expect(item.scope.params).toMatchObject({ mixedOffsets: true, displayStartNs: '100', displayEndNs: '200' });
    const offsets = (item.scope.params?.cardOffsets as string[]).map(value => JSON.parse(value));
    expect(offsets).toEqual(item.source.targets.map(({ rankId }, targetIndex) => ({
        targetIndex, hostOffsetNs: '0', deviceOffsetNs: rankId === '0' ? '20' : '0',
    })));
    expect(item.note).toContain('按各卡偏移换算');
});

test('same-card TEXT lanes retain their clock in either order after server normalization', () => {
    // jsdom lacks structuredClone; the server mapping catalog contains only JSON data.
    globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
    const { normalizeSelection } = jest.requireActual('../../../insight_web_agent/server/services/selectionProjection.mjs');
    const { session } = fixture();
    session.selectedRange = [100, 200];
    for (const sides of [['host', 'device'], ['device', 'host']]) {
        session.selectedUnits = sides.map(offsetSide => unit('Thread', { ...lane, metaType: 'TEXT', offsetSide }));
        const [item] = captureRange(session);
        expect(item.scope.clock).toBe('relative');
        expect(item.evidence?.lanes?.map(entry => entry.clock)).toEqual(sides);
        expect(normalizeSelection(JSON.parse(JSON.stringify(item))).evidence.lanes).toEqual(item.evidence?.lanes);
    }
});

test.each([
    { other: { cardId: '1' }, clock: 'relative' },
    { other: { metaType: 'CANN_API' }, clock: 'relative' },
    { other: { threadId: '3' }, clock: 'device' },
])('merged thread sources use the common shift only when compatible: $clock', ({ other, clock }) => {
    const { session } = fixture();
    session.selectedRange = [100, 200];
    session.selectedUnits = [unit('Thread', { ...lane, threadSourceList: [lane, { ...lane, ...other }] })];
    const [item] = captureRange(session);
    expect(item.scope.clock).toBe(clock);
    expect(item.scope.timeRange?.startNs).toBe(clock === 'device' ? '1700000000000000120' : '1700000000000000100');
    expect(item.evidence?.lanes?.[0].threads?.map(t => t.clock)).toEqual(['device', 'metaType' in other ? 'host' : 'device']);
    expect(item.evidence?.lanes?.[0].threads?.[1].targetIndex).toBe('cardId' in other ? 1 : 0);
});

test('mixed brush drops containers and emits lanes and counters in one batch with independent targets', () => {
    const { session, canvas } = fixture();
    const root = unit('Root', {});
    const group = unit('Group', card);
    const container = unit('Card', card);
    const counter = unit('Counter', { cardId: '1', dataType: ['utilization'], threadName: 'GPU' });
    session.selectedUnits = [root, group, container, counter, session.selectedUnits[0]];
    session.selectedRange = [10, 20];
    fireEvent.contextMenu(canvas);
    const first = insert();
    const items: UiSelection[] = emit.mock.calls[0][0];
    expect(items.map(i => i.viewKey)).toEqual(['timeline.lane', 'timeline.counter']);
    expect(items.map(i => i.source.targets[0].rankId)).toEqual(['0', '1']);
    expect(first.evidence?.lanes).toHaveLength(1);
    expect(items[1].scope.params).toMatchObject({ series: ['utilization'], viewport: false });
    expect(items[1].evidence?.lanes?.[0].targetIndex).toBe(0);
    session.selectedUnits = [counter];
    expect(captureRange(session).map(i => i.viewKey)).toEqual(['timeline.counter']);
    session.selectedUnits = [root, group, container];
    expect(captureRange(session)[0].evidence?.lanes).toHaveLength(1);
    session.selectedUnits = [root, group];
    const [time] = captureRange(session);
    expect(time.viewKey).toBe('timeline.metadata');
    expect(time.source.targets[0].derived).toBe(true);
    expect(time.evidence).toBeUndefined();
});

test('rounded nanoseconds, empty or invalid raw timestamps and long path-like lane names', () => {
    const { session } = fixture();
    session.selectedDataUnit = unit('Thread', { ...lane, threadName: '/data/private.db ' + '长'.repeat(300) });
    for (const rawStartTime of ['', '  ', 'abc', '9223372036854775808']) {
        session.selectedData = { ...data, rawStartTime, startTime: 100.6, duration: 6.999 };
        const item = slice(session);
        expect(item.locators?.[0]).toMatchObject({
            rawStartTimeNs: '1700000000000000121', displayStartNs: '101', relativeStartNs: '121', durationNs: '7',
        });
        expect(item.evidence?.lanes?.[0].laneKey).toHaveLength(250);
    }
    session.selectedRange = [10, 20];
    session.selectedUnits = [session.selectedDataUnit];
    const key = captureRange(session)[0].evidence?.lanes?.[0].laneKey;
    expect(key).toHaveLength(250);
    expect(key).not.toContain('private.db');
});

test('a precise raw timestamp survives an unavailable base and unsafe relative and display values', () => {
    const { session } = fixture();
    session.startTime = '';
    session.selectedDataUnit = session.selectedUnits[0];
    session.selectedData = { ...data, rawStartTime: ' 123 ', startTime: 1e17 };
    const item = slice(session);
    expect(item.scope.timeRange).toMatchObject({ startNs: '123', endNs: '130' });
    expect(item.locators?.[0]).not.toHaveProperty('relativeStartNs');
    expect(item.locators?.[0]).not.toHaveProperty('displayStartNs');
});

test('TEXT uses the clicked thread in merged lanes but rejects mismatches in ordinary lanes', () => {
    const { session } = fixture();
    const textLane = { ...lane, metaType: 'TEXT' };
    session.selectedData = { ...data, threadId: '3' };
    for (const merged of [{ threadIdList: ['2', '3'] }, { threadSourceList: [textLane, { ...textLane, threadId: '3' }] }]) {
        session.selectedDataUnit = unit('Thread', { ...textLane, ...merged });
        expect(slice(session).locators?.[0].tid).toBe('3');
    }
    session.selectedDataUnit = unit('Thread', textLane);
    expect(() => slice(session)).toThrow(expect.objectContaining({ detail: 'sliceSourceMismatch' }));
});

test.each(['', '18446744073709551615', '9223372036854775808'])('unready base %j warns and logs the reason', start => {
    const { session, canvas } = fixture();
    session.startTime = start;
    hit(session, canvas);
    fireEvent.click(buttons()[0]);
    expect(emit).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenCalledWith(i18n.t('lib:selection.reasons.parsingNotReady'));
    expect(logger).toHaveBeenCalledWith('TimelineSelection', expect.stringMatching(/reason=invalid detail=parsingNotReady.*Error: invalid/), 'warn');
});

test('non-slices without locator fields or with negative duration never offer insertion', () => {
    const { session, canvas } = fixture();
    for (const field of ['cardId', 'metaType', 'processId', 'threadId', 'id', 'duration']) {
        session.selectedUnits = [unit('Thread', { ...lane, [field]: '' })];
        session.selectedData = { ...data, [field]: field === 'duration' ? -1 : '' };
        session.selectedDataUnit = session.selectedUnits[0];
        fireEvent.contextMenu(canvas);
        expect(buttons()).toHaveLength(0);
        expect(() => slice(session)).toThrow(expect.objectContaining({ detail: 'sliceMissingField' }));
    }
});

test('invalid times, overflow and invalid box levels report distinct reasons', () => {
    const { session } = fixture();
    session.selectedRange = [20, 10];
    expect(() => captureRange(session)).toThrow(expect.objectContaining({ detail: 'timeRangeInvalid' }));
    session.selectedRange = [10, 20];
    session.startTime = '9223372036854775807';
    expect(() => captureRange(session)).toThrow(expect.objectContaining({ detail: 'timeOutOfRange' }));
    session.startTime = '0';
    session.selectedDataUnit = session.selectedUnits[0];
    session.selectedData = { ...data, startTime: 1e17 };
    expect(() => slice(session)).toThrow(expect.objectContaining({ detail: 'timeOutOfRange' }));
    session.selectedData = { ...data, duration: Infinity };
    expect(() => slice(session)).toThrow(expect.objectContaining({ detail: 'timeRangeInvalid' }));
    session.sliceSelection.active = true;
    session.sliceSelection.targetUnit = session.selectedUnits[0];
    session.sliceSelection.rangeOfLevels = [2, 1];
    expect(() => captureRange(session)).toThrow(expect.objectContaining({ detail: 'boxSelectionInvalid' }));
});

test('lane limit applies to each split selection; per-lane limits apply to both thread lists', () => {
    const { session } = fixture();
    session.selectedRange = [10, 20];
    const thread = session.selectedUnits[0];
    const counter = unit('Counter', { ...card, dataType: ['load'] });
    session.selectedUnits = [...Array(33).fill(thread), ...Array(32).fill(counter)];
    expect(captureRange(session).map(item => [item.viewKey, item.evidence?.lanes?.length]))
        .toEqual([['timeline.lane', 33], ['timeline.counter', 32]]);
    session.selectedUnits = [...Array(65).fill(thread), counter];
    expect(() => captureRange(session)).toThrow(expect.objectContaining({ reason: 'tooLarge', detail: 'tooManyLanes' }));
    for (const key of ['threadSourceList', 'threadIdList']) {
        session.selectedUnits = [unit('Thread', { ...lane, [key]: Array(65).fill('1') })];
        expect(() => captureRange(session)).toThrow(expect.objectContaining({ reason: 'tooLarge', detail: 'tooManyThreads' }));
    }
});

test('empty selections, unfinished boxes and unavailable chat do not offer insertion', () => {
    const { session, canvas } = fixture();
    fireEvent.contextMenu(canvas);
    expect(buttons()).toHaveLength(0);
    expect(session.contextMenu.isVisible).toBe(true);
    session.sliceSelection.active = true;
    session.sliceSelection.targetUnit = session.selectedUnits[0];
    session.sliceSelection.rangeOfLevels = [0, -1];
    session.selectedRange = [10, 20];
    hit(session, canvas);
    expect(buttons()).toHaveLength(0);
    session.sliceSelection.active = false;
    (getSelectionSession as jest.Mock).mockReturnValue(undefined);
    fireEvent.contextMenu(canvas);
    expect(buttons()).toHaveLength(0);
    expect(session.contextMenu.isVisible).toBe(true);
});

test('editable fields and axis controls keep their own context menus', () => {
    const { session } = fixture();
    session.selectedRange = [10, 20];
    for (const target of document.querySelectorAll('.laneWrapper input, .laneWrapper textarea, [contenteditable], .timeStamp button')) {
        fireEvent.contextMenu(target);
        expect(session.contextMenu.isVisible).toBe(false);
    }
});

test('a failed insert closes the menu and uses the detailed selection warning', () => {
    const { session, canvas } = fixture();
    hit(session, canvas);
    emit.mockImplementationOnce(() => { throw new SelectionError('tooLarge', 'payloadTooLarge'); });
    fireEvent.click(buttons()[0]);
    expect(session.contextMenu.isVisible).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(message.warning).toHaveBeenCalledWith(i18n.t('lib:selection.reasons.payloadTooLarge'));
    expect(logger).toHaveBeenCalledWith('TimelineSelection', expect.stringContaining('reason=tooLarge detail=payloadTooLarge'), 'warn');
});

test.each(['project', 'generation', 'reload', 'scope', 'draft', 'slice', 'identity', 'range', 'unit', 'source', 'depth'])(
    'changing %s after opening the menu cannot retarget insertion', change => {
        const { session, canvas } = fixture();
        const project = { ...context.projects[0] };
        const owner = { generation: 'frame', draftId: 'draft', context: { ...context, projects: [project] } };
        (getSelectionSession as jest.Mock).mockReturnValue(owner);
        if (['range', 'unit', 'source', 'depth'].includes(change)) {
            session.selectedRange = [100, 200];
            if (change === 'depth') {
                session.sliceSelection.active = true;
                session.sliceSelection.targetUnit = session.selectedUnits[0];
                session.sliceSelection.rangeOfLevels = [0, 1];
            }
            fireEvent.contextMenu(canvas);
        } else {
            hit(session, canvas);
        }
        expect(buttons()).toHaveLength(1);
        act(() => runInAction(() => {
            switch (change) {
                case 'project': session.projectName = 'other'; break;
                case 'generation': project.generation++; break;
                case 'reload': owner.context.projects = [{ ...project, generation: 2 }]; break;
                case 'scope': owner.context.scopeVersion++; break;
                case 'draft': (getSelectionSession as jest.Mock).mockReturnValue({ ...owner, draftId: 'next' }); break;
                case 'slice': session.selectedData = { ...data }; break;
                case 'identity': Object.assign(session.selectedData ?? {}, { id: '102' }); break;
                case 'range': if (session.selectedRange) session.selectedRange[0]++; break;
                case 'unit': session.selectedUnits = [unit('Thread', { ...lane, threadId: '3' })]; break;
                case 'source': Object.assign(session.selectedUnits[0].metadata, { dbPath: 'other.db' }); break;
                case 'depth': session.sliceSelection.rangeOfLevels[1]++; break;
            }
        }));
        fireEvent.click(buttons()[0]);
        expect(emit).not.toHaveBeenCalled();
        expect(session.contextMenu.isVisible).toBe(false);
        expect(message.warning).toHaveBeenCalledWith(i18n.t('lib:selection.changed'));
    },
);

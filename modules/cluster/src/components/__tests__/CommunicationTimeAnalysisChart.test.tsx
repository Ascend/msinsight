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
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import CommunicationTimeAnalysisChart, {
    AnalysisChartData,
    consumeCommunicationChartZoomData,
    getEChartsTooltipStyle,
    getRankDataZoomRange,
    initWebGLDataZoom,
} from '../communication/CommunicationTimeAnalysisChart';
import { useEventBus } from '../../utils/eventBus';
import * as insightUtils from '@insight/lib/utils';
import i18n, { resources } from '@insight/lib/i18n';
import { notification } from 'antd';
import { registerCommunicationChartConsumer } from '../../agent/communicationController';

const mockRefValues: Array<{ current: unknown }> = [];

jest.mock('react', () => {
    const actual = jest.requireActual('react');
    const useRef = (initialValue: unknown): { current: unknown } => mockRefValues.shift() ?? actual.useRef(initialValue);
    const react = { ...actual, useRef };
    return { __esModule: true, ...react, default: react };
});
jest.mock('mobx-react-lite', () => ({ observer: (component: React.ComponentType) => component }));
jest.mock('../../utils/eventBus', () => ({ useEventBus: jest.fn() }));
jest.mock('../../agent/communicationController', () => ({ registerCommunicationChartConsumer: jest.fn() }));
jest.mock('../../connection', () => ({ __esModule: true, default: { send: jest.fn() } }));
jest.mock('@insight/lib/icon', () => ({ ResetIcon: () => null }), { virtual: true });
jest.mock('@insight/lib/theme', () => ({
    themeInstance: {
        getThemeType: () => ({ colorPalette: new Proxy({}, { get: () => '#000' }) }),
    },
}), { virtual: true });
jest.mock('@insight/lib/utils', () => ({
    ...jest.requireActual('@insight/lib/utils'),
    disposeAdaptiveEchart: jest.fn(),
    getAdaptiveEchart: jest.fn(),
}));
jest.mock('../communication/CommunicationTimeWebGLRenderer', () => ({
    ...jest.requireActual('../communication/CommunicationTimeWebGLRenderer'),
    createCommunicationTimeWebGLRenderer: jest.fn(() => null),
}));

beforeEach(() => {
    jest.mocked(registerCommunicationChartConsumer).mockReturnValue(jest.fn());
});

it('uses the same visual defaults as the ECharts HTML tooltip', () => {
    expect(getEChartsTooltipStyle()).toEqual({
        background: '#fff',
        color: '#666',
        boxShadow: '1px 2px 10px rgba(0, 0, 0, .2)',
        borderRadius: '4px',
        borderStyle: 'solid',
        borderWidth: '1px',
        padding: '10px',
        fontFamily: '\'Inter\', -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, Oxygen, Ubuntu, Cantarell, \'Fira Sans\', \'Droid Sans\', sans-serif',
        fontSize: '14px',
        lineHeight: '21px',
    });
});

it('starts WebGL charts with the full rank and time range', () => {
    const chartOption = {
        dataZoom: [
            { start: 0, end: 10 },
            { start: 90, end: 100 },
        ],
    };

    initWebGLDataZoom(chartOption);

    expect(chartOption.dataZoom).toEqual([
        { start: 0, end: 100 },
        { start: 0, end: 100 },
    ]);
});

it('restores a saved horizontal range without limiting the WebGL rank range', () => {
    const chartOption = {
        dataZoom: [
            { start: 0, end: 100 },
            { start: 90, end: 100 },
        ],
    };

    initWebGLDataZoom(chartOption, { start: 20, end: 40 });

    expect(chartOption.dataZoom).toEqual([
        { start: 20, end: 40 },
        { start: 0, end: 100 },
    ]);
});

it('keeps the saved horizontal range until the chart update consumes it', () => {
    const session = { communicationChartZoomData: { start: 20, end: 40 } };
    const update = jest.fn();

    consumeCommunicationChartZoomData(session, update);

    expect(update).toHaveBeenCalledWith({ start: 20, end: 40 });
    expect(session.communicationChartZoomData).toBeUndefined();
});

it('uses string rank values when positioning within ten thousand ranks', () => {
    const rankIds = Array.from({ length: 10000 }, (_, index) => `${index}`);

    expect(getRankDataZoomRange(rankIds, '5050')).toEqual({
        startValue: '5040',
        endValue: '5060',
    });
});

it('handles shortcuts only while the chart is focused, and releases focus with Escape', () => {
    const originalResizeObserver = global.ResizeObserver;
    global.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    const chart = {
        on: jest.fn(),
        off: jest.fn(),
        resize: jest.fn(),
        setOption: jest.fn(),
        getZr: () => ({ on: jest.fn(), off: jest.fn() }),
        isDisposed: () => false,
        containPixel: () => false,
        getOption: () => ({ dataZoom: [{ start: 20, end: 60 }, { start: 0, end: 100 }], yAxis: [{ data: ['0', '1', '2', '3'] }] }),
        dispatchAction: jest.fn(),
    };
    (insightUtils.getAdaptiveEchart as jest.Mock).mockReturnValue(chart);
    global.session.selectedClusterPath = 'cluster';
    global.session.clusterList = [{ name: 'cluster', path: 'cluster', parsed: true, durationParsed: true }];
    const sizeSpy = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    const heightSpy = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(460);
    const { container, unmount } = render(<CommunicationTimeAnalysisChart
        dataSource={{ minTime: 0, maxTime: 100, data: [] }} session={global.session} loading={false}
    />);
    const chartDom = container.querySelector('#hccl') as HTMLDivElement;
    fireEvent.keyDown(chartDom, { key: 'w' });
    expect(chart.dispatchAction).not.toHaveBeenCalled();
    act(() => chartDom.focus());
    fireEvent.keyDown(chartDom, { key: 'w' });
    expect(chart.dispatchAction).toHaveBeenLastCalledWith(expect.objectContaining({ dataZoomIndex: 0 }));
    fireEvent.keyDown(chartDom, { key: 'W', shiftKey: true });
    expect(chart.dispatchAction).toHaveBeenLastCalledWith(expect.objectContaining({ dataZoomIndex: 1 }));
    chart.dispatchAction.mockClear();
    fireEvent.keyDown(chartDom, { key: 'w', ctrlKey: true });
    fireEvent.keyDown(chartDom, { key: 'w', isComposing: true });
    const input = document.createElement('input');
    chartDom.appendChild(input);
    fireEvent.keyDown(input, { key: 'w' });
    expect(chart.dispatchAction).not.toHaveBeenCalled();
    fireEvent.keyDown(chartDom, { key: 'Escape' });
    expect(document.activeElement).not.toBe(chartDom);
    fireEvent.keyDown(chartDom, { key: 'w' });
    expect(chart.dispatchAction).not.toHaveBeenCalled();
    unmount();
    sizeSpy.mockRestore();
    heightSpy.mockRestore();
    global.ResizeObserver = originalResizeObserver;
});

it('uses the latest operator data when a hidden chart initializes after becoming visible', () => {
    jest.useFakeTimers();
    const originalResizeObserver = global.ResizeObserver;
    let resizeCallback: ResizeObserverCallback = () => {};
    global.ResizeObserver = class {
        constructor(callback: ResizeObserverCallback) {
            resizeCallback = callback;
        }

        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    const chart = {
        on: jest.fn(),
        off: jest.fn(),
        getZr: jest.fn(() => ({ on: jest.fn(), off: jest.fn() })),
        isDisposed: jest.fn(() => false),
        getOption: jest.fn(() => ({ dataZoom: [{ start: 0, end: 100 }, { start: 0, end: 100 }] })),
        setOption: jest.fn(),
        resize: jest.fn(),
    };
    const getAdaptiveEchart = insightUtils.getAdaptiveEchart as jest.Mock;
    const disposeAdaptiveEchart = insightUtils.disposeAdaptiveEchart as jest.Mock;
    getAdaptiveEchart.mockReturnValue(chart);
    global.session.selectedClusterPath = 'cluster';
    global.session.clusterList = [{
        name: 'cluster',
        path: 'cluster',
        parsed: true,
        durationParsed: true,
    }];
    const emptyData = { minTime: 0, maxTime: 0, data: [] } as AnalysisChartData;
    const operatorData = {
        minTime: 0,
        maxTime: 100,
        data: [{
            rankId: '0',
            dbPath: 'rank-0.db',
            lists: {
                compare: [{ operatorName: 'AllReduce', startTime: 0, duration: 100 }],
                baseline: [],
                diff: [],
            },
        }],
    } as AnalysisChartData;

    const { container, rerender } = render(<CommunicationTimeAnalysisChart
        dataSource={emptyData}
        session={global.session}
        loading={false}
    />);
    rerender(<CommunicationTimeAnalysisChart
        dataSource={operatorData}
        session={global.session}
        loading={false}
    />);
    const chartDom = container.querySelector('#hccl') as HTMLDivElement;
    Object.defineProperties(chartDom, {
        clientHeight: { configurable: true, value: 460 },
        clientWidth: { configurable: true, value: 1000 },
    });

    act(() => {
        resizeCallback([], {} as ResizeObserver);
        jest.advanceTimersByTime(20);
    });

    expect(getAdaptiveEchart).toHaveBeenCalledTimes(1);
    expect(chart.setOption).toHaveBeenCalledWith(expect.objectContaining({
        yAxis: expect.objectContaining({ data: ['0'] }),
    }), { notMerge: true });

    getAdaptiveEchart.mockReset();
    disposeAdaptiveEchart.mockReset();
    global.ResizeObserver = originalResizeObserver;
});

describe('registered communication chart consumer', () => {
    const registerConsumer = registerCommunicationChartConsumer as jest.Mock;
    const originalResizeObserver = global.ResizeObserver;
    const resizeObservers: Array<{ callback: ResizeObserverCallback }> = [];
    let width = 1000;
    const height = 460;
    let widthSpy: jest.SpyInstance;
    let heightSpy: jest.SpyInstance;
    const createData = (name = 'Send'): AnalysisChartData => ({
        minTime: 0,
        maxTime: 20000000,
        data: [{
            rankId: '0',
            dbPath: 'rank-0.db',
            lists: {
                compare: [{ operatorName: name, startTime: 10000000, duration: 10000000 }],
                baseline: [],
                diff: [],
            },
        }],
    });
    const target = { startValue: 10, endValue: 20, rankId: '0', name: 'Send' };
    const chart = {
        on: jest.fn(),
        off: jest.fn(),
        getZr: () => ({ on: jest.fn(), off: jest.fn() }),
        isDisposed: jest.fn(() => false),
        getOption: () => ({ dataZoom: [{ start: 0, end: 100 }, { start: 0, end: 100 }], yAxis: [{ data: ['0'] }] }),
        setOption: jest.fn(),
        resize: jest.fn(),
        dispatchAction: jest.fn(),
    };
    const getConsumer = (): ((value: typeof target) => void) => registerConsumer.mock.calls[registerConsumer.mock.calls.length - 1][2];
    const mountChart = (data = createData(), loading = false) => {
        const view = render(<CommunicationTimeAnalysisChart dataSource={data} session={global.session} loading={loading} />);
        (view.container.querySelector('#hccl') as HTMLDivElement).scrollIntoView = jest.fn();
        return {
            ...view,
            update: (next = data, pending = false): void => {
                view.rerender(<CommunicationTimeAnalysisChart dataSource={next} session={global.session} loading={pending} />);
            },
        };
    };
    const resize = (): void => act(() => {
        resizeObservers[0].callback([], {} as ResizeObserver);
        jest.advanceTimersByTime(20);
    });

    beforeEach(() => {
        jest.useFakeTimers();
        resizeObservers.length = 0;
        width = 1000;
        widthSpy = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
        heightSpy = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
        global.ResizeObserver = class {
            constructor(callback: ResizeObserverCallback) {
                resizeObservers.push({ callback });
            }

            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        } as unknown as typeof ResizeObserver;
        chart.isDisposed.mockReturnValue(false);
        (insightUtils.getAdaptiveEchart as jest.Mock).mockReturnValue(chart);
        registerConsumer.mockReset().mockImplementation(() => jest.fn());
        (useEventBus as jest.Mock).mockReset();
        global.session.selectedClusterPath = 'cluster';
        global.session.clusterList = [{ name: 'cluster', path: 'cluster', parsed: true, durationParsed: true }];
    });

    afterEach(() => {
        cleanup();
        widthSpy.mockRestore();
        heightSpy.mockRestore();
        global.ResizeObserver = originalResizeObserver;
        (insightUtils.getAdaptiveEchart as jest.Mock).mockReset();
        jest.useRealTimers();
    });

    it('applies the latest hidden data before publishing an executable consumer', () => {
        width = 0;
        const view = mountChart(createData('Old'));
        const latestData = createData();
        view.update(latestData);
        expect(registerConsumer).not.toHaveBeenCalled();
        chart.setOption.mockImplementationOnce(() => expect(registerConsumer).not.toHaveBeenCalled());
        width = 1000;
        resize();
        expect(insightUtils.getAdaptiveEchart).toHaveBeenCalledTimes(1);
        expect(chart.setOption).toHaveBeenCalledWith(expect.objectContaining({ yAxis: expect.objectContaining({ data: ['0'] }) }), { notMerge: true });
        expect(registerConsumer).toHaveBeenLastCalledWith(global.session, latestData, expect.any(Function));
        act(() => getConsumer()(target));
        expect(chart.dispatchAction).toHaveBeenNthCalledWith(1, { type: 'dataZoom', dataZoomIndex: 0, startValue: 10, endValue: 20 });
        expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'highlight', seriesIndex: 0, name: '0-Send' });
    });

    it('replaces the consumer without reapplying data when loading completes', () => {
        const view = mountChart();
        const previous = getConsumer();
        const next = createData();
        view.update(next, true);
        expect(() => previous(target)).toThrow();
        expect(registerConsumer).toHaveBeenCalledTimes(1);
        const count = chart.setOption.mock.calls.length;
        view.update(next);
        expect(chart.setOption).toHaveBeenCalledTimes(count);
        expect(registerConsumer).toHaveBeenLastCalledWith(global.session, next, expect.any(Function));
        expect(() => previous(target)).toThrow();
        view.unmount();
        expect(() => getConsumer()(target)).toThrow();
        expect(chart.dispatchAction).not.toHaveBeenCalled();
    });
});

it('targets both zoom axes when locating a slow operator with a string rank ID', () => {
    jest.useFakeTimers();
    const rankIds = Array.from({ length: 10000 }, (_, index) => `${index}`);
    const chart = {
        getOption: jest.fn(() => ({ yAxis: [{ data: rankIds }] })),
        dispatchAction: jest.fn(),
    };
    mockRefValues.push({ current: null }, { current: chart });

    let slowRankHandler: ((params: unknown) => void) | undefined;
    (useEventBus as jest.Mock).mockImplementation((event, handler) => {
        if (event === 'onClickSlowRankOp') {
            slowRankHandler = handler;
        }
    });

    render(<CommunicationTimeAnalysisChart
        dataSource={{ minTime: 0, maxTime: 0, data: [] } as AnalysisChartData}
        session={global.session}
        loading={false}
    />);

    act(() => slowRankHandler?.({ startValue: 10, endValue: 20, rankId: '5050', name: 'Send' }));
    expect(chart.dispatchAction).toHaveBeenNthCalledWith(1, {
        type: 'dataZoom',
        dataZoomIndex: 0,
        startValue: 10,
        endValue: 20,
    });
    expect(chart.dispatchAction).toHaveBeenNthCalledWith(2, {
        type: 'dataZoom',
        dataZoomIndex: 1,
        startValue: '5040',
        endValue: '5060',
    });
});

it.each([false, true])('downplays only the latest five-second highlight (replace: %s)', replace => {
    jest.useFakeTimers();
    const chart = {
        isDisposed: jest.fn(() => false),
        getOption: jest.fn(() => ({ yAxis: [{ data: [] }] })),
        dispatchAction: jest.fn(),
    };
    mockRefValues.push({ current: null }, { current: chart });

    let slowRankHandler: ((params: unknown) => void) | undefined;
    (useEventBus as jest.Mock).mockImplementation((event, handler) => {
        if (event === 'onClickSlowRankOp') {
            slowRankHandler = handler;
        }
    });

    render(<CommunicationTimeAnalysisChart
        dataSource={{ minTime: 0, maxTime: 0, data: [] } as AnalysisChartData}
        session={global.session}
        loading={false}
    />);

    act(() => slowRankHandler?.({ startValue: 0, endValue: 1, rankId: 0, name: 'Send' }));
    expect(chart.dispatchAction).toHaveBeenCalledWith({
        type: 'highlight',
        seriesIndex: 0,
        name: '0-Send',
    });

    if (replace) {
        act(() => jest.advanceTimersByTime(1000));
        act(() => slowRankHandler?.({ startValue: 0, endValue: 1, rankId: 0, name: 'Send' }));
        chart.dispatchAction.mockClear();
        act(() => jest.advanceTimersByTime(4000));
        expect(chart.dispatchAction).not.toHaveBeenCalled();
    }
    act(() => jest.advanceTimersByTime(replace ? 1000 : 5000));
    expect(chart.dispatchAction).toHaveBeenLastCalledWith({
        type: 'downplay',
        seriesIndex: 0,
        name: '0-Send',
    });
});

it('updates an open tail alignment tip when switching languages and keeps its dismiss action', async () => {
    jest.useFakeTimers();
    const originalLanguage = i18n.language;
    const openSpy = jest.spyOn(notification, 'open').mockImplementation(() => {});
    const closeSpy = jest.spyOn(notification, 'close').mockImplementation(() => {});
    let slowRankHandler: ((params: unknown) => void) | undefined;
    (useEventBus as jest.Mock).mockImplementation((event, handler) => {
        if (event === 'onClickSlowRankOp') {
            slowRankHandler = handler;
        }
    });

    try {
        await act(async () => { await i18n.changeLanguage('zhCN'); });
        const chartView = render(<CommunicationTimeAnalysisChart
            dataSource={{ minTime: 0, maxTime: 0, data: [] } as AnalysisChartData}
            session={global.session}
            loading={false}
        />);
        act(() => slowRankHandler?.({ startValue: 10, endValue: 20, rankId: '0', name: 'AllReduce' }));
        expect(openSpy).toHaveBeenCalledTimes(1);
        const tip = openSpy.mock.calls[0][0];
        expect(tip).toEqual(expect.objectContaining({ duration: 5, placement: 'top' }));
        const tipView = render(<><div>{tip.message}</div><div>{tip.description}</div>{tip.btn}</>);

        for (const language of ['zhCN', 'enUS', 'zhCN'] as const) {
            await act(async () => { await i18n.changeLanguage(language); });
            const { tipTitle, tipDescription, dismiss } = resources[language].communication.alignment;
            expect(tipView.getByText(tipTitle)).toBeTruthy();
            expect(tipView.getByText(tipDescription)).toBeTruthy();
            expect(tipView.getByRole('button', { name: dismiss })).toBeTruthy();
        }

        expect(openSpy).toHaveBeenCalledTimes(1);
        fireEvent.click(tipView.getByRole('button', { name: resources.zhCN.communication.alignment.dismiss }));
        expect(closeSpy).toHaveBeenCalledWith(tip.key);
        tipView.unmount();
        chartView.unmount();
    } finally {
        openSpy.mockRestore();
        closeSpy.mockRestore();
        await act(async () => { await i18n.changeLanguage(originalLanguage); });
        jest.useRealTimers();
    }
});

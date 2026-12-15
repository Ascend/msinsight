/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import React from 'react';
import { ThemeProvider } from '@emotion/react';
import { act, fireEvent, render } from '@testing-library/react';
import { runInAction } from 'mobx';
import { createSession as createFeatureSession } from '../application/session';
import { MemoryBlockDiagram } from '../common/components/leaks/MemoryBlockDiagram';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@insight/lib/utils', () => ({ safeJSONParse: (value: string) => JSON.parse(value) }), { virtual: true });
jest.mock('@insight/lib', () => ({ Spin: () => null }), { virtual: true });
jest.mock('@insight/lib/components', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }), { virtual: true });
jest.mock('../common/leaksWorker/blockWorker/worker', () => {
    const api = {
        workerInitCanvas: jest.fn(),
        workerResizeCanvas: jest.fn(),
        workerTransform: jest.fn(),
        workerHoverItem: jest.fn(),
        workerClickItem: jest.fn(),
        workerSelectBlockById: jest.fn(),
        workerSetBlockGraphLayerVisibility: jest.fn(),
        workerSetMarkerHoverHighlight: jest.fn(),
    }; return { ...api, getBlockRenderer: (session: any) => ({ initCanvas: (...args: any[]) => api.workerInitCanvas(...args, session), resizeCanvas: (...args: any[]) => api.workerResizeCanvas(...args, session), transform: (...args: any[]) => api.workerTransform(...args, session), hoverItem: (...args: any[]) => api.workerHoverItem(...args, session), clickItem: (...args: any[]) => api.workerClickItem(...args, session), selectBlockById: (...args: any[]) => api.workerSelectBlockById(...args, session), setBlockGraphLayerVisibility: (...args: any[]) => api.workerSetBlockGraphLayerVisibility(...args, session), setMarkerHoverHighlight: (...args: any[]) => api.workerSetMarkerHoverHighlight(...args, session) }) };
}, { virtual: true });
jest.mock('../rendering/stateWorker/worker', () => { const api = { workerSelectItem: jest.fn() }; return { ...api, getStateRenderer: (session: any) => ({ selectItem: (...args: any[]) => api.workerSelectItem(...args, session) }) }; }, { virtual: true });
jest.mock('../common/leaksWorker/tools/color', () => ({ getColorStringByAddr: () => '#59A14F' }));
jest.mock('../common/components/leaks/LifecycleGraphToolbar', () => ({
    LifecycleGraphToolbar: ({ zoomMode, onZoomModeChange, onLayerVisibilityChange }: {
        zoomMode: 'proportional' | 'horizontal';
        onZoomModeChange: (mode: 'proportional' | 'horizontal') => void;
        onLayerVisibilityChange: (layer: 'blocks' | 'overview' | 'markers' | 'timeMarkers') => void;
    }) => {
        const ReactModule = require('react');
        return ReactModule.createElement('div', { 'data-testid': 'mock-lifecycle-toolbar', 'data-zoom-mode': zoomMode },
            ReactModule.createElement('button', {
                'data-testid': 'toggle-block-layer',
                onClick: () => onLayerVisibilityChange('blocks'),
            }),
            ReactModule.createElement('button', {
                'data-testid': 'toggle-overview-layer',
                onClick: () => onLayerVisibilityChange('overview'),
            }),
            ReactModule.createElement('button', {
                'data-testid': 'toggle-marker-layer',
                onClick: () => onLayerVisibilityChange('markers'),
            }),
            ReactModule.createElement('button', {
                'data-testid': 'toggle-time-marker-layer',
                onClick: () => onLayerVisibilityChange('timeMarkers'),
            }),
            ReactModule.createElement('button', {
                'data-testid': 'toggle-zoom-mode',
                onClick: () => onZoomModeChange(zoomMode === 'proportional' ? 'horizontal' : 'proportional'),
            }),
        );
    },
    LifecycleZoomModeIcon: () => null,
    LifecycleZoomModeTooltip: () => null,
}));
jest.mock('../common/components/leaks/LifecycleMemoryMarkerManager', () => ({
    ...jest.requireActual('../common/components/leaks/LifecycleMemoryMarkerManager'), LifecycleMemoryMarkerManager: () => null,
}));
jest.mock('../common/components/leaks/TimelineFlagIcon', () => ({ TimelineFlagIcon: () => null }));
jest.mock('../common/components/leaks/LifecycleMemoryMarkerOverlay', () => ({
    ...jest.requireActual('../common/components/leaks/LifecycleMemoryMarkerOverlay'),
    LifecycleMemoryMarkerOverlay: ({ blockPreview }: { blockPreview?: { memoryBytes: number } | null }) => {
        const ReactModule = require('react');
        return ReactModule.createElement('div', {
            'data-testid': 'marker-overlay',
            'data-block-preview': blockPreview?.memoryBytes ?? '',
        });
    },
}));
jest.mock('../common/components/leaks/tools', () => {
    const ReactModule = require('react');
    const Wrap = ({ children }: { children?: React.ReactNode }): JSX.Element => ReactModule.createElement('div', null, children);
    return {
        Axis: () => null,
        HoverItem: () => ReactModule.createElement('div', { 'data-testid': 'block-hover-item' }),
        Loading: () => null,
        MarkLineBlock: () => null,
        graphToolbarTooltipClassName: 'tooltip',
        GraphKeycap: Wrap,
        GraphMouseIcon: () => null,
        GraphShortcutActions: Wrap,
        GraphShortcutTip: Wrap,
        GraphShortcutTitle: Wrap,
        GraphToolbar: Wrap,
        GraphToolbarTooltipStyle: () => null,
    };
});

const theme = { bgColorCommon: '#fff', bgColorLight: '#f5f5f5', borderColor: '#ccc', textColorPrimary: '#111' } as any;
const DEFAULT_ALLOCATION_LINES = {
    reservedLine: true,
    processUsedLine: true,
    deviceUsedLine: true,
};

describe('MemoryBlockDiagram Block Flag shortcut', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('preserves the compact viewport across hidden and duplicate resize notifications', () => {
        const session = createFeatureSession();
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} compact /></ThemeProvider>);
        const section = view.getByTestId('blockDiagramSection');
        const worker = jest.requireMock('../common/leaksWorker/blockWorker/worker');
        const measure = jest.spyOn(section, 'getBoundingClientRect');
        const resize = (width: number, height: number): void => {
            measure.mockReturnValue({ width, height } as DOMRect);
            fireEvent(window, new Event('resize'));
        };
        resize(501.25, 241.25);
        const options = session.leaksWorkerInfo.renderOptions;
        runInAction(() => { options.transform = { x: -45, y: 22, scaleX: 2, scaleY: 2 }; });
        const previous = { ...options.viewport };
        worker.workerResizeCanvas.mockClear();
        resize(0, 0);
        resize(501.75, 241.75);
        expect(options.viewport).toEqual(previous);
        expect(worker.workerResizeCanvas).not.toHaveBeenCalled();
        resize(650, 350);
        expect(worker.workerResizeCanvas).toHaveBeenCalledTimes(1);
        expect(options.transform.x / options.viewport.width).toBeCloseTo(-45 / previous.width);
        expect(options.transform.y / options.viewport.height).toBeCloseTo(22 / previous.height);
    });

    it('selects time only from the marker strip and uses the latest callback after a context change', () => {
        const session = createFeatureSession();
        session.deviceId = '0';
        const first = jest.fn();
        const next = jest.fn();
        const markers = [{ id: 1, coordinate: 135, eventId: 135, label: 'Time 1' }];
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls onSelectTimestamp={first} timeMarkers={markers} /></ThemeProvider>);
        const canvas = view.container.querySelector('canvas') as HTMLCanvasElement;
        jest.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
            left: 0, top: 0, right: 1000, bottom: 480, width: 1000, height: 480, x: 0, y: 0, toJSON: () => ({}),
        });
        act(() => runInAction(() => {
            session.leaksWorkerInfo.sizeInfo.minTimestamp = 100;
            session.leaksWorkerInfo.sizeInfo.maxTimestamp = 200;
            session.leaksWorkerInfo.renderOptions.viewport = { width: 1000, height: 480 };
            session.leaksWorkerInfo.renderOptions.zoom.x = 10;
            session.leaksWorkerInfo.renderOptions.transform = { x: -200, y: 0, scaleX: 2, scaleY: 1 };
        }));
        const click = (): void => {
            fireEvent.mouseDown(canvas, { clientX: 500, clientY: 50, button: 0 });
            fireEvent.mouseUp(canvas, { clientX: 500, clientY: 50 });
            fireEvent.click(canvas, { clientX: 500, clientY: 50 });
        };
        click();
        expect(first).not.toHaveBeenCalled();
        expect(require('../common/leaksWorker/blockWorker/worker').workerClickItem).toHaveBeenCalledTimes(1);
        const surface = view.getByRole('button', { name: 'frameTree.selectEventFromAxis' });
        jest.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
            left: 0, top: -38, right: 1000, bottom: -8, width: 1000, height: 30, x: 0, y: -38, toJSON: () => ({}),
        });
        fireEvent.mouseMove(surface, { clientX: 500 });
        expect(first).not.toHaveBeenCalled();
        fireEvent.click(surface, { clientX: 500, detail: 1 });
        expect(first).toHaveBeenCalledWith(135);
        expect(view.getByTestId('snapshot-event-flag').style.left).toBe('500px');
        expect(view.getAllByTestId('snapshot-event-flag')).toHaveLength(1);
        view.rerender(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls onSelectTimestamp={next} timeMarkers={markers} /></ThemeProvider>);
        fireEvent.click(view.getByRole('button', { name: 'frameTree.selectEventFromAxis' }), { clientX: 500, detail: 1 });
        expect(next).toHaveBeenCalledWith(135);
        expect(first).toHaveBeenCalledTimes(1);
        expect(require('../common/leaksWorker/blockWorker/worker').workerClickItem).toHaveBeenCalledTimes(1);
        expect(view.getByTestId('blockDiagramSection').style.paddingTop).toBe('58px');
        jest.spyOn(view.getByTestId('blockDiagramSection'), 'getBoundingClientRect').mockReturnValue({
            left: 0, top: 0, right: 1205, bottom: 568, width: 1205, height: 568, x: 0, y: 0, toJSON: () => ({}),
        });
        fireEvent(window, new Event('resize'));
        expect(session.leaksWorkerInfo.renderOptions.viewport).toEqual({ width: 1000, height: 480 });
        fireEvent.click(view.getByTestId('toggle-time-marker-layer'));
        expect(view.queryByRole('button', { name: 'frameTree.selectEventFromAxis' })).toBeNull();
        expect(view.queryByTestId('snapshot-event-flag')).toBeNull();
        expect(view.getByTestId('marker-overlay')).toBeTruthy();
        fireEvent.click(view.getByTestId('toggle-time-marker-layer'));
        expect(view.getByRole('button', { name: 'frameTree.selectEventFromAxis' })).toBeTruthy();
        expect(view.getByTestId('snapshot-event-flag').style.left).toBe('500px');
    });

    it('restores a hidden Block Flag without losing its presentation', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot'; session.deviceId = '0'; session.eventType = 'malloc';
        session.addLifecycleMemoryMarker(500, 'block-flag', 'block', '#59A14F', 42);
        session.updateLifecycleMemoryMarkerPresentation('block-flag', { name: 'Peak', hidden: true });
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);
        const canvas = view.container.querySelector('canvas') as HTMLCanvasElement;
        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = {
                id: 42,
                addr: '0x2a',
                _startTimestamp: 0,
                _endTimestamp: 1,
                size: 1,
                path: [[0, 500]],
            };
        });

        fireEvent.mouseEnter(canvas);
        expect(view.getByTestId('marker-overlay').getAttribute('data-block-preview')).toBe('500');
        expect(view.getByTestId('blockMarkerShortcutHint').getAttribute('aria-label'))
            .toContain('restoreHoveredBlockMarkerHint');
        fireEvent.keyDown(canvas, { key: 'k' });

        expect(session.getLifecycleMemoryMarkers()).toEqual([expect.objectContaining({
            id: 'block-flag', name: 'Peak', hidden: false, color: '#59A14F', blockId: 42,
        })]);
        expect(view.getByTestId('marker-overlay').getAttribute('data-block-preview')).toBe('');
        expect(view.getByTestId('blockMarkerShortcutHint').getAttribute('aria-label'))
            .toContain('removeHoveredBlockMarkerHint');
    });

    it('disables block hit interactions while the block layer is hidden and restores them when shown', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot'; session.deviceId = '0'; session.eventType = 'malloc';
        const hoveredBlock: Block = {
            id: 42,
            addr: '0x2a',
            _startTimestamp: 0,
            _endTimestamp: 1,
            size: 1,
            path: [[0, 500]],
        };
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);
        const canvas = view.container.querySelector('canvas') as HTMLCanvasElement;
        const blockWorker = jest.requireMock('../common/leaksWorker/blockWorker/worker') as {
            workerHoverItem: jest.Mock;
            workerClickItem: jest.Mock;
            workerSetBlockGraphLayerVisibility: jest.Mock;
        };
        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = hoveredBlock;
        });

        fireEvent.mouseEnter(canvas);
        expect(view.getByTestId('block-hover-item')).toBeTruthy();
        expect(view.getByTestId('blockMarkerShortcutHint')).toBeTruthy();

        fireEvent.click(view.getByTestId('toggle-block-layer'));

        expect(view.getByTestId('blockDiagramSection').getAttribute('data-block-layer-visible')).toBe('false');
        expect(session.leaksWorkerInfo.hoverItem).toBeNull();
        expect(view.queryByTestId('block-hover-item')).toBeNull();
        expect(view.queryByTestId('blockMarkerShortcutHint')).toBeNull();
        expect(blockWorker.workerSetBlockGraphLayerVisibility).toHaveBeenLastCalledWith({
            visibility: { blocks: false, overview: true, allocationLines: DEFAULT_ALLOCATION_LINES },
        }, session);

        jest.clearAllMocks();
        fireEvent.mouseMove(canvas, { clientX: 12, clientY: 18 });
        fireEvent.mouseDown(canvas, { button: 0, clientX: 12, clientY: 18 });
        fireEvent.click(canvas, { clientX: 12, clientY: 18 });
        expect(blockWorker.workerHoverItem).not.toHaveBeenCalled();
        expect(blockWorker.workerClickItem).not.toHaveBeenCalled();

        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = hoveredBlock;
        });
        fireEvent.keyDown(canvas, { key: 'k' });
        expect(session.getLifecycleMemoryMarkers()).toEqual([]);
        expect(view.queryByTestId('blockMarkerShortcutHint')).toBeNull();

        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = null;
        });
        fireEvent.click(view.getByTestId('toggle-block-layer'));
        expect(view.getByTestId('blockDiagramSection').getAttribute('data-block-layer-visible')).toBe('true');

        jest.clearAllMocks();
        fireEvent.mouseMove(canvas, { clientX: 16, clientY: 20 });
        fireEvent.mouseDown(canvas, { button: 0, clientX: 16, clientY: 20 });
        fireEvent.click(canvas, { clientX: 16, clientY: 20 });
        expect(blockWorker.workerHoverItem).toHaveBeenCalled();
        expect(blockWorker.workerClickItem).toHaveBeenCalled();
    });

    it('shows the allocation line legend only while the overview layer is visible', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot'; session.deviceId = '0'; session.eventType = 'malloc';
        session.allocationData.allocationLineAvailability = {
            reservedLine: true,
            processUsedLine: false,
            deviceUsedLine: true,
        };
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);

        expect(view.getByTestId('allocationLineLegend')).toBeTruthy();
        expect(view.getByText('reservedLineLegend')).toBeTruthy();
        expect(view.queryByText('processUsedLineLegend')).toBeNull();
        expect(view.getByText('deviceUsedLineLegend')).toBeTruthy();

        fireEvent.click(view.getByTestId('toggle-overview-layer'));
        expect(view.queryByTestId('allocationLineLegend')).toBeNull();
    });

    it('toggles allocation line visibility from the legend without hiding the overview layer', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot'; session.deviceId = '0'; session.eventType = 'malloc';
        session.allocationData.allocationLineAvailability = {
            reservedLine: true,
            processUsedLine: true,
            deviceUsedLine: true,
        };
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);
        const blockWorker = jest.requireMock('../common/leaksWorker/blockWorker/worker') as {
            workerSetBlockGraphLayerVisibility: jest.Mock;
        };
        const reservedLegend = view.getByTestId('allocationLineLegend-reservedLine');

        expect(reservedLegend.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(reservedLegend);

        expect(reservedLegend.getAttribute('aria-pressed')).toBe('false');
        expect(view.getByTestId('blockDiagramSection').getAttribute('data-overview-layer-visible')).toBe('true');
        expect(blockWorker.workerSetBlockGraphLayerVisibility).toHaveBeenLastCalledWith({
            visibility: {
                blocks: true,
                overview: true,
                allocationLines: { ...DEFAULT_ALLOCATION_LINES, reservedLine: false },
            },
        }, session);

        fireEvent.click(reservedLegend);
        expect(reservedLegend.getAttribute('aria-pressed')).toBe('true');
        expect(blockWorker.workerSetBlockGraphLayerVisibility).toHaveBeenLastCalledWith({
            visibility: { blocks: true, overview: true, allocationLines: DEFAULT_ALLOCATION_LINES },
        }, session);
    });

    it('labels the reserved allocation line as host used for HOST event types', () => {
        const session = createFeatureSession();
        session.module = 'leaks'; session.fileHash = 'host'; session.deviceId = 'cpu'; session.eventType = 'HOST';
        session.allocationData.allocationLineAvailability = {
            reservedLine: true,
            processUsedLine: true,
            deviceUsedLine: false,
        };
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} /></ThemeProvider>);

        expect(view.getByText('hostUsedLineLegend')).toBeTruthy();
        expect(view.queryByText('reservedLineLegend')).toBeNull();
        expect(view.getByText('processUsedLineLegend')).toBeTruthy();
        expect(view.queryByText('deviceUsedLineLegend')).toBeNull();
    });

    it('restores MemScope lifecycle view state when the imported data context changes', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot-a'; session.deviceId = '0'; session.eventType = 'malloc';
        session.allocationData.allocationLineAvailability = {
            reservedLine: true,
            processUsedLine: true,
            deviceUsedLine: true,
        };
        runInAction(() => {
            session.leaksWorkerInfo.hoverItem = {
                id: 42,
                addr: '0x2a',
                _startTimestamp: 0,
                _endTimestamp: 1,
                size: 1,
                path: [[0, 500]],
            };
        });
        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);
        const section = view.getByTestId('blockDiagramSection');
        const blockWorker = jest.requireMock('../common/leaksWorker/blockWorker/worker') as {
            workerSetBlockGraphLayerVisibility: jest.Mock;
            workerSetMarkerHoverHighlight: jest.Mock;
            workerTransform: jest.Mock;
        };

        fireEvent.click(view.getByTestId('allocationLineLegend-reservedLine'));
        fireEvent.click(view.getByTestId('toggle-block-layer'));
        fireEvent.click(view.getByTestId('toggle-overview-layer'));
        fireEvent.click(view.getByTestId('toggle-marker-layer'));
        fireEvent.click(view.getByTestId('toggle-zoom-mode'));

        expect(section.getAttribute('data-block-layer-visible')).toBe('false');
        expect(section.getAttribute('data-overview-layer-visible')).toBe('false');
        expect(section.getAttribute('data-marker-layer-visible')).toBe('false');
        expect(view.getByTestId('mock-lifecycle-toolbar').getAttribute('data-zoom-mode')).toBe('horizontal');

        runInAction(() => {
            session.leaksWorkerInfo.renderOptions.transform = { x: 12, y: 34, scaleX: 2, scaleY: 3 };
        });

        jest.clearAllMocks();
        act(() => {
            runInAction(() => {
                session.fileHash = 'snapshot-b';
            });
        });

        expect(section.getAttribute('data-block-layer-visible')).toBe('true');
        expect(section.getAttribute('data-overview-layer-visible')).toBe('true');
        expect(section.getAttribute('data-marker-layer-visible')).toBe('true');
        expect(view.getByTestId('mock-lifecycle-toolbar').getAttribute('data-zoom-mode')).toBe('proportional');
        expect(view.getByTestId('allocationLineLegend-reservedLine').getAttribute('aria-pressed')).toBe('true');
        expect(blockWorker.workerSetBlockGraphLayerVisibility).toHaveBeenLastCalledWith({
            visibility: { blocks: true, overview: true, allocationLines: DEFAULT_ALLOCATION_LINES },
        }, session);
        expect(blockWorker.workerTransform).toHaveBeenLastCalledWith({
            transform: { x: 0, y: 0, scaleX: 1, scaleY: 1 },
        }, session);
        expect(blockWorker.workerSetMarkerHoverHighlight).toHaveBeenLastCalledWith({ active: false }, session);
        expect(session.leaksWorkerInfo.renderOptions.transform).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
        expect(session.leaksWorkerInfo.hoverItem).toBeNull();
    });

    it('synchronizes default lifecycle view state when MemScope remounts with a reused Worker', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot'; session.fileHash = 'snapshot-b'; session.deviceId = '0'; session.eventType = 'malloc';
        runInAction(() => {
            session.leaksWorkerInfo.renderOptions.transform = { x: -40, y: 25, scaleX: 4, scaleY: 5 };
        });
        const blockWorker = jest.requireMock('../common/leaksWorker/blockWorker/worker') as {
            workerSetBlockGraphLayerVisibility: jest.Mock;
            workerTransform: jest.Mock;
        };

        const view = render(<ThemeProvider theme={theme}><MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex} /></ThemeProvider>);

        expect(view.getByTestId('blockDiagramSection').getAttribute('data-overview-layer-visible')).toBe('true');
        expect(blockWorker.workerSetBlockGraphLayerVisibility).toHaveBeenLastCalledWith({
            visibility: { blocks: true, overview: true, allocationLines: DEFAULT_ALLOCATION_LINES },
        }, session);
        expect(blockWorker.workerTransform).toHaveBeenLastCalledWith({
            transform: { x: 0, y: 0, scaleX: 1, scaleY: 1 },
        }, session);
        expect(session.leaksWorkerInfo.renderOptions.transform).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
    });
});

jest.mock('../../../memscope/src/common/leaksWorker/blockWorker/worker', () => jest.requireMock('../common/leaksWorker/blockWorker/worker'));

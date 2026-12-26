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
import { act, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { notification } from 'antd';
import i18n, { resources } from '@insight/lib/i18n';
import { renderWithProviders as render } from '../../../../../testing/render';
import { OperatorTimeline } from '..';
import { ChartController } from '../ChartController';
import type { OperatorHit } from '../types';

jest.mock('../ChartController', () => ({ ChartController: jest.fn() }));
const data = { minTime: 0, maxTime: 10000000, rows: [{ rankId: '4', dbPath: '/4.db', operators: [{ operatorName: 'allReduce', startTime: 0, duration: 5000000 }] }] };
const defaults = { data, dark: false, canLocate: true, aligned: '', onLocate: jest.fn(), onAlign: jest.fn() };
let callbacks: { onMenu: (hit: OperatorHit) => void; onZoom: (range: [number, number], zoomed: boolean) => void };
let controller: { chart: any; update: jest.Mock; highlight: jest.Mock; clearHighlight: jest.Mock; resize: jest.Mock; dispose: jest.Mock; setMenuOpen: jest.Mock };
beforeEach(() => {
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(460);
    Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: class { observe(): void {} disconnect(): void {} } });
    controller = {
        chart: {
            getOption: () => ({ dataZoom: [{ start: 0, end: 100 }, { start: 0, end: 100 }], yAxis: [{ data: ['4'] }] }),
            dispatchAction: jest.fn(),
            containPixel: () => false,
        },
        update: jest.fn(),
        highlight: jest.fn(),
        clearHighlight: jest.fn(),
        resize: jest.fn(),
        dispose: jest.fn(),
        setMenuOpen: jest.fn(),
    };
    (ChartController as jest.Mock).mockImplementation((_node, _data, _theme, handlers) => { callbacks = handlers; return controller; });
});
it('keeps keyboard navigation scoped to the focused chart and releases its resources', () => {
    const view = render(<OperatorTimeline {...defaults} />);
    const region = view.getByRole('region');
    fireEvent.keyDown(region, { key: 'w' });
    expect(controller.chart.dispatchAction).not.toHaveBeenCalled();
    act(() => region.focus()); fireEvent.keyDown(region, { key: 'w' });
    expect(controller.chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom', dataZoomIndex: 0 }));
    expect(fireEvent.wheel(region, { deltaY: 10 })).toBe(true);
    fireEvent.keyDown(region, { key: 'Escape' }); expect(region).not.toHaveFocus();
    view.unmount(); expect(controller.dispose).toHaveBeenCalledTimes(1);
});
it('routes the hit operator to alignment and Timeline with its actual rank path', async () => {
    // Keep the dropdown's deferred autofocus from running after this test unmounts it.
    jest.useFakeTimers();
    const align = jest.fn(); const locate = jest.fn();
    const view = render(<OperatorTimeline {...defaults} onAlign={align} onLocate={locate} />);
    const hit = { row: data.rows[0], op: data.rows[0].operators[0] };
    await act(async () => callbacks.onMenu(hit));
    fireEvent.click(view.getByRole('menuitem', { name: 'Align according to selected operator' }));
    expect(align).toHaveBeenCalledWith('allReduce');
    await act(async () => callbacks.onMenu(hit));
    fireEvent.click(view.getByRole('menuitem', { name: 'Find in Timeline' }));
    expect(locate).toHaveBeenCalledWith(hit.row, hit.op);
});
it('preserves a saved horizontal viewport and forwards zoom changes to the section', () => {
    const change = jest.fn();
    render(<OperatorTimeline {...defaults} initialRange={[25, 50]} onRangeChange={change} />);
    expect(ChartController).toHaveBeenCalledWith(expect.any(HTMLElement), data, expect.any(Object), expect.any(Object), [25, 50]);
    act(() => callbacks.onZoom([30, 60], true));
    expect(change).toHaveBeenLastCalledWith([30, 60]);
});
it('resets both zoom windows only when the operator or scope changes', () => {
    const view = render(<OperatorTimeline {...defaults} viewportKey="first" />);
    view.rerender(<OperatorTimeline {...defaults} data={{ ...data }} viewportKey="first" />);
    expect(controller.chart.dispatchAction).not.toHaveBeenCalled();
    view.rerender(<OperatorTimeline {...defaults} viewportKey="second" />);
    expect(controller.chart.dispatchAction).toHaveBeenCalledWith({
        type: 'dataZoom', batch: [0, 1].map(dataZoomIndex => ({ dataZoomIndex, start: 0, end: 100 })),
    });
    expect(controller.dispose).not.toHaveBeenCalled();
});
it('keeps a dismissed alignment tip closed on language change until the next highlight', async () => {
    const translations = i18n.cloneInstance({ lng: 'zhCN' }) as React.ComponentProps<typeof I18nextProvider>['i18n'];
    const open = jest.spyOn(notification, 'open');
    const zh = resources.zhCN.communication.alignment;
    const en = resources.enUS.communication.alignment;
    const highlight = { rankId: '4', fastRankId: '0', name: 'allReduce', startTime: 0, fastStartTime: 0 };
    const timeline = (): JSX.Element => <I18nextProvider i18n={translations}>
        <OperatorTimeline {...defaults} highlight={{ ...highlight }} />
    </I18nextProvider>;
    const view = render(timeline());
    const dismiss = await view.findByText(zh.dismiss);
    await act(async () => { fireEvent.click(dismiss); });
    expect(view.queryByText(zh.tipTitle)).not.toBeInTheDocument();
    await act(async () => { await translations.changeLanguage('enUS'); });
    expect(open).toHaveBeenCalledTimes(1);
    expect(view.queryByText(en.tipTitle)).not.toBeInTheDocument();

    view.rerender(timeline());
    expect(await view.findByText(en.tipTitle)).toBeInTheDocument();
    await act(async () => { await translations.changeLanguage('zhCN'); });
    expect(view.getByText(zh.tipTitle)).toBeInTheDocument();
    expect(view.getByText(zh.tipDescription)).toBeInTheDocument();
    expect(view.getByText(zh.dismiss)).toBeInTheDocument();
    expect(open).toHaveBeenCalledTimes(2);
    await act(async () => { view.unmount(); });
});

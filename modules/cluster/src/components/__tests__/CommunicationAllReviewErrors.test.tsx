/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import * as testingLibrary from '@testing-library/react';
import { message } from 'antd';
import { ThemeProvider } from '@emotion/react';
import ResizeObserver from 'resize-observer-polyfill';
import { getInstanceByDom } from 'echarts';
import { getAdaptiveEchart } from '@insight/lib/utils';
import { light } from '../../../../lib/src/theme/light';
import messages from '../../../../lib/src/i18n/communication/en.json';
import { Session } from '../../entity/session';
import CommunicationMatrix from '../communication/CommunicationMatrix';
import { defaultCondition, type ConditionDataType } from '../communication/Filter';
import { queryCommunicationMatrix } from '../../utils/RequestUtils';

const { act, fireEvent, render, screen, waitFor } = testingLibrary;

jest.mock('resize-observer-polyfill', () => jest.fn().mockImplementation(() => ({
    observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn(),
})));
jest.mock('echarts', () => ({ ...jest.requireActual('echarts'), getInstanceByDom: jest.fn() }));
jest.mock('@insight/lib/utils', () => ({
    ...jest.requireActual('@insight/lib/utils'), getAdaptiveEchart: jest.fn(), disposeAdaptiveEchart: jest.fn(),
}));
jest.mock('../../utils/RequestUtils', () => ({ queryCommunicationMatrix: jest.fn() }));

let currentSession: Session;
let chart: { setOption: jest.Mock; on: jest.Mock; resize: jest.Mock };
const all = { ...defaultCondition, iterationId: '2', stage: 'ALL', aggregateAll: true, operatorName: 'Total Op Info' };
const row = (bandwidth: number, srcRank = 0, dstRank = 1): any => {
    const data = { opName: 'Total Op Info', bandwidth, transitSize: 300, transitTime: 50, transportType: 'RDMA' };
    return { srcRank, dstRank, matrixData: { compare: data, baseline: data, diff: data } };
};
const ui = (conditions: ConditionDataType = all, isShow = true): JSX.Element => <ThemeProvider theme={light}>
    <CommunicationMatrix isShow={isShow} conditions={conditions} session={currentSession} />
</ThemeProvider>;
beforeEach(() => {
    currentSession = new Session();
    currentSession.selectedClusterPath = 'cluster';
    currentSession.clusterList = [{ name: 'cluster', path: 'cluster', parsed: true, durationParsed: true }];
    chart = { setOption: jest.fn(), on: jest.fn(), resize: jest.fn() };
    (getAdaptiveEchart as jest.Mock).mockReturnValue(chart);
    (getInstanceByDom as jest.Mock).mockReturnValue(chart);
    (ResizeObserver as jest.Mock).mockImplementation(callback => ({
        observe: (element: HTMLElement): void => {
            if (element.id !== 'matrixchart') {
                return;
            }
            Object.defineProperties(element, {
                clientWidth: { configurable: true, value: 800 }, clientHeight: { configurable: true, value: 800 },
            });
            callback();
        },
        unobserve: jest.fn(),
        disconnect: jest.fn(),
    }));
    (queryCommunicationMatrix as jest.Mock).mockResolvedValue({ matrixList: [row(6)] });
    jest.spyOn(message, 'error').mockImplementation(() => ({ then: jest.fn() }) as any);
});

it.each<[boolean, number, 'AllMatrixIncomplete' | 'MatrixLoadFailed']>([
    [true, 3111, 'AllMatrixIncomplete'],
    [true, 3108, 'MatrixLoadFailed'],
    [true, 3112, 'MatrixLoadFailed'],
    [false, 3111, 'MatrixLoadFailed'],
])('uses the correct error message for aggregateAll=%s code=%s', async (aggregateAll, code, key) => {
    (queryCommunicationMatrix as jest.Mock).mockRejectedValueOnce({ code });
    render(ui({ ...all, aggregateAll }));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith(messages.communication[key]));
});

it('does not scan the Rank array when filtering or changing matrix metrics', async () => {
    const rankCount = 256;
    (queryCommunicationMatrix as jest.Mock).mockResolvedValue({
        matrixList: Array.from({ length: rankCount }, (_, rank) => row(6, rank, (rank + 1) % rankCount)),
    });
    const view = render(ui());
    const options = (): any => chart.setOption.mock.calls.at(-1)?.[0];
    await waitFor(() => expect(options()?.series[0].data).toHaveLength(rankCount));
    const rankIds = options().xAxis.data as number[];
    const includes = jest.spyOn(rankIds, 'includes');

    fireEvent.change(view.getByTestId('communicationMatrixMinRangeInput'), { target: { value: '3' } });
    fireEvent.click(view.getByRole('button', { name: 'Confirm' }));
    expect(options().series[0].data).toHaveLength(rankCount);
    await act(async () => { fireEvent.click(view.getByTestId('showInnerCommunication')); });
    fireEvent.mouseDown(document.getElementById('communicationMatrixType-select') as HTMLElement);
    fireEvent.click(await screen.findByText('Transport Type', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(options()?.visualMap.pieces).toHaveLength(6));
    expect(options().series[0].data).toHaveLength(rankCount);
    expect(includes).not.toHaveBeenCalled();
});

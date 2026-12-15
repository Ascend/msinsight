/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { resolveReportActions, type ReportDocument } from '../artifacts';
import { connectReportInput } from '../bridge/reportInput';

const sourceId = '11111111-2222-4333-8888-555555555555';
const scope = {
    iterationId: '1',
    baselineIterationId: null,
    stage: null,
    pgName: null,
    groupIdHash: null,
    baselineGroupIdHash: null,
    operatorName: null,
};
const highlight = {
    id: 'show', label: 'Show', command: 'Communication.highlightSlowRank', args: { rankId: '07', operatorName: 'Reduce_1', scope },
};
const locate = { ...highlight, id: 'locate', command: 'Communication.locateInTimeline' };
const report: ReportDocument = {
    artifactId: sourceId,
    kind: 'visualization',
    title: 'Report',
    version: 1,
    createdAt: '',
    html: '',
    description: '',
    versions: [],
    sourceId,
    actions: [highlight, locate],
};

test('resolves the chosen revision only and preserves the choice order', () => {
    expect(resolveReportActions(report, ' locate  show ')).toEqual({ sourceId, actions: [locate, highlight] });
    expect(resolveReportActions({ ...report, actions: [locate] }, 'show')).toBeUndefined();
    expect(resolveReportActions({ ...report, actions: undefined }, 'show')).toBeUndefined();
    expect(resolveReportActions({ ...report, actions: [{ ...locate, command: 'observe' }] }, 'locate')).toBeUndefined();
    for (const ids of ['show missing', 'locate locate', '__proto__', '']) {
        expect(resolveReportActions(report, ids)).toBeUndefined();
    }
});

test('only accepts activations on the bound opaque frame port and revokes it on revision change', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const activate = jest.fn();
    const stop = connectReportInput(frame, activate);
    const port = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: jest.fn(), close: jest.fn() };
    const connect = (source: Window | null, origin: string): void => {
        window.dispatchEvent(new MessageEvent('message', {
            source, origin, data: 'insightReport/inputReady', ports: [port as unknown as MessagePort],
        }));
    };
    connect(window, 'null');
    connect(frame.contentWindow, window.origin);
    expect(port.onmessage).toBeNull();
    connect(frame.contentWindow, 'null');
    port.onmessage?.({ data: { command: 'observe' } });
    port.onmessage?.({ data: { actionIds: 'show' } });
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith('show');
    stop();
    expect(port.close).toHaveBeenCalled();
    expect(port.onmessage).toBeNull();
    frame.remove();
});

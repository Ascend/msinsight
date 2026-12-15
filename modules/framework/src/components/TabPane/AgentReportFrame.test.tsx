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
import React from 'react';
import { render } from '@testing-library/react';
import { REPORT_ACTION, REPORT_REVISION } from '@insight/lib/AgentReport';
import { ACP_MESSAGE_CHANNEL } from '@insight/lib/FrontendAgentCommand';
import { AgentReportFrame } from './AgentReportFrame';

jest.mock('./agentPageUrl', () => ({ agentPageUrl: () => 'https://viewer.test/report' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zhCN' } }) }));

test('only forwards declared operations for the active viewer and its current revision', () => {
    const report = { artifactId: '11111111-2222-4333-8888-555555555555', title: 'Slow ranks', version: 1 };
    const onAction = jest.fn();
    const onRevision = jest.fn();
    const props = { report, onAction, onRevision, onClose: jest.fn() };
    const view = render(<AgentReportFrame {...props} active />);
    const frame = view.container.querySelector('iframe') as HTMLIFrameElement;
    const action = { id: 'a', label: 'Show', command: 'MemScope.context.selectDevice', args: { deviceId: '0' } };
    const binding = { sourceId: '22222222-2222-4333-8888-555555555555', actions: [action] };
    const body = { ...report, ...binding };
    const send = (event: string, payload: object, source = frame.contentWindow, origin = 'https://viewer.test'): void => {
        window.dispatchEvent(new MessageEvent('message', { source, origin, data: { channel: ACP_MESSAGE_CHANNEL, event, body: payload } }));
    };
    send(REPORT_ACTION, body);
    send(REPORT_REVISION, body);
    send(REPORT_ACTION, body, window);
    send(REPORT_ACTION, body, frame.contentWindow, 'null');
    send(REPORT_ACTION, { ...body, artifactId: 'other' });
    send(REPORT_ACTION, { ...body, actions: [{ ...action, command: 'framework.switchModule' }] });
    send(REPORT_REVISION, { ...body, version: 2 });
    send(REPORT_ACTION, body);
    expect(onAction).not.toHaveBeenCalled();
    expect(onRevision).toHaveBeenCalledTimes(2);
    const reference = { ...report, title: 'Updated slow ranks', version: 2 };
    const revision = { ...reference, ...binding };
    send(REPORT_ACTION, { ...revision, title: 'x'.repeat(121) });
    send(REPORT_ACTION, { ...revision, title: undefined });
    send(REPORT_ACTION, revision);
    expect(onAction).toHaveBeenCalledWith(binding, reference);
    view.rerender(<AgentReportFrame {...props} active={false} />);
    send(REPORT_ACTION, revision);
    expect(onAction).toHaveBeenCalledTimes(1);
});

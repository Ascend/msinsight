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
import { act, render } from '@testing-library/react';
import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { REPORT_COMMANDS } from '@insight/lib/AgentReport/actions';
import agentZh from '@insight/lib/i18n/insight-web-agent/zh.json';
import agentEn from '@insight/lib/i18n/insight-web-agent/en.json';
import frameworkZh from '@insight/lib/i18n/framework/zh.json';
import frameworkEn from '@insight/lib/i18n/framework/en.json';
import { ReportActionPanel } from './ReportActionPanel';

const i18n = createInstance();
beforeAll(async () => {
    await i18n.use(initReactI18next).init({
        lng: 'zhCN',
        fallbackLng: false,
        resources: { zhCN: { ...agentZh, ...frameworkZh }, enUS: { ...agentEn, ...frameworkEn } },
    });
});

test.each(REPORT_COMMANDS)('provides both localized descriptions for %s', command => {
    const key = 'insightWebAgent:reportActionDescriptions.' + command;
    for (const lng of ['zhCN', 'enUS']) {
        expect(i18n.exists(key, { lng })).toBe(true);
        expect(i18n.t(key, { lng }).trim()).not.toBe('');
    }
});

test('switches languages while the dialog is open and keeps the command and arguments intact', async () => {
    const report = { artifactId: 'report-id', version: 1, title: 'First title' };
    const revision = { ...report, version: 2, title: 'Revised title' };
    const scope = {
        iterationId: '1',
        baselineIterationId: null,
        stage: null,
        pgName: null,
        groupIdHash: null,
        baselineGroupIdHash: null,
        operatorName: null,
    };
    const action = { id: 'locate', label: 'Rank 3', command: 'Communication.locateInTimeline', args: { rankId: '3', operatorName: 'AllReduce', scope } };
    const request = { key: 'request', report, revision, sourceId: 'source', actions: [action] };
    const view = render(<ReportActionPanel request={request} sourceId="source" activeModule="report:report-id"
        onDismiss={jest.fn()} onReturn={jest.fn()} />);
    const command = view.getByText(/Communication\.locateInTimeline/);
    expect(view.getByText('Revised title · V2')).toBeTruthy();
    expect(view.queryByText(/First title/)).toBeNull();
    expect(view.getByText(/通信 → 时间线/)).toBeTruthy();
    expect(view.getByText(agentZh.insightWebAgent.reportActionDescriptions.Communication.locateInTimeline)).toBeTruthy();
    await act(async () => { await i18n.changeLanguage('enUS'); });
    expect(view.getByText(/Communication → Timeline/)).toBeTruthy();
    expect(view.getByText(agentEn.insightWebAgent.reportActionDescriptions.Communication.locateInTimeline)).toBeTruthy();
    expect(command.textContent).toBe(action.command + ' ' + JSON.stringify(action.args));
});

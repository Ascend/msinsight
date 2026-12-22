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

import { revealReport, saveReportAs } from '../bridge/reportSave';
import { capabilityAuthHeaders } from '../env';

jest.mock('../env', () => ({ capabilityAuthHeaders: jest.fn() }));

const file = { filename: '报告.md', content: '# 导出\n\n| 数据 |\n' };
const postMessage = jest.fn();
const host = window as Window & { ipc?: { postMessage: jest.Mock }; msinsightReportSaveSupported?: boolean };
const respond = (id: string, status: string, path?: string): void => {
    window.dispatchEvent(new CustomEvent('msinsight:reportSave', { detail: { id, status, path } }));
};

beforeEach(() => {
    host.msinsightReportSaveSupported = true;
    host.ipc = { postMessage };
    postMessage.mockReset();
    jest.mocked(capabilityAuthHeaders).mockReturnValue({ Authorization: 'Bearer test' });
});

afterEach(() => {
    delete host.ipc;
    delete host.msinsightReportSaveSupported;
});

test('sends the authenticated file without a target path and only accepts the matching reply', async () => {
    const pending = saveReportAs(file);
    const message = postMessage.mock.calls[0][0];
    expect(message).toMatch(/^saveReport\|/);
    const request = JSON.parse(message.slice('saveReport|'.length));
    expect(request).toEqual({ ...file, authorization: 'Bearer test', id: expect.stringMatching(/^[0-9a-f]{32}$/) });
    respond('unrelated', 'cancelled');
    const path = 'C:\\report\\分析.md';
    respond(request.id, 'saved', path);
    await expect(pending).resolves.toBe(path);
    expect(postMessage).toHaveBeenCalledTimes(1);
    revealReport(path);
    expect(postMessage).toHaveBeenLastCalledWith('openProjectInExplorer|select|' + path);
});

test('distinguishes cancellation from failure even for synchronous replies', async () => {
    for (const status of ['cancelled', 'failed']) {
        postMessage.mockImplementationOnce((message: string) => respond(JSON.parse(message.slice('saveReport|'.length)).id, status));
        const pending = saveReportAs(file);
        if (status === 'cancelled') await expect(pending).resolves.toBeUndefined();
        else await expect(pending).rejects.toThrow();
    }
});

test('requires the native capability and removes the listener if delivery fails', async () => {
    host.msinsightReportSaveSupported = false;
    await expect(saveReportAs(file)).rejects.toThrow();
    host.msinsightReportSaveSupported = true;
    jest.mocked(capabilityAuthHeaders).mockReturnValueOnce({});
    await expect(saveReportAs(file)).rejects.toThrow();
    expect(postMessage).not.toHaveBeenCalled();
    const remove = jest.spyOn(window, 'removeEventListener');
    postMessage.mockImplementationOnce(() => { throw new Error('unavailable'); });
    await expect(saveReportAs(file)).rejects.toThrow('unavailable');
    expect(remove).toHaveBeenCalledWith('msinsight:reportSave', expect.any(Function));
    remove.mockRestore();
});

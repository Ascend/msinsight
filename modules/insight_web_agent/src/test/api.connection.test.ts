/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */

import { getProject } from '../connection';
import { fetchState, sendPrompt } from '../api';
import { clearBackendConnectionFailure, reportBackendUnavailable, subscribeBackendUnavailable } from '../backendConnection';

jest.mock('../env', () => ({
    apiUrl: (path: string) => `http://127.0.0.1:9090${path}`,
    capabilityAuthHeaders: () => ({}),
    eventsUrl: () => 'http://127.0.0.1:9090/api/events',
    ACP_STATUS: 'ready',
    ACP_NODE_VERSION: '',
}));

jest.mock('../connection', () => ({ getProject: jest.fn() }));

afterEach(() => {
    clearBackendConnectionFailure();
    jest.restoreAllMocks();
});

test('retries a connection failure before asking the UI to treat the backend as down', async () => {
    const fetchMock = jest.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({
            ok: true,
            status: 200,
            text: async () => '{}',
        });
    global.fetch = fetchMock as unknown as typeof fetch;

    await fetchState();

    expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('plain prompts retry connection failures, but selection POSTs leave recovery to receipts', async () => {
    const fetchMock = jest.fn().mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '{"ok":true}' });
    global.fetch = fetchMock;
    await expect(sendPrompt('plain', true, undefined, [], undefined, undefined, undefined, { expectedAgent: 'agent' }))
        .resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ text: 'plain', newSession: true, images: [], expectedAgent: 'agent' });
    fetchMock.mockReset().mockRejectedValue(new TypeError('offline'));
    await expect(sendPrompt('selected', true, undefined, [], undefined, undefined, undefined, {
        expectedAgent: 'agent', sendId: 'a'.repeat(32), protocolVersion: 2, selections: [], attachments: [],
    })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('plain prompt does not POST if the Agent switches during host project confirmation', async () => {
    const parent = window.parent;
    Object.defineProperty(window, 'parent', { configurable: true, value: {} });
    try {
        const controller = new AbortController();
        global.fetch = jest.fn();
        (getProject as jest.Mock).mockImplementationOnce(async () => {
            controller.abort();
            return { name: 'trace', path: '/p' };
        });
        await expect(sendPrompt('plain', true, undefined, [], undefined, undefined, undefined,
            { expectedAgent: 'agent-a' }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(global.fetch).not.toHaveBeenCalled();
    } finally {
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
    }
});

test('closes the unavailable state after a later request succeeds', async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeBackendUnavailable(listener);
    const fetchMock = jest.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(fetchState()).rejects.toThrow(/Unable to connect to the Agent backend/);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ status: 'unreachable' }));

    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => '{}',
    });
    await fetchState();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    unsubscribe();
});

test('does not treat a wry 404 HTML response as the backend coming back', async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeBackendUnavailable(listener);
    reportBackendUnavailable({ url: 'acp', status: 'unreachable' });

    global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: async () => '<html>Not Found</html>',
    }) as unknown as typeof fetch;

    await expect(fetchState()).rejects.toThrow(/invalid JSON response/);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'unreachable' }));
    unsubscribe();
});

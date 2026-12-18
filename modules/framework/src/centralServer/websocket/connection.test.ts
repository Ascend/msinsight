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
import { Connection } from './connection';
import { store } from '@/store';

jest.mock('@/store', () => ({ store: { sessionStore: { activeSession: { activeDataSource: { projectName: 'before' } } } } }));
jest.mock('@/connection', () => ({ __esModule: true, default: { send: jest.fn() } }));
jest.mock('../server', () => ({ connectRemote: jest.fn() }));
jest.mock('@/utils/filePath', () => ({ shouldForwardPendingImportCompletion: jest.fn() }));
jest.mock('@insight/lib/utils', () => ({ errorCenter: { handleError: jest.fn() }, WsError: Error, ErrorCode: {} }));
jest.mock('@insight/lib/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('@/vscode-adapter', () => ({ isVscodeEnv: () => false }));
jest.mock('@/vscode-adapter/WebviewSocket', () => ({ WebviewSocket: jest.fn() }));

class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    send = jest.fn((_data: string): undefined => undefined);
    close = jest.fn();
    constructor() { sockets.push(this); }
}

let sockets: Socket[] = [];
const originalSocket = globalThis.WebSocket;

beforeEach(() => {
    sockets = [];
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, writable: true, value: Socket });
    store.sessionStore.activeSession.activeDataSource.projectName = 'before';
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, writable: true, value: originalSocket });
    jest.useRealTimers();
    jest.restoreAllMocks();
});

async function connected(): Promise<{ connection: Connection; socket: Socket }> {
    const connection = new Connection({ remote: 'localhost', port: 9000 });
    const socket = sockets[0];
    const pending = connection.connect();
    socket.onmessage?.(new MessageEvent('message', { data: 'initialized' }));
    await pending;
    return { connection, socket };
}

function respond(socket: Socket, id: number): void {
    socket.onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ type: 'response', requestId: id, result: true, body: { state: 'ready', highestShownVersion: '26.3.0' } }),
    }));
}

it.each(['whatsNew/state/get', 'whatsNew/state/merge'])('does not abandon %s when the project changes', async (command) => {
    const { connection, socket } = await connected();
    const result = connection.fetch('global', { command, params: { version: '26.3.0' } }, 2000);
    const sent: { id: number; projectName?: string } = JSON.parse(socket.send.mock.calls[0][0]);
    expect(sent.projectName).toBeUndefined();
    store.sessionStore.activeSession.activeDataSource.projectName = 'after';
    respond(socket, sent.id);
    await expect(result).resolves.toEqual({ state: 'ready', highestShownVersion: '26.3.0' });
});

it('preserves project-scoped abandonment for existing business requests', async () => {
    const { connection, socket } = await connected();
    let resolved = false;
    void connection.fetch('timeline', { command: 'unit/threadTraces' }).then(() => { resolved = true; });
    const sent: { id: number; projectName?: string } = JSON.parse(socket.send.mock.calls[0][0]);
    expect(sent.projectName).toBe('before');
    store.sessionStore.activeSession.activeDataSource.projectName = 'after';
    respond(socket, sent.id);
    await Promise.resolve();
    expect(resolved).toBe(false);
});

it('times out a state request and ignores its late response without affecting the next request', async () => {
    jest.useFakeTimers();
    const { connection, socket } = await connected();
    const pending = connection.fetch('global', { command: 'whatsNew/state/get' }, 2000);
    const failed = expect(pending).rejects.toThrow('Request timed out');
    jest.advanceTimersByTime(2000);
    await failed;
    respond(socket, 0);
    const next = connection.fetch('global', { command: 'whatsNew/state/get' }, 2000);
    respond(socket, 1);
    await expect(next).resolves.toEqual({ state: 'ready', highestShownVersion: '26.3.0' });
    expect(jest.getTimerCount()).toBe(0);
});

describe('websocket response dispatch', () => {
    const respond = (command: string, requestId: number, result = true, body = {}): MessageEvent<string> =>
        new MessageEvent('message', { data: JSON.stringify({ type: 'response', command, requestId, result, body }) });

    it('accepts successful heartbeat replies without a business callback', async () => {
        const { connection } = await connected();
        connection.fetchDataOnMessage(respond('heartCheck', 7));
        connection.fetchDataOnMessage(respond('heartCheck', 8));
        expect(console.warn).not.toHaveBeenCalled();
    });

    it('still reports unexpected responses and unsuccessful heartbeats', async () => {
        const { connection } = await connected();
        connection.fetchDataOnMessage(respond('other/command', 7));
        connection.fetchDataOnMessage(respond('heartCheck', 8, false));
        expect(console.warn).toHaveBeenNthCalledWith(1, 'handler for msg #7 not found');
        expect(console.warn).toHaveBeenNthCalledWith(2, 'handler for msg #8 not found');
    });

    it('keeps pending business requests intact when a heartbeat arrives', async () => {
        const { connection, socket } = await connected();
        const pending = connection.fetch('global', { command: 'test/query' });
        const request = JSON.parse(socket.send.mock.calls[0][0]) as { id: number };
        connection.fetchDataOnMessage(respond('heartCheck', request.id + 1));
        connection.fetchDataOnMessage(respond('test/query', request.id, true, { value: 42 }));
        await expect(pending).resolves.toEqual({ value: 42 });
        expect(console.warn).not.toHaveBeenCalled();
    });

    it('dispatches explicitly requested heartbeats to their registered callback', async () => {
        const { connection, socket } = await connected();
        const pending = connection.fetch('global', { command: 'heartCheck' });
        const request = JSON.parse(socket.send.mock.calls[0][0]) as { id: number };
        connection.fetchDataOnMessage(respond('heartCheck', request.id));
        await expect(pending).resolves.toEqual({});
        expect(console.warn).not.toHaveBeenCalled();
    });
});

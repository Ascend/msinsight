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
import { act, renderHook } from '@testing-library/react';
import { UPDATE_EVENT } from './state';
import { useUpdateStatus } from './useUpdateStatus';
import { installUpdateHost, state } from './testing/fixtures';

let postMessage: jest.Mock;
let restoreHost: () => void;

beforeEach(() => {
    jest.useFakeTimers();
    postMessage = jest.fn();
    restoreHost = installUpdateHost(postMessage);
});

afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    restoreHost();
});

test('requests a snapshot before the deferred startup check and does not repeat on rerender', () => {
    const { result, rerender } = renderHook(() => useUpdateStatus('7.0.RC1'));
    expect(result.current.state.stage).toBe('idle');
    expect(postMessage.mock.calls).toEqual([['updater|state']]);
    act(() => { jest.runOnlyPendingTimers(); });
    rerender();
    expect(postMessage.mock.calls).toEqual([
        ['updater|state'],
        ['updater|check|7.0.RC1|startup'],
    ]);
});

test('manual actions use the existing native update namespace', () => {
    const { result } = renderHook(() => useUpdateStatus('7.0.RC1'));
    act(() => {
        result.current.check();
        result.current.start();
        result.current.cancel();
        result.current.refresh();
        result.current.history();
        result.current.history(true);
    });
    expect(postMessage.mock.calls.slice(1)).toEqual([
        ['updater|check|7.0.RC1|manual'], ['updater|start'],
        ['updater|cancel'], ['updater|state'],
        ['updater|history'], ['updater|history|refresh'],
    ]);
});

test('consumes native snapshots rather than inventing local download progress', () => {
    const { result } = renderHook(() => useUpdateStatus('7.0.RC1'));
    const next = state({ stage: 'downloading', received: 1024, total: 4096 });
    act(() => { window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: next })); });
    expect(result.current.state).toEqual(next);
    expect(result.current.downloadSpeed).toBeNull();
    act(() => {
        jest.advanceTimersByTime(500);
        window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: { ...next, received: 2048 } }));
    });
    expect(result.current.downloadSpeed).toBe(2048);
    act(() => { jest.advanceTimersByTime(2000); });
    expect(result.current.downloadSpeed).toBeNull();
    const latest = result.current.state;
    act(() => { window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: null })); });
    expect(result.current.state).toBe(latest);
});

test.each([false, undefined])('unsupported host (%s) neither checks nor starts an update', supported => {
    window.msinsightUpdaterSupported = supported;
    const { result } = renderHook(() => useUpdateStatus('7.0.RC1'));
    act(() => {
        jest.runOnlyPendingTimers();
        result.current.check();
        result.current.start();
        result.current.cancel();
        result.current.refresh();
    });
    expect(result.current.state.stage).toBe('unsupported');
    expect(postMessage).not.toHaveBeenCalled();
});

test('missing native IPC does not prevent the normal page from rendering', () => {
    Object.defineProperty(window, 'ipc', { configurable: true, writable: true, value: undefined });
    expect(() => {
        const { result } = renderHook(() => useUpdateStatus('7.0.RC1'));
        act(() => {
            jest.runOnlyPendingTimers();
            result.current.start();
        });
    }).not.toThrow();
});

test('unmount cancels the startup timer and unregisters the update listener', () => {
    const remove = jest.spyOn(window, 'removeEventListener');
    const { unmount } = renderHook(() => useUpdateStatus('7.0.RC1'));
    unmount();
    act(() => { jest.runOnlyPendingTimers(); });
    expect(postMessage.mock.calls).toEqual([['updater|state']]);
    expect(remove).toHaveBeenCalledWith(UPDATE_EVENT, expect.any(Function));
});

test('preparation only renders native progress and does not contact or freeze Bot', () => {
    const { result, unmount } = renderHook(() => useUpdateStatus('7.0.RC1'));
    postMessage.mockClear();
    act(() => {
        window.dispatchEvent(new CustomEvent(UPDATE_EVENT, {
            detail: state({ stage: 'preparing', taskId: 'update-123' }),
        }));
    });
    expect(result.current.state.stage).toBe('preparing');
    expect(postMessage).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    unmount();
    expect(postMessage).not.toHaveBeenCalled();
});

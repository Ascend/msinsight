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
import { useCallback, useEffect, useState } from 'react';
import { UPDATE_EVENT, type UpdateState } from './state';

const initialState = (): UpdateState => ({
    stage: window.msinsightUpdaterSupported === true ? 'idle' : 'unsupported',
    candidate: null,
    received: 0,
    total: null,
    message: null,
    errorStage: null,
    source: 'startup',
});

export const useUpdateStatus = (version: string): {
    state: UpdateState;
    downloadSpeed: number | null;
    check: () => void;
    start: () => void;
    cancel: () => void;
    refresh: () => void;
    history: (refresh?: boolean) => void;
    openLogs: () => void;
} => {
    const [state, setState] = useState<UpdateState>(initialState);
    const [downloadSpeed, setDownloadSpeed] = useState<number | null>(null);
    const send = useCallback((command: string): void => {
        if (window.msinsightUpdaterSupported === true) {
            window.ipc?.postMessage(command);
        }
    }, []);
    useEffect(() => {
        if (window.msinsightUpdaterSupported !== true) { return undefined; }
        let sample: { task: string | null; received: number; time: number } | null = null;
        let speedExpiry: number | undefined;
        const resetSpeed = (): void => {
            window.clearTimeout(speedExpiry);
            setDownloadSpeed(null);
        };
        const receive = (event: Event): void => {
            const snapshot = (event as CustomEvent<UpdateState>).detail;
            if (!snapshot || typeof snapshot.stage !== 'string') return;
            if (snapshot.stage === 'downloading') {
                const task = snapshot.taskId ?? snapshot.candidate?.version ?? null;
                const next = { task, received: snapshot.received, time: performance.now() };
                if (!sample || sample.task !== task || next.received < sample.received) {
                    resetSpeed();
                    sample = next;
                } else if (next.time - sample.time >= 250) {
                    const delta = next.received - sample.received;
                    window.clearTimeout(speedExpiry);
                    if (delta > 0) {
                        setDownloadSpeed(delta * 1000 / (next.time - sample.time));
                        speedExpiry = window.setTimeout(() => { setDownloadSpeed(null); }, 2000);
                    } else {
                        setDownloadSpeed(null);
                    }
                    sample = next;
                }
            } else {
                sample = null;
                resetSpeed();
            }
            setState(snapshot);
        };
        window.addEventListener(UPDATE_EVENT, receive);
        send('updater|state');
        const startup = window.setTimeout(() => { send(`updater|check|${version}|startup`); }, 0);
        return () => {
            window.clearTimeout(startup);
            window.clearTimeout(speedExpiry);
            window.removeEventListener(UPDATE_EVENT, receive);
        };
    }, [send, version]);

    return {
        state,
        downloadSpeed,
        check: useCallback(() => { send(`updater|check|${version}|manual`); }, [send, version]),
        start: useCallback(() => {
            const token = state.actionToken;
            if (token) {
                send(`updater|start_token|${token}`);
            } else {
                send('updater|start');
            }
        }, [send, state.actionToken]),
        cancel: useCallback(() => { send('updater|cancel'); }, [send]),
        refresh: useCallback(() => { send('updater|state'); }, [send]),
        history: useCallback((refresh = false) => { send(refresh ? 'updater|history|refresh' : 'updater|history'); }, [send]),
        openLogs: useCallback(() => { send('updater|logs'); }, [send]),
    };
};

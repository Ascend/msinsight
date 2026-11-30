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
import type { Page } from '@playwright/test';

interface Candidate {
    version: string;
    publishedAt: string | null;
    notes: string;
    sizeBytes: number | null;
    releaseUrl: string | null;
}

export interface UpdateSnapshot {
    history?: {
        stage: 'idle' | 'loading' | 'ready' | 'empty' | 'unavailable' | 'disabled' | 'error';
        releases: Array<{ version: string; publishedAt: string | null; notes: string }>;
        message: string | null;
    };
    installationSupported?: boolean;
    taskId?: string | null;
    logsAvailable?: boolean;
    stage: 'idle' | 'checking' | 'disabled' | 'unsupported' | 'current' | 'available'
    | 'downloading' | 'cancelling' | 'downloaded' | 'preparing' | 'cancellingInstall' | 'installing' | 'error';
    candidate: Candidate | null;
    received: number;
    total: number | null;
    message: string | null;
    errorStage: 'check' | 'update' | null;
    source: 'startup' | 'manual';
    actionToken?: string | null;
    lastCheckedAt?: number | null;
}

declare global {
    interface Window {
        __onlineUpdateGui: {
            commands: string[];
            holdCheck: boolean;
            emit: (patch: Partial<UpdateSnapshot>) => void;
        };
    }
}

export const guiCandidate: Candidate = {
    version: '26.2.0',
    publishedAt: '2026-10-26',
    notes: 'First improvement.\nSecond improvement.\nThird improvement.',
    sizeBytes: 4096,
    releaseUrl: null,
};

export const updateSnapshot = (patch: Partial<UpdateSnapshot> = {}): UpdateSnapshot => ({
    stage: 'available',
    candidate: { ...guiCandidate },
    received: 0,
    total: null,
    message: null,
    errorStage: null,
    source: 'startup',
    actionToken: 'gui-action-token',
    ...patch,
});

// Only loaded by tests. No network download, permission request or installer can run.
export async function installUpdateFixture(
    page: Page,
    initial = updateSnapshot(),
    supported = true,
): Promise<void> {
    await page.addInitScript(({ initial, supported }) => {
        if (window !== window.top) { return; }
        window.localStorage.setItem('language', JSON.stringify('enUS'));
        window.localStorage.setItem('theme', JSON.stringify('dark'));
        Object.assign(window, { msinsightUpdaterSupported: supported });
        let current: UpdateSnapshot = { ...initial, stage: 'idle', candidate: null };
        const fixture = {
            commands: [] as string[],
            holdCheck: false,
            emit: (patch: Partial<UpdateSnapshot>) => {
                current = { ...current, ...patch };
                window.dispatchEvent(new CustomEvent('msinsight:update', { detail: current }));
            },
        };
        window.__onlineUpdateGui = fixture;
        Object.assign(window, { ipc: {
            postMessage: (command: string) => {
                fixture.commands.push(command);
                if (command === 'updater|state') {
                    fixture.emit({});
                } else if (command.startsWith('updater|check|')) {
                    const source = command.endsWith('|startup') ? 'startup' : 'manual';
                    fixture.emit(fixture.holdCheck ? { stage: 'checking', source } : { ...initial, source });
                } else if (command === 'updater|start' || command.startsWith('updater|start_token|')) {
                    if (current.stage === 'downloaded') {
                        fixture.emit({
                            stage: 'preparing',
                            message: null, errorStage: null,
                        });
                    } else {
                        fixture.emit({
                            stage: 'downloading', received: 1024,
                            total: current.candidate?.sizeBytes ?? null,
                            message: null, errorStage: null,
                        });
                    }
                } else if (command === 'updater|cancel') {
                    const preparing = current.stage === 'preparing' || current.stage === 'cancellingInstall';
                    fixture.emit({ stage: preparing ? 'cancellingInstall' : 'cancelling' });
                    queueMicrotask(() => {
                        fixture.emit(preparing
                            ? { stage: 'downloaded', taskId: null }
                            : { stage: 'available', taskId: null, received: 0 });
                    });
                }
            },
        } });
    }, { initial, supported });
}

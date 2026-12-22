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

import { capabilityAuthHeaders } from '../env';
import type { ReportFile } from '../reportFile';

const RESULT_EVENT = 'msinsight:reportSave';

interface DesktopHost extends Window {
    msinsightReportSaveSupported?: boolean;
    ipc?: { postMessage: (message: string) => void };
}

interface SaveResult {
    id: string;
    status: 'saved' | 'cancelled' | 'failed';
    path?: string;
}

export const revealReport = (path: string): void => {
    const { ipc } = window.parent as DesktopHost;
    if (!ipc?.postMessage) throw new Error('Desktop file manager unavailable');
    ipc.postMessage('openProjectInExplorer|select|' + path);
};

// Wry evaluates replies in the workspace window, including when the viewer
// is embedded. The sandboxed report frame never receives this capability.
export const saveReportAs = async ({ filename, content }: ReportFile): Promise<string | undefined> => {
    const host = window.parent as DesktopHost;
    const ipc = host.ipc;
    const authorization = capabilityAuthHeaders().Authorization;
    if (!host.msinsightReportSaveSupported || !ipc?.postMessage || !authorization) {
        throw new Error('Native report export unavailable');
    }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const payload = JSON.stringify({ id, authorization, filename, content });
    if (new Blob([payload]).size > 16 * 1024 * 1024) throw new Error('Report exceeds IPC size limit');

    return new Promise((resolve, reject) => {
        const cleanup = (): void => {
            host.removeEventListener(RESULT_EVENT, onResult);
            window.removeEventListener('pagehide', cleanup);
        };
        const onResult = (event: Event): void => {
            const result = (event as CustomEvent<SaveResult>).detail;
            if (result?.id !== id) return;
            cleanup();
            if (result.status === 'cancelled') resolve(undefined);
            else if (result.status === 'saved' && result.path) resolve(result.path);
            else reject(new Error('Native report export failed'));
        };
        host.addEventListener(RESULT_EVENT, onResult);
        window.addEventListener('pagehide', cleanup);
        try {
            ipc.postMessage('saveReport|' + payload);
        } catch (error) {
            cleanup();
            reject(error);
        }
    });
};

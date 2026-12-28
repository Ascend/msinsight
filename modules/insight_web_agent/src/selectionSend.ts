/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { t } from 'i18next';
import { SELECTION_PROTOCOL_VERSION } from '@insight/lib/selection/selection';
import { fetchPromptStatus, fetchState, sendPrompt, type PromptResponse } from './api';
import { getProject } from './connection';
import type { QueuedPrompt } from './types';

export interface ReceiptPrompt extends QueuedPrompt {
    originalTarget?: { newSession: boolean; sessionId?: string };
    retryReady?: boolean;
}

export class UnknownAcceptance extends Error {
    constructor(readonly prompt?: ReceiptPrompt) {
        super(t('insightWebAgent:selection.unknown'));
    }
}

function validReceipt(value: { sessionId?: string; messageId?: string }): boolean {
    return typeof value.sessionId === 'string' && Boolean(value.sessionId.trim()) &&
        typeof value.messageId === 'string' && Boolean(value.messageId.trim());
}

export async function resolveAcceptance(sendId: string, prompt?: ReceiptPrompt, signal?: AbortSignal): Promise<PromptResponse> {
    // One deadline covers both HTTP requests and backoff. Race even transports that ignore abort.
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    const stopped = new Promise<undefined>(resolve => {
        controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    const deadline = setTimeout(stop, 5000);
    let delay: ReturnType<typeof setTimeout> | undefined;
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    try {
        for (const pause of [0, 350, 1000, 2000]) {
            if (pause) await Promise.race([stopped, new Promise<void>(resolve => { delay = setTimeout(resolve, pause); })]);
            if (controller.signal.aborted) break;
            const receipt = await Promise.race([stopped, fetchPromptStatus(sendId, controller.signal).catch(() => undefined)]);
            if (controller.signal.aborted) break;
            if (receipt?.status === 'accepted' && validReceipt(receipt)) {
                const { sessionId, messageId, projectName, traceId } = receipt;
                return { ok: true, sessionId, messageId, projectName, traceId };
            }
        }
        if (signal?.aborted) throw new DOMException('Prompt cancelled', 'AbortError');
        throw new UnknownAcceptance(prompt);
    } finally {
        clearTimeout(deadline);
        clearTimeout(delay);
        signal?.removeEventListener('abort', stop);
    }
}

export async function sendSelectionPrompt(
    prompt: ReceiptPrompt, newSession: boolean, sessionId: string | undefined, resync: () => Promise<boolean>, signal?: AbortSignal,
): Promise<PromptResponse> {
    // Freeze nested image/page metadata before the asynchronous capability check.
    const frozen: ReceiptPrompt = JSON.parse(JSON.stringify(prompt));
    const selection = frozen.selection;
    if (!selection) throw new Error(t('insightWebAgent:selection.invalid'));
    const checkCancelled = (): void => {
        if (signal?.aborted) throw new DOMException('Prompt cancelled', 'AbortError');
    };
    checkCancelled();
    const state = await fetchState();
    checkCancelled();
    if (state?.selectionProtocolVersion !== SELECTION_PROTOCOL_VERSION) throw new Error(t('insightWebAgent:selection.protocol'));
    const expectedAgent = frozen.selectionAgent;
    if (!expectedAgent || state.activeAgentName !== expectedAgent) throw new Error(t('insightWebAgent:selection.agent'));
    // Resolve the host binding before POST. A busy host is not an unknown acceptance.
    const busy = t('insightWebAgent:projectChanging');
    let binding = frozen.selectionProject;
    for (let attempt = 0; ; attempt++) {
        checkCancelled();
        if (window.parent !== window) {
            const project = await getProject(busy);
            checkCancelled();
            if (binding && (binding.name !== project.name || binding.path !== project.path ||
                (attempt > 0 && binding.sourceId !== project.sourceId))) throw new Error(busy);
            if (!frozen.originalTarget) binding = project;
        }
        try {
            const result = await sendPrompt(frozen.text, newSession, sessionId, frozen.images, frozen.mode,
                frozen.pageObservation, frozen.promptPreset, {
                    ...selection, project: binding, expectedAgent, effort: frozen.effort,
                    ragGuide: frozen.guide && !frozen.promptPreset ? true : undefined,
                }, signal);
            if (result?.ok === true && validReceipt(result)) return result;
        } catch (error) {
            if (signal?.aborted && error instanceof Error && error.name === 'AbortError') throw error;
            const { status, body } = (error ?? {}) as { status?: number; body?: { code?: string; error?: string } };
            if (status === 409 && (body?.code ?? body?.error) === 'PROJECT_SCOPE_MISSING') {
                checkCancelled();
                if (!attempt && selection.selections.some(item => item.evidenceState === 'live')) {
                    const synced = await resync();
                    checkCancelled();
                    if (synced) continue;
                }
                throw new Error(t('insightWebAgent:selection.scope'));
            }
            if (status && status >= 400 && status < 500 && body?.code !== 'invalid_response') throw error;
        }
        const receipt = await resolveAcceptance(selection.sendId, {
            ...frozen, selectionProject: binding, originalTarget: { newSession, sessionId },
        }, signal);
        if (binding && receipt.projectName === binding.name) receipt.projectPath = binding.path;
        return receipt;
    }
}

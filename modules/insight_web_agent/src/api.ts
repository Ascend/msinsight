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
import type { ActionItem, AgentConfigSaveResult, AgentConfigServer, AgentConfigSnapshot, AgentServerItem, AgentSessionConfig, AppState, BuiltinAgentConfig, ChatMessage, ConfigOption, ImageAttachment, PermissionDecision, PromptPreset, SessionConfigUpdateResult, SessionExportDocument, SessionExportFilters, SessionExportStatus, SessionItem } from './types';
import type { ProjectScope, SelectionPrompt } from '@insight/lib/selection/types';
import { sortByTimeDescending } from '@insight/lib/utils';
import i18n from '@insight/lib/i18n';
import { apiErrorMessage } from './apiErrorMessage';
import type { ErrorResponseBody } from './apiErrors';
import { getProject, type ActiveProject, type HostContext } from './connection';
import { apiUrl, ACP_STATUS, ACP_NODE_VERSION, ACP_STARTUP_STATUS_URL, capabilityAuthHeaders } from './env';
import { reportBackendAvailable, reportBackendUnavailable } from './backendConnection';
import { canAttemptAcpRequest, type AcpRuntimeStatus, type AcpUnavailableReason } from './acpStatus';
import { sealEnvSecrets, sealSecretInput } from './secretSeal';
import type { ReportDocument } from './artifacts';
import { isPreparedReceipt, type FrontendCommandAck, type PreparedReceipt, type ReceiptBody } from './bridge/frontendCommandReceipt';

export const fetchReport = (artifactId: string, version: number, signal?: AbortSignal): Promise<ReportDocument> => (
    requestJson(`/api/artifacts/${encodeURIComponent(artifactId)}?version=${version}`, { signal })
);

export interface PromptResponse {
    projectName?: string;
    projectPath?: string;
    ok?: boolean;
    pending?: boolean;
    messageId?: string;
    sessionId?: string;
    traceId?: string;
    error?: string;
}

export const fetchSessionActions = (agent: string, sessionId: string, ids: string[]): Promise<{ actions: ActionItem[] }> =>
    requestJson('/api/sessions/actions', { method: 'POST', body: JSON.stringify({ agent, sessionId, ids }) });

export function fetchSessionRuns(sessionId: string, agent: string, signal?: AbortSignal): Promise<{
    runs: { traceId: string; phase: string; startedAt: number }[];
}> {
    return requestJson(`/api/sessions/traces?${new URLSearchParams({ sessionId, agent })}`, { signal });
}
export function fetchSessionRun(sessionId: string, agent: string, traceId: string, signal?: AbortSignal): Promise<unknown> {
    return requestJson(`/api/sessions/traces?${new URLSearchParams({ sessionId, agent, traceId })}`, { signal });
}

interface SessionsResponse {
    sessions?: SessionItem[];
    error?: string;
}

interface OkResponse {
    ok?: boolean;
    pendingModel?: boolean;
    discoveryId?: string;
    runtimeChanged?: boolean;
    sessionId?: string;
    configOptions?: ConfigOption[];
    error?: string;
}

interface AgentsResponse extends OkResponse {
    activeAgentName?: string;
    agentServers?: AgentServerItem[];
    discoveryLoading?: boolean;
}

export const fetchAgents = (): Promise<AgentsResponse> => {
    return requestJson<AgentsResponse>('/api/agents');
};

export const refreshAgents = (): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/agents/refresh', { method: 'POST' });
};

interface LoadSessionResponse extends OkResponse {
    title?: string;
    messages?: ChatMessage[];
    pendingPrompt?: boolean;
}

export class ApiRequestError extends Error {
    constructor(
        readonly status: number | undefined,
        readonly path: string,
        readonly body?: ErrorResponseBody,
    ) {
        super(apiErrorMessage(body));
        this.name = 'ApiRequestError';
    }
}

export const isBackendUnavailableError = (error: unknown): error is ApiRequestError => (
    error instanceof ApiRequestError && error.status === undefined
);

const CONNECT_RETRY_DELAYS_MS = [400, 800, 1600];
const STARTUP_RETRY_DELAY_MS = 1000;
let runtimeStatus: AcpRuntimeStatus = ACP_STATUS;
let startupPromise: Promise<void> | undefined;

const shouldRetryConnection = (): boolean => canAttemptAcpRequest(runtimeStatus);

const connectionFailureStatus = (): AcpUnavailableReason => {
    if (runtimeStatus === 'ready') {
        return 'unreachable';
    }
    return runtimeStatus;
};

const isAbortError = (error: unknown): boolean => (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    setTimeout(resolve, ms);
});

const waitForStartup = async (): Promise<void> => {
    while (runtimeStatus === 'starting') {
        try {
            const response = await fetch(ACP_STARTUP_STATUS_URL, { cache: 'no-store' });
            if (response.ok) {
                const result = await response.json();
                if (result?.status === 'ready' || result?.status === 'start-failed') {
                    runtimeStatus = result.status;
                    return;
                }
            }
        } catch (_error) {
            // A failed status request does not prove that the Node process failed.
        }
        await sleep(STARTUP_RETRY_DELAY_MS);
    }
};

const ensureStartupCompleted = async (): Promise<void> => {
    if (runtimeStatus === 'starting') {
        if (!startupPromise) {
            startupPromise = waitForStartup();
        }
        await startupPromise;
    }
};

interface RequestPolicy { connectionRetries?: 0; startupWait?: 'fail_fast' }
const fetchBackend = async (url: string, init?: RequestInit, policy?: RequestPolicy): Promise<Response> => {
    const delays = policy?.connectionRetries === 0 ? [] : shouldRetryConnection() ? CONNECT_RETRY_DELAYS_MS : [];
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await fetch(url, {
                ...init,
                headers: {
                    ...capabilityAuthHeaders(),
                    'Accept-Language': /^zh/i.test(i18n.language) ? 'zh-CN' : 'en-US',
                    ...(init?.body ? { 'content-type': 'application/json' } : {}),
                    ...init?.headers,
                },
            });
        } catch (error) {
            if (isAbortError(error) || init?.signal?.aborted) {
                throw error;
            }
            if (attempt >= delays.length) {
                throw error;
            }
            await sleep(delays[attempt]);
        }
    }
};

const requestJson = async <T>(path: string, init?: RequestInit, policy?: RequestPolicy): Promise<T> => {
    const url = apiUrl(path);
    if (init?.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (policy?.startupWait === 'fail_fast' && runtimeStatus === 'starting') {
        throw new ApiRequestError(undefined, path, { code: 'backend_starting' });
    }
    if (policy?.startupWait !== 'fail_fast') await ensureStartupCompleted();
    if (init?.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (!canAttemptAcpRequest(runtimeStatus)) {
        reportBackendUnavailable({
            url: safeEndpoint(url),
            status: connectionFailureStatus(),
            nodeVersion: ACP_NODE_VERSION,
        });
        throw new ApiRequestError(undefined, path, { code: 'backend_unavailable' });
    }

    let response: Response;
    try {
        response = await fetchBackend(url, init, policy);
    } catch (error) {
        if (isAbortError(error) || init?.signal?.aborted) {
            throw error;
        }
        const cause = error instanceof Error ? error.message : String(error);
        reportBackendUnavailable({
            url: safeEndpoint(url),
            cause,
            status: connectionFailureStatus(),
            nodeVersion: ACP_NODE_VERSION,
        });
        throw new ApiRequestError(undefined, path, { code: 'backend_unavailable' });
    }

    const rawBody = await response.text();
    let body: (T & ErrorResponseBody) | undefined;
    try {
        body = rawBody ? JSON.parse(rawBody) as T & ErrorResponseBody : undefined;
    } catch (_error) {
        throw new ApiRequestError(
            response.status,
            path,
            { code: 'invalid_response', messageParams: { status: response.status }, details: rawBody.slice(0, 500) },
        );
    }
    if (!response.ok) {
        throw new ApiRequestError(
            response.status,
            path,
            body,
        );
    }
    reportBackendAvailable();
    return body as T;
};

const safeEndpoint = (url: string): string => {
    try {
        const parsed = new URL(url, window.location.href);
        return `${parsed.origin}${parsed.pathname}`;
    } catch (_error) {
        return url.split('?')[0];
    }
};

export const fetchState = (): Promise<Partial<AppState>> => {
    return requestJson<Partial<AppState>>('/api/state');
};

export const fetchSessions = async (): Promise<SessionItem[]> => {
    const body = await requestJson<SessionsResponse>('/api/sessions');
    return sortByTimeDescending(body.sessions ?? [], (session) => session.updatedAt);
};

export const createSession = (): Promise<LoadSessionResponse> => {
    return requestJson<LoadSessionResponse>('/api/sessions/new', { method: 'POST' });
};

export const setSessionConfigOption = (configId: string, value: string, sessionId: string): Promise<SessionConfigUpdateResult> => {
    return requestJson<SessionConfigUpdateResult>('/api/session-config/option', {
        method: 'POST',
        body: JSON.stringify({ configId, value, sessionId }),
    });
};

export const setSessionModel = (model: string, sessionId?: string): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/session-config/model', {
        method: 'POST',
        body: JSON.stringify({ model, sessionId }),
    });
};

export const setSessionMode = (mode: string, sessionId?: string): Promise<SessionConfigUpdateResult> => {
    return requestJson<SessionConfigUpdateResult>('/api/session-config/mode', {
        method: 'POST',
        body: JSON.stringify({ mode, sessionId }),
    });
};

export const loadSession = (sessionId: string, options?: { refreshConfigOnly: boolean }): Promise<LoadSessionResponse> => {
    return requestJson<LoadSessionResponse>('/api/sessions/load', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ...options }),
    });
};

export const deleteSession = (sessionId: string): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/sessions/delete', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
    });
};

export const renameSession = (sessionId: string, title: string, agentId: string): Promise<{ ok: boolean; agentId: string; sessionId: string; title: string }> => {
    return requestJson('/api/sessions/rename', {
        method: 'POST',
        body: JSON.stringify({ sessionId, title, agentId }),
    });
};

export const exportSession = (sessionId: string, persist = false): Promise<SessionExportDocument> => {
    return requestJson<SessionExportDocument>('/api/sessions/export', {
        method: 'POST',
        body: JSON.stringify({ sessionId, persist }),
    });
};

export const querySessionExports = (filters: SessionExportFilters, signal?: AbortSignal): Promise<{ jobId: string }> => {
    return requestJson('/api/sessions/export/query', {
        method: 'POST',
        body: JSON.stringify(filters),
        signal,
    });
};

export const fetchSessionExportStatus = (jobId: string, signal?: AbortSignal): Promise<SessionExportStatus> => {
    return requestJson(`/api/sessions/export/status?${new URLSearchParams({ jobId })}`, { signal });
};

export const exportSessionBatch = (body: { jobId: string; keys?: string[]; persist: boolean }, signal?: AbortSignal): Promise<{ jobId: string }> => {
    return requestJson('/api/sessions/export/batch', {
        method: 'POST',
        body: JSON.stringify(body),
        signal,
    });
};

export const sendPrompt = async (
    text: string,
    newSession?: boolean,
    sessionId?: string,
    images: ImageAttachment[] = [],
    mode?: string,
    pageObservation?: Record<string, unknown>,
    promptPreset?: PromptPreset,
    binding?: { ragGuide?: boolean; effort?: { value: string; model?: string } } & ((SelectionPrompt & { project?: ActiveProject; expectedAgent: string }) | { expectedAgent?: string; project?: never }),
    signal?: AbortSignal,
): Promise<PromptResponse> => {
    const project = binding?.project ?? (window.parent === window ? undefined : await getProject(i18n.t('insightWebAgent:projectChanging')));
    return requestJson<PromptResponse>('/api/prompt', {
        method: 'POST',
        signal,
        body: JSON.stringify({ text, newSession, sessionId, images, mode, pageObservation, promptPreset, ...binding, project }),
    }, binding && 'sendId' in binding ? { connectionRetries: 0 } : undefined);
};

export interface PromptStatus extends Pick<PromptResponse, 'projectName' | 'traceId'> {
    status: 'accepted' | 'pending' | 'not_found';
    sessionId?: string;
    messageId?: string;
}

export const fetchPromptStatus = (sendId: string, signal?: AbortSignal): Promise<PromptStatus> =>
    requestJson(`/api/prompt/status?${new URLSearchParams({ sendId })}`, { cache: 'no-store', signal }, { connectionRetries: 0 });

export const publishProjectScope = (scope: ProjectScope): Promise<{ ok: boolean; scopeVersion: number }> =>
    requestJson('/api/analysis/project-scope', { method: 'POST', body: JSON.stringify(scope) }, { connectionRetries: 0 });

export const updateContext = (context: HostContext): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/context', {
        method: 'POST',
        body: JSON.stringify(context),
    });
};

export const updatePageObservation = (observation: Record<string, unknown>): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/page/observation', {
        method: 'POST',
        body: JSON.stringify({ observation }),
    });
};

export const fetchPageObservation = (): Promise<{ observation?: Record<string, unknown> | null; updatedAt?: number | null }> => {
    return requestJson('/api/page/observation');
};

export const claimFrontendCommand = (requestId: string): Promise<{ ok?: boolean; claimed?: boolean; claimToken?: string }> => requestJson('/api/frontend-commands/claim', {
    method: 'POST',
    body: JSON.stringify({ requestId }),
});

export const respondFrontendCommand = (body: ReceiptBody | PreparedReceipt, options?: { signal: AbortSignal }): Promise<FrontendCommandAck> => requestJson<FrontendCommandAck>('/api/frontend-commands/respond', {
    method: 'POST',
    body: isPreparedReceipt(body) ? body.json : JSON.stringify(body),
    signal: options?.signal,
}, options ? { connectionRetries: 0, startupWait: 'fail_fast' } : undefined);

export const cancelPrompt = (target?: string | { sessionId?: string; sendId?: string }): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/cancel', {
        method: 'POST',
        body: JSON.stringify(typeof target === 'object' ? target : { sessionId: target }),
    });
};

export const switchAgent = (name: string): Promise<AgentsResponse> => {
    return requestJson<AgentsResponse>('/api/agents/switch', {
        method: 'POST',
        body: JSON.stringify({ name }),
    });
};

export const respondPermission = (sessionId: string, requestId: string, decision: PermissionDecision): Promise<OkResponse> => {
    return requestJson<OkResponse>('/api/permissions/respond', {
        method: 'POST',
        body: JSON.stringify({ sessionId, requestId, decision }),
    });
};

export const fetchAgentConfig = async (): Promise<AgentConfigSnapshot> => {
    const body = await requestJson<{ snapshot: AgentConfigSnapshot }>('/api/agent-config');
    return body.snapshot;
};

export const saveAgentServersConfig = async (config: { activeAgentName: string; agentServers: AgentConfigServer[] }): Promise<AgentConfigSaveResult> => {
    const crypto = (await fetchAgentConfig()).crypto;
    return requestJson<AgentConfigSaveResult>('/api/agent-config/servers', {
        method: 'PUT',
        body: JSON.stringify({
            ...config,
            agentServers: await Promise.all(config.agentServers.map(async (server) => ({
                ...server,
                env: await sealEnvSecrets(server.env, crypto),
            }))),
        }),
    });
};

export const removeAgentServer = async (name: string): Promise<AgentConfigSnapshot> => {
    const { snapshot } = await requestJson<{ snapshot: AgentConfigSnapshot }>('/api/agent-config/servers', {
        method: 'DELETE',
        body: JSON.stringify({ name }),
    });
    return snapshot;
};

export const saveBuiltinAgentConfig = async (config: BuiltinAgentConfig): Promise<AgentConfigSaveResult> => {
    const crypto = (await fetchAgentConfig()).crypto;
    return requestJson<AgentConfigSaveResult>('/api/agent-config/builtin', {
        method: 'PUT',
        body: JSON.stringify({
            ...config,
            apiKey: await sealSecretInput(config.apiKey, crypto),
        }),
    });
};

export const fetchBuiltinAgentModels = async (config: BuiltinAgentConfig): Promise<{ models: Array<{ id: string; name: string }>; truncated: boolean }> => {
    const crypto = (await fetchAgentConfig()).crypto;
    return requestJson('/api/agent-config/builtin/models', {
        method: 'POST',
        body: JSON.stringify({
            provider: config.provider,
            baseUrl: config.baseUrl,
            apiKey: await sealSecretInput(config.apiKey, crypto),
        }),
    });
};

export const saveAgentSessionConfig = (config: AgentSessionConfig): Promise<AgentConfigSaveResult> => {
    return requestJson<AgentConfigSaveResult>('/api/agent-config/session', {
        method: 'PUT',
        body: JSON.stringify(config),
    });
};

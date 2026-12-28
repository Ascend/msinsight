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
export type MessageRole = 'user' | 'assistant';

export type PermissionDecision = 'allow_once' | 'allow_always' | 'deny';
export type PermissionState = 'pending' | 'allowed_once' | 'allowed_always' | 'denied' | 'expired' | 'invalidated';

export interface PermissionRequestItem {
    sessionId: string;
    requestId: string;
    kind?: 'filesystem' | 'bash' | 'tool';
    title?: string;
    target: string;
    path?: string;
    details?: Record<string, unknown>;
    actions: PermissionDecision[];
    state: PermissionState;
    error?: string;
    loadingDecision?: PermissionDecision;
}

export type ToolCallStatus = 'in_progress' | 'completed' | 'failed';
export type AgentActivity = 'analyzing_tool_results' | 'compacting' | {
    type: 'model_retry';
    reason?: 'connection' | 'rate_limit';
    retryAt?: number;
    attempt?: number;
    maxAttempts?: number;
    retryAfterSeconds?: number;
};

export interface ToolCallItem {
    toolCallId: string;
    name: string;
    status: ToolCallStatus;
    input?: string;
    progress?: string;
    output?: string;
    process?: { exitCode: number | null; signal?: string };
    startedAt?: number;
    durationMs?: number;
}

export interface ActionItem {
    targetRank?: string;
    projectName?: string;
    projectPath?: string;
    actionId: string;
    label: string;
    labelEn?: string;
    description: string;
    descriptionEn?: string;
    command: string;
    args: Record<string, unknown>;
}

export type MessageContentBlock =
    | { id: string; type: 'text'; text: string; startedAt?: number }
    | (ImageAttachment & { type: 'image' })
    | { id: string; type: 'thinking'; text: string; startedAt?: number; durationMs?: number }
    | { id: string; type: 'tool'; toolCall: ToolCallItem };

export interface CitationSource {
    citationId: string;
    docName: string;
    title: string;
    section: string;
    repositoryUrl: string;
    sourcePath: string;
    sourceCommit: string;
    sourceUrl: string | null;
    sourceUrlOrigin: 'package' | 'derived' | 'unavailable';
}

export interface ChatMessage {
    actionSourceId?: string;
    guideId?: GuideId;
    inlineRefs?: Array<import('./selectionText').InlineRef>;
    id: string;
    role: MessageRole;
    content: MessageContentBlock[];
    citations?: Record<string, CitationSource>;
    hasGeneratedImageTitle?: boolean;
    activity?: AgentActivity;
    pending?: boolean;
    startedAt?: number;
    durationMs?: number;
    completionStatus?: 'completed' | 'failed' | 'cancelled' | 'workspace_interference';
    completedAt?: number;
    permission?: PermissionRequestItem;
}

export interface ImageAttachment {
    id: string;
    name: string;
    mimeType: string;
    data: string;
}

export type SessionStatus = 'idle' | 'loading' | 'working' | 'completed' | 'error';

export interface SessionItem {
    sessionId: string;
    projectName?: string;
    projectPath?: string;
    title?: string;
    updatedAt?: string;
    primaryAgentId?: string;
    primaryAgentName?: string;
    isPending?: boolean;
    pendingPrompt?: boolean;
    status?: SessionStatus;
}

export interface SessionExportDocument {
    format: string;
    exportedAt: string;
    filename: string;
    markdown: string;
    agent: {
        name?: string | null;
        version?: string | null;
    };
    session: {
        sessionId: string;
        title: string;
        createdAt?: string | null;
        updatedAt?: string | null;
        primaryAgentId?: string;
        primaryAgentName?: string;
    };
    messages: ChatMessage[];
    savedPath?: string;
}

export interface SessionExportFilters {
    /** Agent descriptor names identify history owners, not primary analysis agents. Empty means all owners. */
    agentIds?: string[];
    /** UTC rolling days (1..36500), mutually exclusive with from/to. */
    days?: number;
    /** Custom closed updatedAt range: both endpoints need explicit timezones and at most 3 fractional digits. */
    from?: string;
    to?: string;
    /** Explicit updated time filters (aliases). */
    updatedDays?: number;
    updatedFrom?: string;
    updatedTo?: string;
    /** Creation time filter: rolling days or custom from/to. */
    createdDays?: number;
    createdFrom?: string;
    createdTo?: string;
    /** Query without time restriction if no range is specified. */
    allTime?: boolean;
    /** Title-only; whitespace tokens are ANDed, each matched as an ordered literal subsequence ignoring case. */
    keyword?: string;
}

export interface SessionExportSnapshotFilters extends SessionExportFilters {
    agentIds: string[];
    from?: string;
    to?: string;
    createdFrom?: string;
    createdTo?: string;
    timestamp?: 'updatedAt';
}

export interface SessionExportIssue {
    agentId: string;
    sessionId?: string;
    code: string;
    message: string;
}

export interface SessionExportMatch {
    key: string;
    agentId: string;
    sessionId: string;
    title: string;
    createdAt?: string;
    updatedAt: string;
    primaryAgentId?: string;
    primaryAgentName?: string;
}

export interface SessionBatchExportDocument {
    format: 'msinsight.agent-sessions.v1';
    filename: string;
    exportedAt: string;
    filters: SessionExportSnapshotFilters;
    issues: SessionExportIssue[];
    sessions: Array<SessionExportDocument & { owner: { agentId: string } }>;
    savedPath?: string;
}

export interface SessionExportStatus {
    jobId: string;
    phase: 'scanning' | 'ready' | 'exporting' | 'completed' | 'failed';
    processed: number;
    total: number | null;
    items: SessionExportMatch[];
    issues: SessionExportIssue[];
    filters: SessionExportSnapshotFilters;
    document?: SessionBatchExportDocument;
    error?: string;
}

export interface ConfigOptionValue {
    value: string;
    name: string;
    description?: string;
    source?: {
        id?: string;
        kind?: string;
    };
    diagnostics?: Array<{
        code?: string;
        message?: string;
    }>;
    available?: boolean;
    _meta?: {
        'msinsight.dev/source'?: {
            id?: string;
            kind?: string;
        };
        'msinsight.dev/available'?: boolean;
        'msinsight.dev/diagnostics'?: Array<{
            code?: string;
            message?: string;
        }>;
    };
    options?: ConfigOptionValue[];
}

export interface ConfigOption {
    id: string;
    name: string;
    description?: string;
    category?: string;
    type: 'select';
    currentValue: string;
    options: ConfigOptionValue[];
}

export interface AgentServerItem {
    name: string;
    available?: boolean;
}

export interface AgentConfigServer {
    name: string;
    command: string;
    args: string[];
    env: Record<string, string>;
}

export interface BuiltinAgentConfig {
    schemaVersion: number;
    name: 'msinsight-native';
    provider: string;
    model: string;
    models?: Array<{ id: string; name?: string }>;
    baseUrl: string;
    apiKey: string;
    /** Estimated input-context budget in tokens; not a discovered model window. */
    contextBudgetTokens?: number;
    /** Percentage of the budget at which automatic compaction starts. */
    autoCompactThreshold?: number;
}

export interface ContextUsage {
    tokens: number;
    budget: number;
    percent: number;
    thresholdPercent?: number;
    /** Set when the context is over budget but cannot be compacted automatically. */
    blockedReason?: 'no_history' | 'compaction_input_too_large' | 'retained_context_too_large';
}

export interface AgentSessionConfig {
    requestTimeoutMs: number;
    promptRequestTimeoutMs: number;
    permissionRequestTimeoutMs: number;
    defaultAllowlist: {
        includeDocsRoot: boolean;
        includeAgentWorkspaceRoot: boolean;
        includeProjectRoot: boolean;
        extraPaths: string[];
    };
}

export interface AgentCatalogConfig {
    name: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    available: boolean;
}

export interface AgentConfigSnapshot {
    activeAgentName: string;
    agentServers: AgentConfigServer[];
    catalogAgents?: AgentCatalogConfig[];
    builtinAgent: BuiltinAgentConfig;
    sessionConfig: AgentSessionConfig;
    crypto?: {
        alg: string;
        publicKey: string;
    };
}

export interface AgentConfigSaveResult {
    ok?: boolean;
    snapshot?: AgentConfigSnapshot;
    error?: string;
    message?: string;
    saved?: boolean;
    details?: Array<{ field?: string; message: string }>;
}

export interface AgentInfo {
    name?: string;
    title?: string;
    version?: string;
}

export interface AvailableCommand {
    name: string;
    description?: string;
    input?: unknown;
}

export interface AvailableSkill {
    name: string;
    description?: string;
}

export interface AvailableCapability {
    name: string;
    description?: string;
    kind?: 'cli' | 'tool' | 'mcp';
}

export interface RagStatus {
    enabled: boolean;
    phase: 'initializing' | 'ready' | 'disabled' | 'failed';
    reason?: string;
}

export interface AppState {
    selectionProtocolVersion?: number;
    initialized?: boolean;
    discoveryLoading?: boolean;
    ragStatus?: RagStatus;
    agentError?: string;
    agentInfo?: AgentInfo;
    agentCapabilities?: AgentCapabilities;
    availableCommands?: AvailableCommand[];
    availableSkills?: AvailableSkill[];
    availableCapabilities?: AvailableCapability[];
    sessionId?: string;
    pendingPrompt: boolean;
    messages: ChatMessage[];
    sessions: SessionItem[];
    configOptions: ConfigOption[];
    agentServers?: AgentServerItem[];
    activeAgentName?: string;
    isDraftSession?: boolean;
}

export interface AgentCapabilities {
    loadSession?: boolean;
    session?: {
        list?: boolean;
        delete?: boolean;
        resume?: boolean;
        close?: boolean;
        setConfigOption?: boolean;
    };
}

export interface ConversationNotice {
    id: string;
    type: 'model_switch';
    model: string;
    afterMessageId?: string;
}

export interface SessionRecord {
    sessionId: string;
    preparingMessage?: ChatMessage;
    messages: ChatMessage[];
    configOptions?: ConfigOption[];
    loaded: boolean;
    loadBlockedReason?: 'session_load_unsupported' | 'session_not_found';
    pendingPrompt: boolean;
    queuedPrompts: QueuedPrompt[];
    notices?: ConversationNotice[];
    status: SessionStatus;
    contextUsage?: ContextUsage;
}

export interface SessionConfigUpdateResult {
    ok?: boolean;
    sessionId?: string;
    configOptions?: ConfigOption[];
    error?: string;
}

export type PromptPreset = 'memory-tuning-assistant' | 'slow-card-analysis-assistant';
export type GuideId = PromptPreset | 'rag';

export interface WelcomeGuide {
    title: string;
    prompt: string;
}

export interface QueuedPrompt {
    guide?: WelcomeGuide & { draftText: string };
    effort?: { value: string; model?: string };
    selectionProject?: import('./connection').ActiveProject;
    selection?: import('@insight/lib/selection/types').SelectionPrompt;
    pageObservation?: Record<string, unknown>;
    selectionAgent?: string;
    selectionRevision?: number;
    text: string;
    images: ImageAttachment[];
    mode?: string;
    promptPreset?: PromptPreset;
}

export type ServerEvent =
    | { type: 'state'; state: Partial<AppState> }
    | { type: 'agent_discovery_started'; discoveryId?: string }
    | { type: 'agent_discovery_completed'; runtimeChanged?: boolean; discoveryId?: string }
    | { type: 'message_added'; sessionId?: string; message: ChatMessage }
    | { type: 'message_content_delta'; sessionId?: string; id: string; blockId: string; blockType: 'text' | 'thinking'; delta: string }
    | { type: 'message_content_added'; sessionId?: string; id: string; block: MessageContentBlock }
    | { type: 'message_tool_call'; sessionId?: string; id: string; toolCall: ToolCallItem }
    | { type: 'message_activity'; sessionId?: string; id: string; activity?: AgentActivity }
    | { type: 'message_citations'; sessionId?: string; id: string; citations: Record<string, CitationSource> }
    | { type: 'context_usage'; sessionId?: string; contextUsage: ContextUsage }
    | { type: 'message_removed'; sessionId?: string; id: string }
    | { type: 'config_options'; sessionId?: string; configOptions: ConfigOption[] }
    | { type: 'permission_request'; sessionId: string; requestId: string; kind?: 'filesystem' | 'bash' | 'tool'; title?: string; target?: string; path?: string; details?: Record<string, unknown>; actions: PermissionDecision[] }
    | { type: 'permission_resolved'; sessionId: string; requestId: string; state: Exclude<PermissionState, 'pending'> }
    | { type: 'prompt_status'; sessionId?: string; pendingPrompt: boolean; completionStatus?: ChatMessage['completionStatus']; completedAt?: number }
    | { type: 'frontend_command_request'; requestId: string; sessionId?: string; command: string; args: Record<string, unknown>; deadline: number }
    | { type: 'frontend_command_cancel'; requestId: string; reason?: string };

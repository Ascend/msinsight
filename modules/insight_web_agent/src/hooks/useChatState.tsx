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
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from 'react';
import { t } from 'i18next';
import { toCommandError } from '@insight/lib/FrontendAgentCommand';
import { attachTextSelectionFloat } from '@insight/lib/selection';
import { flattenConfigValues, getEffortConfig, getModeConfig, getModelConfig } from '../sessionOptions';
import { modelDisplayOptions } from '../modelDisplayName';
import { ApiRequestError, cancelPrompt, claimFrontendCommand, deleteSession, exportSession, fetchAgents, fetchSessions, fetchState, isBackendUnavailableError, loadSession, renameSession, refreshAgents as requestAgentRefresh, respondFrontendCommand, respondPermission, sendPrompt, setSessionConfigOption, setSessionMode, setSessionModel, switchAgent } from '../api';
import { downloadSessionExport } from '../sessionExportDownload';
import type { ActiveProject } from '../connection';
import { cancelFrontendCommand, requestFrontendCommand } from '../bridge/frontendAgentCommandTransport';
import { deliverReceipt, prepareReceipt, type ReceiptBody } from '../bridge/frontendCommandReceipt';
import { subscribeEvents } from '../eventStream';
import { showMessage } from '../components/feedback/showMessage';
import { shouldPersistSessionExport } from '../env';
import { useSelectionDraft, reportSelectionError } from './useSelectionDraft';
import { editSelectionText, freezeSelectionPrompt, refreshEvidence, type ComposerChip } from '../selectionText';
import type { GuideId, WelcomeGuide } from '../types';
import { resolveAcceptance, sendSelectionPrompt, UnknownAcceptance, type ReceiptPrompt } from '../selectionSend';
import { getUserPromptText } from '../userPromptText';
import type { AgentCapabilities, AgentConfigSnapshot, AgentInfo, AgentServerItem, AppState, AvailableCapability, AvailableCommand, AvailableSkill, ChatMessage, ConfigOption, ConversationNotice, ContextUsage, ImageAttachment, MessageContentBlock, PermissionDecision, QueuedPrompt, RagStatus, ServerEvent, SessionItem, SessionRecord, SessionStatus } from '../types';

const EMPTY_NOTICES: ConversationNotice[] = [];

interface ActiveSend {
    runId: number;
    agent?: string;
    sendId?: string;
    controller?: AbortController;
    creation?: ReturnType<typeof sendPrompt>;
}

interface ChatStateValue {
    activeProject?: ActiveProject;
    ragStatus?: RagStatus;
    configOptions: ConfigOption[];
    configOptionsLoading: boolean;
    agentServers: AgentServerItem[];
    activeAgentName?: string;
    agentInfo?: AgentInfo;
    agentError?: string;
    agentCapabilities?: AgentCapabilities;
    draftMode?: string;
    availableCommands: AvailableCommand[];
    availableSkills: AvailableSkill[];
    availableCapabilities: AvailableCapability[];
    switchingAgent: boolean;
    agentDiscoveryLoading: boolean;
    currentSessionId?: string;
    sessionLoading: boolean;
    sessionLoadFailed: boolean;
    sessionLoadBlockedReason?: SessionRecord['loadBlockedReason'];
    preparingMessage?: ChatMessage;
    input: string;
    composerChips?: ComposerChip[];
    hasDraftChips?: boolean;
    composition?: ReturnType<typeof useSelectionDraft>['composition'];
    undoSelectionEdit?: () => boolean;
    redoSelectionEdit?: () => boolean;
    canUndoSelection?: boolean;
    canRedoSelection?: boolean;
    recoverSelection?: () => void;
    checkingAcceptance?: boolean;
    browsingInputHistory: boolean;
    moveInputHistory: (direction: -1 | 1) => boolean;
    images: ImageAttachment[];
    isDraftSession?: boolean;
    messages: ChatMessage[];
    notices: ConversationNotice[];
    messagesRef: RefObject<HTMLDivElement>;
    scrollToLatestRequest: number;
    welcomeAnimationRequest: number;
    pendingPrompt: boolean;
    contextUsage?: ContextUsage;
    queuedCount: number;
    queuedPrompts: QueuedPrompt[];
    sessions: SessionItem[];
    createSession: () => Promise<void>;
    deleteSession: (session: SessionItem) => Promise<void>;
    exportSession: (session: SessionItem) => Promise<void>;
    renameSession: (session: SessionItem, title: string) => Promise<void>;
    sendMessage: () => Promise<void>;
    resumeWorkspaceAnalysis: () => Promise<void>;
    cancelMessage: () => Promise<void>;
    selectSession: (session: SessionItem) => Promise<void>;
    setInput: (value: string, replacedRange?: [number, number]) => void;
    welcomeGuide?: WelcomeGuide & { id: GuideId };
    selectWelcomePrompt: (guide?: WelcomeGuide, promptPreset?: QueuedPrompt['promptPreset']) => void;
    composerRef: RefObject<HTMLTextAreaElement>;
    addImages: (images: ImageAttachment[]) => void;
    removeImage: (id: string) => void;
    clearQueuedPrompts: () => void;
    removeQueuedPrompt: (index: number) => void;
    setModel: (model: string) => Promise<void>;
    setEffort: (value: string) => Promise<void>;
    updatingConfig: boolean;
    setMode: (mode: string, sessionId?: string) => Promise<void>;
    setAgent: (name: string) => Promise<void>;
    refreshAgents: () => Promise<void>;
    applyAgentConfigSnapshot: (snapshot: AgentConfigSnapshot, options?: { refreshSessionOptions?: boolean }) => Promise<void>;
    respondToPermission: (sessionId: string, requestId: string, decision: PermissionDecision) => Promise<void>;
}

interface ChatState {
    ragStatus?: RagStatus;
    initialized?: boolean;
    activeSessionId?: string;
    isDraftSession: boolean;
    draftMessages: ChatMessage[];
    draftPendingPrompt: boolean;
    configOptions: ConfigOption[];
    agentServers: AgentServerItem[];
    activeAgentName?: string;
    agentInfo?: AgentInfo;
    agentError?: string;
    agentCapabilities?: AgentCapabilities;
    draftMode?: string;
    preferredMode?: string;
    draftEffort?: QueuedPrompt['effort'];
    availableCommands: AvailableCommand[];
    availableSkills: AvailableSkill[];
    availableCapabilities: AvailableCapability[];
    switchingAgent: boolean;
    agentDiscoveryLoading: boolean;
    sessions: SessionItem[];
    sessionRecords: Record<string, SessionRecord>;
    draftQueuedPrompts: QueuedPrompt[];
    draftNotices: ConversationNotice[];
}

export const resolveAppliedAgentChange = (
    currentAgentName: string | undefined,
    snapshotAgentName: string,
    fetchedAgentName: string | undefined,
): { effectiveAgentName: string; changed: boolean } => {
    const effectiveAgentName = fetchedAgentName ?? snapshotAgentName;
    return {
        effectiveAgentName,
        changed: Boolean(currentAgentName) && effectiveAgentName !== currentAgentName,
    };
};

const initialState: ChatState = {
    isDraftSession: false,
    draftMessages: [],
    draftPendingPrompt: false,
    switchingAgent: false,
    agentDiscoveryLoading: true,
    sessions: [],
    configOptions: [],
    agentServers: [],
    availableCommands: [],
    availableSkills: [],
    availableCapabilities: [],
    sessionRecords: {},
    draftQueuedPrompts: [],
    draftNotices: [],
};

const ChatStateContext = createContext<ChatStateValue | null>(null);

const showError = (error: unknown): void => {
    if (isBackendUnavailableError(error)) {
        return;
    }
    showMessage('error', error instanceof Error ? error.message : String(error));
};

const matchesProject = (session: SessionItem, project?: ActiveProject): boolean => {
    if (!project) return true;
    if (!project.name) return !session.projectName;
    return session.projectName === project.name && session.projectPath === project.path;
};

const projectKey = (agent: string | undefined, project: ActiveProject): string => JSON.stringify([agent, project.name, project.path]);

export const ChatStateProvider = ({ children, project }: { children: ReactNode; project?: ActiveProject }): JSX.Element => {
    const [state, setState] = useState<ChatState>(initialState);
    const [updatingConfig, setUpdatingConfig] = useState(false);
    const composerRef = useRef<HTMLTextAreaElement>(null);
    // A creation receipt changes the server ID, not the owner of the next draft.
    const draftSessionKeys = useRef(new Map<string | undefined, string>());
    const draftSessionKey = draftSessionKeys.current.get(state.activeSessionId) ?? state.activeSessionId;
    const editor = useSelectionDraft(composerRef, state.activeAgentName, draftSessionKey);
    const { draft, preview, composition, setDraft, setInput, bridge, current: liveDraft, restore, setRecovery } = editor;
    const history = draft.history?.sessionId === draftSessionKey && draft.history?.agent === state.activeAgentName
        ? draft.history
        : undefined;
    const input = preview?.text ?? (history ? history.entries[history.index] : draft.text);
    const moveInputHistory = (direction: -1 | 1): boolean => {
        if (!history && direction === 1) return false;
        const entries = history?.entries ?? activeMessages(state).flatMap(({ role, content, hasGeneratedImageTitle }) => {
            if (role !== 'user' || hasGeneratedImageTitle) return [];
            const text = getUserPromptText(content);
            return text.trim() ? [text] : [];
        });
        if (!entries.length) return false;
        const index = Math.max(0, (history?.index ?? entries.length) + direction);
        composition.flush();
        setDraft({
            ...liveDraft.current,
            history: index < entries.length
                ? { entries, index, sessionId: draftSessionKey, agent: state.activeAgentName }
                : undefined,
        });
        return true;
    };

    const [images, setImages] = useState<ImageAttachment[]>([]);
    const projectRef = useRef(project);
    const projectViews = useRef(new Map<string, { sessionId?: string; draft: typeof draft; images: ImageAttachment[] }>());
    const latestImages = useRef(images);
    latestImages.current = images;
    const messagesRef = useRef<HTMLDivElement>(null);
    const messages = activeMessages(state);
    const activeRecord = state.isDraftSession ? undefined : state.sessionRecords[state.activeSessionId ?? ''];
    const sessionLoading = activeRecord?.status === 'loading';
    const sessionLoadFailed = !activeRecord?.loaded && activeRecord?.status === 'error';
    const hasMessages = messages.length > 0;
    useEffect(() => {
        const root = messagesRef.current;
        if (root && hasMessages) return attachTextSelectionFloat({ root, onSelectText: editor.appendText });
    }, [hasMessages, state.activeSessionId, state.activeAgentName, editor.appendText]);
    const [scrollToLatestRequest, setScrollToLatestRequest] = useState(0);
    const [welcomeAnimationRequest, setWelcomeAnimationRequest] = useState(0);
    const stateRef = useRef(state);
    const sendSequence = useRef(0);
    const renameRequestsRef = useRef(new Map<string, number>());
    const queuedPromptsInFlightRef = useRef(new Set<string>());
    const cancellingRef = useRef(new Set<string>());
    const activeSends = useRef(new Map<string, ActiveSend>());
    const frontendCommandsRef = useRef(new Set<string>());
    const receiptControllersRef = useRef(new Map<string, AbortController>());
    const cancelledFrontendCommandsRef = useRef(new Set<string>());
    const initialSessionInitializedRef = useRef(false);
    // The dropdown can already reflect an SSE update before its sessions have been loaded.
    const sessionAgentNameRef = useRef<string>();
    const sessionInitializationRevisionRef = useRef(0);
    const loadingSessionsRef = useRef(new Set<string>());
    const discoverySyncPromiseRef = useRef<Promise<void> | null>(null);
    const discoveryRevisionRef = useRef(0);
    const discoverySnapshotLoadingRef = useRef<boolean>();
    const discoveryCompletionCountRef = useRef(0);
    const discoveryRuntimeChangedRef = useRef(false);
    const completedDiscoveryIdsRef = useRef(new Set<string>());
    const discoveryStartRevisionRef = useRef(0);

    useEffect(() => {
        stateRef.current = state;
    }, [state]);

    useLayoutEffect(() => {
        for (const [id, sending] of activeSends.current) {
            if (sending.agent === state.activeAgentName) continue;
            activeSends.current.delete(id);
            if (!sending.controller || sending.controller.signal.aborted) continue;
            sending.controller.abort();
            if (sending.sendId) void cancelPrompt({ sendId: sending.sendId }).catch(showError);
        }
    }, [state.activeAgentName]);

    const refreshSessions = async (): Promise<void> => {
        const sessions = await fetchSessions();
        setState((current) => ({ ...current, sessions: mergeSessionStatuses(sessions, current.sessionRecords) }));
    };

    const refreshInitialState = useCallback(async (sessionInitializationRevision?: number): Promise<Partial<AppState>> => {
        const discoveryRevision = discoveryRevisionRef.current;
        const nextState = await fetchState();
        if (discoveryRevision !== discoveryRevisionRef.current
            || (sessionInitializationRevision !== undefined
                && sessionInitializationRevision !== sessionInitializationRevisionRef.current)) {
            return {};
        }
        setState((current) => ({
            ...current,
            initialized: nextState.initialized,
            agentDiscoveryLoading: discoveryRevision === discoveryRevisionRef.current
                ? nextState.discoveryLoading ?? current.agentDiscoveryLoading : current.agentDiscoveryLoading,
            ragStatus: nextState.ragStatus ?? current.ragStatus,
            configOptions: nextState.configOptions ?? current.configOptions,
            activeAgentName: nextState.activeAgentName ?? current.activeAgentName,
            agentInfo: nextState.agentInfo ?? current.agentInfo,
            agentError: nextState.agentError,
            agentCapabilities: nextState.agentCapabilities ?? current.agentCapabilities,
            availableCommands: nextState.availableCommands ?? current.availableCommands,
            availableSkills: nextState.availableSkills ?? current.availableSkills,
            availableCapabilities: nextState.availableCapabilities ?? current.availableCapabilities,
        }));
        return nextState;
    }, []);

    const refreshAgentList = async (): Promise<{ activeAgentName?: string; discoveryLoading?: boolean }> => {
        const startRevision = discoveryStartRevisionRef.current;
        let discoveryRevision: number;
        let agents: Awaited<ReturnType<typeof fetchAgents>>;
        // An invalidated initial response must be replaced, not silently discarded.
        do {
            discoveryRevision = discoveryRevisionRef.current;
            agents = await fetchAgents();
            if (startRevision !== discoveryStartRevisionRef.current &&
                discoverySnapshotLoadingRef.current === true) {
                // The newer scan owns loading and will synchronize its list on completion.
                return {};
            }
        } while (discoveryRevision !== discoveryRevisionRef.current);
        setState((current) => ({
            ...current,
            agentServers: agents.agentServers ?? [],
            activeAgentName: agents.activeAgentName ?? current.activeAgentName,
            agentDiscoveryLoading: discoveryRevision === discoveryRevisionRef.current
                ? agents.discoveryLoading ?? current.agentDiscoveryLoading : current.agentDiscoveryLoading,
        }));
        return agents;
    };

    const handleAgentDiscoveryCompleted = async (event: Extract<ServerEvent, { type: 'agent_discovery_completed' }>): Promise<void> => {
        if (event.discoveryId !== undefined) {
            if (completedDiscoveryIdsRef.current.has(event.discoveryId)) {
                return;
            }
            completedDiscoveryIdsRef.current.add(event.discoveryId);
            // Bound deduplication storage in long-lived pages.
            if (completedDiscoveryIdsRef.current.size > 128) {
                const oldestId = completedDiscoveryIdsRef.current.values().next().value;
                if (oldestId !== undefined) {
                    completedDiscoveryIdsRef.current.delete(oldestId);
                }
            }
        }
        discoveryRevisionRef.current += 1;
        discoverySnapshotLoadingRef.current = false;
        discoveryCompletionCountRef.current += 1;
        discoveryRuntimeChangedRef.current ||= Boolean(event.runtimeChanged);
        if (discoverySyncPromiseRef.current) {
            await discoverySyncPromiseRef.current;
            return;
        }
        const synchronize = async (): Promise<void> => {
            // A later completion must not be swallowed by an older in-flight list request.
            let discoveryRevision: number;
            do {
                discoveryRevision = discoveryRevisionRef.current;
                const agents = await fetchAgents();
                if (discoveryRevision !== discoveryRevisionRef.current) {
                    continue;
                }
                const previousActiveAgentName = stateRef.current.activeAgentName;
                const activeAgentName = agents.activeAgentName ?? previousActiveAgentName;
                const activeAgentChanged = Boolean(previousActiveAgentName)
                    && Boolean(activeAgentName)
                    && activeAgentName !== previousActiveAgentName;
                const runtimeChanged = discoveryRuntimeChangedRef.current || activeAgentChanged;
                discoveryRuntimeChangedRef.current = false;
                if (runtimeChanged) {
                    initialSessionInitializedRef.current = true;
                }
                setState((current) => {
                    const refreshed = {
                        ...current,
                        agentDiscoveryLoading: agents.discoveryLoading ?? false,
                        agentServers: agents.agentServers ?? [],
                        activeAgentName,
                    };
                    if (!runtimeChanged) {
                        return refreshed;
                    }
                    return {
                        ...refreshed,
                        activeSessionId: undefined,
                        isDraftSession: false,
                        draftMode: undefined,
                        preferredMode: undefined,
                        draftEffort: undefined,
                        draftMessages: [],
                        draftPendingPrompt: false,
                        draftQueuedPrompts: [],
                        draftNotices: [],
                        sessions: [],
                        sessionRecords: {},
                    };
                });
                if (runtimeChanged) {
                    await initializeActiveSession();
                }
            } while (discoveryRevision !== discoveryRevisionRef.current);
        };
        const runSynchronization = async (): Promise<void> => {
            const startRevision = discoveryStartRevisionRef.current;
            try {
                await synchronize();
            } catch (error) {
                if (startRevision === discoveryStartRevisionRef.current) {
                    setState((current) => ({ ...current, agentDiscoveryLoading: false }));
                }
                showError(error);
            }
        };
        const syncPromise = runSynchronization();
        discoverySyncPromiseRef.current = syncPromise;
        try {
            await syncPromise;
        } finally {
            if (discoverySyncPromiseRef.current === syncPromise) {
                discoverySyncPromiseRef.current = null;
            }
        }
    };

    const applyEvent = (event: ServerEvent): void => {
        if (event.type === 'frontend_command_request') {
            handleFrontendCommand(event);
            return;
        }
        if (event.type === 'frontend_command_cancel') {
            if (!frontendCommandsRef.current.has(event.requestId)) {
                return;
            }
            cancelledFrontendCommandsRef.current.add(event.requestId);
            receiptControllersRef.current.get(event.requestId)?.abort();
            cancelFrontendCommand(event.requestId);
            return;
        }

        if (event.type === 'agent_discovery_started') {
            discoverySnapshotLoadingRef.current = true;
            discoveryStartRevisionRef.current += 1;
            discoveryRevisionRef.current += 1;
            setState((current) => ({ ...current, agentDiscoveryLoading: true }));
            return;
        }

        if (event.type === 'agent_discovery_completed') {
            handleAgentDiscoveryCompleted(event);
            return;
        }

        if (event.type === 'state') {
            if (event.state.discoveryLoading === true) {
                discoveryStartRevisionRef.current += 1;
            }
            if (event.state.discoveryLoading !== undefined) {
                discoverySnapshotLoadingRef.current = event.state.discoveryLoading;
                discoveryRevisionRef.current += 1;
            }
            setState((current) => {
                const activeAgentChanged = Boolean(current.activeAgentName)
                    && Boolean(event.state.activeAgentName)
                    && event.state.activeAgentName !== current.activeAgentName;
                const nextState = {
                    ...current,
                    initialized: event.state.initialized ?? current.initialized,
                    agentDiscoveryLoading: event.state.discoveryLoading ?? current.agentDiscoveryLoading,
                    ragStatus: event.state.ragStatus ?? current.ragStatus,
                    configOptions: event.state.configOptions ?? current.configOptions,
                    activeAgentName: event.state.activeAgentName ?? current.activeAgentName,
                    agentInfo: event.state.agentInfo ?? current.agentInfo,
                    agentError: event.state.agentError,
                    agentCapabilities: event.state.agentCapabilities ?? current.agentCapabilities,
                    availableCommands: event.state.availableCommands ?? current.availableCommands,
                    availableSkills: event.state.availableSkills ?? current.availableSkills,
                    availableCapabilities: event.state.availableCapabilities ?? current.availableCapabilities,
                };
                if (!activeAgentChanged) return nextState;

                return {
                    ...nextState,
                    activeSessionId: undefined,
                    isDraftSession: true,
                    draftMode: undefined,
                    preferredMode: undefined,
                    draftEffort: undefined,
                    draftMessages: [],
                    draftPendingPrompt: false,
                    draftQueuedPrompts: [],
                    draftNotices: [],
                    sessions: [],
                    sessionRecords: {},
                };
            });
            return;
        }

        if (event.type === 'message_added' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                preparingMessage: undefined,
                messages: [...record.messages, finishThinkingOnAnswer(event.message)],
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_content_added' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.id === event.id
                    ? finishThinkingOnAnswer({ ...message, content: appendContentBlock(message.content, event.block) })
                    : message),
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_content_delta' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.id === event.id
                    ? finishThinkingOnAnswer({ ...message, content: appendContentDelta(message.content, event) })
                    : message),
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_tool_call' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.id === event.id
                    ? { ...message, content: updateToolContent(message.content, event.toolCall) }
                    : message),
                loaded: true,
            }));
            return;
        }

        if (event.type === 'context_usage' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                contextUsage: event.contextUsage,
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_citations' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.id === event.id
                    ? { ...message, citations: event.citations } : message),
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_activity' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.id === event.id
                    ? { ...message, activity: event.activity }
                    : message),
                loaded: true,
            }));
            return;
        }

        if (event.type === 'message_removed' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.filter((message) => message.id !== event.id),
            }));
            return;
        }

        if (event.type === 'prompt_status' && event.sessionId) {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: event.pendingPrompt ? markLastAssistantStarted(record.messages) : markLastAssistantComplete(record.messages, event.completionStatus, event.completedAt),
                pendingPrompt: event.pendingPrompt,
                preparingMessage: event.pendingPrompt ? record.preparingMessage : undefined,
                status: event.pendingPrompt ? 'working' : event.completionStatus === 'failed' ? 'error' : 'completed',
            }));
            return;
        }

        if (event.type === 'config_options') {
            if (!event.sessionId) {
                setState((current) => ({ ...current, configOptions: event.configOptions }));
                return;
            }
            updateSessionRecord(event.sessionId, (record) => ({ ...record, configOptions: event.configOptions }));
            return;
        }

        if (event.type === 'permission_request') {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: [...record.messages, {
                    id: `permission:${event.requestId}`,
                    role: 'assistant',
                    content: [],
                    permission: {
                        sessionId: event.sessionId,
                        requestId: event.requestId,
                        kind: event.kind,
                        title: event.title,
                        target: event.target ?? event.path ?? '',
                        path: event.path,
                        details: event.details,
                        actions: event.actions,
                        state: 'pending',
                    },
                }],
                loaded: true,
            }));
            return;
        }

        if (event.type === 'permission_resolved') {
            updateSessionRecord(event.sessionId, (record) => ({
                ...record,
                messages: record.messages.map((message) => message.permission?.requestId === event.requestId
                    ? { ...message, permission: { ...message.permission, state: event.state, loadingDecision: undefined, error: undefined } }
                    : message),
                loaded: true,
            }));
        }
    };

    const handleFrontendCommand = async (event: Extract<ServerEvent, { type: 'frontend_command_request' }>): Promise<void> => {
        if (frontendCommandsRef.current.has(event.requestId)) return;
        if (Date.now() >= event.deadline) return;
        frontendCommandsRef.current.add(event.requestId);
        const controller = new AbortController();
        receiptControllersRef.current.set(event.requestId, controller);
        try {
            let claim: Awaited<ReturnType<typeof claimFrontendCommand>> | undefined;
            try {
                claim = await claimFrontendCommand(event.requestId);
            } catch (_error) {
                return;
            }
            const claimToken = claim?.claimToken;
            if (!claim?.claimed || !claimToken || cancelledFrontendCommandsRef.current.has(event.requestId)) {
                return;
            }
            if (controller.signal.aborted || Date.now() >= event.deadline) return;
            let receipt: ReceiptBody;
            try {
                const response = await requestFrontendCommand(event.command, event.args, event.requestId, event.deadline, 'agent');
                receipt = { requestId: event.requestId, claimToken, status: 'completed', ...response };
            } catch (error) {
                receipt = { requestId: event.requestId, claimToken, status: 'failed', error: toCommandError(error) };
            }
            const delivered = await deliverReceipt(prepareReceipt(receipt), {
                signal: controller.signal, deadline: event.deadline, send: respondFrontendCommand,
            });
            if (!delivered && !controller.signal.aborted) {
                showMessage('warning', t('insightWebAgent:commandReceiptUndelivered'));
            }
        } finally {
            controller.abort();
            receiptControllersRef.current.delete(event.requestId);
            frontendCommandsRef.current.delete(event.requestId);
            cancelledFrontendCommandsRef.current.delete(event.requestId);
        }
    };

    const updateSessionRecord = useCallback((sessionId: string, updater: (record: SessionRecord) => SessionRecord): void => {
        setState((current) => {
            const record = updater(getSessionRecord(current, sessionId));
            const sessionRecords = { ...current.sessionRecords, [sessionId]: record };
            return {
                ...current,
                sessionRecords,
                sessions: mergeSessionStatuses(current.sessions, sessionRecords),
            };
        });
    }, []);

    useEffect(() => {
        const loadInitialData = async (): Promise<void> => {
            const discoveryRevision = discoveryRevisionRef.current;
            try {
                await Promise.all([refreshInitialState(), refreshAgentList()]);
            } catch (error) {
                initialSessionInitializedRef.current = true;
                if (discoveryRevision === discoveryRevisionRef.current) {
                    discoveryRevisionRef.current += 1;
                    setState((current) => ({ ...current, agentDiscoveryLoading: false }));
                }
                showError(error);
            }
        };
        loadInitialData();

        const events = subscribeEvents((data) => applyEvent(JSON.parse(data) as ServerEvent));
        return () => {
            events.close();
            frontendCommandsRef.current.forEach(cancelFrontendCommand);
            receiptControllersRef.current.forEach((controller) => controller.abort());
            receiptControllersRef.current.clear();
            frontendCommandsRef.current.clear();
            cancelledFrontendCommandsRef.current.clear();
        };
    }, []);

    useEffect(() => {
        if (state.agentDiscoveryLoading || !state.initialized) return;
        if (initialSessionInitializedRef.current) return;
        initialSessionInitializedRef.current = true;
        const initialize = async (): Promise<void> => {
            try {
                await initializeActiveSession();
            } catch (error) {
                initialSessionInitializedRef.current = false;
                showError(error);
            }
        };
        initialize();
    }, [state.agentDiscoveryLoading, state.initialized]);

    useEffect(() => {
        const nextPrompt = getNextQueuedPrompt(state, queuedPromptsInFlightRef.current);
        if (!nextPrompt) return;
        const key = nextPrompt.sessionId ?? 'draft';
        queuedPromptsInFlightRef.current.add(key);
        setState((current) => dequeuePrompt(current, nextPrompt));
        const runQueuedPrompt = async (): Promise<void> => {
            try {
                await sendPromptNow(nextPrompt.prompt, nextPrompt.isDraftSession, nextPrompt.sessionId);
            } finally {
                queuedPromptsInFlightRef.current.delete(key);
                // Recheck queues if SSE completed before the HTTP request settled.
                setState((current) => ({ ...current }));
            }
        };
        runQueuedPrompt();
    }, [state]);

    const initializeActiveSession = async (): Promise<void> => {
        const sessionInitializationRevision = ++sessionInitializationRevisionRef.current;
        // Track ownership before awaiting history so a concurrent configuration switch is detected.
        sessionAgentNameRef.current = stateRef.current.activeAgentName;
        // A RAG status snapshot can invalidate either request without starting another session initialization.
        let nextState: Partial<AppState>;
        let next: SessionItem[];
        while (true) {
            const discoveryRevision = discoveryRevisionRef.current;
            nextState = await refreshInitialState(sessionInitializationRevision);
            if (sessionInitializationRevision !== sessionInitializationRevisionRef.current) return;
            if (discoveryRevision !== discoveryRevisionRef.current) continue;

            next = await fetchSessions();
            if (sessionInitializationRevision !== sessionInitializationRevisionRef.current) return;
            if (discoveryRevision === discoveryRevisionRef.current) break;
        }
        setState((current) => ({ ...current, sessions: mergeSessionStatuses(next, current.sessionRecords) }));

        if (nextState.agentError || nextState.initialized === false) {
            return;
        }
        sessionAgentNameRef.current = nextState.activeAgentName;
        const firstSession = next.find(session => !session.isPending && matchesProject(session, projectRef.current));
        if (firstSession) {
            await selectSessionById(firstSession.sessionId, nextState.activeAgentName);
            return;
        }
        await createDraftSession();
    };

    const createDraftSession = async (preserveInput = false): Promise<void> => {
        setWelcomeAnimationRequest((current) => current + 1);
        if (!preserveInput) {
            draftSessionKeys.current.delete(undefined);
            editor.replace({ text: '', chips: [] });
            setImages([]);
        }
        setState((current) => ({
            ...current,
            activeSessionId: undefined,
            isDraftSession: true,
            draftMode: current.activeAgentName === 'msinsight-native' ? undefined : current.preferredMode,
            draftEffort: undefined,
            draftMessages: [],
            draftPendingPrompt: false,
            draftQueuedPrompts: [],
            draftNotices: [],
        }));
    };

    const handleSelectSession = async (session: SessionItem): Promise<void> => {
        if (session.isPending) return;
        await selectSessionById(session.sessionId);
    };

    const selectSessionById = async (sessionId: string, agentName = stateRef.current.activeAgentName): Promise<void> => {
        const existingRecord = stateRef.current.sessionRecords[sessionId];
        if (sessionId === stateRef.current.activeSessionId && (existingRecord?.loaded || existingRecord?.status === 'loading')) {
            return;
        }
        setDraft({ ...liveDraft.current, history: undefined, guide: undefined, promptPreset: undefined });
        setState(current => activateSession(current, sessionId));
        if (!existingRecord?.loaded) await restoreHistory(sessionId, agentName);
    };

    const restoreHistory = async (sessionId: string, agentName?: string): Promise<void> => {
        const sessionInitializationRevision = sessionInitializationRevisionRef.current;
        const loadKey = JSON.stringify([agentName, sessionInitializationRevision, sessionId]);
        if (loadingSessionsRef.current.has(loadKey)) return;
        loadingSessionsRef.current.add(loadKey);
        try {
            const response = await loadSession(sessionId);
            setState((current) => current.activeAgentName === agentName
                && sessionInitializationRevision === sessionInitializationRevisionRef.current
                ? cacheLoadedSession(current, sessionId, response) : current);
        } catch (error) {
            if (stateRef.current.activeAgentName !== agentName
                || sessionInitializationRevision !== sessionInitializationRevisionRef.current) {
                return;
            }
            const body = error instanceof ApiRequestError ? error.body : undefined;
            const code = body?.code ?? body?.error;
            const loadBlockedReason = code === 'session_load_unsupported' || code === 'session_not_found' ? code : undefined;
            updateSessionRecord(sessionId, (record) => ({ ...record, status: 'error', loadBlockedReason }));
            if (!loadBlockedReason && stateRef.current.activeSessionId === sessionId) showError(error);
        } finally {
            loadingSessionsRef.current.delete(loadKey);
        }
    };

    const handleExportSession = async (session: SessionItem): Promise<void> => {
        if (!session.sessionId || session.isPending) return;
        try {
            const document = await exportSession(session.sessionId, shouldPersistSessionExport());
            downloadSessionExport(document);
            if (document.savedPath) {
                showMessage('success', t('exportSaved', { ns: 'insightWebAgent', path: document.savedPath }));
                return;
            }
            showMessage('success', t('exportDownloaded', { ns: 'insightWebAgent', filename: document.filename }));
        } catch (error) {
            showError(error);
        }
    };

    const handleRenameSession = async (session: SessionItem, title: string): Promise<void> => {
        const agentId = state.activeAgentName;
        if (!agentId || session.isPending || !session.sessionId) throw new Error(t('sessionRenameFailed', { ns: 'insightWebAgent' }));
        const key = JSON.stringify([agentId, session.sessionId]);
        const request = (renameRequestsRef.current.get(key) ?? 0) + 1;
        renameRequestsRef.current.set(key, request);
        const response = await renameSession(session.sessionId, title, agentId);
        if (!response.ok || response.agentId !== agentId || response.sessionId !== session.sessionId) throw new Error(t('sessionRenameFailed', { ns: 'insightWebAgent' }));
        // Closing/reopening the editor can overlap saves; an older response must not undo the latest title.
        setState((current) => current.activeAgentName !== agentId || renameRequestsRef.current.get(key) !== request ? current : {
            ...current,
            sessions: current.sessions.map((item) => item.sessionId === session.sessionId ? { ...item, title: response.title } : item),
        });
    };

    const handleDeleteSession = async (session: SessionItem): Promise<void> => {
        if (session.pendingPrompt || session.isPending) return;
        activeSends.current.delete(session.sessionId);
        const previousState = state;
        const nextSession = state.sessions.find(item => item.sessionId !== session.sessionId && matchesProject(item, project));
        const shouldLoadNextSession = state.activeSessionId === session.sessionId
            && nextSession
            && !state.sessionRecords[nextSession.sessionId]?.loaded;
        setState((current) => getOptimisticDeleteState(current, session, nextSession));

        try {
            await deleteSession(session.sessionId);
            if (shouldLoadNextSession && stateRef.current.activeAgentName === state.activeAgentName
                && !stateRef.current.sessionRecords[nextSession.sessionId]?.loaded) {
                await restoreHistory(nextSession.sessionId, state.activeAgentName);
            }
        } catch (error) {
            setState(previousState);
            showError(error);
        }
    };

    const loadSessionIntoCache = async (sessionId: string): Promise<void> => {
        const response = await loadSession(sessionId);
        setState((current) => cacheLoadedSession(current, sessionId, response));
    };

    // Only a second explicit click after a failed status check can replay the exact POST.
    const checking = useRef(false);
    const uncertain: ReceiptPrompt | undefined = history ? undefined : draft.uncertain;
    const checkReceipt = async (prompt: ReceiptPrompt): Promise<void> => {
        if (checking.current || !prompt.selection || liveDraft.current.uncertain !== prompt) return;
        if (prompt.selectionAgent !== state.activeAgentName) {
            showError(new Error(t('insightWebAgent:selection.agent')));
            return;
        }
        checking.current = true;
        try {
            const target = prompt.retryReady && prompt.originalTarget;
            const receipt = target
                ? await sendSelectionPrompt(prompt, target.newSession, target.sessionId, () => bridge.resync())
                : await resolveAcceptance(prompt.selection.sendId);
            if (stateRef.current.activeAgentName !== prompt.selectionAgent) return;
            if (liveDraft.current.uncertain === prompt && latestImages.current === images) {
                editor.replace({ text: '', chips: [] });
                setImages([]);
            }
            await refreshSessions();
            if (receipt.sessionId && stateRef.current.activeSessionId === receipt.sessionId) {
                await loadSessionIntoCache(receipt.sessionId);
            }
        } catch (error) {
            if (liveDraft.current.uncertain !== prompt) return;
            if (error instanceof UnknownAcceptance && prompt.originalTarget) {
                const retry: ReceiptPrompt = { ...prompt, retryReady: true };
                setDraft({ ...liveDraft.current, uncertain: retry });
                showMessage('warning', t('insightWebAgent:selection.retry'));
            } else {
                showError(error);
            }
        } finally {
            checking.current = false;
        }
    };

    const sendMessage = async (): Promise<void> => {
        if (updatingConfig || sessionLoading || sessionLoadFailed) return;
        if (composition.isActive() || draft !== liveDraft.current) return;
        composition.flush();
        // A synchronous IME commit can replace the draft before React renders it.
        const ready = liveDraft.current;
        const entry = ready === draft ? history : undefined;
        if (!entry && ready.uncertain) return checkReceipt(ready.uncertain);
        const attached = !entry && ready.chips.length > 0;
        const guide = entry ? undefined : ready.guide;
        const question = attached ? ready.text : (entry ? entry.entries[entry.index] : ready.text).trim();
        // Presets carry the assistant instructions. RAG still needs its text prefix.
        const prefix = guide && (!ready.promptPreset || !question) ? guide.prompt : '';
        const text = prefix + question;
        if (!text && !images.length) return;
        const prompt: QueuedPrompt = {
            text,
            guide: guide && { ...guide, draftText: ready.text },
            images: images.map(image => ({ ...image })),
            promptPreset: entry ? undefined : ready.promptPreset,
            selectionAgent: state.activeAgentName,
            mode: state.isDraftSession ? state.draftMode : undefined,
            effort: state.isDraftSession ? activeDraftEffort(state) : undefined,
        };
        if (attached) {
            try {
                const outgoing = prefix ? editSelectionText(ready, text, prefix.length, [0, 0]) : ready;
                prompt.selection = freezeSelectionPrompt(outgoing, bridge.context);
                prompt.selectionRevision = bridge.context?.compareRevision;
                prompt.selectionProject = projectRef.current;
            } catch (error) {
                reportSelectionError(error);
                return;
            }
        }
        if (!editor.consume(ready)) return;
        setScrollToLatestRequest((current) => current + 1);
        setImages([]);
        if (activePendingPrompt(state)) {
            queuePrompt(prompt);
            return;
        }
        await sendPromptNow(prompt, state.isDraftSession, state.activeSessionId);
    };

    const recoverable = editor.recovery.find(({ prompt }) => prompt.selectionAgent === state.activeAgentName &&
        (!prompt.selectionProject || (prompt.selectionProject.name === project?.name && prompt.selectionProject.path === project.path)));
    const recoverSelection = recoverable && !input && !images.length
        ? (): void => {
            restore(recoverable.prompt, recoverable.uncertain);
            setImages(recoverable.prompt.images);
            setRecovery(all => all.filter(entry => entry !== recoverable));
        }
        : undefined;

    const queuePrompt = (prompt: QueuedPrompt): void => {
        setState((current) => {
            if (current.isDraftSession || !current.activeSessionId) {
                return { ...current, draftQueuedPrompts: [...current.draftQueuedPrompts, prompt] };
            }
            const record = getSessionRecord(current, current.activeSessionId);
            const sessionRecords = {
                ...current.sessionRecords,
                [current.activeSessionId]: {
                    ...record,
                    queuedPrompts: [...record.queuedPrompts, prompt],
                },
            };
            return {
                ...current,
                sessionRecords,
                sessions: mergeSessionStatuses(current.sessions, sessionRecords),
            };
        });
    };

    const sendPromptNow = useCallback(async (prompt: QueuedPrompt, isDraftSession: boolean, sessionId?: string): Promise<void> => {
        const pendingSession = stateRef.current.sessions.find((session) => session.sessionId === sessionId && session.isPending);
        const origin = prompt.selectionProject ?? projectRef.current;
        const agent = prompt.selectionAgent ?? stateRef.current.activeAgentName;
        if (agent !== stateRef.current.activeAgentName) return;
        const runId = ++sendSequence.current;
        const optimisticSession = isDraftSession || !sessionId
            ? createOptimisticSession(prompt, `__pending_session__:${runId}`, origin)
            : pendingSession;
        const ownerId = optimisticSession?.sessionId ?? sessionId;
        if (!ownerId) return;
        const controller = new AbortController();
        const run = { runId, agent, sendId: prompt.selection?.sendId };
        const sending: ActiveSend = { ...run, controller };
        const ownsRun = (): boolean => activeSends.current.get(ownerId)?.runId === runId;
        // SSE may finish a turn while its HTTP receipt is still being polled.
        activeSends.current.set(ownerId, sending);
        // Keep the preview out of history until the server publishes the canonical message.
        const ragGuide = prompt.guide && !prompt.promptPreset ? true : undefined;
        const preparingMessage: ChatMessage = {
            id: `preparing-${runId}`,
            role: 'user',
            guideId: ragGuide ? 'rag' : prompt.promptPreset,
            content: [
                { type: 'text', id: `prompt-${runId}`, text: prompt.text },
                ...prompt.images.map(image => ({ ...image, type: 'image' as const })),
            ],
        };
        setState((current) => markPromptStarted(current, sessionId, optimisticSession, preparingMessage));
        let request: ReturnType<typeof sendPrompt>;
        try {
            // A queued prompt may need to create the session again after its initial request failed.
            const target = optimisticSession ? undefined : sessionId;
            if (prompt.selection) {
                request = sendSelectionPrompt(prompt, Boolean(optimisticSession), target, () => bridge.resync(), controller.signal);
            } else {
                request = sendPrompt(prompt.text, Boolean(optimisticSession), target, prompt.images, prompt.mode,
                    prompt.pageObservation, prompt.promptPreset, { expectedAgent: agent, effort: prompt.effort, ragGuide }, controller.signal);
            }
            if (optimisticSession) sending.creation = request;
            const body = await request;
            if (!ownsRun()) return;
            if (optimisticSession && body.sessionId) {
                if ((activeSends.current.get(body.sessionId)?.runId ?? 0) > runId) return;
                draftSessionKeys.current.set(body.sessionId, optimisticSession.sessionId);
                activeSends.current.set(body.sessionId, run);
                const saved = origin && projectViews.current.get(projectKey(agent, origin));
                if (saved?.sessionId === optimisticSession.sessionId) saved.sessionId = body.sessionId;
            }
            setState((current) => applyPromptSessionResult(current, prompt, optimisticSession, body));
        } catch (error) {
            if (!ownsRun()) return;
            const owner = stateRef.current;
            if (optimisticSession && owner.activeSessionId === ownerId && !owner.sessionRecords[ownerId]?.queuedPrompts.length) {
                // Failed creation returns the active conversation to the unsaved draft.
                draftSessionKeys.current.set(undefined, ownerId);
            }
            if (controller.signal.aborted && !(error instanceof UnknownAcceptance)) {
                if (optimisticSession) setState(current => markPromptFailed(current, optimisticSession, sessionId));
                return;
            }
            setState((current) => markPromptFailed(current, optimisticSession, sessionId));
            const sameSession = owner.activeSessionId === sessionId || owner.activeSessionId === ownerId;
            const sameProject = origin?.name === projectRef.current?.name && origin?.path === projectRef.current?.path;
            if (sameSession && sameProject) composition.flush();
            const emptyDraft = !liveDraft.current.text && !liveDraft.current.guide && !composition.hasPending();
            if (prompt.selection) {
                const unconfirmed = error instanceof UnknownAcceptance;
                const original = unconfirmed ? error.prompt ?? prompt : prompt;
                if (sameProject && sameSession && owner.activeAgentName === prompt.selectionAgent && emptyDraft &&
                    !liveDraft.current.history && !latestImages.current.length) {
                    restore(original, unconfirmed);
                    setImages(original.images);
                } else {
                    setRecovery(all => [...all, { prompt: original, uncertain: unconfirmed }]);
                }
                showError(error);
            } else {
                if (owner.activeSessionId === ownerId) {
                    if (emptyDraft) restore(prompt, false);
                    setImages(current => current.length ? current : prompt.images);
                }
                showError(error);
                await refreshInitialState();
            }
        } finally {
            if (ownsRun()) {
                if (optimisticSession) activeSends.current.delete(ownerId);
                else activeSends.current.set(ownerId, run);
            }
        }
    }, [refreshInitialState, bridge, composition, liveDraft, restore, setDraft, setRecovery]);

    const resumeWorkspaceAnalysis = useCallback(async (): Promise<void> => {
        const current = stateRef.current;
        const sessionId = current.activeSessionId;
        if (!sessionId || current.isDraftSession) return;
        const record = getSessionRecord(current, sessionId);
        if (record.pendingPrompt || !pausedByWorkspace(record.messages)) return;
        await sendPromptNow({ text: t('insightWebAgent:resumeWorkspacePrompt'), images: [] }, false, sessionId);
    }, [sendPromptNow]);

    const imageEdit = (): void => {
        if (liveDraft.current.uncertain) setDraft({ ...liveDraft.current, uncertain: undefined });
    };
    const addImages = (nextImages: ImageAttachment[]): void => {
        if (nextImages.length) imageEdit();
        setImages((current) => [...current, ...nextImages]);
    };

    const removeImage = (id: string): void => {
        imageEdit();
        setImages((current) => current.filter((image) => image.id !== id));
    };

    const clearQueuedPrompts = (): void => {
        setState(clearActiveQueuedPrompts);
    };

    const removeQueuedPrompt = (index: number): void => {
        setState((current) => removeActiveQueuedPrompt(current, index));
    };

    const cancelMessage = async (): Promise<void> => {
        let sessionId = state.activeSessionId;
        const sending = sessionId ? activeSends.current.get(sessionId) : undefined;
        if (sending?.sendId) sending.controller?.abort();
        try {
            if (sending?.creation) {
                setState(clearActiveQueuedPrompts);
                // The provisional ID is local. Cancel capture now; if acceptance won the race,
                // also stop the running prompt once we know its real session ID.
                if (sending.sendId) await cancelPrompt({ sendId: sending.sendId }).catch(showError);
                const result = await sending.creation.catch(error => {
                    if (!sending.sendId) throw error;
                    return undefined;
                });
                if (!result) return;
                sessionId = result.sessionId;
                if (!sessionId || activeSends.current.get(sessionId)?.runId !== sending.runId) return;
            }
            if (sessionId) cancellingRef.current.add(sessionId);
            setState((current) => markPromptCancelled(current, sessionId));
            if (!sessionId) return;
            await cancelPrompt(sending?.sendId ? { sessionId, sendId: sending.sendId } : sessionId);
        } catch (error) {
            showError(error);
            await refreshInitialState();
        } finally {
            if (sessionId && cancellingRef.current.delete(sessionId)) setState(current => ({ ...current }));
        }
    };

    const updateModel = async (model: string): Promise<void> => {
        if (!model || updatingConfig || activePendingPrompt(state)) return;
        const currentModel = getModelConfig(getActiveConfigOptions(state))?.currentValue;
        if (model === currentModel) return;
        const modelLabel = resolveModelLabel(getActiveConfigOptions(state), model, state.agentInfo?.name ?? state.activeAgentName);
        setUpdatingConfig(true);
        try {
            const response = await setSessionModel(model, state.activeSessionId);
            if (response.pendingModel && stateRef.current.activeAgentName === state.activeAgentName && stateRef.current.isDraftSession) {
                showMessage('warning', t('insightWebAgent:modelPending', { model: modelLabel }));
            }
            setState((current) => {
                if (current.activeAgentName !== state.activeAgentName || current.activeSessionId !== state.activeSessionId) return current;
                const notice = createModelSwitchNotice(modelLabel, activeMessages(current));
                if (!current.activeSessionId || current.isDraftSession) {
                    return {
                        ...current,
                        configOptions: response.configOptions ?? current.configOptions,
                        draftEffort: undefined,
                        draftNotices: response.pendingModel ? current.draftNotices : [...current.draftNotices, notice],
                    };
                }
                const record = {
                    ...getSessionRecord(current, current.activeSessionId),
                    configOptions: response.configOptions ?? getActiveConfigOptions(current),
                    notices: [...(getSessionRecord(current, current.activeSessionId).notices ?? []), notice],
                };
                return {
                    ...current,
                    sessionRecords: { ...current.sessionRecords, [current.activeSessionId]: record },
                };
            });
        } catch (error) {
            showError(error);
            await refreshInitialState();
        } finally {
            setUpdatingConfig(false);
        }
    };

    const updateEffort = async (value: string): Promise<void> => {
        const options = getActiveConfigOptions(state);
        const effort = getEffortConfig(options);
        if (updatingConfig || activePendingPrompt(state) || !effort || value === effort.currentValue) return;
        if (!flattenConfigValues(effort.options).some(option => option.value === value)) return;
        const sessionId = state.activeSessionId;
        if (state.isDraftSession || !sessionId) {
            const model = getModelConfig(options)?.currentValue;
            setState(current => ({ ...current, draftEffort: { model, value } }));
            return;
        }
        setUpdatingConfig(true);
        try {
            const response = await setSessionConfigOption(effort.id, value, sessionId);
            setState(current => {
                const record = current.sessionRecords[sessionId];
                if (!record || current.activeAgentName !== state.activeAgentName || !response.configOptions) return current;
                return {
                    ...current,
                    sessionRecords: { ...current.sessionRecords, [sessionId]: { ...record, configOptions: response.configOptions } },
                };
            });
        } catch (error) {
            showError(error);
        } finally {
            setUpdatingConfig(false);
        }
    };

    const updateMode = async (mode: string, sessionId?: string): Promise<void> => {
        const targetSessionId = sessionId ?? state.activeSessionId;
        if (!mode) return;
        if (!targetSessionId) {
            setState((current) => ({
                ...current,
                preferredMode: mode,
                draftMode: mode,
            }));
            return;
        }
        try {
            const agentName = state.activeAgentName;
            const response = await setSessionMode(mode, targetSessionId);
            setState((current) => {
                if (current.activeAgentName !== agentName) return current;
                const record = {
                    ...getSessionRecord(current, targetSessionId),
                    configOptions: response.configOptions ?? getActiveConfigOptions(current),
                };
                return {
                    ...current,
                    preferredMode: mode,
                    draftMode: current.isDraftSession ? mode : current.draftMode,
                    sessionRecords: { ...current.sessionRecords, [targetSessionId]: record },
                };
            });
        } catch (error) {
            showError(error);
            await refreshInitialState();
        }
    };

    const updateAgent = async (name: string): Promise<void> => {
        if (!name || name === state.activeAgentName) return;
        if (activePendingPrompt(state)) {
            showMessage('error', t('agentSwitchBusy', { ns: 'insightWebAgent' }));
            return;
        }
        setState((current) => ({ ...current, switchingAgent: true }));
        try {
            const response = await switchAgent(name);
            setState((current) => ({
                ...current,
                activeSessionId: undefined,
                isDraftSession: false,
                draftMode: undefined,
                preferredMode: undefined,
                draftEffort: undefined,
                draftMessages: [],
                draftPendingPrompt: false,
                draftQueuedPrompts: [],
                draftNotices: [],
                sessions: [],
                sessionRecords: {},
                configOptions: response.configOptions ?? [],
                agentServers: response.agentServers ?? current.agentServers,
                activeAgentName: response.activeAgentName ?? name,
                agentInfo: undefined,
                agentError: undefined,
            }));
            await initializeActiveSession();
        } catch (error) {
            showError(error);
        } finally {
            setState((current) => ({ ...current, switchingAgent: false }));
        }
    };

    const refreshAgents = async (): Promise<void> => {
        if (activePendingPrompt(stateRef.current) || stateRef.current.agentDiscoveryLoading) return;
        const completionCount = discoveryCompletionCountRef.current;
        const startRevision = discoveryStartRevisionRef.current;
        setState((current) => ({ ...current, agentDiscoveryLoading: true }));
        try {
            const result = await requestAgentRefresh();
            if (completionCount === discoveryCompletionCountRef.current) {
                await handleAgentDiscoveryCompleted({ type: 'agent_discovery_completed', runtimeChanged: result.runtimeChanged, discoveryId: result.discoveryId });
            } else if (discoverySyncPromiseRef.current) {
                await discoverySyncPromiseRef.current;
            }
        } catch (error) {
            if (startRevision === discoveryStartRevisionRef.current) {
                setState((current) => ({ ...current, agentDiscoveryLoading: false }));
            }
            showError(error);
        }
    };

    const respondToPermission = useCallback(async (sessionId: string, requestId: string, decision: PermissionDecision): Promise<void> => {
        updateSessionRecord(sessionId, (record) => ({
            ...record,
            messages: record.messages.map((item) => item.permission?.requestId === requestId
                ? { ...item, permission: { ...item.permission, loadingDecision: decision, error: undefined } }
                : item),
        }));
        try {
            await respondPermission(sessionId, requestId, decision);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            updateSessionRecord(sessionId, (record) => ({
                ...record,
                messages: record.messages.map((item) => item.permission?.requestId === requestId
                    ? { ...item, permission: { ...item.permission, loadingDecision: undefined, error: errorMessage } }
                    : item),
            }));
        }
    }, [updateSessionRecord]);

    /** 功能：配置重载后回读会话选项，保留消息及各会话独立的模型、模式选择。 */
    const refreshSessionConfigOptions = async (agentName: string): Promise<void> => {
        const nextState = await refreshInitialState();
        if (nextState.activeAgentName && nextState.activeAgentName !== agentName) return;
        const capabilities = nextState.agentCapabilities ?? stateRef.current.agentCapabilities;
        if (!capabilities?.loadSession && !capabilities?.session?.resume) return;
        const sessionIds = Object.values(stateRef.current.sessionRecords)
            .filter((record) => record.loaded && !record.pendingPrompt)
            .map((record) => record.sessionId);
        // 重新打开同一会话以获取 ACP 权威选项；不替换本地消息，也不将全局默认值复制到会话。
        for (const sessionId of sessionIds) {
            if (stateRef.current.activeAgentName !== agentName) return;
            try {
                const response = await loadSession(sessionId, { refreshConfigOnly: true });
                setState((current) => {
                    const record = current.sessionRecords[sessionId];
                    if (current.activeAgentName !== agentName || !record || !response.configOptions) return current;
                    return {
                        ...current,
                        sessionRecords: {
                            ...current.sessionRecords,
                            [sessionId]: { ...record, configOptions: response.configOptions },
                        },
                    };
                });
            } catch (error) {
                // 单个历史会话失效不能中断其他会话同步，也不能把已持久化的配置报告为保存失败。
                showError(error);
            }
        }
    };

    const applyAgentConfigSnapshot = async (snapshot: AgentConfigSnapshot, { refreshSessionOptions = true } = {}): Promise<void> => {
        let discoveryRevision: number;
        let agents: Awaited<ReturnType<typeof fetchAgents>>;
        do {
            discoveryRevision = discoveryRevisionRef.current;
            agents = await fetchAgents();
        } while (discoveryRevision !== discoveryRevisionRef.current);
        const { effectiveAgentName, changed: agentChanged } = resolveAppliedAgentChange(
            sessionAgentNameRef.current,
            snapshot.activeAgentName,
            agents.activeAgentName,
        );
        const changed = agentChanged || sessionAgentNameRef.current === undefined;
        if (changed) {
            sessionInitializationRevisionRef.current += 1;
        }
        setState((current) => {
            const nextState = {
                ...current,
                activeAgentName: effectiveAgentName,
                agentServers: agents.agentServers ?? current.agentServers,
                agentDiscoveryLoading: discoveryRevision === discoveryRevisionRef.current
                    ? agents.discoveryLoading ?? current.agentDiscoveryLoading : current.agentDiscoveryLoading,
            };
            if (!changed) {
                return nextState;
            }

            return {
                ...nextState,
                activeSessionId: undefined,
                isDraftSession: true,
                draftMode: undefined,
                preferredMode: undefined,
                draftEffort: undefined,
                draftMessages: [],
                draftPendingPrompt: false,
                draftQueuedPrompts: [],
                draftNotices: [],
                sessions: [],
                sessionRecords: {},
            };
        });
        if (!changed) {
            if (refreshSessionOptions) await refreshSessionConfigOptions(effectiveAgentName);
            return;
        }
        setState((current) => ({ ...current, switchingAgent: true }));
        try {
            await initializeActiveSession();
        } finally {
            setState((current) => ({ ...current, switchingAgent: false }));
        }
    };

    useLayoutEffect(() => {
        const previous = projectRef.current;
        projectRef.current = project;
        composition.cancel();
        if (!project || (previous?.name === project.name && previous.path === project.path)) return;
        if (!state.initialized || state.switchingAgent || !initialSessionInitializedRef.current) return;
        const agent = state.activeAgentName;
        const selected = state.sessions.find(item => item.sessionId === state.activeSessionId);
        if (previous && (state.isDraftSession || (selected && matchesProject(selected, previous)))) {
            projectViews.current.set(projectKey(agent, previous), { sessionId: state.activeSessionId, draft: liveDraft.current, images });
        }
        const saved = projectViews.current.get(projectKey(agent, project));
        const candidates = state.sessions.filter(item => matchesProject(item, project));
        const target = saved && !saved.sessionId ? undefined
            : candidates.find(item => item.sessionId === saved?.sessionId) ?? candidates[0];
        if (target) void selectSessionById(target.sessionId);
        else void createDraftSession();
        const next = saved?.draft ?? { text: '', chips: [] };
        editor.replace(bridge.context ? { ...next, ...refreshEvidence(next, bridge.context) } : next);
        setImages(saved?.images ?? []);
    }, [project?.name, project?.path]);

    const value = useMemo<ChatStateValue>(() => ({
        activeProject: project,
        ragStatus: state.ragStatus,
        configOptions: getActiveConfigOptions(state),
        configOptionsLoading: !state.agentError && (state.switchingAgent || state.agentDiscoveryLoading || state.initialized !== true),
        agentServers: state.agentServers,
        activeAgentName: state.activeAgentName,
        agentInfo: state.agentInfo,
        agentError: state.agentError,
        agentCapabilities: state.agentCapabilities,
        availableCommands: state.availableCommands,
        availableSkills: state.availableSkills,
        availableCapabilities: state.availableCapabilities,
        switchingAgent: state.switchingAgent,
        agentDiscoveryLoading: state.agentDiscoveryLoading,
        currentSessionId: state.activeSessionId,
        sessionLoading,
        sessionLoadFailed,
        sessionLoadBlockedReason: activeRecord?.loadBlockedReason,
        preparingMessage: activeRecord?.preparingMessage,
        input,
        composerChips: preview?.chips ?? (history ? [] : draft.chips),
        hasDraftChips: !history && draft.chips.length > 0,
        composition,
        undoSelectionEdit: history ? undefined : editor.undoEdit,
        redoSelectionEdit: history ? undefined : editor.redoEdit,
        canUndoSelection: !history && editor.canUndoSelection,
        canRedoSelection: !history && editor.canRedoSelection,
        checkingAcceptance: Boolean(uncertain && !uncertain.retryReady),
        recoverSelection,
        browsingInputHistory: Boolean(history),
        moveInputHistory,
        images,
        isDraftSession: state.isDraftSession,
        messages,
        notices: activeNotices(state),
        messagesRef,
        scrollToLatestRequest,
        welcomeAnimationRequest,
        pendingPrompt: activePendingPrompt(state),
        contextUsage: activeContextUsage(state),
        queuedCount: activeQueuedCount(state),
        queuedPrompts: activeQueuedPrompts(state),
        sessions: state.sessions,
        createSession: () => createDraftSession(sessionLoadFailed),
        deleteSession: handleDeleteSession,
        exportSession: handleExportSession,
        renameSession: handleRenameSession,
        sendMessage,
        resumeWorkspaceAnalysis,
        cancelMessage,
        selectSession: handleSelectSession,
        setInput,
        welcomeGuide: history || !draft.guide ? undefined : { ...draft.guide, id: draft.promptPreset ?? 'rag' },
        selectWelcomePrompt: editor.setGuide,
        composerRef,
        addImages,
        removeImage,
        clearQueuedPrompts,
        removeQueuedPrompt,
        setModel: updateModel,
        setEffort: updateEffort,
        updatingConfig,
        setMode: updateMode,
        setAgent: updateAgent,
        refreshAgents,
        applyAgentConfigSnapshot,
        respondToPermission,
    }), [images, draft, preview, composition, state, project, scrollToLatestRequest, welcomeAnimationRequest, editor.recovery, updatingConfig]);

    return <ChatStateContext.Provider value={value}>{children}</ChatStateContext.Provider>;
};

export const useChatState = (): ChatStateValue => {
    const context = useContext(ChatStateContext);
    if (!context) {
        throw new Error('useChatState must be used within ChatStateProvider');
    }
    return context;
};

const getSessionRecord = (state: ChatState, sessionId: string): SessionRecord => {
    return state.sessionRecords[sessionId] ?? {
        sessionId,
        messages: [],
        configOptions: state.configOptions,
        loaded: false,
        pendingPrompt: false,
        queuedPrompts: [],
        notices: [],
        status: 'idle',
    };
};

const activeMessages = (state: ChatState): ChatMessage[] => {
    if (state.isDraftSession || !state.activeSessionId) return state.draftMessages;
    return getSessionRecord(state, state.activeSessionId).messages;
};

const activeNotices = (state: ChatState): ConversationNotice[] => {
    if (state.isDraftSession || !state.activeSessionId) return state.draftNotices;
    return getSessionRecord(state, state.activeSessionId).notices ?? EMPTY_NOTICES;
};

export const createModelSwitchNotice = (model: string, messages: ChatMessage[]): ConversationNotice => ({
    id: crypto.randomUUID(),
    type: 'model_switch',
    model,
    afterMessageId: messages.at(-1)?.id,
});

export const resolveModelLabel = (configOptions: ConfigOption[], model: string, agentName?: string): string => {
    const options = flattenConfigValues(getModelConfig(configOptions)?.options ?? []);
    const option = modelDisplayOptions(options, agentName).find((item) => item.value === model);
    return option?.name || model;
};

const activePendingPrompt = (state: ChatState): boolean => {
    if (state.isDraftSession || !state.activeSessionId) return state.draftPendingPrompt;
    return getSessionRecord(state, state.activeSessionId).pendingPrompt;
};

const activeContextUsage = (state: ChatState): ContextUsage | undefined => {
    if (state.isDraftSession || !state.activeSessionId) return undefined;
    return state.sessionRecords[state.activeSessionId]?.contextUsage;
};

const activeDraftEffort = (state: ChatState): QueuedPrompt['effort'] => {
    const selection = state.draftEffort;
    if (!selection || selection.model !== getModelConfig(state.configOptions)?.currentValue) return undefined;
    const levels = getEffortConfig(state.configOptions)?.options ?? [];
    return flattenConfigValues(levels).some(level => level.value === selection.value) ? selection : undefined;
};

const getActiveConfigOptions = (state: ChatState): ConfigOption[] => {
    if (state.isDraftSession || !state.activeSessionId) {
        const options = state.draftMode
            ? updateConfigCurrentValue(state.configOptions, getModeConfig(state.configOptions)?.id, state.draftMode)
            : state.configOptions;
        const selection = activeDraftEffort(state);
        return selection ? updateConfigCurrentValue(options, getEffortConfig(options)?.id, selection.value) : options;
    }
    return getSessionRecord(state, state.activeSessionId).configOptions ?? state.configOptions;
};

const updateConfigCurrentValue = (configOptions: ConfigOption[], configId: string | undefined, value: string): ConfigOption[] => {
    if (!configId) return configOptions;
    return configOptions.map((option) => option.id === configId ? { ...option, currentValue: value } : option);
};

const activateSession = (state: ChatState, sessionId: string): ChatState => {
    const active = { ...state, activeSessionId: sessionId, isDraftSession: false, draftEffort: undefined };
    const record = getSessionRecord(state, sessionId);
    if (record.loaded) return active;
    const sessionRecords = { ...state.sessionRecords, [sessionId]: { ...record, status: 'loading' as const, loadBlockedReason: undefined } };
    return { ...active, sessionRecords, sessions: mergeSessionStatuses(state.sessions, sessionRecords) };
};

const cacheLoadedSession = (
    state: ChatState,
    sessionId: string,
    response: Awaited<ReturnType<typeof loadSession>>,
): ChatState => {
    const record: SessionRecord = {
        ...getSessionRecord(state, sessionId),
        messages: response.messages ?? [],
        configOptions: response.configOptions ?? state.configOptions,
        pendingPrompt: Boolean(response.pendingPrompt),
        queuedPrompts: getSessionRecord(state, sessionId).queuedPrompts,
        loaded: true,
        loadBlockedReason: undefined,
        status: response.pendingPrompt ? 'working' : 'idle',
    };
    const sessionRecords = { ...state.sessionRecords, [sessionId]: record };
    return {
        ...state,
        sessionRecords,
        sessions: mergeSessionStatuses(state.sessions.map(session => session.sessionId === sessionId && !session.title && response.title
            ? { ...session, title: response.title } : session), sessionRecords),
    };
};

const activeQueuedCount = (state: ChatState): number => {
    if (state.isDraftSession || !state.activeSessionId) return state.draftQueuedPrompts.length;
    return getSessionRecord(state, state.activeSessionId).queuedPrompts.length;
};

const activeQueuedPrompts = (state: ChatState): QueuedPrompt[] => {
    if (state.isDraftSession || !state.activeSessionId) return state.draftQueuedPrompts;
    return getSessionRecord(state, state.activeSessionId).queuedPrompts;
};

const clearActiveQueuedPrompts = (state: ChatState): ChatState => {
    if (state.isDraftSession || !state.activeSessionId) return { ...state, draftQueuedPrompts: [] };
    const record = getSessionRecord(state, state.activeSessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [state.activeSessionId]: { ...record, queuedPrompts: [] },
    };
    return { ...state, sessionRecords, sessions: mergeSessionStatuses(state.sessions, sessionRecords) };
};

const removeActiveQueuedPrompt = (state: ChatState, index: number): ChatState => {
    if (state.isDraftSession || !state.activeSessionId) {
        return { ...state, draftQueuedPrompts: state.draftQueuedPrompts.filter((_, promptIndex) => promptIndex !== index) };
    }
    const record = getSessionRecord(state, state.activeSessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [state.activeSessionId]: {
            ...record,
            queuedPrompts: record.queuedPrompts.filter((_, promptIndex) => promptIndex !== index),
        },
    };
    return { ...state, sessionRecords, sessions: mergeSessionStatuses(state.sessions, sessionRecords) };
};

const getNextQueuedPrompt = (state: ChatState, inFlight: Set<string>): { prompt: QueuedPrompt; isDraftSession: boolean; sessionId?: string } | undefined => {
    if (!inFlight.has('draft') && !state.draftPendingPrompt && state.draftQueuedPrompts.length) {
        return { prompt: state.draftQueuedPrompts[0], isDraftSession: true };
    }

    for (const record of Object.values(state.sessionRecords)) {
        if (!inFlight.has(record.sessionId) && !record.pendingPrompt && record.queuedPrompts.length && !pausedByWorkspace(record.messages)) {
            return { prompt: record.queuedPrompts[0], isDraftSession: false, sessionId: record.sessionId };
        }
    }
    return undefined;
};

const pausedByWorkspace = (messages: ChatMessage[]): boolean =>
    messages.findLast((message) => !message.permission)?.completionStatus === 'workspace_interference';

const dequeuePrompt = (
    state: ChatState,
    prompt: { isDraftSession: boolean; sessionId?: string },
): ChatState => {
    if (prompt.isDraftSession) {
        return { ...state, draftQueuedPrompts: state.draftQueuedPrompts.slice(1) };
    }
    if (!prompt.sessionId) return state;
    const record = getSessionRecord(state, prompt.sessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [prompt.sessionId]: { ...record, queuedPrompts: record.queuedPrompts.slice(1) },
    };
    return {
        ...state,
        sessionRecords,
        sessions: mergeSessionStatuses(state.sessions, sessionRecords),
    };
};

const appendContentBlock = (content: MessageContentBlock[], block: MessageContentBlock): MessageContentBlock[] => (
    content.some((item) => item.id === block.id) ? content : [...content, block]
);

const appendContentDelta = (
    content: MessageContentBlock[],
    event: Extract<ServerEvent, { type: 'message_content_delta' }>,
): MessageContentBlock[] => content.map((block) => block.id === event.blockId && (block.type === 'text' || block.type === 'thinking')
    ? { ...block, text: `${block.text}${event.delta}` }
    : block);

const updateToolContent = (content: MessageContentBlock[], toolCall: Extract<MessageContentBlock, { type: 'tool' }>['toolCall']): MessageContentBlock[] => {
    const index = content.findIndex((block) => block.type === 'tool' && block.toolCall.toolCallId === toolCall.toolCallId);
    if (index < 0) return [...content, { id: toolCall.toolCallId, type: 'tool', toolCall }];
    return content.map((block, blockIndex) => blockIndex === index && block.type === 'tool'
        ? { ...block, toolCall: { ...block.toolCall, ...toolCall } }
        : block);
};

const finishThinkingOnAnswer = (message: ChatMessage): ChatMessage => {
    if (message.role !== 'assistant') return message;
    const now = Date.now();
    const content = message.content.map((block) => block.type === 'text' && block.text.trim() && block.startedAt === undefined
        ? { ...block, startedAt: now } : block);
    if (message.startedAt === undefined || message.durationMs !== undefined || !content.some((block) => block.type === 'text' && block.text.trim())) {
        return { ...message, content };
    }
    // Preserve first-output latency without treating it as completion of the agent turn.
    return { ...message, content, durationMs: Math.max(0, now - message.startedAt) };
};

const markLastAssistantStarted = (messages: ChatMessage[]): ChatMessage[] => updateLastAssistant(messages, (message) => finishThinkingOnAnswer(
    message.startedAt === undefined ? { ...message, startedAt: Date.now() } : message
));

const markLastAssistantComplete = (messages: ChatMessage[], completionStatus?: ChatMessage['completionStatus'], completedAt = Date.now()): ChatMessage[] => updateLastAssistant(messages, (message) => message.completedAt != null || message.completionStatus
    ? message
    : ({
        ...message,
        pending: false,
        activity: undefined,
        completionStatus: completionStatus ?? message.completionStatus ?? 'completed',
        completedAt: message.completedAt ?? completedAt,
        durationMs: message.durationMs ?? (message.startedAt === undefined ? undefined : Date.now() - message.startedAt),
    }));

const updateLastAssistant = (messages: ChatMessage[], update: (message: ChatMessage) => ChatMessage): ChatMessage[] => {
    const index = messages.reduce((last, message, current) => message.role === 'assistant' && !message.permission ? current : last, -1);
    return index < 0 ? messages : messages.map((message, messageIndex) => messageIndex === index ? update(message) : message);
};

const mergeSessionStatuses = (sessions: SessionItem[], records: Record<string, SessionRecord>): SessionItem[] => {
    return sessions.map((session) => {
        const record = records[session.sessionId];
        if (!record) return session;
        return {
            ...session,
            pendingPrompt: record.pendingPrompt,
            status: record.status,
        };
    });
};

const createOptimisticSession = (prompt: QueuedPrompt, sessionId: string, project?: ActiveProject): SessionItem => {
    return {
        sessionId,
        projectName: project?.name,
        projectPath: project?.path,
        title: getPromptTitle(prompt),
        updatedAt: 'Creating...',
        isPending: true,
        pendingPrompt: true,
        status: 'working',
    };
};

const applyPromptSessionResult = (
    state: ChatState,
    prompt: QueuedPrompt,
    optimisticSession: SessionItem | undefined,
    { sessionId, projectName, projectPath }: Awaited<ReturnType<typeof sendPrompt>>,
): ChatState => {
    if (!sessionId) return state;

    const provisionalRecord = optimisticSession ? state.sessionRecords[optimisticSession.sessionId] : undefined;
    if (optimisticSession && !provisionalRecord) return state;

    const existingRecord = getSessionRecord(state, sessionId);
    // A fast reply can finish through SSE before the HTTP acknowledgement arrives.
    const alreadyFinished = existingRecord.status === 'completed' || existingRecord.status === 'error';
    const { [optimisticSession?.sessionId ?? '']: _provisionalRecord, ...retainedRecords } = state.sessionRecords;
    const sessionRecords = {
        ...retainedRecords,
        [sessionId]: {
            ...existingRecord,
            loaded: true,
            pendingPrompt: !alreadyFinished,
            preparingMessage: provisionalRecord && !alreadyFinished && !existingRecord.messages.length
                ? provisionalRecord.preparingMessage : existingRecord.preparingMessage,
            status: alreadyFinished ? existingRecord.status : 'working' as SessionStatus,
            configOptions: state.sessionRecords[sessionId]?.configOptions ?? provisionalRecord?.configOptions ?? existingRecord.configOptions,
            queuedPrompts: [...(provisionalRecord?.queuedPrompts ?? []), ...existingRecord.queuedPrompts],
            notices: [...(provisionalRecord?.notices ?? []), ...(existingRecord.notices ?? [])],
        },
    };

    const sessions = ensureCreatedSession(state.sessions, optimisticSession, sessionId, getPromptTitle(prompt));
    // Only consume the effort of the acknowledged draft. A failed send must keep it for retry.
    const acceptedDraft = optimisticSession && state.activeSessionId === optimisticSession.sessionId;
    return {
        ...state,
        activeSessionId: acceptedDraft ? sessionId : state.activeSessionId,
        draftEffort: acceptedDraft ? undefined : state.draftEffort,
        sessionRecords,
        sessions: mergeSessionStatuses(sessions, sessionRecords).map(session =>
            session.sessionId === sessionId && projectName ? { ...session, projectName, projectPath } : session),
    };
};

const markPromptStarted = (
    state: ChatState,
    sessionId: string | undefined,
    optimisticSession: SessionItem | undefined,
    preparingMessage: ChatMessage,
): ChatState => {
    if (optimisticSession && optimisticSession.sessionId !== sessionId) {
        const provisionalId = optimisticSession.sessionId;
        // Give each initial request its own state before the HTTP acknowledgement arrives.
        return {
            ...state,
            activeSessionId: provisionalId,
            isDraftSession: false,
            draftMessages: [],
            draftPendingPrompt: false,
            draftQueuedPrompts: [],
            draftNotices: [],
            sessionRecords: {
                ...state.sessionRecords,
                [provisionalId]: {
                    ...getSessionRecord(state, provisionalId),
                    messages: state.draftMessages,
                    preparingMessage,
                    configOptions: getActiveConfigOptions(state),
                    notices: state.draftNotices,
                    queuedPrompts: state.draftQueuedPrompts,
                    loaded: true,
                    pendingPrompt: true,
                    status: 'working',
                },
            },
            sessions: [optimisticSession, ...state.sessions],
        };
    }
    if (!sessionId) return state;

    const record = getSessionRecord(state, sessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [sessionId]: {
            ...record,
            pendingPrompt: true,
            preparingMessage,
            loaded: true,
            status: 'working' as SessionStatus,
        },
    };
    return {
        ...state,
        sessionRecords,
        sessions: mergeSessionStatuses(state.sessions, sessionRecords),
    };
};

const markPromptFailed = (
    state: ChatState,
    optimisticSession: SessionItem | undefined,
    sessionId: string | undefined,
): ChatState => {
    if (optimisticSession) {
        const provisionalId = optimisticSession.sessionId;
        const record = state.sessionRecords[provisionalId];
        // Keep the provisional conversation so its remaining queue can retry independently.
        if (record?.queuedPrompts.length) return markPromptFailed(state, undefined, provisionalId);
        const { [provisionalId]: _removed, ...sessionRecords } = state.sessionRecords;
        const isActive = state.activeSessionId === provisionalId;
        return {
            ...state,
            ...(isActive
                ? {
                    activeSessionId: undefined,
                    isDraftSession: true,
                    draftPendingPrompt: false,
                    draftMessages: record?.messages ?? [],
                    draftNotices: record?.notices ?? [],
                }
                : {}),
            sessionRecords,
            sessions: state.sessions.filter((session) => session.sessionId !== provisionalId),
        };
    }
    if (!sessionId) return state;

    const record = getSessionRecord(state, sessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [sessionId]: {
            ...record,
            messages: pausedByWorkspace(record.messages) ? record.messages : markLastAssistantComplete(record.messages, 'failed'),
            preparingMessage: undefined,
            pendingPrompt: false,
            status: 'error' as SessionStatus,
        },
    };
    return {
        ...state,
        sessionRecords,
        sessions: mergeSessionStatuses(state.sessions, sessionRecords),
    };
};

const markPromptCancelled = (state: ChatState, sessionId: string | undefined): ChatState => {
    if (!sessionId) {
        return {
            ...state,
            draftPendingPrompt: false,
            draftQueuedPrompts: [],
        };
    }

    const record = getSessionRecord(state, sessionId);
    const sessionRecords = {
        ...state.sessionRecords,
        [sessionId]: {
            ...record,
            messages: markLastAssistantComplete(record.messages, 'cancelled'),
            preparingMessage: undefined,
            pendingPrompt: false,
            queuedPrompts: [],
            status: 'idle' as SessionStatus,
        },
    };
    return {
        ...state,
        sessionRecords,
        sessions: mergeSessionStatuses(state.sessions, sessionRecords),
    };
};

const ensureCreatedSession = (
    sessions: SessionItem[],
    optimisticSession: SessionItem | undefined,
    sessionId: string,
    title: string,
): SessionItem[] => {
    const withoutPendingSession = optimisticSession
        ? sessions.filter((session) => session.sessionId !== optimisticSession.sessionId)
        : sessions;
    if (withoutPendingSession.some((session) => session.sessionId === sessionId)) return withoutPendingSession;
    return [{ sessionId, title: title.slice(0, 80), updatedAt: 'Just now', pendingPrompt: true, status: 'working' }, ...withoutPendingSession];
};

const getPromptTitle = (prompt: QueuedPrompt): string => {
    const text = prompt.text.trim();
    if (text) return text.slice(0, 80);
    return prompt.images.length === 1 ? 'Image' : `${prompt.images.length} images`;
};

const getOptimisticDeleteState = (state: ChatState, deletedSession: SessionItem, nextSession?: SessionItem): ChatState => {
    const sessions = state.sessions.filter((session) => session.sessionId !== deletedSession.sessionId);
    const { [deletedSession.sessionId]: _deletedRecord, ...sessionRecords } = state.sessionRecords;
    if (state.activeSessionId !== deletedSession.sessionId) return { ...state, sessions, sessionRecords };

    if (!nextSession) {
        return {
            ...state,
            activeSessionId: undefined,
            isDraftSession: true,
            draftEffort: undefined,
            draftMessages: [],
            draftPendingPrompt: false,
            draftNotices: [],
            sessions,
            sessionRecords,
        };
    }

    return activateSession({ ...state, sessions, sessionRecords }, nextSession.sessionId);
};

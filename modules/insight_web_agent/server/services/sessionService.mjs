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
import { assertSessionOwner } from "../capability-center/sessionIntegration.mjs";
import { requestNewSession } from "./sessionManager.mjs";
import { publicState } from "../state/runtimeState.mjs";
import { supportsSessionDelete, supportsSessionList, supportsSessionLoad, supportsSessionResume, supportsSetConfigOption } from "./capabilityService.mjs";
import { findModelConfig, flattenConfigValues, getEffortConfig, getModelConfig, normalizeModelValue, setConfigOptions } from "./configOptionService.mjs";
import { errorCause, errorResult } from "./errorResult.mjs";
import { buildSessionExport, writeSessionExport } from "./sessionExport.mjs";
import { validSessionTitle } from "./sessionTitleStore.mjs";
import { filterHistoryMessages, hasAgentTitle, isContextTitle } from "./historyContentFilter.mjs";
import { setLocalTitle } from "./messageService.mjs";

export const createSessionService = ({ acpClient, config, eventBus, state, sessionManager, capabilitySessionIntegration, permissionService, titleStore, citationService, projectStore, actionStore, analysis, traceArchive }) => {
    let mutationQueue = Promise.resolve();
    const configSessionIds = new Set();
    const retainedPreviews = new WeakMap();

    const getAgentCwd = () => config.cwd;
    const sessionTitle = (sessionId, fallback) => {
        const custom = titleStore?.resolve(state.activeAgentName, sessionId);
        if (custom !== undefined) state.customTitles.set(sessionId, custom);
        return custom ?? state.localTitles.get(sessionId) ?? (hasAgentTitle(fallback, sessionId)
            ? fallback : titleStore?.resolve(state.activeAgentName, sessionId, fallback ?? ""));
    };
    const cacheQuestionTitle = (sessionId, text) => {
        const title = text?.replace(/\s+/gu, " ").trim().slice(0, 80);
        if (!title || isContextTitle(title)) return;
        // Persist the first visible question so the next list can render before replay.
        if (titleStore?.set && state.activeAgentName && !state.customTitles.has(sessionId)) {
            void titleStore.set(state.activeAgentName, sessionId, title, { generated: true })
                .catch(() => console.warn("Could not cache session title"));
        }
    };
    const manager = sessionManager ?? {
        async startSession({ activeContext, validateOwner }) {
            const session = await requestNewSession(acpClient, getAgentCwd(), capabilitySessionIntegration, validateOwner);
            assertSessionOwner(validateOwner);
            const context = getOrCreateSessionContext(session.sessionId);
            context.profileId = activeContext?.profileId;
            context.view = activeContext?.activeModule;
            context.agentId = acpClient.agentId ?? state.activeAgentName;
            context.runtime = acpClient.runtime ?? context.runtime;
            context.configOptions = session?.configOptions ?? session?.config_options ?? [];
            return context;
        },
        async endSession(sessionId) {
            await acpClient.request("session/delete", { sessionId });
            state.localTitles.delete(sessionId);
            state.sessionContexts.delete(sessionId);
            return { ok: true };
        },
    };

    const broadcastState = () => {
        eventBus.broadcast({ type: "state", state: publicState(state) });
    };

    const enqueueMutation = async (operation) => {
        const previousMutation = mutationQueue;
        let releaseMutation;
        mutationQueue = new Promise((resolve) => {
            releaseMutation = resolve;
        });
        try {
            try {
                await previousMutation;
            } catch {
                // A failed mutation must not prevent later queued mutations.
            }
            return await operation();
        } finally {
            releaseMutation();
        }
    };

    const listIncludingArchived = async (owner, contexts) => {
        const ids = new Set();
        const cursors = new Set();
        let cursor;
        while (cursors.size < 1000) {
            if (state.runtimeReloading || state.activeAgentName !== owner || state.sessionContexts !== contexts) return;
            const page = await acpClient.request("session/list", { archived: "include", ...(cursor ? { cursor } : {}) });
            if (!Array.isArray(page?.sessions) || state.sessionContexts !== contexts || state.activeAgentName !== owner) return;
            for (const session of page.sessions) {
                if (typeof session?.sessionId !== "string" || !session.sessionId.trim()) return;
                ids.add(session.sessionId);
            }
            cursor = page.nextCursor;
            if (cursor == null) return ids;
            if (typeof cursor !== "string" || !cursor.trim() || cursors.has(cursor)) return;
            cursors.add(cursor);
        }
    };

    const listSessions = async () => {
        if (!supportsSessionList(state)) {
            // If the agent doesn't support session list (like dcode),
            // just return the locally generated sessions
            state.sessions = localSessions();
            console.log(`Session list uses local sessions: count=${state.sessions.length}`);
            return state.sessions;
        }

        console.log(`Listing remote sessions: cwd=${getAgentCwd()}`);
        const listingOwner = state.activeAgentName;
        const listingContexts = state.sessionContexts;
        const response = await acpClient.request("session/list", { cwd: getAgentCwd() });
        // A late list from a previous runtime must not authorize rename under the new owner.
        if (state.activeAgentName !== listingOwner || state.sessionContexts !== listingContexts) return state.sessions;
        const remoteSessions = (response.sessions ?? []).filter((session) => !configSessionIds.has(session.sessionId));
        const remoteIds = new Set(remoteSessions.map((session) => session.sessionId));
        if (listingOwner && state.agentCapabilities.session.archive && Array.isArray(response.sessions)) {
            try {
                await actionStore?.reconcile(listingOwner, remoteIds, () => listIncludingArchived(listingOwner, listingContexts));
            } catch {
                console.warn("Skipped session action cleanup after incomplete reconciliation");
            }
            if (state.activeAgentName !== listingOwner || state.sessionContexts !== listingContexts) return state.sessions;
        }
        state.sessions = [
            ...remoteSessions.map((session) => ({
                ...session,
                title: sessionTitle(session.sessionId, session.title),
                ...projectStore?.describe(listingOwner, session.sessionId),
                pendingPrompt: state.sessionContexts.get(session.sessionId)?.pendingPrompt ?? false,
            })),
            ...localSessions().filter((session) => !remoteIds.has(session.sessionId)),
        ];
        console.log(`Session list completed: remote=${remoteSessions.length}, total=${state.sessions.length}`);
        return state.sessions;
    };

    const refreshSessions = async () => {
        try {
            await listSessions();
        } catch (error) {
            console.error(`Failed to list sessions: ${error.message}`);
        }
    };

    // A draft has no session yet. Ask the adapter for model-specific levels without sending a prompt.
    const previewOptions = async (targetAdapter, preferred, { initial = false } = {}) => {
        const owner = state.sessionContexts;
        // Adapters without session/delete reuse the initial probe instead of leaking a session per switch.
        let session = retainedPreviews.get(owner);
        if (!session) {
            try {
                session = await targetAdapter.request("session/new", {
                    cwd: getAgentCwd(), additionalDirectories: [], mcpServers: [],
                });
            } catch (error) {
                if (initial) throw error;
                return undefined;
            }
        }
        if (owner !== state.sessionContexts) throw new Error("Agent changed during configuration preview");
        const sessionId = session?.sessionId;
        if (sessionId) configSessionIds.add(sessionId);
        let options = session?.configOptions ?? session?.config_options ?? [];
        try {
            const model = findModelConfig(options);
            if (!model || !sessionId) return initial ? options : undefined;
            const value = normalizeModelValue(model, preferred);
            if (!value || model.currentValue === value) return options;
            if (state.activeAgentName === "msinsight-native") {
                return options.map(option => option === model ? { ...option, currentValue: value } : option);
            }
            try {
                const response = await targetAdapter.request("session/set_config_option", { sessionId, configId: model.id, value });
                const updated = response?.configOptions ?? response?.config_options ?? [];
                // An explicit reply must confirm the requested model. Never manufacture an acknowledgement.
                if (findModelConfig(updated)) options = updated;
                return initial ? options : updated;
            } catch (error) {
                if (initial) return options;
                if (error.code === -32601 || /method[ _]not[ _]found|timed out|timeout/i.test(error.message)) return undefined;
                throw error;
            }
        } finally {
            if (sessionId && owner === state.sessionContexts) {
                if (supportsSessionDelete(state)) {
                    await targetAdapter.request("session/delete", { sessionId }).catch(() => console.warn("Config session cleanup failed"));
                } else if (findModelConfig(options)) {
                    retainedPreviews.set(owner, { sessionId, configOptions: options });
                }
            }
        }
    };

    const loadConfigOptions = async ({ targetAdapter = acpClient, broadcast = true } = {}) => {
        if (state.configOptions.length) return state.configOptions;

        try {
            console.log("Loading config options with temporary session");
            const owner = state.sessionContexts;
            const options = await previewOptions(targetAdapter, state.preferredModel ?? config.defaultModel, { initial: true });
            if (owner !== state.sessionContexts) return state.configOptions;
            state.configOptions = options;
            if (broadcast) setConfigOptions({ eventBus, state }, state.configOptions, null);
        } catch (error) {
            console.warn(`Failed to load config options: ${error.message}`);
        }

        return state.configOptions;
    };

    const createSessionContext = async ({ messages, agentId, mode, view, profileId, grants, activeContext, validateOwner }) => {
        console.log(`Creating ACP session: cwd=${getAgentCwd()}, initialMessages=${messages.length}`);
        const context = await manager.startSession({ agentId, mode, view, profileId, grants, activeContext, validateOwner });
        assertSessionOwner(validateOwner);
        const sessionContext = getOrCreateSessionContext(context.sessionId);
        sessionContext.messages = messages;
        setConfigOptions({ eventBus, state }, sessionContext.configOptions, context.sessionId);
        await applyPreferredModel(context.sessionId);
        console.log(`ACP session created: sessionId=${context.sessionId}, configOptions=${sessionContext.configOptions.length}`);
        return context.sessionId;
    };

    const createEmptySession = async () => {
        try {
            const sessionId = await createSessionContext({ messages: [] });
            await refreshSessions();
            broadcastState();
            return {
                ok: true,
                sessionId,
                messages: [],
                pendingPrompt: false,
                configOptions: state.sessionContexts.get(sessionId)?.configOptions ?? [],
            };
        } catch (error) {
            if (error.modelFailure) return error.modelFailure;
            const cause = errorCause(error);
            console.error(`Create empty session failed: ${cause}`);
            return errorResult(
                "session_create_failed",
                "The selected Agent could not create a new session",
                502,
                { cause },
            );
        }
    };

    const loadSessionById = async (sessionId, { refreshConfigOnly = false } = {}) => {
        const targetSessionId = String(sessionId ?? "").trim();
        if (!targetSessionId) {
            console.warn("Load session rejected: sessionId is required");
            return errorResult("session_id_required", "sessionId is required to load a session", 400);
        }
        if (state.runtimeReloading) {
            return errorResult("agent_busy", "Wait for the Agent runtime operation to finish before loading history", 409);
        }
        if (!supportsSessionLoad(state) && !supportsSessionResume(state)) {
            return errorResult(
                "session_load_unsupported",
                "The selected Agent does not support loading existing sessions",
                409,
            );
        }

        console.log(`Loading session context: sessionId=${targetSessionId}`);
        const owner = state.activeAgentName;
        const hadExistingContext = state.sessionContexts.has(targetSessionId);
        const context = getOrCreateSessionContext(targetSessionId);
        if (context.collectingHistory || context.pendingPrompt) {
            return errorResult("session_busy", "Session history cannot be loaded while another operation is running", 409);
        }
        const previousMessages = refreshConfigOnly ? context.messages : undefined;
        context.messages = [];
        context.replayingHistory = true;
        context.collectingHistory = true;
        // 配置回读仍恢复 Agent 的会话历史，但不向任意浏览器重播为新消息。
        context.refreshingConfigOnly = refreshConfigOnly;
        state.sessionContexts.set(targetSessionId, context);

        let response;
        try {
            response = await openExistingSession(targetSessionId);
            context.messages = filterHistoryMessages(context.messages, [config.memoryTuningPrompt, config.slowCardAnalysisPrompt]);
            if (analysis) context.messages = analysis.store.hydrateMessages(state.activeAgentName, targetSessionId, context.messages);
            if (citationService) {
                // Citations are display metadata. A read failure must not bubble into this try,
                // whose catch rolls back the history replay.
                await Promise.all(context.messages.map((message) => citationService.restoreMessage(targetSessionId, message, { broadcast: false })
                    .catch((error) => console.warn(`Citation receipt restore failed: ${error?.code ?? "read_failed"}`))));
            }
        } catch (error) {
            const cause = errorCause(error);
            // A failed options refresh must not erase the history used by single-session export.
            context.messages = previousMessages ?? [];
            // 失败的 load 不能留下空消息的桩上下文，否则后续导出会静默产出空文档。
            const current = state.sessionContexts.get(targetSessionId) === context && state.activeAgentName === owner;
            if (current && !hadExistingContext) state.sessionContexts.delete(targetSessionId);
            const missing = error?.missingSessionId === targetSessionId;
            if (missing && owner && current && !refreshConfigOnly && !state.runtimeReloading) {
                actionStore?.remove(owner, targetSessionId);
            }
            console.error(`Load session failed: sessionId=${targetSessionId}, error=${cause}`);
            if (missing || /not found|unknown session/i.test(cause)) {
                return errorResult(
                    "session_not_found",
                    `Session '${targetSessionId}' was not found by the selected Agent`,
                    404,
                );
            }
            return errorResult(
                "session_load_failed",
                `Session '${targetSessionId}' could not be loaded from the selected Agent`,
                502,
                { cause },
            );
        } finally {
            context.replayingHistory = false;
            context.collectingHistory = false;
            context.refreshingConfigOnly = false;
        }
        const configOptions = response?.configOptions ?? [];
        const listed = state.sessions.find(session => session.sessionId === targetSessionId);
        let recoveredTitle;
        if (listed && !listed.title && state.activeAgentName === owner && state.sessionContexts.get(targetSessionId) === context) {
            const question = context.messages.find(message => message.role === "user");
            const text = question?.content.filter(block => block.type === "text").map(block => block.text).join("");
            if (text && !isContextTitle(text)) {
                setLocalTitle(state, targetSessionId, text.replace(/\s+/gu, " "));
                recoveredTitle = state.localTitles.get(targetSessionId);
                cacheQuestionTitle(targetSessionId, recoveredTitle);
            }
        }
        setConfigOptions({ eventBus, state }, configOptions, targetSessionId);
        console.log(`Session loaded: sessionId=${targetSessionId}, messages=${context.messages.length}, configOptions=${configOptions.length}`);

        return {
            ok: true,
            sessionId: targetSessionId,
            ...(recoveredTitle && { title: recoveredTitle }),
            messages: context.messages,
            pendingPrompt: context.pendingPrompt,
            configOptions,
        };
    };

    const getOrCreateSessionContext = (sessionId) => {
        const context = state.sessionContexts.get(sessionId) ?? {
            sessionId,
            agentId: undefined,
            runtime: "stdio",
            mode: "free_chat",
            view: undefined,
            profileId: undefined,
            grants: new Set(),
            messages: [],
            pendingPrompt: false,
            configOptions: [],
            replayingHistory: false,
            createdAt: Date.now(),        };
        state.sessionContexts.set(sessionId, context);
        return context;
    };

    const exportSessionById = async (sessionId, { persist = false } = {}) => {
        const targetSessionId = String(sessionId ?? "").trim();
        if (!targetSessionId) {
            console.warn("Export session rejected: sessionId is required");
            return errorResult("session_id_required", "sessionId is required to export a session", 400);
        }

        const existing = state.sessionContexts.get(targetSessionId);
        if (existing?.collectingHistory) {
            return errorResult("session_busy", "The session cannot be exported while its history is loading", 409);
        }
        let messages;
        if (existing) {
            // 内存中已有该会话上下文（含新建空会话）时直接导出，不再 load，避免切换当前对话或对不支持 load 的 Agent 报错。
            messages = existing.messages;
        } else {
            const loaded = await loadSessionById(targetSessionId);
            if (loaded.error) return loaded;
            messages = loaded.messages;
        }

        const listed = (state.sessions ?? []).find((session) => session.sessionId === targetSessionId);
        const document = buildSessionExport({
            sessionId: targetSessionId,
            title: sessionTitle(targetSessionId, listed?.title ?? existing?.title),
            updatedAt: listed?.updatedAt,
            messages,
            agent: state.agentInfo,
        });
        if (!persist) {
            console.log(`Session exported: sessionId=${targetSessionId}, messages=${document.messages.length}, filename=${document.filename}`);
            return { ok: true, ...document };
        }

        let savedPath;
        try {
            savedPath = await writeSessionExport(document, config.sessionExportDir);
            console.log(`Session exported: sessionId=${targetSessionId}, messages=${document.messages.length}, filename=${document.filename}, savedPath=${savedPath}`);
        } catch (error) {
            console.warn(`Session export file write failed: sessionId=${targetSessionId}, error=${error.message}`);
        }
        return { ok: true, ...document, savedPath };
    };

    const renameSessionById = (sessionId, title, agentId) => enqueueMutation(async () => {
        if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 2048) {
            return errorResult("session_id_required", "A sessionId is required", 400);
        }
        if (!validSessionTitle(title)) {
            return errorResult("invalid_session_title", "A title must contain 1–200 characters without control characters", 400);
        }
        // Bind to the owner visible when the editor opened, not whichever Agent is active later.
        if (typeof agentId !== "string" || !agentId.trim()) return errorResult("agent_id_required", "An Agent identifier is required", 400);
        if (agentId !== state.activeAgentName) return errorResult("session_owner_changed", "The active Agent changed; reopen the title editor", 409);
        const listed = state.sessions.find((session) => session.sessionId === sessionId);
        const context = state.sessionContexts.get(sessionId);
        if (!listed && context?.agentId !== agentId) return errorResult("session_not_found", "The session is not available", 404);
        if (!titleStore) return errorResult("session_rename_unavailable", "Session title storage is unavailable", 503);
        try {
            const savedTitle = await titleStore.set(agentId, sessionId, title);
            if (state.activeAgentName === agentId) {
                state.customTitles.set(sessionId, savedTitle);
                state.localTitles.set(sessionId, savedTitle);
                state.sessions = state.sessions.map((session) => session.sessionId === sessionId ? { ...session, title: savedTitle } : session);
            }
            // Renaming is metadata-only: no ACP load/new/prompt or conversation switch.
            return { ok: true, agentId, sessionId, title: savedTitle };
        } catch {
            return errorResult("session_rename_failed", "The session title could not be saved", 500);
        }
    });

    const deleteSessionById = async (sessionId) => {
        return enqueueMutation(async () => {
            const targetSessionId = String(sessionId ?? "").trim();
            if (!targetSessionId) {
                console.warn("Delete session rejected: sessionId is required");
                return errorResult("session_id_required", "sessionId is required to delete a session", 400);
            }
            const targetContext = state.sessionContexts.get(targetSessionId);
            if (targetContext?.pendingPrompt) {
                console.warn(`Delete session rejected: pending prompt, sessionId=${targetSessionId}`);
                return errorResult(
                    "session_busy",
                    "The session cannot be deleted while a message is being processed",
                    409,
                    { sessionId: targetSessionId },
                );
            }
            if (!supportsSessionDelete(state)) {
                console.warn("Delete session rejected: unsupported by agent");
                return errorResult(
                    "session_delete_unsupported",
                    "The selected Agent does not support deleting sessions",
                    409,
                );
            }

            console.log(`Deleting ACP session: sessionId=${targetSessionId}`);
            const { activeAgentName: owner, customTitles } = state;
            const result = await manager.endSession(targetSessionId);
            if (result.error) return result;
            projectStore?.remove(owner, targetSessionId);
            await titleStore?.remove?.(owner, targetSessionId).catch(() => console.warn("Session title cleanup failed"));
            customTitles.delete(targetSessionId);
            actionStore?.remove(owner, targetSessionId);
            // Receipt snapshots are per-session; release them with the session so the store
            // does not grow forever. Failure here must not undo a successful deletion.
            analysis?.turns.closeSession(targetSessionId);
            await analysis?.store.clearSession(state.activeAgentName, targetSessionId).catch(() => console.warn("Inline reference cleanup failed"));
            await citationService?.discardSession?.(targetSessionId);
            try {
                traceArchive?.remove(owner ?? "", targetSessionId);
            } catch {
                console.warn("Session deleted but its trace archive could not be cleared");
            }
            await refreshSessions();
            console.log(`Session deleted locally: sessionId=${targetSessionId}`);
            return result;
        });
    };

    const openExistingSession = (sessionId) => {
        if (supportsSessionLoad(state)) {
            return restoreSessionWithCapabilities("session/load", sessionId);
        }
        if (supportsSessionResume(state)) return resumeSession(sessionId);
        throw new Error("load session is not supported by this agent");
    };

    const resumeSession = (sessionId) => restoreSessionWithCapabilities("session/resume", sessionId);

    const restoreSessionWithCapabilities = (method, sessionId) => {
        // load/resume 必须重新声明期望的 MCP Server；OpenCode 的重复注入例外由 Integration 内部处理。
        const restore = (mcpServers) => acpClient.request(method, {
            sessionId,
            cwd: getAgentCwd(),
            additionalDirectories: [],
            mcpServers,
        });
        return capabilitySessionIntegration?.withMcpServers
            ? capabilitySessionIntegration.withMcpServers(restore, sessionId)
            : restore([]);
    };

    const setSessionConfigOption = async (configId, value, targetSessionId, { modelChange } = {}) => {
        const owner = state.sessionContexts;
        return enqueueMutation(async () => {
            if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
            const sessionId = String(targetSessionId ?? "").trim();
            if (!sessionId) {
                console.warn(`Set config option rejected: configId=${configId}, sessionId is required`);
                return errorResult("session_id_required", "sessionId is required to update a session option", 400);
            }

            try {
                console.log(`Setting session config option: sessionId=${sessionId}, configId=${configId}`);
                // 收紧权限时先停止 Host 的自动放行，防止保存期间新审批沿用旧 Full Access。
                if (state.activeAgentName === "msinsight-native" && configId === "mode" && value === "ask") {
                    permissionService?.setNativePermissionMode(sessionId, "ask");
                }
                const result = await acpClient.request("session/set_config_option", {
                    sessionId,
                    configId,
                    value,
                });
                if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
                const options = result?.configOptions ?? result?.config_options ?? [];
                if (modelChange && findModelConfig(options)?.currentValue !== value) {
                    return errorResult("model_unavailable", "Agent did not confirm the selected model", 400);
                }
                setConfigOptions({ eventBus, state }, options, sessionId);
                if (modelChange === "explicit") {
                    // Keep the preview in the same mutation queue as the explicit model switch.
                    const effort = await previewDraftEffort(value, options);
                    if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
                    updateDraftModel(value, effort);
                }
                if (state.activeAgentName === "msinsight-native") {
                    const selectedMode = getModeConfigFromOptions(options);
                    if (selectedMode?.id === configId) {
                        permissionService?.setNativePermissionMode(sessionId, selectedMode.currentValue);
                        // Only the new-chat default changes; existing sessions remain independent.
                        const defaults = [...state.configOptions.filter((option) => option.id !== selectedMode.id), selectedMode];
                        setConfigOptions({ eventBus, state }, defaults, null);
                    }
                }
                broadcastState();
                console.log(`Session config option set: sessionId=${sessionId}, configId=${configId}`);
                return { ok: true, configOptions: state.sessionContexts.get(sessionId)?.configOptions ?? state.configOptions };
            } catch (error) {
                if (error.message.includes("Method not found")) {
                    console.warn(`Set config option unsupported: sessionId=${sessionId}, configId=${configId}`);
                    return errorResult(
                        "config_options_unsupported",
                        "The selected Agent does not support session configuration options",
                        409,
                    );
                }
                const cause = errorCause(error);
                const status = configOptionErrorStatus(cause);
                console.error(`Set config option failed: sessionId=${sessionId}, configId=${configId}, error=${cause}`);
                return errorResult(
                    configOptionErrorCode(status),
                    status === 409
                        ? "The session option cannot be changed while the Agent is processing a message"
                        : status === 400
                            ? "The requested session option or value is unavailable"
                            : "The selected Agent failed to update the session option",
                    status,
                    { sessionId, configId, cause },
                );
            }
        });
    };

    const previewDraftEffort = async (value, sessionOptions) => {
        // A live session may retain a user-selected effort. Only a draft probe can supply defaults.
        if (!getEffortConfig(sessionOptions) || state.activeAgentName === "msinsight-native") return undefined;
        const cached = getEffortConfig(state.configOptions);
        if (cached && getModelConfig(state)?.currentValue === value) return cached;
        try {
            const options = await previewOptions(acpClient, value);
            if (findModelConfig(options)?.currentValue === value) return getEffortConfig(options);
        } catch {
            console.warn("Model switched, but draft effort preview is unavailable");
        }
        // Do not roll back the successful switch or display another model's effort.
        return undefined;
    };

    const updateDraftModel = (value, effort) => {
        const model = getModelConfig(state);
        const oldEffort = getEffortConfig(state.configOptions);
        const defaults = state.configOptions.filter(option => option !== oldEffort)
            .map(option => option === model ? { ...option, currentValue: value } : option);
        if (effort) defaults.push(effort);
        state.preferredModel = value;
        setConfigOptions({ eventBus, state }, defaults, null);
    };

    const setModel = async (model, sessionId) => {
        const targetSessionId = String(sessionId ?? "").trim() || undefined;
        const modelConfig = getModelConfig(state, targetSessionId);
        if (!modelConfig) {
            console.warn(`Set model rejected: model config unavailable, sessionId=${targetSessionId ?? ""}`);
            return errorResult(
                "model_selection_unsupported",
                "The selected Agent does not expose a configurable model option",
                409,
            );
        }
        const value = normalizeModelValue(modelConfig, model);
        if (!value) {
            console.warn(`Set model rejected: unavailable model=${String(model ?? "")}`);
            return errorResult(
                "model_unavailable",
                `Model '${String(model ?? "")}' is not available for the selected Agent`,
                400,
            );
        }
        if (!targetSessionId) {
            const owner = state.sessionContexts;
            return enqueueMutation(async () => {
                if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
                let options = state.configOptions;
                if (getModelConfig(state)?.currentValue !== value && state.activeAgentName !== "msinsight-native") {
                    try {
                        options = await previewOptions(acpClient, value);
                    } catch {
                        if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
                        return errorResult("config_option_update_failed", "Could not load model options", 502);
                    }
                    if (owner !== state.sessionContexts) return errorResult("agent_busy", "Agent changed", 409);
                    if (options && findModelConfig(options)?.currentValue !== value) {
                        return errorResult("model_unavailable", "Model unavailable", 400);
                    }
                }
                updateDraftModel(value, getEffortConfig(options));
                broadcastState();
                return { ok: true, configOptions: state.configOptions, pendingModel: !options };
            });
        }
        return setSessionConfigOption(modelConfig.id, value, targetSessionId, { modelChange: "explicit" });
    };

    const applyDraftEffort = async (selection, sessionId) => {
        const options = state.sessionContexts.get(sessionId)?.configOptions ?? [];
        const effort = getEffortConfig(options);
        if (!effort || selection.model !== findModelConfig(options)?.currentValue
            || !flattenConfigValues(effort.options).some(level => level.value === selection.value)) {
            return errorResult("invalid_config_option", "Reasoning effort unavailable for this model", 400);
        }
        if (selection.value === effort.currentValue) return { ok: true };
        const result = await setSessionConfigOption(effort.id, selection.value, sessionId);
        if (result.ok && getEffortConfig(result.configOptions)?.currentValue !== selection.value) {
            return errorResult("config_option_update_failed", "Agent did not confirm reasoning effort", 502);
        }
        return result;
    };

    const setMode = async (mode, sessionId) => {
        const targetSessionId = String(sessionId ?? "").trim() || undefined;
        const targetMode = String(mode ?? "").trim();
        if (!targetMode) {
            console.warn("Set mode rejected: mode is required");
            return errorResult("mode_required", "A session mode must be selected", 400);
        }
        if (!targetSessionId) {
            console.warn("Set mode rejected: sessionId is required");
            return errorResult("session_id_required", "sessionId is required to change the session mode", 400);
        }
        const configOptions = state.sessionContexts.get(targetSessionId)?.configOptions ?? state.configOptions;
        const modeConfig = getModeConfigFromOptions(configOptions);
        if (!modeConfig) {
            console.warn(`Set mode rejected: mode config unavailable, sessionId=${targetSessionId}`);
            return errorResult(
                "mode_selection_unsupported",
                "The selected Agent does not expose a configurable session mode",
                409,
            );
        }

        return setSessionConfigOption(modeConfig.id, targetMode, targetSessionId);
    };

    const applyPreferredModel = async (sessionId, { preserveSessionModel = false } = {}) => {
        // A different session's default must not reset the current model and its reasoning level.
        if (preserveSessionModel) return;
        const modelConfig = findModelConfig(state.sessionContexts.get(sessionId)?.configOptions);
        const explicitModel = state.preferredModel;
        const preferredModel = explicitModel ?? config.defaultModel;
        if (!preferredModel || modelConfig?.currentValue === preferredModel) return;
        // Only an implicit environment default may fall back to the agent's model.
        const value = modelConfig && normalizeModelValue(modelConfig, preferredModel);
        const result = value && (!explicitModel || value === preferredModel)
            ? await setSessionConfigOption(modelConfig.id, value, sessionId, { modelChange: "preference" })
            : errorResult("model_unavailable", "The selected model is unavailable in this session", 400);
        if (explicitModel && result.error) throw Object.assign(new Error(result.message), { modelFailure: result });
    };

    const getModeConfigFromOptions = (configOptions = []) => {
        return configOptions.find((option) => option?.category === "mode")
            ?? configOptions.find((option) => String(option?.id ?? "").toLowerCase() === "mode");
    };

    const localSessions = () => {
        return [...state.sessionContexts.values()]
            .filter((context) => context.agentId === state.activeAgentName)
            .map((context) => ({
                sessionId: context.sessionId,
                title: sessionTitle(context.sessionId, "New session"),
                ...projectStore?.describe(state.activeAgentName, context.sessionId),
                pendingPrompt: context.pendingPrompt,
                ...(context.createdAt ? { createdAt: new Date(context.createdAt).toISOString() } : {}),
            }));
    };

    const configOptionErrorStatus = (message) => {
        if (/cannot be changed|prompting has started|running prompt/i.test(message)) {
            return 409;
        }
        if (/unavailable|unsupported config option|session not found/i.test(message)) {
            return 400;
        }
        return 500;
    };

    const configOptionErrorCode = (status) => {
        if (status === 409) {
            return "config_option_locked";
        }
        if (status === 400) {
            return "invalid_config_option";
        }
        return "config_option_update_failed";
    };

    sessionManager?.bindSessionService?.({
        deleteSessionById,
        listSessions,
        loadSessionById,
        setConfigOption: setSessionConfigOption,
        setMode,
        setModel,
    });

    return {
        applyDraftEffort,
        applyPreferredModel,
        broadcastState,
        createEmptySession,
        createSessionContext,
        deleteSessionById,
        exportSessionById,
        renameSessionById,
        listSessions,
        loadSessionById,
        loadConfigOptions,
        cacheQuestionTitle,
        refreshSessions,
        resumeSession,
        setConfigOption: setSessionConfigOption,
        setConfigOptions: (configOptions, sessionId) => setConfigOptions({ eventBus, state }, configOptions, sessionId),
        setMode,
        setModel,
    };
};

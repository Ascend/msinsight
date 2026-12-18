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
import { getSessionContext } from "../state/runtimeState.mjs";
import { setAgentCapabilities } from "./capabilityService.mjs";
import { appendChunk, appendContentBlock, setAgentActivity, setLocalTitle, upsertToolCall } from "./messageService.mjs";
import { errorCause, errorResult } from "./errorResult.mjs";
import { findHistoryTool } from "./historyMessageService.mjs";
import { randomUUID } from "node:crypto";
import { boundedDiagnosticText } from "../utils/toolErrorBudget.mjs";
import { processSummary, toolContentText } from "../utils/toolDisplay.mjs";
import { formatToolError, isToolDiagnosticId, normalizeToolError } from "../utils/toolError.mjs";
import { visibleWorkspaceResult } from "./workspaceTurnCorrelation.mjs";
import { visibleCitationResult } from "./rag/citationCorrelation.mjs";

const WORKSPACE_INTERRUPTION_LIMIT = 3;

export const createChatService = ({ acpAdapter, acpClient, eventBus, sessionService, state, sessionManager, contextAssembler, frontendCommandService, workspaceCorrelation, permissionService, citationService, citationCorrelation, projectStore, actionStore, traceObserver, getPromptConfigurationError, memoryTuningPrompt = "", slowCardAnalysisPrompt = "" }) => {
    const adapter = acpAdapter ?? acpClient;
    const serviceContext = { eventBus, state, citationService, hiddenPromptTexts: [memoryTuningPrompt, slowCardAnalysisPrompt] };
    const workspaceTurns = new WeakMap();
    const currentTurn = (sessionId) => workspaceTurns.get(state.sessionContexts.get(sessionId));
    const captureWorkspaceTurn = (sessionId) => {
        const assistant = currentTurn(sessionId)?.assistant;
        return state.sessionContexts.get(sessionId)?.pendingPrompt && !assistant?.completionStatus ? assistant?.id : undefined;
    };
    const isWorkspacePaused = (sessionId) => currentTurn(sessionId)?.assistant.completionStatus === "workspace_interference";
    const recordWorkspaceOutcome = (sessionId, turnId, outcome) => {
        if (!turnId || captureWorkspaceTurn(sessionId) !== turnId) return false;
        const turn = currentTurn(sessionId);
        if (outcome === "completed") {
            turn.interruptions = 0;
            return false;
        }
        if (outcome !== "interrupted") return false;
        turn.interruptions += 1;
        if (turn.interruptions < WORKSPACE_INTERRUPTION_LIMIT) return false;
        // Latch before settling the triggering receipt. Cancel sibling commands afterwards.
        turn.assistant.completionStatus = "workspace_interference";
        queueMicrotask(() => {
            if (currentTurn(sessionId) === turn && state.sessionContexts.get(sessionId)?.pendingPrompt) {
                void cancel(sessionId, "workspace_interference");
            }
        });
        return true;
    };

    const initialize = async ({ targetAdapter = adapter, broadcast = true, refreshSessions = true } = {}) => {
        try {
            console.log("Initializing ACP agent");
            const init = await targetAdapter.request("initialize", {
                protocolVersion: 1,
                clientCapabilities: {
                    fs: { readTextFile: false, writeTextFile: false },
                    terminal: false,
                    auth: { terminal: false },
                },
                clientInfo: { name: "insight-web-agent", version: "0.1.0" },
            });
            console.log(JSON.stringify(init));
            state.agentError = undefined;
            state.agentInfo = init.agentInfo ?? init.agent_info;
            setAgentCapabilities(
                state,
                init.agentCapabilities ?? init.agent_capabilities ?? {},
                init._meta ?? {},
            );
            const runtimeSkills = init._meta?.["msinsight.dev/skills"] ?? init.meta?.skills;
            state.availableSkills = normalizeAvailableSkills(runtimeSkills);
            await sessionService.loadConfigOptions({ targetAdapter, broadcast: false });
            state.initialized = true;
            if (refreshSessions) await sessionService.refreshSessions();
            if (broadcast) sessionService.broadcastState();
            console.log(`Connected to ${init.agentInfo?.name ?? "ACP agent"} ${init.agentInfo?.version ?? ""}`.trim());
        } catch (error) {
            state.initialized = false;
            state.agentError = error.message;
            if (broadcast) sessionService.broadcastState();
            console.error(`Failed to initialize ACP agent: ${error.message}`);
        }
    };

    const prompt = async (text, options = {}) => {
        const promptText = String(text ?? "").trim();
        const images = normalizeImages(options.images);
        // Presets select only bundled host instructions for this turn, never a client-supplied path.
        const promptPresets = new Map([
            ["memory-tuning-assistant", { prompt: memoryTuningPrompt, label: "memory analysis" }],
            ["slow-card-analysis-assistant", { prompt: slowCardAnalysisPrompt, label: "slow card analysis" }],
        ]);
        if (options.promptPreset !== undefined && !promptPresets.has(options.promptPreset)) {
            return errorResult("invalid_prompt_preset", "Unknown prompt preset", 400);
        }
        const preset = promptPresets.get(options.promptPreset);
        const assistantPrompt = preset?.prompt.trim() ?? "";
        if (preset && !assistantPrompt) {
            return errorResult("prompt_preset_unavailable", `The ${preset.label} assistant prompt is unavailable`, 503);
        }
        // Base rules are loaded from workspace AGENTS.md, not copied into each turn.
        // Only an explicit assistant selection contributes a one-shot prompt resource.
        const hostPrompt = assistantPrompt;
        if (!promptText && !images.length) {
            console.warn("Prompt rejected: message is empty");
            return errorResult("empty_prompt", "Enter a message or attach an image before sending", 400);
        }
        if (!state.initialized) {
            console.warn(`Prompt rejected: ACP agent is not initialized, error=${state.agentError ?? ""}`);
            return errorResult(
                "agent_not_ready",
                "The selected Agent is not initialized and cannot accept messages",
                503,
                state.agentError ? { cause: state.agentError } : undefined,
            );
        }
        const configurationError = getPromptConfigurationError?.();
        if (configurationError) {
            return errorResult("agent_not_configured", configurationError.message, 400);
        }
        if (state.runtimeReloading) {
            return errorResult("agent_busy", "Wait for the Agent runtime operation to finish before sending a message", 409);
        }
        let ownedPromptContext;
        try {
            let sessionId = String(options.sessionId ?? "").trim() || undefined;
            if (options.newSession) {
                console.log("Prompt is creating a new session");
                sessionId = await sessionService.createSessionContext({ messages: [], mode: options.mode });
                if (options.mode) {
                    const modeResult = await sessionService.setMode(options.mode, sessionId);
                    if (modeResult?.error) {
                        throw new Error(modeResult.message ?? modeResult.error);
                    }
                }
                sessionService.broadcastState();
            }

            if (!sessionId) {
                console.warn("Prompt rejected: sessionId is required");
                return errorResult("session_id_required", "sessionId is required to send a message", 400);
            }
            const sessionContext = getSessionContext(state, sessionId);
            if (state.runtimeReloading || sessionContext.collectingHistory || sessionContext.pendingPrompt) {
                console.warn(`Prompt rejected: another prompt is running, sessionId=${sessionId}`);
                return errorResult(
                    "prompt_in_progress",
                    "Another message is already being processed in this session",
                    409,
                    { sessionId },
                );
            }
            const project = options.project ?? { name: "", path: "" };
            const conflict = projectStore?.bind(state.activeAgentName, sessionId, project);
            if (conflict) return conflict;
            sessionContext.pendingPrompt = true;
            ownedPromptContext = sessionContext;
            const hiddenContext = await contextAssembler?.assemble?.(sessionContext, options.pageObservation);
            await sessionService.applyPreferredModel(sessionId);

            const displayText = promptText || imagePromptTitle(images);
            if (!sessionContext.messages.some((message) => message.role === "user")) {
                setLocalTitle(state, sessionId, displayText);
            }

            const assistant = {
                id: crypto.randomUUID(), role: "assistant", content: [], startedAt: Date.now(),
                ...(project.sourceId ? { actionSourceId: project.sourceId } : {}),
            };
            if (options.promptPreset === "slow-card-analysis-assistant") actionStore?.markSlowCardTurn(assistant);
            const userMessage = {
                id: crypto.randomUUID(),
                role: "user",
                ...(promptText ? {} : { hasGeneratedImageTitle: true }),
                content: [
                    { id: crypto.randomUUID(), type: "text", text: displayText },
                    ...images.map((image) => ({ ...image, type: "image" })),
                ],
            };
            const run = traceObserver?.start(sessionId, sessionContext, options.promptPreset ?? "none",
                promptText, images.length, Boolean(hiddenContext?.pageObservation));
            sessionContext.messages.push(userMessage, assistant);
            workspaceTurns.set(sessionContext, { assistant, interruptions: 0, toolCalls: new Map() });
            eventBus.broadcast({ type: "message_added", sessionId, message: userMessage });
            eventBus.broadcast({ type: "message_added", sessionId, message: assistant });
            eventBus.broadcast({ type: "prompt_status", sessionId, pendingPrompt: true });

            runPrompt(sessionId, promptText, images, hiddenContext, assistant, hostPrompt, run);
            sessionService.refreshSessions();
            return { ok: true, sessionId, ...projectStore?.describe(state.activeAgentName, sessionId), ...(run && { traceId: run.trace.traceId }) };
        } catch (error) {
            const sessionId = ownedPromptContext?.sessionId ?? String(options.sessionId ?? "").trim();
            if (ownedPromptContext) {
                ownedPromptContext.pendingPrompt = false;
            }
            const cause = errorCause(error);
            appendChunk(serviceContext, sessionId, "assistant", "text", `Error: ${cause}`);
            eventBus.broadcast({ type: "prompt_status", sessionId, pendingPrompt: false });
            console.error(`Prompt setup failed: sessionId=${sessionId}, error=${cause}`);
            return errorResult(
                "prompt_setup_failed",
                "The message could not be prepared for the selected Agent",
                500,
                { sessionId, cause },
            );
        }
    };

    const runPrompt = async (sessionId, promptText, images, hiddenContext, assistant, hostPrompt, run) => {
        try {
            console.log(`Prompt execution started: sessionId=${sessionId}, textLength=${promptText.length}, images=${images.length}, hiddenContext=${Boolean(hiddenContext)}`);
            const context = actionStore ? { ...hiddenContext, createAction: {
                sessionId,
                instruction: "Copy this sessionId into every create_action call for this turn. Never include it in the answer.",
            } } : hiddenContext;
            const prompt = createPromptContent(promptText, images, context, hostPrompt);
            run?.request(prompt);
            await adapter.request("session/prompt", { sessionId, prompt });
            console.log(`Prompt execution completed: sessionId=${sessionId}`);

            if (!assistant.content.length && assistant.completionStatus !== "workspace_interference") {
                const sessionContext = getSessionContext(state, sessionId);
                sessionContext.messages = sessionContext.messages.filter((message) => message !== assistant);
                eventBus.broadcast({ type: "message_removed", sessionId, id: assistant.id });
            }
        } catch (error) {
            console.error(`Prompt execution failed: sessionId=${sessionId}, error=${error.message}`);
            if (!wasStopped(assistant)) {
                assistant.completionStatus = "failed";
                appendChunk(serviceContext, sessionId, "assistant", "text", `Error: ${error.message}`);
            }
        } finally {
            if (citationCorrelation) await citationCorrelation.flush(assistant);
            const turn = currentTurn(sessionId);
            if (turn?.assistant === assistant) turn.toolCalls.clear();
            assistant.completionStatus ??= "completed";
            run?.finish(assistant.completionStatus);
            assistant.completedAt ??= Date.now();
            await citationService?.finalizeMessage(sessionId, assistant).catch((error) => console.warn(`Citation receipt persistence failed: ${error.code ?? "write_failed"}`));
            const sessionContext = getSessionContext(state, sessionId);
            // Cancellation already ended this turn; a late result must not end a newer prompt.
            if (!wasStopped(assistant)) {
                setAgentActivity(serviceContext, sessionId, undefined);
                sessionContext.pendingPrompt = false;
                eventBus.broadcast({ type: "prompt_status", sessionId, pendingPrompt: false, completionStatus: assistant.completionStatus, completedAt: assistant.completedAt });
            }
        }
    };

    const cancel = async (sessionId, completionStatus = "cancelled") => {
        if (!sessionId) {
            console.warn("Cancel rejected: sessionId is required");
            return errorResult("session_id_required", "sessionId is required to cancel a message", 400);
        }
        frontendCommandService?.cancelSession?.(sessionId);
        permissionService?.rejectSessionRequests?.(sessionId, "invalidated");
        const sessionContext = getSessionContext(state, sessionId);
        const turn = currentTurn(sessionId);
        const assistant = turn?.assistant ?? sessionContext.messages.findLast((message) => message.role === "assistant" && !message.permission);
        if (assistant && sessionContext.pendingPrompt) {
            assistant.completionStatus = completionStatus;
            traceObserver?.active(sessionContext)?.finish(completionStatus);
            assistant.completedAt = Date.now();
            turn?.toolCalls.clear();
            await citationService?.finalizeMessage(sessionId, assistant).catch((error) => console.warn(`Citation receipt persistence failed: ${error.code ?? "write_failed"}`));
        }
        try {
            if (adapter.notify) await adapter.notify("session/cancel", { sessionId });
            else await adapter.request("session/cancel", { sessionId });
            console.log(`ACP session cancel sent: sessionId=${sessionId}`);
        } catch (error) {
            console.warn(`Failed to cancel session ${sessionId} with ACP: ${error.message}`);
        }
        // A late transport acknowledgement must not clear the activity of a resumed turn.
        if (currentTurn(sessionId) !== turn || state.sessionContexts.get(sessionId) !== sessionContext) return { ok: true };
        setAgentActivity(serviceContext, sessionId, undefined);
        sessionContext.pendingPrompt = false;
        eventBus.broadcast({ type: "prompt_status", sessionId, pendingPrompt: false, completionStatus: assistant?.completionStatus, completedAt: assistant?.completedAt });
        return { ok: true };
    };

    const handleAcpNotification = (message) => {
        if (message.method !== "session/update") return;
        const params = message.params ?? {};
        const sessionId = params.sessionId ?? params.session_id;
        const update = params.update ?? params.sessionUpdate ?? params.session_update ?? params;
        const kind = normalizeUpdateKind(update.sessionUpdate ?? update.session_update ?? update.type ?? update.kind);

        if (kind === "available_commands_update") {
            state.availableCommands = normalizeAvailableCommands(update.availableCommands ?? update.available_commands ?? []);
            sessionService.broadcastState();
            return;
        }

        if (!sessionId) return;
        getSessionContext(state, sessionId);
        sessionManager?.handleAgentEvent?.(sessionId, { kind, update, params });

        if (kind === "session_info_update") {
            const title = update.title;
            if (typeof title === "string" && title) {
                setLocalTitle(state, params.sessionId, title);
            }
            return;
        }

        if (kind === "config_option_update") {
            sessionService.setConfigOptions(update.configOptions ?? update.config_options ?? [], sessionId);
            return;
        }

        const sessionContext = getSessionContext(state, sessionId);
        if (!sessionContext.replayingHistory && (!sessionContext.pendingPrompt || wasStopped(currentTurn(sessionId)?.assistant))) return;
        const run = traceObserver?.active(sessionContext);
        run?.update(kind, update);
        // Replay fragments are private until session/load completes and history is filtered.
        // Configuration updates above remain independent of history presentation.
        const sourceMessageId = update.messageId ?? update.message_id;
        const contentContext = {
            ...serviceContext,
            eventBus: sessionContext.refreshingConfigOnly || sessionContext.collectingHistory
                ? { broadcast: () => {} } : eventBus,
            historyMessageId: sessionContext.collectingHistory && typeof sourceMessageId === "string" && sourceMessageId
                ? sourceMessageId : undefined,
        };

        if (kind === "tool_call" || kind === "tool_call_update") {
            const source = update.toolCall ?? update.tool_call ?? update;
            const id = String(source.toolCallId ?? source.tool_call_id ?? source.id ?? "").trim();
            const owner = sessionContext.collectingHistory ? findHistoryTool(sessionContext.messages, id) : undefined;
            const previous = owner?.block.toolCall ?? sessionContext.messages.at(-1)?.content?.find(
                (block) => block.type === "tool" && block.toolCall.toolCallId === id,
            )?.toolCall;
            const toolCall = normalizeToolCall(update, previous, { nativeErrorContract: state.activeAgentName === "msinsight-native" });
            if (toolCall) run?.tool(source, toolCall);
            if (toolCall) upsertToolCall(contentContext, sessionId, toolCall);
            if (toolCall) workspaceCorrelation?.consume(sessionId, source, toolCall, previous?.status, currentTurn(sessionId)?.toolCalls);
            if (toolCall) citationCorrelation?.consume(sessionId, source, toolCall);
            if (toolCall) actionStore?.consume(sessionId, source, toolCall);
            if (toolCall?.status === "failed") {
                try { console.warn("Tool diagnostic", JSON.stringify({
                    toolCallId: boundedDiagnosticText(toolCall.toolCallId, 128), diagnosticText: toolCall.output,
                })); } catch { /* Logging must not replace the tool result. */ }
            }
            return;
        }

        if (kind === "agent_status_update") {
            if (!sessionContext.collectingHistory) {
                setAgentActivity(contentContext, sessionId, normalizeAgentActivity(update.activity));
            }
            return;
        }

        if (kind === "context_usage_update") {
            const contextUsage = normalizeContextUsage(update.contextUsage);
            if (contextUsage) {
                run?.usage(contextUsage.tokens, contextUsage.budget);
                sessionContext.contextUsage = contextUsage;
                eventBus.broadcast({ type: "context_usage", sessionId, contextUsage });
            }
            return;
        }

        const content = extractContent(update);
        if (!content.length) return;

        if (kind === "user_message_chunk") {
            for (const block of content) appendContentBlock(contentContext, sessionId, "user", block);
            return;
        }

        if (kind === "agent_thought_chunk") {
            for (const block of content) appendContentBlock(contentContext, sessionId, "assistant", block, "thinking");
            return;
        }

        run?.output(content);
        for (const block of content) appendContentBlock(contentContext, sessionId, "assistant", block);
    };

    return {
        cancel, captureWorkspaceTurn, handleAcpNotification, initialize, isWorkspacePaused, prompt, recordWorkspaceOutcome,
        resolveActions: actionStore?.resolve,
        traces: traceObserver?.traces, trace: traceObserver?.trace,
    };
};

const wasStopped = (assistant) => assistant?.completionStatus === "cancelled" || assistant?.completionStatus === "workspace_interference";

const normalizeImages = (images = []) => images
    .map((image) => ({
        id: String(image?.id ?? crypto.randomUUID()),
        name: String(image?.name ?? "image"),
        data: String(image?.data ?? "").trim(),
        mimeType: String(image?.mimeType ?? image?.mime_type ?? "image/png").trim(),
    }))
    .filter((image) => image.data && image.mimeType.startsWith("image/"));

export const createPromptContent = (text, images, hiddenContextValue, systemPromptValue) => {
    const content = [];
    const systemPrompt = normalizeSystemPrompt(systemPromptValue);
    if (systemPrompt) {
        content.push(createSystemPromptBlock(systemPrompt));
    }
    const hiddenContext = normalizeHiddenContext(hiddenContextValue);
    if (hiddenContext) {
        content.push(createHiddenContextBlock(hiddenContext));
    }
    if (text) content.push({ type: "text", text });
    for (const image of images) {
        content.push({
            type: "image",
            data: image.data,
            mimeType: image.mimeType,
            uri: pastedImageUri(image.name),
        });
    }
    return content;
};

const normalizeSystemPrompt = (value) => String(value ?? "").trim();

const normalizeHiddenContext = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return value;
};

const createSystemPromptBlock = (systemPrompt) => ({
    type: "resource",
    resource: {
        uri: "insight-assistant-preset://project",
        mimeType: "text/plain",
        text: wrapContextText("insight-assistant-preset://project", systemPrompt),
    },
});

const createHiddenContextBlock = (hiddenContext) => ({
    type: "resource",
    resource: {
        uri: "insight-hidden-context://project",
        mimeType: "application/json",
        text: wrapContextText("insight-hidden-context://project", JSON.stringify({
            contextPolicy: "replace_previous_hidden_context",
            instruction: "Use this hidden context as the authoritative project context for this turn and ignore any previous hidden project context in this session.",
            data: hiddenContext,
        })),
    },
});

const wrapContextText = (ref, text) => `<context ref="${ref}"/>\n${text}`;

const pastedImageUri = (name) => `zed:///agent/pasted-image?name=${encodeURIComponent(name || "Image")}`;

const imagePromptTitle = (images) => images.length === 1 ? "Image" : `${images.length} images`;

const extractContent = (update) => {
    if (Array.isArray(update.content)) return update.content;
    if (update.content !== undefined) return [update.content];
    if (update.text !== undefined) return [{ type: "text", text: update.text }];
    return [];
};

const normalizeUpdateKind = (kind) => String(kind ?? "")
    .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    .replace(/^_/, "");

const normalizeAvailableCommands = (commands) => Array.isArray(commands)
    ? commands
        .map((command) => ({
            name: String(command?.name ?? "").trim(),
            description: String(command?.description ?? "").trim(),
            input: command?.input,
        }))
        .filter((command) => command.name)
    : [];

const normalizeAvailableSkills = (skills) => Array.isArray(skills)
    ? skills
        .map((skill) => ({
            name: String(skill?.name ?? "").trim(),
            description: String(skill?.description ?? "").trim(),
        }))
        .filter((skill) => skill.name)
    : [];

const normalizeAgentActivity = (activity) => {
    if (activity === "analyzing_tool_results" || activity === "compacting") return activity;
    if (activity?.type !== "model_retry") return undefined;
    return {
        type: "model_retry",
        reason: activity.reason === "connection" ? "connection" : "rate_limit", retryAt: finiteNumber(activity.retryAt),
        attempt: finiteNumber(activity.attempt),
        maxAttempts: finiteNumber(activity.maxAttempts),
        retryAfterSeconds: finiteNumber(activity.retryAfterSeconds),
    };
};

/** 功能：规范化上下文使用率通知，只接受有限非负数值并由 Host 重算百分比。 */
const CONTEXT_BLOCKED_REASONS = new Set(["no_history", "compaction_input_too_large", "retained_context_too_large"]);
const normalizeContextUsage = (usage) => {
    const rawTokens = finiteNumber(usage?.tokens);
    const rawBudget = finiteNumber(usage?.budget);
    if (rawTokens === undefined || rawBudget === undefined) return undefined;
    const tokens = Math.max(0, Math.round(rawTokens));
    const budget = Math.round(rawBudget);
    if (budget <= 0) return undefined;
    const percent = Math.min(100, Math.round(tokens / budget * 100));
    const blockedReason = CONTEXT_BLOCKED_REASONS.has(usage.blockedReason) ? usage.blockedReason : undefined;
    const thresholdPercent = Math.min(100, Math.max(1, finiteNumber(usage.thresholdPercent) ?? 80));
    return { tokens, budget, percent, blockedReason, thresholdPercent };
};

const nativeErrorText = (value) => {
    if (typeof value !== "string" || value.length > 3600) return undefined;
    try {
        const error = JSON.parse(value);
        if (!error || typeof error !== "object" || Array.isArray(error)
            || typeof error.code !== "string" || typeof error.message !== "string"
            || typeof error.retryable !== "boolean" || !isToolDiagnosticId(error.details?.diagnosticId)) return undefined;
        // Only the selected built-in runtime owns these execution facts, not arbitrary ACP text.
        return formatToolError(normalizeToolError(error, {
            diagnosticId: error.details.diagnosticId, toolName: error.details.tool,
            source: error.details.source, stage: error.details.stage,
            outcome: error.details.outcome, retryAdvice: error.details.retryAdvice,
        }));
    } catch {
        return undefined;
    }
};

export const normalizeToolCall = (update, previous, { nativeErrorContract = false } = {}) => {
    const source = update.toolCall ?? update.tool_call ?? update;
    const toolCallId = String(source.toolCallId ?? source.tool_call_id ?? source.id ?? "").trim();
    if (!toolCallId) return undefined;
    const status = source.status === undefined ? previous?.status : normalizeToolStatus(source.status);
    const progressValue = visibleCitationResult(visibleWorkspaceResult(source.progress ?? source.content ?? source.message));
    const progress = progressValue === undefined ? undefined : toolContentText(progressValue);
    const rawOutput = visibleCitationResult(visibleWorkspaceResult(source.output ?? source.rawOutput ?? source.raw_output));
    const process = rawOutput?.schema === "msinsight.tool-process.v1" ? processSummary(rawOutput.process) : undefined;
    const nativeOutput = nativeErrorContract && status === "failed" ? nativeErrorText(rawOutput) : undefined;
    let output = nativeOutput ?? (process && typeof rawOutput.text === "string" ? boundedDiagnosticText(rawOutput.text, 3600)
        : status === "failed" ? toolContentText(rawOutput?.result?.content ?? rawOutput) ||
            toolContentText(visibleCitationResult(visibleWorkspaceResult(source.content ?? source.message))) : limitedToolValue(rawOutput));
    if (status === "failed" && rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput)
        && typeof rawOutput.message === "string") {
        output = formatToolError(normalizeToolError(rawOutput, {
            diagnosticId: randomUUID(), source: "external_acp", stage: "execute",
            outcome: "unknown", retryAdvice: "inspect_before_retry",
        }));
    }
    if (status === "failed" && !output) {
        const lastProgress = progress || previous?.progress;
        const diagnosticId = randomUUID();
        const missingReason = "Runtime did not provide a failure reason."
            + (lastProgress ? `\nLast progress: ${boundedDiagnosticText(lastProgress, 600)}` : "");
        output = previous?.status === "failed" && previous.output ? previous.output
            : nativeErrorContract ? formatToolError(normalizeToolError({ message: missingReason }, {
                diagnosticId, toolName: optionalToolName(source.name ?? source.title ?? source.toolName ?? source.tool_name) ?? previous?.name,
                source: "runtime", stage: "stream", outcome: "unknown", retryAdvice: "inspect_before_retry",
            })) : `Runtime did not provide a failure reason. diagnosticId=${diagnosticId}`
                + (lastProgress ? `\nLast progress: ${boundedDiagnosticText(lastProgress, 600)}` : "");
    }
    return {
        toolCallId,
        name: optionalToolName(source.name ?? source.toolName ?? source.tool_name) ?? previous?.name ?? optionalToolName(source.title),
        status,
        input: limitedToolValue(source.input ?? source.rawInput ?? source.raw_input),
        progress: progress ? progress.slice(0, 2000) : undefined,
        output,
        process,
        startedAt: finiteNumber(source.startedAt ?? source.started_at),
        durationMs: finiteNumber(source.durationMs ?? source.duration_ms),
    };
};

const optionalToolName = (name) => {
    const value = String(name ?? "").trim();
    return value || undefined;
};

const finiteNumber = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
};

const normalizeToolStatus = (status) => {
    const value = String(status).toLowerCase();
    if (["completed", "success", "succeeded", "done"].includes(value)) return "completed";
    if (["failed", "error", "cancelled", "canceled"].includes(value)) return "failed";
    return "in_progress";
};

const limitedToolValue = (value) => {
    if (value === undefined || value === null) return undefined;
    const text = textFromToolValue(value);
    return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
};

const textFromToolValue = (value) => {
    if (typeof value === "string") return value;
    try {
        return JSON.stringify(value, null, 2);
    } catch (_error) {
        return String(value);
    }
};

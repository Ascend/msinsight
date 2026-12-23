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
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createApp } from "./app.mjs";
import { createArtifactService } from "./services/artifactService.mjs";
import { createHttpMcpAdapter } from "./capability-adapters/http-mcp/adapter.mjs";
import { registerConfiguredCapabilities } from "./capability-center/configuredCapabilities.mjs";
import { createCapabilityCenter } from "./capability-center/service.mjs";
import { createCitationService } from "./services/rag/citationService.mjs";
import { createCitationCorrelation } from "./services/rag/citationCorrelation.mjs";
import { createCapabilitySessionIntegration } from "./capability-center/sessionIntegration.mjs";
import { config, reloadConfig, saveActiveAgent, secretCrypto } from "./config/index.mjs";
import { resolveMcpServers } from "./config/mcpConfig.mjs";
import { createAcpAdapter } from "./infrastructure/acpAdapter.mjs";
import { createAuditLogger } from "./observability/auditLogger.mjs";
import { createAgentConfigService, isBusy } from "./services/agentConfigService.mjs";
import { withRuntimeReload } from "./services/runtimeOperationService.mjs";
import { ACP_AGENT_CATALOG, agentConfigForLog, discoverAgents, presentListedAgentServers, presentRunnableAgentServers, resolveAgentServer, sameAgentLaunch } from "./services/agentDiscoveryService.mjs";
import { agentLaunchKey } from "./services/agentIdentityService.mjs";
import { createAnalysisRuntime } from "./services/analysisRuntime.mjs";
import { createChatService } from "./services/chatService.mjs";
import { getNativeConfigurationError } from "./native-agent/config/modelConfiguration.mjs";
import { createContextAssembler } from "./services/contextAssembler.mjs";
import { errorCause, errorResult } from "./services/errorResult.mjs";
import { createFileReadService, createPermissionHostHandler } from "./services/fileReadService.mjs";
import { createFrontendCommandService } from "./services/frontendCommandService.mjs";
import { createWorkspaceTurnCorrelation } from "./services/workspaceTurnCorrelation.mjs";
import { createPageContextService } from "./services/pageContextService.mjs";
import { createPermissionService } from "./services/permissionService.mjs";
import { createBackgroundRagService } from "./services/rag/backgroundRagService.mjs";
import { createSessionManager } from "./services/sessionManager.mjs";
import { createSessionService } from "./services/sessionService.mjs";
import { createSessionBatchExportService } from "./services/sessionBatchExport.mjs";
import { createSessionExportSource } from "./services/sessionExportSource.mjs";
import { createSessionTitleStore } from "./services/sessionTitleStore.mjs";
import { createSessionActionStore } from "./services/sessionActionStore.mjs";
import { createSessionProjectStore } from "./services/sessionProjectStore.mjs";
import { syncPackagedSkills } from "./services/workspaceSkillSync.mjs";
import { createEventBus } from "./state/eventBus.mjs";
import { createRuntimeState, publicState, resetRuntimeForAgent, restoreRuntimeState, snapshotRuntimeState } from "./state/runtimeState.mjs";

const PROJECT_RULE_FILES = ["AGENTS.md", "CLAUDE.md"];

const syncProjectRules = async (workspacePath, systemPrompt) => {
    const body = String(systemPrompt ?? "").trim();
    if (!body) return;
    const content = `${body}\n`;
    await Promise.all(PROJECT_RULE_FILES.map((name) => writeFile(join(workspacePath, name), content, "utf8")));
};

const insightWebAgentBaseUrl = () => `http://${config.host}:${config.port}`;

const sourceResourceRoot = existsSync(join(config.resourceDir, "server", "native-agent", "index.mjs"));
const bundledResourceDirectory = (name) => sourceResourceRoot && name === "skills"
    ? resolve(config.resourceDir, "..", "..", name)
    : join(config.resourceDir, name);

const nativeFilesystemPolicy = () => ({
    includeDocsRoot: false,
    includeAgentWorkspaceRoot: config.defaultAllowlist?.includeAgentWorkspaceRoot !== false,
    includeProjectRoot: config.defaultAllowlist?.includeProjectRoot !== false,
    docsRoot: bundledResourceDirectory("docs"),
    skillsRoot: bundledResourceDirectory("skills"),
    projectRoot: config.rootDir,
    extraPaths: config.extraAllowlistPaths,
});

const withHostEnv = (agentServer) => ({
    ...agentServer,
    args: resolveAgentArgs(agentServer),
    env: {
        ...(agentServer.env ?? {}),
        INSIGHT_WEB_AGENT_BASE_URL: insightWebAgentBaseUrl(),
        INSIGHT_WEB_AGENT_RESOURCE_DIR: config.resourceDir,
        MSINSIGHT_NATIVE_BUNDLED_AGENTS_DIR: sourceResourceRoot
            ? join(config.resourceDir, "server", "native-agent", "agents")
            : join(config.resourceDir, "native-agent", "agents"),
        MSINSIGHT_NATIVE_BUNDLED_SKILLS_DIR: bundledResourceDirectory("skills"),
        INSIGHT_WEB_AGENT_FILESYSTEM_POLICY: JSON.stringify(nativeFilesystemPolicy()),
        ...(agentServer.name === "msinsight-native"
            ? {
                ACP_CAPABILITY_TOKEN: config.capabilityToken,
                MSINSIGHT_NATIVE_CAPABILITY_TOKEN: nativeCapabilityAccessToken,
                ...(process.env.MSINSIGHT_TRACE_BUILD === "debug" && {
                    MSINSIGHT_TRACE_BUILD: "debug",
                    MSINSIGHT_NATIVE_TRACE_CONTENT: config.captureTraceContent ? "1" : "0",
                }),
                MSINSIGHT_NATIVE_STORE_DIR: join(config.rootDir, ".msinsight_native_agent"),
                MSINSIGHT_NATIVE_CLI_CAPABILITIES: JSON.stringify(config.configuredCapabilities.map(
                    ({ name, description, timeoutMs }) => ({ name, description, timeoutMs }),
                )),
            }
            : {}),
    },
});

const resolveAgentArgs = (agentServer) => {
    if (agentServer.name !== "msinsight-native") return agentServer.args;
    return (agentServer.args ?? []).flatMap((arg) => {
        if (arg !== "server/native-agent/index.mjs") return [arg];
        const entry = resolveNativeAgentEntry();
        return process.env.MSINSIGHT_TRACE_BUILD === "debug" && sourceResourceRoot
            ? ["--experimental-strip-types", entry] : [entry];
    });
};

const resolveNativeAgentEntry = () => {
    const bundledEntry = join(config.resourceDir, "native-agent", "index.mjs");
    if (existsSync(bundledEntry)) return bundledEntry;
    return join(config.resourceDir, "server", "native-agent", "index.mjs");
};

let activeAcpClient;
let activeAcpMessageBuffer;
const stagedAcpMessageBuffers = new WeakMap();

const installHostHandlers = (adapter, sharedWorkspacePath) => {
    if (!adapter) return;
    const cwd = () => sharedWorkspacePath;
    const adapterFileReadService = createFileReadService({ permissionService, cwd });
    const adapterPermissionHostHandler = createPermissionHostHandler({ permissionService, cwd });
    adapter.registerHandler("session/request_permission", adapterPermissionHostHandler);
    adapter.registerHandler("fs/read_text_file", (params) => adapterFileReadService.readTextFile(params));
};

const createActiveAcpAdapter = (agentServer, sharedWorkspacePath, { autoConnect = true } = {}) => {
    const adapter = createAcpAdapter({
        agentServer: withHostEnv(agentServer),
        cwd: sharedWorkspacePath,
        debug: config.debug,
        requestTimeoutMs: config.requestTimeoutMs,
        promptRequestTimeoutMs: config.promptRequestTimeoutMs,
    });
    adapter.onMessage((message) => {
        const stagedMessageBuffer = stagedAcpMessageBuffers.get(adapter);
        if (stagedMessageBuffer) {
            stagedMessageBuffer.push(message);
            return;
        }
        if (adapter !== activeAcpClient) return;
        if (agentServer.name === "msinsight-native" && message.method === "msinsight/mcp_status") {
            const context = state.sessionContexts.get(message.params?.sessionId);
            if (context && Array.isArray(message.params?.servers)) {
                context.mcpDiagnostics = message.params.servers.filter(server =>
                    server && typeof server.name === "string" && ["connected", "unavailable"].includes(server.status))
                    .map(({ name, type, status }) => ({ name, type, status }));
            }
            return;
        }
        if (activeAcpMessageBuffer) {
            activeAcpMessageBuffer.push(message);
            return;
        }
        if (message.kind === "transport_error") {
            capabilitySessionIntegration?.reset?.();
            void httpMcpAdapter?.close?.().catch((error) => {
                console.warn(`Failed to close MCP sessions after ACP transport error: ${error.message}`);
            });
        }
        return chatService?.handleAcpNotification(message);
    });
    installHostHandlers(adapter, sharedWorkspacePath);
    if (autoConnect) adapter.connect();
    return adapter;
};

const initializeSharedWorkspace = async () => {
    const started = performance.now();
    const result = await syncPackagedSkills({
        sourceSkillsDir: bundledResourceDirectory("skills"),
        agentWorkspacePath: config.cwd,
    });
    config.cwd = result.workspaceRoot;
    await syncProjectRules(result.workspaceRoot, config.systemPrompt);
    console.log(`Packaged Skills synchronized: count=${result.installed.length} updated=${result.updated.length} skipped=${result.skipped.length} elapsedMs=${Math.round(performance.now() - started)}`);
    return result.workspaceRoot;
};

await mkdir(config.cwd, { recursive: true });
const sharedWorkspacePath = await initializeSharedWorkspace();

const state = createRuntimeState();
const autoDiscoveryEnabled = process.env.ACP_AUTO_DISCOVERY !== "0";
state.agentDiscoveryLoading = autoDiscoveryEnabled;
const eventBus = createEventBus(state);
const ragService = createBackgroundRagService({
    config: config.rag,
    // This URL is relative to index.mjs in both source and bundled products.
    workerUrl: new URL("./rag-worker.mjs", import.meta.url),
    onStatus(status) {
        state.ragStatus = status;
        eventBus.broadcast({ type: "state", state: publicState(state) });
    },
    onFatal: () => void shutdown(1),
});
state.ragStatus = ragService.getStatus();
let chatService;
const workspaceCorrelation = createWorkspaceTurnCorrelation({
    state,
    captureWorkspaceTurn: (sessionId) => chatService?.captureWorkspaceTurn(sessionId),
    recordWorkspaceOutcome: (...args) => chatService?.recordWorkspaceOutcome(...args),
});
const frontendCommandService = createFrontendCommandService({
    eventBus, workspaceCorrelation,
    captureWorkspaceTurn: (sessionId) => chatService?.captureWorkspaceTurn(sessionId),
    isWorkspacePaused: (sessionId) => chatService?.isWorkspacePaused(sessionId),
    recordWorkspaceOutcome: (...args) => chatService?.recordWorkspaceOutcome(...args),
});
// 两个 Token 都固定于当前 Host 进程且不写盘，分别隔离 MCP 与 Native 内部执行边界。
let capabilityAccessToken = randomUUID();
const nativeCapabilityAccessToken = randomUUID();
// 先创建协议无关核心，再分别挂接 HTTP MCP 与 Native 两条 Adapter。
const projectStore = createSessionProjectStore(config.rootDir);
const actionStore = createSessionActionStore({ rootDir: config.rootDir, state, projectStore });
const artifactService = createArtifactService({ storeDir: join(config.rootDir, ".msinsight_artifacts") });
const citationService = createCitationService({ state, eventBus, storeDir: join(config.rootDir, ".msinsight_citations") });
const citationCorrelation = createCitationCorrelation({ state, citationService });
const analysis = await createAnalysisRuntime({ state, rootDir: config.rootDir, resourceDir: config.resourceDir });
const capabilityCenter = createCapabilityCenter({ actionStore, analysis, frontendCommandService, ragService, artifactService, citationService, citationCorrelation });
registerConfiguredCapabilities({
    capabilityCenter,
    definitions: config.configuredCapabilities,
    cwd: config.rootDir,
});
const resolvedMcp = resolveMcpServers({
    servers: config.configuredMcpServers, resourceDir: config.resourceDir, workspacePath: config.cwd,
});
for (const { name, status } of resolvedMcp.diagnostics) {
    if (status === "unavailable") console.warn(`Configured MCP server "${name}" could not be resolved`);
}
const getCapabilityAccessToken = () => capabilityAccessToken;
const httpMcpAdapter = createHttpMcpAdapter({
    capabilityCenter, getAccessToken: getCapabilityAccessToken, workspaceCorrelation, citationCorrelation,
    resolveConnectionOwner: (key) => capabilitySessionIntegration.resolveConnectionOwner(key),
    resolveCitationSession(id) {
        if (state.runtimeReloading || typeof id !== "string"
            || String(state.agentInfo?.name ?? "").toLowerCase() !== "opencode") return undefined;
        const context = state.sessionContexts.get(id);
        const message = context?.messages.at(-1);
        if (context?.pendingPrompt && !context.collectingHistory && !context.replayingHistory && !context.refreshingConfigOnly
            && message?.role === "assistant" && !message.completionStatus) return id;
        return undefined;
    },
});
const capabilitySessionIntegration = createCapabilitySessionIntegration({
    baseUrl: insightWebAgentBaseUrl(),
    getAccessToken: getCapabilityAccessToken,
    state,
    getConnectionScope: () => activeAgentServer.mcpConnectionScope,
    connectionVersion: httpMcpAdapter.connectionVersion,
    hasConnections: httpMcpAdapter.hasConnections,
    getMcpServers: () => resolvedMcp.servers,
});
const cliNames = new Set(config.configuredCapabilities.map(item => item.name));
state.availableCapabilities = [
    ...capabilityCenter.list().map(({ name, description }) => ({
        name, description, kind: cliNames.has(name) ? "cli" : "tool",
    })),
    ...resolvedMcp.servers.filter(server => config.builtinMcpServers.includes(server.name))
        .map(({ name }) => ({ name, kind: "mcp" })),
];
const pageContextService = createPageContextService({ eventBus });
let activeAgentServer = config.agentServer;
let discoveredAgentServers = [];
const availableAgentServers = () => presentRunnableAgentServers({
    discovered: discoveredAgentServers,
    configured: config.agentServers,
});
const listedAgentServers = () => presentListedAgentServers({
    discovered: discoveredAgentServers,
    configured: config.agentServers,
});
const syncListedAgentServers = () => {
    state.agentServers = listedAgentServers();
};
resetRuntimeForAgent(state, { agentServers: listedAgentServers(), activeAgentName: activeAgentServer.name });
const permissionService = createPermissionService({ state, eventBus, config, timeoutMs: config.permissionRequestTimeoutMs });
activeAcpClient = createActiveAcpAdapter(activeAgentServer, sharedWorkspacePath);

const acpAdapter = {
    get agentId() {
        return activeAcpClient.agentId;
    },
    get runtime() {
        return activeAcpClient.runtime;
    },
    request(method, params) {
        return activeAcpClient.request(method, params);
    },
    notify(method, params) {
        return activeAcpClient.notify(method, params);
    },
    abandonSessionPrompts(sessionId) {
        return activeAcpClient.abandonSessionPrompts?.(sessionId) ?? 0;
    },
};
const auditLogger = createAuditLogger({ cwd: config.cwd, debug: config.debug });
const contextAssembler = createContextAssembler({ state });
const sessionManager = createSessionManager({
    adapter: acpAdapter,
    eventBus,
    state,
    config,
    auditLogger,
    permissionService,
    capabilitySessionIntegration,
});
const sessionTitleStore = await createSessionTitleStore({
    filePath: join(config.rootDir, "session-titles.json"),
    hiddenPromptTexts: [config.memoryTuningPrompt, config.slowCardAnalysisPrompt],
});
// esbuild replaces this comparison with a literal and omits the archive from release bundles.
let traceArchive;
let traceObserver;
if (process.env.MSINSIGHT_TRACE_BUILD === "debug") {
    const { TraceArchive } = await import("./observability/runTrace.ts");
    const { createTraceObserver } = await import("./observability/traceObserver.ts");
    traceArchive = TraceArchive.forHost(config.rootDir);
    traceObserver = createTraceObserver(traceArchive, state, config.captureTraceContent);
}
const sessionService = createSessionService({
    projectStore,
    actionStore,
    analysis,
    citationService,
    traceArchive,
    titleStore: sessionTitleStore,
    acpClient: acpAdapter,
    config,
    eventBus,
    state,
    sessionManager,
    capabilitySessionIntegration,
    permissionService,
});
chatService = createChatService({
    projectStore,
    actionStore,
    analysis,
    citationCorrelation,
    citationService,
    traceObserver,
    acpAdapter,
    eventBus,
    workspaceCorrelation,
    sessionService,
    state,
    sessionManager,
    contextAssembler,
    frontendCommandService,
    permissionService,
    // Use the active runtime's decrypted configuration, including after a successful reload.
    getPromptConfigurationError: () => activeAgentServer.name === "msinsight-native"
        ? getNativeConfigurationError({ ...process.env, ...activeAgentServer.env })
        : undefined,
    systemPrompt: config.systemPrompt,
    memoryTuningPrompt: config.memoryTuningPrompt,
    slowCardAnalysisPrompt: config.slowCardAnalysisPrompt,
});

const cloneRuntimeConfig = () => ({
    ...config,
    agentServers: [...config.agentServers],
    defaultAllowlist: { ...config.defaultAllowlist, extraPaths: [...(config.defaultAllowlist?.extraPaths ?? [])] },
    extraAllowlistPaths: [...(config.extraAllowlistPaths ?? [])],
});

const restoreRuntimeConfig = (previousConfig) => {
    Object.keys(config).forEach((key) => delete config[key]);
    Object.assign(config, previousConfig);
};

const reloadRuntime = async ({ activeAgentName, persistActiveAgent = false, reloadFromDisk = false, broadcast = true } = {}) => withRuntimeReload(state, async () => {
    frontendCommandService.cancelAll("runtime_reloading");
    const previousConfig = cloneRuntimeConfig();
    const previousAgentServer = activeAgentServer;
    const previousClient = activeAcpClient;
    const previousState = snapshotRuntimeState(state);
    const previousClientMessages = [];
    const nextClientMessages = [];
    let nextClient;

    activeAcpMessageBuffer = previousClientMessages;
    try {
        if (reloadFromDisk) {
            reloadConfig();
            config.cwd = sharedWorkspacePath;
        }
        const requestedAgentName = String(activeAgentName ?? config.activeAgentName ?? "").trim();
        const nextAgentServer = resolveAgentServer(requestedAgentName, availableAgentServers());
        if (!nextAgentServer) throw new Error("agent is unavailable");

        nextClient = createActiveAcpAdapter(nextAgentServer, sharedWorkspacePath, { autoConnect: false });
        stagedAcpMessageBuffers.set(nextClient, nextClientMessages);
        permissionService.updateTimeout(config.permissionRequestTimeoutMs);
        permissionService.resetRuntime();
        // RAG status, SSE subscriptions and GET /state may run while initialize awaits ACP.
        state.publicBeforeReload = publicState(state);
        resetRuntimeForAgent(state, { agentServers: listedAgentServers(), activeAgentName: nextAgentServer.name });
        state.activeContext = previousState.activeContext;
        if (shuttingDown) throw new Error("Host is shutting down");
        nextClient.connect();
        await chatService.initialize({ targetAdapter: nextClient, broadcast: false, refreshSessions: false });
        if (shuttingDown) throw new Error("Host is shutting down");
        if (!state.initialized) throw new Error(state.agentError ?? "ACP agent initialization failed");
        activeAcpMessageBuffer = undefined;
        stagedAcpMessageBuffers.delete(nextClient);
        activeAcpClient = nextClient;
        activeAgentServer = nextAgentServer;
        config.agentServer = nextAgentServer;
        config.activeAgentName = nextAgentServer.name;
        for (const message of nextClientMessages) chatService?.handleAcpNotification(message);
        await sessionService.refreshSessions();
        if (persistActiveAgent) {
            saveActiveAgent(nextAgentServer.name);
            config.requestedActiveAgentName = nextAgentServer.name;
        }
        state.publicBeforeReload = undefined;
        analysis.turns.reset();
        try {
            await previousClient.disconnect();
        } catch (disconnectError) {
            console.warn(`Failed to disconnect previous ACP adapter: ${disconnectError.message}`);
        }
        // 新 Agent 接管后再释放旧 MCP 协议状态；切换失败时 catch 分支仍保留旧连接。
        capabilityAccessToken = randomUUID();
        capabilitySessionIntegration.reset();
        citationCorrelation.reset();
        actionStore.reset();
        await httpMcpAdapter.close();
        if (broadcast) eventBus.broadcast({ type: "state", state: publicState(state) });
        return { ok: true };
    } catch (error) {
        const failedClient = nextClient && nextClient !== previousClient ? nextClient : undefined;
        if (nextClient) stagedAcpMessageBuffers.delete(nextClient);
        activeAcpClient = previousClient;
        activeAgentServer = previousAgentServer;
        restoreRuntimeConfig(previousConfig);
        permissionService.updateTimeout(config.permissionRequestTimeoutMs);
        restoreRuntimeState(state, previousState);
        state.publicBeforeReload = undefined;
        activeAcpMessageBuffer = undefined;
        for (const message of previousClientMessages) chatService?.handleAcpNotification(message);
        if (broadcast) eventBus.broadcast({ type: "state", state: publicState(state) });
        try {
            await failedClient?.disconnect?.();
        } catch (disconnectError) {
            console.warn(`Failed to disconnect failed ACP adapter: ${disconnectError.message}`);
        }
        throw error;
    } finally {
        if (activeAcpMessageBuffer === previousClientMessages) activeAcpMessageBuffer = undefined;
        if (nextClient) stagedAcpMessageBuffers.delete(nextClient);
    }
});

let agentRefreshPromise;
const logAgentDiscoveryResults = (label, results) => {
    for (const { candidate, available, reason, message, elapsedMs } of results) {
        const status = available ? "available" : reason;
        const details = {
            id: candidate.id,
            name: candidate.config.name,
            command: candidate.config.command,
            args: candidate.config.args ?? [],
            status,
            elapsedMs,
        };
        if (message) details.message = message;
        console.log(`ACP agent ${label} probe: ${JSON.stringify(details)}`);
    }
};

const refreshDiscoveredAgents = async () => {
    if (agentRefreshPromise) return agentRefreshPromise;
    const runRefresh = async () => {
        const refreshDiscoveryId = randomUUID();
        const previousConfig = cloneRuntimeConfig();
        const previousDiscovered = discoveredAgentServers;
        let runtimeChanged = false;
        state.agentDiscoveryLoading = true;
        eventBus.broadcast({ type: "agent_discovery_started", discoveryId: refreshDiscoveryId });
        try {
            reloadConfig();
            config.cwd = sharedWorkspacePath;
            permissionService.updateTimeout(config.permissionRequestTimeoutMs);
            const excludedLaunchKeys = new Set(config.configuredAgentServers.map(agentLaunchKey));
            const discovery = await discoverAgents({ cwd: config.cwd, excludedLaunchKeys });
            logAgentDiscoveryResults("refresh", discovery.results);
            discoveredAgentServers = discovery.agentServers;

            const nextServers = availableAgentServers();
            const currentAgent = nextServers.find(({ name }) => name === activeAgentServer.name);
            const requestedAgent = resolveAgentServer(config.requestedActiveAgentName, nextServers);
            const nextAgent = currentAgent ?? requestedAgent ?? config.agentServer;
            if (nextAgent && (nextAgent.name !== activeAgentServer.name || !sameAgentLaunch(nextAgent, activeAgentServer))) {
                await reloadRuntime({ activeAgentName: nextAgent.name, broadcast: false });
                runtimeChanged = true;
            } else {
                syncListedAgentServers();
            }

            console.log(`ACP agent refresh completed: available=${discoveredAgentServers.map(({ name }) => name).join(", ") || "none"}`);
            console.log(`ACP agent refresh available configs: ${JSON.stringify(discoveredAgentServers.map(agentConfigForLog))}`);
            return { ok: true, runtimeChanged, discoveryId: refreshDiscoveryId };
        } catch (error) {
            discoveredAgentServers = previousDiscovered;
            restoreRuntimeConfig(previousConfig);
            permissionService.updateTimeout(config.permissionRequestTimeoutMs);
            syncListedAgentServers();
            throw error;
        } finally {
            state.agentDiscoveryLoading = false;
            syncListedAgentServers();
            eventBus.broadcast({ type: "agent_discovery_completed", runtimeChanged, discoveryId: refreshDiscoveryId });
        }
    };
    agentRefreshPromise = (async () => {
        try {
            return await runRefresh();
        } finally {
            agentRefreshPromise = undefined;
        }
    })();
    return agentRefreshPromise;
};

const agentService = {
    list() {
        return {
            activeAgentName: activeAgentServer.name,
            agentServers: listedAgentServers().map(({ name, available }) => ({ name, available })),
            discoveryLoading: state.agentDiscoveryLoading,
        };
    },

    async switchAgent(name) {
        if (state.agentDiscoveryLoading) {
            return errorResult(
                "agent_discovery_in_progress",
                "Wait for Agent discovery to finish before switching Agents",
                409,
            );
        }
        const nextAgentServer = resolveAgentServer(String(name ?? "").trim(), availableAgentServers());
        if (!nextAgentServer) {
            return errorResult(
                "agent_unavailable",
                `Agent '${String(name ?? "").trim()}' is not available in the current configuration or discovery results`,
                400,
            );
        }
        if (nextAgentServer.name === activeAgentServer.name) {
            return { ok: true, ...this.list() };
        }

        try {
            await reloadRuntime({ activeAgentName: nextAgentServer.name, persistActiveAgent: true });
            return { ok: true, ...this.list() };
        } catch (error) {
            if (error.code === "agent_busy") {
                return errorResult("agent_busy", "Wait for pending session operations to finish before switching Agents", 409);
            }
            return errorResult(
                "agent_switch_failed",
                `Failed to start Agent '${nextAgentServer.name}'`,
                502,
                { cause: errorCause(error) },
            );
        }
    },

    async refreshAgents() {
        if (isBusy(state)) {
            return errorResult(
                "agent_busy",
                "Agent discovery cannot run while a message or permission request is pending",
                409,
            );
        }
        try {
            return await refreshDiscoveredAgents();
        } catch (error) {
            return errorResult(
                "agent_discovery_failed",
                "Automatic Agent discovery did not complete successfully",
                500,
                { cause: errorCause(error) },
            );
        }
    },
};

// Startup discovery skips configured launches. Removing the last alias makes its catalog entry eligible again.
const probeUncoveredLaunch = async (launchKey) => {
    if (!autoDiscoveryEnabled || config.configuredAgentServers.some((agent) => agentLaunchKey(agent) === launchKey)) return;
    const catalog = ACP_AGENT_CATALOG.filter((candidate) => agentLaunchKey(candidate.config) === launchKey);
    if (!catalog.length) return;
    try {
        const discovery = await discoverAgents({ cwd: config.cwd, catalog });
        discoveredAgentServers = discoveredAgentServers.filter((agent) => agentLaunchKey(agent) !== launchKey)
            .concat(discovery.agentServers);
    } catch (error) {
        // A probe failure must not undo a committed removal.
        console.warn(`Agent discovery after removal failed: ${error.message}`);
    }
};

const agentConfigService = createAgentConfigService({
    rootDir: config.rootDir,
    state,
    getDiscoveredAgents: () => discoveredAgentServers,
    getConfiguredAgents: () => config.configuredAgentServers,
    onAgentRemoved: async (name, launchKey) => {
        config.configuredAgentServers = config.configuredAgentServers.filter((agent) => agent.name !== name);
        config.agentServers = config.agentServers.filter((agent) => agent.name !== name);
        await probeUncoveredLaunch(launchKey);
        syncListedAgentServers();
    },
    secretCrypto,
    reloadRuntime: async (snapshot) => reloadRuntime({ activeAgentName: snapshot.activeAgentName, reloadFromDisk: true }),
});

// Export sources are deliberately separate from the active chat adapter/state.
const sessionBatchExportService = createSessionBatchExportService({
    listAgents: availableAgentServers,
    resolveTitle: sessionTitleStore.resolve,
    openSource: async (agentServer, { signal } = {}) => {
        const source = await createSessionExportSource({
            signal,
            hiddenPromptTexts: [config.memoryTuningPrompt, config.slowCardAnalysisPrompt],
            agentServer: withHostEnv(agentServer),
            cwd: sharedWorkspacePath,
            requestTimeoutMs: config.requestTimeoutMs,
        });
        return {
            ...source,
            load: (sessionId) => {
                if (state.activeAgentName === agentServer.name && state.sessionContexts.get(sessionId)?.pendingPrompt) {
                    throw Object.assign(new Error("Session is generating a reply; retry after it finishes"), { code: "session_export_busy" });
                }
                return source.load(sessionId);
            },
        };
    },
    config,
});

const server = createApp({
    sessionBatchExportService,
    agentService,
    eventBus,
    chatService,
    sessionService,
    state,
    permissionService,
    agentConfigService,
    pageContextService,
    frontendCommandService,
    capabilityCenter,
    httpMcpAdapter,
    capabilityToken: config.capabilityToken,
    nativeCapabilityToken: nativeCapabilityAccessToken,
    artifactService,
    allowedOrigins: config.allowedOrigins,
});

let shutdownPromise;
let shuttingDown = false;
const shutdown = (exitCode = 0) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
        frontendCommandService.dispose();
        await sessionBatchExportService.dispose();
        analysis.close();
        await ragService.close();
        await httpMcpAdapter.close();
        eventBus.close();
        await new Promise((done) => {
            if (!server.listening) return done();
            server.close(() => done());
        });
        server.closeAllConnections?.();
        await activeAcpClient?.disconnect?.().catch((error) => {
            console.warn(`Failed to disconnect ACP adapter: ${error.message}`);
        });
        traceArchive?.close();
        process.exitCode = exitCode;
    })();
    return shutdownPromise;
};

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => void shutdown(0));
}

const listen = () => new Promise((resolveListen, rejectListen) => {
    const onListening = () => {
        server.off("error", onError);
        resolveListen();
    };
    const onError = (error) => {
        server.off("listening", onListening);
        rejectListen(error);
    };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(config.port, config.host);
});

let listening = false;
try {
    await listen();
    listening = true;
    console.log(`ACP web extracted API: http://${config.host}:${config.port}/`);
    console.log(`Agent: ${config.activeAgentName} (${config.agentServer.command} ${config.agentServer.args.join(" ")})`);
} catch (error) {
    console.error(`Failed to start HTTP server: ${error.message}`);
    await shutdown(1);
}

server.on("error", (error) => {
    console.error(`HTTP server failed: ${error.message}`);
    void shutdown(1);
});

if (listening && !shuttingDown) void ragService.start();

if (listening && !shuttingDown && autoDiscoveryEnabled) {
    try {
        const excludedLaunchKeys = new Set(config.configuredAgentServers.map(agentLaunchKey));
        const discovery = await discoverAgents({ cwd: config.cwd, excludedLaunchKeys });
        if (shuttingDown) throw new Error("Host is shutting down");
        logAgentDiscoveryResults("discovery", discovery.results);
        discoveredAgentServers = discovery.agentServers;
        syncListedAgentServers();
        const discoveredActive = resolveAgentServer(config.requestedActiveAgentName, availableAgentServers());
        if (discoveredActive && !sameAgentLaunch(discoveredActive, activeAgentServer)) {
            await reloadRuntime({ activeAgentName: discoveredActive.name, broadcast: false });
        } else {
            await chatService.initialize({ broadcast: false });
        }
        console.log(`ACP agent discovery completed: available=${discoveredAgentServers.map(({ name }) => name).join(", ") || "none"}`);
        console.log(`ACP agent discovery available configs: ${JSON.stringify(discoveredAgentServers.map(agentConfigForLog))}`);
    } catch (error) {
        console.warn(`ACP agent discovery failed: ${error.message}`);
        if (!shuttingDown) await chatService.initialize({ broadcast: false });
    } finally {
        state.agentDiscoveryLoading = false;
        syncListedAgentServers();
        eventBus.broadcast({ type: "agent_discovery_completed", runtimeChanged: true, discoveryId: randomUUID() });
    }
} else if (listening && !shuttingDown) {
    await chatService.initialize();
}

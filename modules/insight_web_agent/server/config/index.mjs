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
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { withAgentIdentity } from "../services/agentIdentityService.mjs";
import { presentRunnableAgentServers, resolveAgentServer } from "../services/agentDiscoveryService.mjs";
import { fixedRagPaths } from "../services/rag/runtimePaths.mjs";
import { initLogger } from "../utils/logger.mjs";
import { loadCapabilityCenterConfig } from "./capabilityCenterConfig.mjs";
import { bundledProfilerPython, loadMcpServers, readCapabilityDocument } from "./mcpConfig.mjs";
import { renderMemoryTuningPrompt } from "./memoryTuningPrompt.mjs";
import { createSecretCrypto, decryptEnv, migratePersistedSecrets, nativeApiKeyAad } from "../security/secretCrypto.mjs";

const NATIVE_CONFIG_FILE = "msinsight-native.json";
const AGENT_SERVERS_CONFIG_FILE = "agent-servers.json";
const CAPABILITY_CENTER_CONFIG_FILE = "capability-center.json";
const DEFAULT_AGENT_SERVERS_CONFIG = { agentServers: [] };
const DEFAULT_NATIVE_CONFIG = {
    schemaVersion: 1,
    provider: "openai-compatible",
    model: "deepseek-flash",
    models: [{ id: "deepseek-flash", name: "DeepSeek-V4.1-Flash" }],
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    contextBudgetTokens: 200000,
    autoCompactThreshold: 80,
};

const defaultRootDir = (() => {
    const entryDir = dirname(resolve(process.argv[1] ?? "."));
    return basename(entryDir) === "server" ? dirname(entryDir) : entryDir;
})();
const fixedProductRagPaths = fixedRagPaths(process.argv[1] ?? join(defaultRootDir, "index.mjs"));

const parseCliOptions = (args) => {
    const options = {};
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === "--path") {
            options.path = args[index + 1];
            index += 1;
            continue;
        }
        if (arg.startsWith("--path=")) {
            options.path = arg.slice("--path=".length);
            continue;
        }
        if (arg === "--resource-path") {
            options.resourcePath = args[index + 1];
            index += 1;
            continue;
        }
        if (arg.startsWith("--resource-path=")) {
            options.resourcePath = arg.slice("--resource-path=".length);
            continue;
        }
        if (arg === "--port") {
            options.port = args[index + 1];
            index += 1;
            continue;
        }
        if (arg.startsWith("--port=")) {
            options.port = arg.slice("--port=".length);
            continue;
        }
        if (arg === "--host") {
            options.host = args[index + 1];
            index += 1;
            continue;
        }
        if (arg.startsWith("--host=")) {
            options.host = arg.slice("--host=".length);
            continue;
        }
        if (arg === "--allowed-origin") {
            options.allowedOrigins = [...(options.allowedOrigins ?? []), args[index + 1]];
            index += 1;
            continue;
        }
        if (arg.startsWith("--allowed-origin=")) {
            options.allowedOrigins = [...(options.allowedOrigins ?? []), arg.slice("--allowed-origin=".length)];
        }
    }
    return options;
};

const normalizeRootDir = (input) => {
    const value = String(input ?? "").trim();
    if (!value) return defaultRootDir;
    return isAbsolute(value) ? value : resolve(process.cwd(), value);
};

const normalizePort = (input, fallback) => {
    const port = Number(input ?? fallback);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : fallback;
};

const normalizeHost = (input, fallback) => {
    const host = String(input ?? "").trim();
    return host || fallback;
};

const loadJsonConfig = (configPath, label) => {
    try {
        return JSON.parse(readFileSync(configPath, "utf8").replace(/^﻿/, ""));
    } catch (error) {
        throw new Error(`Failed to load ${label} ${configPath}: ${error.message}`);
    }
};

const loadAgentServersConfig = (configPath) => loadJsonConfig(configPath, "ACP agent server config");

const loadSessionConfig = (configPath) => {
    if (!existsSync(configPath)) return {};
    return loadJsonConfig(configPath, "ACP session config");
};

const normalizeTimeout = (value, fallback) => {
    const timeout = Number(value ?? fallback);
    return Number.isFinite(timeout) && timeout > 0 ? timeout : fallback;
};

const normalizeDefaultAllowlistConfig = (config = {}) => ({
    includeDocsRoot: false,
    includeAgentWorkspaceRoot: config.includeAgentWorkspaceRoot !== false,
    includeProjectRoot: config.includeProjectRoot !== false,
    extraPaths: Array.isArray(config.extraPaths) ? config.extraPaths.map(String) : [],
});

const normalizePositiveInteger = (value, fallback) => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
};

const normalizeRagConfig = (config = {}) => ({
    enabled: config.enabled !== false,
    failOpen: config.failOpen !== false,
    debug: config.debug === true,
    topK: normalizePositiveInteger(config.topK, 5),
    maxContextChars: normalizePositiveInteger(config.maxContextChars, 100000),
    ...fixedProductRagPaths,
});

const normalizeSessionConfig = (config = {}) => ({
    requestTimeoutMs: normalizeTimeout(config.requestTimeoutMs, 30000),
    promptRequestTimeoutMs: normalizeTimeout(config.promptRequestTimeoutMs, 5 * 60 * 1000),
    permissionRequestTimeoutMs: normalizeTimeout(config.permissionRequestTimeoutMs, 5 * 60 * 1000),
    defaultAllowlist: normalizeDefaultAllowlistConfig(config.defaultAllowlist),
    rag: config.rag && typeof config.rag === "object" && !Array.isArray(config.rag) ? config.rag : {},
});

const mergeSessionConfig = (sessionConfig, env) => ({
    ...sessionConfig,
    requestTimeoutMs: normalizeTimeout(env.ACP_REQUEST_TIMEOUT_MS, sessionConfig.requestTimeoutMs),
    promptRequestTimeoutMs: normalizeTimeout(env.ACP_PROMPT_REQUEST_TIMEOUT_MS, sessionConfig.promptRequestTimeoutMs),
    permissionRequestTimeoutMs: normalizeTimeout(env.ACP_PERMISSION_REQUEST_TIMEOUT_MS, sessionConfig.permissionRequestTimeoutMs),
});

const sessionConfigPathForRoot = (rootDir) => join(rootDir, "acp-session-conf.json");
const agentServersConfigPathForRoot = (rootDir) => join(rootDir, AGENT_SERVERS_CONFIG_FILE);
const nativeConfigPathForRoot = (rootDir) => join(rootDir, NATIVE_CONFIG_FILE);
const capabilityCenterConfigPathForRoot = (rootDir) => join(rootDir, CAPABILITY_CENTER_CONFIG_FILE);

const ensureJsonConfig = ({ target, bundled, fallback, label }) => {
    if (existsSync(target)) return target;
    const value = existsSync(bundled) ? loadJsonConfig(bundled, label) : fallback;
    try {
        writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    } catch (error) {
        // Another server process may have created the file after the existence check.
        if (error?.code !== "EEXIST") throw error;
    }
    return target;
};

const ensureRuntimeConfigFiles = (rootDir, resourceDir) => {
    mkdirSync(rootDir, { recursive: true });
    ensureJsonConfig({
        target: agentServersConfigPathForRoot(rootDir),
        bundled: agentServersConfigPathForRoot(resourceDir),
        fallback: DEFAULT_AGENT_SERVERS_CONFIG,
        label: "ACP agent server config",
    });
    ensureJsonConfig({
        target: nativeConfigPathForRoot(rootDir),
        bundled: nativeConfigPathForRoot(resourceDir),
        fallback: DEFAULT_NATIVE_CONFIG,
        label: "native agent config",
    });
};

const loadResolvedSessionConfig = (rootDir, env) => mergeSessionConfig(
    normalizeSessionConfig(loadSessionConfig(sessionConfigPathForRoot(rootDir))),
    env,
);

const loadResolvedAgentServersConfig = (rootDir) => loadAgentServersConfig(agentServersConfigPathForRoot(rootDir));

const filterAvailableAllowlistPaths = (paths = []) => paths.filter((path) => String(path ?? "").trim());

const resolveExtraAllowlistPaths = (rootDir, paths = []) => filterAvailableAllowlistPaths(paths).map((path) => (
    isAbsolute(path) ? path : resolve(rootDir, path)
));

const createSessionConfigPaths = (rootDir, sessionConfig) => ({
    sessionConfigPath: sessionConfigPathForRoot(rootDir),
    extraAllowlistPaths: resolveExtraAllowlistPaths(rootDir, sessionConfig.defaultAllowlist.extraPaths),
});

const createResolvedSessionConfig = (rootDir, env) => {
    const sessionConfig = loadResolvedSessionConfig(rootDir, env);
    return {
        ...sessionConfig,
        ...createSessionConfigPaths(rootDir, sessionConfig),
    };
};

const createResolvedAgentConfig = (rootDir) => {
    const agentServersConfigPath = agentServersConfigPathForRoot(rootDir);
    return {
        agentServersConfigPath,
        agentServersConfig: loadResolvedAgentServersConfig(rootDir),
    };
};

const loadRuntimeConfigBundle = (rootDir, env) => {
    const resolvedSessionConfig = createResolvedSessionConfig(rootDir, env);
    const resolvedAgentConfig = createResolvedAgentConfig(rootDir);
    return {
        ...resolvedSessionConfig,
        ...resolvedAgentConfig,
    };
};

const readRuntimeConfigBundle = (rootDir, env) => loadRuntimeConfigBundle(rootDir, env);

// Prompt 文件可携带 OpenCode 风格的 YAML frontmatter 元数据；注入会话的只应是正文。
const PROMPT_FRONTMATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

const stripLeadingFrontmatter = (text) => text.replace(PROMPT_FRONTMATTER_PATTERN, "");

const loadPrompt = (resourceDir, fileName) => {
    const filePath = join(resourceDir, "prompts", fileName);
    if (!existsSync(filePath)) return "";
    try {
        return stripLeadingFrontmatter(readFileSync(filePath, "utf8").replace(/^﻿/, "")).trim();
    } catch (error) {
        console.warn(`Failed to load prompt ${filePath}: ${error.message}`);
        return "";
    }
};

const normalizeAgentServers = (servers) => {
    if (!Array.isArray(servers)) return [];
    return servers.map((server) => ({
        name: String(server?.name ?? "").trim(),
        command: String(server?.command ?? "").trim(),
        args: Array.isArray(server?.args) ? server.args.map(String) : [],
        env: normalizeEnv(server?.env),
        ...(server?.mcpConnectionScope === "session" ? { mcpConnectionScope: "session" } : {}),
    })).filter((server) => server.name && server.command);
};

const normalizeEnv = (env) => {
    if (!env || typeof env !== "object" || Array.isArray(env)) return {};
    return Object.fromEntries(Object.entries(env)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [String(key), String(value)]));
};

const cliOptions = parseCliOptions(process.argv.slice(2));
const rootDir = normalizeRootDir(cliOptions.path ?? process.env.ACP_ROOT ?? defaultRootDir);
const resourceDir = normalizeRootDir(cliOptions.resourcePath ?? process.env.ACP_RESOURCE_ROOT ?? defaultRootDir);
export const secretCrypto = createSecretCrypto();

const writeJsonAtomic = (path, value) => {
    const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
        renameSync(tempPath, path);
    } catch (error) {
        rmSync(tempPath, { force: true });
        throw error;
    }
};

const writeJsonConfig = (path, value) => {
    writeJsonAtomic(path, value);
};

const loadCapabilityCenter = (configPath, resourceDir, env) => {
    const bundledPath = capabilityCenterConfigPathForRoot(resourceDir);
    const empty = { schemaVersion: 1, capabilities: [], mcpServers: {} };
    let bundled = empty;
    if (bundledPath !== configPath && existsSync(bundledPath)) {
        try {
            bundled = readCapabilityDocument(bundledPath);
        } catch {
            console.warn("Bundled capability-center.json is unreadable.");
        }
    }
    let document;
    let configuredCapabilities;
    try {
        ensureJsonConfig({ target: configPath, bundled: bundledPath, fallback: empty, label: "capability center" });
        document = readCapabilityDocument(configPath);
        configuredCapabilities = loadCapabilityCenterConfig({ document, resourceDir, env });
    } catch {
        console.warn("Cannot load capability-center.json; using bundled defaults.");
        document = undefined;
        try {
            configuredCapabilities = loadCapabilityCenterConfig({ document: bundled, resourceDir, env });
        } catch {
            configuredCapabilities = [];
            console.warn("Bundled CLI configuration is invalid; using built-in tools only.");
        }
    }
    const { configured: configuredMcpServers, migrated } = loadMcpServers(document?.mcpServers, secretCrypto);
    if (migrated) {
        try {
            writeJsonAtomic(configPath, { ...document, mcpServers: migrated });
        } catch {
            console.warn("Could not persist MCP credential migration; check capability-center.json permissions.");
        }
    }
    // A malformed or disabled user override must never activate a different server of the same name.
    if (!Object.hasOwn(document?.mcpServers ?? {}, "msprof-mcp") && bundled?.mcpServers?.["msprof-mcp"]) {
        const defaults = loadMcpServers({ "msprof-mcp": bundled.mcpServers["msprof-mcp"] }, secretCrypto);
        Object.assign(configuredMcpServers, defaults.configured);
    }
    const profiler = configuredMcpServers["msprof-mcp"];
    let builtinMcpServers = [];
    if (profiler?.command === "${MSINSIGHT_BUNDLED_PYTHON}") {
        const python = bundledProfilerPython(resourceDir);
        if (python) {
            configuredMcpServers["msprof-mcp"] = { ...profiler, command: python };
            builtinMcpServers = ["msprof-mcp"];
        } else {
            delete configuredMcpServers["msprof-mcp"];
        }
    }
    return { configuredCapabilities, configuredMcpServers, builtinMcpServers };
};

const createRuntimeConfig = (rootDir, resourceDir, env, startupCapabilityCenter) => {
    ensureRuntimeConfigFiles(rootDir, resourceDir);
    const nativeConfigPath = nativeConfigPathForRoot(rootDir);
    const capabilityCenterConfigPath = capabilityCenterConfigPathForRoot(rootDir);
    const { configuredCapabilities, configuredMcpServers, builtinMcpServers } = startupCapabilityCenter
        ?? loadCapabilityCenter(capabilityCenterConfigPath, resourceDir, env);
    const nativeConfig = loadJsonConfig(nativeConfigPath, "native agent config");
    const {
        agentServersConfigPath,
        agentServersConfig,
        sessionConfigPath,
        requestTimeoutMs,
        promptRequestTimeoutMs,
        permissionRequestTimeoutMs,
        defaultAllowlist,
        extraAllowlistPaths,
        rag,
    } = readRuntimeConfigBundle(rootDir, env);
    const migrated = migratePersistedSecrets({
        nativeConfig,
        agentServersConfig,
        nativeConfigPath,
        agentServersConfigPath,
        writeJson: writeJsonConfig,
        crypto: secretCrypto,
    });
    const persistedNative = migrated.nativeConfig;
    const configuredAgentServers = normalizeAgentServers(migrated.agentServersConfig.agentServers)
        .filter(({ name }) => name !== "msinsight-native")
        .map((server) => withAgentIdentity({
            ...server,
            env: decryptEnv(server.env, server.name, secretCrypto),
        }, "configured"));
    const builtinAgentServer = withAgentIdentity({
        name: "msinsight-native",
        command: process.execPath,
        args: ["server/native-agent/index.mjs"],
        env: {
            MSINSIGHT_NATIVE_CONFIG_PATH: nativeConfigPath,
            MSINSIGHT_NATIVE_PROVIDER: String(persistedNative.provider ?? "openai"),
            MSINSIGHT_NATIVE_MODEL: String(persistedNative.model ?? ""),
            MSINSIGHT_NATIVE_BASE_URL: String(persistedNative.baseUrl ?? ""),
            MSINSIGHT_NATIVE_API_KEY: secretCrypto.openAtRest(persistedNative.apiKey, nativeApiKeyAad()),
            MSINSIGHT_NATIVE_COMPACTION_INPUT_BUDGET: String(persistedNative.contextBudgetTokens ?? 200000),
            MSINSIGHT_NATIVE_COMPACTION_THRESHOLD: String(persistedNative.autoCompactThreshold ?? 80),
        },
    }, "builtin");
    const agentServers = [builtinAgentServer, ...configuredAgentServers];
    const requestedActiveAgentName = env.ACP_AGENT ?? migrated.agentServersConfig.activeAgent ?? agentServers[0]?.name;
    const agentServer = resolveAgentServer(
        requestedActiveAgentName,
        presentRunnableAgentServers({ configured: agentServers }),
    ) ?? agentServers[0];
    const port = normalizePort(cliOptions.port ?? env.PORT, 9090);
    const host = normalizeHost(cliOptions.host ?? env.HOST, "127.0.0.1");
    const capabilityToken = String(env.ACP_CAPABILITY_TOKEN ?? "").trim();
    const allowedOrigins = (cliOptions.allowedOrigins ?? String(env.ACP_ALLOWED_ORIGINS ?? "").split(","))
        .map((origin) => String(origin ?? "").trim().replace(/\/$/, ""))
        .filter(Boolean);

    if (!capabilityToken) {
        throw new Error("ACP_CAPABILITY_TOKEN is required");
    }

    if (!agentServer) {
        throw new Error(`No ACP agent servers configured in ${agentServersConfigPath}`);
    }

    return {
        rootDir,
        resourceDir,
        agentServersConfigPath,
        sessionConfigPath,
        agentServers,
        configuredAgentServers,
        builtinAgentServer,
        builtinAgentConfig: persistedNative,
        nativeConfigPath,
        configuredCapabilities,
        configuredMcpServers,
        builtinMcpServers,
        activeAgentName: agentServer.name,
        agentServer,
        host,
        captureTraceContent: process.env.MSINSIGHT_TRACE_BUILD === "debug"
            && ["127.0.0.1", "::1", "localhost"].includes(host) && env.INSIGHT_TRACE_CONTENT !== "0",
        port,
        capabilityToken,
        allowedOrigins,
        cwd: env.ACP_CWD ?? join(rootDir, "agent-workspace"),
        debug: env.ACP_DEBUG === "1",
        defaultModel: env.ACP_MODEL,
        systemPrompt: loadPrompt(resourceDir, "system.md"),
        memoryTuningPrompt: renderMemoryTuningPrompt(loadPrompt(resourceDir, "memory-tuning-assistant.md"), {
            capabilities: configuredCapabilities,
        }),
        slowCardAnalysisPrompt: loadPrompt(resourceDir, "slow-card-analysis-assistant.md"),
        requestTimeoutMs,
        promptRequestTimeoutMs,
        permissionRequestTimeoutMs,
        defaultAllowlist,
        extraAllowlistPaths,
        rag: normalizeRagConfig(rag),
        requestedActiveAgentName,
    };
};

initLogger({ rootDir, port: normalizePort(cliOptions.port ?? process.env.PORT, 9090) });
export const config = createRuntimeConfig(rootDir, resourceDir, process.env);

export const reloadConfig = (env = process.env) => {
    const nextConfig = createRuntimeConfig(rootDir, resourceDir, env, config);
    Object.keys(config).forEach((key) => delete config[key]);
    Object.assign(config, nextConfig);
    return config;
};

export const saveActiveAgent = (name) => {
    const currentConfig = loadResolvedAgentServersConfig(config.rootDir);
    const nextConfig = { ...currentConfig, activeAgent: name };
    writeJsonAtomic(config.agentServersConfigPath, nextConfig);
};

if (!process.env.ACP_AGENT
    && config.requestedActiveAgentName
    && config.requestedActiveAgentName !== config.agentServer.name
    && !/\(auto\)$/i.test(config.requestedActiveAgentName)) {
    console.warn(`Configured active agent "${config.requestedActiveAgentName}" is unavailable; using "${config.agentServer.name}".`);
}

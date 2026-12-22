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
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { presentCatalogAgents } from "./agentDiscoveryService.mjs";
import { agentLaunchKey, BUILTIN_AGENT_NAME } from "./agentIdentityService.mjs";
import { createSecretCrypto, nativeApiKeyAad, SecretCryptoError } from "../security/secretCrypto.mjs";
import { normalizeModelCatalog } from "../native-agent/config/modelCatalog.mjs";
import { isTransitEnvelope, projectSnapshot, SECRET_PLACEHOLDER } from "../security/secretProjection.mjs";
import { fetchProviderModels, modelListEndpoint } from "./modelListService.mjs";
import { isRuntimeBusy } from "./runtimeOperationService.mjs";

const AGENT_CONFIG_FILE = "agent-servers.json";
const SESSION_CONFIG_FILE = "acp-session-conf.json";
const NATIVE_CONFIG_FILE = "msinsight-native.json";
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_PROMPT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_PERMISSION_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_CONTEXT_BUDGET_TOKENS = 200000;
// 预算只有两档，避免用户填出模型实际不支持的容量。
const LONG_CONTEXT_BUDGET_TOKENS = 1000000;
const CONTEXT_BUDGET_OPTIONS = [DEFAULT_CONTEXT_BUDGET_TOKENS, LONG_CONTEXT_BUDGET_TOKENS];
const DEFAULT_AUTO_COMPACT_THRESHOLD = 80;

const normalizeApiKey = (value) => {
    const key = value.trim();
    if (/\s/.test(key)) throw new SecretCryptoError("api_key_whitespace", "API key cannot contain whitespace");
    return key;
};

export const createAgentConfigService = ({
    rootDir,
    state = {},
    beforeReload,
    reloadRuntime,
    onAgentRemoved,
    tempId = randomUUID,
    getDiscoveredAgents,
    getConfiguredAgents,
    secretCrypto = createSecretCrypto(),
    modelListFetch = globalThis.fetch,
    modelListTimeoutMs = 10000,
} = {}) => {
    const agentConfigPath = join(rootDir, AGENT_CONFIG_FILE);
    const sessionConfigPath = join(rootDir, SESSION_CONFIG_FILE);
    const nativeConfigPath = join(rootDir, NATIVE_CONFIG_FILE);

    const readPersisted = async (serversConfig = readJson(agentConfigPath)) => {
        const [agentConfig, sessionConfig, builtinAgent] = await Promise.all([
            serversConfig,
            readOptionalJson(sessionConfigPath),
            readJson(nativeConfigPath),
        ]);
        return normalizeSnapshot(agentConfig, sessionConfig, builtinAgent);
    };

    const readSnapshot = async () => {
        const snapshot = withCatalogAgents(await readPersisted());
        return projectSnapshot(snapshot, secretCrypto);
    };

    const catalogAgents = () => presentCatalogAgents({
        discovered: getDiscoveredAgents?.() ?? [],
        configured: getConfiguredAgents?.() ?? [],
    });

    const withCatalogAgents = (snapshot) => ({
        ...snapshot,
        catalogAgents: catalogAgents().filter((agent) => !snapshot.agentServers.some((configured) => configured.name === agent.name)),
    });

    // Switches also write agent-servers.json. Block them from the first read through any rollback.
    // The update itself may still need to acquire the runtime reload lock.
    const updateServers = (operation) => async (input) => {
        if (isBusy(state) || state.agentDiscoveryLoading) return structuredError("agent_busy", "Agent is busy", 409);
        state.agentServersUpdating = true;
        try {
            return await operation(input);
        } finally {
            state.agentServersUpdating = false;
        }
    };

    const saveAgentServers = updateServers(async (input) => {
        const currentSnapshot = await readSnapshot();
        if (isRuntimeBusy(state)) return structuredError("agent_busy", "Agent is busy", 409);
        const validation = validateAgentConfig(input, currentSnapshot, catalogAgents());
        if (validation.error) return validation;
        try {
            const persisted = await readPersisted();
            const byName = new Map(persisted.agentServers.map((server) => [server.name, server]));
            validation.config.agentServers = validation.config.agentServers.map((server) => {
                const previous = byName.get(server.name);
                const env = secretCrypto.resolveIncomingEnv(server.env, previous?.env ?? {}, server.name);
                // The contract belongs to this host-configured launch, not to its editable display name.
                const keepScope = previous?.mcpConnectionScope === "session" && previous.command === server.command
                    && JSON.stringify(previous.args) === JSON.stringify(server.args)
                    && Object.keys(env).length === Object.keys(previous.env).length
                    && Object.entries(env).every(([key, value]) => previous.env[key] === value);
                return { ...server, env, ...(keepScope ? { mcpConnectionScope: "session" } : {}) };
            });
        } catch (error) {
            return secretError(error);
        }
        return saveSection({
            path: agentConfigPath,
            value: validation.config,
            readSnapshot,
            beforeReload,
            reloadRuntime,
            tempId,
            section: "agentServers",
        });
    });

    const removeAgentServer = updateServers(async (name) => {
        // Only persisted custom entries can be removed. Catalog entries are discovered independently.
        const original = await readJson(agentConfigPath);
        const servers = Array.isArray(original.agentServers) ? original.agentServers : [];
        const index = servers.findIndex((server) => String(server?.name ?? "").trim() === name);
        if (!name || name === BUILTIN_AGENT_NAME || index < 0) {
            return structuredError("agent_not_removable", "Only a configured custom agent can be removed", 400);
        }
        const savedAgent = String(original.activeAgent ?? "").trim();
        const current = state.activeAgentName || savedAgent || BUILTIN_AGENT_NAME;
        const activeAgent = current === name ? BUILTIN_AGENT_NAME : current;
        // ACP_AGENT can override the saved selection. Only replace it if its entry is removed.
        const next = { ...original, agentServers: servers.filter((_, position) => position !== index) };
        if (savedAgent === name) next.activeAgent = activeAgent;
        const snapshot = { ...await readPersisted(next), activeAgentName: activeAgent };
        if (isRuntimeBusy(state) || state.agentDiscoveryLoading) return structuredError("agent_busy", "Agent is busy", 409);
        const writeError = await writeSection(agentConfigPath, next, tempId);
        if (writeError) return writeError;
        let rollbackError;
        if (current === name) {
            try {
                await reloadRuntime?.(projectSnapshot(snapshot, secretCrypto), "agentServers");
            } catch (error) {
                // The previous client is still running. Restore its entry if possible.
                rollbackError = await writeSection(agentConfigPath, original, tempId);
                if (!rollbackError) return structuredError("agent_switch_failed", error.message, 502);
            }
        }
        // Even a failed rollback leaves the entry deleted on disk.
        await onAgentRemoved?.(name, agentLaunchKey(servers[index]));
        if (rollbackError) return { ...rollbackError, saved: true };
        return { ok: true, snapshot: projectSnapshot(withCatalogAgents(snapshot), secretCrypto) };
    });

    const saveBuiltinAgent = async (input) => {
        if (isBusy(state)) return structuredError("agent_busy", "Agent is busy", 409);
        const validation = validateBuiltinConfig(input);
        if (validation.error) return validation;
        try {
            const persisted = await readPersisted();
            validation.config.apiKey = secretCrypto.resolveIncomingSecret(
                input?.apiKey,
                persisted.builtinAgent.apiKey,
                nativeApiKeyAad(),
                normalizeApiKey,
            );
        } catch (error) {
            return secretError(error);
        }
        return saveSection({
            path: nativeConfigPath,
            value: validation.config,
            readSnapshot,
            reloadRuntime,
            tempId,
            section: "builtinAgent",
        });
    };

    const saveSessionConfig = async (input) => {
        if (isBusy(state)) return structuredError("agent_busy", "Agent is busy", 409);
        const validation = validateSessionConfigInput(input);
        if (validation.error) return validation;
        return saveSection({
            path: sessionConfigPath,
            value: validation.config,
            readSnapshot,
            reloadRuntime,
            tempId,
            section: "sessionConfig",
        });
    };

    const fetchBuiltinModels = async (input) => {
        if (!input || typeof input !== "object" || typeof input.provider !== "string"
            || typeof input.baseUrl !== "string") {
            return structuredError("validation_failed", "Invalid model list request", 400, { messageKey: "invalid_model_list_request" });
        }
        const provider = input.provider.trim();
        const baseUrl = input.baseUrl.trim();
        let endpoint;
        try {
            endpoint = modelListEndpoint(provider, baseUrl);
        } catch {
            return structuredError("model_list_unsupported", "Unsupported provider or invalid base URL", 400);
        }
        try {
            const persisted = await readJson(nativeConfigPath);
            // Placeholder reuse is endpoint-scoped, not provider-scoped: compatible adapters can share a key.
            // Never send a persisted key to a newly edited destination without explicitly entering a key.
            if (input.apiKey === SECRET_PLACEHOLDER || input.apiKey === undefined || input.apiKey === null) {
                if (endpoint.href !== modelListEndpoint((persisted.provider ?? "openai").trim(), persisted.baseUrl ?? "").href) {
                    return structuredError("secret_endpoint_changed", "Enter an API key for the changed endpoint", 400);
                }
            }
            const encrypted = secretCrypto.resolveIncomingSecret(input.apiKey, persisted.apiKey, nativeApiKeyAad());
            const apiKey = normalizeApiKey(secretCrypto.openAtRest(encrypted, nativeApiKeyAad()));
            return await fetchProviderModels({ provider, baseUrl, apiKey,
                fetchImpl: modelListFetch, timeoutMs: modelListTimeoutMs });
        } catch (error) {
            // Provider/transport/crypto messages may contain credentials or endpoints; never log or forward them.
            if (error instanceof SecretCryptoError && error.code === "api_key_whitespace") return secretError(error);
            if (error instanceof SecretCryptoError) return structuredError("model_list_secret_invalid", "API key could not be read; enter it again", 400);
            return structuredError("model_list_failed", "Could not fetch models; check settings or enter models in JSON", 502);
        }
    };

    return { readSnapshot, saveAgentServers, removeAgentServer, saveBuiltinAgent, saveSessionConfig, fetchBuiltinModels };
};

const readJson = async (path) => JSON.parse((await readFile(path, "utf8")).replace(/^﻿/, ""));

const readOptionalJson = async (path) => {
    try {
        return await readJson(path);
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
};

const normalizeSnapshot = (agentConfig = {}, sessionConfig = {}, builtinAgent = {}) => {
    const agentServers = normalizeAgentServers(agentConfig.agentServers);
    const requestedActiveAgentName = String(agentConfig.activeAgent ?? agentServers[0]?.name ?? "").trim();
    const activeAgentName = requestedActiveAgentName === BUILTIN_AGENT_NAME
        || isDiscoveredAgentName(requestedActiveAgentName)
        || agentServers.some((server) => server.name === requestedActiveAgentName)
        ? requestedActiveAgentName
        : agentServers[0]?.name ?? BUILTIN_AGENT_NAME;
    return {
        activeAgentName,
        agentServers,
        builtinAgent: normalizeBuiltinAgent(builtinAgent),
        sessionConfig: normalizeSessionConfig(sessionConfig),
    };
};

const normalizeBuiltinAgent = (config = {}) => ({
    models: normalizeModelCatalog(config).models,
    schemaVersion: 1,
    name: BUILTIN_AGENT_NAME,
    provider: String(config.provider ?? "openai").trim(),
    model: String(config.model ?? "").trim(),
    baseUrl: String(config.baseUrl ?? "").trim(),
    apiKey: isTransitEnvelope(config.apiKey) ? config.apiKey : String(config.apiKey ?? ""),
    contextBudgetTokens: normalizePositiveInteger(config.contextBudgetTokens, DEFAULT_CONTEXT_BUDGET_TOKENS),
    autoCompactThreshold: normalizePositiveInteger(config.autoCompactThreshold, DEFAULT_AUTO_COMPACT_THRESHOLD),
});

const normalizeAgentServers = (servers) => Array.isArray(servers)
    ? servers.map((server) => ({
        name: String(server?.name ?? "").trim(),
        command: String(server?.command ?? "").trim(),
        args: Array.isArray(server?.args) ? server.args.map(String) : [],
        env: normalizeEnv(server?.env),
        ...(server?.mcpConnectionScope === "session" ? { mcpConnectionScope: "session" } : {}),
    })).filter((server) => server.name && server.command)
    : [];

const normalizeEnv = (env) => {
    if (!env || typeof env !== "object" || Array.isArray(env)) return {};
    return Object.fromEntries(Object.entries(env)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [String(key), String(value)]));
};

const normalizeSessionConfig = (config = {}) => ({
    requestTimeoutMs: normalizeTimeout(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS),
    promptRequestTimeoutMs: normalizeTimeout(config.promptRequestTimeoutMs, DEFAULT_PROMPT_TIMEOUT_MS),
    permissionRequestTimeoutMs: normalizeTimeout(config.permissionRequestTimeoutMs, DEFAULT_PERMISSION_TIMEOUT_MS),
    defaultAllowlist: {
        includeDocsRoot: config.defaultAllowlist?.includeDocsRoot === true,
        includeAgentWorkspaceRoot: config.defaultAllowlist?.includeAgentWorkspaceRoot !== false,
        includeProjectRoot: config.defaultAllowlist?.includeProjectRoot !== false,
        extraPaths: Array.isArray(config.defaultAllowlist?.extraPaths) ? config.defaultAllowlist.extraPaths.map(String).filter((path) => path.trim()) : [],
    },
});

const normalizeTimeout = (value, fallback) => {
    const timeout = Number(value ?? fallback);
    return Number.isFinite(timeout) && timeout > 0 ? timeout : fallback;
};

const normalizePositiveInteger = (value, fallback) => {
    if (value === undefined || value === null || value === "") return fallback;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : value;
};

const secretError = (error) => {
    if (error instanceof SecretCryptoError) {
        return structuredError(error.code, error.message, error.status);
    }
    throw error;
};

const validateAgentConfig = (input, currentSnapshot, catalogAgents = []) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        return structuredError("validation_failed", "agent config must be an object", 400, { messageKey: "agent_config_object_required" });
    }
    const errors = [];
    const agentServers = validateAgentServers(input.agentServers, currentSnapshot, errors);
    const activeAgentName = resolvePersistedActiveAgentName(
        String(input.activeAgentName ?? "").trim(),
        agentServers,
        catalogAgents,
        errors,
    );
    const duplicateLaunch = findLaunchDuplicate(agentServers);

    if (errors.length) return structuredError("validation_failed", errors[0].message, 400, { details: errors });
    if (duplicateLaunch) {
        return structuredError(
            "duplicate_agent_launch",
            `ACP launch command duplicates configured agent: ${duplicateLaunch.existing.name}`,
            409,
            {
                conflictingAgent: duplicateLaunch.existing.name,
                duplicateAgent: duplicateLaunch.duplicate.name,
                launchKey: duplicateLaunch.launchKey,
            },
        );
    }
    return { config: { activeAgent: activeAgentName, agentServers } };
};

const validateBuiltinConfig = (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        return structuredError("validation_failed", "built-in agent config must be an object", 400, { messageKey: "builtin_config_object_required" });
    }
    const errors = [];
    let config;
    try {
        config = validateBuiltinAgent(input, errors);
    } catch (error) {
        return structuredError("validation_failed", error.message, 400);
    }
    if (errors.length) return structuredError("validation_failed", errors[0].message, 400, { details: errors });
    return { config: {
        schemaVersion: 1,
        provider: config.provider,
        model: config.model,
        models: config.models,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        contextBudgetTokens: config.contextBudgetTokens,
        autoCompactThreshold: config.autoCompactThreshold,
    } };
};

const validateSessionConfigInput = (input) => {
    const errors = [];
    const config = validateSessionConfig(input, errors);
    if (errors.length) return structuredError("validation_failed", errors[0].message, 400, { details: errors });
    return { config };
};

const validateAgentServers = (servers, currentSnapshot, errors) => {
    if (!Array.isArray(servers)) {
        errors.push({ field: "agentServers", code: "agent_servers_array_required", message: "agent servers must be an array" });
        return [];
    }

    const seen = new Set();
    const normalized = servers.map((server, index) => {
        const name = String(server?.name ?? "").trim();
        const command = String(server?.command ?? "").trim();
        const args = Array.isArray(server?.args) ? server.args.map((arg) => String(arg).trim()) : undefined;
        const env = validateEnv(server?.env, `agentServers.${index}.env`, errors);
        if (!name) {
            errors.push({ field: `agentServers.${index}.name`, code: "agent_name_required", message: "agent name is required" });
        }
        if (name === BUILTIN_AGENT_NAME) {
            errors.push({ field: `agentServers.${index}.name`, code: "agent_name_reserved", message: `${BUILTIN_AGENT_NAME} is reserved for the built-in agent` });
        }
        if (/\(auto\)$/i.test(name)) {
            errors.push({ field: `agentServers.${index}.name`, code: "agent_auto_name_reserved", message: "agent names ending in (auto) are reserved for discovered agents" });
        }
        if (seen.has(name)) {
            errors.push({ field: `agentServers.${index}.name`, code: "agent_name_duplicate", message: "agent names must be unique" });
        }
        seen.add(name);
        if (!command) {
            errors.push({ field: `agentServers.${index}.command`, code: "agent_command_required", message: "agent command is required" });
        }
        if (!Array.isArray(args)) {
            errors.push({ field: `agentServers.${index}.args`, code: "agent_args_array_required", message: "agent args must be an array" });
        } else if (args.some((arg) => arg === "")) {
            errors.push({ field: `agentServers.${index}.args`, code: "agent_arg_empty", message: "agent args cannot be empty" });
        }
        return { name, command, args: args ?? [], env };
    });

    for (const existing of currentSnapshot.agentServers) {
        if (!seen.has(existing.name)) {
            errors.push({ field: "agentServers", code: "existing_agent_immutable", messageParams: { agentName: existing.name }, message: `existing agent cannot be deleted or renamed: ${existing.name}` });
        }
    }
    return normalized;
};

const validateBuiltinAgent = (input, errors) => {
    const config = normalizeBuiltinAgent(input);
    if (!["openai", "openai-compatible", "anthropic"].includes(config.provider)) {
        errors.push({ field: "builtinAgent.provider", code: "provider_invalid", message: "provider must be openai, openai-compatible or anthropic" });
    }
    if (!config.model) {
        errors.push({ field: "builtinAgent.model", code: "model_required", message: "model is required" });
    }
    if (!config.baseUrl) {
        errors.push({ field: "builtinAgent.baseUrl", code: "base_url_required", message: "base URL is required" });
    } else if (/\s/.test(config.baseUrl)) {
        errors.push({ field: "builtinAgent.baseUrl", code: "base_url_whitespace", message: "base URL cannot contain whitespace" });
    }
    // 显式非法值必须报错，不能静默回退。
    if (!CONTEXT_BUDGET_OPTIONS.includes(config.contextBudgetTokens)) {
        errors.push({ field: "builtinAgent.contextBudgetTokens", code: "context_budget_invalid", message: "context budget must be 200000 or 1000000 tokens" });
    }
    if (!Number.isSafeInteger(config.autoCompactThreshold) || config.autoCompactThreshold < 1 || config.autoCompactThreshold > 100) {
        errors.push({ field: "builtinAgent.autoCompactThreshold", code: "compact_threshold_invalid", message: "auto compact threshold must be an integer from 1 to 100" });
    }
    return config;
};

const findLaunchDuplicate = (servers) => {
    const seen = new Map();
    for (const server of servers) {
        const key = agentLaunchKey(server);
        const existing = seen.get(key);
        if (existing) return { existing, duplicate: server, launchKey: key };
        seen.set(key, server);
    }
    return undefined;
};

const resolvePersistedActiveAgentName = (requestedName, agentServers, catalogAgents, errors) => {
    if (!requestedName) {
        errors.push({ field: "activeAgentName", code: "active_agent_required", message: "active agent is required" });
        return requestedName;
    }
    if (requestedName === BUILTIN_AGENT_NAME || agentServers.some((server) => server.name === requestedName)) {
        return requestedName;
    }
    const catalogAgent = catalogAgents.find((agent) => agent.name === requestedName);
    if (!catalogAgent) {
        errors.push({ field: "activeAgentName", code: "active_agent_invalid", message: "active agent must reference a configured agent" });
        return requestedName;
    }
    if (catalogAgent.available) return requestedName;
    errors.push({ field: "activeAgentName", code: "active_agent_unavailable", message: "active agent must reference an available discovered agent" });
    return requestedName;
};

const isDiscoveredAgentName = (name) => /\(auto\)$/i.test(String(name ?? "").trim());

const validateEnv = (env, field, errors) => {
    if (!env || typeof env !== "object" || Array.isArray(env)) return {};
    const entries = Object.entries(env).map(([key, value]) => [
        String(key).trim(),
        isTransitEnvelope(value) ? value : String(value ?? ""),
    ]);
    const seen = new Set();
    for (const [key] of entries) {
        if (!key) {
            errors.push({ field, code: "env_key_required", message: "env keys cannot be empty" });
        } else if (/\s/.test(key)) {
            errors.push({ field, code: "env_key_whitespace", message: "env keys cannot contain whitespace" });
        }
        if (seen.has(key)) {
            errors.push({ field, code: "env_key_duplicate", message: "env keys must be unique" });
        }
        seen.add(key);
    }
    return Object.fromEntries(entries);
};

const validateSessionConfig = (config, errors) => {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
        errors.push({ field: "sessionConfig", code: "session_config_required", message: "session config is required" });
        return normalizeSessionConfig();
    }
    const requestTimeoutMs = validatePositiveNumber(config.requestTimeoutMs, "sessionConfig.requestTimeoutMs", errors);
    const promptRequestTimeoutMs = validatePositiveNumber(config.promptRequestTimeoutMs, "sessionConfig.promptRequestTimeoutMs", errors);
    const permissionRequestTimeoutMs = validatePositiveNumber(config.permissionRequestTimeoutMs, "sessionConfig.permissionRequestTimeoutMs", errors);
    const defaultAllowlist = validateDefaultAllowlist(config.defaultAllowlist, errors);
    return { requestTimeoutMs, promptRequestTimeoutMs, permissionRequestTimeoutMs, defaultAllowlist };
};

const validatePositiveNumber = (value, field, errors) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) {
        errors.push({ field, code: "timeout_invalid", message: "timeout must be a positive number" });
    }
    return number;
};

const validateDefaultAllowlist = (input = {}, errors) => {
    const config = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    for (const field of ["includeDocsRoot", "includeAgentWorkspaceRoot", "includeProjectRoot"]) {
        if (typeof config[field] !== "boolean") {
            errors.push({ field: `sessionConfig.defaultAllowlist.${field}`, code: "allowlist_flag_invalid", message: "allowlist flags must be booleans" });
        }
    }
    if (!Array.isArray(config.extraPaths)) {
        errors.push({ field: "sessionConfig.defaultAllowlist.extraPaths", code: "extra_paths_array_required", message: "extraPaths must be an array" });
    }
    return {
        includeDocsRoot: config.includeDocsRoot,
        includeAgentWorkspaceRoot: config.includeAgentWorkspaceRoot,
        includeProjectRoot: config.includeProjectRoot,
        extraPaths: Array.isArray(config.extraPaths) ? config.extraPaths.map((path) => String(path).trim()).filter(Boolean) : [],
    };
};

const writeSection = async (path, value, tempId) => {
    const tempPath = `${path}.${process.pid}.${tempId()}.tmp`;
    try {
        await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
        await rename(tempPath, path);
    } catch (error) {
        try {
            await rm(tempPath, { force: true });
        } catch {
            // Preserve the original write error when temporary cleanup fails.
        }
        return structuredError("config_write_failed", error.message, 500, { details: { cause: error.message } });
    }
};

const saveSection = async ({ path, value, readSnapshot, beforeReload, reloadRuntime, tempId, section }) => {
    const writeError = await writeSection(path, value, tempId);
    if (writeError) return writeError;
    let rollbackBeforeReload;
    try {
        const snapshot = await readSnapshot();
        rollbackBeforeReload = await beforeReload?.(snapshot);
        await reloadRuntime?.(snapshot, section);
        return { ok: true, snapshot };
    } catch (error) {
        await rollbackBeforeReload?.();
        return structuredError("reload_failed", error.message, 500, { saved: true, details: { cause: error.message } });
    }
};

export const isBusy = (state) => Boolean(state?.agentServersUpdating) || isRuntimeBusy(state);

const structuredError = (error, message, status, extra = {}) => ({ error, message, status, ...extra });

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
import { getSessionContext } from "../state/runtimeState.mjs";
import { CAPABILITY_MCP_NAME, CAPABILITY_MCP_PATH } from "./definitions.mjs";

export function assertSessionOwner(validateOwner) {
    const rejected = validateOwner?.();
    if (rejected) throw Object.assign(new Error(rejected.code), { ...rejected, ownerFailure: rejected });
}

/**
 * 把能力中心作为 HTTP MCP Server 注入 ACP 的 session/new、session/load、session/resume。
 * 本模块只决定“本次 ACP 请求携带哪些 mcpServers”，不参与 tools/list、tools/call 或业务执行。
 *
 * OpenCode 当前把 ACP 注入的 MCP Client 保存为目录级全局连接，同名重复注册会关闭旧连接，
 * 因此同一 OpenCode 进程只在首次成功建立 MCP 连接时注入，后续 Session 复用该连接。
 */
export const createCapabilitySessionIntegration = ({
    baseUrl, accessToken, getAccessToken = () => accessToken, state,
    connectionVersion = () => 0, hasConnections = () => false,
    getConnectionScope = () => undefined, enabledForAgent, getMcpServers = () => [],
} = {}) => {
    // OpenCode 复用进程级连接，独占连接的会话绑定则随 generation 失效。
    let openCodeInjected = false;
    let injectionQueue = Promise.resolve();
    let generation = 0;
    const deliveries = new Map();

    // Native Agent 已通过直接 Adapter 接入，外部 Agent 只有声明 HTTP MCP capability 才能注入。
    const isEnabled = () => Boolean(state.agentCapabilities?.mcp?.http)
        && (enabledForAgent?.(state.activeAgentName) ?? state.activeAgentName !== "msinsight-native");
    const isOpenCode = () => String(state.agentInfo?.name ?? "").toLowerCase() === "opencode";
    const mcpServers = () => [{
        type: "http",
        name: CAPABILITY_MCP_NAME,
        url: new URL(CAPABILITY_MCP_PATH, baseUrl).toString(),
        headers: [{ name: "Authorization", value: `Bearer ${getAccessToken()}` }],
    }];

    // Runtime rollback copies session contexts, so the binding must travel with the context.
    const sessionConnection = Symbol("sessionConnection");
    // A host-declared transport contract, never inferred from HTTP support or agent-supplied metadata.
    const hasExclusiveConnection = () => !isOpenCode() && getConnectionScope() === "session";
    const resolveConnectionOwner = (key) => {
        if (!key || !hasExclusiveConnection() || state.runtimeReloading) return undefined;
        for (const [id, context] of state.sessionContexts) {
            const binding = context[sessionConnection];
            if (binding?.key === key && binding.generation === generation && !context.collectingHistory) return id;
        }
        return undefined;
    };
    const withMcpServers = async (operation, restoredId, validateOwner) => {
        const currentGeneration = generation;
        const agent = state.activeAgentName;
        const supported = state.agentCapabilities?.mcp ?? {};
        const users = getMcpServers().filter(server => !server.type || server.type === "stdio" || supported[server.type] === true);
        const own = isEnabled() ? mcpServers() : [];
        const servers = [...own, ...users];
        const dispatch = async (openCodeVersion) => {
            const result = await operation(servers);
            // A connected OpenCode client belongs to the process even if its first turn was cancelled.
            if (openCodeVersion !== undefined && generation === currentGeneration && agent === state.activeAgentName &&
                (!own.length || connectionVersion() > openCodeVersion)) openCodeInjected = true;
            assertSessionOwner(validateOwner);
            if (generation === currentGeneration) {
                for (const server of servers) {
                    deliveries.set(server.name, { name: server.name, type: server.type ?? "stdio", sessionId: result?.sessionId ?? restoredId });
                }
            }
            return result;
        };
        if (own.length && hasExclusiveConnection()) {
            const previous = state.sessionContexts.get(restoredId)?.[sessionConnection];
            // Keep the configuration stable across load/resume of the same live session.
            const key = previous?.generation === currentGeneration ? previous.key : randomUUID();
            own[0].headers.push({ name: "x-insight-citation-connection", value: key });
            const result = await dispatch();
            assertSessionOwner(validateOwner);
            const id = restoredId ?? result?.sessionId;
            if (typeof id === "string" && id && currentGeneration === generation
                && (!restoredId || !result?.sessionId || result.sessionId === restoredId)) {
                getSessionContext(state, id)[sessionConnection] = { key, generation: currentGeneration };
            }
            return result;
        }
        if (!isOpenCode() || !servers.length) return dispatch();
        const canReuse = () => openCodeInjected && (!own.length || hasConnections());
        if (canReuse()) return operation([]);

        // OpenCode 按目录和名称保存 ACP 注入的 MCP Client，重复注册同名 Server 会替换并关闭旧连接。
        const previous = injectionQueue;
        let release;
        injectionQueue = new Promise((resolve) => { release = resolve; });
        await previous;
        try {
            // The active adapter can change while this request waits for OpenCode injection.
            assertSessionOwner(validateOwner);
            if (generation !== currentGeneration) throw new Error("Agent changed while MCP configuration was being prepared");
            if (canReuse()) return operation([]);
            openCodeInjected = false;
            return await dispatch(connectionVersion());
        } finally {
            release();
        }
    };

    // Agent 进程切换或 transport 异常后，下一进程必须重新接收 MCP 配置。
    const reset = () => {
        generation += 1;
        deliveries.clear();
        openCodeInjected = false;
    };

    return {
        reset, withMcpServers, resolveConnectionOwner,
        statuses: () => [...deliveries.values()].map(server => ({
            ...server, status: server.name === CAPABILITY_MCP_NAME && hasConnections() ? "connected" : "sent",
        })),
    };
};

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
import { adaptHistory, collectHistoryContent, readSessionUpdate } from "../acp/sessionAdapter.mjs";
import { exportToolCall } from "../acp/toolCall.mjs";
import { createAcpAdapter } from "../infrastructure/acpAdapter.mjs";
import { normalizeAgentCapabilities } from "./capabilityService.mjs";
import { ensureHistoryMessage, findHistoryTool } from "./historyMessageService.mjs";

const error = (code, message) => Object.assign(new Error(message), { code });
const hasCapability = (value) => value !== undefined && value !== null && value !== false;

/** One detached ACP connection per owner, without chat state, MCP, file or permission handlers. */
export const createSessionExportSource = async ({
    agentServer, cwd, requestTimeoutMs = 30_000, signal,
    maxHistoryBytes = 8 * 1024 * 1024,
    hiddenPromptTexts = [],
    createAdapter = createAcpAdapter,
}) => {
    // Keep stderr drained: the adapter logs byte counts only, never agent output.
    const adapter = createAdapter({ agentServer, cwd, requestTimeoutMs, forwardStderr: true });
    let closed = false;
    let closing;
    let collector;
    const unsubscribe = adapter.onMessage((notification) => {
        if (closed || !collector || notification.method !== "session/update") return;
        const event = readSessionUpdate(notification.params ?? {}, hiddenPromptTexts);
        if (event.sessionId !== collector.sessionId) return;
        // Bound the full incoming replay (not just recognized/searchable text).
        collector.bytes += Buffer.byteLength(JSON.stringify(notification), "utf8");
        if (collector.bytes > maxHistoryBytes) { collector.overflow = true; return; }
        if (event.tool) collectTool(collector.messages, event);
        else collectHistoryContent(collector.messages, event, { preserveFields: true });
    });
    const close = () => {
        if (closing) return closing;
        closed = true;
        collector = undefined;
        unsubscribe?.();
        signal?.removeEventListener("abort", onAbort);
        closing = Promise.resolve().then(() => adapter.disconnect());
        return closing;
    };
    const onAbort = () => { close().catch(() => {}); };
    signal?.addEventListener("abort", onAbort, { once: true });
    const assertOpen = () => { if (closed) throw error("session_export_source_closed", "Export source is closed"); };
    try {
        if (signal?.aborted) await close();
        assertOpen();
        const initialized = await adapter.request("initialize", {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: false } },
            clientInfo: { name: "insight-web-agent", version: "0.1.0" },
        });
        assertOpen();
        const capabilities = normalizeAgentCapabilities(initialized?.agentCapabilities ?? initialized?.agent_capabilities ?? {});
        const info = initialized?.agentInfo ?? initialized?.agent_info ?? {};
        const agentInfo = { name: typeof info.name === "string" ? info.name : null, version: typeof info.version === "string" ? info.version : null };
        const readonlyExport = initialized?._meta?.["msinsight.dev/sessionExport"] === true;
        const native = agentServer.name === "msinsight-native" || info.name === "msinsight-native";
        if (!hasCapability(capabilities.session.list)) throw error("session_export_list_unsupported", "Agent does not support session/list");
        if (native && !readonlyExport) throw error("session_export_readonly_unsupported", "Native Agent does not advertise read-only export");
        if (!readonlyExport && !capabilities.loadSession) throw error("session_export_load_unsupported", "Agent does not support exportable session/load history; resume-only is unsupported");
        return {
            agentInfo,
            async list({ cursor } = {}) {
                assertOpen();
                return adapter.request("session/list", { cwd, ...(cursor === undefined ? {} : { cursor }) });
            },
            async load(sessionId) {
                assertOpen();
                if (collector) throw error("session_export_busy", "Another history load is running");
                const current = { sessionId, messages: [], bytes: 0, overflow: false };
                collector = current;
                try {
                    if (readonlyExport) {
                        const result = await adapter.request("_msinsight/session/export", { sessionId });
                        if (!Array.isArray(result?.messages)) throw error("session_export_history_invalid", "Agent returned malformed read-only history");
                        if (Buffer.byteLength(JSON.stringify(result.messages), "utf8") > maxHistoryBytes) throw error("session_export_history_limit", "Session history size limit reached");
                        return adaptHistory(structuredClone(result.messages), hiddenPromptTexts);
                    }
                    // session/resume is not a substitute: it need not replay any history.
                    await adapter.request("session/load", { sessionId, cwd, additionalDirectories: [], mcpServers: [] });
                    if (current.overflow) throw error("session_export_history_limit", "Session history size limit reached");
                    return adaptHistory(current.messages, hiddenPromptTexts);
                } catch (failure) {
                    if (/session.*(?:busy|running prompt)|running prompt/i.test(failure?.message ?? "")) throw error("session_export_busy", "Session has a running prompt");
                    throw failure;
                } finally { if (collector === current) collector = undefined; }
            },
            close,
        };
    } catch (failure) {
        await close().catch(() => {});
        throw failure;
    }
};

const collectTool = (messages, { tool, messageId }) => {
    const { toolCallId } = tool;
    if (!toolCallId) return;
    const owner = findHistoryTool(messages, toolCallId);
    const message = owner?.message ?? ensureHistoryMessage(messages, "assistant", messageId);
    const toolCall = exportToolCall(tool, owner?.block.toolCall);
    if (owner) owner.block.toolCall = toolCall;
    else message.content.push({ id: toolCallId, type: "tool", toolCall });
};

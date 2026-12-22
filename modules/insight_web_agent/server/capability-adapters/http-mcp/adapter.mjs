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
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CAPABILITY_MCP_SERVER_INFO } from "../../capability-center/definitions.mjs";
import { json, readJson } from "../../http/response.mjs";
import { tokensEqual } from "../../http/security.mjs";
import { workspaceReceiptBlock } from "../../services/workspaceTurnCorrelation.mjs";
import { citationReceiptBlock, embedCitationReceipt } from "../../services/rag/citationCorrelation.mjs";
import { isToolDiagnosticId, normalizeToolError } from "../../utils/toolError.mjs";

const MAX_MCP_SESSIONS = 64;

/**
 * 将协议无关 Capability Center 投影为 MCP Streamable HTTP Server。
 * sessions 只保存 MCP 协议状态，用于跨 HTTP 请求关联响应与取消，不保存 Tool 业务状态。
 */
export const createHttpMcpAdapter = ({ capabilityCenter, accessToken, getAccessToken = () => accessToken, resolveCitationSession, resolveConnectionOwner, workspaceCorrelation, citationCorrelation } = {}) => {
    const sessions = new Map();
    let connectionVersion = 0;

    const handle = async (req, res) => {
        const token = getAccessToken();
        if (!tokensEqual(token, bearerToken(req.headers.authorization))) {
            return json(res, { error: "Unauthorized" }, 401);
        }

        const body = req.method === "POST" ? await readJson(req) : undefined;
        // initialize 请求没有 session header；后续请求必须携带 SDK 生成的 MCP Session ID。
        const sessionId = String(req.headers["mcp-session-id"] ?? "");
        const connectionKey = req.headers["x-insight-citation-connection"];
        let entry = sessionId ? sessions.get(sessionId) : undefined;
        if (entry && entry.connectionKey !== connectionKey) return json(res, { error: "MCP connection mismatch" }, 403);
        if (!entry) {
            if (req.method !== "POST" || sessionId) {
                return json(res, {
                    jsonrpc: "2.0",
                    error: { code: -32000, message: sessionId ? "MCP session not found" : "MCP session is required" },
                    id: null,
                }, sessionId ? 404 : 400);
            }
            if (sessions.size >= MAX_MCP_SESSIONS) {
                return json(res, {
                    jsonrpc: "2.0",
                    error: { code: -32000, message: "Too many MCP sessions" },
                    id: null,
                }, 503);
            }
            entry = await createMcpSession({
                capabilityCenter,
                workspaceCorrelation,
                citationCorrelation,
                connectionKey,
                resolveCitationSession: (id) => {
                    if (token !== getAccessToken()) return undefined;
                    return connectionKey ? resolveConnectionOwner?.(connectionKey) : resolveCitationSession?.(id);
                },
                sessions,
                onInitialize: () => { connectionVersion += 1; },
            });
        }

        // A logical MCP session outlives individual HTTP responses. Abort only
        // this request when its response disconnects, preserving sibling calls.
        const requestId = body?.method === "tools/call" ? body.id : undefined;
        const controller = new AbortController();
        if (requestId !== undefined) {
            if (entry.requests.has(requestId)) return json(res, { error: "MCP request ID is already in use" }, 409);
            entry.requests.set(requestId, controller);
        }
        const cleanup = () => {
            if (requestId !== undefined) entry.requests.delete(requestId);
            req.off("aborted", abort);
            res.off("close", disconnected);
            res.off("finish", cleanup);
        };
        const abort = () => controller.abort();
        const disconnected = () => {
            if (!res.writableEnded) abort();
            cleanup();
        };
        req.once("aborted", abort);
        res.once("close", disconnected);
        res.once("finish", cleanup);
        try {
            await entry.transport.handleRequest(req, res, body);
        } catch (error) {
            abort();
            cleanup();
            if (!res.headersSent) {
                json(res, { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null }, 500);
            }
            console.error("HTTP MCP request failed: " + error.message);
        } finally {
            if (!entry.transport.sessionId || req.method === "DELETE") await entry.server.close();
        }
    };

    const close = async () => {
        const entries = [...sessions.values()];
        sessions.clear();
        await Promise.allSettled(entries.map(({ server }) => server.close()));
    };

    return {
        close,
        // Session Integration 用这两个只读信号判断 OpenCode 是否真的完成过 MCP initialize、当前连接是否仍存活。
        connectionVersion: () => connectionVersion,
        hasConnections: () => sessions.size > 0,
        handle,
    };
};

const createMcpSession = async ({ capabilityCenter, sessions, onInitialize, workspaceCorrelation, citationCorrelation, resolveCitationSession, connectionKey }) => {
    const requests = new Map();
    const server = new Server(
        CAPABILITY_MCP_SERVER_INFO,
        { capabilities: { tools: {} }, instructions: "Use the available MindStudio Insight capabilities when they are relevant to the user's task." },
    );
    const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: true,
        onsessioninitialized(sessionId) {
            sessions.set(sessionId, { server, transport, requests, connectionKey });
        },
        onsessionclosed(sessionId) {
            sessions.delete(sessionId);
        },
    });
    server.oninitialized = onInitialize;
    // tools/list 始终从 Registry 实时投影，不在 Adapter 中复制或缓存 Tool 定义。
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: capabilityCenter.list() }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        const invocationId = randomUUID();
        const httpController = requests.get(extra.requestId);
        const signal = httpController ? AbortSignal.any([extra.signal, httpController.signal]) : extra.signal;
        let response;
        try {
            const sessionId = ["rag_retrieve", "create_action", "publish_report"].includes(request.params.name)
                ? resolveCitationSession?.(request.params._meta?.["ai.opencode/sessionID"]) : undefined;
            const turnSignal = capabilityCenter.selectionSignal?.(request.params.name, request.params.arguments);
            const combined = turnSignal ? AbortSignal.any([signal, turnSignal]) : signal;
            const result = await capabilityCenter.invoke({
                invocationId,
                name: request.params.name,
                input: request.params.arguments ?? {},
                signal: combined,
                ...(sessionId ? { sessionId, trustedSession: true } : {}),
            });
            combined.throwIfAborted();
            response = capabilityResult(result);
        } catch (error) {
            response = capabilityFailure(error, request.params.name);
        }
        if (workspaceCorrelation?.has(invocationId)) response.content.push(workspaceReceiptBlock(invocationId));
        if (citationCorrelation?.has(invocationId)) {
            response.content.push(citationReceiptBlock(invocationId));
            // Some ACP clients flatten a result into one payload and drop later content blocks;
            // carry the receipt inside the result JSON too (stripped before display).
            embedCitationReceipt(response, invocationId);
        }
        return response;
    });
    await server.connect(transport);
    return { server, transport, requests };
};

const capabilityResult = (result) => ({
    content: [{ type: "text", text: serialize(result) }],
    ...(isRecord(result) ? { structuredContent: result } : {}),
});

const capabilityFailure = (error, toolName) => {
    let shape = normalizeToolError(error);
    if (!isToolDiagnosticId(shape.details.diagnosticId)) {
        shape = normalizeToolError(error, {
            diagnosticId: randomUUID(), toolName, source: "capability_http",
            stage: "execute", outcome: "unknown", retryAdvice: "inspect_before_retry",
        });
    }
    const body = { ok: false, error: shape };
    return {
        content: [{ type: "text", text: serialize(body) }],
        structuredContent: body,
        isError: true,
    };
};

const bearerToken = (authorization) => {
    const match = String(authorization ?? "").match(/^Bearer\s+(.+)$/i);
    return match?.[1] ?? "";
};
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const serialize = (value) => typeof value === "string" ? value : JSON.stringify(value ?? null);

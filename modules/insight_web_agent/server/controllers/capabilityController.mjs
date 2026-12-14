/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import { json } from "../http/response.mjs";
import { readCapabilityToken, tokensEqual } from "../http/security.mjs";
import { randomUUID } from "node:crypto";
import { isToolDiagnosticId, normalizeToolError } from "../utils/toolError.mjs";

// Only a non-empty sessionId belonging to an in-flight answer may take the trusted-session path.
// Anything else falls back to receipt correlation instead of silently binding to no session.
const trustedSessionFor = (state, sessionId) => {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!id) return false;
    const context = state?.sessionContexts?.get(id);
    return Boolean(context?.pendingPrompt);
};

// Native Agent 使用独立进程级 Token 进入同一能力中心，不额外启动 MCP Client。
export const createCapabilityController = ({ capabilityCenter, accessToken, state }) => ({
    async invoke(req, res, body) {
        if (!tokensEqual(accessToken, readCapabilityToken(req))) {
            const shape = normalizeToolError({
                code: "CAPABILITY_AUTH_FAILED", message: "Native capability authentication failed.", retryable: false,
            }, {
                diagnosticId: isToolDiagnosticId(body?.invocationId) ? body.invocationId : randomUUID(),
                toolName: "unknown", source: "capability_http",
                stage: "authorize", outcome: "not_started", retryAdvice: "do_not_retry",
            });
            return json(res, { error: "Unauthorized", ...shape }, 401);
        }
        // Native fetch 中断或连接提前关闭时，取消仍在执行的 Capability/Frontend Command。
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.once("aborted", abort);
        res.once("close", abort);
        try {
            const trustedSession = trustedSessionFor(state, body?.sessionId);
            const result = await capabilityCenter.invoke({ ...body, signal: controller.signal, trustedSession });
            return json(res, { ok: true, result });
        } catch (error) {
            if (!res.destroyed) return capabilityErrorResponse(res, error, body);
        } finally {
            req.off("aborted", abort);
            res.off("close", abort);
        }
    },
});

const capabilityErrorResponse = (res, error, body) => {
    let shape = normalizeToolError(error);
    if (!isToolDiagnosticId(shape.details.diagnosticId)) {
        shape = normalizeToolError(error, {
            diagnosticId: isToolDiagnosticId(body?.invocationId) ? body.invocationId : randomUUID(),
            toolName: body?.name, source: "capability_http",
            stage: "execute", outcome: "unknown", retryAdvice: "inspect_before_retry",
        });
    }
    return json(res, { error: shape.code, ...shape }, capabilityErrorStatus(shape.code));
};

const capabilityErrorStatus = (code) => {
    if (code === "CAPABILITY_NOT_FOUND" || code === "COMMAND_NOT_FOUND") return 404;
    if (code === "CAPABILITY_INVALID_ARGUMENT" || code === "COMMAND_INVALID") return 400;
    if (code === "COMMAND_PERMISSION_DENIED") return 403;
    if (code === "COMMAND_TIMEOUT" || code === "CLI_TIMEOUT") return 408;
    if (code === "COMMAND_BUSY" || code === "CLI_BUSY") return 409;
    if (code === "RAG_CONTEXT_BUDGET" || code === "COMMAND_UNAVAILABLE" || code === "CLI_START_FAILED" || code === "CLI_EXIT_NONZERO" || code === "CLI_OUTPUT_LIMIT") return 422;
    if (code === "COMMAND_CONNECTION_LOST") return 503;
    return 500;
};

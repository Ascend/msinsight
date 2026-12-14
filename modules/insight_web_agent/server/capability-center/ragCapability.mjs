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
import { RAG_RETRIEVE_CAPABILITY } from "./definitions.mjs";
import { projectCitationResult } from "../services/rag/citationProjection.mjs";
import { capabilityError } from "./registry.mjs";
import { randomUUID } from "node:crypto";
import { createToolError, isToolDiagnosticId, normalizeToolError } from "../utils/toolError.mjs";
import { ragDiagnosticReason, ragStatusReason } from "../services/rag/ragDiagnostic.mjs";

const MAX_QUERY_CHARS = 8000;

export const createRagCapability = ({ ragService, citationService, citationCorrelation, logger = console } = {}) => ({
    ...RAG_RETRIEVE_CAPABILITY,
    validate(input) {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "input must be an object.");
        }
        const unknownField = Object.keys(input).find((field) => field !== "query");
        if (unknownField) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", `Unknown input field '${unknownField}'.`);
        }
        const query = typeof input.query === "string" ? input.query.trim() : "";
        if (!query) throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "query is required.");
        if (query.length > MAX_QUERY_CHARS) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", `query must not exceed ${MAX_QUERY_CHARS} characters.`);
        }
    },
    async execute(input, context) {
        const query = input.query.trim();
        const register = context.trustedSession ? citationService?.capture(context.sessionId)
            : citationCorrelation?.capture(context.invocationId);
        throwIfAborted(context.signal);
        const status = ragService?.getStatus?.() ?? { enabled: false, reason: "unavailable" };
        if (!ragService?.isEnabled?.()) return unavailableResult(query, status.reason);
        let diagnostic;
        const diagnosticId = isToolDiagnosticId(context.diagnosticId) ? context.diagnosticId : randomUUID();
        try {
            const result = await ragService.retrieve(query, {
                signal: context.signal, propagateBusy: true, onDiagnostic: (value) => {
                    diagnostic = ragDiagnosticReason(value?.reason);
                    try { logger.warn?.(JSON.stringify({ component: "rag", diagnosticId, source: "rag", stage: "retrieve", reason: diagnostic })); } catch { /* Logging is best effort. */ }
                },
            });
            throwIfAborted(context.signal);
            if (!result) return unavailableResult(query, diagnostic ?? "retrieval_failed");
            const projected = projectCitationResult(query, result);
            await register?.(projected, result);
            return projected;
        } catch (error) {
            if (context.signal?.aborted || error?.name === "AbortError") throw error;
            if (error?.code === "RAG_CONTEXT_BUDGET") throw capabilityError("RAG_CONTEXT_BUDGET", error.message);
            if (error?.code === "rag_busy" || error?.code === "RAG_BUSY") {
                throw capabilityError("RAG_BUSY", "RAG retrieval is busy.", true);
            }
            throw createToolError(normalizeToolError({
                code: "RAG_RETRIEVAL_FAILED", message: "RAG retrieval failed.", details: { reason: diagnostic ?? "retrieval_failed" },
            }, { diagnosticId,
                source: "rag", stage: "retrieve", outcome: "failed", retryAdvice: "do_not_retry" }), error);
        }
    },
});

const unavailableResult = (query, reason) => ({
    schemaVersion: "1.1",
    status: "unavailable",
    query,
    sources: [],
    reason: stableReason(reason),
});

const stableReason = ragStatusReason;

const throwIfAborted = (signal) => {
    if (!signal?.aborted) return;
    if (typeof signal.throwIfAborted === "function") signal.throwIfAborted();
    throw Object.assign(new Error("Capability invocation was aborted."), { name: "AbortError" });
};

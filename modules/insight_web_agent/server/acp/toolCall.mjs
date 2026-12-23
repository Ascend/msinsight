/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { randomUUID } from "node:crypto";
import { boundedDiagnosticText } from "../utils/toolErrorBudget.mjs";
import { processSummary, toolContentText } from "../utils/toolDisplay.mjs";
import { formatToolError, isToolDiagnosticId, normalizeToolError } from "../utils/toolError.mjs";
import { visibleWorkspaceResult } from "../services/workspaceTurnCorrelation.mjs";
import { visibleCitationResult } from "../services/rag/citationCorrelation.mjs";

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

export const readToolUpdate = (update) => {
    const source = update.toolCall ?? update.tool_call ?? update;
    const toolCallId = String(source.toolCallId ?? source.tool_call_id ?? source.id ?? "").trim();
    return {
        source, toolCallId,
        name: source.name ?? source.toolName ?? source.tool_name,
        status: source.status === undefined ? undefined : normalizeToolStatus(source.status),
        input: source.input ?? source.rawInput ?? source.raw_input,
        output: source.output ?? source.rawOutput ?? source.raw_output,
        startedAt: source.startedAt ?? source.started_at,
        durationMs: source.durationMs ?? source.duration_ms,
    };
};

const exportText = (value) => {
    if (value === undefined || value === null) return undefined;
    return typeof value === "string" ? value : JSON.stringify(value);
};

// Detached exports preserve untruncated values, timing and additional ACP fields.
export const exportToolCall = ({ source, ...fields }, previous) => {
    const values = {
        ...source, ...fields,
        name: source.name ?? source.title ?? fields.name,
        input: exportText(fields.input),
        output: exportText(fields.output),
    };
    const defined = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    return { name: "Tool", status: "in_progress", ...previous, ...defined };
};

export const displayToolCall = (tool, previous, { nativeErrorContract = false } = {}) => {
    const { source, toolCallId } = tool;
    if (!toolCallId) return undefined;
    const status = tool.status ?? previous?.status;
    const progressValue = visibleCitationResult(visibleWorkspaceResult(source.progress ?? source.content ?? source.message));
    const progress = progressValue === undefined ? undefined : toolContentText(progressValue);
    const rawOutput = visibleCitationResult(visibleWorkspaceResult(tool.output));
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
                diagnosticId, toolName: optionalToolName(source.name ?? source.title ?? tool.name) ?? previous?.name,
                source: "runtime", stage: "stream", outcome: "unknown", retryAdvice: "inspect_before_retry",
            })) : `Runtime did not provide a failure reason. diagnosticId=${diagnosticId}`
                + (lastProgress ? `\nLast progress: ${boundedDiagnosticText(lastProgress, 600)}` : "");
    }
    return {
        toolCallId,
        name: optionalToolName(tool.name) ?? previous?.name ?? optionalToolName(source.title),
        status,
        input: limitedToolValue(tool.input),
        progress: progress ? progress.slice(0, 2000) : undefined,
        output,
        process,
        startedAt: finiteNumber(tool.startedAt),
        durationMs: finiteNumber(tool.durationMs),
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

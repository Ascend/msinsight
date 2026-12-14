/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { isToolDiagnosticId } from "../../utils/toolError.mjs";

const LABEL = "Insight citation receipt: ";
// Field carrying the receipt inside a tool result's JSON payload. Some ACP clients flatten an
// MCP result into one text block / structured payload and drop later content blocks, so the
// receipt has to travel inside the payload itself to stay associated. Stripped before display.
export const EMBEDDED_CITATION_RECEIPT = "_insightCitationReceipt";
const TTL = 60_000;
const LIMIT = 128;
const receiptId = (text) => {
    if (typeof text !== "string" || !text.startsWith(LABEL)) return undefined;
    const id = text.slice(LABEL.length);
    return isToolDiagnosticId(id) ? id : undefined;
};
const receiptText = (id) => LABEL + id;

export const citationReceiptBlock = (id) => ({
    type: "text", text: LABEL + id, annotations: { audience: ["assistant"] },
});

// Attach the receipt to both `content` and `structuredContent` of a successful CallToolResult.
// `structuredContent` is what schema-validating clients (e.g. Claude Code) serialize back; the
// `content` copy covers clients that only forward the text block. Field is first so a client
// truncating a long result keeps it. Returns the same object.
export const embedCitationReceipt = (response, id) => {
    if (!response || typeof response !== "object") return response;
    const receipt = receiptText(id);
    const primary = Array.isArray(response.content) ? response.content[0] : undefined;
    if (primary?.type === "text" && typeof primary.text === "string") {
        try {
            const parsed = JSON.parse(primary.text);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                primary.text = JSON.stringify({ [EMBEDDED_CITATION_RECEIPT]: receipt, ...parsed });
            }
        } catch { /* Non-JSON content is left untouched. */ }
    }
    const structured = response.structuredContent;
    if (structured && typeof structured === "object" && !Array.isArray(structured)) {
        response.structuredContent = { [EMBEDDED_CITATION_RECEIPT]: receipt, ...structured };
    }
    return response;
};

// Traverse tool-result envelopes only, never assistant prose or tool arguments.
export const citationReceiptIds = (output) => {
    const ids = new Set();
    const queue = [output];
    for (let i = 0; i < queue.length && i < 256; i++) {
        const value = queue[i];
        if (typeof value === "string") {
            const id = receiptId(value.trim());
            if (id) ids.add(id);
            else if (value.length <= 1_000_000 && /^[\s]*[\[{]/.test(value)) {
                try { queue.push(JSON.parse(value)); } catch { /* Ordinary tool text. */ }
            }
        } else if (Array.isArray(value)) {
            queue.push(...value.slice(0, 128));
        } else if (value && typeof value === "object") {
            const embedded = typeof value[EMBEDDED_CITATION_RECEIPT] === "string"
                ? receiptId(value[EMBEDDED_CITATION_RECEIPT]) : undefined;
            if (embedded) ids.add(embedded);
            if (value.type === "text") queue.push(value.text);
            else queue.push(value.content, value.structuredContent, value.result);
        }
    }
    return ids;
};

export const visibleCitationResult = (value) => {
    if (typeof value === "string") {
        if (!value.includes(LABEL)) return value;
        if (receiptId(value.trim())) return undefined;
        if (value.length <= 1_000_000) {
            try {
                const parsed = JSON.parse(value);
                const visible = visibleCitationResult(parsed);
                return JSON.stringify(visible);
            } catch { /* Leave ordinary output intact. */ }
        }
    } else if (Array.isArray(value)) {
        return value.map(visibleCitationResult).filter((block) => block !== undefined);
    } else if (value && typeof value === "object") {
        if (value.type === "text" && receiptId(value.text)) return undefined;
        if (value.type === "text" && typeof value.text === "string" && value.text.includes(EMBEDDED_CITATION_RECEIPT)) {
            try {
                const parsed = JSON.parse(value.text);
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    delete parsed[EMBEDDED_CITATION_RECEIPT];
                    return { ...value, text: JSON.stringify(parsed) };
                }
            } catch { /* Leave ordinary output intact. */ }
        }
        const copy = { ...value };
        delete copy[EMBEDDED_CITATION_RECEIPT];
        for (const key of ["content", "structuredContent", "result"]) {
            if (key in copy) copy[key] = visibleCitationResult(copy[key]);
        }
        return copy;
    }
    return value;
};

export const createCitationCorrelation = ({ state, citationService, now = Date.now, logger = console }) => {
    const pending = new Map();
    const writes = new Map();
    const toolReceipts = new WeakMap();
    let generation = 0;
    const eligible = (context, message) => context?.pendingPrompt && !context.replayingHistory
        && !context.refreshingConfigOnly && message?.role === "assistant" && !message.completionStatus;
    const prune = () => {
        for (const [id, record] of pending) if (now() - record.at >= TTL) pending.delete(id);
    };
    return {
        capture(id) {
            if (!isToolDiagnosticId(id)) return undefined;
            const capturedGeneration = generation;
            const owners = new Map();
            for (const [sessionId, context] of state.sessionContexts) {
                const message = context.messages.at(-1);
                if (eligible(context, message)) owners.set(sessionId, {
                    context, message, register: citationService.capture(sessionId, () => capturedGeneration === generation),
                });
            }
            return (result, internal) => {
                if (!owners.size || !result.sources.length || capturedGeneration !== generation) return;
                prune();
                if (pending.size >= LIMIT) pending.delete(pending.keys().next().value);
                pending.set(id, { owners, result, internal, at: now(), generation });
            };
        },
        has(id) { prune(); return pending.has(id); },
        consume(sessionId, source, toolCall) {
            if (!toolCall) return;
            const name = source.name ?? source.toolName ?? source.tool_name ?? toolCall.name;
            if (!/(?:^|[.:_/-])(?:rag_retrieve|execute)$/.test(name ?? "")) return;
            const context = state.sessionContexts.get(sessionId);
            const message = context?.messages.at(-1);
            if (!eligible(context, message)) return;
            prune();
            const currentIds = citationReceiptIds([source.output, source.rawOutput, source.raw_output, source.content]);
            let calls = toolReceipts.get(message);
            if (!calls) { calls = new Map(); toolReceipts.set(message, calls); }
            const callId = toolCall.toolCallId;
            const ids = new Set([...(callId ? calls.get(callId) ?? [] : []), ...currentIds]);
            if (toolCall.status !== "completed") {
                if (callId && toolCall.status === "failed") calls.delete(callId);
                else if (callId && ids.size) {
                    if (calls.size >= LIMIT && !calls.has(callId)) calls.delete(calls.keys().next().value);
                    calls.set(callId, [...ids].slice(0, LIMIT));
                }
                return;
            }
            if (callId) calls.delete(callId);
            for (const id of ids) {
                const record = pending.get(id);
                const owner = record?.owners.get(sessionId);
                if (!owner || owner.context !== context || owner.message !== message) continue;
                pending.delete(id);
                const previous = writes.get(message) ?? Promise.resolve();
                const write = previous.then(() => {
                    if (record.generation !== generation || !eligible(context, message)) return;
                    return owner.register?.(record.result, record.internal);
                })
                    .catch((error) => logger.warn(`Citation registration failed: ${error.code ?? "write_failed"}`));
                writes.set(message, write);
                void write.finally(() => { if (writes.get(message) === write) writes.delete(message); });
            }
        },
        async flush(message) { await writes.get(message); },
        reset() { generation += 1; pending.clear(); },
    };
};

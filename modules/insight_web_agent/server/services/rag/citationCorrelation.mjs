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

// OpenCode v1 joins MCP text blocks with blank lines. Only split a final receipt
// when the entire preceding block is JSON, never search prose for receipt IDs.
const parseEnvelope = (text) => {
    if (text.length > 1_000_000) return undefined;
    const trimmed = text.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
    const lastBreak = trimmed.lastIndexOf("\n");
    const tail = lastBreak < 0 ? undefined : receiptId(trimmed.slice(lastBreak + 1).trim());
    try {
        const payload = JSON.parse(tail ? trimmed.slice(0, lastBreak) : trimmed);
        if (tail && !Object.hasOwn(payload, EMBEDDED_CITATION_RECEIPT) && !Array.isArray(payload.sources)) return undefined;
        return { payload, tail };
    } catch { return undefined; }
};

// Traverse tool-result envelopes only, never assistant prose or tool arguments.
const collectReceipts = (outputs) => {
    const ids = new Set();
    // Only the outer ACP result can wrap tool text in `output`.
    const queue = outputs.flatMap((value) => typeof value?.output === "string" ? [value, value.output] : [value]);
    for (let i = 0; i < queue.length && i < 256; i++) {
        const value = queue[i];
        if (typeof value === "string") {
            const id = receiptId(value.trim());
            if (id) ids.add(id);
            else {
                const envelope = parseEnvelope(value);
                if (!envelope) continue;
                const { payload, tail } = envelope;
                if (tail && Object.hasOwn(payload, EMBEDDED_CITATION_RECEIPT)
                    && receiptId(payload[EMBEDDED_CITATION_RECEIPT]) !== tail) return undefined;
                if (tail) ids.add(tail);
                queue.push(payload);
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

export const citationReceiptIds = (output) => collectReceipts([output]) ?? new Set();

export const visibleCitationResult = (value) => {
    if (typeof value === "string") {
        if (!value.includes(LABEL)) return value;
        if (receiptId(value.trim())) return undefined;
        const envelope = parseEnvelope(value);
        if (envelope) {
            try { return JSON.stringify(visibleCitationResult(envelope.payload)); }
            catch { return value; } // A deeply nested tool result may exceed the serializer's stack.
        }
    } else if (Array.isArray(value)) {
        return value.map(visibleCitationResult).filter((block) => block !== undefined);
    } else if (value && typeof value === "object") {
        if (value.type === "text" && receiptId(value.text)) return undefined;
        const copy = { ...value };
        delete copy[EMBEDDED_CITATION_RECEIPT];
        if (value.type === "text" && typeof value.text === "string") copy.text = visibleCitationResult(value.text);
        if (typeof value.output === "string") copy.output = visibleCitationResult(value.output);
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
            if (!/(?:^|[._/-]|:[ \t]*)(?:rag_retrieve|execute)$/.test(name ?? "")) return;
            const context = state.sessionContexts.get(sessionId);
            const message = context?.messages.at(-1);
            if (!eligible(context, message)) return;
            prune();
            const currentIds = collectReceipts([source.output, source.rawOutput, source.raw_output, source.content]);
            let calls = toolReceipts.get(message);
            if (!calls) { calls = new Map(); toolReceipts.set(message, calls); }
            const callId = toolCall.toolCallId;
            // A later status-only update must not re-enable a conflicting tool result.
            const previousIds = calls.get(callId);
            const ids = currentIds && previousIds !== null ? new Set([...(previousIds ?? []), ...currentIds]) : null;
            if (toolCall.status !== "completed") {
                if (callId && toolCall.status === "failed") calls.delete(callId);
                else if (callId && (!ids || ids.size)) {
                    if (calls.size >= LIMIT && !calls.has(callId)) calls.delete(calls.keys().next().value);
                    calls.set(callId, ids ? [...ids].slice(0, LIMIT) : null);
                }
                return;
            }
            if (callId) calls.delete(callId);
            if (!ids) return;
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

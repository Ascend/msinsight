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
import { filterHistoryMessages, filterHistoryText, hasAgentTitle, isHiddenResource } from "../services/historyContentFilter.mjs";
import { ensureHistoryMessage } from "../services/historyMessageService.mjs";
import { hasImagePreview, imageBlock, imagePromptTitle, restoreUserImages } from "./imageContent.mjs";
import { readToolUpdate } from "./toolCall.mjs";

/**
 * ACP session/update -> Bot contract (src/types.ts, ChatMessage).
 * A message owns ordered text, image, thinking and tool blocks. A chunk is
 * never a message boundary. Live updates and detached loads share this decoder.
 */
const chunks = new Map([
    ["user_message_chunk", { role: "user", type: "text" }],
    ["agent_message_chunk", { role: "assistant", type: "text" }],
    ["agent_thought_chunk", { role: "assistant", type: "thinking" }],
]);

export const readSessionUpdate = (params, hiddenPromptTexts) => {
    const nested = params.update ?? params.sessionUpdate ?? params.session_update;
    const update = nested && typeof nested === "object" ? nested : params;
    const kind = String(update.sessionUpdate ?? update.session_update ?? update.type ?? update.kind ?? "")
        .replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`).replace(/^_/, "");
    const sessionId = params.sessionId ?? params.session_id;
    const messageId = update.messageId ?? update.message_id ?? params.messageId ?? params.message_id;
    const event = { sessionId, messageId, kind, update };
    switch (kind) {
        case "tool_call":
        case "tool_call_update":
            return { ...event, tool: readToolUpdate(update) };
        case "session_info_update":
            return { ...event, title: agentTitle(update.title, sessionId, hiddenPromptTexts) };
        case "available_commands_update":
            return { ...event, commands: normalizeAvailableCommands(update.availableCommands ?? update.available_commands) };
        case "config_option_update":
            return { ...event, configOptions: update.configOptions ?? update.config_options ?? [] };
        case "agent_status_update":
            return { ...event, activity: normalizeAgentActivity(update.activity) };
        case "context_usage_update":
            return { ...event, contextUsage: normalizeContextUsage(update.contextUsage ?? update.context_usage) };
    }
    const chunk = chunks.get(kind);
    if (!chunk) return event;
    return { ...event, ...chunk, content: extractContent(update) };
};

const extractContent = (update) => {
    if (Array.isArray(update.content)) return update.content;
    if (update.content !== undefined) return [update.content];
    if (typeof update.text === "string") return [{ type: "text", text: update.text }];
    return [];
};

// Only agent-generated previews pass through this check. Manual titles win
// verbatim, even when the user chose a resource URI as the name.
export const agentTitle = (title, sessionId, hiddenPromptTexts) => {
    if (!hasAgentTitle(title, sessionId, hiddenPromptTexts) || hasImagePreview(title)) return undefined;
    return title;
};

export const questionTitle = (message) => {
    if (!message) return;
    const text = message.content.filter(block => block.type === "text").map(block => block.text).join("");
    if (text.trim()) return text.replace(/\s+/gu, " ").trim();
    const images = message.content.filter(block => block.type === "image");
    if (images.length) return imagePromptTitle(images);
};

const contentBlock = (value, type, preserveFields) => {
    const block = typeof value === "string" ? { type: "text", text: value } : value;
    if (!block || typeof block !== "object" || isHiddenResource(block)) return;
    if (block.type === "image") {
        const image = imageBlock(block);
        if (!image) return;
        return preserveFields ? { ...structuredClone(block), ...image } : image;
    }
    // Detached exports also retain ACP annotations, external resources and audio.
    if (preserveFields && block.type && block.type !== "text" && block.type !== "thinking") return structuredClone(block);
    const text = block.text ?? (block.type === "resource_link" ? block.uri : block.resource?.text);
    if (typeof text !== "string" || !text) return;
    const part = { type: block.type === "thinking" ? "thinking" : type, text };
    return preserveFields ? { ...structuredClone(block), ...part } : part;
};

export const liveContent = (role, value, type, hiddenPromptTexts) => {
    const block = contentBlock(value, type, false);
    if (!block) return [];
    if (block.type === "image") return [{ ...block, id: randomUUID() }];
    if (typeof value === "string" || value?.type === "text") {
        block.text = filterHistoryText(block.text, hiddenPromptTexts);
    }
    if (!block.text) return [];
    return role === "user" ? restoreUserImages([block]) : [block];
};

export const collectHistoryContent = (messages, event, { preserveFields = false } = {}) => {
    const { role, messageId, type, content } = event;
    if (!role) return;
    for (const value of content) {
        const block = contentBlock(value, type, preserveFields);
        if (!block) continue;
        const message = ensureHistoryMessage(messages, role, messageId);
        const previous = message.content.at(-1);
        const id = typeof value?.id === "string" && value.id ? value.id : undefined;
        if ((block.type === "text" || block.type === "thinking") && previous?.type === block.type && (!id || id === previous.id)) {
            previous.text += block.text;
        } else {
            message.content.push({ ...block, id: id ?? randomUUID() });
        }
    }
};

// Complete session/load before interpreting text. Filtering first prevents an
// image embedded in a private JSON value or preset from escaping into the UI.
export const adaptHistory = (messages, hiddenPromptTexts) => filterHistoryMessages(messages, hiddenPromptTexts).map(message => {
    if (message.role !== "user" || !Array.isArray(message.content)) return message;
    return { ...message, content: restoreUserImages(message.content) };
});

const normalizeAvailableCommands = (commands) => Array.isArray(commands)
    ? commands
        .map((command) => ({
            name: String(command?.name ?? "").trim(),
            description: String(command?.description ?? "").trim(),
            input: command?.input,
        }))
        .filter((command) => command.name)
    : [];

const normalizeAgentActivity = (activity) => {
    if (activity === "analyzing_tool_results" || activity === "compacting") return activity;
    if (activity?.type !== "model_retry") return undefined;
    return {
        type: "model_retry",
        reason: activity.reason === "connection" ? "connection" : "rate_limit", retryAt: finiteNumber(activity.retryAt),
        attempt: finiteNumber(activity.attempt),
        maxAttempts: finiteNumber(activity.maxAttempts),
        retryAfterSeconds: finiteNumber(activity.retryAfterSeconds),
    };
};

/** 功能：规范化上下文使用率通知，只接受有限非负数值并由 Host 重算百分比。 */
const CONTEXT_BLOCKED_REASONS = new Set(["no_history", "compaction_input_too_large", "retained_context_too_large"]);
const normalizeContextUsage = (usage) => {
    const rawTokens = finiteNumber(usage?.tokens);
    const rawBudget = finiteNumber(usage?.budget);
    if (rawTokens === undefined || rawBudget === undefined) return undefined;
    const tokens = Math.max(0, Math.round(rawTokens));
    const budget = Math.round(rawBudget);
    if (budget <= 0) return undefined;
    const percent = Math.min(100, Math.round(tokens / budget * 100));
    const blockedReason = CONTEXT_BLOCKED_REASONS.has(usage.blockedReason) ? usage.blockedReason : undefined;
    const thresholdPercent = Math.min(100, Math.max(1, finiteNumber(usage.thresholdPercent) ?? 80));
    return { tokens, budget, percent, blockedReason, thresholdPercent };
};

const finiteNumber = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
};

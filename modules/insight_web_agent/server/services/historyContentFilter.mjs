/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

const CONTEXT_REF = "insight-(?:hidden-context|system-prompt|assistant-preset|selection)://project";
const CONTEXT_TAG = String.raw`<context\s+ref\s*=\s*["'](?<tag>${CONTEXT_REF})["']`;
const CONTEXT_LINK = String.raw`(?:\[[^\[\]\r\n]*\]\((?<markdown>${CONTEXT_REF})\)|\[(?<bracket>${CONTEXT_REF})\]|(?<bare>${CONTEXT_REF}))`;
const contextRef = new RegExp(CONTEXT_REF);
const titleLink = new RegExp(`^${CONTEXT_LINK}`);
const resourcePreview = new RegExp(String.raw`^(?:$|\r?\n|\s*(?:<context|${CONTEXT_LINK}|\{|\.\.\.|\u2026))`);

// Agent previews can fold whitespace and truncate the prompt in the middle of a preset.
export const isContextTitle = (title, hiddenPromptTexts = []) => {
    if (typeof title !== "string" || !contextRef.test(title)) return false;
    // The tag following a link and question may be cut off before the closing quote.
    if (/<context(?:\s+ref\b|$)/u.test(title)) return true;
    const text = title.trim();
    const header = titleLink.exec(text);
    if (!header) return false;
    const body = text.slice(header[0].length);
    if (resourcePreview.test(body)) return true;
    const preview = body.replace(/(?:\.{3}|\u2026)$/u, "").trim().replace(/\s+/gu, " ");
    return hiddenPromptTexts.some(prompt => {
        if (typeof prompt !== "string" || !prompt.trim()) return false;
        const folded = prompt.trim().replace(/\s+/gu, " ");
        return folded.startsWith(preview) || preview.startsWith(folded);
    });
};

export const hasAgentTitle = (title, sessionId, hiddenPromptTexts) => typeof title === "string" && title.trim().length > 0
    && title.trim() !== sessionId && !isContextTitle(title, hiddenPromptTexts);

const payloadOffset = (text, start) => {
    while (start < text.length && /\s/.test(text[start])) {
        start++;
    }
    return start;
};

const headerLineStart = (text, start, end) => {
    while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start--;
    if (start > 0 && text[start - 1] !== "\n") return undefined;
    while (text[end] === " " || text[end] === "\t" || text[end] === "\r") end++;
    return text[end] === "\n" || text.startsWith("<context", end) ? start : undefined;
};

export const isHiddenResource = (block) => (block?.type === "resource" && String(block.resource?.uri ?? "").startsWith("insight-"))
    || (block?.type === "resource_link" && String(block.uri ?? "").startsWith("insight-"));

// Find the end without parsing/copying a potentially large project-context object.
const jsonObjectEnd = (text, start) => {
    if (text[start] !== "{") {
        return undefined;
    }
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
        const character = text[index];
        if (quoted) {
            if (escaped) {
                escaped = false;
            } else if (character === "\\") {
                escaped = true;
            } else if (character === '"') {
                quoted = false;
            }
        } else if (character === '"') {
            quoted = true;
        } else if (character === "{") {
            depth++;
        } else if (character === "}") {
            depth--;
            if (depth === 0) {
                return index + 1;
            }
        }
    }
    return undefined;
};

const scanResources = (text, prompts) => {
    const pattern = new RegExp(String.raw`${CONTEXT_TAG}\s*(?<selfClosing>/?)>|${CONTEXT_LINK}`, "g");
    const markers = [];
    for (let match; (match = pattern.exec(text));) {
        const { tag, selfClosing, markdown, bracket, bare } = match.groups;
        const ref = tag ?? markdown ?? bracket ?? bare;
        const lineStart = tag ? undefined : headerLineStart(text, match.index, pattern.lastIndex);
        const start = lineStart ?? match.index;
        const payload = payloadOffset(text, pattern.lastIndex);
        const json = ref === "insight-hidden-context://project" && text[payload] === "{";
        const prompt = prompts.find(value => text.startsWith(value, payload));
        const standalone = lineStart !== undefined;
        const hasBody = tag || ((json || prompt) && (!bare || standalone));
        if (!hasBody) {
            // Bracketed and Markdown links can also introduce old, unbounded private text.
            const legacy = !bare && standalone && !text.startsWith("<context", payload);
            markers.push({ start, end: pattern.lastIndex, ref, link: true, standalone, legacy });
            continue;
        }
        const closing = tag && !selfClosing ? text.indexOf("</context>", pattern.lastIndex) : -1;
        let end;
        if (closing !== -1) end = closing + "</context>".length;
        else if (json) end = jsonObjectEnd(text, payload);
        else if (prompt) end = payload + prompt.length;
        markers.push({ start, end, ref });
        if (end !== undefined) pattern.lastIndex = end;
    }
    return markers;
};

// Match one link per body before treating unpaired legacy headers as unbounded.
// Adapters place links before the question or on a separate line just before the body.
const pairResourceLinks = (text, markers) => {
    const pending = new Map();
    let leading = true;
    let cursor = 0;
    for (const [index, marker] of markers.entries()) {
        if (!marker.link) {
            const link = pending.get(marker.ref)?.pop();
            if (link) {
                link.paired = true;
                marker.paired = true;
            }
            leading = true;
            cursor = marker.end;
            continue;
        }
        if (cursor === undefined) continue;
        leading = leading && !text.slice(cursor, marker.start).trim();
        cursor = marker.end;
        const next = markers[index + 1];
        const adjacent = next && !text.slice(marker.end, next.start).trim();
        const beforeBody = adjacent && (leading || marker.standalone);
        const beforeQuestion = leading && (marker.standalone || !/\s/.test(text[marker.end]));
        if (!beforeBody && !beforeQuestion) continue;
        if (adjacent) marker.legacy = false;
        if (!pending.has(marker.ref)) pending.set(marker.ref, []);
        pending.get(marker.ref).push(marker);
    }
};

const visibleTextRanges = (text, hiddenPromptTexts) => {
    if (!contextRef.test(text)) return [[0, text.length]];
    const prompts = hiddenPromptTexts.filter(value => typeof value === "string" && value.trim()).map(value => value.trim());
    const markers = scanResources(text, prompts);
    pairResourceLinks(text, markers);
    const ranges = [];
    let cursor = 0;
    const appendVisible = (end, paired) => {
        if (cursor === undefined || cursor >= end) return;
        let start = cursor;
        if (paired) {
            if (!text.slice(start, end).trim()) return;
            if (text[end - 1] === "\n") end -= text[end - 2] === "\r" ? 2 : 1;
        }
        if (!ranges.length && start > 0) {
            start += /^(?:\r?\n)+/.exec(text.slice(start, end))?.[0].length ?? 0;
        }
        if (start < end) ranges.push([start, end]);
    };
    for (const marker of markers) {
        if (marker.link && !marker.paired && !marker.legacy) continue;
        if (marker.link && cursor === undefined) continue;
        appendVisible(marker.start, marker.paired);
        // An unknown body remains private up to the next identifiable resource body.
        cursor = marker.link && !marker.paired ? undefined : marker.end;
    }
    appendVisible(text.length, false);
    return ranges;
};

/** Only presentation is filtered. Never apply this to outgoing prompts/model history. */
export const filterHistoryText = (value, hiddenPromptTexts = []) => {
    const text = String(value ?? "");
    return visibleTextRanges(text, hiddenPromptTexts).map(([start, end]) => text.slice(start, end)).join("");
};

const isTextBlock = block => block.type === "text" || block.type === "thinking";

const filterTextBlocks = (blocks, text, hiddenPromptTexts) => {
    const ranges = visibleTextRanges(text, hiddenPromptTexts);
    let offset = 0;
    let rangeIndex = 0;
    return blocks.flatMap((block) => {
        if (!isTextBlock(block)) return [block];
        const start = offset;
        offset += (block.text ?? "").length;
        const parts = [];
        while (rangeIndex < ranges.length && ranges[rangeIndex][0] < offset) {
            const [from, to] = ranges[rangeIndex];
            parts.push(text.slice(Math.max(start, from), Math.min(offset, to)));
            if (to > offset) {
                break;
            }
            rangeIndex++;
        }
        const visible = parts.join("");
        return visible ? [{ ...block, text: visible }] : [];
    });
};

export const filterHistoryMessages = (messages, hiddenPromptTexts = []) => messages.flatMap((message) => {
    const content = [];
    let values = [];
    if (typeof message.content === "string") {
        values = [{ type: "text", text: message.content }];
    } else if (Array.isArray(message.content)) {
        values = message.content;
    }
    if (!values.length) {
        return [message];
    }
    // Coalesce replay fragments before matching: a URI or its body can span updates.
    for (const value of values) {
        const block = typeof value === "string" ? { type: "text", text: value } : value;
        if (!block || isHiddenResource(block)) {
            continue;
        }
        const previous = content.at(-1);
        if (isTextBlock(block) && previous?.type === block.type
            && (!block.id || !previous.id || block.id === previous.id)) {
            previous.text = (previous.text ?? "") + (block.text ?? "");
        } else {
            content.push({ ...block });
        }
    }
    if (message.role === "user") {
        // Links and bodies may straddle image blocks. Project the visible ranges
        // onto the original blocks so image order and text IDs survive replay.
        const raw = content.filter(isTextBlock).map(block => block.text).join("");
        // Recover the host ID when ACP assigns its own. The store also checks the visible text hash.
        const id = /<context ref="insight-selection:\/\/project">\{"messageId":"([a-f0-9-]{36})"/.exec(raw)?.[1];
        const filtered = filterTextBlocks(content, raw, hiddenPromptTexts);
        return filtered.length ? [{ ...message, ...(id && { id }), content: filtered }] : [];
    }
    const filtered = [];
    for (let index = 0; index < content.length;) {
        const block = content[index];
        if (!isTextBlock(block)) {
            filtered.push(block);
            index++;
            continue;
        }
        let end = index + 1;
        while (end < content.length && content[end].type === block.type) {
            end++;
        }
        // Content IDs identify blocks, not hidden-payload boundaries. Match the full
        // textual run, then project visible ranges back onto the original blocks.
        const blocks = content.slice(index, end);
        filtered.push(...filterTextBlocks(blocks, blocks.map(part => part.text).join(""), hiddenPromptTexts));
        index = end;
    }
    return filtered.length ? [{ ...message, content: filtered }] : [];
});

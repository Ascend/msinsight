/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

const CONTEXT_REF = "insight-(?:hidden-context|system-prompt|assistant-preset|selection)://project";
const CONTEXT_TAG = `<context\\s+ref\\s*=\\s*["'](${CONTEXT_REF})["']`;
const CONTEXT_LINK = `(?:\\[[^\\]\\r\\n]*\\]\\((${CONTEXT_REF})\\)|\\[(${CONTEXT_REF})\\]|(${CONTEXT_REF}))`;
const contextMarker = () => new RegExp(`${CONTEXT_TAG}\\s*(/?)>|\\[(${CONTEXT_REF})\\]|(${CONTEXT_REF})`, "g");
const legacyContextHead = new RegExp(CONTEXT_REF);
// Agent previews can flatten or truncate the entire prompt, including resource headers.
const resourceTitle = new RegExp(`^${CONTEXT_LINK}(?:$|\\r?\\n|\\s*(?:<context|${CONTEXT_LINK}|\\{|\\.\\.\\.|\\u2026))`);
const contextTag = new RegExp(CONTEXT_TAG);

export const isContextTitle = (title) => typeof title === "string" && (resourceTitle.test(title.trim()) || contextTag.test(title));

export const hasAgentTitle = (title, sessionId) => typeof title === "string" && title.trim().length > 0
    && title.trim() !== sessionId && !isContextTitle(title);

const payloadOffset = (text, start) => {
    while (start < text.length && /\s/.test(text[start])) {
        start++;
    }
    return start;
};

const matchingPrompt = (text, start, prompts) => prompts.find((prompt) => text.startsWith(prompt, start));

const standaloneHeader = (text, start, end) => {
    let index = start - 1;
    while (index >= 0 && (text[index] === " " || text[index] === "\t")) {
        index--;
    }
    if (index >= 0 && text[index] !== "\n") {
        return false;
    }
    index = end;
    while (text[index] === " " || text[index] === "\t" || text[index] === "\r") {
        index++;
    }
    return text[index] === "\n";
};

const nextContextMarker = (pattern, text, prompts) => {
    let marker = pattern.exec(text);
    while (marker) {
        if (marker[1]) {
            return marker;
        }
        const ref = marker[3] ?? marker[4];
        const start = payloadOffset(text, pattern.lastIndex);
        const knownPayload = (ref === "insight-hidden-context://project" && text[start] === "{")
            || matchingPrompt(text, start, prompts);
        // URI mentions are visible prose. Replay headers have a standalone line
        // or a recognizable payload, regardless of their absolute text offset.
        const standalone = standaloneHeader(text, marker.index, pattern.lastIndex);
        const legacyHeader = marker[3] ? knownPayload || standalone : knownPayload && standalone;
        if (legacyHeader && !text.startsWith("<context", start)) {
            return marker;
        }
        marker = pattern.exec(text);
    }
    return marker;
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

// Adapters can group links before the question or interleave each link with its
// body. Only consume one leading link per matching body, preserving URI mentions.
const pairResourceLinks = (text, ranges) => {
    const header = new RegExp(`\\s*${CONTEXT_LINK}`, "y");
    const pending = new Map();
    const parts = [];
    for (const range of ranges) {
        header.lastIndex = range.start;
        while (range.ref && header.lastIndex < range.end) {
            const match = header.exec(text);
            if (!match || header.lastIndex > range.end) break;
            const ref = match[1] ?? match[2] ?? match[3];
            const link = { start: range.start, end: header.lastIndex };
            if (!pending.has(ref)) pending.set(ref, []);
            pending.get(ref).push(link);
            parts.push(link);
            range.start = header.lastIndex;
        }
        const paired = pending.get(range.ref)?.shift();
        if (paired) {
            paired.hidden = true;
            if (!text.slice(range.start, range.end).trim()) {
                range.end = range.start;
            } else if (text[range.end - 1] === "\n") {
                range.end -= text[range.end - 2] === "\r" ? 2 : 1;
            }
        }
        parts.push(range);
    }
    return parts;
};

const visibleTextRanges = (text, hiddenPromptTexts) => {
    if (!legacyContextHead.test(text)) {
        return [[0, text.length]];
    }
    const pattern = contextMarker();
    const prompts = hiddenPromptTexts.filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim());
    let marker = nextContextMarker(pattern, text, prompts);
    if (!marker) {
        return [[0, text.length]];
    }
    const ranges = [];
    let cursor = 0;
    while (marker) {
        const ref = marker[1] ?? marker[3] ?? marker[4];
        ranges.push({ start: cursor, end: marker.index, ref });
        const bodyStart = pattern.lastIndex;
        let end;
        if (marker[1] && !marker[2]) {
            const closing = text.indexOf("</context>", bodyStart);
            if (closing !== -1) {
                end = closing + "</context>".length;
            }
        }
        const payloadStart = payloadOffset(text, bodyStart);
        if (end === undefined && ref === "insight-hidden-context://project") {
            end = jsonObjectEnd(text, payloadStart);
        }
        if (end === undefined) {
            const prompt = matchingPrompt(text, payloadStart, prompts);
            if (prompt) {
                end = payloadStart + prompt.length;
            }
        }
        if (end === undefined) {
            // Old/unknown unbounded resource text has no reliable visible-body delimiter.
            // Do not guess its length or expose its continuation chunks.
            const next = nextContextMarker(pattern, text, prompts);
            end = next?.index ?? text.length;
        }
        cursor = end;
        pattern.lastIndex = end;
        marker = nextContextMarker(pattern, text, prompts);
    }
    ranges.push({ start: cursor, end: text.length });
    // Trim leading replay separators without losing source offsets or block identities.
    let leading = true;
    return pairResourceLinks(text, ranges).flatMap(({ start, end, hidden }) => {
        if (hidden || start === end) return [];
        if (leading) {
            const newline = /^(?:\r?\n)+/.exec(text.slice(start, end));
            start += newline?.[0].length ?? 0;
        }
        if (start === end) {
            return [];
        }
        leading = false;
        return [[start, end]];
    });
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

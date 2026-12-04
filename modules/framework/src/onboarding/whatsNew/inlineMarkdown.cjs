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
// VS Code-style inline Markdown tokenization and hyperlink classification.
const WHATS_NEW_KNOWN_MODULES = [
    'Timeline',
    'Memory',
    'Operator',
    'Summary',
    'Communication',
    'Source',
    'Details',
    'CacheFrame',
    'Statistic',
    'MemScope',
    'RL',
    'On-Chip Memory',
    'NUMA',
];
const INLINE_PATTERN = /(\*\*)?\[([^\]\r\n]+)\]\(|\*\*([^*]+)\*\*|`([^`]+)`/g;

function readLinkTarget(text, start) {
    let depth = 0;
    let href = '';
    for (let i = start; i < text.length && !/\s/.test(text[i]); i++) {
        const char = text[i];
        if (char === '\\' && ['(', ')', '\\'].includes(text[i + 1])) {
            href += text[++i];
            continue;
        }
        if (char === ')' && depth === 0) return href ? { href, end: i + 1 } : undefined;
        if (char === '(') depth++;
        if (char === ')') depth--;
        href += char;
    }
    return undefined;
}

/** Tokenize inline Markdown (`[label](href)`, `**bold**`, `` `code` ``) into structured tokens. */
function tokenizeInlineMarkdown(text) {
    if (!text) {
        return [];
    }
    const tokens = [];
    let lastIndex = 0;
    INLINE_PATTERN.lastIndex = 0;
    let match = INLINE_PATTERN.exec(text);
    while (match !== null) {
        let end = INLINE_PATTERN.lastIndex;
        let start = match.index;
        let token;
        if (match[2] !== undefined) {
            const target = readLinkTarget(text, end);
            if (!target) {
                match = INLINE_PATTERN.exec(text);
                continue;
            }
            const boldWrapper = match[1] && text.startsWith('**', target.end);
            end = target.end + (boldWrapper ? 2 : 0);
            if (match[1] && !boldWrapper) start += match[1].length;
            const label = match[2];
            const boldLabel = label.startsWith('**') && label.endsWith('**') && label.length > 4;
            token = { type: 'link', text: boldLabel ? label.slice(2, -2) : label, href: target.href,
                ...((boldWrapper || boldLabel) ? { bold: true } : {}) };
        } else if (match[3] !== undefined) {
            token = { type: 'bold', text: match[3] };
        } else {
            token = { type: 'code', text: match[4] };
        }
        if (start > lastIndex) tokens.push({ type: 'text', text: text.slice(lastIndex, start) });
        tokens.push(token);
        lastIndex = end;
        INLINE_PATTERN.lastIndex = end;
        match = INLINE_PATTERN.exec(text);
    }
    if (lastIndex < text.length) {
        tokens.push({ type: 'text', text: text.slice(lastIndex) });
    }
    return tokens;
}
/** Extract all Markdown links `[label](href)` from a string. */
function extractMarkdownLinks(text) {
    return tokenizeInlineMarkdown(text)
        .filter((token) => token.type === 'link')
        .map((token) => ({ label: token.text, href: token.href }));
}
/**
 * Classify a What's New hyperlink target into:
 * - `section`: in-page anchor (`#section-id`, `#wn-section-id`)
 * - `module`: internal MindStudio Insight module jump (`insight://module/Memory`, `module:Timeline`)
 * - `external`: external HTTP(S) URL (`https://...`, `http://...`)
 * - `invalid`: unsupported or unsafe scheme (`javascript:`, unknown module, etc.)
 */
function classifyWhatsNewLink(rawHref) {
    const href = rawHref.trim();
    if (!href) {
        return { kind: 'invalid', raw: rawHref };
    }
    const assistantControl = href.startsWith('insight://assistant/') ? href.slice('insight://assistant/'.length) : '';
    if (assistantControl === 'settings' || assistantControl === 'new-chat' || assistantControl === 'history') {
        return { kind: 'assistant', control: assistantControl };
    }
    if (href.startsWith('#')) {
        const rawId = href.slice(1).trim();
        if (!rawId) {
            return { kind: 'invalid', raw: rawHref };
        }
        const normalizedId = rawId.startsWith('wn-') ? rawId.slice(3) : rawId;
        return normalizedId ? { kind: 'section', sectionId: normalizedId } : { kind: 'invalid', raw: rawHref };
    }
    const moduleMatch = /^(?:insight:\/\/module\/|module:)([^/?#]+)$/i.exec(href);
    if (moduleMatch) {
        let requested = moduleMatch[1];
        try {
            requested = decodeURIComponent(requested).trim();
        } catch {
            requested = requested.trim();
        }
        const matched = WHATS_NEW_KNOWN_MODULES.find((name) => name.toLowerCase() === requested.toLowerCase());
        return matched
            ? { kind: 'module', moduleName: matched }
            : { kind: 'invalid', raw: rawHref };
    }
    if (/^https?:\/\/\S+$/i.test(href)) {
        return { kind: 'external', url: href };
    }
    return { kind: 'invalid', raw: rawHref };
}

function guideTargetKey(target) {
    if (target.kind === 'module') return `insight://module/${target.moduleName}`;
    if (target.kind === 'assistant') return `insight://assistant/${target.control}`;
    return undefined;
}

module.exports = { WHATS_NEW_KNOWN_MODULES, tokenizeInlineMarkdown, extractMarkdownLinks, classifyWhatsNewLink, guideTargetKey };

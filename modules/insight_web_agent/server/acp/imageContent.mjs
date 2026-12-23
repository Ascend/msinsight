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

// Codex ACP serializes pasted images as text. Only its self-contained attachment
// form is displayable here. Paths, remote links and ordinary Markdown stay text.
const imageLink = /(?<![!`\\])\[@image\]\(data:(image\/(?:png|apng|jpe?g|gif|webp|bmp|avif|x-icon));base64,([A-Za-z0-9+/]+={0,2})\)(?!`)/gi;

export const hasImagePreview = (title) => /\[@image\]\(data:image\//i.test(title);

export const imagePromptTitle = (images) => images.length === 1 ? "Image" : `${images.length} images`;

export const imageBlock = (block) => {
    const mimeType = block.mimeType ?? block.mime_type;
    if (typeof mimeType !== "string" || !mimeType.startsWith("image/") || typeof block.data !== "string" || !block.data.trim()) return;
    return {
        type: "image",
        name: typeof block.name === "string" ? block.name : "Image",
        mimeType,
        data: block.data,
    };
};

// Match across text fragments with different IDs, then project the remaining
// text onto its source blocks. An existing image/tool always ends a text run.
const splitTextRun = (blocks, result) => {
    const text = blocks.map(block => block.text).join("");
    const matches = text.matchAll(imageLink);
    let match = matches.next().value;
    if (!match) {
        for (const block of blocks) result.push(block);
        return;
    }
    let offset = 0;
    let consumed = 0;
    for (const block of blocks) {
        let cursor = Math.max(offset, consumed);
        offset += block.text.length;
        let id = block.id ?? randomUUID();
        while (match && match.index < offset) {
            const [link, mimeType, data] = match;
            if (data.length % 4 === 0) {
                if (cursor < match.index) {
                    result.push({ ...block, id, text: text.slice(cursor, match.index) });
                    id = randomUUID();
                }
                result.push({ id, ...imageBlock({ mimeType: mimeType.toLowerCase(), data }) });
                id = randomUUID();
                consumed = match.index + link.length;
                cursor = consumed;
            }
            match = matches.next().value;
        }
        if (cursor < offset) result.push({ ...block, id, text: text.slice(cursor, offset) });
    }
};

export const restoreUserImages = (content) => {
    if (!content.some(block => block.type === "text" && block.text?.includes("["))) return content;
    const result = [];
    for (let index = 0; index < content.length;) {
        if (content[index].type !== "text") {
            result.push(content[index++]);
            continue;
        }
        const start = index;
        while (index < content.length && content[index].type === "text") index++;
        splitTextRun(content.slice(start, index), result);
    }
    return result;
};

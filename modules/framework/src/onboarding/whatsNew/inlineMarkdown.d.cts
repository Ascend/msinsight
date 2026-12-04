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
export type InlineToken =
    | { type: 'text'; text: string }
    | { type: 'bold'; text: string }
    | { type: 'code'; text: string }
    | { type: 'link'; text: string; href: string; bold?: boolean };

export type WhatsNewLinkTarget =
    | { kind: 'section'; sectionId: string }
    | { kind: 'module'; moduleName: string }
    | { kind: 'assistant'; control: 'settings' | 'new-chat' | 'history' }
    | { kind: 'external'; url: string }
    | { kind: 'invalid'; raw: string };

declare const inlineMarkdown: {
    tokenizeInlineMarkdown(text: string): InlineToken[];
    extractMarkdownLinks(text: string): Array<{ label: string; href: string }>;
    classifyWhatsNewLink(rawHref: string): WhatsNewLinkTarget;
    guideTargetKey(target: WhatsNewLinkTarget): string | undefined;
};
export default inlineMarkdown;

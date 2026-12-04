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
// Static content model for the build-time bundled Release Notes page.
// Content is authored as ordered groups, sections, and blocks.

export interface I18nText {
    zh: string;
    en: string;
}

export type ContentBlock =
    | { type: 'paragraph'; text: I18nText }
    | { type: 'subheading'; text: I18nText }
    | { type: 'minorHeading'; text: I18nText }
    | { type: 'bullets'; items: I18nText[] }
    /** URL produced by importing a local asset (webpack asset module). */
    | { type: 'image'; src: string; srcEn?: string; alt?: I18nText; caption?: I18nText }
    | {
        type: 'video';
        src: string;
        poster?: string;
        caption?: I18nText;
        autoPlay?: boolean;
        controls?: boolean;
        loop?: boolean;
        muted?: boolean;
    };

export interface WhatsNewSection {
    id: string;
    title: I18nText;
    navTitle?: I18nText;
    blocks: ContentBlock[];
}

export interface WhatsNewGroup {
    id: string;
    title: I18nText;
    navTitle?: I18nText;
    intro?: I18nText;
    sections: WhatsNewSection[];
}

export interface WhatsNewGuide {
    title?: I18nText;
    text: I18nText;
}

export interface WhatsNewContent {
    version: string;
    groups: WhatsNewGroup[];
    guides?: Record<string, WhatsNewGuide>;
}

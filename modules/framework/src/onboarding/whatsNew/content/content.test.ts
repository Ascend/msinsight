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
import inlineMarkdown from '../inlineMarkdown.cjs';

const { classifyWhatsNewLink, tokenizeInlineMarkdown } = inlineMarkdown;

describe('inline Markdown tokenization and link classification', () => {
    it('keeps nested or escaped parentheses in link targets and leaves incomplete links as text', () => {
        expect(tokenizeInlineMarkdown(
            String.raw`[Nested](https://example.test/guide(v2(1))) **[Escaped](https://example.test/guide\(v2\))** [Open](https://example.test/(v2)`,
        )).toEqual([
            { type: 'link', text: 'Nested', href: 'https://example.test/guide(v2(1))' },
            { type: 'text', text: ' ' },
            { type: 'link', text: 'Escaped', href: 'https://example.test/guide(v2)', bold: true },
            { type: 'text', text: ' [Open](https://example.test/(v2)' },
        ]);
    });

    it('tokenizes inline links, bold text, and inline code, and classifies link targets safely', () => {
        const tokens = tokenizeInlineMarkdown(
            '点击**[内存页签](insight://module/Memory)**或 `Ctrl+R` 查看**详情**与[文档](https://example.com)',
        );
        expect(tokens).toEqual([
            { type: 'text', text: '点击' },
            { type: 'link', text: '内存页签', href: 'insight://module/Memory', bold: true },
            { type: 'text', text: '或 ' },
            { type: 'code', text: 'Ctrl+R' },
            { type: 'text', text: ' 查看' },
            { type: 'bold', text: '详情' },
            { type: 'text', text: '与' },
            { type: 'link', text: '文档', href: 'https://example.com' },
        ]);

        expect(classifyWhatsNewLink('#timeline-summary')).toEqual({
            kind: 'section',
            sectionId: 'timeline-summary',
        });
        expect(classifyWhatsNewLink('insight://module/memory')).toEqual({
            kind: 'module',
            moduleName: 'Memory',
        });
        expect(classifyWhatsNewLink('https://msinsight.readthedocs.io/zh-cn/26.2.0/')).toEqual({
            kind: 'external',
            url: 'https://msinsight.readthedocs.io/zh-cn/26.2.0/',
        });
        expect(classifyWhatsNewLink('javascript:alert(1)').kind).toBe('invalid');
        expect(classifyWhatsNewLink('insight://module/UnknownModule').kind).toBe('invalid');
    });
});

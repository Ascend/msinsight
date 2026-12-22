/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import type { ReportDocument } from './artifacts';

const text = (value: string): string => value.replace(/\s+/g, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]~])/g, '\\$1');

const block = (value: string): string => value.trim() ? `\n\n${value.trim()}\n\n` : '';

const code = (element: Element): string => {
    const value = element.textContent ?? '';
    let width = element.tagName === 'PRE' ? 3 : 1;
    for (const [run] of value.matchAll(/`+/g)) width = Math.max(width, run.length + 1);
    const fence = '`'.repeat(width);
    if (element.tagName === 'PRE') {
        const language = element.querySelector('code')?.className.match(/\blanguage-([\w+-]+)/)?.[1] ?? '';
        return block(`${fence}${language}\n${value.trimEnd()}\n${fence}`);
    }
    const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
    return fence + pad + value + pad + fence;
};

const table = (element: HTMLTableElement, render: (node: Node) => string): string => {
    const rows = Array.from(element.rows, row => Array.from(row.cells, cell =>
        render(cell).trim().replace(/\n+/g, '<br>').replace(/\|/g, '\\|')));
    const caption = element.caption ? block(render(element.caption)) : '';
    if (!rows[0]?.length) return caption;
    const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
    const hasHeader = Boolean(element.tHead?.rows.length) || Boolean(element.rows[0].querySelector('th'));
    const header = hasHeader ? rows[0] : rows[0].map(() => '');
    const data = hasHeader ? rows.slice(1) : rows;
    return caption + block([line(header), line(header.map(() => '---')), ...data.map(line)].join('\n'));
};

// Parse in an inert template. Never mount generated nodes, run scripts, or copy
// event attributes, workspace bindings or external resource URLs into the file.
export const reportMarkdown = (report: ReportDocument, chartHint: string, snapshot?: string): string => {
    const template = document.createElement('template');
    template.innerHTML = snapshot ?? report.html;
    const root = template.content;
    root.querySelectorAll('script, style, title:not(svg title), template, noscript, iframe, object, embed, button:not([data-insight-action]), input, select, textarea, [hidden], [aria-hidden="true"]')
        .forEach(element => element.remove());
    const heading = root.querySelector('h1');
    if (heading?.textContent?.trim() === report.title) heading.remove();
    const headingOffset = root.querySelector('h1') ? 1 : 0;
    const children = (node: Node, depth: number): string =>
        Array.from(node.childNodes, child => render(child, depth + 1)).join('');
    const render = (node: Node, depth: number): string => {
        if (node.nodeType === Node.TEXT_NODE) return text(node.textContent ?? '');
        if (!(node instanceof Element) || depth > 100) return '';
        const tag = node.tagName.toLowerCase();
        const inner = (child: Node): string => children(child, depth);
        switch (tag) {
            case 'table': return table(node as HTMLTableElement, inner);
            case 'br': return '\n';
            case 'hr': return block('---');
            case 'pre': case 'code': return code(node);
            case 'b': case 'strong': return `**${inner(node)}**`;
            case 'em': case 'i': return `*${inner(node)}*`;
            case 'blockquote': return block(inner(node).trim().replace(/^/gm, '> '));
            case 'ol': case 'ul': {
                const start = (node as HTMLOListElement).start || 1;
                return block(Array.from(node.children, (item, i) => {
                    const prefix = tag === 'ol' ? `${start + i}. ` : '- ';
                    return prefix + inner(item).trim().replace(/\n+/g, '\n' + ' '.repeat(prefix.length));
                }).join('\n'));
            }
            case 'svg': case 'canvas': case 'img': {
                const label = node.getAttribute('aria-label') ?? node.getAttribute('alt') ?? node.querySelector('title, desc')?.textContent;
                return block(`> ${label ? text(label) + ' · ' : ''}${chartHint}`);
            }
            default: {
                const content = inner(node);
                if (/^h[1-6]$/.test(tag)) return block('#'.repeat(Math.min(6, Number(tag[1]) + headingOffset)) + ' ' + content.trim());
                return /^(p|div|section|article|header|footer|main|aside|figure|figcaption|summary|details|dl|dt|dd)$/.test(tag) ? block(content) : content;
            }
        }
    };
    const body = children(root, 0).trim().replace(/\n(?:[ \t]*\n){2,}/g, '\n\n');
    return [`# ${text(report.title)}`, report.description && text(report.description), body].filter(Boolean).join('\n\n') + '\n';
};

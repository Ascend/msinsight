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

export type ReportExportOptions =
    | { format: 'html'; styles: string }
    | { format: 'markdown'; markdown: string };

export interface ReportFile {
    filename: string;
    content: string;
}

// Browser downloads and desktop saves use the same filename, sandbox and viewer policy.
const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The restrictive policy must precede any report markup inside the sandbox.
export const reportFrame = (html: string, styles: string, viewerScript = ''): string => `<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${styles}</style>
${viewerScript}</head><body>${html}</body></html>`;

const offlineHtml = (report: ReportDocument, styles: string): string => {
    // Never promote generated markup to a top-level file with access to its host.
    const title = escapeHtml(report.title);
    const frame = reportFrame(report.html, styles + `
        [data-insight-action] { cursor: default !important; text-decoration: none !important; }
        :is(button, a)[data-insight-action] { pointer-events: none; }
    `);
    return `<!doctype html><html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>html, body, iframe { display: block; margin: 0; border: 0; width: 100%; height: 100%; color-scheme: light dark; }</style>
</head><body><iframe title="${title}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtml(frame)}"></iframe></body></html>`;
};

export const buildReportFile = (
    report: ReportDocument,
    options: ReportExportOptions,
    date = new Date(),
): ReportFile => {
    // Leave space for the extension, version and date on UTF-8 filesystems.
    const clean = report.title.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '');
    const prefix = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(clean) ? '_' : '';
    const title = prefix + Array.from(clean).slice(0, 50).join('') || 'report';
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('');
    const name = `${title}_V${report.version}_${day}`;
    if (options.format === 'html') return { filename: name + '.html', content: offlineHtml(report, options.styles) };
    if (options.format === 'markdown') return { filename: name + '.md', content: options.markdown };
    throw new Error('Unsupported report format');
};

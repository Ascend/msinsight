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
import type { ReportDocument } from '../artifacts';
import { buildReportFile } from '../reportFile';
import { reportMarkdown } from '../reportMarkdown';
import { reportStyles } from '../reportStyles';

const report: ReportDocument = {
    kind: 'visualization',
    artifactId: '11111111-2222-4333-8888-555555555555',
    version: 2,
    title: '通信分析',
    description: '慢卡统计',
    createdAt: '2026-12-20T00:00:00Z',
    versions: [],
    html: '<h1>通信分析</h1><p>Rank 2</p>',
};

test('standalone HTML keeps the original interactive code inside a sandbox and omits host bindings', () => {
    const html = '<button onclick="this.textContent=2">1</button><script>const value = "</iframe>"</script>';
    const document = { ...report, html, title: 'A "</title><script>bad()</script>', sourceId: 'workspace-only' };
    const file = buildReportFile(document, { format: 'html', styles: reportStyles }, new Date(2026, 11, 21));
    expect(file.filename).toMatch(/_V2_20261221\.html$/);
    expect(file.filename).not.toMatch(/[<>:"/\\|?*]/);
    const parsed = new DOMParser().parseFromString(file.content, 'text/html');
    expect(parsed.title).toEqual(document.title);
    expect(parsed.querySelector('script')).toBeNull();
    const frame = parsed.querySelector('iframe');
    expect(frame?.getAttribute('sandbox')).toEqual('allow-scripts');
    expect(frame?.srcdoc).toContain(html);
    expect(frame?.srcdoc).toContain('--mi-color-primary');
    expect(frame?.srcdoc).toContain('connect-src \'none\'');
    expect(file.content).not.toMatch(/insightReport\/|workspace-only|artifactId|acpCapabilityToken/);
});

test('exports one GFM document with sections, tables, lists, chart descriptions and literal code', () => {
    const html = `<!doctype html><html><head><title>Ignore</title><style>bad</style></head><body>
        <h1>通信分析</h1><h2>耗时</h2><p><strong>数值</strong> &lt; 42</p>
        <table><caption>单步数据</caption><tr><th>卡</th><th>耗时</th></tr>
        <tr data-insight-action="a"><td>A|B</td><td>7 ms<br>10 ms</td></tr></table>
        <ol><li>Check <code>rank_id</code></li><li>Repeat</li></ol>
        <figure><svg><title>趋势</title><path d="M0,0"></path></svg><figcaption>每日变化</figcaption></figure>
        <canvas aria-label="统计"></canvas>
        <pre><code class="language-py">print('&#96;&#96;&#96;')</code></pre>
        <script>bad()</script><button>跳转</button><span hidden>bad</span>
        <a href="https://example.com">原文</a></body></html>`;
    const markdown = reportMarkdown({ ...report, html }, 'View in HTML');
    expect(markdown).toContain('# 通信分析\n\n慢卡统计\n\n## 耗时');
    expect(markdown).toContain('**数值** &lt; 42');
    expect(markdown).toContain('单步数据\n\n| 卡 | 耗时 |\n| --- | --- |\n| A\\|B | 7 ms<br>10 ms |');
    expect(markdown).toContain('1. Check `rank_id`\n2. Repeat');
    expect(markdown).toContain('趋势 · View in HTML');
    expect(markdown).toContain('统计 · View in HTML');
    expect(markdown).toContain('每日变化');
    expect(markdown).toContain('````py\nprint(\'```\')\n````');
    expect(markdown).toContain('原文');
    expect(markdown).not.toMatch(/Ignore|bad|跳转|data-insight-action|example.com|<script>/);
    expect(buildReportFile(report, { format: 'markdown', markdown }, new Date(2026, 0, 2))).toEqual({
        filename: '通信分析_V2_20260102.md', content: markdown,
    });
});

test('prefers rendered rows over the script source and preserves the first row of a headerless table', () => {
    const snapshot = '<table><tr><td>Rank 1</td><td>42</td></tr></table><script>alert(42)</script>';
    const result = reportMarkdown(report, 'Chart', snapshot);
    expect(result).toContain('| Rank 1 | 42 |');
    expect(result).not.toMatch(/Rank 2|alert/);
});

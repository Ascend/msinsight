/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { CitationContext, citationView, renderCitationMarkers } from '../../../components/markdown/Citations';
import { MarkdownRenderer } from '../../../components/markdown/MarkdownRenderer';
import type { CitationSource } from '../../../types';

const originalContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => ({
        font: '', measureText: () => ({ actualBoundingBoxAscent: 11 }),
    })) as unknown as typeof originalContext;
});
afterAll(() => { HTMLCanvasElement.prototype.getContext = originalContext; });

const id = 'r_12345678-1234-1234-1234-123456789abc_1';
const source: CitationSource = {
    citationId: id,
    docName: 'guide.md',
    title: 'Guide',
    section: 'Start',
    repositoryUrl: 'https://github.com/example/docs',
    sourcePath: 'docs/guide.md',
    sourceCommit: 'a'.repeat(40),
    sourceUrl: `https://github.com/example/docs/blob/${'a'.repeat(40)}/docs/guide.md`,
    sourceUrlOrigin: 'package',
};

test('only registered citations become links; code is not interpreted', () => {
    const text = `Claim [[cite:${id}]] and [[cite:unknown]]`;
    const view = citationView(text, { [id]: source });
    expect(renderCitationMarkers(text, view, false)).toContain(`[1](#rag-cite-${id})`);
    expect(renderCitationMarkers(text, view, false)).toContain('[引用未验证]');
    expect(citationView(`\`[[cite:${id}]]\``, { [id]: source }).references).toHaveLength(0);
    expect(renderCitationMarkers(`Claim [[cite:${id}`, view, true)).toBe('Claim ');
});

test('same document version is deduplicated into a single number', () => {
    const second = id.replace('_1', '_2');
    const text = `[[cite:${id}]] [[cite:${second}]]`;
    const view = citationView(text, { [id]: source, [second]: { ...source, citationId: second } });
    expect(view.numbers[second]).toBe(1);
    expect(view.references).toHaveLength(1);
});

test.each([null, 'javascript:alert(1)', 'https://github.com/example/docs/blob/master/doc.md',
    `https://github.com/example/docs/blob/${source.sourceCommit}/docs//guide.md`,
])('unavailable or invalid link %s falls back to a plain numbered marker', sourceUrl => {
    const view = citationView(`[[cite:${id}]]`, { [id]: { ...source, sourceUrl } });
    expect(renderCitationMarkers(`[[cite:${id}]]`, view, false)).toBe('[1]');
});

test('streamed badges and their hover cards link to the same registered URL', async () => {
    const full = `Claim [[cite:${id}]]`;
    const partial = `Claim [[cite:${id}`;
    const screen = render(<CitationContext.Provider value={citationView(partial, { [id]: source })}>
        <MarkdownRenderer text={partial} streaming />
    </CitationContext.Provider>);
    expect(screen.queryByRole('link')).toBeNull();
    screen.rerender(<CitationContext.Provider value={citationView(full, { [id]: source })}>
        <MarkdownRenderer text={full} />
    </CitationContext.Provider>);
    const badge = screen.getByRole('link', { name: '1: guide.md' });
    expect(badge.getAttribute('href')).toBe(source.sourceUrl);
    fireEvent.mouseEnter(badge);
    const card = await screen.findByRole('link', { name: source.title });
    expect(card.getAttribute('href')).toBe(source.sourceUrl);
    expect(card.textContent).toContain(source.sourceUrl);
    screen.rerender(<CitationContext.Provider value={citationView(full, {})}>
        <MarkdownRenderer text={full} />
    </CitationContext.Provider>);
    expect(screen.queryByRole('link')).toBeNull();
});

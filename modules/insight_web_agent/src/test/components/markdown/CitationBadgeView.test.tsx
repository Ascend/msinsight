/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CitationBadgeView } from '../../../components/markdown/CitationBadgeView';

const url = 'https://gitcode.com/example/docs/blob/commit/guide.md';
const originalContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => ({
        font: '', measureText: () => ({ actualBoundingBoxAscent: 11 }),
    })) as unknown as typeof originalContext;
});
afterAll(() => { HTMLCanvasElement.prototype.getContext = originalContext; });

const mount = () => render(<p><CitationBadgeView url={url} number={12} title="Document title" docName="guide.md" /></p>);

test('glyph ascent controls the rectangle top, pointer controls the popup, both links use the original URL', () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    expect(badge.parentElement?.style.getPropertyValue('--citation-ascent')).toBe('11px');
    fireEvent.mouseEnter(badge, { clientX: 120, clientY: 80 });
    const popup = screen.getByRole('tooltip');
    expect(popup.parentElement).toBe(document.body);
    expect(popup.style.top).toBe('92px');
    expect(popup.style.left).toBe('108px');
    expect(screen.getByRole('link', { name: 'Document title' }).getAttribute('href')).toBe(url);
    expect(screen.getByRole('link', { name: url }).getAttribute('href')).toBe(url);
    expect(screen.getByRole('link', { name: url }).getAttribute('rel')).toBe('noopener noreferrer');
});

test('popup remains available when moving from the badge onto the link', async () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    fireEvent.mouseEnter(badge);
    fireEvent.mouseLeave(badge);
    fireEvent.mouseEnter(screen.getByRole('tooltip'));
    expect(screen.getByRole('link', { name: url })).toBeTruthy();
    fireEvent.mouseLeave(screen.getByRole('tooltip'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
});

test('keyboard and touch can reveal the popup; Escape and scroll dismiss it', () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    fireEvent.focus(badge);
    expect(badge.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(badge);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.scroll(window);
    expect(screen.queryByRole('tooltip')).toBeNull();
});

test('popup position stays inside the viewport near its edges', () => {
    mount();
    fireEvent.mouseEnter(screen.getByRole('link', { name: '12: guide.md' }), { clientX: 99999, clientY: 99999 });
    const popup = screen.getByRole('tooltip');
    expect(parseFloat(popup.style.left)).toBeLessThan(window.innerWidth);
    expect(parseFloat(popup.style.top)).toBeLessThan(window.innerHeight);
});

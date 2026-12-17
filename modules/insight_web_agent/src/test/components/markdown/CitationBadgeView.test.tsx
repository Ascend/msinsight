/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import * as testing from '@testing-library/react';
import { ACP_MESSAGE_CHANNEL } from '@insight/lib/FrontendAgentCommand';
import { CitationBadgeView } from '../../../components/markdown/CitationBadgeView';
import { showMessage } from '../../../components/feedback/showMessage';

jest.mock('../../../components/feedback/showMessage', () => ({ showMessage: jest.fn() }));

const { fireEvent, render, screen, waitFor } = testing;
const url = `https://gitcode.com/example/docs/blob/${'a'.repeat(40)}/user%20guide.md`;
const originalContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => ({
        font: '', measureText: () => ({ actualBoundingBoxAscent: 11 }),
    })) as unknown as typeof originalContext;
});
afterAll(() => { HTMLCanvasElement.prototype.getContext = originalContext; });

const mount = (): void => {
    render(<p><CitationBadgeView url={url} number={12} title="Document title" docName="guide.md" /></p>);
};

test.each(['accepted', 'rejected', 'timeout'])('only the external browser menu action sends IPC: %s', async outcome => {
    const parent = Object.getOwnPropertyDescriptor(window, 'parent');
    const originalChannel = Object.getOwnPropertyDescriptor(window, 'MessageChannel');
    const originalUrl = window.location.href;
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    const port1 = { close: jest.fn(), onmessage: jest.fn() };
    const port2 = { close: jest.fn() };
    Object.defineProperty(window, 'MessageChannel', { configurable: true, value: jest.fn(() => ({ port1, port2 })) });
    const postMessage = jest.fn();
    Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage } });
    try {
        mount();
        fireEvent.click(screen.getByRole('link', { name: '12: guide.md' }));
        const card = screen.getByRole('link', { name: 'Document title' });
        expect(card.getAttribute('target')).toBe('_blank');
        expect(card.getAttribute('href')).toBe(url);
        expect(fireEvent.click(card)).toBe(true);
        expect(postMessage).not.toHaveBeenCalled();

        window.history.replaceState({}, '', '/?hostOpensLinks=true');
        fireEvent.click(screen.getByRole('link', { name: '12: guide.md' }));
        expect(postMessage).not.toHaveBeenCalled();
        for (const target of [card, screen.getByText('Document title'), screen.getByText(url)]) {
            expect(fireEvent.click(target)).toBe(true);
        }
        expect(postMessage).not.toHaveBeenCalled();
        expect(fireEvent.contextMenu(card, { clientX: 100, clientY: 80 })).toBe(false);
        expect(screen.getByRole('tooltip').contains(card)).toBe(true);
        const items = await screen.findAllByRole('menuitem');
        expect(items.map(item => item.textContent)).toEqual(['Open in external browser', 'Copy link address']);
        jest.useFakeTimers();
        fireEvent.click(items[0]);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(postMessage).toHaveBeenCalledWith({
            channel: ACP_MESSAGE_CHANNEL, event: 'insightWebAgent/openLink', body: { url, kind: 'citation' },
        }, expect.any(String), [port2]);
        expect(showMessage).not.toHaveBeenCalled();
        await testing.act(async () => {
            if (outcome !== 'timeout') port1.onmessage({ data: outcome === 'accepted' });
            jest.advanceTimersByTime(3100);
        });
        expect(port1.close).toHaveBeenCalledTimes(1);
        expect(open).not.toHaveBeenCalled();
        if (outcome === 'accepted') expect(showMessage).not.toHaveBeenCalled();
        else expect(showMessage).toHaveBeenCalledWith('error', expect.stringContaining('Could not open'));
    } finally {
        jest.useRealTimers();
        if (originalChannel) Object.defineProperty(window, 'MessageChannel', originalChannel);
        else Reflect.deleteProperty(window, 'MessageChannel');
        if (parent) Object.defineProperty(window, 'parent', parent);
        window.history.replaceState({}, '', originalUrl);
    }
});

test('the citation stays visible while using its menu and resumes closing after selection', async () => {
    jest.useFakeTimers();
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    try {
        mount();
        fireEvent.mouseEnter(screen.getByRole('link', { name: '12: guide.md' }));
        const popup = screen.getByRole('tooltip');
        fireEvent.contextMenu(screen.getByText('Document title'), { clientX: 120, clientY: 90 });
        const item = await screen.findByRole('menuitem', { name: 'Open in external browser' });
        fireEvent.mouseLeave(popup, { relatedTarget: item });
        await testing.act(async () => { jest.advanceTimersByTime(600); });
        fireEvent.pointerDown(item);
        expect(screen.getByRole('tooltip')).toBe(popup);
        fireEvent.click(item);
        expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
        testing.act(() => { jest.advanceTimersByTime(301); });
        expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
        jest.useRealTimers();
    }
});

test('the positioned popup contains one focusable link for the whole card', () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    expect(badge.parentElement?.style.getPropertyValue('--citation-ascent')).toBe('11px');
    fireEvent.mouseEnter(badge, { clientX: 120, clientY: 80 });
    const popup = screen.getByRole('tooltip');
    expect(popup.parentElement).toBe(document.body);
    expect(popup.style.top).toBe('92px');
    expect(popup.style.left).toBe('108px');
    const card = testing.within(popup).getByRole('link');
    expect(card.getAttribute('href')).toBe(url);
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    expect(card.contains(screen.getByText(url))).toBe(true);
    expect(card.querySelector('svg')).not.toBeNull();
    fireEvent.keyDown(badge, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(card);
});

test('popup remains available when moving from the badge onto the link', async () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    fireEvent.mouseEnter(badge);
    fireEvent.mouseLeave(badge);
    fireEvent.mouseEnter(screen.getByRole('tooltip'));
    expect(screen.getByRole('link', { name: 'Document title' })).toBeTruthy();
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

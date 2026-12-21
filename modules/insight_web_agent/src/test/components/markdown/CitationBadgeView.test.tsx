/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import * as testing from '@testing-library/react';
import i18n from '@insight/lib/i18n';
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

test.each(['accepted', 'rejected', 'timeout'])('a card click requests the system browser once: %s', async outcome => {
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
        window.history.replaceState({}, '', '/?hostOpensLinks=true');
        mount();
        fireEvent.click(screen.getByRole('link', { name: '12: guide.md' }));
        const card = screen.getByRole('link', { name: 'Document title' });
        expect(card.getAttribute('target')).toBe('_blank');
        expect(card.getAttribute('href')).toBe(url);
        const copy = screen.getByRole('button', { name: 'Copy link' });
        for (const target of [card, screen.getByText(url), copy, screen.getByRole('group')]) {
            expect(fireEvent.contextMenu(target)).toBe(false);
        }
        expect(screen.queryByRole('menu')).toBeNull();
        expect(postMessage).not.toHaveBeenCalled();
        jest.useFakeTimers();
        const target = outcome === 'accepted' ? card : screen.getByText(outcome === 'rejected' ? 'Document title' : url);
        expect(fireEvent.click(target)).toBe(false);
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

test('copying the full URL shows a temporary check without navigating or dismissing the card', async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    await i18n.changeLanguage('zhCN');
    try {
        mount();
        fireEvent.mouseEnter(screen.getByRole('link', { name: '12: guide.md' }));
        const popup = screen.getByRole('group');
        const button = screen.getByRole('button', { name: '复制链接' });
        expect(button.closest('a')).toBeNull();
        fireEvent.mouseEnter(button);
        expect((await screen.findByRole('tooltip')).textContent).toBe('复制链接');
        jest.useFakeTimers();
        fireEvent.pointerDown(button);
        await testing.act(async () => { fireEvent.click(button); });
        expect(writeText).toHaveBeenCalledWith(url);
        expect(open).not.toHaveBeenCalled();
        expect(screen.getByRole('group')).toBe(popup);
        expect(screen.getByRole('button', { name: '已复制' })).toBe(button);
        testing.act(() => { jest.advanceTimersByTime(1500); });
        expect(screen.getByRole('button', { name: '复制链接' })).toBe(button);
    } finally {
        jest.useRealTimers();
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
        await testing.act(async () => { await i18n.changeLanguage('enUS'); });
    }
});

test.each([true, false])('restricted WebView clipboard falls back to document copy: %s', async success => {
    const original = document.execCommand;
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn().mockRejectedValue(new Error('denied')) } });
    let selected: string | undefined;
    document.execCommand = jest.fn(() => {
        selected = document.querySelector('textarea')?.value;
        return success;
    });
    try {
        mount();
        fireEvent.click(screen.getByRole('link', { name: '12: guide.md' }));
        const button = screen.getByRole('button', { name: 'Copy link' });
        await testing.act(async () => { fireEvent.click(button); });
        expect(document.execCommand).toHaveBeenCalledWith('copy');
        expect(selected).toBe(url);
        expect(document.querySelector('textarea')).toBeNull();
        expect(screen.getByRole('button', { name: success ? 'Copied' : 'Copy link' })).toBe(button);
        if (!success) expect(showMessage).toHaveBeenCalledWith('error', expect.stringContaining('Could not copy'));
    } finally {
        document.execCommand = original;
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
    }
});

test.each([true, false])('reports late clipboard failure without updating a closed popup: success=%s', async success => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const original = document.execCommand;
    let finish: () => void;
    const pending = new Promise<void>((resolve, reject) => {
        finish = () => { if (success) resolve(); else reject(new Error('denied')); };
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => pending } });
    document.execCommand = jest.fn(() => false);
    try {
        mount();
        const badge = screen.getByRole('link', { name: '12: guide.md' });
        fireEvent.mouseEnter(badge);
        fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
        fireEvent.mouseLeave(screen.getByRole('group'));
        await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
        await testing.act(async () => { finish(); });
        expect(screen.queryByRole('group')).toBeNull();
        if (success) expect(showMessage).not.toHaveBeenCalled();
        else expect(showMessage).toHaveBeenCalledWith('error', expect.stringContaining('Could not copy'));
        fireEvent.mouseEnter(badge);
        expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    } finally {
        document.execCommand = original;
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
    }
});

test('the positioned popup contains one focusable link for the whole card', () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    expect(badge.parentElement?.style.getPropertyValue('--citation-ascent')).toBe('11px');
    fireEvent.mouseEnter(badge, { clientX: 120, clientY: 80 });
    const popup = screen.getByRole('group');
    expect(popup.parentElement).toBe(document.body);
    expect(popup.style.top).toBe('92px');
    expect(popup.style.left).toBe('108px');
    const card = testing.within(popup).getByRole('link');
    expect(card.getAttribute('href')).toBe(url);
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    expect(card.contains(screen.getByText(url))).toBe(true);
    expect(card.querySelector('svg')).not.toBeNull();
    expect(fireEvent.click(card)).toBe(true);
    fireEvent.keyDown(badge, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(card);
});

test.each(['card', 'copy'])('mouse focus on the %s does not pin the popup after pointer exit', async target => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn().mockResolvedValue(undefined) } });
    jest.useFakeTimers();
    try {
        mount();
        fireEvent.mouseEnter(screen.getByRole('link', { name: '12: guide.md' }));
        const popup = screen.getByRole('group');
        const control = testing.within(popup).getByRole(target === 'card' ? 'link' : 'button');
        // jsdom does not distinguish pointer focus from keyboard focus.
        const matches = control.matches.bind(control);
        jest.spyOn(control, 'matches').mockImplementation(selector => selector === ':focus-visible' ? false : matches(selector));
        await testing.act(async () => {
            control.focus();
            fireEvent.click(control);
        });
        expect(document.activeElement).toBe(control);
        fireEvent.mouseLeave(popup);
        testing.act(() => { jest.advanceTimersByTime(299); });
        expect(screen.getByRole('group')).toBe(popup);
        testing.act(() => { jest.advanceTimersByTime(1); });
        expect(screen.queryByRole('group')).toBeNull();
    } finally {
        jest.useRealTimers();
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
    }
});

test('moving the pointer away preserves keyboard focus inside the popup', () => {
    jest.useFakeTimers();
    try {
        mount();
        const badge = screen.getByRole('link', { name: '12: guide.md' });
        testing.act(() => badge.focus());
        fireEvent.keyDown(badge, { key: 'ArrowDown' });
        const popup = screen.getByRole('group');
        fireEvent.mouseLeave(popup);
        testing.act(() => { jest.advanceTimersByTime(301); });
        expect(document.activeElement).toBe(testing.within(popup).getByRole('link'));
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('group')).toBeNull();
    } finally {
        jest.useRealTimers();
    }
});

test('popup remains available when moving from the badge onto the link', async () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    fireEvent.mouseEnter(badge);
    fireEvent.mouseLeave(badge);
    fireEvent.mouseEnter(screen.getByRole('group'));
    expect(screen.getByRole('link', { name: 'Document title' })).toBeTruthy();
    fireEvent.mouseLeave(screen.getByRole('group'));
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
});

test('keyboard and touch can reveal the popup; Escape and scroll dismiss it', () => {
    mount();
    const badge = screen.getByRole('link', { name: '12: guide.md' });
    fireEvent.focus(badge);
    expect(badge.getAttribute('aria-controls')).toBe(screen.getByRole('group').id);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    fireEvent.click(badge);
    expect(screen.getByRole('group')).toBeTruthy();
    fireEvent.scroll(window);
    expect(screen.queryByRole('group')).toBeNull();
});

test('popup position stays inside the viewport near its edges', () => {
    mount();
    fireEvent.mouseEnter(screen.getByRole('link', { name: '12: guide.md' }), { clientX: 99999, clientY: 99999 });
    const popup = screen.getByRole('group');
    expect(parseFloat(popup.style.left)).toBeLessThan(window.innerWidth);
    expect(parseFloat(popup.style.top)).toBeLessThan(window.innerHeight);
});

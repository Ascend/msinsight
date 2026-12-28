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
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { WhatsNewPage } from './WhatsNewPage';
import type { WhatsNewContent } from './content/types';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh' } }),
}));

const text = (zh: string): { zh: string; en: string } => ({ zh, en: zh });
const content: WhatsNewContent = {
    version: '1.0.0',
    groups: [
        {
            id: 'custom',
            title: text('Custom group'),
            navTitle: text('Group shortcut'),
            intro: text('About this group'),
            sections: [{
                id: 'intro',
                title: text('Intro'),
                navTitle: text('Intro shortcut'),
                blocks: [
                    { type: 'paragraph', text: text('[Jump](#other) [Module](module:Timeline) [Docs](https://example.test/docs)') },
                    { type: 'image', src: 'intro.svg', alt: text('Sample image') },
                ],
            }],
        },
        { id: 'second', title: text('Second group'), sections: [{ id: 'other', title: text('Other'), blocks: [] }] },
    ],
};

beforeAll(() => {
    HTMLDialogElement.prototype.show = function (): void { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.show;
    HTMLDialogElement.prototype.close = function (): void { this.removeAttribute('open'); };
    HTMLElement.prototype.scrollTo = jest.fn();
    HTMLElement.prototype.scrollBy = jest.fn();
});

describe('WhatsNewPage', () => {
    it('does not report display when the native dialog fails to open', () => {
        const onRendered = jest.fn();
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const show = jest.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(() => {
            throw new Error('Dialog unavailable');
        });
        try {
            expect(() => render(<WhatsNewPage content={content} onClose={jest.fn()} onRendered={onRendered} />))
                .toThrow('Dialog unavailable');
            expect(onRendered).not.toHaveBeenCalled();
        } finally {
            show.mockRestore();
            error.mockRestore();
        }
    });

    it('renders grouped chapters and marks a populated release rendered', () => {
        const onRendered = jest.fn();
        const view = render(<WhatsNewPage content={content} onClose={jest.fn()} onRendered={onRendered} />);
        expect(onRendered).toHaveBeenCalledTimes(1);
        expect(view.getByText('1.0.0').closest('h1')).not.toBeNull();
        const directory = view.getByRole('navigation');
        expect(Array.from(directory.querySelectorAll('button'), button => button.textContent))
            .toEqual(['Group shortcut', '1.1 Intro shortcut', 'Second group', '2.1 Other']);
        expect(view.getByRole('button', { name: 'Group shortcut' }).getAttribute('aria-current')).toBe('true');
        expect(view.getByRole('heading', { name: 'Custom group' })).toBeTruthy();
        expect(view.getByRole('heading', { name: '1.1 Intro' })).toBeTruthy();
        expect(view.getByRole('heading', { name: '2.1 Other' })).toBeTruthy();
        expect(view.getByText('About this group')).toBeTruthy();
    });

    it('limits directory labels to eight full-width characters without shortening numbered headings', () => {
        const titles = ['自定义可视化报告', '添加界面元素到对话框', 'Profiling&Ftrace联合采集分析', '算子MFU分析'];
        const group = {
            id: 'highlights',
            title: text('亮点特性'),
            sections: titles.map((title, i) => ({ id: `feature-${i}`, title: text(title), blocks: [] })),
        };
        const view = render(<WhatsNewPage content={{ ...content, groups: [group] }} onClose={jest.fn()} />);
        const labels = ['自定义可视化报告', '添加界面元素到对...', 'Profiling&Ftrace...', '算子MFU分析'];
        titles.forEach((title, i) => {
            const full = `1.${i + 1} ${title}`;
            const button = view.getByRole('button', { name: full });
            expect(button.textContent).toBe(`1.${i + 1} ${labels[i]}`);
            expect(button.title).toBe(full);
            expect(view.getByRole('heading', { name: full }).closest('section')?.id).toBe(`feature-${i}`);
        });
    });

    it('reports that the dialog rendered even when it shows the empty state', () => {
        const onRendered = jest.fn();
        const view = render(<WhatsNewPage content={null} onClose={jest.fn()} onRendered={onRendered} />);
        expect(onRendered).toHaveBeenCalledTimes(1);
        expect(view.getByText('whatsNew.emptyTitle')).toBeTruthy();
    });

    it('keeps chapter and external links open, then docks and restores the same reader on a module jump', () => {
        const onClose = jest.fn();
        const onSwitchModule = jest.fn(() => true);
        const onOpenExternalUrl = jest.fn();
        const view = render(<WhatsNewPage content={content} onClose={onClose}
            onSwitchModule={onSwitchModule} onOpenExternalUrl={onOpenExternalUrl} />);
        const reader = view.getByRole('region');
        fireEvent.click(view.getByRole('link', { name: 'Jump' }));
        expect(document.activeElement?.id).toBe('other');
        fireEvent.click(view.getByRole('link', { name: 'Docs' }));
        expect(onOpenExternalUrl).toHaveBeenCalledWith('https://example.test/docs');
        fireEvent.click(view.getByRole('button', { name: 'Module' }));
        expect(onSwitchModule).toHaveBeenCalledWith('Timeline');
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.restore' }));
        expect(view.getByRole('region')).toBe(reader);
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(view.getByLabelText('whatsNew.close'));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the reader open and explains when a linked module is unavailable', () => {
        const view = render(<WhatsNewPage content={content} onClose={jest.fn()} onSwitchModule={() => false} />);
        fireEvent.click(view.getByRole('button', { name: 'Module' }));
        expect(view.getByText('whatsNew.moduleUnavailable').getAttribute('role')).toBe('status');
        expect(view.getByRole('region')).toBeTruthy();
        expect(view.queryByRole('button', { name: 'whatsNew.restore' })).toBeNull();
    });

    it('updates the live status and focuses the target after keyboard-style activation of a module link', () => {
        const view = render(<>
            <button type="button" data-whats-new-module="Timeline">Timeline tab</button>
            <WhatsNewPage content={content} onClose={jest.fn()} onSwitchModule={() => true} />
        </>);
        const status = view.getByRole('status');
        const link = view.getByRole('button', { name: 'Module' });
        const target = view.getByRole('button', { name: 'Timeline tab' });
        expect(status.textContent).toBe('');
        link.focus();
        fireEvent.click(link, { detail: 0 });
        expect(document.activeElement).toBe(target);
        expect(view.getByRole('status')).toBe(status);
        expect(status.textContent).toBe('Module: whatsNew.located');
        fireEvent.keyDown(target, { key: 'Enter' });
        expect(status.textContent).toBe('');
    });

    it.each(['target', 'other', 'keyboard'])('dismisses the guide on %s interaction without closing the dock', (interaction) => {
        const view = render(<>
            <button type="button" data-whats-new-module="Timeline">Timeline tab</button>
            <button type="button">Other action</button>
            <WhatsNewPage content={content} onClose={jest.fn()} onSwitchModule={() => true} />
        </>);
        const target = view.getByRole('button', { name: 'Timeline tab' });
        const other = view.getByRole('button', { name: 'Other action' });
        jest.spyOn(target, 'getBoundingClientRect').mockReturnValue({
            x: 20, y: 20, left: 20, top: 20, right: 100, bottom: 44, width: 80, height: 24, toJSON: () => ({}),
        });
        fireEvent.click(view.getByRole('button', { name: 'Module' }));
        const closeGuide = view.getByRole('button', { name: 'whatsNew.closeGuide' });
        if (interaction === 'keyboard') {
            fireEvent.keyDown(target, { key: 'Enter' });
        } else {
            fireEvent.pointerDown(interaction === 'target' ? target : other);
        }
        expect(closeGuide.isConnected).toBe(false);
        fireEvent(window, new Event('resize'));
        expect(view.queryByRole('button', { name: 'whatsNew.closeGuide' })).toBeNull();
        expect(view.getByRole('button', { name: 'whatsNew.restore' })).toBeTruthy();
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.restore' }));
        fireEvent.click(view.getByRole('button', { name: 'Module' }));
        expect(view.getByRole('button', { name: 'whatsNew.closeGuide' })).toBeTruthy();
    });

    it('opens the image preview separately and closes it without closing the notes', () => {
        const onClose = jest.fn();
        const view = render(<WhatsNewPage content={content} onClose={onClose} />);
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.zoom: Intro' }));
        expect(view.getByRole('dialog', { name: 'Intro' })).toBeTruthy();
        expect(view.getByRole('button', { name: 'whatsNew.zoomOut' }).hasAttribute('disabled')).toBe(true);
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.zoomIn' }));
        expect(view.getByRole('button', { name: 'whatsNew.zoomOut' }).hasAttribute('disabled')).toBe(false);
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.closePreview' }));
        expect(view.queryByRole('dialog', { name: 'Intro' })).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
    });

    it.each([false, true])('dismisses a guide from module input (nested iframe: %s)', (nested) => {
        const view = render(<>
            <button type="button" data-whats-new-module="Timeline">Timeline tab</button>
            {nested ? <div id="Timeline"><iframe title="module" /></div> : <iframe id="Timeline" title="module" />}
            <WhatsNewPage content={content} onClose={jest.fn()} onSwitchModule={() => true} />
        </>);
        const target = view.getByRole('button', { name: 'Timeline tab' });
        jest.spyOn(target, 'getBoundingClientRect').mockReturnValue({
            x: 20, y: 20, left: 20, top: 20, right: 100, bottom: 44, width: 80, height: 24, toJSON: () => ({}),
        });
        const frame = view.getByTitle('module') as HTMLIFrameElement;
        if (!frame.contentWindow) throw new Error('Missing module frame');
        const post = jest.spyOn(frame.contentWindow, 'postMessage').mockImplementation(() => {});
        fireEvent.click(view.getByRole('button', { name: 'Module' }));
        expect(view.getByRole('button', { name: 'whatsNew.closeGuide' })).toBeTruthy();
        const request = post.mock.calls.find(([message]) => message.event === 'observe')?.[0];
        expect(request).toBeDefined();
        fireEvent(window, new MessageEvent('message', {
            source: frame.contentWindow,
            origin: window.location.origin,
            data: { channel: 'workspaceInput', event: 'activity', binding: request.binding, kind: 'pointer', occurredAt: Date.now() },
        }));
        expect(view.queryByRole('button', { name: 'whatsNew.closeGuide' })).toBeNull();
        expect(view.getByRole('button', { name: 'whatsNew.restore' })).toBeTruthy();
        post.mockRestore();
    });

    it('minimizes from the header without navigating and restores the same reader', () => {
        const onSwitchModule = jest.fn();
        const view = render(<WhatsNewPage content={content} onClose={jest.fn()} onSwitchModule={onSwitchModule} />);
        const reader = view.getByRole('region');
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.minimize' }));
        expect(view.getByRole('button', { name: 'whatsNew.restore' })).toBeTruthy();
        expect(onSwitchModule).not.toHaveBeenCalled();
        fireEvent.click(view.getByRole('button', { name: 'whatsNew.restore' }));
        expect(view.getByRole('region')).toBe(reader);
    });
});

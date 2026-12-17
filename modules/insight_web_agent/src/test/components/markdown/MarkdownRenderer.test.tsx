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
import { act, fireEvent, render } from '@testing-library/react';
import i18n from '@insight/lib/i18n';
import { copyToClipboard } from '@insight/lib/utils';
import '@testing-library/jest-dom';
import { MarkdownRenderer } from '../../../components/markdown/MarkdownRenderer';

jest.mock('@insight/lib/utils', () => ({ ...jest.requireActual('@insight/lib/utils'), copyToClipboard: jest.fn() }));

describe('MarkdownRenderer', () => {
    test('copies the full external address from the two-item Chinese menu', async () => {
        await i18n.changeLanguage('zhCN');
        try {
            const url = 'https://example.org/guide?q=x#intro';
            const view = render(<MarkdownRenderer text={`[Guide](${url}) [Section](#intro)`} />);
            expect(fireEvent.contextMenu(view.getByText('Section'))).toBe(true);
            expect(fireEvent.contextMenu(view.getByText('Guide'))).toBe(false);
            const items = await view.findAllByRole('menuitem');
            expect(items.map(item => item.textContent)).toEqual(['外部浏览器打开', '复制链接地址']);
            fireEvent.click(items[1]);
            expect(copyToClipboard).toHaveBeenCalledWith(url);
        } finally {
            await act(async () => { await i18n.changeLanguage('enUS'); });
        }
    });

    test('opens ordinary web links in a separate browser tab without a desktop host', async () => {
        const open = jest.spyOn(window, 'open').mockReturnValue(null);
        const view = render(<MarkdownRenderer text="[Guide](https://example.org/guide)" />);
        fireEvent.contextMenu(view.getByText('Guide'));
        fireEvent.click(await view.findByText('Open in external browser'));
        expect(open).toHaveBeenCalledWith('https://example.org/guide', '_blank', 'noopener,noreferrer');
    });

    test('keeps literal currency amounts in chat text', () => {
        const { container } = render(<MarkdownRenderer text="Price increased from $5 to $10" />);
        expect(container.querySelector('.katex')).toBeNull();
        expect(container.textContent).toContain('Price increased from $5 to $10');
    });

    test('keeps adjacent currency ranges as text', () => {
        const { container } = render(<MarkdownRenderer text="Price increased from $5-$10" />);
        expect(container.querySelector('.katex')).toBeNull();
        expect(container.textContent).toContain('Price increased from $5-$10');
    });

    test('still renders inline math that does not look like money', () => {
        const { container } = render(<MarkdownRenderer text="Euler: $e^{i\\pi}+1=0$" />);
        expect(container.querySelector('.katex')).not.toBeNull();
    });
});

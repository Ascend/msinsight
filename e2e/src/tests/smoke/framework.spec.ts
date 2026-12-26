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

import { test as baseTest, expect, type Locator } from '@playwright/test';
import { FrameworkPage } from '@/page-object';

const test = baseTest.extend<{ framework: FrameworkPage; help: Locator; menu: Locator }>({
    framework: async ({ page }, use) => use(new FrameworkPage(page)),
    help: async ({ page }, use) => use(page.getByRole('button', { name: 'Help', exact: true })),
    menu: async ({ page }, use) => use(page.locator('#help-menu')),
});

const helpDialogs = ['About', 'Keyboard shortcuts'] as const;

async function openHelpDialog(framework: FrameworkPage, name: typeof helpDialogs[number]): Promise<Locator> {
    await framework.openHelpMenu();
    await framework.page.getByRole('menuitem', { name }).click();
    const modal = name === 'About' ? framework.helpInfoDialog : framework.shortcutsDialog;
    // Ant moves focus into the dialog when its opening transition completes.
    await expect(modal.locator(':focus')).toHaveCount(1);
    return modal;
}

test.describe('Framework', () => {
    test.beforeEach(async ({ framework }) => {
        await framework.isolateReleaseNotes();
        await framework.goto();
    });

    test('help menu keeps the original theme colors and keyboard focus on padding clicks', async ({ page, framework, help }) => {
        const popup = page.locator('.ant-popover-inner').filter({ has: page.getByTestId('help-whats-new') });
        const shortcut = popup.getByRole('menuitem', { name: 'Keyboard shortcuts' });
        const body = page.locator('body');
        await expect(body).toHaveClass(/^theme_(dark|light)$/);
        const darkFirst = await body.getAttribute('class') === 'theme_dark';
        for (const dark of [darkFirst, !darkFirst]) {
            if (dark !== darkFirst) await framework.switchThemeBtn.click();
            await expect(body).toHaveClass(dark ? 'theme_dark' : 'theme_light');
            await framework.openHelpMenu();
            await expect(popup).toHaveCSS('background-color', dark ? 'rgb(42, 47, 55)' : 'rgb(235, 239, 246)');
            await expect(shortcut).toHaveCSS('color', dark ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');
            await shortcut.hover();
            await expect(shortcut).toHaveCSS('background-color', 'rgb(50, 145, 254)');
            await expect(shortcut).toHaveCSS('color', 'rgb(255, 255, 255)');

            await popup.click({ position: { x: 6, y: 20 } });
            await expect(shortcut).toBeFocused();
            await expect(help).toHaveAttribute('aria-expanded', 'true');
            await page.keyboard.press('Escape');
            await expect(popup).toBeHidden();
            await expect(help).toBeFocused();
        }
    });

    test('keyboard focus is visible and the closing help menu ignores clicks', async ({ page, help, menu }) => {
        const popup = page.locator('.help-popover');
        await help.press('Enter');
        await expect(menu.getByRole('menuitem').first()).toHaveCSS('outline-style', 'solid');
        await page.keyboard.press('ArrowDown');
        await expect(menu.getByRole('menuitem', { name: 'Show Log in Explorer' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        const documentation = menu.getByRole('menuitem', { name: 'Documentation' });
        await expect(documentation).toBeFocused();
        await expect(documentation).toHaveCSS('outline-width', '2px');
        await expect(documentation).toHaveCSS('outline-style', 'solid');
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCSS('pointer-events', 'none');
        await expect(popup).toHaveCSS('animation-duration', '0.2s');
        await expect(menu).toHaveCount(0);
        await expect(help).toBeFocused();
    });

    test('reopening Help accepts the first navigation key immediately', async ({ page, help, menu }) => {
        await help.click();
        await expect(menu.getByRole('menuitem').first()).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await page.keyboard.press('Space');
        await page.keyboard.press('ArrowDown');
        await expect(menu.getByRole('menuitem', { name: 'Show Log in Explorer' })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await page.keyboard.press('Space');
        await page.keyboard.press('Tab');
        await expect(help).toHaveAttribute('aria-expanded', 'false');
        await expect(menu).toHaveCount(0);
    });

    test('the log entry supports hover, click and keyboard navigation without desktop IPC', async ({ page, framework, help, menu }) => {
        await framework.openHelpMenu();
        const logs = menu.getByRole('menuitem', { name: 'Show Log in Explorer', exact: true });
        const shortcuts = menu.getByRole('menuitem', { name: 'Keyboard shortcuts' });
        await expect(logs).toBeEnabled();
        await expect(shortcuts).toBeFocused();
        await expect(logs).toHaveCSS('opacity', '1');
        await logs.hover();
        await expect(logs).toHaveCSS('background-color', 'rgb(50, 145, 254)');
        await expect(logs).toHaveCSS('color', 'rgb(255, 255, 255)');
        await logs.click();
        await expect(help).toHaveAttribute('aria-expanded', 'true');
        await expect(logs).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(menu.getByRole('menuitem', { name: 'Documentation' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(help).toHaveAttribute('aria-expanded', 'false');
    });

    test('entering an embedded page closes Help without taking keyboard focus back', async ({ page, help, menu }) => {
        await page.evaluate(() => {
            const frame = document.createElement('iframe');
            frame.id = 'help-focus-frame';
            frame.setAttribute('sandbox', '');
            frame.srcdoc = '<input aria-label="Embedded input">';
            frame.style.cssText = 'position:fixed;left:20px;top:100px;z-index:1000';
            document.body.appendChild(frame);
        });
        await help.click();
        await expect(menu).toBeVisible();
        const input = page.frameLocator('#help-focus-frame').getByRole('textbox');
        await input.click();
        await expect(help).toHaveAttribute('aria-expanded', 'false');
        await expect(menu).toBeHidden();
        await page.keyboard.press('w');
        await expect(input).toHaveValue('w');
    });

    test('minimizing release notes moves only the panel and preserves keyboard focus', async ({ page, framework }) => {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await framework.openReleaseNotes();
        const dialog = page.locator('.wn-host');
        const restore = page.getByRole('button', { name: 'Expand release notes' });
        const surface = dialog.locator('.wn-surface');
        // Pause at creation, before a slow test runner can miss the entire transition.
        await surface.evaluate(frame => {
            const animate = frame.animate.bind(frame);
            frame.animate = (...args) => {
                const animation = animate(...args);
                animation.pause();
                animation.currentTime = Number(animation.effect?.getComputedTiming().endTime) / 2;
                return animation;
            };
        });
        await page.getByRole('button', { name: 'Minimize release notes' }).press('Enter');
        await expect(dialog).toHaveAttribute('data-docking', '');
        await expect(dialog).toHaveCSS('box-shadow', 'none');
        await expect(dialog).toHaveCSS('backdrop-filter', 'none');
        await expect(dialog.locator('.wn-dock-close')).toHaveCSS('opacity', '0');
        const center = await dialog.locator('.wn-panel').evaluate(panel => {
            const rect = panel.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return { x, y, intercepted: panel.parentElement?.contains(document.elementFromPoint(x, y)) };
        });
        expect(center.intercepted).toBe(true);
        await page.mouse.click(center.x, center.y);
        await expect(restore).toBeFocused();
        await surface.evaluate(frame => frame.getAnimations()[0].finish());
        await expect(dialog).toHaveCSS('overflow', 'hidden');
        await page.keyboard.press('Enter');
        await expect(dialog).toHaveAttribute('data-docked', 'false');
        const edge = await dialog.evaluate(host => {
            const x = host.clientWidth - 4;
            const y = host.clientHeight / 2;
            return { x, y, onBackdrop: document.elementFromPoint(x, y) === host };
        });
        expect(edge.onBackdrop).toBe(true);
        await page.mouse.click(edge.x, edge.y);
        await expect(dialog).toHaveCount(0);
    });

    test('a minimized release stays behind About and keyboard shortcuts', async ({ page, framework }) => {
        await framework.openReleaseNotes();
        await page.getByRole('button', { name: 'Minimize release notes' }).click();
        const restore = page.locator('.wn-restore');
        await expect(restore).toHaveCSS('opacity', '1');
        for (const name of helpDialogs) {
            const modal = await openHelpDialog(framework, name);
            await expect.poll(() => restore.evaluate(button => {
                const rect = button.getBoundingClientRect();
                return !!document.elementFromPoint(rect.x + 10, rect.y + 10)?.closest('.ant-modal-wrap');
            })).toBe(true);
            await page.keyboard.press('Escape');
            await expect(modal).toBeHidden();
        }
        await restore.click();
        await expect(page.locator('.wn-host')).toHaveAttribute('data-docked', 'false');
    });

    test('minimizing late release notes returns focus to the already open help dialog', async ({ page, framework }) => {
        for (const name of helpDialogs) {
            const modal = await openHelpDialog(framework, name);
            // Reproduce the opening order of a late startup response even with an empty catalog.
            await page.evaluate(() => { window.dispatchEvent(new Event('insight:onboarding:open')); });
            await page.getByRole('button', { name: 'Minimize release notes' }).click();
            await expect(modal.locator(':focus')).toHaveCount(1);
            await page.keyboard.press('Escape');
            await expect(modal).toBeHidden();
            await page.locator('.wn-dock-close').click();
        }
    });

    test('closing release notes restores keyboard focus to Help', async ({ page, framework, help }) => {
        const close = framework.releaseNotesClose;
        for (const method of ['Escape', 'button', 'restore']) {
            await framework.openReleaseNotes();
            if (method === 'restore') {
                await page.getByRole('button', { name: 'Minimize release notes' }).click();
                await page.getByRole('button', { name: 'Expand release notes' }).click();
            }
            if (method === 'button') await close.click();
            else await page.keyboard.press('Escape');
            await expect(close).toBeHidden();
            await expect(help).toBeFocused();
        }
    });

    // 查看帮助信息
    test('view help info', async ({ page, framework }) => {
        const { helpInfoDialog, shortcutsDialog } = framework;
        await framework.openHelpMenu();
        await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
        await expect(shortcutsDialog).toBeVisible();
        await shortcutsDialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(shortcutsDialog).toBeHidden();

        await framework.openHelpMenu();
        await page.getByRole('menuitem', { name: 'About' }).click();
        await expect(helpInfoDialog).toBeVisible();
    });
});

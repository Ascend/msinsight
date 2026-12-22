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
import { expect, test as baseTest, type Page } from '@playwright/test';
import { OnlineUpdatePage } from '../../page-object/onlineUpdate';
import { guiCandidate, installUpdateFixture, updateSnapshot } from '../../utils/onlineUpdateFixture';

interface UpdateFixtures {
    updatePage: OnlineUpdatePage;
}

const test = baseTest.extend<UpdateFixtures>({
    updatePage: async ({ page }, use) => {
        await use(new OnlineUpdatePage(page));
    },
});

const commands = (page: Page) => page.evaluate(() => window.__onlineUpdateGui.commands);

test.describe('Online update GUI (real browser layout, theme/i18n, and smoke journey)', () => {
    test.afterEach(async ({ page }) => {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
    });

    test('smoke journey: timeline caps at 5 versions with Latest/Current badges, download/minimize/cancel and ready flow', async ({ page, updatePage }) => {
        await installUpdateFixture(page, updateSnapshot({
            candidate: { ...guiCandidate, version: '26.3.0.beta' },
            history: {
                stage: 'ready',
                message: null,
                releases: [
                    { version: '26.4.0.beta', publishedAt: '2026-12-05', notes: 'Unconfirmed release' },
                    { version: '26.3.0.beta', publishedAt: '2026-12-01', notes: 'Latest release notes' },
                    { version: '26.2.9.beta', publishedAt: '2026-11-29', notes: 'v26.2.9 notes' },
                    { version: '26.2.8.beta', publishedAt: '2026-11-27', notes: 'v26.2.8 notes' },
                    { version: '26.2.7.beta', publishedAt: '2026-11-26', notes: 'v26.2.7 notes' },
                    { version: '26.2.6.beta', publishedAt: '2026-11-25', notes: 'Should be hidden by 5-item cap' },
                    { version: '1.0.0', publishedAt: '2025-01-01', notes: 'Older than current, must be hidden' },
                ],
            },
        }));
        await updatePage.goto();
        await expect(updatePage.notice).toBeVisible();
        await expect(updatePage.about).toHaveCount(0);

        await updatePage.notice.getByRole('button', { name: 'Details' }).click();
        await expect(updatePage.about).toBeVisible();

        const timeline = updatePage.about.getByRole('navigation');
        await expect(timeline.locator('.timeline-version')).toHaveCount(5);
        await expect(timeline.getByRole('button', { name: /26\.4\.0\.beta/ })).toHaveCount(0);
        await expect(timeline.getByRole('button', { name: /26\.3\.0\.beta\s*Latest/ })).toBeVisible();
        await expect(timeline.getByRole('button', { name: '26.2.9.beta', exact: true })).toBeVisible();
        await expect(timeline.getByRole('button', { name: '26.2.8.beta', exact: true })).toBeVisible();
        await expect(timeline.getByRole('button', { name: '26.2.7.beta', exact: true })).toBeVisible();
        await expect(timeline.getByRole('button', { name: /Current/ })).toBeVisible();
        await expect(timeline.getByRole('button', { name: '26.2.6.beta', exact: true })).toHaveCount(0);
        await expect(timeline.getByRole('button', { name: '1.0.0', exact: true })).toHaveCount(0);
        const check = updatePage.about.locator('.about-header-bar').getByRole('button', { name: 'Check for updates' });
        await expect(check).toHaveCSS('background-color', 'rgb(0, 119, 255)');
        await expect(timeline.getByRole('button', { name: 'Check for updates' })).toHaveCount(0);
        await expect(updatePage.about.getByRole('button', { name: 'Download' })).toBeVisible();
        const logs = timeline.getByRole('button', { name: 'View update logs' });
        await expect(logs.locator('.anticon-file-text')).toBeVisible();
        const bottomGap = await logs.evaluate(el => {
            const nav = el.closest('nav');
            return nav ? nav.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom : Infinity;
        });
        expect(bottomGap).toBeGreaterThanOrEqual(0);
        expect(bottomGap).toBeLessThan(40);

        await timeline.getByRole('button', { name: /Current/ }).click();
        await expect(updatePage.about.getByRole('button', { name: 'Check for updates' })).toHaveCount(1);
        const beforeCheck = await commands(page);
        expect(beforeCheck.filter(command => command.endsWith('|manual'))).toHaveLength(0);
        await page.evaluate(() => { window.__onlineUpdateGui.holdCheck = true; });
        await check.click();
        expect((await commands(page)).slice(beforeCheck.length)).toEqual([expect.stringMatching(/^updater\|check\|[^|]+\|manual$/)]);
        const checking = updatePage.about.getByRole('button', { name: 'Checking for updates...' });
        await expect(checking).toBeDisabled();
        await expect(checking.locator('.ant-spin')).toHaveCount(0);
        await expect(updatePage.about.getByRole('button', { name: 'Download' })).toBeDisabled();
        await page.evaluate(() => window.__onlineUpdateGui.emit({ stage: 'available' }));
        await timeline.getByRole('button', { name: /26\.3\.0\.beta\s*Latest/ }).click();
        await updatePage.about.getByRole('button', { name: 'Download' }).click();
        await expect(updatePage.about.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
        await updatePage.about.getByRole('button', { name: 'Minimize' }).click();
        await expect(updatePage.about).toHaveCount(0);
        await expect(updatePage.notice.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');

        await updatePage.notice.getByRole('button', { name: 'Details' }).click();
        await updatePage.about.getByRole('button', { name: 'Cancel download' }).click();
        await expect(updatePage.about.getByRole('button', { name: 'Download' })).toBeVisible();
        expect(await commands(page)).toContain('updater|cancel');

        await page.evaluate(() => window.__onlineUpdateGui.emit({ stage: 'downloaded', received: 4096, total: 4096 }));
        await expect(updatePage.about.getByRole('button', { name: 'Install & restart' })).toBeEnabled();
        await updatePage.about.getByRole('button', { name: 'Later' }).click();
        await expect(updatePage.about).toHaveCount(0);
    });

    test('long release notes and primary action remain reachable in a narrow window', async ({ page, updatePage }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const notesText = Array.from({ length: 60 }, (_, index) => `Release note ${index}: ${'long content '.repeat(8)}`).join('\n');
        const snapshot = updateSnapshot({ candidate: { ...guiCandidate, notes: notesText } });
        await installUpdateFixture(page, snapshot);
        await updatePage.goto();
        await updatePage.notice.getByRole('button', { name: 'Details' }).click();
        const notes = updatePage.about.locator('.update-notes');
        await notes.getByText(/Release note 59:/).scrollIntoViewIfNeeded();
        await expect(notes.getByText(/Release note 59:/)).toBeInViewport();
        const button = updatePage.about.getByRole('button', { name: 'Download' });
        await button.scrollIntoViewIfNeeded();
        const bounds = await button.boundingBox();
        expect(bounds).not.toBeNull();
        if (!bounds) { throw new Error('The update button has no visible bounds.'); }
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await updatePage.about.getByRole('button', { name: 'Close', exact: true }).press('Escape');
        await expect(updatePage.about).toHaveCount(0);
        await expect(updatePage.help).toBeFocused();
    });

    test('real theme and language controls update the About page and badges', async ({ page, updatePage }) => {
        await installUpdateFixture(page);
        await updatePage.goto();
        await updatePage.notice.getByRole('button', { name: 'Dismiss update notification' }).click();
        await updatePage.switchThemeBtn.click();
        await expect(page.locator('body')).toHaveClass('theme_light');
        await updatePage.switchLanguageBtn.click();
        await page.getByRole('button', { name: '帮助', exact: true }).click();
        await page.getByRole('menuitem', { name: /关于/ }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('2026-10-26');
        for (const label of ['最新', '当前']) {
            const badge = dialog.getByRole('navigation').getByText(label, { exact: true });
            await expect(badge).toBeVisible();
            await expect(badge).toHaveCSS('background-color', 'rgb(240, 240, 240)');
        }
        await expect(dialog.getByRole('button', { name: '检查更新', exact: true })).toBeEnabled();
        await expect(dialog.getByRole('button', { name: '查看更新日志', exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: '下载更新包', exact: true })).toBeVisible();
    });

    test('release text cannot inject remote HTML into About', async ({ page, updatePage }) => {
        const notes = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
        const snapshot = updateSnapshot({ candidate: { ...guiCandidate, notes } });
        await installUpdateFixture(page, snapshot);
        await updatePage.goto();
        await updatePage.notice.getByRole('button', { name: 'Details' }).click();
        await expect(updatePage.about.locator('.update-notes')).toContainText(notes);
        await expect(updatePage.about.locator('.update-notes img, .update-notes script')).toHaveCount(0);
    });

    test('browser-only host keeps About available without update IPC', async ({ page, updatePage }) => {
        await installUpdateFixture(page, updateSnapshot(), false);
        await updatePage.goto();
        await updatePage.openAbout();
        await expect(updatePage.about).toContainText('Online installation is not available in this environment.');
        await expect(updatePage.about.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
        expect((await commands(page)).filter(command => command.startsWith('updater|'))).toHaveLength(0);
    });
});

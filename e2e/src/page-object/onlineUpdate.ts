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
import { expect, type Locator, type Page } from '@playwright/test';
import { FrameworkPage } from './framework';

export class OnlineUpdatePage extends FrameworkPage {
    readonly notice: Locator;
    readonly about: Locator;
    readonly help: Locator;

    constructor(page: Page) {
        super(page);
        this.notice = page.getByRole('complementary', { name: 'Software update' });
        this.about = page.getByRole('dialog', { name: 'About MindStudio Insight' });
        this.help = page.getByRole('button', { name: 'Help', exact: true });
    }

    async goto(): Promise<void> {
        const backendPort = process.env.MSINSIGHT_UPDATE_GUI_BACKEND_PORT ?? '9000';
        const query = new URLSearchParams({ port: backendPort, acpStatus: 'unavailable' });
        await this.page.goto(`/?${query.toString()}`);
        await this.page.bringToFront();
        await expect(this.help).toBeVisible();
    }

    async openAbout(): Promise<void> {
        await this.help.click();
        await this.page.getByRole('menuitem', { name: /About/ }).click();
        await expect(this.about).toBeVisible();
    }
}

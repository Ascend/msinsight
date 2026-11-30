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
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The caller owns the isolated frontends and synthetic backend. Never reuse daily services.
const baseURL = process.env.MSINSIGHT_UPDATE_GUI_URL;
if (!baseURL || !process.env.MSINSIGHT_UPDATE_GUI_BACKEND_PORT) {
    throw new Error('Set isolated MSINSIGHT_UPDATE_GUI_URL and MSINSIGHT_UPDATE_GUI_BACKEND_PORT before local GUI tests.');
}
export default defineConfig({
    ...base,
    webServer: undefined,
    testMatch: '**/smoke/onlineUpdate.spec.ts',
    use: {
        ...base.use,
        baseURL,
        permissions: ['local-network-access'],
    },
    reporter: [
        ['list'],
        ['json', { outputFile: process.env.MSINSIGHT_UPDATE_GUI_REPORT ?? 'test-results/update-local.json' }],
    ],
});

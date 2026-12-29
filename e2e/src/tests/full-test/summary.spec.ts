/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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

import { test as baseTest, expect, WebSocket } from '@playwright/test';
import * as path from 'node:path';
import { SummaryPage, FrameworkPage } from '@/page-object';
import { clearAllData, importData, setupWebSocketListener, waitForWebSocketEvent } from '@/utils';
import { SelectHelpers } from '@/components';
import { APP_URL, FilePath } from '@/utils/constants';

interface TestFixtures {
    summaryPage: SummaryPage;
    ws: Promise<WebSocket>;
}
const test = baseTest.extend<TestFixtures>({
    summaryPage: async ({ page }, use) => {
        const summaryPage = new SummaryPage(page);
        await use(summaryPage);
    },
    ws: async ({ page }, use) => {
        const ws = setupWebSocketListener(page);
        await use(ws);
    },
});

let waitFwdBwdTimelineResponse: Promise<unknown>;

test.describe('Summary', () => {
    test.beforeEach(async ({ page, summaryPage, ws }) => {
        const { loadingDialog } = new FrameworkPage(page);
        const { fullmask } = summaryPage;
        waitFwdBwdTimelineResponse = waitForWebSocketEvent(page, (res) => res?.type === 'response' && res?.command === 'parallelism/pipeline/fwdBwdTimeline');

        await page.goto(APP_URL);
        await importData(page);
        await summaryPage.goto();
        if (await loadingDialog.count()) {
            await loadingDialog.waitFor({ state: 'attached' });
        }
        if (await fullmask.count()) {
            await fullmask.waitFor({ state: 'hidden' });
        }
    });

    test.afterEach(async ({ page, ws }) => {
        await clearAllData(page, ws);
    });

    // 基础数据展示
    test.describe(() => {
        test.use({ timezoneId: 'Asia/Shanghai' });

        test('test_baseInfoDisplay', async ({ summaryPage }) => {
            const { summaryFrame } = summaryPage;
            const baseInfoContainer = summaryFrame.locator('.mi-collapsible-panel').first();

            // The level2_text fixture starts at 1764246877076 ms. A zero timestamp can fit the image tolerance.
            await expect(baseInfoContainer).toContainText('2025-11-27 20:34:37');
            await expect(baseInfoContainer).toContainText('810.43ms');
            const reportFile = baseInfoContainer.getByText(path.join(FilePath.TEXT, 'cluster.db'), { exact: true });
            await expect(reportFile).toBeVisible();

            // Only the data root varies between workspaces. Keep the verified relative path visible.
            const snapshotRoot = process.platform === 'win32' ? 'C:\\msinsight-quick-start-demo\\GUI-test-data' : '/GUI-test-data';
            await reportFile.evaluate((element, value) => {
                element.textContent = value;
            }, path.join(snapshotRoot, 'training', 'single-node', 'level2_text', 'cluster.db'));
            await expect(baseInfoContainer).toHaveScreenshot('base-info.png', { maxDiffPixels: 300 });
        });
    });

    // 配置并行策略，生成排布数据
    test('test_generateRanks', async ({ page, summaryPage }) => {
        const { parallelismGraph, performanceMetric, summaryFrame } = summaryPage;
        const dataTypeSelector = new SelectHelpers(page, performanceMetric, summaryFrame);

        await dataTypeSelector.open();
        await dataTypeSelector.selectOption('None');

        await summaryPage.configureParallel({ algorithm: 'Megatron-LM (tp-cp-ep-dp-pp)', ppSize: 2, tpSize: 1, cpSize: 1, dpSize: 2,  epSize: 1 });

        await page.mouse.move(0, 0);
        await expect(parallelismGraph).toHaveScreenshot('arrangement.png', { maxDiffPixels: 300 });
    });

    // 切换不同维度视图
    test('test_dimensionViews_when_changeDimensionTab', async ({ page, summaryPage }) => {
        const { summaryFrame, parallelismGraph, parallelismGraphLoading } = summaryPage;
        const dimensionTabs = ['DP + PP', 'DP + PP + TP'];

        for (const tab of dimensionTabs) {
            await summaryFrame.getByRole('tab', { name: tab, exact: true }).click();
            if (tab !== 'DP') {
                await parallelismGraphLoading.waitFor({ state: 'hidden' });
            }

            await page.mouse.move(0, 0);
            await expect(parallelismGraph).toHaveScreenshot(`dimension-${tab}.png`, { maxDiffPixels: 300 });
        }
    });

    // 着色
    test('test_heatmap_given_preparingIndicator', async ({ page, summaryPage }) => {
        const { summaryFrame, parallelismGraph } = summaryPage;
        const dataTypeSelect = summaryFrame.locator('#dataType');
        const dataTypeSelector = new SelectHelpers(page, dataTypeSelect, summaryFrame);

        await summaryPage.changeDimensionTo('tp');
        await dataTypeSelector.open();
        await dataTypeSelector.selectOption('Preparing');

        await expect(parallelismGraph).toHaveScreenshot('heatmap-default.png', { maxDiffPixels: 300 });

        const dyeingMinimumInput = summaryFrame.getByTestId('input-dyeing-minimum');
        const dyeingMaximumInput = summaryFrame.getByTestId('input-dyeing-maximum');
        await dyeingMinimumInput.fill('700');
        await dyeingMaximumInput.fill('900');

        await expect(parallelismGraph).toHaveScreenshot('heatmap-edit.png', { maxDiffPixels: 300 });
    });

    // 点击卡，显示连线，点击连线，显示对应性能图表
    test('test_linkLinesDisplay_when_clickRanks', async ({ page, summaryPage }) => {
        const { parallelismGraph, parallelismGraphPlaceholder, pipelineChart, performanceChart } = summaryPage;

        await summaryPage.changeDimensionTo('tp');
        // 点击卡 0
        await parallelismGraphPlaceholder.click({
            position: {
                x: 59,
                y: 60,
            },
        });

        await page.mouse.move(0, 0);
        await expect(parallelismGraph).toHaveScreenshot('link-line.png', { maxDiffPixels: 300 });

        // 点击 PP 连线
        await parallelismGraphPlaceholder.click({
            position: {
                x: 53,
                y: 97,
            },
        });
        await waitFwdBwdTimelineResponse;

        await page.mouse.move(0, 0);
        await expect(pipelineChart).toHaveScreenshot('pp-line-clicked.png', { maxDiffPixels: 300 });

        // 点击 DP 连线
        await parallelismGraphPlaceholder.click({
            position: {
                x: 64,
                y: 92,
            },
        });

        await page.mouse.move(0, 0);
        await expect(performanceChart).toHaveScreenshot('dp-line-clicked.png', { maxDiffPixels: 300 });
    });

    // 点击框，图表联动展示对应数据
    test('test_performanceChartDisplay_when_clickLinkFrames', async ({ page, summaryPage }) => {
        const { parallelismGraphPlaceholder, performanceChart } = summaryPage;

        await summaryPage.changeDimensionTo('tp');
        // 点击第一个 DP 框
        await parallelismGraphPlaceholder.click({
            position: {
                x: 165,
                y: 182,
            },
        });

        await page.mouse.move(0, 0);
        await expect(performanceChart).toHaveScreenshot('dp-frame-clicked.png', { maxDiffPixels: 300 });
    });

    // 测试性能数据图表根据筛选条件变化
    test('test_performanceChartDisplay_given_specificConditions', async ({ page, summaryPage }) => {
        const { selectStep, selectOrderBy, selectRankGroup, selectTop, performanceChart, summaryFrame } = summaryPage;
        const stepSelector = new SelectHelpers(page, selectStep, summaryFrame);
        const rankGroupSelector = new SelectHelpers(page, selectRankGroup, summaryFrame);
        const orderBySelector = new SelectHelpers(page, selectOrderBy, summaryFrame);
        const topSelector = new SelectHelpers(page, selectTop, summaryFrame);

        await summaryPage.changeDimensionTo('tp');
        await stepSelector.open();
        await stepSelector.selectOption('All');
        await rankGroupSelector.open();
        await rankGroupSelector.setValue('(1,3)');
        await rankGroupSelector.selectOption('(1,3)');
        await orderBySelector.open();
        await orderBySelector.selectOption('Preparing');
        await topSelector.open();
        await topSelector.selectOption('1');

        await page.mouse.move(0, 0);
        await expect(performanceChart).toHaveScreenshot('performance-chart-filtered.png', { maxDiffPixels: 300 });
    });

    // 点击性能数据图表的某张卡，Computing Detail、Communication Detail 加载对应数据
    test('test_computingDetailTableAndCommunicationDetailTable_when_clickSpecificRankInPerformanceChart', async ({ page, summaryPage }) => {
        const { performanceChart, statisticsTableContainer } = summaryPage;
        const performanceChartCanvas = performanceChart.locator('canvas');

        await summaryPage.changeDimensionTo('tp');
        await page.waitForTimeout(1000);
        // 点击 rank 2
        await performanceChartCanvas.click({
            position: {
                x: 919,
                y: 189,
            },
        });

        await page.mouse.move(0, 0);
        await expect(statisticsTableContainer).toHaveScreenshot('statistics-table.png');
    });

    // 切换不同维度生成专家建议
    test('test_expertAdvice_when_changeDimensionTab', async ({ page, summaryPage }) => {
        const { summaryFrame, parallelismExpertAdvice, parallelismGraphLoading } = summaryPage;
        const defaultTab = 'DP + PP + TP';
        const dimensionTabs = ['DP + PP'];
        await summaryPage.configureParallel({ algorithm: 'Megatron-LM (tp-cp-ep-dp-pp)', ppSize: 2, tpSize: 1, dpSize: 2, cpSize: 1, epSize: 1 });

        await parallelismGraphLoading.waitFor({ state: 'hidden' });
        await page.mouse.move(0, 0);
        await expect(parallelismExpertAdvice).toHaveScreenshot(`expert-advice-${defaultTab}.png`, { maxDiffPixels: 300 });

        for (const tab of dimensionTabs) {
            await summaryFrame.getByRole('tab', { name: tab, exact: true }).click();
            await parallelismGraphLoading.waitFor({ state: 'hidden' });

            await page.mouse.move(0, 0);
            await expect(parallelismExpertAdvice).toHaveScreenshot(`expert-advice-${tab}.png`, { maxDiffPixels: 300 });
        }
    });
});

// 专家负载均衡功能
test.describe('Summary(MoE)', () => {
    test.skip();
    test.beforeEach(async ({ page, summaryPage, ws }) => {
        const { loadingDialog } = new FrameworkPage(page);
        const { fullmask } = summaryPage;

        await page.goto(APP_URL);
        await importData(page, FilePath.MOE_PROFILING);
        await summaryPage.goto();
        if (await loadingDialog.count()) {
            await loadingDialog.waitFor({ state: 'attached' });
        }
        if (await fullmask.count()) {
            await fullmask.waitFor({ state: 'hidden' });
        }
    });

    test.afterEach(async ({ page, ws }) => {
        await clearAllData(page, ws);
    });

    // 展示专家负载均衡-profiling数据
    test('test_MoE_balancing_chart_display', async ({ page, summaryPage }) => {
        const { modelLayerNumInput, moeChartPanel } = summaryPage;

        await page.mouse.move(0, 0);
        await expect(modelLayerNumInput).toHaveValue('61', { timeout: 60_000 });
        await expect(moeChartPanel).toHaveScreenshot('MoE-balancing-profiling.png');
    });
});

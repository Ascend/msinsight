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
import { TimelinePage, SystemView, CommunicationPage } from '@/page-object';
import { clearAllData, dragSelect, importData, observeWebSocketRequests, setupWebSocketListener, waitForWebSocketEvent } from '@/utils';
import { InputHelpers, SelectHelpers } from '@/components';

// 视窗变化后固定预留数据返回和 Canvas 重绘的时间，再进行截图比较。
const TIMELINE_SCREENSHOT_DELAY_MS = 3000;

interface TestFixtures {
    timelinePage: TimelinePage;
    ws: Promise<WebSocket>;
}
const test = baseTest.extend<TestFixtures>({
    timelinePage: async ({ page }, use) => {
        const timelinePage = new TimelinePage(page);
        await use(timelinePage);
    },
    ws: async ({ page }, use) => {
        const ws = setupWebSocketListener(page);
        await use(ws);
    },
});
let allPagesSuccessRes: Promise<unknown>;
test.describe('Timeline', () => {
    test.beforeEach(async ({ page, timelinePage, ws }) => {
        allPagesSuccessRes = waitForWebSocketEvent(page, (res) => res?.event === 'allPagesSuccess');
        const { timelineFrame } = timelinePage;
        await timelinePage.goto();
        await clearAllData(page);
        await importData(page);
        const secondLayerUnit = timelineFrame.locator('#main-container').getByText('Python (3430895)');
        await expect(secondLayerUnit).toBeVisible();
    });

    test.afterEach(async ({ page, ws }) => {
        await clearAllData(page, ws);
    });

    // 树状图 - 泳道展开收缩
    test('test_unitsExpandAndCollapse_when_click', async ({ timelinePage }) => {
        const { timelineFrame } = timelinePage;
        const secondLayerUnit = timelineFrame.locator('#main-container').getByText('Python (3430895)');
        const firstUnitInfo = timelineFrame.locator('.unit-info').first();
        await firstUnitInfo.click();
        await expect(secondLayerUnit).toBeHidden();
        await firstUnitInfo.click();
        await expect(secondLayerUnit).toBeVisible();
    });

    // 树状图 - 泳道置顶
    test('test_unitsPinToTopAndUnpin', async ({ timelinePage }) => {
        const { timelineFrame } = timelinePage;
        const firstUnitInfo = timelineFrame.locator('.unit-info').first();
        await firstUnitInfo.hover();
        const pinBtn = timelineFrame.getByTestId('pin-btn');
        await pinBtn.waitFor({ state: 'visible' });
        await pinBtn.click();
        const firstLayerUnit = timelineFrame.locator('#main-container').getByText('0', { exact: true });
        const secondLayerUnit = timelineFrame.locator('#main-container').getByText('Python (3430895)');
        expect(await firstLayerUnit.count()).toBe(2);
        expect(await secondLayerUnit.count()).toBe(2);

        await pinBtn.first().click({ force: true });
        expect(await firstLayerUnit.count()).toBe(1);
        expect(await secondLayerUnit.count()).toBe(1);
    });

    // 树状图 - 偏移量设置
    test('test_offsetConfig', async ({ page, timelinePage }) => {
        await allPagesSuccessRes;
        const { timelineFrame, unitWrapperScroller } = timelinePage;
        const pythonUnitInfo = unitWrapperScroller.locator('.unit-info').filter({
            has: timelineFrame.getByText('Python (3430895)', { exact: true }),
        });
        await pythonUnitInfo.click();
        // Host/Device 偏移入口已移到 Card 层，悬停后才显示配置按钮。
        const cardUnitInfo = unitWrapperScroller.locator('.unit-info').filter({
            has: timelineFrame.getByText('0', { exact: true }),
        });
        await page.mouse.move(0, 0);
        await cardUnitInfo.hover();
        const offsetBtn = cardUnitInfo.getByTestId('offset-btn');
        await offsetBtn.click();
        const tooltip = timelineFrame.getByRole('tooltip');
        const hostInput = tooltip.getByRole('textbox', { name: 'Host Offset' });
        const deviceInput = tooltip.getByRole('textbox', { name: 'Device Offset' });
        await expect(hostInput).toBeVisible();
        await expect(deviceInput).toBeVisible();
        const deviceOffset = await deviceInput.inputValue();
        await hostInput.fill('300000000');
        await hostInput.press('Enter');
        await expect(hostInput).toHaveValue('300000000');
        await expect(deviceInput).toHaveValue(deviceOffset);
        await offsetBtn.click();
        await expect(hostInput).toBeHidden();
        // 点击 Offset 会选中 Card；取消选中后验证非悬停状态的偏移指示点。
        await cardUnitInfo.getByRole('checkbox').uncheck();
        await page.mouse.move(0, 0);
        await expect(pythonUnitInfo.getByTestId('offset-btn')).toHaveCount(0);
        await expect(cardUnitInfo.getByTitle('Offset set')).toBeVisible();
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('unit-offset.png', { maxDiffPixels: 100 });
    });

    // System View - 点击算子展示算子详情
    test('test_showSliceDetail_when_clickOperator', async ({ page, timelinePage }) => {
        const { timelineFrame } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        // 这里需要优化，改为当图表渲染完成后再继续执行
        await page.waitForTimeout(1000);
        // 点击算子
        await timelineFrame
            .locator('.ant-spin-container > .drawCanvas')
            .first()
            .click({
                position: {
                    x: 436,
                    y: 11,
                },
            });
        await expect(timelineFrame.getByText('Title')).toBeVisible();
    });

    // System View - 框选泳道展示算子列表
    test('test_showSliceList_when_selectUnitsRange', async ({ page, timelinePage }) => {
        const { timelineFrame } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.waitForTimeout(1000);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const chartInfo = await chart.boundingBox();
        const { x: startX, y: startY } = chartInfo;

        await page.mouse.move(startX + 50, startY + 50);
        await page.mouse.down();
        await page.mouse.move(startX + 200, startX - 200);
        await page.mouse.up();
        await expect(timelineFrame.getByText('Wall Duration(ms)', { exact: true })).toBeVisible();
        await expect(timelineFrame.getByText('Self Time(ms)')).toBeVisible();
        await expect(timelineFrame.getByText('Average Wall Duration(ms)')).toBeVisible();
        await expect(timelineFrame.getByText('Max Wall Duration')).toBeVisible();
        await expect(timelineFrame.getByText('Min Wall Duration')).toBeVisible();
        const rows = await timelineFrame.locator('.ant-table-row').count();
        expect(rows).toBeGreaterThan(0);
    });
    // System View - Stats System View 数据展示
    test('test_StatsSystemViewDataDisplay_in_SystemView', async ({ page, timelinePage }) => {
        const { bottomPanel, timelineFrame } = timelinePage;
        const systemView = new SystemView(page);
        await systemView.goto();

        const statsSystemViewOptions = [
            'Overall Metrics',
            'Python API Summary',
            'CANN API Summary',
            'Ascend HardWare Task Summary',
            'Communication Summary',
            'Overlap Analysis',
            'Kernel Details',
        ];

        await expect(bottomPanel).toHaveScreenshot('StatsSystemView-Overall-Metrics.png', { maxDiffPixels: 400 });

        for (const item of statsSystemViewOptions) {
            const option = timelineFrame.getByText(item, { exact: true });
            await option.click();
            await timelineFrame.locator('.ant-spin').waitFor({ state: 'hidden' });
            await expect(bottomPanel).toHaveScreenshot(`StatsSystemView-${item}.png`, { maxDiffPixels: 400 });
        }
    });

    // System View - Expert System View 数据展示
    test('test_ExpertSystemViewDataDisplay_in_SystemView', async ({ page, timelinePage }) => {
        const { bottomPanel, timelineFrame } = timelinePage;
        const systemViewPage = new SystemView(page);
        const systemViewSelector = new SelectHelpers(page, systemViewPage.selectSystemView, timelineFrame);
        await systemViewPage.goto();

        await systemViewSelector.open();
        await systemViewSelector.selectOption('Expert System View');

        const expertSystemViewOptions = ['Expert Analysis', 'Affinity API', 'Affinity Optimizer',
            'AICPU Operators', 'ACLNN Operators', 'Operators Fusion', 'Operators Dispatch'];

        for (const item of expertSystemViewOptions) {
            const option = timelineFrame.getByText(item, { exact: true });
            await option.click();
            await timelineFrame.locator('.ant-spin').waitFor({ state: 'hidden' });
            await expect(bottomPanel).toHaveScreenshot(`ExpertSystemView-${item}.png`, { maxDiffPixels: 400 });
        }
    });

    // 工具栏 - 算子搜索
    test('test_operatorSearch_when_EnterOperatorName', async ({ page, timelinePage, ws }, testInfo) => {
        await allPagesSuccessRes;
        const { searchBtn, timelineFrame, bottomPanel, mainContainer } = timelinePage;
        const overlay = timelineFrame.locator('.insight-category-search-overlay');
        const input = overlay.getByPlaceholder('Please enter').first();
        const result = overlay.locator('.searchResult');
        const position = result.locator('input');
        const next = result.getByRole('button', { name: 'right' });
        const countLabel = result.getByText(/^\/ \d+$/);
        const emptySearchNotice = timelineFrame.getByText('The search result is empty.', { exact: true });
        const selectedDetailTab = bottomPanel.getByRole('tab', { name: 'Slice Detail', exact: true, selected: true });
        const detailPanel = bottomPanel.getByRole('tabpanel', { name: 'Slice Detail', exact: true });
        const detailValue = (label: string) => detailPanel.locator('.sliceDetail').filter({
            has: timelineFrame.getByText(label, { exact: true }),
        }).locator('.sliceDetailMsg').filter({ visible: true });
        const readViewport = async (): Promise<{ start: number; end: number }> => mainContainer.evaluate(container => ({
            start: Number(container.getAttribute('data-domain-start') ?? NaN),
            end: Number(container.getAttribute('data-domain-end') ?? NaN),
        }));

        interface SearchRequest {
            searchContent: string;
            index: number;
            isMatchCase?: boolean;
            isMatchExact?: boolean;
        }
        interface SearchFlags {
            matchCase?: boolean;
            wholeWord?: boolean;
        }
        interface SliceIdentity {
            rankId: string;
            id?: string;
            startTime: number;
        }
        const socket = await ws;
        const counts = observeWebSocketRequests<SearchRequest, { totalCount: number }>(socket, 'search/count');
        const slices = observeWebSocketRequests<SearchRequest, SliceIdentity>(socket, 'search/slice');
        const details = observeWebSocketRequests<SliceIdentity, { data: { title: string; duration: number } }>(socket, 'unit/threadDetail');
        const matchesSearch = (params: SearchRequest, keyword: string, flags: SearchFlags): boolean =>
            params.searchContent === keyword && (params.isMatchCase === true) === (flags.matchCase === true) &&
            (params.isMatchExact === true) === (flags.wholeWord === true);
        const search = async (keyword: string, flags: SearchFlags = {}): Promise<number> => {
            await input.fill(keyword);
            const cursor = counts.cursor;
            await input.press('Enter');
            const { response } = await counts.waitFor(params => matchesSearch(params, keyword, flags), cursor);
            expect(response.result).toBe(true);
            const { totalCount } = response.body;
            if (totalCount === 0) {
                await expect(emptySearchNotice).toBeVisible();
                await expect(countLabel).toBeHidden();
            } else {
                await expect(countLabel).toHaveText(`/ ${totalCount}`);
            }
            return totalCount;
        };
        const expectDetail = async (
            keyword: string, index: number, sliceCursor: number, detailCursor: number, flags: SearchFlags = {},
        ): Promise<{ start: number; end: number }> => {
            const { response } = await slices.waitFor(params => params.index === index &&
                matchesSearch(params, keyword, flags), sliceCursor);
            expect(response.result).toBe(true);
            const slice = response.body;
            const detail = await details.waitFor(params => params.rankId === slice.rankId && (slice.id !== undefined
                ? params.id === slice.id : params.startTime === Math.floor(slice.startTime)), detailCursor);
            expect(detail.response.result).toBe(true);
            const { title, duration } = detail.response.body.data;
            await expect(selectedDetailTab).toBeVisible({ timeout: 15_000 });
            await expect(detailValue('Title')).toHaveText(title, { timeout: 15_000 });
            const units: Record<string, number> = { ms: 1e6, us: 1e3, ns: 1 };
            const asNs = (text: string): number | undefined => {
                const parts = Array.from(text.matchAll(/(\d+)(ms|us|ns)/g));
                return parts.length === 0 ? undefined : parts.reduce((total, part) => total + Number(part[1]) * units[part[2]], 0);
            };
            await expect.poll(async () => ({
                start: asNs(await detailValue('Start').innerText()),
                duration: asNs(await detailValue('Wall Duration').innerText()),
            }), { timeout: 15_000 }).toEqual({ start: slice.startTime, duration });
            return { start: slice.startTime, end: slice.startTime + duration };
        };

        try {
            const total = await test.step('Search operators by keyword', async () => {
                await searchBtn.click();
                const firstSlice = slices.cursor;
                const firstDetail = details.cursor;
                const resultCount = await search('add');
                expect(resultCount).toBeGreaterThan(1);
                await expectDetail('add', 1, firstSlice, firstDetail);
                await page.mouse.move(0, 0);
                await expect.soft(mainContainer).toHaveScreenshot('search-operator.png', { maxDiffPixels: 50 });
                return resultCount;
            });

            await test.step('Jump to the last result and verify the viewport', async () => {
                const beforeJump = await readViewport();
                expect(beforeJump.end).toBeGreaterThan(beforeJump.start);
                const lastSlice = slices.cursor;
                const lastDetail = details.cursor;
                await position.fill(String(total));
                await position.press('Enter');
                const target = await expectDetail('add', total, lastSlice, lastDetail);
                expect(target.start < beforeJump.start || target.start >= beforeJump.end,
                    'the last result should start outside the initial viewport').toBe(true);
                await expect.poll(async () => {
                    const viewport = await readViewport();
                    return viewport.start <= target.start && viewport.end >= target.end;
                }, { message: 'the last search result should fit in the visible timeline', timeout: 15_000 }).toBe(true);
                await expect(position).toHaveValue(String(total));
                await expect(next).toBeDisabled();
                if (process.env.CAPTURE_EVIDENCE === '1') {
                    await testInfo.attach('search-last-result', { body: await page.screenshot(), contentType: 'image/png' });
                }
            });

            await test.step('Match case rejects uppercase and keeps lowercase matches', async () => {
                expect(await search('ADD')).toBeGreaterThan(0);
                await input.fill(' ');
                await overlay.locator('button:has(.icon_case_match)').click();
                const flags = { matchCase: true };
                expect(await search('ADD', flags)).toBe(0);
                if (process.env.CAPTURE_EVIDENCE === '1') {
                    await testInfo.attach('search-match-case-empty', { body: await page.screenshot(), contentType: 'image/png' });
                }

                const lowercaseSlice = slices.cursor;
                const lowercaseDetail = details.cursor;
                expect(await search('add', flags)).toBeGreaterThan(0);
                await expectDetail('add', 1, lowercaseSlice, lowercaseDetail, flags);
                await expect(detailValue('Title')).toContainText('add');
            });

            await test.step('Words updates the selected slice detail', async () => {
                const keyword = 'record_event';
                await input.fill(' ');
                await overlay.locator('button:has(.icon_selected_case_match)').click();
                const substringSlice = slices.cursor;
                const substringDetail = details.cursor;
                const substring = await search(keyword);
                expect(substring).toBeGreaterThan(0);
                await expectDetail(keyword, 1, substringSlice, substringDetail);

                await input.fill(' ');
                await overlay.locator('button:has(.icon_exact_match)').click();
                const exactSlice = slices.cursor;
                const exactDetail = details.cursor;
                const flags = { wholeWord: true };
                const wholeWord = await search(keyword, flags);
                expect(wholeWord).toBeGreaterThan(0);
                expect(wholeWord).toBeLessThan(substring);
                await expectDetail(keyword, 1, exactSlice, exactDetail, flags);
                await expect(detailValue('Title')).toHaveText(keyword, { timeout: 15_000 });
            });
        } catch (error) {
            await page.screenshot({ timeout: 3_000 }).then(body => testInfo.attach('search-timeline-and-detail', {
                body, contentType: 'image/png',
            })).catch(() => undefined);
            throw error;
        } finally {
            counts.dispose();
            slices.dispose();
            details.dispose();
        }
    });

    // 工具栏 - 算子搜索在泳道较深的位置时能显示在div中 //TODO 有bug
    test('test_deepOperatorSearch_when_EnterOperatorName', async ({ page, timelinePage }) => {
        await allPagesSuccessRes;
        const { searchBtn, timelineFrame } = timelinePage;
        await searchBtn.click();
        const inputLocator = timelineFrame.locator('.insight-category-search-overlay').getByPlaceholder('Please enter');
        const input = new InputHelpers(page, inputLocator, timelineFrame);
        await input.setValue('NpuSwigluBackward0');
        await input.press('Enter');
        await page.mouse.move(0, 0);
        await page.waitForTimeout(2000);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('search-deep-operator.png', { maxDiffPixels: 50 });
    });

    // 工具栏 - 算子连线  HostToDevice MSTX async_npu
    test('test_operator_npu_LinkLine', async ({ page, timelinePage }) => {
        const { flowBtn, timelineFrame } = timelinePage;
        const hcclUnit = timelineFrame.locator('#unitWrapperScroller').getByText('Ascend Hardware (3513236896)');
        await hcclUnit.click();
        await page.waitForTimeout(1000);
        const LinkLineType = [
            'HostToDevice',
            'async_npu',
        ];
        for (const item of LinkLineType) {
            await flowBtn.click();
            const LinkLineTypeCheckbox = timelineFrame.getByLabel(item);
            await LinkLineTypeCheckbox.check();
            await flowBtn.click();
            await page.mouse.move(0, 0);
            await page.waitForTimeout(2000);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot(`operator-link-line-${item}.png`, { maxDiffPixels: 100 });
            await flowBtn.click();
            await LinkLineTypeCheckbox.uncheck();
            await flowBtn.click();
        }
    });

    // 工具栏 - 算子连线  async_task_queue fwdbwd
    test('test_operator_cpu_LinkLine', async ({ page, timelinePage }) => {
        const { flowBtn, timelineFrame } = timelinePage;
        const hcclUnit = timelineFrame.locator('#unitWrapperScroller').getByText('Python (3430895)');
        await hcclUnit.click();
        await page.waitForTimeout(1000);
        const LinkLineType = [
            'async_task_queue',
            'fwdbwd',
        ];
        for (const item of LinkLineType) {
            await flowBtn.click();
            const LinkLineTypeCheckbox = timelineFrame.getByLabel(item);
            await LinkLineTypeCheckbox.check();
            await flowBtn.click();
            await page.mouse.move(0, 0);
            await page.waitForTimeout(2000);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot(`operator-link-line-${item}.png`, { maxDiffPixels: 100 });
            await flowBtn.click();
            await LinkLineTypeCheckbox.uncheck();
            await flowBtn.click();
        }
    });

    // 工具栏 - 泳道(card)过滤
    test('test_cardFilter', async ({ page, timelinePage }) => {
        const { filterBtn, timelineFrame, selectCardFilterContent } = timelinePage;
        const filterContentSelector = new SelectHelpers(page, selectCardFilterContent, timelineFrame);

        await filterBtn.click();
        await filterContentSelector.open();
        await filterContentSelector.selectOption('0');
        await filterBtn.click();
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('card-filter.png', { maxDiffPixels: 100 });
    });

    // 工具栏 - 泳道(unit)过滤
    test('test_unitFilter', async ({ page, timelinePage }) => {
        await allPagesSuccessRes;
        const { filterBtn, timelineFrame, selectUnitFilterContent } = timelinePage;
        const filterContentSelector = new SelectHelpers(page, selectUnitFilterContent, timelineFrame);

        await filterBtn.click();
        await filterContentSelector.open();
        await filterContentSelector.selectOption('Ascend Hardware');
        await filterBtn.click();
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('units-filter.png', { maxDiffPixels: 100 });
    });

    // 工具栏 - 缩放按钮、重置按钮
    test('test_zoomAndResetUnit', async ({ page, timelinePage }) => {
        const { resetBtn, zoomInBtn, zoomOutBtn, timelineFrame } = timelinePage;

        const mainContainer = timelineFrame.locator('#main-container');
        const secondLayerUnit = timelineFrame.locator('#main-container').getByText('Python (3430895)');
        await secondLayerUnit.click();

        for (let i = 0; i < 5; i++) {
            await zoomOutBtn.click();
            if (i < 4) {
                await page.waitForTimeout(200);
            }
        }
        await page.mouse.move(0, 0);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('zoom-out-unit.png', { maxDiffPixels: 100 });

        for (let i = 0; i < 3; i++) {
            await zoomInBtn.click();
            if (i < 2) {
                await page.waitForTimeout(200);
            }
        }
        await page.mouse.move(0, 0);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('zoom-in-unit.png', { maxDiffPixels: 100 });

        await resetBtn.click();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('reset-unit.png', { maxDiffPixels: 100 });
    });

    // 工具栏 - 插入 2 个旗子标记，测试标记列表数据
    test('test_markerListData_when_insertTwoFlags', async ({ page, timelinePage }, testInfo) => {
        const { markerBtn, timelineFrame } = timelinePage;
        const mainContainer = timelineFrame.locator('#main-container');
        const flagHead = timelineFrame.locator('#timelineFlagCnvas');
        const flagCursor = timelineFrame.locator('#timelineFlagCnvas + canvas');
        const markerPositions = [{ x: 233, y: 4 }, { x: 449, y: 8 }];
        // 旗头和引导线分别绘制在透明图层上，检查实际渲染，避开光标预览层。
        const readRenderedMarkers = async (): Promise<{ heads: boolean[]; guides: boolean[] }> =>
            flagHead.evaluate((head, positions) => {
                const guides = head.nextElementSibling?.nextElementSibling;
                if (!(head instanceof HTMLCanvasElement) || !(guides instanceof HTMLCanvasElement)) {
                    throw new Error('Timeline marker canvases are missing');
                }
                const hasPixelsAt = (canvas: HTMLCanvasElement, x: number): boolean => {
                    const context = canvas.getContext('2d');
                    if (!context) { throw new Error('Timeline marker canvas has no 2D context'); }
                    const scale = canvas.width / canvas.getBoundingClientRect().width;
                    const left = Math.floor((x - 8) * scale);
                    const width = Math.ceil(20 * scale);
                    const height = Math.min(canvas.height, Math.ceil(20 * scale));
                    return context.getImageData(left, 0, width, height).data.some((value, index) =>
                        index % 4 === 3 && value > 0);
                };
                return { heads: positions.map(({ x }) => hasPixelsAt(head, x)), guides: positions.map(({ x }) => hasPixelsAt(guides, x)) };
            }, markerPositions);
        for (const position of markerPositions) {
            await flagCursor.click({ position });
        }
        await expect.poll(readRenderedMarkers).toEqual({ heads: [true, true], guides: [true, true] });

        await markerBtn.click();
        await timelineFrame.getByText('default-0').click();
        await timelineFrame.getByText('default-1').hover();

        await page.mouse.move(0, 0);
        await expect.soft(mainContainer).toHaveScreenshot('marker-list.png', { maxDiffPixels: 100 });

        const rows = timelineFrame.locator('.singleTimeMakerRow');
        const firstMarker = rows.filter({ hasText: 'default-0' });
        const secondMarker = rows.filter({ hasText: 'default-1' });
        await expect(rows).toHaveCount(2);
        const remainingMarker = await secondMarker.innerText();
        await firstMarker.hover();
        await firstMarker.locator('#deleteButton').click();
        await expect(rows).toHaveCount(1);
        await expect(rows).toHaveText(remainingMarker, { useInnerText: true });
        await expect.poll(readRenderedMarkers, { message: 'only the remaining marker should be drawn on the timeline' })
            .toEqual({ heads: [false, true], guides: [false, true] });

        // 重新打开列表，让删除后重新布局的 Clear 按钮就绪。
        await page.keyboard.press('Escape');
        await expect(timelineFrame.locator('.ant-modal-wrap:visible')).toHaveCount(0);
        if (process.env.CAPTURE_EVIDENCE === '1') {
            await testInfo.attach('marker-axis-after-deletion', {
                body: await mainContainer.screenshot({ animations: 'disabled' }),
                contentType: 'image/png',
            });
        }
        await markerBtn.click();
        await expect(rows).toBeVisible();
        await expect(rows).toHaveText(remainingMarker, { useInnerText: true });
        if (process.env.CAPTURE_EVIDENCE === '1') {
            await testInfo.attach('marker-after-deletion', {
                body: await timelineFrame.locator('#timeMakerList').screenshot({ animations: 'disabled' }),
                contentType: 'image/png',
            });
        }
        await timelineFrame.getByText('Clear').click();
        await timelineFrame.getByRole('button', { name: 'OK' }).click();

        await page.mouse.move(0, 0);
        await expect(mainContainer).toHaveScreenshot('marker-list-clear.png', { maxDiffPixels: 100 });
    });

    // 工具栏 - Marker小旗子
    test('test_add_marker', async ({ timelinePage, page }) => {
        const { timelineFrame } = timelinePage;
        const flagCanvas = timelineFrame.locator('#timelineFlagCnvas');
        const boundingBox = await flagCanvas.boundingBox();
        if (!boundingBox) {
            return;
        }
        const { x: startX, y: startY } = boundingBox;
        await page.mouse.click(startX + 50, startY + 5);
        await page.mouse.click(startX + 100, startY + 5);
        await page.mouse.click(startX + 200, startY + 5);
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-add-marker.png', { maxDiffPixels: 100 });
    });

    // 右键菜单--Fit to screen
    test('test_fitToScreen_when_rightClickOperator', async ({ timelinePage, page }) => {
        const { timelineFrame, mainContainer, unitWrapperScroller } = timelinePage;
        const secondLayerUnit = mainContainer.getByText('Python (3430895)');

        await secondLayerUnit.click();
        await page.waitForTimeout(1000);
        await unitWrapperScroller
            .locator('canvas')
            .nth(1)
            .click({
                button: 'right',
                position: {
                    x: 775,
                    y: 28,
                }, // aten::is_nonzero 算子
            });
        await timelineFrame.getByText('Fit to screen').click();
        await secondLayerUnit.hover();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(2000);
        await expect(mainContainer).toHaveScreenshot('fit-to-screen.png', { maxDiffPixels: 100 });
    });

    // 右键菜单--右键点击通信算子跳转至通信页面
    test('test_redirectToCommunication_when_rightClickHCCLOperator', async ({ page, timelinePage }) => {
        const { timelineFrame, unitWrapperScroller } = timelinePage;
        const { communicationFrame } = new CommunicationPage(page);

        await unitWrapperScroller.getByText('Communication (3513236960)').click();
        await page.waitForTimeout(1000);
        await timelineFrame.locator('.ant-spin-container > .drawCanvas').first().click({
            button: 'right',
            position: {
                x: 254,
                y: 5,
            }, // hcom_batchSendRecv__128_4_1 算子
        });
        await timelineFrame.getByText('Find in Communication').click();
        await page.waitForTimeout(1000);

        const hcclChart = communicationFrame.locator('.panel-content').first();
        await expect(hcclChart).toHaveScreenshot('redirect-to-communication.png', { maxDiffPixels: 100 });
    });

    // 右键菜单--Hide/Show all
    test('test_context_menu_click_hide', async ({ timelinePage }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller');
        const clickUnit = unitList.locator('.unit-info').first();
        await clickMenu(clickUnit, timelineFrame, 'Hide');
        const hideUnit = unitList.locator('.unit > .empty');
        expect(await hideUnit.count()).toBe(1);
        await clickMenu(hideUnit, timelineFrame, 'Show all');
        expect(await hideUnit.count()).toBe(0);
    });

    // 右键菜单--多选隐藏有兄弟关系 Hide/Show all
    test('test_context_menu_click_multi_hide_siblings', async ({ timelinePage }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller .unit-info');
        const clickUnitOne = unitList.nth(1);
        const clickUnitTwo = unitList.nth(2);

        await clickUnitOne.hover();
        const clickUnitCheckboxOne = clickUnitOne.locator('input[type="checkbox"]');
        await clickUnitCheckboxOne.click({ button: 'left' });
        expect(await clickUnitCheckboxOne.isChecked()).toBe(true);
        await clickUnitTwo.hover();
        const clickUnitCheckboxTwo = clickUnitTwo.locator('input[type="checkbox"]');
        await clickUnitCheckboxTwo.click({ button: 'left' });
        expect(await clickUnitCheckboxTwo.isChecked()).toBe(true);
        await clickMenu(clickUnitTwo, timelineFrame, 'Hide');
        const hideUnit = timelineFrame.locator('#unitWrapperScroller .unit > .empty');
        const hideUnitTitle = hideUnit.locator('.insight-lane-info span');
        expect(await hideUnitTitle.innerHTML()).toBe('2 units hidden');
        await clickMenu(hideUnit, timelineFrame, 'Show all');
        expect(await hideUnit.count()).toBe(0);
    });

    // 右键菜单--多选隐藏有父子关系 Hide/Show all
    test('test_context_menu_click_multi_hide_parent_child', async ({ timelinePage }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller .unit-info');
        const clickUnitParent = unitList.nth(0);
        const clickUnitChild = unitList.nth(1);

        await clickUnitParent.hover();
        const clickUnitCheckboxParent = clickUnitParent.locator('input[type="checkbox"]');
        await clickUnitCheckboxParent.click({ button: 'left' });
        expect(await clickUnitCheckboxParent.isChecked()).toBe(true);
        await clickUnitChild.hover();
        const clickUnitCheckboxChild = clickUnitChild.locator('input[type="checkbox"]');
        await clickUnitCheckboxChild.click({ button: 'left' });
        expect(await clickUnitCheckboxChild.isChecked()).toBe(true);
        await clickMenu(clickUnitChild, timelineFrame, 'Hide');

        const hideUnit = timelineFrame.locator('#unitWrapperScroller .unit > .empty');
        expect(await hideUnit.count()).toBe(1);
        await clickMenu(hideUnit, timelineFrame, 'Show all');
        expect(await hideUnit.count()).toBe(0);
    });

    // 右键菜单--Expand all/Collapse all
    test('test_context_menu_click_ExpandAll', async ({ timelinePage, page }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller');
        const clickUnit = unitList.locator('.unit-info').first();
        await clickMenu(clickUnit, timelineFrame, 'Expand all');
        await page.waitForTimeout(1000);
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('menu-click-expand-all.png', { maxDiffPixels: 4000 });
        await clickMenu(clickUnit, timelineFrame, 'Collapse all');
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('menu-click-collapse-all.png', { maxDiffPixels: 100 });
    });

    // 右键菜单--Show in events view
    test('test_context_menu_click_ShowInEventsView', async ({ timelinePage, page }) => {
        const { timelineFrame, clickMenu, bottomPanel } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller');
        const clickUnit = unitList.locator('.unit-info').nth(1);
        await clickMenu(clickUnit, timelineFrame, 'Show in Events View');
        const eventsPane = bottomPanel.locator('.ant-tabs-tabpane-active');
        await expect(eventsPane.locator('tbody tr.ant-table-row').first()).toBeVisible({ timeout: 15_000 });
        await expect(eventsPane.locator('.ant-spin-spinning')).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(bottomPanel).toHaveScreenshot('test-context-menu-click-ShowInEventsView.png', { maxDiffPixels: 400 });
    });

    // 右键菜单--Undo Zoom/Reset Zoom
    test('test_context_menu_click_zoom', async ({ timelinePage, page }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const unitList = timelineFrame.locator('#unitWrapperScroller');
        const clickUnit = unitList.locator('.unit-info').first();
        const options = ['Undo Zoom', 'Reset Zoom'];

        for (let i = 0; i < options.length; i++) {
            // 聚焦在timeline
            await clickUnit.click({ button: 'left' }); // 选中unit+收起unit
            await clickUnit.click({ button: 'left' }); // 选中unit+展开unit
            await page.keyboard.press('w');
            await page.waitForTimeout(1000);
            await page.mouse.move(0, 0);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-context-menu-click-Zoom.png', { maxDiffPixels: 200 });
            await clickMenu(clickUnit, timelineFrame, options[i]);
            await page.mouse.move(0, 0);
            await page.waitForTimeout(1000);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot(`test-context-menu-click-${options[i]}.png`, { maxDiffPixels: 200 });
        }
    });

    // 右键菜单--隐藏 python 调用栈
    test('test_hidePythonCallStack', async ({ timelinePage, page }) => {
        test.skip();
        const { timelineFrame, mainContainer } = timelinePage;
        const secondLayerUnit = mainContainer.getByText('Python (3430895)');

        await secondLayerUnit.click();

        const threadUnit = mainContainer.getByText('Thread 3430895');
        await threadUnit.click({ button: 'right' });

        await timelineFrame.getByText('Hide python call stack').click();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(1000);
        await expect(mainContainer).toHaveScreenshot('hide-python-call-stack.png', { animations: 'disabled', maxDiffPixels: 100 });
    });

    // 快捷键 - 键盘 W、S、A、D、方向键
    test('test_keyword', async ({ timelinePage, page }) => {
        // 多次截图的固定等待最多增加 30 秒，为原有操作保留超时预算。
        test.setTimeout(90_000);
        const { timelineFrame, zoomOutBtn, resetBtn } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.mouse.move(0, 0);
        await page.keyboard.press('w');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-w.png', { maxDiffPixels: 100 });
        await page.keyboard.press('d');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-d.png', { maxDiffPixels: 100 });
        await page.keyboard.press('a');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-a.png', { maxDiffPixels: 100 });
        await page.keyboard.press('s');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-s.png', { maxDiffPixels: 100 });
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowDown.png', { maxDiffPixels: 100 });
        await page.keyboard.press('ArrowUp');
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowUp.png', { maxDiffPixels: 100 });
        await resetBtn.click();
        await zoomOutBtn.click();
        await page.mouse.move(0, 0);
        await page.keyboard.press('ArrowRight');
        try {
            await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowRight.png', { maxDiffPixels: 100 });
        } catch (e) {
            await page.keyboard.press('ArrowRight');
            await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowRight.png', { maxDiffPixels: 100 });
        }
        await page.keyboard.press('ArrowLeft');
        try {
            await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowLeft.png', { maxDiffPixels: 100 });
        } catch (e) {
            await page.keyboard.press('ArrowLeft');
            await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
            await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-ArrowLeft.png', { maxDiffPixels: 100 });
        }
    });

    // 快捷键 - 测试快捷键 Q
    test('test_q', async ({ timelinePage, page }) => {
        const { bottomPanel, timelineFrame } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await page.mouse.move(0, 0);
        await secondUnitInfo.click();
        await page.keyboard.press('q');
        await expect(bottomPanel).toHaveScreenshot('test-keyword-q.png', { maxDiffPixels:100 });
    });

    // 快捷键 - 测试快捷键 k(小写)
    test('test_k', async ({ timelinePage, page }) => {
        const { timelineFrame } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.waitForTimeout(500);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const boundingBox = await chart.boundingBox();
        const { x: startX, y: startY } = boundingBox;
        await page.mouse.move(startX + 50, startY + 50);
        const createFlagShortcut = timelineFrame.locator('#main-container kbd').filter({ hasText: /^K$/ });
        await expect(createFlagShortcut).toBeVisible();
        await page.keyboard.press('k');
        await page.waitForTimeout(1000);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-k-flag.png', { maxDiffPixels:100 });
    });

    // 快捷键 - 测试快捷键 K(大写)
    test('test_K', async ({ timelinePage, page }) => {
        const { timelineFrame } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.waitForTimeout(500);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const boundingBox = await chart.boundingBox();
        const { x: startX, y: startY } = boundingBox;
        await page.mouse.move(startX + 50, startY + 50);
        await page.keyboard.press('K');
        await page.waitForTimeout(1000);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test-keyword-k-flag.png', { maxDiffPixels:100 });
    });


    // 快捷键 - 放大当前选区（shift + z）
    test('test_Shift+z', async ({ timelinePage, page }) => {
        const { timelineFrame, mainContainer } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.waitForTimeout(1000);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const chartInfo = await chart.boundingBox();
        if (chartInfo === null) { throw new Error('Timeline canvas is missing'); }
        const { x: startX, y: startY } = chartInfo;

        await page.mouse.move(startX + 50, startY + 50);
        await page.mouse.down();
        await page.mouse.move(startX + 200, startY + 50);
        await page.mouse.up();
        await page.keyboard.press('Shift+z');
        await page.mouse.move(0,0);
        await page.waitForTimeout(100);
        await expect(mainContainer).toHaveScreenshot('test-hotkeys-Shift-z.png', { maxDiffPixels: 100 });
    });

    // 快捷键 - Alt 放大、撤销缩放（Backspace）、重置缩放（ctrl + 0）
    test('test_Alt_Backspace_and_Ctrl+0', async ({ timelinePage, page }) => {
        await allPagesSuccessRes;
        const { timelineFrame, mainContainer } = timelinePage;
        const secondUnitInfo = timelineFrame.locator('.unit-info').nth(1);
        await secondUnitInfo.click();
        await page.waitForTimeout(500);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const chartInfo = await chart.boundingBox();
        if (chartInfo === null) { throw new Error('Timeline canvas is missing'); }
        const { x: startX, y: startY } = chartInfo;

        const selectedThreadInfo = timelineFrame.locator('.unit-info').filter({
            has: timelineFrame.getByText('Thread 3430895', { exact: true }),
        });
        const waitForZoomHistory = async (count: number): Promise<void> => {
            // 缩放历史有防抖写入；确认每次缩放分别入栈，再进行下一步操作。
            await selectedThreadInfo.click({ button: 'right' });
            const undoZoom = timelineFrame.locator('.menu-item').filter({
                has: timelineFrame.getByText(`Undo Zoom(${count})`, { exact: true }),
            });
            await expect(undoZoom).toBeVisible();
            await mainContainer.focus();
            await expect(undoZoom).toBeHidden();
            await page.mouse.move(0, 0);
        };

        type TestKeyboardEventOptions = {
            altKey?: boolean;
            ctrlKey?: boolean;
            metaKey?: boolean;
            shiftKey?: boolean;
        };

        const pressTimelineKeyOnce = async (
            key: string,
            code: string,
            options: TestKeyboardEventOptions = {},
        ): Promise<void> => {
            await mainContainer.evaluate((el, { key, code, options }) => {
                el.focus();

                const eventInit = {
                    key,
                    code,
                    bubbles: true,
                    cancelable: true,
                    altKey: options.altKey ?? false,
                    ctrlKey: options.ctrlKey ?? false,
                    metaKey: options.metaKey ?? false,
                    shiftKey: options.shiftKey ?? false,
                };

                el.dispatchEvent(new KeyboardEvent('keydown', eventInit));
                el.dispatchEvent(new KeyboardEvent('keyup', eventInit));
            }, { key, code, options });
        };


        await page.keyboard.down('Alt');
        await page.mouse.move(startX + 50, startY + 50);
        await page.mouse.down();
        await page.mouse.move(startX + 200, startY + 50);
        await page.mouse.up();
        await page.keyboard.up('Alt');

        await waitForZoomHistory(1);

        await page.keyboard.down('Alt');
        await page.mouse.move(startX + 50, startY + 50);
        await page.mouse.down();
        await page.mouse.move(startX + 200, startY + 50);
        await page.mouse.up();
        await page.keyboard.up('Alt');

        await waitForZoomHistory(2);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('test-zoom-Alt.png', { maxDiffPixels: 100 });

        await pressTimelineKeyOnce('Backspace', 'Backspace');
        await waitForZoomHistory(1);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('test-zoom-Backspace.png', { maxDiffPixels: 100 });

        await page.keyboard.press('Control+0');
        await waitForZoomHistory(0);
        await page.waitForTimeout(TIMELINE_SCREENSHOT_DELAY_MS);
        await expect(mainContainer).toHaveScreenshot('test-zoom-Ctrl_0_reset.png', { maxDiffPixels: 100 });
    });

    // 图形化窗格 - 测试直方图的显示 如NPU_MEM
    test('test_npu_mem', async ({ timelinePage, page }) => {
        const { timelineFrame, mainContainer } = timelinePage;
        const npuMetricsUnit = timelineFrame.getByText('NPU Metrics');
        await npuMetricsUnit.click({ force:true });

        const npuMemLayerUnit = timelineFrame.getByText('NPU MEM (3513236992)');
        await npuMemLayerUnit.click({ force:true });
        await page.mouse.wheel(0, 250);
        await expect(mainContainer).toHaveScreenshot('test-npu-mem.png', { maxDiffPixels:100 });
    });

    // 图形化窗格 - 锁定区域后，全量连线仅保留与搜索区域内算子关联的连线
    test('test_lock_selected_area_filters_all_flow_lines', async ({ timelinePage, page, ws }) => {
        await allPagesSuccessRes;
        const { timelineFrame, flowBtn } = timelinePage;
        type Endpoint = { pid: string; tid: string; timestamp: number };
        type Flow = { category: string; from: Endpoint; to: Endpoint };
        type FlowParams = {
            rankId: string;
            category: string;
            metadataList: Array<{ pid: string; tid: string }>;
            lockStartTime: number;
            lockEndTime: number;
        };
        const flows = observeWebSocketRequests<FlowParams, { flowDetailList: Flow[] }>(await ws, 'flow/categoryEvents');
        try {
            await timelineFrame.getByText('Communication (3513236960)', { exact: true }).click();
            const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
            await expect(chart).toBeVisible();
            await flowBtn.click();
            const category = timelineFrame.getByLabel('HostToDevice', { exact: true });
            await category.check();
            await expect(category).toBeChecked();
            await flowBtn.click();
            const unlocked = await flows.waitFor(params => params.category === 'HostToDevice' &&
                params.rankId === '0' && params.metadataList.length === 0);
            expect(unlocked.response.result).toBe(true);
            const allLines = unlocked.response.body.flowDetailList;
            expect(allLines.length).toBeGreaterThan(1);

            const box = await chart.boundingBox();
            expect(box, '通信泳道必须存在，不能跳过过滤断言').not.toBeNull();
            if (box === null) { throw new Error('Communication chart is missing'); }
            // 默认 TEXT 数据首条通信泳道在全图约 7% 处有一条 HostToDevice 连线。
            await dragSelect(page, { x: box.x + box.width * 0.05, y: box.y + 5 },
                { x: box.x + box.width * 0.10, y: box.y + 15 });
            await chart.click({ button: 'right', position: { x: box.width * 0.075, y: 10 } });
            const beforeLock = flows.cursor;
            await timelineFrame.getByText('Lock selection area', { exact: true }).click();
            const locked = await flows.waitFor(params => params.category === 'HostToDevice' &&
                params.rankId === unlocked.params.rankId && params.metadataList.length > 0, beforeLock);
            const { lockStartTime, lockEndTime, metadataList } = locked.params;
            expect(lockEndTime).toBeGreaterThan(lockStartTime);
            expect(metadataList).toEqual(expect.arrayContaining([expect.objectContaining({ pid: '3513236960', tid: '0' })]));
            expect(locked.response.result).toBe(true);
            const lockedLines = locked.response.body.flowDetailList;
            const endpointInRange = (endpoint: Endpoint): boolean => endpoint.timestamp >= lockStartTime &&
                endpoint.timestamp <= lockEndTime && metadataList.some(meta => meta.pid === endpoint.pid && meta.tid === endpoint.tid);
            const expectedLines = allLines.filter(line => endpointInRange(line.from) || endpointInRange(line.to));
            expect(expectedLines.length).toBeGreaterThan(0);
            expect(expectedLines.length).toBeLessThan(allLines.length);
            expect(lockedLines).toHaveLength(expectedLines.length);
            expect(lockedLines).toEqual(expect.arrayContaining(expectedLines));
            await page.mouse.move(0, 0);
            await expect(timelinePage.mainContainer).toHaveScreenshot('test-locked-area-flow-lines.png', { maxDiffPixels: 100 });

            await chart.click({ button: 'right', position: { x: box.width * 0.075, y: 10 } });
            await expect(timelineFrame.getByText('Lock selection area', { exact: true })).toBeHidden();
            const beforeUnlock = flows.cursor;
            await timelineFrame.getByText('Unlock selection area', { exact: true }).click();
            const restored = await flows.waitFor(params => params.category === 'HostToDevice' &&
                params.rankId === unlocked.params.rankId && params.metadataList.length === 0, beforeUnlock);
            expect(restored.params.lockStartTime).toBe(0);
            expect(restored.params.lockEndTime).toBe(0);
            expect(restored.response.result).toBe(true);
            expect(restored.response.body.flowDetailList).toHaveLength(allLines.length);
            expect(restored.response.body.flowDetailList).toEqual(expect.arrayContaining(allLines));
            await page.mouse.move(0, 0);
            await expect(timelinePage.mainContainer).toHaveScreenshot('test-unlocked-area-flow-lines.png', { maxDiffPixels: 100 });
        } finally {
            flows.dispose();
        }
    });

    // 图形化窗格 - 锁定选中区间后，点击算子跳转显示选中详情
    test('test_lock_selected_area_then_click_operator_detail', async ({ timelinePage, page }) => {
        const { timelineFrame, clickMenu } = timelinePage;
        const clickUnit = timelineFrame.getByText('Communication (3513236960)');
        await clickUnit.click();
        // 这里需要优化，改为当图表渲染完成后再继续执行
        await page.waitForTimeout(1000);
        const chart = timelineFrame.locator('.ant-spin-container > .drawCanvas').first();
        const chartInfo = await chart.boundingBox();
        if (!chartInfo) {
            return;
        }
        const { x: startX, y: startY } = chartInfo;
        await dragSelect(page, {
            x:startX + 50, y:startY + 10,
        },{
            x:startX + 200, y:startY + 150,
        });
        // 右键锁定
        await clickMenu(chart, timelineFrame, 'Lock selection area');
        await chart.click();
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('#main-container')).toHaveScreenshot('test_lock_selected_area.png', { maxDiffPixels:100 });
        // 点击算子 hcom_batchSendRecv__128_4_1
        await chart.click({
            position: {
                x: 277,
                y: 9,
            },
        });
        await page.mouse.move(0, 0);
        await expect(timelineFrame.locator('.bottomPanelContainer ')).toHaveScreenshot('test_lock_selected_area_then_click_operator_detail.png', { maxDiffPixels:100 });
    });
});

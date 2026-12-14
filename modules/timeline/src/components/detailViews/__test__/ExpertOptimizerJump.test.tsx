/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { handleAdvisorSelected } from '../ExpertSystemView';
import { queryAffinityAPI, queryAffinityOptimizer } from '../Common';
import type { BaseSummaryProps } from '../SystemView';
import type { BaseSummaryRowItemType } from '../../../api/interface';
import jumpToUnitOperator from '../../../utils/jumpToUnitOperator';

jest.mock('../SystemView', () => ({ BaseSummary: (): null => null }));
jest.mock('../ExpertSummary', () => ({ ExpertSummary: (): null => null }));
jest.mock('../../../utils/jumpToUnitOperator', () => ({ __esModule: true, default: jest.fn() }));

const row: BaseSummaryRowItemType = {
    id: '102',
    rankId: '0',
    dbPath: 'rank0.db',
    originOptimizer: 'Optimizer.step#AdamW.step',
    startTime: 3878700000,
    duration: 5713000,
    pid: '42',
    tid: 'pytorch',
    depth: 1,
};
const makeProps = (isFullDb: boolean, request = queryAffinityOptimizer): BaseSummaryProps => ({
    session: { isFullDb, rankCardInfoMap: new Map() }, request,
} as unknown as BaseSummaryProps);
const resolved = { id: '102', threadId: 'pytorch', pid: '42', depth: 2, metaType: 'PYTORCH_API' };

describe('Affinity optimizer framework name lookup', () => {
    beforeEach(() => {
        window.requestData = jest.fn().mockResolvedValue(resolved);
    });

    it('opts only DB optimizer requests into framework name lookup through the real request wrapper', async () => {
        await handleAdvisorSelected(row, makeProps(true));

        expect(window.requestData).toHaveBeenCalledWith('unit/one/kernelDetail', {
            rankId: '0',
            dbPath: 'rank0.db',
            name: row.originOptimizer,
            timestamp: row.startTime,
            duration: row.duration,
            preferFrameworkName: true,
        }, 'timeline');
        expect(jumpToUnitOperator).toHaveBeenCalledWith(expect.objectContaining({
            id: '102',
            cardId: '0',
            dbPath: 'rank0.db',
            pid: '42',
            tid: 'pytorch',
            name: row.originOptimizer,
            timestamp: row.startTime,
            depth: 2,
            metaType: 'PYTORCH_API',
        }));
    });

    it('preserves legacy name/time lookup and resolved event ID for TEXT/JSON', async () => {
        window.requestData = jest.fn().mockResolvedValue({ ...resolved, id: 'json-event', metaType: undefined });
        await handleAdvisorSelected(row, makeProps(false));

        expect(window.requestData).toHaveBeenCalledWith('unit/one/kernelDetail', {
            rankId: '0', dbPath: 'rank0.db', name: row.originOptimizer, timestamp: row.startTime, duration: row.duration,
        }, 'timeline');
        expect(jumpToUnitOperator).toHaveBeenCalledWith(expect.objectContaining({ id: 'json-event', metaType: '' }));
    });

    it('does not change lookup parameters for other DB advisors', async () => {
        await handleAdvisorSelected(row, makeProps(true, queryAffinityAPI));

        expect(window.requestData).toHaveBeenCalledWith('unit/one/kernelDetail', {
            rankId: '0', dbPath: 'rank0.db', name: row.originOptimizer, timestamp: row.startTime, duration: row.duration,
        }, 'timeline');
    });

    it('uses per-card format rather than the project default in mixed projects', async () => {
        const props = makeProps(true);
        props.session.rankCardInfoMap.set('text', {
            rankInfo: { rankId: '0' }, dbPath: 'rank0.db', isFullDb: false,
        } as any);
        await handleAdvisorSelected(row, props);

        expect(window.requestData).toHaveBeenCalledWith('unit/one/kernelDetail', expect.not.objectContaining({
            preferFrameworkName: expect.anything(),
        }), 'timeline');
    });

    it('keeps the Python Stack lane returned for a framework event', async () => {
        window.requestData = jest.fn().mockResolvedValue({
            ...resolved, threadId: 'python_stack:42', metaType: 'PYTORCH_API_PYTHON_STACK',
        });
        await handleAdvisorSelected(row, makeProps(true));

        expect(jumpToUnitOperator).toHaveBeenCalledWith(expect.objectContaining({
            id: '102', tid: 'python_stack:42', metaType: 'PYTORCH_API_PYTHON_STACK',
        }));
    });

    it('does not attempt lane selection if the framework event lookup fails', async () => {
        window.requestData = jest.fn().mockRejectedValue(new Error('event not found'));
        await expect(handleAdvisorSelected(row, makeProps(true))).rejects.toThrow('event not found');
        expect(jumpToUnitOperator).not.toHaveBeenCalled();
    });
});

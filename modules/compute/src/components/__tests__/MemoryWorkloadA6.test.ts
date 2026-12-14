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
import * as d3 from 'd3';
import type { TFunction } from 'i18next';
import type { ImemoryData } from '../detail/MemoryWorkload/MemoryChart';
import { A6_MIX_HEIGHT, A6_SOC, drawFlowChart, getGraph } from '../detail/MemoryWorkload/FlowChart/draw';
import type { IdrawLine } from '../detail/MemoryWorkload/FlowChart/flowType';

jest.mock('../detail/MemoryWorkload/FormulaTip', () => ({ showFormula: jest.fn(), hideFormula: jest.fn() }));

function makeMemoryData(chipType = A6_SOC, blockType = 'mix', writeback = false): ImemoryData {
    const paths = [0, 1, 2, 6, 7, 8, 12, 13, 14, 15, 37, 38, 39, 40, 41, 42, 44, 46, 48, 52, 54];
    if (writeback) paths.push(50);
    const rate = { cycle: '172', totalCycles: '6558', ratio: '2.62' };
    const cache = { hit: '10', miss: '10', totalRequest: '20', hitRatio: '50' };
    return {
        blockId: '0',
        chipType,
        blockType,
        advice: [],
        memoryUnit: paths.map(path => {
            const unit = {
                memoryPath: String(path),
                request: '128',
                requestPerByte: '',
                requestSuffix: '',
                bandwidth: '6.5',
                bandwidthSuffix: '',
                peakRatio: '40',
            };
            return { compare: unit, baseline: { ...unit, bandwidth: '3' }, diff: unit };
        }),
        vector: { compare: rate, baseline: rate, diff: rate },
        l2Cache: { compare: cache, baseline: cache, diff: cache },
    };
}

it.each([false, true])('keeps A6 Mix single-Vector and leaves both A5 layouts intact (writeback=%s)', writeback => {
    const originalA5 = getGraph(makeMemoryData('910A5', 'mix', writeback));
    const saved = JSON.stringify(originalA5);
    const a6 = getGraph(makeMemoryData(A6_SOC, 'mix', writeback));
    const rectangles = a6.flatMap(node => node.rect ?? []);
    expect(rectangles.filter(rect => rect.name === 'UB')).toHaveLength(1);
    expect(rectangles.filter(rect => rect.name === 'Vector')).toHaveLength(1);
    const paths = a6.flatMap(node => node.line ?? []).map(line => line.id);
    expect(paths.some(id => id?.endsWith('_2'))).toBe(false);
    expect(paths.includes('Dcache_TO_L2')).toBe(writeback);
    expect((a6[2].y ?? 0) + (a6[2].container?.[0].height ?? 0)).toBeLessThan(A6_MIX_HEIGHT);
    expect(JSON.stringify(getGraph(makeMemoryData('910A5', 'mix', writeback)))).toBe(saved);
    expect(originalA5.flatMap(node => node.rect ?? []).filter(rect => rect.name === 'Vector')).toHaveLength(2);
});

it.each(['light', 'dark'])('renders all A6 sample paths and comparison values in %s theme', theme => {
    d3.select('body').append('svg').attr('id', 'memory-a6-test');
    const svg = d3.select('#memory-a6-test');
    const data = makeMemoryData();
    const t = ((key: string) => key) as unknown as TFunction;
    try {
        drawFlowChart(svg, { ...data, isCompared: true, showAs: 'bandwidth', theme }, t);
        expect(svg.selectAll('polyline').size()).toBe(data.memoryUnit.length);
        expect(svg.selectAll<SVGTextElement, IdrawLine>('text.line-label').filter(line => line.id === 'L2_TO_UB').text()).toBe('6.5(3)');
        expect(svg.selectAll<SVGPolylineElement, IdrawLine>('polyline').filter(line => line.id === 'UB_TO_L1').attr('marker-end')).toBe('url(#arrow40)');
        drawFlowChart(svg, { ...data, isCompared: false, showAs: 'request', theme }, t);
        expect(svg.selectAll<SVGTextElement, IdrawLine>('text.line-label').filter(line => line.id === 'L2_TO_UB').text()).toBe('128');
    } finally {
        svg.remove();
    }
});

it('supports pure A6 Vector and Cube blocks without introducing cross-core paths', () => {
    const vector = getGraph(makeMemoryData(A6_SOC, 'vector'));
    const ids = vector.flatMap(node => node.line ?? []).map(line => line.id);
    expect(ids).not.toContain('FIXP_TO_UB');
    expect(ids).not.toContain('UB_TO_L1');
    const cube = getGraph(makeMemoryData(A6_SOC, 'cube'));
    expect(cube.flatMap(node => node.rect ?? []).some(rect => rect.name === 'Vector')).toBe(false);
});

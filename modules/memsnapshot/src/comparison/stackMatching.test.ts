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
import { peakContributions, groupAllocationSites, type StackSample } from './stackComparison';

const sample = (...stacks: string[]): StackSample => ({
    eventId: 1,
    peakSliceIndex: 0,
    coverageComplete: true,
    allocatedBytes: String(10 * stacks.length),
    groups: stacks.map((stack, index) => ({ stack, bytes: '10', blockCount: 1, samples: [index], blockGroupIndex: index })),
});

it('does not equate different symbols at the same source line', () => {
    const rows = peakContributions(sample('model.py:12 first'), sample('model.py:12 second'));
    expect(rows).toHaveLength(2);
    expect(rows.every(row => !row.baseline || !row.candidate)).toBe(true);
});

it('attributes differing native wrappers to the same Python allocation function', () => {
    const before = sample('train.py:10 run\nmodel.py:20 alloc\nliba.so:0 malloc');
    const after = sample('train.py:10 run\nlibb.so:0 wrap\nmodel.py:20 alloc\nliba.so:0 alloc');
    expect(peakContributions(before, after)).toHaveLength(1);
});

it('aggregates different outer callers at the same Python allocation function', () => {
    const before = sample('train.py:10 train\nmodel.py:20 alloc');
    const after = sample('eval.py:11 evaluate\nmodel.py:20 alloc');
    expect(peakContributions(before, after)).toHaveLength(1);
});

it('retains native-only stacks and full paths', () => {
    const before = sample('/one/lib.so:0 cat', '/one/model.py:10 alloc');
    const after = sample('/one/lib.so:0 sum', '/two/model.py:10 alloc');
    expect(peakContributions(before, after)).toHaveLength(4);
});

it('normalizes path separators, line endings and blank frames without stripping path roots', () => {
    const before = sample('C:\\app\\net.py:10 alloc\r\n  ');
    const after = sample('C:/app/net.py:10 alloc');
    expect(peakContributions(before, after)).toHaveLength(1);
    expect(peakContributions(before, sample('D:/app/net.py:10 alloc'))).toHaveLength(2);
});

it('keeps missing stacks separate from shared stacks', () => {
    const before = sample(' \r\n ', 'lib.so:0 malloc');
    const after = sample('', 'lib.so:0 malloc');
    const { groups } = groupAllocationSites(peakContributions(before, after), 20n, 20n);
    expect(groups.missingStack.baseline).toBe(10n);
    expect(groups.missingStack.candidate).toBe(10n);
    expect(groups.sharedSites.baseline).toBe(10n);
});

it('retains block groups and samples when formatting variants are aggregated', () => {
    const before = sample('net.py:10 alloc', 'net.py:10  alloc');
    const after = sample('net.py:10 alloc');
    const [row] = peakContributions(before, after);
    expect(row.baseline).toMatchObject({ bytes: 20n, count: 2, samples: [0, 1], blockGroups: before.groups });
    expect(row.delta).toBe(-10n);
});

it('preserves the total byte change', () => {
    const before = sample('a.py:1 a\nnet.py:10 alloc', 'b.py:2 b\nnet.py:10 alloc', '');
    const after = sample('c.py:3 c\nnet.py:10 alloc', '');
    const rows = peakContributions(before, after);
    expect(rows.reduce((sum, row) => sum + row.delta, 0n)).toBe(-10n);
});

it.each([false, true])('matches an added outer caller on either side (extend baseline=%s)', extendBaseline => {
    const short = sample('train.py:10 train\nmodel.py:20 alloc');
    const long = sample('wrapper.py:1 wrap\ntrain.py:10 train\nmodel.py:20 alloc');
    const rows = peakContributions(extendBaseline ? long : short, extendBaseline ? short : long);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stack: short.groups[0].stack, baseline: { bytes: 10n }, candidate: { bytes: 10n }, delta: 0n });
});

it('groups forked paths when they allocate at the same Python function location', () => {
    const before = sample('train.py:10 train\nmodel.py:20 alloc');
    const after = sample('eval.py:10 eval\nmodel.py:20 alloc');
    expect(peakContributions(before, after)).toHaveLength(1);
});

it.each([
    ['train.py:10 train\nwrapper.py:1 wrap\nmodel.py:20 alloc', 1],
    ['train.py:10 train\nmodel.py:20 alloc\nwrapper.py:1 wrap', 2],
])('uses the allocation function rather than common fragments: %s', (changed, count) => {
    const before = sample('train.py:10 train\nmodel.py:20 alloc');
    expect(peakContributions(before, sample(changed as string))).toHaveLength(count);
});

it('groups ambiguous cross-side matches once and retains all block pagination sources', () => {
    const short = 'model.py:20 forward\nalloc.py:30 alloc';
    const before = sample(short);
    const after = sample(`train.py:1 train\n${short}`, `eval.py:2 eval\n${short}`);
    const original = JSON.stringify([before, after]);
    const [row] = peakContributions(before, after);
    expect(peakContributions(before, after)).toHaveLength(1);
    expect(row).toMatchObject({
        baseline: { bytes: 10n, count: 1 },
        candidate: {
            bytes: 20n, count: 2, samples: [0, 1], blockGroups: after.groups,
        },
        delta: 10n,
    });
    expect(JSON.stringify([before, after])).toBe(original);
    const reversed = peakContributions(after, before);
    expect(reversed).toHaveLength(1);
    expect(reversed[0]).toMatchObject({ key: row.key, delta: -10n });
});

it('aggregates each side once when multiple callers reach the same allocation function', () => {
    const short = 'model.py:20 forward\nalloc.py:30 alloc';
    const before = sample(short, `eval.py:2 eval\n${short}`);
    const after = sample(`train.py:1 train\n${short}`);
    const rows = peakContributions(before, after);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ baseline: { bytes: 20n }, candidate: { bytes: 10n } });
    expect(rows.reduce((sum, row) => sum + row.delta, 0n)).toBe(-10n);
});

it('connects exact and extended matches without counting exact matches twice', () => {
    const short = 'alloc.py:30 alloc';
    const before = sample(short, `train.py:1 train\n${short}`, '');
    const after = sample(`train.py:1 train\n${short}`, `eval.py:2 eval\n${short}`, '');
    const rows = peakContributions(before, after);
    expect(rows).toHaveLength(2);
    const shared = rows.find(row => row.stack);
    expect(shared).toMatchObject({ baseline: { bytes: 20n, count: 2 }, candidate: { bytes: 20n, count: 2 }, delta: 0n });
    const { groups } = groupAllocationSites(rows, 30n, 30n);
    expect(groups.missingStack.baseline).toBe(10n);
    expect(groups.sharedSites.baseline).toBe(20n);
});

it('handles deep outer extensions without recursive traversal', () => {
    const short = 'model.py:20 alloc';
    const prefix = Array.from({ length: 3000 }, (_, index) => `frame.py:${index + 1} call`).join('\n');
    expect(peakContributions(sample(short), sample(`${prefix}\n${short}`))).toHaveLength(1);
});

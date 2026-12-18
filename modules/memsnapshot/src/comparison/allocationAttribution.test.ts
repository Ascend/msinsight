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
import { firstBlockCursor, loadBlockPage, matchesStackContribution, peakContributions, type StackSample } from './stackComparison';
import { allocationSiteLabels } from './allocationSiteLabels';

const sample = (...stacks: string[]): StackSample => ({
    eventId: 1,
    peakSliceIndex: 0,
    coverageComplete: true,
    allocatedBytes: String(stacks.length * 10),
    groups: stacks.map((stack, index) => ({ stack, bytes: '10', blockCount: 3, samples: [index], blockGroupIndex: index })),
});

it('compares shared dependency origins across different models without merging model-specific allocations', () => {
    const a = sample('/models/a.py:1 ModelA.forward\n/env/site-packages/torch/ops.py:20 matmul', '/models/a.py:2 ModelA.cache');
    const b = sample('/models/b.py:1 ModelB.forward\n/env/site-packages/torch/ops.py:20 matmul', '/models/b.py:2 ModelB.cache');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(3);
    expect(rows.filter(row => row.baseline && row.candidate)).toHaveLength(1);
    expect(rows.find(row => row.baseline && row.candidate)?.baseline?.bytes).toBe(10n);
});

it('compares a qualified function across source edits and aggregates its allocation lines', () => {
    const a = sample('model.py:10 Model.forward', 'model.py:20 Model.forward');
    const b = sample('model.py:100 Model.forward');
    const [row] = peakContributions(a, b);
    expect(peakContributions(a, b)).toHaveLength(1);
    expect(row).toMatchObject({ baseline: { bytes: 20n, count: 6 }, candidate: { bytes: 10n, count: 3 }, delta: -10n });
});

it('uses a stable caller to align an unqualified function whose line moved', () => {
    const a = sample('train.py:1 step\nmodel.py:10 forward');
    const b = sample('wrapper.py:2 entry\ntrain.py:30 step\nmodel.py:100 forward');
    expect(peakContributions(a, b)).toHaveLength(1);
});

it('does not guess that unqualified functions with shifted lines and no caller evidence are identical', () => {
    expect(peakContributions(sample('model.py:10 forward'), sample('model.py:100 forward'))).toHaveLength(2);
});

it('normalizes recognized installation roots when comparing dependency upgrades', () => {
    const a = sample('/env1/lib/python3.10/site-packages/pkg/ops.py:10 Tensor.allocate');
    const b = sample('C:\\env2\\Lib\\site-packages\\pkg\\ops.py:200 Tensor.allocate');
    expect(peakContributions(a, b)).toHaveLength(1);
});

it('supports dist-packages without equating different packages or arbitrary source roots', () => {
    const a = sample('/old/dist-packages/pkg/ops.py:10 allocate', '/repo1/model.py:10 forward');
    const b = sample('/new/site-packages/pkg/ops.py:10 allocate', '/repo2/model.py:10 forward', '/new/site-packages/other/ops.py:10 allocate');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(4);
    expect(rows.filter(row => row.baseline && row.candidate)).toHaveLength(1);
});

it('does not combine multiple installations observed within one snapshot', () => {
    const a = sample('/env1/site-packages/pkg/ops.py:10 Tensor.allocate', '/env2/site-packages/pkg/ops.py:10 Tensor.allocate');
    const b = sample('/env3/site-packages/pkg/ops.py:10 Tensor.allocate');
    expect(peakContributions(a, b)).toHaveLength(3);
});

it('skips a known PyTorch decorator but not a business function with the same name', () => {
    const a = sample('model.py:10 Model.forward');
    const b = sample('model.py:30 Model.forward\n/env/site-packages/torch/utils/_contextlib.py:100 decorate_context');
    expect(peakContributions(a, b)).toHaveLength(1);
    expect(peakContributions(a, sample('model.py:10 Model.forward\napp/_contextlib.py:100 decorate_context'))).toHaveLength(2);
});

it.each([
    '/env/site-packages/torch_npu/contrib/transfer_to_npu.py',
    '/env/dist-packages/torch_npu/contrib/transfer_to_npu.py',
    'C:\\env\\Lib\\site-packages\\torch_npu\\contrib\\transfer_to_npu.py',
])('keeps NPU-decorated allocation origins and titles consistent for %s', path => {
    const stacks = ['Model.forward', 'Model.cache'].map(name => `model.py:10 ${name}`);
    const wrapped = stacks.map(stack => `${stack}\n${path}:182 decorated`);
    const rows = peakContributions(sample(...stacks), sample(...wrapped));
    expect(rows).toHaveLength(2);
    const labels = allocationSiteLabels(rows);
    for (const row of rows) {
        expect(row).toMatchObject({ baseline: { bytes: 10n, count: 3 }, candidate: { bytes: 10n, count: 3 }, delta: 0n });
        expect(labels.get(row.key)?.title).toMatch(/^Model\.(forward|cache) · model\.py:10$/);
        expect(row.candidate?.blockGroups).toHaveLength(1);
    }
});

it.each([
    '/app/transfer_to_npu.py:182 decorated',
    '/env/site-packages/other/contrib/transfer_to_npu.py:182 decorated',
    '/env/site-packages/torch_npu/contrib/transfer_to_npu.py:182 allocate',
])('does not skip unrelated NPU-like allocation frames: %s', frame => {
    const rows = peakContributions(sample('model.py:10 Model.forward'), sample(`model.py:10 Model.forward\n${frame}`));
    expect(rows).toHaveLength(2);
    const candidate = rows.find(row => row.candidate);
    expect(candidate).toBeDefined();
    expect(allocationSiteLabels(rows).get(candidate?.key ?? '')?.title).toContain(frame.endsWith('allocate') ? 'allocate' : 'decorated');
});

it.each(['_call_impl', 'Module._wrapped_call_impl'])('skips the known module wrapper %s during attribution', name => {
    const a = sample('model.py:10 Model.forward');
    const b = sample(`model.py:30 Model.forward\nC:\\env\\Lib\\site-packages\\torch\\nn\\modules\\module.py:100 ${name}`);
    expect(peakContributions(a, b)).toHaveLength(1);
});

it('does not use native-only, wrapper-only or anonymous stacks as a generic shared allocation origin', () => {
    const a = sample('a.py:1 caller\nmodel.py:10 <lambda>', 'lib.so:0 malloc', '/one/site-packages/torch/utils/_contextlib.py:10 decorate_context');
    const b = sample('b.py:1 caller\nmodel.py:10 <lambda>', 'lib.so:0 realloc', '/two/site-packages/torch/utils/_contextlib.py:10 decorate_context');
    expect(peakContributions(a, b)).toHaveLength(6);
});

it.each(['Model.<lambda>', 'Model.<listcomp>'])('does not mistake %s for an identified qualified function', name => {
    const a = sample(`caller.py:1 run\nmodel.py:10 ${name}`);
    const b = sample(`caller.py:1 run\nmodel.py:20 ${name}`);
    expect(peakContributions(a, b)).toHaveLength(2);
});

it('does not attribute an unresolved inner Python location to its known outer caller', () => {
    const a = sample('model.py:10 Model.forward\nunknown.py:-1 allocate');
    const b = sample('model.py:20 Model.forward\nunknown.py:-1 allocate');
    expect(peakContributions(a, b)).toHaveLength(2);
});

it('disambiguates same-named functions with unique caller evidence', () => {
    const a = sample('caller.py:1 Alpha.run\nmodel.py:10 forward', 'caller.py:2 Beta.run\nmodel.py:20 forward');
    const b = sample('caller.py:30 Alpha.run\nmodel.py:100 forward', 'caller.py:40 Beta.run\nmodel.py:200 forward');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.baseline?.bytes === 10n && row.candidate?.bytes === 10n)).toBe(true);
});

it('retains ambiguous same-named functions when their caller evidence is also ambiguous', () => {
    const a = sample('caller.py:1 run\nmodel.py:10 forward', 'caller.py:1 run\nmodel.py:20 forward');
    const b = sample('caller.py:1 run\nmodel.py:100 forward', 'caller.py:1 run\nmodel.py:200 forward');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(4);
    expect(rows.every(row => !row.baseline || !row.candidate)).toBe(true);
});

it('does not use an ambiguous unqualified caller to justify a shifted allocation line', () => {
    const a = sample('caller.py:1 run\nmodel.py:10 forward', 'caller.py:2 run\nmodel.py:10 forward');
    const b = sample('caller.py:30 run\nmodel.py:100 forward');
    expect(peakContributions(a, b)).toHaveLength(3);
});

it('does not use multiple caller installations as a stable function identity', () => {
    const a = sample('/env1/site-packages/pkg/caller.py:1 run\nmodel.py:10 forward',
        '/env2/site-packages/pkg/caller.py:1 run\nmodel.py:10 forward');
    const b = sample('/env3/site-packages/pkg/caller.py:30 run\nmodel.py:100 forward');
    expect(peakContributions(a, b)).toHaveLength(3);
});

it.each(['opaque.py:1 <lambda>', 'opaque.py:-1 invoke', 'model.py:1 forward'])(
    'does not invent outer caller evidence by skipping %s', caller => {
        const a = sample(`entry.py:1 run\n${caller}\nmodel.py:10 forward`);
        const b = sample(`entry.py:1 run\n${caller}\nmodel.py:100 forward`);
        expect(peakContributions(a, b)).toHaveLength(2);
    });

it('retains block pages, per-side totals, symmetry and raw input after function aggregation', () => {
    const a = sample('a.py:1 run\nmodel.py:10 Model.forward', 'b.py:2 run\nmodel.py:20 Model.forward', '');
    const b = sample('c.py:3 run\nmodel.py:30 Model.forward', 'model.py:100 Other.forward', '');
    const original = JSON.stringify([a, b]);
    const rows = peakContributions(a, b);
    expect(rows.reduce((sum, row) => sum + (row.baseline?.bytes ?? 0n), 0n)).toBe(30n);
    expect(rows.reduce((sum, row) => sum + (row.candidate?.bytes ?? 0n), 0n)).toBe(30n);
    const shared = rows.find(row => row.key.startsWith('function:') && row.baseline && row.candidate);
    expect(shared?.baseline?.blockGroups).toEqual(a.groups.slice(0, 2));
    if (!shared?.baseline) throw new Error('Expected a shared function group');
    expect(firstBlockCursor(shared.baseline)).toEqual({ group: 0, offset: 1 });
    expect(firstBlockCursor(shared.baseline, 1)).toEqual({ group: 1, offset: 1 });
    const reverse = new Map(peakContributions(b, a).map(row => [row.key, row.delta]));
    expect(rows.every(row => reverse.get(row.key) === -row.delta)).toBe(true);
    expect(JSON.stringify([a, b])).toBe(original);
});

it('searches every original call path on both sides after function aggregation', () => {
    const a = sample('a-first.py:1 entry\nmodel.py:10 Model.forward', 'z-second.py:2 entry\nmodel.py:20 Model.forward');
    const b = sample('candidate.py:3 entry\nmodel.py:30 Model.forward');
    const [row] = peakContributions(a, b);
    expect(row.stack).not.toContain('z-second.py');
    expect(row.stack).not.toContain('candidate.py');
    expect(matchesStackContribution(row, 'Z-SECOND.PY')).toBe(true);
    expect(matchesStackContribution(row, 'candidate.py')).toBe(true);
    expect(matchesStackContribution(row, 'model.py:20')).toBe(true);
    expect(matchesStackContribution(row, 'not-in-any-stack')).toBe(false);
    expect(matchesStackContribution(row, '  ')).toBe(true);
    expect(row.baseline?.stackTexts).toEqual(a.groups.map(group => group.stack));
    expect(row.candidate?.stackTexts).toEqual(b.groups.map(group => group.stack));
});

it('keeps exact matches and conserved totals when caller evidence is ambiguous', () => {
    const common = 'caller.py:1 run\nmodel.py:10 forward';
    const a = sample(common, 'caller.py:2 run\nmodel.py:20 forward');
    const b = sample(common, 'other.py:3 Different.run\nmodel.py:200 forward');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(3);
    expect(rows.filter(row => row.baseline && row.candidate)).toHaveLength(1);
    expect(rows.reduce((sum, row) => sum + (row.baseline?.bytes ?? 0n), 0n)).toBe(20n);
    expect(rows.reduce((sum, row) => sum + (row.candidate?.bytes ?? 0n), 0n)).toBe(20n);
});

it('allows qualified callers with several observed call sites to remain useful evidence', () => {
    const a = sample('caller.py:1 Model.step\nmodel.py:10 forward', 'caller.py:2 Model.step\nmodel.py:10 forward');
    const b = sample('caller.py:30 Model.step\nmodel.py:100 forward');
    expect(peakContributions(a, b)).toHaveLength(1);
});

it('paginates through all original block groups of an aggregated function', async () => {
    const a = sample('a.py:1 entry\nmodel.py:10 Model.forward', 'b.py:2 entry\nmodel.py:20 Model.forward');
    const [row] = peakContributions(a, sample('model.py:30 Model.forward'));
    if (!row.baseline) throw new Error('Expected baseline allocation data');
    const source = { path: '/snapshot', revision: 'v1', devices: {} };
    const original = window.request;
    const request = jest.fn().mockResolvedValueOnce({ blockIds: [2, 3], blockTotal: 3 })
        .mockResolvedValueOnce({ blockIds: [4, 5], blockTotal: 3 });
    window.request = request;
    try {
        const cursor = firstBlockCursor(row.baseline);
        if (!cursor) throw new Error('Expected a partial block group');
        const first = await loadBlockPage(row.baseline, source, '0', 1, 0, true, cursor);
        if (!first.next) throw new Error('Expected another raw stack block group');
        const second = await loadBlockPage(row.baseline, source, '0', 1, 0, true, first.next);
        expect(second.next).toBeUndefined();
        expect([...row.baseline.samples, ...first.ids, ...second.ids]).toEqual([0, 1, 2, 3, 4, 5]);
        expect(request.mock.calls.map(([arg]) => [arg.params.blockGroupIndex, arg.params.blockOffset])).toEqual([[0, 1], [1, 1]]);
    } finally {
        window.request = original;
    }
});

it.each([false, true])('does not split one ambiguous function identity across several counterparts (swap=%s)', swap => {
    const one = sample('caller.py:1 Alpha.run\nmodel.py:10 forward', 'caller.py:2 Beta.run\nmodel.py:10 forward');
    const many = sample('caller.py:30 Alpha.run\nmodel.py:100 forward', 'caller.py:40 Beta.run\nmodel.py:200 forward');
    const rows = peakContributions(swap ? many : one, swap ? one : many);
    expect(rows).toHaveLength(4);
    expect(rows.every(row => !row.baseline || !row.candidate)).toBe(true);
});

it('does not let contextual inference contradict an exact stack match', () => {
    const exact = 'caller.py:1 Alpha.run\nmodel.py:10 forward';
    const a = sample(exact, 'caller.py:2 Beta.run\nmodel.py:10 forward');
    const b = sample(exact, 'caller.py:30 Beta.run\nmodel.py:100 forward');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(3);
    expect(rows.filter(row => row.baseline && row.candidate)).toHaveLength(1);
    expect(rows.find(row => row.baseline && row.candidate)).toMatchObject({ baseline: { bytes: 10n }, candidate: { bytes: 10n } });
});

it('groups multiple contexts only when they support the same unique function mapping', () => {
    const a = sample('caller.py:1 Alpha.run\nmodel.py:10 forward', 'caller.py:2 Beta.run\nmodel.py:10 forward',
        'caller.py:3 Other.run\nmodel.py:20 forward');
    const b = sample('caller.py:30 Alpha.run\nmodel.py:100 forward', 'caller.py:40 Beta.run\nmodel.py:100 forward',
        'caller.py:50 Other.run\nmodel.py:200 forward');
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.baseline?.bytes ?? 0n).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)).toEqual([10n, 20n]);
    expect(rows.every(row => row.baseline?.bytes === row.candidate?.bytes)).toBe(true);
});

it('does not normalize paths that escape the recognized installation root', () => {
    const a = sample('/one/site-packages/../app/model.py:10 Model.forward');
    const b = sample('/two/site-packages/../app/model.py:100 Model.forward');
    expect(peakContributions(a, b)).toHaveLength(2);
});

it('keeps aggregation invariant under input reordering and side swaps with large byte totals', () => {
    const a = sample('a.py:1 entry\nmodel.py:10 Main.forward', 'b.py:2 entry\nmodel.py:20 Main.forward',
        'caller.py:1 Alpha.run\nother.py:10 forward', 'caller.py:2 Beta.run\nother.py:10 forward',
        '/old/site-packages/pkg/ops.py:30 Tensor.allocate', 'lib.so:0 alloc', '');
    const b = sample('c.py:3 entry\nmodel.py:100 Main.forward',
        'caller.py:30 Alpha.run\nother.py:100 forward', 'caller.py:40 Beta.run\nother.py:200 forward',
        '/new/site-packages/pkg/ops.py:300 Tensor.allocate', 'lib.so:0 alloc', '');
    for (const input of [a, b]) {
        input.groups.forEach((group, index) => {
            group.bytes = (2n ** 60n + BigInt(index)).toString();
            Object.freeze(group.samples);
            Object.freeze(group);
        });
        input.allocatedBytes = input.groups.reduce((sum, group) => sum + BigInt(group.bytes), 0n).toString();
        Object.freeze(input.groups);
        Object.freeze(input);
    }
    const signature = (left: StackSample, right: StackSample): unknown[] => {
        const rows = peakContributions(left, right);
        expect(rows.reduce((sum, row) => sum + (row.baseline?.bytes ?? 0n), 0n)).toBe(BigInt(left.allocatedBytes));
        expect(rows.reduce((sum, row) => sum + (row.candidate?.bytes ?? 0n), 0n)).toBe(BigInt(right.allocatedBytes));
        expect(rows.reduce((sum, row) => sum + row.delta, 0n)).toBe(BigInt(right.allocatedBytes) - BigInt(left.allocatedBytes));
        return rows.map(row => ({ key: row.key, before: row.baseline?.bytes, after: row.candidate?.bytes, delta: row.delta }));
    };
    const expected = signature(a, b);
    const reorder = (input: StackSample, offset: number): StackSample => ({
        ...input, groups: [...input.groups.slice(offset), ...input.groups.slice(0, offset)].reverse(),
    });
    for (let offset = 0; offset < a.groups.length; offset++) {
        expect(signature(reorder(a, offset), reorder(b, offset % b.groups.length))).toEqual(expected);
    }
    const reversed = new Map(peakContributions(b, a).map(row => [row.key, row]));
    for (const row of peakContributions(a, b)) {
        expect(reversed.get(row.key)).toMatchObject({ delta: -row.delta });
        expect(reversed.get(row.key)?.baseline?.bytes).toBe(row.candidate?.bytes);
        expect(reversed.get(row.key)?.candidate?.bytes).toBe(row.baseline?.bytes);
    }
});

it('checks every 3-by-3 caller mapping against an independent uniqueness oracle', () => {
    for (let mask = 0; mask < 512; mask++) {
        const edges: Array<{ before: number; after: number }> = [];
        const stacksA: string[] = [];
        const stacksB: string[] = [];
        for (let edge = 0; edge < 9; edge++) {
            if (!(mask & (1 << edge))) continue;
            const before = Math.floor(edge / 3);
            const after = edge % 3;
            edges.push({ before, after });
            for (let path = 0; path < 2; path++) {
                const caller = `caller.py:1 Caller${edge}_${path}.run`;
                stacksA.push(`${caller}\nmodel.py:${10 + before} forward`);
                stacksB.push(`${caller}\nmodel.py:${100 + after} forward`);
            }
        }
        const anchored = (mask & 1) !== 0;
        if (anchored) {
            const exact = 'caller.py:2 Exact.run\nmodel.py:10 forward';
            stacksA.push(exact);
            stacksB.push(exact);
        }
        const a = sample(...stacksA);
        const b = sample(...stacksB);
        for (const [side, input] of [a, b].entries()) {
            input.groups.forEach((group, index) => { group.bytes = String((index + 1) * (side + 2)); });
            input.allocatedBytes = input.groups.reduce((sum, group) => sum + BigInt(group.bytes), 0n).toString();
        }
        // Count distinct counterpart locations, independently of attribution
        // keys or implementation helpers. The exact anchor adds a fourth B node.
        const degreeA = [0, 1, 2].map(node => edges.filter(edge => edge.before === node).length + (anchored && node === 0 ? 1 : 0));
        const degreeB = [0, 1, 2].map(node => edges.filter(edge => edge.after === node).length);
        const unique = edges.filter(edge => degreeA[edge.before] === 1 && degreeB[edge.after] === 1).length;
        const rows = peakContributions(a, b);
        expect({ mask, shared: rows.filter(row => row.baseline && row.candidate).length })
            .toEqual({ mask, shared: unique + Number(anchored) });
        expect({ mask, total: rows.length }).toEqual({ mask, total: unique + (edges.length - unique) * 4 + Number(anchored) });
        expect(rows.reduce((sum, row) => sum + (row.baseline?.bytes ?? 0n), 0n)).toBe(BigInt(a.allocatedBytes));
        expect(rows.reduce((sum, row) => sum + (row.candidate?.bytes ?? 0n), 0n)).toBe(BigInt(b.allocatedBytes));
        expect(rows.reduce((sum, row) => sum + (row.baseline?.count ?? 0), 0)).toBe(a.groups.length * 3);
        expect(rows.reduce((sum, row) => sum + (row.candidate?.count ?? 0), 0)).toBe(b.groups.length * 3);
        if (mask % 17 === 0) {
            const reverse = new Map(peakContributions(b, a).map(row => [row.key, row]));
            expect(rows.every(row => reverse.get(row.key)?.delta === -row.delta)).toBe(true);
        }
    }
});

it('retains all raw paths and block cursors in a large function bucket', () => {
    const count = 2048;
    const a = sample(...Array.from({ length: count }, (_, index) => `caller_${index}.py:1 run\nmodel.py:${index + 1} Model.forward`));
    const b = sample(...Array.from({ length: count / 2 }, (_, index) => `other_${index}.py:1 run\nmodel.py:${index + 10000} Model.forward`));
    const rows = peakContributions(a, b);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
        baseline: { bytes: BigInt(count * 10), count: count * 3 },
        candidate: { bytes: BigInt(count * 5), count: count / 2 * 3 },
        delta: -BigInt(count * 5),
    });
    if (!row.baseline) throw new Error('Expected baseline block sources');
    expect(row.baseline.blockGroups).toHaveLength(count);
    expect(row.baseline.blockGroups.every((group, index) => group === a.groups[index])).toBe(true);
    expect(row.baseline.stackTexts).toHaveLength(count);
    expect(row.baseline.samples).toEqual(Array.from({ length: count }, (_, index) => index));
    expect(firstBlockCursor(row.baseline, count - 1)).toEqual({ group: count - 1, offset: 1 });
    expect(matchesStackContribution(row, `caller_${count - 1}.py`)).toBe(true);
});

it('does not change existing attributions when an independent module is added', () => {
    const a = sample('caller.py:1 Model.run\nmodel.py:10 forward');
    const b = sample('caller.py:20 Model.run\nmodel.py:100 forward');
    const expected = peakContributions(a, b);
    const unrelated = sample('other.py:1 entry\nunrelated.py:2 Other.allocate').groups;
    const expanded = peakContributions({ ...a, groups: [...a.groups, ...unrelated], allocatedBytes: '20' }, b);
    expect(expanded.filter(row => expected.some(item => item.key === row.key))).toEqual(expected);
});

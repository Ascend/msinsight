import { groupAllocationSites, firstBlockCursor, loadBlockPage, percentOf, stackShare, queryStackPages, peakErrorDetails, peakContributions, mosaicPeakDifference, type StackGroup, type StackSample } from './stackComparison';

const group = (stack: string, bytes: string, id: number): StackGroup => ({
    stack, bytes, blockCount: 1, samples: [id],
});

const sample = (groups: StackGroup[]): StackSample => ({
    eventId: 10,
    peakSliceIndex: 0,
    allocatedBytes: groups.reduce((sum, item) => sum + BigInt(item.bytes), 0n).toString(),
    coverageComplete: true,
    groups,
});

it('matches full stacks by ordered paths, line numbers and symbols', () => {
    const baseline = sample([
        group('/app/train.py:10 step\n/app/net.py:4 alloc', '100', 1),
        group('/app/train.py:8 init', '20', 2),
    ]);
    const candidate = sample([
        group('/app/train.py:10 step\n/app/net.py:4 alloc', '160', 3),
        group('/new/train.py:10 run\n/app/net.py:4 after', '5', 5),
        group('/app/net.py:4 after\n/app/train.py:10 run', '10', 4),
    ]);
    expect(mosaicPeakDifference(baseline, candidate).map(row => row.bytes)).toEqual([10n, 5n]);
    expect(mosaicPeakDifference(candidate, candidate)).toEqual([]);
});

it('sums bytes and blocks for equal normalized keys and preserves sample IDs', () => {
    const candidate = sample([
        group('net.py:20 alloc', '9007199254740992', 1),
        group('net.py:20  alloc', '1', 2),
        group('net.py:21 after', '2', 3),
    ]);
    expect(mosaicPeakDifference(sample([]), candidate)).toMatchObject([
        { bytes: 9007199254740993n, count: 2, samples: [1, 2] },
        { bytes: 2n, count: 1, samples: [3] },
    ]);
});

it('keeps file, line and frame boundaries when matching allocation sites', () => {
    const a = sample([group('generated1:23 alloc', '64', 1), group('ab\nc', '8', 2)]);
    const b = sample([group('generated12:3 alloc', '64', 3), group('a\nbc', '8', 4)]);
    expect(peakContributions(a, b)).toHaveLength(4);
    expect(peakContributions(a, b).every(row => !row.baseline || !row.candidate)).toBe(true);
});

it('withholds exclusive stacks when either peak is incomplete', () => {
    const complete = sample([group('net.py:20 forward', '100', 1)]);
    const incomplete = { ...sample([]), coverageComplete: false };
    expect(mosaicPeakDifference(incomplete, complete)).toEqual([]);
    expect(mosaicPeakDifference(sample([]), { ...complete, coverageComplete: false })).toEqual([]);
});

it('distinguishes native symbols in the same library when the source line is unknown', () => {
    const cat = 'libtorch_cpu.so:0 at::ops::cat(int, long)';
    const sum = 'libtorch_cpu.so:0 at::ops::sum(int)';
    const before = sample([group(cat, '8', 1), group(sum, '4', 2)]);
    const after = sample([group(sum, '6', 3)]);
    const { groups } = groupAllocationSites(peakContributions(before, after), 12n, 6n);
    expect(groups.onlyBaseline.rows.map(row => row.stack)).toEqual([cat]);
    expect(groups.sharedSites.rows.map(row => row.stack)).toEqual([sum]);
});
it('reconciles shared, removed and new stacks to the total peak change', () => {
    const a = sample([group('shared:1 op', '400', 1), group('removed:2 op', '100', 2)]);
    const b = sample([group('shared:1 op', '100', 3), group('new:3 op', '200', 4)]);
    const rows = peakContributions(a, b);
    expect(rows.map(row => row.delta)).toEqual([-300n, 200n, -100n]);
    expect(rows[0].baseline?.samples).toEqual([1]);
    expect(rows[0].candidate?.samples).toEqual([3]);
    expect(rows.reduce((sum, row) => sum + row.delta, 0n)).toBe(BigInt(b.allocatedBytes) - BigInt(a.allocatedBytes));
});

it('preserves the server code and message in peak query errors', () => {
    expect(peakErrorDetails({ code: -1, message: 'Could not resolve the peak event' })).toBe('[-1] Could not resolve the peak event');
    expect(peakErrorDetails(new Error('connection closed'))).toBe('connection closed');
    expect(peakErrorDetails('timeout')).toBe('timeout');
});

describe('peak stack pagination', () => {
    const source = { path: '/baseline', revision: 'version', devices: {} };
    const originalRequest = window.request;
    afterEach(() => { window.request = originalRequest; });

    it.each([undefined, { eventId: 10, sliceIndex: 0 }])('stops only the superseded reader after a shared page (%j)', async target => {
        const controller = new AbortController();
        const groups = [group('first', '4', 1), group('next', '6', 2)];
        const peak = sample(groups);
        const request = jest.fn().mockResolvedValueOnce({ ...peak, groups: groups.slice(0, 1), nextStackGroupOffset: 1 })
            .mockResolvedValueOnce({ ...peak, groups: groups.slice(1) });
        window.request = request;
        const stale = queryStackPages(source, '0', target, controller.signal);
        const active = queryStackPages(source, '0', target);
        controller.abort();
        await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
        expect((await active).groups).toEqual(groups);
        expect(request.mock.calls.map(([arg]) => arg.params.stackGroupOffset)).toEqual([0, 1]);
    });

    it.each([true, false])('locates all 17 blocks across merged raw stacks (peak=%s)', async mosaicPeak => {
        const ids = Array.from({ length: 17 }, (_, i) => i);
        const raw = [
            { stack: 'file.py:10 alloc', bytes: '120', blockCount: 12, samples: ids.slice(0, 5), blockGroupIndex: 3 },
            { stack: 'file.py:10  alloc', bytes: '50', blockCount: 5, samples: ids.slice(12) },
        ];
        const [site] = mosaicPeakDifference(sample([]), sample(raw));
        const request = jest.fn().mockResolvedValueOnce({ blockIds: ids.slice(5, 10), blockTotal: 12 })
            .mockResolvedValueOnce({ blockIds: ids.slice(10, 12), blockTotal: 12 });
        window.request = request;
        expect(request).not.toHaveBeenCalled();
        const cursor = firstBlockCursor(site);
        if (!cursor) throw new Error('Expected a remaining block page');
        const first = await loadBlockPage(site, source, '2', 90, 4, mosaicPeak, cursor);
        if (!first.next) throw new Error('Expected a second block page');
        const second = await loadBlockPage(site, source, '2', 90, 4, mosaicPeak, first.next);
        expect(second.next).toBeUndefined();
        expect([...site.samples, ...first.ids, ...second.ids].sort((a, b) => a - b)).toEqual(ids);
        expect(request.mock.calls.map(([arg]) => arg.params.blockOffset)).toEqual([5, 10]);
        expect(request.mock.calls[0][0].params).toMatchObject({
            deviceId: '2', sliceIndex: 4, eventId: 90, mosaicPeak, blockGroupIndex: 3, snapshotComparisonFile: source.path,
        });
    });

    it('collects all pages before comparing a peak', async () => {
        const groups = [group('first', '4', 1), group('second', '6', 2)];
        const peak = sample(groups);
        const request = jest.fn().mockResolvedValueOnce({ ...peak, groups: groups.slice(0, 1), nextStackGroupOffset: 1 })
            .mockResolvedValueOnce({ ...peak, groups: groups.slice(1) });
        window.request = request;
        const result = await queryStackPages(source, '0');
        expect(result.groups).toEqual(groups);
        expect(request.mock.calls.map(([arg]) => arg.params.stackGroupOffset)).toEqual([0, 1]);
    });

    it('retains the selected event and window through custom stack pages', async () => {
        const groups = [group('first', '4', 1), group('second', '6', 2)];
        const event = sample(groups);
        const request = jest.fn().mockResolvedValueOnce({ ...event, groups: groups.slice(0, 1), nextStackGroupOffset: 1 })
            .mockResolvedValueOnce({ ...event, groups: groups.slice(1) });
        window.request = request;
        expect((await queryStackPages(source, '0', { eventId: 10, sliceIndex: 3 })).groups).toEqual(groups);
        for (const [arg] of request.mock.calls) {
            expect(arg.params).toMatchObject({ eventId: 10, sliceIndex: 3, mosaicPeak: false });
        }
    });

    it('reassembles a long UTF-8 stack without double-counting its metrics', async () => {
        const tail = group('end', '10', 7);
        const peak = sample([tail]);
        const request = jest.fn().mockResolvedValueOnce({
            ...peak, groups: [], stackFragment: '调用', nextStackGroupOffset: 0, nextStackTextOffset: 6,
        }).mockResolvedValueOnce({ ...peak, groups: [tail] });
        window.request = request;
        expect((await queryStackPages(source, '0')).groups).toEqual([{ ...tail, stack: '调用end' }]);
        expect(request.mock.calls[1][0].params.stackTextOffset).toBe(6);
    });

    it('rejects a partial or inconsistent result', async () => {
        const peak = sample([group('first', '4', 1)]);
        window.request = jest.fn().mockResolvedValueOnce({ ...peak, nextStackGroupOffset: 1 })
            .mockResolvedValueOnce({ ...peak, eventId: 12 });
        await expect(queryStackPages(source, '0')).rejects.toThrow('changed');
    });
});

it('separates unknown bytes and ranks shared increases before decreases', () => {
    const a = sample([group('s:1 grow', '4', 1), group('s:2 shrink', '75', 2), group('', '21', 3)]);
    const b = sample([group('s:1 grow', '10', 1), group('s:2 shrink', '65', 2), group('', '25', 3)]);
    const { groups, initial } = groupAllocationSites(peakContributions(a, b), 100n, 100n);
    expect(initial).toBe('sharedSites');
    expect(groups.sharedSites.rows.map(row => row.delta)).toEqual([6n, -10n]);
    expect(groups.sharedSites.baseline).toBe(79n);
    expect(groups.sharedSites.candidate).toBe(75n);
    expect(groups.missingStack.baseline).toBe(21n);
});

it('selects the largest candidate-only site when both overlaps are negligible', () => {
    const a = sample([group('same', '1', 1), group('old', '99', 2)]);
    const b = sample([group('same', '1', 3), group('small', '40', 4), group('large', '60', 5)]);
    const { groups, initial } = groupAllocationSites(peakContributions(a, b), 100n, 101n);
    expect(initial).toBe('onlyCandidate');
    expect(groups[initial].rows[0].stack).toBe('large');
    expect(percentOf(1n, 0n)).toBe('—');
    expect(percentOf(-10000000000000000000n, 30000000000000000000n)).toBe('−33.3%');
});

it('accounts for missing stack bytes on each side of disjoint snapshots', () => {
    const a = sample([group('a:1 alloc', '695', 1), group('', '305', 2)]);
    const b = sample([group('b:1 alloc', '82', 3), group('', '18', 4)]);
    const { groups } = groupAllocationSites(peakContributions(a, b), 1000n, 100n);
    expect([groups.onlyBaseline, groups.sharedSites, groups.missingStack].map(g => stackShare(g.baseline, 1000n)))
        .toEqual(['69.5%', '0%', '30.5%']);
    expect([groups.onlyCandidate, groups.sharedSites, groups.missingStack].map(g => stackShare(g.candidate, 100n)))
        .toEqual(['82%', '0%', '18%']);
});

it('keeps tiny stack shares distinct from exact zero and full coverage', () => {
    const total = 2n ** 60n;
    expect([0n, 1n, total - 1n, total].map(value => stackShare(value, total)))
        .toEqual(['0%', '<0.1%', '>99.9%', '100%']);
    expect(stackShare(0n, 0n)).toBe('—');
});

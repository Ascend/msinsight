import type { ComparisonSource } from './queries';
import { allocationAttributionKeys } from './allocationAttribution';

export interface StackGroup {
    stack: string;
    bytes: string;
    blockCount: number;
    samples: number[];
    blockGroupIndex?: number;
}

export interface StackSample {
    eventId: number;
    peakSliceIndex: number;
    allocatedBytes: string;
    coverageComplete: boolean;
    groups: StackGroup[];
}

export interface PeakStack {
    key: string;
    bytes: bigint;
    count: number;
    stack: string;
    samples: number[];
    blockGroups: StackGroup[];
    stackTexts?: string[];
}

export function peakErrorDetails(reason: unknown): string {
    if (typeof reason === 'string') return reason;
    if (reason instanceof Error) return reason.message;
    if (reason && typeof reason === 'object') {
        const { code, message } = reason as { code?: unknown; message?: unknown };
        const text = typeof message === 'string' ? message : '';
        if (typeof code === 'number' || typeof code === 'string') return `[${code}] ${text}`.trim();
        if (text) return text;
        try { return JSON.stringify(reason); } catch { return 'Unknown error'; }
    }
    return 'Unknown error';
}

interface PeakPage extends StackSample {
    nextStackGroupOffset?: number;
    nextStackTextOffset?: number;
    stackFragment?: string;
}

interface EventTarget { eventId: number; sliceIndex: number }

const fetchPeakPage = async (source: ComparisonSource, deviceId: string, stackGroupOffset: number,
    stackTextOffset: number, target?: EventTarget): Promise<PeakPage> => {
    const sample: PeakPage = await window.request({
        command: 'Memory/snapshot/state',
        params: {
            groupByStack: true,
            mosaicPeak: !target,
            stackGroupOffset,
            stackTextOffset,
            ...(target ?? { eventId: 0 }),
            deviceId,
            snapshotComparisonFile: source.path,
            snapshotComparisonRevision: source.revision,
        },
    });
    if (target && sample.eventId !== target.eventId) throw new Error('Invalid event comparison response');
    if (!Number.isSafeInteger(sample.eventId) || (!target && !Number.isInteger(sample.peakSliceIndex)) ||
        !Array.isArray(sample.groups) || !/^\d+$/.test(sample.allocatedBytes)) {
        throw new Error('The backend does not support Mosaic peak comparison');
    }
    return target ? { ...sample, peakSliceIndex: target.sliceIndex } : sample;
};

// Consumers share only the in-flight page so each view can stop its own pagination.
const pendingPages = new Map<string, Promise<PeakPage>>();
export const queryStackPages = async (source: ComparisonSource, deviceId: string, target?: EventTarget,
    signal?: AbortSignal): Promise<StackSample> => {
    const readPage = (groupOffset: number, textOffset: number): Promise<PeakPage> => {
        if (signal?.aborted) throw new DOMException('Stack query cancelled', 'AbortError');
        const key = JSON.stringify([source.path, source.revision, deviceId, target?.sliceIndex, target?.eventId, groupOffset, textOffset]);
        const pending = pendingPages.get(key);
        if (pending) return pending;
        const page = fetchPeakPage(source, deviceId, groupOffset, textOffset, target).finally(() => pendingPages.delete(key));
        pendingPages.set(key, page);
        return page;
    };
    const first = await readPage(0, 0);
    const groups: StackGroup[] = [];
    const fragments: string[] = [];
    let page = first;
    let textOffset = 0;
    for (;;) {
        if (page.eventId !== first.eventId || page.peakSliceIndex !== first.peakSliceIndex ||
            page.allocatedBytes !== first.allocatedBytes || page.coverageComplete !== first.coverageComplete) {
            throw new Error('Peak stack result changed while loading pages');
        }
        if (page.stackFragment) {
            const nextText = page.nextStackTextOffset;
            if (nextText === undefined || !Number.isSafeInteger(nextText) || nextText <= textOffset ||
                page.groups.length || page.nextStackGroupOffset === undefined) throw new Error('Invalid peak stack fragment');
            fragments.push(page.stackFragment);
            textOffset = nextText;
        } else {
            if (!page.groups.length && (fragments.length || page !== first || page.nextStackGroupOffset !== undefined)) {
                throw new Error('Empty peak stack continuation');
            }
            for (const group of page.groups) {
                if (fragments.length) {
                    fragments.push(group.stack);
                    groups.push({ ...group, stack: fragments.join('') });
                    fragments.length = 0;
                } else {
                    groups.push(group);
                }
            }
            textOffset = 0;
        }
        const next = page.nextStackGroupOffset;
        if (next === undefined) break;
        if (next !== groups.length) throw new Error('Invalid peak stack page offset');
        page = await readPage(next, textOffset);
    }
    const { eventId, peakSliceIndex, allocatedBytes, coverageComplete } = first;
    return { eventId, peakSliceIndex, allocatedBytes, coverageComplete, groups };
};

// Display frames are root-first. Keep path, line AND symbol: neither a common
// basename nor a shared source line proves that two allocation sites are equal.
const stackKey = (stack: string): string => {
    const frames = stack.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
        const match = /^(.*?):(-?\d+)\s+(.+)$/.exec(line);
        return match ? [match[1].replace(/\\/g, '/'), match[2], match[3]] : [line];
    });
    if (!frames.length) return '';
    return JSON.stringify(frames);
};

const groupPeak = (sample: StackSample): Map<string, PeakStack> => {
    const rows = new Map<string, PeakStack>();
    for (const group of sample.groups) {
        const key = stackKey(group.stack);
        const row = rows.get(key) ?? { key, stack: key ? group.stack : '', bytes: 0n, count: 0, samples: [], blockGroups: [], stackTexts: [] };
        row.bytes += BigInt(group.bytes);
        row.count += group.blockCount;
        for (const id of group.samples) row.samples.push(id);
        if (group.blockGroupIndex !== undefined) row.blockGroups.push(group);
        row.stackTexts?.push(group.stack);
        rows.set(key, row);
    }
    return rows;
};

export interface BlockCursor { group: number; offset: number }

export const firstBlockCursor = (site: PeakStack, start = 0): BlockCursor | undefined => {
    for (let group = start; group < site.blockGroups.length; group++) {
        const { samples, blockCount } = site.blockGroups[group];
        if (samples.length < blockCount) return { group, offset: samples.length };
    }
    return undefined;
};

export async function loadBlockPage(site: PeakStack, source: ComparisonSource, deviceId: string,
    eventId: number, sliceIndex: number, mosaicPeak: boolean, cursor: BlockCursor):
    Promise<{ ids: number[]; next?: BlockCursor }> {
    const group = site.blockGroups[cursor.group];
    const page: { blockIds: number[]; blockTotal: number } = await window.request({
        command: 'Memory/snapshot/state',
        params: {
            snapshotComparisonFile: source.path,
            snapshotComparisonRevision: source.revision,
            groupByStack: true,
            mosaicPeak,
            deviceId,
            eventId,
            sliceIndex,
            blockGroupIndex: group.blockGroupIndex,
            blockOffset: cursor.offset,
        },
    });
    if (!Array.isArray(page.blockIds) || !page.blockIds.length || !page.blockIds.every(Number.isSafeInteger) ||
        !Number.isSafeInteger(page.blockTotal) || page.blockTotal > group.blockCount ||
        cursor.offset + page.blockIds.length > page.blockTotal) throw new Error('Invalid live block page');
    const offset = cursor.offset + page.blockIds.length;
    const next = offset < page.blockTotal ? { group: cursor.group, offset } : firstBlockCursor(site, cursor.group + 1);
    return { ids: page.blockIds, next };
}

export interface PeakContribution {
    key: string;
    stack: string;
    baseline?: PeakStack;
    candidate?: PeakStack;
    delta: bigint;
    magnitude: bigint;
}

// A function bucket may contain different call paths from either snapshot.
// Keep the existing search behavior for every original stack, not only the
// representative stack displayed in the row. Text is referenced, not copied.
export const matchesStackContribution = (row: PeakContribution, search: string): boolean => {
    const query = search.trim().toLowerCase();
    if (!query || row.stack.toLowerCase().includes(query)) return true;
    return [row.baseline, row.candidate].some(site =>
        (site?.stackTexts ?? (site ? [site.stack] : [])).some(stack => stack.toLowerCase().includes(query)));
};

// Each original stack belongs to exactly one attribution bucket. Merge only
// the local PeakStack accumulators; raw API groups and their block cursors stay intact.
const alignStacks = (before: Map<string, PeakStack>, after: Map<string, PeakStack>): PeakContribution[] => {
    const entries = [...new Set([...before.keys(), ...after.keys()])].map(key => ({
        key, baseline: before.get(key), candidate: after.get(key),
    }));
    const keys = allocationAttributionKeys(entries.map(entry => ({
        key: entry.key, baseline: entry.baseline !== undefined, candidate: entry.candidate !== undefined,
    })));
    const merged = new Map<string, { representative: typeof entries[number]; baseline?: PeakStack; candidate?: PeakStack }>();
    const append = (target: PeakStack | undefined, source: PeakStack | undefined): PeakStack | undefined => {
        if (!target) return source;
        if (!source) return target;
        target.bytes += source.bytes;
        target.count += source.count;
        for (const id of source.samples) target.samples.push(id);
        for (const group of source.blockGroups) target.blockGroups.push(group);
        if (target.stackTexts && source.stackTexts) {
            for (const stack of source.stackTexts) target.stackTexts.push(stack);
        }
        return target;
    };
    entries.forEach((entry, index) => {
        const key = keys[index];
        const group = merged.get(key) ?? { representative: entry, baseline: undefined, candidate: undefined };
        if (entry.key < group.representative.key) group.representative = entry;
        group.baseline = append(group.baseline, entry.baseline);
        group.candidate = append(group.candidate, entry.candidate);
        merged.set(key, group);
    });
    return [...merged].map(([key, { representative, baseline, candidate }]) => {
        const stack = representative.candidate?.stack ?? representative.baseline?.stack ?? '';
        if (baseline) baseline.key = key;
        if (candidate) candidate.key = key;
        const delta = (candidate?.bytes ?? 0n) - (baseline?.bytes ?? 0n);
        return { key, stack, baseline, candidate, delta, magnitude: delta < 0n ? -delta : delta };
    });
};

export const peakContributions = (baseline: StackSample, candidate: StackSample): PeakContribution[] => {
    if (!baseline.coverageComplete || !candidate.coverageComplete) return [];
    return alignStacks(groupPeak(baseline), groupPeak(candidate))
        .sort((a, b) => a.magnitude === b.magnitude ? a.key.localeCompare(b.key) : a.magnitude > b.magnitude ? -1 : 1);
};

export const mosaicPeakDifference = (baseline: StackSample, candidate: StackSample): PeakStack[] =>
    peakContributions(baseline, candidate).flatMap(row => !row.baseline && row.candidate ? [row.candidate] : []);

export type SiteGroup = 'sharedSites' | 'onlyCandidate' | 'onlyBaseline' | 'missingStack';

interface SiteBucket {
    rows: PeakContribution[];
    baseline: bigint;
    candidate: bigint;
}

export function groupAllocationSites(rows: PeakContribution[], baselineBytes: bigint, candidateBytes: bigint): {
    groups: Record<SiteGroup, SiteBucket>; initial: SiteGroup;
} {
    const bucket = (): SiteBucket => ({ rows: [], baseline: 0n, candidate: 0n });
    const groups = { sharedSites: bucket(), onlyCandidate: bucket(), onlyBaseline: bucket(), missingStack: bucket() };
    for (const row of rows) {
        const category: SiteGroup = !row.stack.trim()
            ? 'missingStack'
            : row.baseline && row.candidate
                ? 'sharedSites'
                : row.baseline ? 'onlyBaseline' : 'onlyCandidate';
        const group = groups[category];
        group.rows.push(row);
        group.baseline += row.baseline?.bytes ?? 0n;
        group.candidate += row.candidate?.bytes ?? 0n;
    }
    // Contributions already use absolute-change order within each partition.
    const shared = groups.sharedSites;
    shared.rows = [...shared.rows.filter(row => row.delta > 0n), ...shared.rows.filter(row => row.delta < 0n),
        ...shared.rows.filter(row => row.delta === 0n)];
    const lowOverlap = !shared.rows.length ||
        (shared.baseline * 100n < baselineBytes * 5n && shared.candidate * 100n < candidateBytes * 5n);
    let initial: SiteGroup = 'sharedSites';
    if (lowOverlap && groups.onlyCandidate.rows.length) initial = 'onlyCandidate';
    else if (!shared.rows.length) initial = groups.onlyBaseline.rows.length ? 'onlyBaseline' : 'missingStack';
    return { groups, initial };
}

// Use integer arithmetic until rounding to tenths, including for values above 2^53.
export function percentOf(value: bigint, total: bigint): string {
    if (total === 0n) return '—';
    const magnitude = value < 0n ? -value : value;
    const tenths = (magnitude * 1000n + total / 2n) / total;
    const decimal = tenths % 10n;
    return `${value < 0n ? '−' : ''}${tenths / 10n}${decimal ? '.' + decimal.toString() : ''}%`;
}

// Coverage endpoints denote exact absence or complete coverage, even for very large snapshots.
export function stackShare(value: bigint, total: bigint): string {
    if (value > 0n && value < total) {
        if (value * 1000n < total) return '<0.1%';
        if ((total - value) * 1000n < total) return '>99.9%';
    }
    return percentOf(value, total);
}

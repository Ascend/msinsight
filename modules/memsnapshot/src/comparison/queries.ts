import type { MemSnapshotDeviceSliceInfo } from '../state/MemSnapshotState';

export interface ComparisonSource {
    path: string;
    revision: string;
    types?: Record<string, string[]>;
    devices: Record<string, MemSnapshotDeviceSliceInfo>;
}

export const normalizeSnapshotPath = (path: string): string => {
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
};

export interface ComparisonQueryScope {
    snapshotComparisonFile: string;
    snapshotComparisonRevision: string;
}

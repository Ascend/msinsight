/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

export interface SnapshotFailureEvent {
    rankId?: string;
    fileId?: string;
    error?: unknown;
}

// The server serializes the pickle path as rankId. Legacy clients may send fileId instead.
export function resolveSnapshotFailure(
    data: SnapshotFailureEvent, normalizePath: (path: string) => string,
): { fileId: string; error: string } | undefined {
    const rankId = data?.rankId ?? '';
    const fileId = data?.fileId ?? '';
    if (typeof rankId !== 'string' || typeof fileId !== 'string' ||
        (rankId && fileId && normalizePath(rankId) !== normalizePath(fileId))) {
        return undefined;
    }
    const path = rankId || fileId;
    if (!/\.(pkl|pickle)$/i.test(path)) {
        return undefined;
    }
    const error = typeof data.error === 'string' ? data.error.trim() : '';
    return { fileId: path, error: error || 'Failed to parse snapshot data.' };
}

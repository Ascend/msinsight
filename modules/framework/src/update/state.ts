/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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

export type UpdateStage =
    | 'idle' | 'checking' | 'disabled' | 'unsupported' | 'current' | 'available' | 'downloaded'
    | 'downloading' | 'cancelling' | 'preparing' | 'cancellingInstall' | 'installing' | 'error';

export interface UpdateCandidate {
    version: string;
    publishedAt: string | null;
    notes: string;
    notesEn?: string | null;
    sizeBytes: number | null;
    releaseUrl: string | null;
}

export interface UpdateState {
    history?: ReleaseHistoryState;
    installationSupported?: boolean;
    taskId?: string | null;
    logsAvailable?: boolean;
    stage: UpdateStage;
    candidate: UpdateCandidate | null;
    received: number;
    total: number | null;
    message: string | null;
    errorStage: 'check' | 'update' | null;
    source: 'startup' | 'manual';
    actionToken?: string | null;
    lastCheckedAt?: number | null;
}

export interface HistoricalRelease {
    version: string;
    publishedAt: string | null;
    notes: string;
    notesEn?: string | null;
    releaseUrl?: string | null;
}

export interface ReleaseHistoryState {
    stage: 'idle' | 'loading' | 'ready' | 'empty' | 'unavailable' | 'disabled' | 'unsupported' | 'error';
    releases: HistoricalRelease[];
    message: string | null;
}

export const UPDATE_EVENT = 'msinsight:update';
export const HELP_FEEDBACK_URL = 'https://gitcode.com/Ascend/msinsight/issues';
export const RELEASES_PAGE_URL = 'https://gitcode.com/vincent_wu1/msinsight/releases';

export const getReleasesPageUrl = (releaseUrl?: string | null): string => {
    if (releaseUrl) {
        const match = /^(https?:\/\/[^?#]+?\/releases)(?:\/|$)/i.exec(releaseUrl);
        if (match) { return match[1]; }
    }
    return RELEASES_PAGE_URL;
};

export const getReleaseDetailUrl = (version: string, releaseUrl?: string | null, fallbackBase?: string | null): string => {
    if (releaseUrl) { return releaseUrl; }
    const base = getReleasesPageUrl(fallbackBase);
    return `${base}/${encodeURIComponent(version)}`;
};

export const selectLocalizedNotes = (
    item: { notes: string; notesEn?: string | null },
    language?: string,
): string => {
    if (language && !language.toLowerCase().startsWith('zh') && item.notesEn?.trim()) {
        return item.notesEn;
    }
    return item.notes;
};

export const getFallbackHistory = (currentVersion: string, modifyTime: string): HistoricalRelease[] => [
    {
        version: currentVersion,
        publishedAt: modifyTime.replace(/\//g, '-'),
        notes: '',
    },
];

export const openExternalUrl = (url: string): void => {
    if (!/^https:\/\//i.test(url.trim())) {
        return;
    }
    if (window.msinsightUpdaterSupported === true && typeof window.ipc?.postMessage === 'function') {
        window.ipc.postMessage(`openUrl|${url}`);
    } else {
        window.open(url, '_blank', 'noopener,noreferrer');
    }
};

export const openLogExplorer = (): void => {
    if (typeof window.ipc?.postMessage === 'function') {
        window.ipc.postMessage('showLogInExplorer');
    }
};

export const formatReleaseDate = (publishedText: string | null | undefined, fallback: string): string => {
    if (!publishedText) { return fallback; }
    if (/^\d{4}-\d{2}-\d{2}$/.test(publishedText)) { return publishedText; }
    const isoMatch = /^(\d{4}-\d{2}-\d{2})T/.exec(publishedText);
    if (isoMatch) { return isoMatch[1]; }
    const date = new Date(publishedText);
    if (!Number.isNaN(date.getTime())) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return fallback;
};
export const busy = (stage: UpdateStage): boolean =>
    ['checking', 'downloading', 'cancelling', 'preparing', 'cancellingInstall', 'installing'].includes(stage);

export const isDownloadFailure = ({ stage, errorStage, message }: UpdateState): boolean =>
    stage === 'error' && errorStage === 'update' && (message === 'download' || message === 'network');

export const getDownloadPercent = (received: number, total: number | null): number | null => {
    if (total === null || !Number.isFinite(total) || total <= 0) { return null; }
    if (received >= total) { return 100; }
    return Math.max(0, Math.min(99, Math.round(received / total * 100)));
};

export const formatBytes = (bytes: number | null | undefined): string | null => {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) { return null; }
    for (const [unit, divisor] of [['GiB', 1073741824], ['MiB', 1048576], ['KiB', 1024]] as const) {
        if (bytes >= divisor) { return `${Math.floor(bytes * 10 / divisor) / 10} ${unit}`; }
    }
    return `${Math.floor(bytes)} B`;
};

/** Mirrors the native normalizer so history entries and the About version compare equal. */
export const normalizeVersion = (value: string): string => {
    const text = value.trim().replace(/^v/i, '');
    const rc = /^(\d+)\.(\d+)\.RC(\d+)$/i.exec(text);
    if (rc) return `${rc[1]}.${rc[2]}.0-rc.${rc[3]}`;
    const fourZero = /^(\d+\.\d+\.\d+)\.0$/.exec(text);
    if (fourZero) return fourZero[1];
    const dotPre = /^(\d+\.\d+\.\d+)\.([A-Za-z][0-9A-Za-z.-]*)$/.exec(text);
    if (dotPre) return `${dotPre[1]}-${dotPre[2].toLowerCase()}`;
    return text;
};

interface ParsedSemver {
    core: [number, number, number];
    pre: string[];
}

const parseSemver = (value: string): ParsedSemver | null => {
    const clean = normalizeVersion(value).split('+')[0];
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(clean);
    if (!match) return null;
    return {
        core: [Number(match[1]), Number(match[2]), Number(match[3])],
        pre: match[4] ? match[4].split('.') : [],
    };
};

const comparePreId = (a: string, b: string): number => {
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) return Number(a) - Number(b);
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
};

/** Sorts versions newest-first (descending SemVer) for timeline display. */
export const compareVersionsDesc = (a: string, b: string): number => {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa || !pb) return b.localeCompare(a);
    for (let i = 0; i < 3; i += 1) {
        if (pa.core[i] !== pb.core[i]) return pb.core[i] - pa.core[i];
    }
    if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
    if (pa.pre.length === 0) return -1;
    if (pb.pre.length === 0) return 1;
    const len = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < len; i += 1) {
        if (i >= pa.pre.length) return 1;
        if (i >= pb.pre.length) return -1;
        const cmp = comparePreId(pa.pre[i], pb.pre[i]);
        if (cmp !== 0) return -cmp;
    }
    return 0;
};

export const getHistoryReleases = (
    remoteHistory: HistoricalRelease[],
    currentVersion: string,
    modifyTime: string,
): HistoricalRelease[] => {
    const normalizedCurrentVersion = normalizeVersion(currentVersion);
    const releases = remoteHistory.some((release) => normalizeVersion(release.version) === normalizedCurrentVersion)
        ? [...remoteHistory]
        : [...remoteHistory, ...getFallbackHistory(currentVersion, modifyTime)];
    return releases.sort((a, b) => compareVersionsDesc(a.version, b.version));
};

let appSessionId: string = '';
export const getAppSessionId = (): string => {
    if (!appSessionId) {
        appSessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return appSessionId;
};

export const resetAppSessionIdForTest = (): void => {
    appSessionId = '';
};

const storageKey = (kind: 'seen' | 'notified'): string => `msinsight.update.${kind}`;
const sessionKey = (kind: 'seen' | 'notified'): string => `msinsight.update.${kind}Session`;
export const readReminder = (kind: 'seen' | 'notified'): string => {
    try {
        const version = window.localStorage.getItem(storageKey(kind)) ?? '';
        const session = window.localStorage.getItem(sessionKey(kind)) ?? '';
        // If marked in a previous session and the app restarted without updating, redisplay reminder
        if (session !== getAppSessionId()) {
            return '';
        }
        return version;
    } catch {
        return '';
    }
};
export const saveReminder = (kind: 'seen' | 'notified', version: string): void => {
    try {
        window.localStorage.setItem(storageKey(kind), version);
        window.localStorage.setItem(sessionKey(kind), getAppSessionId());
    } catch {
        // Reminder preferences must not prevent normal application use.
    }
};

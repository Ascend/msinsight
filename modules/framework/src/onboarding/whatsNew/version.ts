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

export function normalizeContentVersion(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const match = /^[Vv]?(\d+)\.(\d+)\.(\d+)(?:\.beta)?$/.exec(value.trim());
    if (!match) return undefined;
    return match.slice(1).map(part => part.replace(/^0+(?=\d)/, '')).join('.');
}

export function normalizeLegacyVersion(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return normalizeContentVersion(value.trim()
        .replace(/\.B\d+(?:_\d+)?$/i, '')
        .replace(/(?:[.-](?:beta|rc|rag-dev)(?:[.-]?v?\d+)?)+$/i, '')
        .replace(/\.B\d+(?:_\d+)?$/i, ''));
}

export function compareContentVersions(left: string, right: string): number {
    const normalizedLeft = normalizeContentVersion(left);
    const normalizedRight = normalizeContentVersion(right);
    if (!normalizedLeft || !normalizedRight) throw new Error('Invalid content version');
    const a = normalizedLeft.split('.');
    const b = normalizedRight.split('.');
    for (let index = 0; index < 3; index++) {
        // Compare decimal digits without overflowing JavaScript's integer precision.
        if (a[index].length !== b[index].length) return a[index].length > b[index].length ? 1 : -1;
        if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
    }
    return 0;
}

export function highestContentVersion(left: string | undefined, right: string | undefined): string | undefined {
    if (!left) return right;
    if (!right) return left;
    return compareContentVersions(left, right) >= 0 ? left : right;
}

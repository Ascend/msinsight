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
import { busy, compareVersionsDesc, formatBytes, getHistoryReleases, normalizeVersion, readReminder, resetAppSessionIdForTest, saveReminder, type UpdateStage } from './state';

import versionCases from './testing/versionCases.json';

afterEach(() => {
    jest.restoreAllMocks();
    window.localStorage.clear();
});

describe('update formatting and state helpers', () => {
    test('treats a Windows product version ending in .0 as the same release', () => {
        expect(compareVersionsDesc('26.0.10.0', '26.0.10')).toBe(0);
    });

    test.each(versionCases.normalization)('normalizes $input consistently with the native updater', ({ input, expected }) => {
        expect(normalizeVersion(input)).toBe(expected);
    });

    test('sorts the shared native version cases newest first', () => {
        expect([...versionCases.newestFirst].reverse().sort(compareVersionsDesc)).toEqual(versionCases.newestFirst);
    });

    test.each([
        [0, '0 B'], [1.9, '1 B'], [1023, '1023 B'], [1024, '1 KiB'],
        [1536, '1.5 KiB'], [1048576, '1 MiB'], [1073741824, '1 GiB'],
        [1610612736, '1.5 GiB'],
    ])('formats %s bytes as %s', (bytes, expected) => {
        expect(formatBytes(bytes)).toBe(expected);
    });

    test.each([undefined, null, -1, NaN, Infinity, -Infinity])('does not invent a size for %s', bytes => {
        expect(formatBytes(bytes)).toBeNull();
    });

    test.each(['checking', 'downloading', 'cancelling', 'installing'] as UpdateStage[])(
        'recognizes busy stage %s', stage => { expect(busy(stage)).toBe(true); },
    );

    test.each(['idle', 'disabled', 'unsupported', 'current', 'available', 'error'] as UpdateStage[])(
        'recognizes non-busy stage %s', stage => { expect(busy(stage)).toBe(false); },
    );

    test.each([
        ['7.0.RC1', '7.0.0-rc.1'],
        ['v26.0.7', '26.0.7'],
        ['26.0.7', '26.0.7'],
        [' 26.1.0 ', '26.1.0'],
    ])('normalizes %s for history comparison', (value, expected) => {
        expect(normalizeVersion(value)).toBe(expected);
    });
});

describe('update reminder persistence', () => {
    test('keeps notification and read markers independent', () => {
        expect(readReminder('seen')).toBe('');
        saveReminder('notified', '26.2.0');
        expect(readReminder('notified')).toBe('26.2.0');
        expect(readReminder('seen')).toBe('');
        saveReminder('seen', '26.2.0');
        expect(readReminder('seen')).toBe('26.2.0');
    });

    test('storage read failures fall back without blocking the application', () => {
        jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage disabled'); });
        expect(readReminder('seen')).toBe('');
    });

    test('storage write failures do not escape into the application', () => {
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded'); });
        expect(() => saveReminder('notified', '26.2.0')).not.toThrow();
    });

    test('restarting the app redisplays unread status and startup notice if not updated', () => {
        saveReminder('seen', '26.2.0');
        saveReminder('notified', '26.2.0');
        expect(readReminder('seen')).toBe('26.2.0');
        expect(readReminder('notified')).toBe('26.2.0');
        // Simulate app restart
        resetAppSessionIdForTest();
        expect(readReminder('seen')).toBe('');
        expect(readReminder('notified')).toBe('');
    });

    test('compareVersionsDesc orders newer versions first including prereleases', () => {
        const sorted = ['7.0.RC1', '26.1.0-rc.1', '26.0.10', '26.1.0', '26.1.0-rc.2', '26.2.0']
            .sort(compareVersionsDesc);
        expect(sorted).toEqual(['26.2.0', '26.1.0', '26.1.0-rc.2', '26.1.0-rc.1', '26.0.10', '7.0.RC1']);
    });

    test('adds the current build only when remote history does not include it', () => {
        const remote = [{ version: '2.0.0', publishedAt: '2026-11-20', notes: 'remote' }];
        expect(getHistoryReleases(remote, '1.0.RC1', '2026/11/19').map((release) => release.version))
            .toEqual(['2.0.0', '1.0.RC1']);
        expect(getHistoryReleases([{ ...remote[0], version: '1.0.0-rc.1' }], '1.0.RC1', '2026/11/19'))
            .toHaveLength(1);
    });
});

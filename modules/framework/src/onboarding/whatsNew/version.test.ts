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
import { compareContentVersions, normalizeContentVersion, normalizeLegacyVersion } from './version';
import cases from '../../../../../server/src/test/test_data/whats_new/versions.json';

it.each(cases)('compares $left and $right numerically', ({ left, right, order }) => {
    expect(compareContentVersions(left, right)).toBe(order);
    expect(compareContentVersions(right, left) + order).toBe(0);
});

it.each(['V26.3.0.beta', 'v26.3.0', '26.3.0', '026.003.000'])('normalizes %s without changing content', version => {
    expect(normalizeContentVersion(version)).toBe('26.3.0');
});

it.each(['', '26.3', '26.-1.0', '26.3.0.rc', '26.3.0.B102', 'javascript:alert(1)', null, true])(
    'rejects invalid current content identity %j', version => {
        expect(normalizeContentVersion(version)).toBeUndefined();
    });

it('retains historical suffix compatibility only for migrating old records', () => {
    expect(normalizeLegacyVersion('V26.3.0.B102_001')).toBe('26.3.0');
    expect(normalizeLegacyVersion('26.3.0.beta.B102')).toBe('26.3.0');
    expect(normalizeLegacyVersion('26.3.0-rag-dev')).toBe('26.3.0');
    expect(normalizeLegacyVersion('unversioned')).toBeUndefined();
});

it('does not impose a new version length or integer precision limit', () => {
    const digits = '1'.repeat(65);
    expect(normalizeContentVersion(`V${digits}.3.0.beta`)).toBe(`${digits}.3.0`);
    expect(compareContentVersions(`${digits}.3.0`, '9999999999999999.9.9')).toBe(1);
});

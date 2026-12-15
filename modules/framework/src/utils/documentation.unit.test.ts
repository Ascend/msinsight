/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { getDocumentationUrl } from './documentation';

describe('getDocumentationUrl', () => {
    it.each(['27.0.0', '26.2.1', '27.10.12'])('uses the exact release version %s', version => {
        expect(getDocumentationUrl(version)).toBe(`https://msinsight.readthedocs.io/zh-cn/${version}/`);
    });

    it.each([
        '27.0.0.dev20261202',
        '26.3.0.B080_001',
        '26.2.1.beta',
        '26.0.0-alpha.1',
        '27.0.0+build',
        'v27.0.0',
        '27.0.0 ',
        '27.0',
        '27.0.0.1',
        '7.0.RC1',
        '',
        'master',
        '26.3.0/other',
    ])('uses the latest documentation for "%s"', version => {
        expect(getDocumentationUrl(version)).toBe('https://msinsight.readthedocs.io/zh-cn/latest/');
    });
});

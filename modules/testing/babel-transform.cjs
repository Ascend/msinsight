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

const { createRequire } = require('node:module');
const path = require('node:path');
const craRequire = createRequire(require.resolve('react-scripts/package.json'));

module.exports = craRequire('babel-jest').default.createTransformer({
    presets: [[craRequire.resolve('babel-preset-react-app'), { runtime: 'automatic' }]],
    plugins: [path.join(__dirname, 'import-meta-url.cjs')],
    babelrc: false,
    configFile: false,
});

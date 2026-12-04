/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
const isVscode = process.env.REACT_APP_IS_VSCODE === 'true';
const { webpackCfg, configureConfig } = isVscode
    ? require('../build-vscode-config')
    : require('../build-config');

const path = require('path');

const libPath = path.resolve(__dirname, '../lib/src');
const echartsPath = require.resolve('echarts');
const catalogPath = path.resolve(__dirname, 'src/onboarding/whatsNew/content/catalog.cjs');

module.exports = {
    devServer: {
        port: 5174,
        open: false,
        historyApiFallback: false,
    },
    webpack: {
        configure: webpackConfig => {
            const config = configureConfig(webpackConfig, [libPath, echartsPath]);
            const oneOf = config.module.rules.find(rule => rule.oneOf)?.oneOf;
            if (oneOf) {
                oneOf.unshift({
                    include: [catalogPath, path.resolve(__dirname, 'src/onboarding/whatsNew/inlineMarkdown.cjs')],
                    type: 'javascript/auto',
                });
            }
            config.module.rules.unshift({
                include: catalogPath,
                enforce: 'pre',
                use: path.resolve(__dirname, 'scripts/whats-new/webpack-loader.cjs'),
            });
            return config;
        },
        alias: webpackCfg.alias,
    },
};

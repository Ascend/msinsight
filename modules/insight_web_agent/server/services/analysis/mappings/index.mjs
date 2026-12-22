/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import timeline from './timeline.mjs';
import term from './term.mjs';

const rules = [...timeline, ...term];
const byViewKey = new Map(rules.map(rule => [rule.viewKey, rule]));

export const ALL_VIEW_KEYS = Object.freeze(rules.map(rule => rule.viewKey));
export const ALL_MODULES = Object.freeze([...new Set(rules.map(rule => rule.module))]);

export function getViewRule(viewKey) {
    const rule = byViewKey.get(viewKey);
    return rule && structuredClone(rule);
}

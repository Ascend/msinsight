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
import { ALL_MODULES, ALL_VIEW_KEYS, getViewRule } from './mappings/index.mjs';
import { mixedOffsetsHint } from './mappings/timeline.mjs';

export { ALL_MODULES, ALL_VIEW_KEYS, getViewRule };

function directoryEntry({ viewKey, title, kind, verification, variants }) {
    const tables = Object.values(variants).flatMap(variant => variant.tables);
    return { viewKey, title, kind, verification, variantNames: Object.keys(variants), tables: [...new Set(tables)] };
}

function notFound(field, candidates) {
    return { status: 'not_found', error: { code: 'MAPPING_NOT_FOUND', field }, candidates };
}

function invalid(hint) {
    return { status: 'invalid_argument', error: { code: 'INVALID_ARGUMENT', hint } };
}

export function createMappingReference() {
    const directories = new Map(ALL_MODULES.map(module => [module, []]));
    for (const key of ALL_VIEW_KEYS) {
        const rule = getViewRule(key);
        directories.get(rule.module).push(directoryEntry(rule));
    }
    const hints = module => module === 'timeline' ? { limits: [mixedOffsetsHint] } : {};
    const modules = ALL_MODULES.map(module => {
        const views = directories.get(module);
        const variantNames = [...new Set(views.flatMap(view => view.variantNames))];
        return { module, viewCount: views.length, variantNames, ...hints(module) };
    });

    return function resolve(input) {
        const { viewKey, variant, module } = input ?? {};
        if ([viewKey, variant, module].some(value => value !== undefined && (typeof value !== 'string' || !value.trim()))) {
            return invalid('viewKey、variant 和 module 必须是非空字符串。');
        }
        if (viewKey === undefined) {
            if (module === undefined || variant !== undefined) {
                return invalid('请指定 viewKey 或 module；variant 只能与 viewKey 一起使用。');
            }
            if (module === 'overview') return { status: 'ok', data: { modules: structuredClone(modules) } };
            const views = directories.get(module);
            if (!views) return notFound('module', ALL_MODULES);
            return { status: 'ok', data: { module, views: structuredClone(views), ...hints(module) } };
        }

        const rule = getViewRule(viewKey);
        if (!rule || (module !== undefined && module !== rule.module)) {
            const views = directories.get(module ?? viewKey.split('.', 1)[0]);
            return notFound('viewKey', views?.map(view => view.viewKey) ?? ALL_VIEW_KEYS);
        }
        if (variant !== undefined) {
            if (!Object.hasOwn(rule.variants, variant)) return notFound('variant', Object.keys(rule.variants));
            rule.variants = { [variant]: rule.variants[variant] };
        }
        return { status: 'ok', data: rule };
    };
}

export const resolveMappingReference = createMappingReference();

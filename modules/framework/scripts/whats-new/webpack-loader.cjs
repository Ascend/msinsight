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
const fs = require('node:fs');
const path = require('node:path');
const { loadCatalog } = require('./compiler.cjs');

module.exports = function releaseCatalogLoader() {
    const dependencies = new Map();
    const references = new WeakMap();
    const releases = loadCatalog({
        watchDir: (dir) => this.addContextDependency(dir),
        watchFile: (file) => fs.existsSync(file) ? this.addDependency(file) : this.addMissingDependency(file),
        media: (file) => {
            if (!dependencies.has(file)) dependencies.set(file, `asset${dependencies.size}`);
            const reference = {};
            references.set(reference, dependencies.get(file));
            return reference;
        },
    });
    const imports = [...dependencies].map(([file, name]) => {
        const request = './' + path.relative(this.context, file).split(path.sep).join('/');
        return `import ${name} from ${JSON.stringify(request)};`;
    });
    const emit = (value) => {
        if (value === null || typeof value !== 'object') return JSON.stringify(value);
        if (references.has(value)) return references.get(value);
        if (Array.isArray(value)) return `[${value.map(emit).join(',')}]`;
        return `{${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)}:${emit(entry)}`).join(',')}}`;
    };
    return `${imports.join('\n')}\nexport default ${emit(releases)};`;
};

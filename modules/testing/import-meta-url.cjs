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

const { pathToFileURL } = require('node:url');

// Preserve the file URL in Jest's CommonJS runtime; Worker execution still needs a real browser or explicit fake.
module.exports = ({ types }) => ({
    visitor: {
        MemberExpression(nodePath, state) {
            const { object, property, computed } = nodePath.node;
            if (types.isMetaProperty(object) && object.meta.name === 'import' && object.property.name === 'meta' &&
                !computed && types.isIdentifier(property, { name: 'url' })) {
                nodePath.replaceWith(types.stringLiteral(pathToFileURL(state.filename).href));
            }
        },
    },
});

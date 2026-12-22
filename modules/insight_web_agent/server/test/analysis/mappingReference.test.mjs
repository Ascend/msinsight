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
import test from "node:test";
import assert from "node:assert/strict";
import { ALL_MODULES, ALL_VIEW_KEYS, getViewRule, resolveMappingReference } from "../../services/analysis/mappingReference.mjs";

test("only Timeline and UI terms are registered, with unique keys and no dangling links", () => {
    assert.deepEqual(ALL_MODULES, ["timeline", "ui"]);
    const keys = new Set(ALL_VIEW_KEYS);
    assert.equal(ALL_VIEW_KEYS.length, 30);
    assert.equal(keys.size, 30);
    const { modules } = resolveMappingReference({ module: "overview" }).data;
    assert.deepEqual(modules.map(m => [m.module, m.viewCount]), [["timeline", 29], ["ui", 1]]);
    for (const key of keys) {
        const rule = getViewRule(key);
        assert.ok(key.startsWith(rule.module + "."), key);
        for (const link of rule.links) assert.ok(keys.has(link), key + " -> " + link);
    }
});

test("ui.term is UI-only and has no physical variants", () => {
    const { data } = resolveMappingReference({ module: "ui", viewKey: "ui.term" });
    assert.equal(data.module, "ui");
    assert.equal(data.kind, "ui_only");
    assert.equal(data.verification, "ui_only");
    assert.deepEqual(data.variants, {});
    assert.deepEqual(data.limits, ["结合来源页签和对话上下文，优先查阅 RAG 知识库解释选中的字段或术语。"]);
    assert.equal(resolveMappingReference({ viewKey: "ui.term", variant: "native_db" }).status, "not_found");
});

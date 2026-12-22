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
import { ANALYSIS_TOOLS } from "./analysisDefinitions.mjs";
import { capabilityError } from "./registry.mjs";
import { resolveMappingReference } from "../services/analysis/mappingReference.mjs";
import { MAX_QUERY_ROWS, MAX_TOOL_RESPONSE_BYTES } from "../services/analysis/sqliteSqlGuard.mjs";

const matches = (value, field) => {
    if (field?.type === "integer") return Number.isSafeInteger(value) && value >= field.minimum && value <= field.maximum;
    if (field?.type === "array") return Array.isArray(value) && value.length <= field.maxItems && value.every(v => matches(v, field.items));
    return field?.type === "string" && typeof value === "string" && (!field.minLength || value.trim())
        && value.length <= (field.maxLength ?? 8192) && (!field.enum || field.enum.includes(value));
};

export function registerAnalysisCapabilities(registry, { catalog, turns }) {
    const actions = {
        list_imported_data: (input, ctx) => input.view === "selections" ? turns.list(input, ctx.sessionId) : catalog.list(input, ctx.signal),
        get_view_data_mapping: resolveMappingReference,
        query_imported_sqlite: (input, ctx) => catalog.query(input, ctx.turn, ctx.signal),
        read_imported_file: (input, ctx) => catalog.readFile(input, ctx.signal),
    };
    for (const definition of ANALYSIS_TOOLS) {
        const { inputSchema: schema, name } = definition;
        registry.register({
            ...definition,
            validate(input) {
                if (!input || typeof input !== "object" || Array.isArray(input) || schema.required.some(k => !Object.hasOwn(input, k)) ||
                    Object.entries(input).some(([k, v]) => !Object.hasOwn(schema.properties, k) || !matches(v, schema.properties[k])) ||
                    (name === "get_view_data_mapping" && !input.viewKey && !input.module)) {
                    throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Check the analysis tool parameters.");
                }
            },
            async execute(input, ctx) {
                ctx.signal?.throwIfAborted();
                const field = name === "list_imported_data" ? "limit" : "maxRows";
                const cap = field === "limit" ? 100 : MAX_QUERY_ROWS;
                const capped = Object.hasOwn(schema.properties, field) && input[field] > cap;
                const result = await actions[name](capped ? { ...input, [field]: cap } : input, ctx);
                if (capped) result.hint = `${field} 已限制为 ${cap}。` + (result.hint ?? "");
                ctx.signal?.throwIfAborted();
                if (Buffer.byteLength(JSON.stringify(result)) > MAX_TOOL_RESPONSE_BYTES) {
                    throw capabilityError("RESPONSE_TOO_LARGE", "Narrow the requested result.");
                }
                return result;
            },
        });
    }
}

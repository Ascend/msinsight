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
import { inlinePreview, selectionCount, redactSelectionPaths as label } from "../../../lib/src/selection/preview.js";
import { getViewRule } from "./analysis/mappingReference.mjs";

export const SELECTION_PROTOCOL_VERSION = 2;
export const MAX_SELECTION_BYTES = 24 * 1024;
export const INLINE_SELECTIONS_MAX_BYTES = 16 * 1024;
export const OFFLINE_SELECTIONS_MAX_BYTES = 32 * 1024;
export const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const blocked = /^(?:__proto__|prototype|constructor|detailId|allowedRoots|selectionTurnRef)$/i;
const stack = /^(?:callStack|pythonStack|cStack)/i;
const stackState = /^(?:available|unavailable|present|absent|missing|empty|uncollected|collected|unknown|na|not_collected|none|hidden)$/i;
const scalar = value => ["string", "number", "boolean"].includes(typeof value);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const named = value => typeof value === "string" && value.trim() && value.length <= 256;
const count = n => Number.isSafeInteger(n) && n >= 0;
const invalid = (code = "INVALID_SELECTION") => { throw Object.assign(new Error(code), { status: 400, code }); };
const check = (ok, code) => { if (!ok) invalid(code); };
// A raw stack column can contain a word such as "hidden". Only explicit
// status fields may keep enumerated values; never infer the field from its cells.
const stackStatus = /^(?:callStack|pythonStack|cStack)(?:Status|State)$/i;
const safeStack = value => typeof value === "string" && stackState.test(value);

function decimal(value) {
    check(typeof value === "string" && /^-?\d{1,19}$/.test(value));
    const n = BigInt(value);
    check(BigInt.asIntN(64, n) === n);
    return n;
}

function address(value) {
    check(typeof value === "string" && /^(?:0x[0-9a-f]{1,16}|\d{1,20})$/i.test(value));
    const n = BigInt(value);
    check(n <= 0xffffffffffffffffn);
    return n;
}

function checkKey(key, value) {
    if (/^(rowid|timestamp|levelId)$/i.test(key)) decimal(value);
    if (/^(pid|tid|rankId|flowId)$/i.test(key)) check(typeof value === "string");
}

function projectRows(rows, visit, depth) {
    const { columns, values, cellStates = {} } = rows;
    check(Array.isArray(columns) && columns.length <= 256 && Array.isArray(values) && values.length <= 512 && record(cellStates));
    const indexes = [];
    for (const [i, col] of columns.entries()) {
        check(named(col?.key) && (col.label === undefined || typeof col.label === "string"));
        const names = [col.key.trim(), col.label?.trim() ?? ""];
        if (names.some(name => blocked.test(name))) continue;
        if (names.some(name => stack.test(name)) &&
            (!stackStatus.test(names[0]) || !values.every(row => safeStack(row?.[i])))) continue;
        indexes.push(i);
    }
    const result = {
        columns: indexes.map(i => visit(columns[i], depth + 1)),
        values: values.map(row => {
            check(Array.isArray(row) && row.length === columns.length);
            return indexes.map(i => {
                const value = row[i];
                check(value === null || scalar(value));
                if (value !== null && value !== "") checkKey(columns[i].key, value);
                return visit(value, depth + 1);
            });
        }),
    };
    if (rows.cellStates) {
        result.cellStates = {};
        for (const [key, state] of Object.entries(cellStates)) {
            if (blocked.test(key)) continue;
            check(/^\d+:\d+$/.test(key) && ["missing", "uncollected", "na"].includes(state));
            const [r, c] = key.split(":").map(Number);
            check(r < values.length && c < columns.length);
            const index = indexes.indexOf(c);
            if (index >= 0) result.cellStates[r + ":" + index] = state;
        }
    }
    return result;
}

export function projectSelection(value) {
    let nodes = 0;
    function visit(item, depth, key = "") {
        check(depth <= 12 && ++nodes <= 10000, "SELECTION_STRUCTURE_LIMIT");
        if (item === null) return null;
        if (scalar(item)) {
            if (typeof item === "string") check(item.length <= MAX_SELECTION_BYTES, "SELECTION_TOO_LARGE");
            if (typeof item === "number") check(Number.isFinite(item) && (!Number.isInteger(item) || Number.isSafeInteger(item)));
            checkKey(key, item);
            return item;
        }
        if (Array.isArray(item)) {
            check(item.length <= 512, "SELECTION_STRUCTURE_LIMIT");
            return item.map(entry => visit(entry, depth + 1));
        }
        check(record(item) && Object.keys(item).length <= 512);
        if (key === "rows") return projectRows(item, visit, depth);
        const clean = {};
        for (const [name, child] of Object.entries(item)) {
            const field = name.trim();
            if (child === undefined || blocked.test(field) || (stack.test(field) && !(stackStatus.test(field) && safeStack(child)))) continue;
            check(name.length <= 256);
            clean[name] = visit(child, depth + 1, name);
        }
        return clean;
    }
    return visit(value, 0);
}

function validateEvidence({ source, evidence, scope }) {
    const targetIndex = item => item?.targetIndex === undefined ||
        (count(item.targetIndex) && item.targetIndex < source.targets.length);
    if (evidence !== undefined) check(record(evidence));
    const validClock = clock => clock === undefined || clock === "host" || clock === "device";
    const lanes = evidence?.lanes ?? [];
    check(Array.isArray(lanes) && lanes.length <= 64);
    for (const lane of lanes) {
        check(named(lane?.laneKey) && targetIndex(lane) && validClock(lane.clock));
        const threads = lane.threads ?? [];
        check(Array.isArray(threads) && threads.length <= 64);
        for (const thread of threads) {
            check(named(thread?.pid) && named(thread.tid) && targetIndex(thread) && validClock(thread.clock));
        }
    }
    if (evidence?.flow) {
        for (const point of [evidence.flow.from, evidence.flow.to]) {
            check(record(point) && targetIndex(point) && Object.values(point).every(scalar));
        }
    }
    const snippet = evidence?.selectedText;
    if (snippet) {
        check(typeof snippet.text === "string");
        const { startLine, endLine, selectedStartLine, selectedEndLine } = snippet;
        const bounds = [startLine, selectedStartLine, selectedEndLine, endLine].filter(n => n !== undefined);
        check(bounds.every((n, i) => count(n) && n > 0 && (!i || n >= bounds[i - 1])));
    }
    const free = evidence?.freeAttribution;
    if (free) {
        check(["summary", "detail"].includes(free.kind) && Array.isArray(free.candidates));
        check(["all", "range", "empty"].includes(free.rangeMode));
        check(["matched", "unresolved", "incomplete", "ambiguous", "empty"].includes(free.status));
        for (const field of ["rawStartNs", "rawEndNs", "totalFreeNs"]) if (free[field] !== undefined) decimal(free[field]);
        for (const item of free.candidates) {
            check(record(item) && targetIndex(item));
            if (item.startNs !== undefined) decimal(item.startNs);
            if (item.durationNs !== undefined) check(decimal(item.durationNs) >= 0n);
        }
    }
    const filters = scope.filterClauses ?? [];
    check(Array.isArray(filters));
    for (const filter of filters) {
        check(named(filter?.field) && !blocked.test(filter.field) && !stack.test(filter.field));
        check(["eq", "neq", "in", "contains", "between", "gt", "gte", "lt", "lte"].includes(filter.op));
        check(scalar(filter.value) || (Array.isArray(filter.value) && filter.value.every(scalar)));
    }
}

function validateLocators(selection) {
    const { locators = [], source, scope } = selection;
    check(Array.isArray(locators) && locators.length <= 200, "LOCATOR_LIMIT");
    let stableKey;
    for (const row of locators) {
        check(record(row) && Object.values(row).every(scalar));
        if (row.targetIndex !== undefined) check(count(row.targetIndex) && row.targetIndex < source.targets.length);
        const keys = Object.keys(row).filter(k => k !== "targetIndex");
        check(keys.length > 0);
        if (locators.length <= 50) continue;
        stableKey ??= keys[0];
        check(keys.length === 1 && keys[0] === stableKey && /^(?:id|rowid|[\w]+Id|[\w]+_id|key|pc)$/i.test(stableKey)
            && named(row[stableKey]), "LOCATOR_LIMIT");
    }
    check(Array.isArray(scope.addressRanges ?? []));
    for (const range of scope.addressRanges ?? []) check(address(range?.low) <= address(range?.high));
    if (scope.timeRange) {
        const { startNs, endNs, hostOffsetNs, deviceOffsetNs } = scope.timeRange;
        check(decimal(startNs) <= decimal(endNs));
        if (hostOffsetNs !== undefined) decimal(hostOffsetNs);
        if (deviceOffsetNs !== undefined) decimal(deviceOffsetNs);
    }
}

export function normalizeSelection(input) {
    const s = projectSelection(input);
    check(jsonBytes(input) <= MAX_SELECTION_BYTES, "SELECTION_TOO_LARGE");
    check(record(s) && named(s.id) && named(s.viewKey) && named(s.title) && named(s.module));
    const rule = getViewRule(s.viewKey);
    check(rule && rule.module === s.module && (s.variant === undefined || (named(s.variant) && Object.hasOwn(rule.variants, s.variant))));
    check(["live", "snapshot"].includes(s.evidenceState));
    check(["db", "text", "bin", "pkl", "mixed", "unknown"].includes(s.source?.dataFormat));
    check(["pending", "ready", "failed", "unknown"].includes(s.source.parseState));
    check(["explicit", "all_filtered", "range", "point", "view_only"].includes(s.scope?.mode));
    check(Array.isArray(s.source.targets) && (s.evidenceState === "snapshot" || s.source.targets.length));
    for (const t of s.source.targets) {
        check(named(t?.projectKey) && count(t.generation) && ["primary", "baseline", "comparison", "cluster", "aux"].includes(t.role));
        for (const flag of ["merged", "unverified", "derived"]) check(t[flag] === undefined || typeof t[flag] === "boolean");
    }
    for (const key of ["totalCount", "retainedCount", "selectedCount"]) {
        if (s.scope[key] !== undefined) check(count(s.scope[key]));
    }
    if (s.rows !== undefined) check(s.scope.mode !== "all_filtered" && record(s.rows));
    if (s.note !== undefined) check(typeof s.note === "string");
    if (s.locateHint !== undefined) check(record(s.locateHint) && Object.values(s.locateHint).every(scalar));
    if (s.scope.params !== undefined) check(record(s.scope.params) && Object.values(s.scope.params).every(v =>
        scalar(v) || (Array.isArray(v) && v.every(scalar))));
    if (s.source.scopeVersion !== undefined) check(count(s.source.scopeVersion));
    if (s.source.targetScope !== undefined) check(["single", "multi", "all", "cluster", "compare"].includes(s.source.targetScope));
    validateLocators(s);
    validateEvidence(s);
    s.title = label(s.title);
    check(jsonBytes(s) <= MAX_SELECTION_BYTES, "SELECTION_TOO_LARGE");
    return s;
}

export function directoryEntry(selection) {
    const { id, title, module, viewKey, variant, evidenceState } = selection;
    return { id, title, module, viewKey, variant, evidenceState, count: selectionCount(selection) };
}

export function normalizePrompt(text, { protocolVersion, sendId, selections = [], attachments = [], ambientContext }) {
    check(Array.isArray(selections) && selections.length <= 12, "SELECTION_LIMIT");
    if (selections.length) check(protocolVersion === SELECTION_PROTOCOL_VERSION, "SELECTION_PROTOCOL_MISMATCH");
    if (selections.length || sendId !== undefined) {
        check(typeof sendId === "string" && /^[a-zA-Z0-9_-]{16,256}$/.test(sendId), "INVALID_SEND_ID");
    }
    const normalized = selections.map(normalizeSelection);
    const ids = new Set(normalized.map(s => s.id));
    check(ids.size === selections.length);
    check(Array.isArray(attachments) && attachments.length <= 12, "INVALID_ATTACHMENTS");
    const refs = new Map();
    let last = 0;
    for (const a of [...attachments].sort((a, b) => a?.start - b?.start)) {
        check(ids.has(a?.selectionId) && !refs.has(a.selectionId) && named(a.token), "INVALID_ATTACHMENTS");
        const { start, end, token, selectionId } = a;
        if (text.trim() || start !== undefined || end !== undefined) {
            check(count(start) && count(end) && start >= last && end > start && end <= text.length &&
                text.slice(start, end) === token, "INVALID_ATTACHMENTS");
            last = end;
        }
        check(token === label(token), "INVALID_ATTACHMENT_LABEL");
        refs.set(selectionId, { selectionId, token, start, end });
    }
    const ambient = {};
    if (ambientContext !== undefined) {
        check(record(ambientContext));
        for (const key of ["activeProjectKey", "activeProjectName", "activeTab", "baselineProjectKey", "compareEnabled"]) {
            const value = ambientContext[key];
            if (value === undefined) continue;
            check(key === "compareEnabled" ? typeof value === "boolean" : typeof value === "string" && value.length <= 512);
            ambient[key] = value;
        }
    }
    return { selections: normalized, ambientContext: ambient, attachments: [...refs.values()],
        inlineRefs: normalized.map(s => ({ ...directoryEntry(s), ...inlinePreview(s), selectionId: s.id, ...refs.get(s.id) })) };
}

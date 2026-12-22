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
import { freeCheck } from "./freeAttributionCheck.mjs";

const sliceSql = `SELECT s.id, s.name, s.timestamp AS rawStartTimeNs, s.duration AS durationNs, t.pid, t.tid,
    CASE WHEN json_valid(s.args) THEN coalesce(json_extract(s.args, '$."Task Id"'),json_extract(s.args,'$.taskId')) END AS taskId,
    CASE WHEN json_valid(s.args) THEN coalesce(json_extract(s.args, '$."Stream Id"'),json_extract(s.args,'$.streamId')) END AS streamId
    FROM slice s LEFT JOIN thread t ON t.track_id = s.track_id WHERE s.id = ? LIMIT 2`;

// HardWareRepo resolves ordinary stream names via compute, schedule, then task type.
// Optional tables may only exist as temporary tables inside the Profiler process.
const taskSql = (tables, hasDepth) => {
    const mstx = tables.includes("MSTX_EVENTS");
    const compute = tables.includes("COMPUTE_TASK_INFO");
    const schedule = tables.includes("COMMUNICATION_SCHEDULE_TASK_INFO");
    const names = [compute && "c.name", schedule && "s.name", "t.taskType"].filter(Boolean);
    // Recheck the optional schema inside the same snapshot as the row, including absent tables.
    const optional = ["COMPUTE_TASK_INFO", "COMMUNICATION_SCHEDULE_TASK_INFO", "MSTX_EVENTS"];
    const schema = optional.map(table => `EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='${table}') = ${Number(tables.includes(table))}`);
    return `SELECT t.rowid AS id, n.value AS name, t.startNs AS rawStartTimeNs,
        t.endNs - t.startNs AS durationNs, t.streamId AS tid, ${hasDepth ? "t.depth" : "NULL AS depth"}, t.taskId, t.streamId, t.connectionId,
        (${schema.join(" AND ")}) AS schemaMatches
        FROM TASK t
        ${compute ? "LEFT JOIN COMPUTE_TASK_INFO c ON c.globalTaskId = t.globalTaskId" : ""}
        ${schedule ? "LEFT JOIN COMMUNICATION_SCHEDULE_TASK_INFO s ON s.globalTaskId = t.globalTaskId" : ""}
        LEFT JOIN STRING_IDS n ON n.id = ${names.length === 1 ? names[0] : `coalesce(${names.join(",")})`}
        WHERE t.rowid = ? ${mstx ? "AND t.connectionId NOT IN (SELECT connectionId FROM MSTX_EVENTS)" : ""} LIMIT 2`;
};

const compare = (anchor, result, hasDepth) => {
    if (!result.ok) return { status: "not_ready", reason: result.error.code };
    const { rows, truncated } = result.data;
    if (truncated || rows.length > 1) return { status: "ambiguous", reason: truncated ? "truncated" : "multiple_rows" };
    if (!rows.length) return { status: "not_found" };
    const [row] = rows;
    if (row.schemaMatches === 0) return { status: "not_ready", reason: "schema_changed" };
    const fields = anchor.metaType === "Ascend Hardware"
        ? ["id", "name", "rawStartTimeNs", "tid", ...(hasDepth ? ["depth"] : []), "taskId",
            ...["streamId", "connectionId"].filter(key => anchor[key] != null)]
        : ["id", "name", "rawStartTimeNs", "pid", "tid", ...["taskId", "streamId"].filter(key => anchor[key] != null)];
    const missing = fields.filter(key => row[key] == null || anchor[key] == null || anchor[key] === "");
    if (missing.length) return { status: "ambiguous", missing };
    const conflicts = fields.filter(key => String(row[key]) !== String(anchor[key]));
    if (conflicts.length) return { status: "source_changed", conflicts };
    if (![anchor.durationNs, row.durationNs].every(value => /^\d{1,19}$/.test(String(value)))) {
        return { status: "ambiguous", reason: "invalid_duration" };
    }
    return {
        status: String(anchor.durationNs) === String(row.durationNs) ? "matched" : "updated",
        checked: fields, observedDurationNs: anchor.durationNs, currentDurationNs: row.durationNs,
    };
};

export function selectionCheck(selection, tables, hasDevice, hasDepth = true) {
    const { source, viewKey, locators, scope } = selection;
    const text = source.dataFormat === "text";
    if (viewKey === "timeline.freeAttribution") return freeCheck(selection, text, hasDevice);
    if (viewKey !== "timeline.slice" || locators?.length !== 1 || scope.truncated) return;
    const [row] = locators;
    const anchor = {
        ...row, id: row.id ?? row.rowid, rawStartTimeNs: row.rawStartTimeNs ?? row.startNs ?? row.timestamp,
        metaType: row.metaType ?? selection.evidence?.lanes?.[0]?.metaType ?? (text ? "TEXT" : undefined),
    };
    if (anchor.metaType !== (text ? "TEXT" : "Ascend Hardware") ||
        typeof anchor.id !== "string" || !/^\d{1,19}$/.test(anchor.id)) return;
    return {
        sql: text ? sliceSql : taskSql(tables, hasDepth), params: [anchor.id], maxRows: 2,
        compare: result => compare(anchor, result, hasDepth),
    };
}

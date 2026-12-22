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
// Build both detail and aggregate checks from the same per-Free branches. For totals
// only a contiguous successor can contribute an API. A detail also needs the next gap.
const dbEvents = `SELECT rowid id,deviceId device,type,startNs s,endNs e
    FROM OVERLAP_ANALYSIS WHERE endNs>startNs AND type IN (0,1,3)`;

const dbLinks = hasDevice => `targets AS (
    SELECT 0 kind,t.deviceId device,t.startNs s,t.connectionId link FROM TASK t
    JOIN COMPUTE_TASK_INFO c ON c.globalTaskId=t.globalTaskId
    UNION ALL
    SELECT 1,${hasDevice ? "op.deviceId" : "NULL"},op.startNs,op.connectionId FROM COMMUNICATION_OP op
), apis AS (
    SELECT a.rowid apiId,a.startNs apiStart,a.endNs-a.startNs apiDuration,
        a.connectionId link,n.value apiName
    FROM PYTORCH_API a JOIN STRING_IDS n ON n.id=a.name
    WHERE a.type IS NULL OR a.type!=50003
), branches AS (
    SELECT DISTINCT f.id,f.s startNs,f.e-f.s duration,b.type,b.s=f.e contiguous,
        t.kind IS NOT NULL hasTarget,i.connectionId IS NOT NULL hasFlow,
        a.apiId,a.apiStart,a.apiDuration,a.apiName
    FROM free f LEFT JOIN following b ON b.id=f.id
    LEFT JOIN targets t ON b.type=t.kind AND b.s=f.e AND t.s=f.e
        AND ${hasDevice ? "t.device=f.device" : `(t.device=f.device OR (t.kind=1 AND EXISTS (
            SELECT 1 FROM TASK task WHERE task.connectionId=t.link AND task.deviceId=f.device)))`}
    LEFT JOIN CONNECTION_IDS i ON i.connectionId=t.link AND CAST(t.link AS TEXT) NOT IN ('-1','4294967295','')
    LEFT JOIN apis a ON a.link=i.id
)`;

// Match the Profiler's exact-start, deepest, latest-start priority, retaining ties.
// Reject relay/reused flow IDs rather than inventing a pairing by timestamp.
const textSlices = `slices AS (
    SELECT s.id,s.timestamp s,s.end_time e,s.name,s.depth,s.track_id track,s.cat,
        p.pid&31 device,p.process_name proc,t.thread_name thread
    FROM slice s JOIN thread t USING(track_id) JOIN process p ON p.pid=t.pid
), points AS (
    SELECT f.id,f.flow_id link,f.type,f.timestamp ts,f.track_id track,p.process_name proc
    FROM flow f LEFT JOIN thread t USING(track_id) LEFT JOIN process p ON p.pid=t.pid
    WHERE f.cat='async_npu'
), mapped AS (
    SELECT p.id point,s.id,s.s,s.e,s.name,
        dense_rank() OVER(PARTITION BY p.id ORDER BY s.s=p.ts DESC,s.depth DESC,s.s DESC) priority
    FROM points p JOIN slices s ON p.track=s.track AND p.ts BETWEEN s.s AND s.e
    WHERE s.cat IS NULL OR s.cat!='python_function'
), origins AS (
    SELECT f.id endpoint,a.id origin FROM points f LEFT JOIN points a ON a.link=f.link AND a.type='s'
    WHERE f.type='f' AND (coalesce(a.proc,'') IN ('','Python','PyTorch','pytorch','python3'))
), links AS (
    SELECT m.id target,o.origin,a.id apiId,a.s apiStart,a.e-a.s apiDuration,a.name apiName
    FROM origins o JOIN mapped m ON m.point=o.endpoint AND m.priority=1
    LEFT JOIN mapped a ON a.point=o.origin AND a.priority=1
),`;
const textEvents = `SELECT id,device,CASE thread WHEN 'Free' THEN 3 WHEN 'Computing' THEN 0 ELSE 1 END type,s,e
    FROM slices WHERE proc='Overlap Analysis' AND thread IN ('Free','Computing','Communication') AND e>s`;
const textLinks = `branches AS (
    SELECT DISTINCT f.id,f.s startNs,f.e-f.s duration,b.type,b.s=f.e contiguous,
        t.id IS NOT NULL hasTarget,l.origin IS NOT NULL hasFlow,l.apiId,l.apiStart,l.apiDuration,l.apiName
    FROM free f LEFT JOIN following b ON b.id=f.id
    LEFT JOIN slices t ON t.s=f.e AND b.s=f.e AND t.device=f.device AND
        ((b.type=0 AND t.proc='Ascend Hardware') OR
        (b.type=1 AND t.proc IN ('HCCL','Communication','COMMUNICATION') AND t.thread LIKE 'Group%'))
    LEFT JOIN links l ON l.target=t.id
)`;

const freeSql = (text, hasDevice, where, detail) => {
    const next = detail ? '(SELECT min(s) FROM events WHERE type!=3 AND s>=f.e AND device=f.device)' : 'f.e';
    return `WITH ${text ? textSlices : ''} events AS (${text ? textEvents : dbEvents}),
    free AS (SELECT * FROM events WHERE type=3 AND ${where}),
    following AS (
        SELECT DISTINCT f.id,b.type,b.s FROM free f JOIN events b
        ON b.device=f.device AND b.type!=3 AND b.s=${next}
    ), ${text ? textLinks : dbLinks(hasDevice)}`;
};

const unsupported = (text, hasDevice) => `(SELECT count(DISTINCT device)>1 FROM
    ${text || hasDevice ? "events" : "(SELECT device FROM events UNION SELECT deviceId FROM TASK)"}) multiDevice,
    (SELECT device FROM events LIMIT 1) eventDevice` + (text ? `,
    EXISTS(SELECT 1 FROM points GROUP BY link HAVING sum(type='s')>1 OR sum(type='f')>1
        OR count(*)!=sum(type IN ('s','f')) OR link IS NULL) complexFlow` : '');

const detailSql = (text, hasDevice) => `${freeSql(text, hasDevice, 'id=CAST(? AS INTEGER)', true)}
    SELECT *,${unsupported(text, hasDevice)} FROM branches`;

const classify = (rows, count) => {
    if (rows[0].type == null) return ["unresolved", "noNextBehavior"];
    if (!rows[0].contiguous) return ["unresolved", "nonContiguousBehavior"];
    if (!rows.some(r => r.hasTarget)) return ["unresolved", "noTargetOperator"];
    if (!rows.some(r => r.hasFlow)) return ["unresolved", "noFlow"];
    if (!count) return ["unresolved", "noPytorchApi"];
    if (rows.some(r => r.apiId == null)) return ["incomplete", "incompleteFlow"];
    if (count > 1) return ["ambiguous", "multipleApis"];
    return ["matched", ""];
};

function compareDetail(evidence, result) {
    const { rows, truncated } = result.data;
    if (truncated || rows[0]?.multiDevice || rows[0]?.complexFlow) return { status: "ambiguous" };
    if (!rows.length) return { status: "not_found" };
    const [row] = rows;
    if (String(row.startNs) !== evidence.rawStartNs) return { status: "source_changed" };
    const apis = new Map(rows.filter(r => r.apiId != null).map(r => [String(r.apiId), r]));
    const [attributionStatus, reason] = classify(rows, apis.size);
    const candidates = evidence.candidates;
    const sameCandidates = apis.size === candidates.length && new Set(candidates.map(c => c.id)).size === apis.size
        && candidates.every(c => {
            const api = apis.get(c.id);
            return api && api.apiName === c.name && String(api.apiStart) === c.startNs
                && String(api.apiDuration) === c.durationNs;
        });
    const unchanged = sameCandidates && evidence.status === attributionStatus &&
        String(row.duration) === (evidence.totalFreeNs ?? String(BigInt(evidence.rawEndNs) - BigInt(evidence.rawStartNs)));
    return {
        status: attributionStatus === "matched" ? (unchanged ? "matched" : "updated") : "ambiguous",
        attributionStatus, reason, sameCandidates, candidateCount: apis.size, currentDurationNs: row.duration,
    };
}

const compareTotals = (evidence, result) => {
    const [row] = result.data.rows;
    if (!row || result.data.truncated) return { status: "not_ready", reason: "truncated" };
    if (row.multiDevice || row.complexFlow) return { status: "not_ready", reason: row.multiDevice ? "multiple_devices" : "complex_flow" };
    const { count, duration, groups } = evidence;
    const equal = (count === undefined || String(row.n) === String(count)) && String(row.ns) === duration
        && (groups === undefined || groups === row.ng);
    // Equality of aggregate metrics cannot prove equality of all contributing instances.
    return {
        status: equal ? "totals_match" : "totals_changed",
        observedFreeCount: count, currentFreeCount: row.n,
        observedDurationNs: duration, currentDurationNs: row.ns,
        observedGroupCount: groups, currentGroupCount: row.ng,
        ...(row.filteredGroups != null ? {
            observedFilteredGroupCount: evidence.filteredGroups, currentFilteredGroupCount: row.filteredGroups,
        } : {}),
    };
};

function summaryPlan(selection, evidence, text, hasDevice) {
    const { scope, locators } = selection;
    if (locators?.length > 1 || evidence.totalFreeNs == null) return;
    const filters = scope.filterClauses ?? [];
    if (filters.length && (filters.length !== 1 || filters[0].field !== "searchName" ||
        filters[0].op !== "contains" || typeof filters[0].value !== "string")) return;
    const search = filters[0]?.value;
    const params = [];
    let where = "1";
    if (evidence.rangeMode === "range") {
        if (!evidence.rawStartNs || !evidence.rawEndNs) return;
        where = "e>=CAST(? AS INTEGER) AND s<=CAST(? AS INTEGER)";
        params.push(evidence.rawStartNs, evidence.rawEndNs);
    } else if (evidence.rangeMode === "empty") where = "0";
    else if (evidence.rangeMode !== "all") return;
    const group = evidence.groupId;
    if (!group && scope.mode !== "all_filtered") return;
    const count = locators?.[0]?.freeCount ?? scope.params?.filteredTotalFreeCount;
    if (count !== undefined && !/^\d{1,19}$/.test(String(count))) return;
    const totals = { duration: evidence.totalFreeNs, count,
        groups: group ? undefined : scope.selectedCount };
    // Keep the other candidates and broken branches until classification, even on an API search.
    const sql = `${freeSql(text, hasDevice, where, false)}, attributed AS (
        SELECT id,duration,CASE
            WHEN count(apiId)=0 THEN 'status:unresolved'
            WHEN count(*)>count(apiId) THEN 'status:incomplete'
            WHEN count(DISTINCT apiId)>1 THEN 'status:ambiguous'
            ELSE 'matched:'||min(apiName) END g
        FROM branches GROUP BY id
        ${search ? "HAVING max(instr(lower(apiName),lower(?)))>0" : ""}
    )
    SELECT count(*) n,coalesce(sum(duration),0) ns,count(DISTINCT g) ng,${unsupported(text, hasDevice)}
        ${group ? ",(SELECT count(DISTINCT g) FROM attributed) filteredGroups" : ""}
    FROM attributed ${group ? "WHERE g=?" : ""}`;
    return {
        sql: sql.replace(/\s+/g, " "), params: [...params, ...(search ? [search] : []), ...(group ? [group] : [])],
        maxRows: 1, compare: result => compareTotals(totals, result),
    };
}

export function freeCheck(selection, text, hasDevice) {
    const evidence = selection.evidence?.freeAttribution;
    const targets = selection.source?.targets;
    if (!evidence || selection.scope.truncated || (targets && targets.length !== 1) || targets?.[0]?.merged ||
        (selection.source?.targetScope && selection.source.targetScope !== "single")) return;
    let plan;
    if (evidence.kind === "summary") plan = summaryPlan(selection, evidence, text, hasDevice);
    else if (evidence.kind === "detail" && selection.locators?.length === 1) {
        const [row] = selection.locators;
        const id = row.freeId ?? row.id ?? row.rowid;
        if (typeof id !== "string" || !/^\d{1,19}$/.test(id) || !evidence.rawStartNs ||
            !(evidence.totalFreeNs || evidence.rawEndNs)) return;
        plan = { sql: detailSql(text, hasDevice), params: [id], maxRows: 16, compare: result => compareDetail(evidence, result) };
    }
    if (!plan) return;
    const device = targets?.[0]?.deviceId;
    const compare = result => {
        if (!result.ok) return { status: "not_ready", reason: result.error.code };
        const row = result.data.rows[0];
        if (row && device != null && device !== "" && String(row.eventDevice) !== String(device)) {
            return { status: "not_ready", reason: "device_mismatch" };
        }
        return plan.compare(result);
    };
    return { ...plan, compare };
}

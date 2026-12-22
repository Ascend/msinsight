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
import { DatabaseSync } from "node:sqlite";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSelectionTurns } from "../../services/selectionTurns.mjs";
import { inspectPath, sqliteIdentity } from "../../services/analysis/analysisPaths.mjs";
import { freeCheck } from "../../services/analysis/freeAttributionCheck.mjs";
import { createSqliteWorkerPool } from "../../services/analysis/sqliteWorkerPool.mjs";
import { createImportedDataCatalog } from "../../services/analysis/importedDataCatalog.mjs";
import { createProjectScopeStore } from "../../services/analysis/projectScopeStore.mjs";

async function fixture(t) {
    const dir = await mkdtemp(join(tmpdir(), "insight-worker-"));
    const pool = createSqliteWorkerPool();
    const dbPath = join(dir, "mindstudio_insight_data.db");
    const writer = new DatabaseSync(dbPath);
    t.after(async () => {
        pool.close();
        writer.close();
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    return { dir, dbPath, pool, writer };
}

test("duplicate result names require distinct aliases before rows are read", async t => {
    const { dbPath, pool, writer } = await fixture(t);
    writer.exec("CREATE TABLE sample (id INTEGER)");
    await assert.rejects(pool.query({ dbPath, sql: "SELECT 101 AS id, 202 AS id" }),
        { code: "DUPLICATE_COLUMN", message: /AS.*别名/ });
    const result = await pool.query({ dbPath, sql: "SELECT 101 AS id, 202 AS other_id" });
    assert.deepEqual(result.rows, [{ id: 101, other_id: 202 }]);
});

test("legacy COMMUNICATION_OP must link to TASK on the Free device for both detail and summary", t => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(`
        CREATE TABLE OVERLAP_ANALYSIS(deviceId, type, startNs, endNs);
        INSERT INTO OVERLAP_ANALYSIS VALUES(0,3,10,15),(0,1,15,20);
        CREATE TABLE TASK(deviceId, startNs, connectionId, globalTaskId);
        INSERT INTO TASK VALUES(0,15,99,1);
        CREATE TABLE COMPUTE_TASK_INFO(globalTaskId);
        CREATE TABLE COMMUNICATION_OP(startNs, connectionId);
        INSERT INTO COMMUNICATION_OP VALUES(15,42);
        CREATE TABLE CONNECTION_IDS(id,connectionId);
        INSERT INTO CONNECTION_IDS VALUES(7,42);
        CREATE TABLE PYTORCH_API(startNs,endNs,connectionId,name,type);
        INSERT INTO PYTORCH_API VALUES(1,4,7,9,1);
        CREATE TABLE STRING_IDS(id,value);
        INSERT INTO STRING_IDS VALUES(9,'op');
    `);
    const target = { deviceId: "0" };
    function check(kind) {
        const selection = { source: { targets: [target] }, scope: { mode: "explicit" },
            locators: [{ freeId: "1", freeCount: 1 }], evidence: { freeAttribution: {
                kind, rangeMode: "all", rawStartNs: "10", totalFreeNs: "5", groupId: "matched:op",
                status: "matched", candidates: [{ id: "1", name: "op", startNs: "1", durationNs: "3" }],
            } } };
        const plan = freeCheck(selection, false, false);
        if (!plan) return;
        const rows = db.prepare(plan.sql).all(...plan.params);
        return plan.compare({ ok: true, data: { rows } });
    }
    assert.equal(check("detail").reason, "noTargetOperator");
    assert.equal(check("summary").status, "totals_changed");
    db.exec("UPDATE TASK SET connectionId=42");
    assert.equal(check("detail").status, "matched");
    assert.equal(check("summary").status, "totals_match");
    target.deviceId = "1";
    assert.equal(check("detail").status, "not_ready");
    target.deviceId = "0";
    db.exec("INSERT INTO TASK VALUES(1,15,42,2)");
    assert.equal(check("detail").status, "ambiguous");
    assert.equal(check("summary").status, "not_ready");
    target.merged = true;
    assert.equal(check("detail"), undefined);
    assert.equal(check("summary"), undefined);
});

test("Timeline binds either rank against the project index and actual schema, not only the Cluster selection", async t => {
    const { dir, dbPath, writer, pool } = await fixture(t);
    writer.exec(`CREATE TABLE slice(id INTEGER PRIMARY KEY,name,timestamp,duration,track_id,args);
        CREATE TABLE thread(track_id,pid,tid);
        INSERT INTO thread VALUES(5,'p','t');
        INSERT INTO slice VALUES(1,'op',10,20,5,'{}')`);
    const files = ["rank0.db", "rank1.db"].map(name => join(dir, name));
    const history = new DatabaseSync(join(dir, "system_memory.db"));
    history.exec(`CREATE TABLE project_explorer(id,projectName,fileName,fileId);
        CREATE TABLE parse_file_info(id,projectExplorerId,parseFilePath,fileId,rankId,clusterPath,type)`);
    history.prepare("INSERT INTO project_explorer VALUES(1,'p',?,NULL)").run(dir);
    const bind = history.prepare("INSERT INTO parse_file_info VALUES(?,1,?,?,?,NULL,3)");
    for (const [i, file] of files.entries()) {
        const card = new DatabaseSync(file);
        card.exec("CREATE TABLE TASK(deviceId); CREATE TABLE OVERLAP_ANALYSIS(deviceId)");
        card.close();
        bind.run(i, file, file, "rank" + i);
    }
    history.close();
    const projectScopeStore = createProjectScopeStore();
    const project = { projectKey: "p", projectName: "p", generation: 1, roots: [dir], parseState: "ready",
        dataFormat: "db", cardDbMap: { rank0: [{ dbPath: files[0] }] } };
    projectScopeStore.update({ scopeVersion: 1, projects: [project] });
    const catalog = createImportedDataCatalog({ projectScopeStore, pool, logPath: dir });
    const target = { projectKey: "p", generation: 1, role: "primary" };
    const source = { parseState: "ready", dataFormat: "db", targets: [target] };
    const capture = viewKey => catalog.capture([{ viewKey, evidenceState: "live", source }]);
    for (const [i, path] of files.entries()) {
        Object.assign(target, { rankId: "rank" + i, sourceHint: path });
        for (const view of ["timeline.slice", "timeline.freeAttribution"]) {
            assert.equal((await capture(view))?.dbPath, path);
        }
    }
    target.merged = true;
    assert.equal(await capture("timeline.freeAttribution"), undefined);
    target.merged = false;
    target.sourceHint = files[0];
    assert.equal(await capture("timeline.slice"), undefined);
    const index = new DatabaseSync(join(dir, "system_memory.db"));
    index.prepare("INSERT INTO parse_file_info VALUES(2,1,?,?,'rank1',NULL,3)").run(dir, dbPath);
    index.close();
    target.sourceHint = files[1];
    assert.equal(await capture("timeline.freeAttribution"), undefined);

    projectScopeStore.update({ scopeVersion: 2, projects: [{ ...project, cardDbMap: undefined, dataFormat: "unknown" }] });
    const textCatalog = createImportedDataCatalog({ projectScopeStore, pool });
    Object.assign(target, { rankId: "text", sourceHint: dbPath });
    source.dataFormat = "unknown";
    const selections = [{ id: "s", viewKey: "timeline.slice", evidenceState: "live", scope: { mode: "point" }, source,
        locators: [{ id: "1", name: "op", pid: "p", tid: "t", rawStartTimeNs: "10", durationNs: "20" }] }];
    const proof = await textCatalog.capture(selections);
    const turns = createSelectionTurns();
    const turn = turns.open({ sessionId: "s", messageId: "m", selections, proof });
    assert.equal(turn.immutableSelections[0].source.dataFormat, "unknown");
    const result = await textCatalog.query({ dbPath, sql: "SELECT name FROM slice" }, turn);
    assert.equal(result.selectionChecks[0].status, "matched");
    turns.close(turn);

    const alias = join(dir, "project-alias");
    await symlink(dir, alias, process.platform === "win32" ? "junction" : "dir");
    const aliasDb = join(alias, "mindstudio_insight_data.db");
    projectScopeStore.update({ scopeVersion: 3, projects: [{ ...project, roots: [alias], dataFormat: "unknown",
        cardDbMap: { rank0: [{ dbPath: join(alias, "rank0.db") }] } }] });
    const listed = await textCatalog.list({ view: "files", pathPrefix: alias });
    assert.equal(listed.items.find(item => item.filePath === files[0]).rankId, "rank0");
    assert.ok(listed.items.some(item => item.filePath === dbPath));
    assert.ok(!listed.truncated);
    for (const path of [dbPath, aliasDb]) {
        target.sourceHint = path;
        const proof = await textCatalog.capture(selections);
        assert.equal(proof?.dbPath, dbPath);
        const result = await textCatalog.query({ dbPath: aliasDb, sql: "SELECT name FROM slice" }, { proof });
        assert.equal(result.selectionChecks[0].status, "matched");
    }
    Object.assign(target, { rankId: "rank0", sourceHint: files[0] });
    assert.equal((await catalog.capture(selections))?.dbPath, files[0]);
    Object.assign(target, { rankId: "text", sourceHint: dbPath });
    source.dataFormat = "db";
    assert.equal(await textCatalog.capture([{ viewKey: "timeline.slice", evidenceState: "live", source }]), undefined);
});

test("native PyTorch TASK checks depth only when the physical column exists", async t => {
    const { dbPath, writer, pool } = await fixture(t);
    writer.exec(`
        CREATE TABLE TASK(startNs, endNs, deviceId, connectionId, globalTaskId, globalPid,
            taskType, contextId, streamId, taskId, modelId);
        INSERT INTO TASK VALUES(10,30,0,41,42,3,7,0,5,6,0);
        CREATE TABLE STRING_IDS(id, value);
        INSERT INTO STRING_IDS VALUES(7, 'kernel');
    `);
    const selection = {
        id: "a", source: { dataFormat: "db" }, scope: { mode: "point" }, viewKey: "timeline.slice",
        locators: [{ metaType: "Ascend Hardware", id: "1", name: "kernel", rawStartTimeNs: "10", durationNs: "20",
            tid: "5", streamId: "5", taskId: "6", connectionId: "41", depth: 2 }],
    };
    const check = async () => (await pool.batchQuery({ dbPath, sql: "SELECT taskId FROM TASK", selection })).selectionChecks[0];
    const native = await check();
    assert.equal(native.status, "matched");
    assert.equal(native.checked.includes("depth"), false);
    writer.exec("ALTER TABLE TASK ADD COLUMN depth INTEGER");
    assert.equal((await check()).status, "ambiguous");
    writer.exec("UPDATE TASK SET depth=3");
    assert.deepEqual((await check()).conflicts, ["depth"]);
    writer.exec("UPDATE TASK SET depth=2");
    assert.equal((await check()).status, "matched");
});

test("WAL-only rows visible to SQL and trace check, no source sidecar mutation", async t => {
    const { dir, dbPath, writer, pool } = await fixture(t);
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    writer.exec("CREATE TABLE thread(track_id, pid, tid); CREATE TABLE slice(id INTEGER PRIMARY KEY,name,timestamp,duration,track_id,args);");
    writer.exec("INSERT INTO thread VALUES (5,'p','t'); INSERT INTO slice VALUES(1,'op',999999999999999999,20,5,'{}');");
    const snapshot = async () => Promise.all((await readdir(dir)).sort().map(name => readFile(join(dir, name))));
    const before = await snapshot();
    const selection = {
        id: "a", source: { dataFormat: "text" }, scope: { mode: "point" }, viewKey: "timeline.slice",
        locators: [{ id: "1", name: "op", pid: "p", tid: "t", durationNs: "20", rawStartTimeNs: "999999999999999999" }],
    };
    const result = await pool.batchQuery({ dbPath, sql: "SELECT timestamp FROM slice", selection });
    assert.equal(result.rows[0].timestamp, "999999999999999999");
    assert.equal(result.selectionChecks[0].status, "matched");
    assert.deepEqual(await snapshot(), before);
    const { identity: authorizedIdentity } = await inspectPath(dbPath);
    const expectedIdentity = await sqliteIdentity(dbPath, authorizedIdentity);
    writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const request = { dbPath, authorizedIdentity, expectedIdentity, sql: "SELECT timestamp FROM slice" };
    const checked = await pool.batchQuery({ ...request, selection });
    assert.equal(checked.rows[0].timestamp, "999999999999999999");
    assert.equal(checked.selectionChecks[0].status, "matched");
    assert.equal(checked.selectionChecks[0].sourceModified, true);
    assert.equal((await pool.query(request)).sourceModified, true);
});

test("uncertain filename collisions are discoverable but never used as a binding", async t => {
    const { dir, pool } = await fixture(t);
    const paths = ["step.1.json", "step.2.json", "step_mindstudio_insight_data.db"].map(name => join(dir, name));
    await Promise.all(paths.map(file => writeFile(file, "")));
    const projectScopeStore = createProjectScopeStore();
    projectScopeStore.update({ scopeVersion: 1, compareSet: { enabled: true, baselineProjectKey: "base" },
        projects: [{ projectName: "p", projectKey: "base", generation: 1, roots: paths.slice(0, 2), parseState: "ready" }] });
    const catalog = createImportedDataCatalog({ pool, projectScopeStore });
    const { items } = await catalog.list({ view: "files", fileKind: "text_db" });
    assert.equal(items.length, 1);
    assert.equal(items[0].role, "baseline");
    assert.ok(items[0].ambiguous && items[0].unverified);
    const selection = { viewKey: "timeline.slice", evidenceState: "live", source: { dataFormat: "text", parseState: "ready",
        targets: [{ projectKey: "base", generation: 1, sourceHint: paths[2] }] } };
    assert.equal(await catalog.capture([selection]), undefined);
});

test("rollback journal readers see committed rows and wait out a short exclusive transaction", async t => {
    const { dbPath, writer, pool } = await fixture(t);
    writer.exec("PRAGMA journal_mode=DELETE; CREATE TABLE t(id); INSERT INTO t VALUES (1)");
    const { identity: authorizedIdentity } = await inspectPath(dbPath);
    const expectedIdentity = await sqliteIdentity(dbPath, authorizedIdentity);
    const query = () => pool.query({ dbPath, authorizedIdentity, expectedIdentity, sql: "SELECT id FROM t" });
    writer.exec("BEGIN IMMEDIATE; UPDATE t SET id=2");
    assert.equal((await query()).rows[0].id, 1);
    writer.exec("ROLLBACK; BEGIN EXCLUSIVE; UPDATE t SET id=3");
    const commit = setTimeout(() => writer.exec("COMMIT"), 600);
    try {
        const result = await query();
        assert.equal(result.rows[0].id, 3);
        assert.equal(result.sourceModified, true);
    } finally {
        clearTimeout(commit);
    }
});

test("worker cancellation terminates the outstanding job and unsafe sidecars fail closed", async t => {
    const { dbPath, writer, pool } = await fixture(t);
    writer.exec("CREATE TABLE t(id INTEGER);");
    const controller = new AbortController();
    const pending = pool.query({ dbPath, signal: controller.signal,
        sql: "WITH RECURSIVE x(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM x) SELECT sum(n) FROM x" });
    controller.abort();
    await assert.rejects(pending, { code: "TOOL_CANCELLED" });
    const unsafe = () => assert.rejects(pool.query({ dbPath, sql: "SELECT 1" }), { code: "UNSAFE_SIDECAR" });
    // Hard-linked database files remain readable as long as they stay inside the imported project.
    const hardlinkDb = dbPath + ".hardlink.db";
    await link(dbPath, hardlinkDb);
    assert.equal((await pool.query({ dbPath: hardlinkDb, sql: "SELECT 1 AS ok" })).rows[0].ok, 1);
    await rm(hardlinkDb);
    await mkdir(dbPath + "-wal");
    await unsafe();
    await rm(dbPath + "-wal", { recursive: true });
    await symlink(dbPath + ".missing", dbPath + "-shm", process.platform === "win32" ? "junction" : "dir");
    await unsafe();
});

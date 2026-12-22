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
import { constants } from "node:fs";
import { copyFile, lstat, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { inspectPath, sameFileNode, fileIdentity, sqliteFingerprint } from "./services/analysis/analysisPaths.mjs";
import { validateReadOnlySql, shapeQueryResult } from "./services/analysis/sqliteSqlGuard.mjs";
import { selectionCheck } from "./services/analysis/traceSliceCheck.mjs";

const fail = code => { throw Object.assign(new Error(code), { code }); };

const backoff = [50, 150, 300];

function transient(error) {
    // ERR_SQLITE_ERROR: match BUSY (5) and LOCKED (6) including extended codes,
    // but only READONLY_RECOVERY (264) among the read-only errors.
    const primary = error.errcode & 0xff;
    return primary === 5 || primary === 6 || error.errcode === 264 ||
        ["SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_READONLY_RECOVERY", "SNAPSHOT_CHANGED"].includes(error.code);
}

async function sidecars(path) {
    const stamps = {};
    for (const suffix of ["-journal", "-wal", "-shm"]) {
        const file = path + suffix;
        const stat = await lstat(file, { bigint: true }).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
        if (!stat) continue;
        if (!stat.isFile()) fail("UNSAFE_SIDECAR");
        await inspectPath(file).catch(error => {
            if (error.code === "ENOENT") fail("SNAPSHOT_CHANGED");
            if (error.code === "PATH_FORBIDDEN") fail("UNSAFE_SIDECAR");
            throw error;
        });
        stamps[suffix] = fileIdentity(stat);
    }
    return stamps;
}

async function snapshot({ path, stat, identity }, before, dir, attempt) {
    const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const header = Buffer.alloc(100);
    try {
        const opened = await fd.stat({ bigint: true });
        // Some Windows versions of Node report dev=0 only for lstat.
        if (process.platform === "win32" && stat.dev === 0n) opened.dev = 0n;
        if (!opened.isFile() || !sameFileNode(identity, fileIdentity(opened))) fail("STALE_SOURCE");
        const { bytesRead } = await fd.read(header, 0, header.length, 0);
        if (bytesRead !== 100 || header.toString("latin1", 0, 16) !== "SQLite format 3\0") fail("NOT_SQLITE");
    } finally {
        await fd.close();
    }
    // A rollback journal needs SQLite's own locks. Only WAL reads need a private copy.
    if (header[18] !== 2 && header[19] !== 2 && !before["-wal"] && !before["-shm"]) return path;

    // Never reuse a previous attempt's WAL or shared memory after a checkpoint.
    const input = join(dir, "snapshot.db");
    if (attempt) {
        await rm(input + "-wal", { force: true });
        await rm(input + "-shm", { force: true });
    }
    await copyFile(path, input, constants.COPYFILE_FICLONE);
    let walMissing = false;
    if (before["-wal"]) {
        await copyFile(path + "-wal", input + "-wal").catch(error => {
            if (error.code !== "ENOENT") throw error;
            walMissing = true;
        });
    }
    const after = await inspectPath(path);
    if (!sameFileNode(identity, after.identity)) fail("STALE_SOURCE");
    const afterSidecars = await sidecars(path);
    if (walMissing || identity !== after.identity || JSON.stringify(before) !== JSON.stringify(afterSidecars)) {
        fail("SNAPSHOT_CHANGED");
    }
    return input;
}

function execute(db, sql, params, limits) {
    const stmt = db.prepare(sql);
    stmt.setReadBigInts(true);
    const columns = stmt.columns?.().map(column => column.name);
    if (columns && new Set(columns).size !== columns.length) fail("DUPLICATE_COLUMN");
    return shapeQueryResult(stmt.iterate(...params), { ...limits, columns });
}

async function querySnapshot({ maxRows, selection, expectedIdentity, dir }, sql, file, attempt) {
    const before = await sidecars(file.path);
    const input = await snapshot(file, before, dir, attempt);
    const db = new DatabaseSync(input, { readOnly: true, allowExtension: false });
    try {
        db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=3000; BEGIN");
        let identity = file.identity;
        if (input === file.path) {
            // BEGIN is deferred. Acquire the read lock before sampling the live database.
            db.exec("SELECT 1 FROM sqlite_master LIMIT 1");
            const current = await inspectPath(input);
            if (!sameFileNode(file.identity, current.identity)) fail("STALE_SOURCE");
            identity = current.identity;
        }
        const data = execute(db, sql, [], { maxRows });
        if (selection) {
            let check;
            try {
                const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 2048").all().map(r => r.name);
                const hasDevice = db.prepare("PRAGMA table_info(COMMUNICATION_OP)").all().some(r => r.name.toLowerCase() === "deviceid");
                const columns = db.prepare("PRAGMA table_info(TASK)").all().map(r => r.name.toLowerCase());
                if (selection.viewKey === "timeline.freeAttribution" && selection.source.dataFormat === "db" && !hasDevice) {
                    if (!columns.includes("connectionid") || !columns.includes("deviceid")) fail("UNPROVEN_DEVICE");
                }
                const plan = selectionCheck(selection, tables, hasDevice, columns.includes("depth"));
                if (plan) {
                    const result = execute(db, plan.sql, plan.params, { maxRows: plan.maxRows, maxResponseBytes: 16384 });
                    check = plan.compare({ ok: true, data: result });
                }
            } catch (error) {
                if (transient(error)) throw error;
                check = { status: "not_ready", reason: "incompatible_schema" };
            }
            if (check) data.selectionChecks = [{ selectionId: selection.id, ...check }];
        }
        if (expectedIdentity && expectedIdentity !== sqliteFingerprint(identity, before["-wal"])) {
            (data.selectionChecks?.[0] ?? data).sourceModified = true;
        }
        db.exec("ROLLBACK");
        return data;
    } finally {
        db.close();
    }
}

async function batchQuery(request) {
    const { dbPath, authorizedIdentity, expectedIdentity } = request;
    const parsed = validateReadOnlySql(request.sql);
    if (!parsed.ok) fail("INVALID_SQL");
    let node = authorizedIdentity;
    for (let attempt = 0; ; attempt++) {
        const file = await inspectPath(dbPath);
        if (node === undefined) node = file.identity;
        if (!sameFileNode(file.identity, node)) fail("STALE_SOURCE");
        // A captured DB|WAL fingerprint also pins the main node, not its contents.
        if (expectedIdentity?.includes("|") && !sameFileNode(file.identity, expectedIdentity)) fail("STALE_SOURCE");
        try {
            return await querySnapshot(request, parsed.normalizedSql, file, attempt);
        } catch (error) {
            if (!transient(error) || attempt === backoff.length) {
                if (error.code === "SNAPSHOT_CHANGED") fail("STALE_SOURCE");
                throw error;
            }
            await delay(backoff[attempt]);
        }
    }
}

process.once("message", async request => {
    try {
        process.send({ data: await batchQuery(request) });
    } catch (error) {
        process.send({ error: error.code || "SQLITE_FAILED" });
    }
});

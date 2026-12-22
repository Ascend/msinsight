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
import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolErrorPolicy } from "../../utils/toolErrorPolicy.mjs";
import { validateReadOnlySql } from "./sqliteSqlGuard.mjs";

export const resolveSqliteWorkerPath = ({ resourceDir, entryUrl = import.meta.url } = {}) => {
    if (resourceDir) {
        const packaged = join(resourceDir, "sqlite-worker.mjs");
        if (existsSync(packaged)) return packaged;
        const dev = join(resourceDir, "server", "sqlite-worker.mjs");
        if (existsSync(dev)) return dev;
    }
    const sourceRelative = fileURLToPath(new URL("../../sqlite-worker.mjs", entryUrl));
    if (existsSync(sourceRelative)) return sourceRelative;
    return fileURLToPath(new URL("./sqlite-worker.mjs", entryUrl));
};

const failure = code => Object.assign(new Error(toolErrorPolicy(code).message ?? code), { code });

// One process per transaction: DatabaseSync cannot be interrupted from a JS timer.
// Parent owns the disposable WAL directory, including on hard kill.
export function createSqliteWorkerPool({ resourceDir, maxWorkers = 2, timeoutMs = 30000 } = {}) {
    const workerPath = resolveSqliteWorkerPath({ resourceDir });
    const queue = [];
    const running = new Set();
    let closed = false;

    async function run(job) {
        running.add(job);
        let dir;
        try {
            dir = await mkdtemp(join(tmpdir(), "insight-query-"));
            if (job.done) return;
            const child = fork(workerPath, [], {
                execArgv: ["--max-old-space-size=512"], stdio: ["ignore", "ignore", "ignore", "ipc"],
                windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
            });
            job.child = child;
            await new Promise(resolve => {
                child.once("close", resolve);
                child.once("error", () => job.finish(failure("SQLITE_WORKER_FAILED")));
                child.once("message", ({ error, data }) => job.finish(error && failure(error), data));
                child.send({ ...job.input, dir });
            });
            job.finish(failure("SQLITE_WORKER_EXIT"));
        } catch (error) {
            job.finish(error);
        } finally {
            if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
            running.delete(job);
            pump();
        }
    }

    function pump() {
        while (!closed && queue.length && running.size < maxWorkers) void run(queue.shift());
    }

    function batchQuery({ signal, ...input }) {
        return new Promise((resolve, reject) => {
            if (closed || signal?.aborted) return reject(failure("TOOL_CANCELLED"));
            if (queue.length >= 16) return reject(failure("SQLITE_BUSY"));
            const sql = validateReadOnlySql(input.sql);
            if (!sql.ok) return reject(failure("INVALID_SQL"));
            const job = { input, finish(error, data) {
                if (job.done) return;
                job.done = true;
                clearTimeout(timer);
                signal?.removeEventListener("abort", cancel);
                const index = queue.indexOf(job);
                if (index >= 0) queue.splice(index, 1);
                job.child?.kill("SIGKILL");
                if (error) reject(error);
                else resolve(data);
            } };
            const cancel = () => job.finish(failure("TOOL_CANCELLED"));
            const timer = setTimeout(() => job.finish(failure("SQLITE_TIMEOUT")), timeoutMs);
            signal?.addEventListener("abort", cancel, { once: true });
            queue.push(job);
            pump();
        });
    }

    return {
        batchQuery,
        query: request => batchQuery({ ...request, selection: undefined }),
        close() {
            closed = true;
            for (const job of [...queue, ...running]) job.finish(failure("TOOL_CANCELLED"));
        },
    };
}

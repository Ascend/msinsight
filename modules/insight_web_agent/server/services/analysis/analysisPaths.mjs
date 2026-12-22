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
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, normalize, resolve } from "node:path";
import { resolveSecretsKeyPath } from "../../security/secretCrypto.mjs";

export const pathKey = file => process.platform === "win32" ? normalize(file).toLowerCase() : normalize(file);
const comparable = file => file.replaceAll("\\", "/").toLowerCase().replace(/[ .]+(?=\/|$)/g, "");
const forbidden = () => Object.assign(new Error("Not a readable local analysis file"), { code: "PATH_FORBIDDEN" });

export function isSensitiveAnalysisPath(file) {
    if (typeof file !== "string" || !file || file.includes("\0") || /^[\\/]{2}/.test(file)) return true;
    const name = comparable(file);
    const key = comparable(resolve(resolveSecretsKeyPath()));
    return name === key || name.startsWith(key + ".")
        || /^\/(?:etc|proc|sys|dev|root|run\/secrets)(?:\/|$)/.test(name)
        || /^(?:[a-z]:)?\/(?:windows|system32|programdata\/microsoft\/credentials)(?:\/|$)/.test(name)
        || /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.pki|\.git|\.codex|credentials|system32|\.msinsight_native_agent)(?:\/|$)/.test(name)
        || /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.netrc|\.npmrc|id_rsa|id_ed25519|shadow|gshadow|passwd|sam|security|ntuser\.dat|secrets\.key|(?:agent-servers|msinsight-native|capability-center|acp-session-conf|session-inline-refs)\.json)(?:\.[^/]*)?$/.test(name)
        || /(?:^|\/)(?:session-projects-lite\.json|agent-traces\.sqlite)(?:-(?:wal|shm|journal))?(?:\.[^/]*)?$/.test(name)
        || /(?:^|\/)microsoft\/(?:vault|protect)(?:\/|$)/.test(name)
        || (process.platform === "win32" && (name.slice(2).includes(":") ||
            /(?:^|\/)(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|\/|$)/.test(name)));
}

// Accept a stat obtained with { bigint: true }, not a timestamp supplied by a model.
export const fileIdentity = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");

export function sameFileNode(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const [dev, ino] = a.split(":", 2);
    const [otherDev, otherIno] = b.split(":", 2);
    return !!dev && !!ino && dev === otherDev && ino === otherIno;
}

export const matchesOpenFile = (pathStat, openedStat) => {
    if (!openedStat.isFile()) return false;
    // On Windows with Node 22.14, lstat does not populate dev but fstat does.
    return fileIdentity(pathStat) === fileIdentity(
        process.platform === "win32" && pathStat.dev === 0n ? { ...openedStat, dev: 0n } : openedStat,
    );
};

export async function inspectPath(file, { directory = false } = {}) {
    if (isSensitiveAnalysisPath(file) || !isAbsolute(file) || isSensitiveAnalysisPath(resolve(file))) throw forbidden();
    const path = await realpath(file);
    if (isSensitiveAnalysisPath(path)) throw forbidden();
    const stat = await lstat(path, { bigint: true });
    if (directory && stat.isDirectory()) return { path, stat };
    if (!stat.isFile()) throw forbidden();
    // Also protect an overridden wrapping key reached through a symlinked parent.
    const key = await realpath(resolveSecretsKeyPath()).catch(() => undefined);
    if (key && (pathKey(key) === pathKey(path) || pathKey(path).startsWith(pathKey(key) + "."))) throw forbidden();
    return { path, stat, identity: fileIdentity(stat) };
}

// The main DB timestamp need not change when a producer commits to WAL.
export const sqliteFingerprint = (identity, walIdentity = "") => identity + "|" + walIdentity;

export async function sqliteIdentity(path, identity) {
    const wal = await inspectPath(path + "-wal").catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
    return sqliteFingerprint(identity, wal?.identity);
}

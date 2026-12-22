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
import { isDeepStrictEqual } from "node:util";
import { isAbsolute } from "node:path";
import { isSensitiveAnalysisPath, pathKey } from "./analysisPaths.mjs";

const validVersion = n => Number.isSafeInteger(n) && n >= 0;
const invalid = () => { throw Object.assign(new Error("INVALID_PROJECT_SCOPE"), { status: 400 }); };
const conflict = (scopeVersion, retired) => {
    const code = retired ? "STALE_PROJECT_GENERATION" : "STALE_PROJECT_SCOPE";
    throw Object.assign(new Error(code), { status: 409, scopeVersion, retired });
};
const safePath = file => !isSensitiveAnalysisPath(file) && isAbsolute(file);

function project(input) {
    const { projectKey, projectName, roots, generation, parseState, dataFormat, selectedClusterPath } = input ?? {};
    if (typeof projectKey !== "string" || !projectKey.trim() || projectKey.length > 256 ||
        typeof projectName !== "string" || projectName.length > 512 || !validVersion(generation) ||
        !Array.isArray(roots) || !roots.every(file => typeof file === "string")) invalid();
    const format = dataFormat ?? input.format ?? "unknown";
    if (!["db", "text", "mixed", "unknown", "bin", "pkl"].includes(format) ||
        !["pending", "ready", "failed", "unknown"].includes(parseState ?? "unknown")) invalid();
    const cards = [];
    for (const [rankId, entries] of Object.entries(input.cardDbMap ?? {})) {
        if (!Array.isArray(entries)) invalid();
        for (const entry of entries) {
            if (safePath(entry?.dbPath)) cards.push({ rankId, dbPath: entry.dbPath,
                unverified: entry.isFtrace || entry.parseReady === false || entry.merged || entry.unverified });
        }
    }
    // The HTTP body bounds input size. Keep every explicit import (including
    // symlink children); never infer a broader parent from sibling paths.
    const uniqueRoots = new Map();
    for (const root of roots) {
        if (safePath(root)) uniqueRoots.set(pathKey(root), root);
    }
    const clusters = Object.values(input.clusterDbMap ?? {}).map(entry => entry?.dbPath).filter(safePath);
    const snapshots = Object.keys(input.memSnapshotMap ?? {}).filter(safePath);
    return {
        projectKey, projectName, generation, roots: [...uniqueRoots.values()], cards, clusters, snapshots,
        dataFormat: format, parseState: parseState ?? "unknown",
        selectedClusterPath: safePath(selectedClusterPath) ? selectedClusterPath : undefined,
    };
}

// Complete snapshots replace, rather than accumulate, the discovery index.
export function createProjectScopeStore() {
    let snapshot = { scopeVersion: -1, projects: [] };
    const generations = new Map();
    function update({ scopeVersion, projects, activeProjectKey, compareSet, baseVersion } = {}) {
        if (!validVersion(scopeVersion) || !Array.isArray(projects) || projects.length > 512) invalid();
        if (compareSet && [compareSet.baselineProjectKey, compareSet.comparisonProjectKey].some(k =>
            k != null && (typeof k !== "string" || k.length > 256))) invalid();
        const next = { scopeVersion, projects: projects.map(project), activeProjectKey,
            compareSet: compareSet && { enabled: compareSet.enabled === true, baselineProjectKey: compareSet.baselineProjectKey,
                comparisonProjectKey: compareSet.comparisonProjectKey } };
        const keys = new Set(next.projects.map(p => p.projectKey));
        if (keys.size !== projects.length || (activeProjectKey && !keys.has(activeProjectKey))) invalid();
        if (isDeepStrictEqual(next, snapshot)) return { ok: true, scopeVersion };
        const current = new Map(snapshot.projects.map(p => [p.projectKey, p]));
        const retired = next.projects.filter(({ projectKey, generation }) => {
            const last = generations.get(projectKey);
            return last > generation || (last === generation && !current.has(projectKey));
        });
        if (retired.length) conflict(snapshot.scopeVersion, Object.fromEntries(
            retired.map(p => [p.projectKey, generations.get(p.projectKey)])));
        if (scopeVersion <= snapshot.scopeVersion || (baseVersion != null && baseVersion !== snapshot.scopeVersion)) conflict(snapshot.scopeVersion);
        for (const [index, p] of next.projects.entries()) {
            const existing = current.get(p.projectKey);
            // Merely focusing a different tab/project does not invalidate an in-flight proof.
            if (isDeepStrictEqual(existing, p)) next.projects[index] = existing;
        }
        snapshot = next;
        for (const { projectKey, generation } of snapshot.projects) generations.set(projectKey, generation);
        return { ok: true, scopeVersion };
    }
    return {
        update, snapshot: () => structuredClone(snapshot),
        get: ({ projectKey, generation }) => snapshot.projects.find(p => p.projectKey === projectKey && p.generation === generation),
    };
}

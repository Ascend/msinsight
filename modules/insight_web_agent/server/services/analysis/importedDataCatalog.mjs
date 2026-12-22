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
import { createHash } from "node:crypto";
import { opendir } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, parse, relative, sep } from "node:path";
import { inspectPath, pathKey, isSensitiveAnalysisPath, sqliteIdentity } from "./analysisPaths.mjs";
import { readLocalFile } from "./localFileReader.mjs";

const inspect = file => inspectPath(file, { directory: true }).catch(() => undefined);
const same = (a, b) => typeof a === "string" && typeof b === "string" && pathKey(a) === pathKey(b);
const jsonTrace = file => /\.json$/i.test(file);
const sqlite = file => /\.(db|sqlite3?)$/i.test(file);
const kind = file => {
    if (/\.msinsight[/\\]/i.test(file)) return "memsnapshot";
    if (/cluster(_analysis)?\.db$/i.test(file)) return "cluster_db";
    if (/mindstudio_insight_data\.db$/i.test(file)) return "text_db";
    return sqlite(file) ? "native_db" : extname(file).slice(1).toLowerCase();
};

export function page(items, { limit = 50, cursor, view }, prefix = "") {
    const offset = cursor?.slice(prefix.length) ?? "0";
    if ((cursor != null && !cursor.startsWith(prefix)) || !/^\d+$/.test(offset) || Number(offset) > items.length) {
        throw Object.assign(new Error("Invalid or expired cursor"), { code: "INVALID_CURSOR" });
    }
    const result = { view, items: [] };
    let index = Number(offset);
    let remaining = 30 * 1024;
    while (index < items.length && result.items.length < limit) {
        remaining -= Buffer.byteLength(JSON.stringify(items[index])) + 1;
        if (remaining < 0) break;
        result.items.push(items[index++]);
    }
    if (index < items.length) {
        if (!result.items.length) throw new Error("Catalog item too large");
        result.nextCursor = prefix + index;
    }
    return result;
}

function projectPaths(project) {
    return [...project.roots, ...project.clusters, ...project.cards.map(c => c.dbPath),
        ...project.snapshots, project.selectedClusterPath].filter(Boolean);
}
function contains(root, file) {
    if (typeof file !== "string" || !isAbsolute(file)) return false;
    const part = relative(root, file);
    return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

// Normalize imported aliases for metadata comparisons only. Authorization always
// inspects the actual file and root separately, including nested symlinks.
async function resolvePaths(paths) {
    const entries = await Promise.all(paths.map(inspect));
    const aliases = [];
    for (const [i, entry] of entries.entries()) {
        if (entry && !same(paths[i], entry.path)) aliases.push({ root: paths[i], path: entry.path });
    }
    aliases.sort((a, b) => b.root.length - a.root.length);
    const canonical = file => {
        const alias = aliases.find(({ root }) => contains(root, file));
        return alias ? join(alias.path, relative(alias.root, file)) : file;
    };
    return { entries: entries.filter(Boolean), canonical };
}

const schemaSql = `SELECT lower(name) name FROM sqlite_master WHERE type='table'
    AND lower(name) IN ('slice','thread','task','overlap_analysis')`;

const historySql = `SELECT p.id projectId,p.projectName,p.fileName,p.fileId projectFileIds,
    f.parseFilePath,f.fileId,f.rankId,f.clusterPath,f.type
    FROM project_explorer p LEFT JOIN parse_file_info f ON f.projectExplorerId=p.id
    ORDER BY p.id DESC,f.id`;

async function discover(project, role, signal, pathPrefix) {
    const records = new Map();
    const stems = new Map();
    const queue = projectPaths(project);
    const seen = new Set();
    let remaining = 4096;
    let entries = 8192;
    let truncated = false;
    const { entries: rootEntries, canonical } = await resolvePaths(queue.slice(0, remaining));
    const insideProject = target => rootEntries.some(root => contains(root.path, target));
    const roots = new Set(project.roots.map(root => pathKey(canonical(root))));
    const cards = project.cards.map(card => ({ ...card, dbPath: canonical(card.dbPath) }));
    const prefix = pathPrefix && pathKey(canonical(pathPrefix));
    for (const file of queue) {
        signal?.throwIfAborted();
        if (--remaining < 0) {
            truncated = true;
            break;
        }
        const entry = await inspect(file);
        if (!entry || seen.has(pathKey(entry.path))) continue;
        const { path, identity, stat } = entry;
        seen.add(pathKey(path));
        if (stat.isDirectory()) {
            if (path === parse(path).root) continue;
            const dir = await opendir(path).catch(() => undefined);
            if (!dir) continue;
            for await (const child of dir) {
                signal?.throwIfAborted();
                if (queue.length >= 4096 || --entries < 0) {
                    truncated = true;
                    break;
                }
                const full = join(path, child.name);
                if (child.isSymbolicLink()) {
                    const resolved = await inspect(full);
                    if (!resolved || !insideProject(resolved.path)) continue;
                    if (resolved.stat.isDirectory() || /\.(db|sqlite3?|jsonl?|bin|pkl|csv|txt|log|trace|pb|py|cpp|h|c|yaml)$/i.test(resolved.path)) {
                        queue.push(resolved.path);
                    }
                    continue;
                }
                if (child.isDirectory() || /\.(db|sqlite3?|jsonl?|bin|pkl|csv|txt|log|trace|pb|py|cpp|h|c|yaml)$/i.test(child.name)) {
                    queue.push(full);
                }
            }
            continue;
        }
        if (jsonTrace(path)) {
            const db = join(dirname(path), basename(path).split(".")[0] + "_mindstudio_insight_data.db");
            const key = pathKey(db);
            stems.set(key, (stems.get(key) ?? 0) + 1);
            queue.push(db);
        }
        const isRoot = roots.has(pathKey(path));
        if (!path.includes(".msinsight") && (/\.pkl$/i.test(path) || isRoot || project.snapshots.some(p => same(canonical(p), path)))) {
            queue.push(path + ".msinsight");
        }
        if (prefix && !pathKey(path).startsWith(prefix)) continue;
        const card = cards.find(c => same(c.dbPath, path));
        const candidate = /.+_mindstudio_insight_data\.db$/i.test(basename(path));
        records.set(path, { filePath: path, fileKind: kind(path), projectKey: project.projectKey, role, identity,
            rankId: card?.rankId, unverified: candidate || Boolean(card?.unverified) || (!card && !isRoot) });
    }
    for (const item of records.values()) {
        if (stems.get(pathKey(item.filePath)) > 1) item.ambiguous = true;
    }
    return { files: [...records.values()], truncated };
}

export function createImportedDataCatalog({ projectScopeStore, pool, logPath }) {
    // Only host-confirmed projects grant access. History entries and caller hints never do.
    async function authorizePath(targetPath) {
        if (isSensitiveAnalysisPath(targetPath)) throw Object.assign(new Error("Forbidden path"), { code: "PATH_FORBIDDEN" });
        const { projects } = projectScopeStore.snapshot();
        const denied = () => Object.assign(new Error("File is outside imported projects"), { code: "OUT_OF_SCOPE" });
        if (!projects.length) throw denied();
        // inspectPath checks both the supplied path and its realpath, and pins file identity.
        const file = await inspectPath(targetPath).catch(error => {
            if (error.code === "PATH_FORBIDDEN") throw error;
            throw denied();
        });
        for (const project of projects) {
            const confirmed = projectScopeStore.get(project);
            if (!confirmed) continue;
            for (const root of projectPaths(confirmed)) {
                const entry = await inspect(root);
                if (!entry || !contains(entry.path, file.path)) continue;
                const checkScope = () => {
                    if (projectScopeStore.get(project) !== confirmed) throw denied();
                };
                checkScope();
                return { ...file, checkScope };
            }
        }
        throw denied();
    }

    async function readFile(input, signal) {
        const file = await authorizePath(input.filePath);
        const data = await readLocalFile({ ...input, filePath: file.path, expectedIdentity: file.identity, signal });
        file.checkScope();
        return data;
    }

    async function history(signal, canonical) {
        if (!logPath) return [];
        const dbPath = join(logPath, "system_memory.db");
        const db = await inspect(dbPath);
        if (!db?.identity) return [];
        const expectedIdentity = await sqliteIdentity(db.path, db.identity);
        const rows = [];
        for (let i = 0; i < 32; i++) {
            const result = await pool.query({ dbPath, expectedIdentity, sql: historySql + " LIMIT 201 OFFSET " + rows.length, signal });
            for (const row of result.rows) {
                if (!canonical) rows.push(row);
                else rows.push({ ...row, fileId: canonical(row.fileId), fileName: canonical(row.fileName),
                    parseFilePath: canonical(row.parseFilePath), rankId: canonical(row.rankId) });
            }
            if (!result.truncated) return rows;
            if (!result.rows.length) break;
        }
        throw new Error("Incomplete history index");
    }

    async function list({ view = "overview", projectKey, fileKind, pathPrefix, ...options }, signal) {
        const { projects, activeProjectKey, compareSet, scopeVersion } = projectScopeStore.snapshot();
        const historical = new Map();
        let historyIncomplete = false;
        const rows = await history(signal).catch(() => { historyIncomplete = true; return []; });
        for (const row of rows) {
            signal?.throwIfAborted();
            if (isSensitiveAnalysisPath(row.fileName)) continue;
            const key = "history_" + createHash("sha256").update(String(row.projectId)).digest("hex").slice(0, 16);
            if (!historical.has(key)) historical.set(key, { projectKey: key, projectName: row.projectName,
                roots: [row.fileName], clusters: [], cards: [], snapshots: [], historical: true });
            const p = historical.get(key);
            for (const file of [row.fileId, row.clusterPath, ...String(row.projectFileIds ?? "").split(",")]) {
                if (!isSensitiveAnalysisPath(file)) p.roots.push(file);
            }
        }
        const all = [...projects, ...historical.values()];
        if (view === "overview") return { view, activeProjectKey, scopeVersion, compareSet, projectCount: all.length, historyIncomplete };
        const items = [];
        let truncated = false;
        for (const project of all) {
            if (projectKey && projectKey !== project.projectKey) continue;
            const role = compareSet?.enabled && project.projectKey === compareSet.baselineProjectKey ? "baseline"
                : compareSet?.enabled && project.projectKey === compareSet.comparisonProjectKey ? "comparison" : "primary";
            if (view === "projects") {
                const { projectName, generation, parseState, dataFormat, historical } = project;
                items.push({ projectKey: project.projectKey, projectName, role, generation, parseState, dataFormat, historical });
            } else {
                const result = await discover(project, role, signal, pathPrefix);
                truncated ||= result.truncated;
                items.push(...result.files.filter(f => !fileKind || f.fileKind === fileKind));
            }
        }
        const result = { ...page(items, { view, ...options }), historyIncomplete };
        if (truncated) {
            result.truncated = true;
            result.hint = "目录遍历达到上限，文件列表不完整，未列出不代表文件不存在。";
        }
        return result;
    }

    // Capture evidence at send, not when the model later supplies a dbPath.
    async function capture(selections, signal) {
        if (selections.length !== 1) return;
        const [selection] = selections;
        const { source, evidenceState, viewKey } = selection;
        if (evidenceState !== "live" || !["timeline.slice", "timeline.freeAttribution"].includes(viewKey) ||
            source.parseState !== "ready" || source.targets.length !== 1 ||
            !["db", "text", "mixed", "unknown"].includes(source.dataFormat) || (source.targetScope && source.targetScope !== "single")) return;
        const [target] = source.targets;
        if (target.merged || target.derived || target.unverified || ["cluster", "aux"].includes(target.role)) return;
        const project = projectScopeStore.get(target);
        if (project?.parseState !== "ready") return;
        const { rankId, sourceHint } = target;
        const cards = project.cards.filter(c => rankId == null || rankId === c.rankId);
        if (cards.length > 1 || cards[0]?.unverified) return;
        const { canonical } = await resolvePaths([...project.roots, ...project.cards.map(c => c.dbPath)]);
        const roots = project.roots.map(canonical);
        const direct = roots.filter(sqlite);
        const candidate = cards[0]?.dbPath ?? (rankId && sourceHint ? sourceHint : direct.length === 1 ? direct[0] : undefined);
        if (!candidate || !sqlite(candidate)) return;
        const file = await inspect(candidate);
        if (!file?.identity) return;
        const dbPath = file.path;
        if (!["text_db", "native_db"].includes(kind(dbPath))) return;
        if (rankId && project.cards.some(c => c.rankId !== rankId && same(canonical(c.dbPath), dbPath))) return;
        const traces = roots.filter(jsonTrace);
        let original;
        if ((traces.length && traces.length === project.roots.length) ||
            /.+_mindstudio_insight_data\.db$/i.test(basename(dbPath)) || (sourceHint && jsonTrace(sourceHint))) {
            // A stem alone is not proof: step.1.json and step.2.json share a materialized filename.
            if (!cards.length || !traces.length) return;
            const proofs = (await history(signal, canonical)).filter(r => same(r.fileId, dbPath) && r.type === 3);
            if (proofs.length !== 1 || !traces.some(p => same(p, proofs[0].fileName)) ||
                !same(proofs[0].fileName, proofs[0].parseFilePath) || !same(proofs[0].rankId, proofs[0].fileName)) return;
            original = proofs[0].fileName;
            if (traces.filter(p => same(dirname(p), dirname(original)) &&
                basename(p).split(".")[0] === basename(original).split(".")[0]).length !== 1) return;
        }
        if (sourceHint && !same(sourceHint, candidate)) {
            const hint = (await inspect(sourceHint))?.path ?? canonical(sourceHint);
            if (!same(hint, dbPath) && !same(original, hint)) return;
        }
        signal?.throwIfAborted();
        const identity = await sqliteIdentity(file.path, file.identity);
        if (rankId && sourceHint && !original) {
            // Cluster's selected rank is only a cache. Check this card, not an unrelated selected one.
            const inside = path => roots.some(root => contains(root, path));
            const links = (await history(signal, canonical)).filter(r => (r.type === 3 || r.type === 6) &&
                (r.rankId === rankId || same(r.fileId, file.path)) && (inside(r.fileName) || inside(r.parseFilePath)));
            if (links.some(r => r.rankId !== rankId || !same(r.fileId, file.path))) return;
            if (!cards.length) {
                const directFile = direct.some(p => same(p, file.path));
                const textFolder = kind(file.path) === "text_db" && roots.some(p => same(p, dirname(file.path)));
                if (!inside(file.path) || (!links.length && !directFile && !textFolder)) return;
            }
        } else if (!cards.length && (rankId || project.cards.length || direct.length !== 1)) return;

        let format = source.dataFormat;
        if (rankId || !["db", "text"].includes(format)) {
            const schema = await pool.query({ dbPath: file.path, expectedIdentity: identity, sql: schemaSql, signal });
            const tables = new Set(schema.rows.map(row => row.name));
            const text = tables.has("slice") && tables.has("thread");
            const native = tables.has("task") || tables.has("overlap_analysis");
            if (schema.truncated || text === native || (native && kind(file.path) === "text_db")) return;
            format = text ? "text" : "db";
        }
        if (![source.dataFormat, project.dataFormat].every(value => [format, "mixed", "unknown"].includes(value))) return;
        if (selection.variant && selection.variant !== (format === "text" ? "materialized_db" : "native_db")) return;
        if (signal?.aborted || projectScopeStore.get(target) !== project) return;
        // Turn storage replaces selection with the frozen UI copy. Preserve the schema
        // finding separately; do not rewrite the evidence the user sent.
        return { selection, format, dbPath: file.path, identity, project };
    }

    async function query({ dbPath, sql, maxRows, selectionId }, turn, signal) {
        const file = await authorizePath(dbPath);
        const proof = turn?.proof;
        const usable = proof && (!selectionId || proof.selection.id === selectionId) && same(file.path, proof.dbPath)
            && projectScopeStore.get(proof.selection.source.targets[0]) === proof.project;
        const request = { dbPath: file.path, authorizedIdentity: file.identity, sql, maxRows, signal };
        if (usable) {
            const { selection, format } = proof;
            request.expectedIdentity = proof.identity;
            request.selection = { ...selection, source: { ...selection.source, dataFormat: format } };
        }
        const data = usable ? await pool.batchQuery(request) : await pool.query(request);
        file.checkScope();
        if (usable && projectScopeStore.get(proof.selection.source.targets[0]) !== proof.project) delete data.selectionChecks;
        if (!data.selectionChecks) data.verification = "未建立同源证明。自动核验仅适用于单个未合并的实时 Timeline 选区，且数据须已就绪、来源须已确认。";
        return data;
    }

    return { list, capture, query, readFile };
}

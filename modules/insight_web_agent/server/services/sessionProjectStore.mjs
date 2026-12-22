import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const validProject = project => typeof project?.name === "string" && typeof project.path === "string";
const hasProjectIdentity = project => project.name.trim() !== "" && project.path.trim() !== "";

export const createSessionProjectStore = rootDir => {
    const file = join(rootDir, "session-projects-lite.json");
    const key = (agent, sessionId) => JSON.stringify([agent, sessionId]);
    let bindings = new Map();
    let unavailable = false;
    try {
        const entries = JSON.parse(readFileSync(file, "utf8"));
        if (!Array.isArray(entries) || entries.some(entry => !Array.isArray(entry) || typeof entry[0] !== "string" || !validProject(entry[1]))) {
            throw new Error("Invalid session projects");
        }
        // Older clients could persist a profile ID with no project path.
        bindings = new Map(entries.filter(([, project]) => hasProjectIdentity(project)));
    } catch (error) {
        unavailable = error.code !== "ENOENT";
    }
    const persist = (id, project) => {
        const next = new Map(bindings);
        if (project) next.set(id, project);
        else next.delete(id);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            writeFileSync(temporary, JSON.stringify([...next]), { flag: "wx", mode: 0o600 });
            renameSync(temporary, file);
            bindings = next;
        } finally {
            rmSync(temporary, { force: true });
        }
    };
    const check = (agent, sessionId, project) => {
        if (unavailable || !validProject(project)) return { error: "project_unavailable", status: 409 };
        const bound = bindings.get(key(agent, sessionId));
        if (bound && (bound.name !== project.name || bound.path !== project.path)) {
            return { error: "project_mismatch", status: 409, messageParams: { project: bound.name } };
        }
    };
    return {
        check,
        describe(agent, sessionId) {
            const project = bindings.get(key(agent, sessionId));
            return project ? { projectName: project.name, projectPath: project.path } : {};
        },
        bind(agent, sessionId, project) {
            const conflict = check(agent, sessionId, project);
            if (conflict) return conflict;
            const id = key(agent, sessionId);
            if (!bindings.has(id) && hasProjectIdentity(project)) {
                try {
                    persist(id, { name: project.name, path: project.path });
                } catch {
                    return { error: "project_unavailable", status: 409 };
                }
            }
            return undefined;
        },
        remove(agent, sessionId) {
            const id = key(agent, sessionId);
            if (!bindings.has(id)) return;
            try {
                persist(id, undefined);
            } catch {
                console.warn("Failed to remove the deleted session's project binding");
            }
        },
    };
};

/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * Licensed under Mulan PSL v2. See http://license.coscl.org.cn/MulanPSL2.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { agentTitle } from "../acp/sessionAdapter.mjs";

const keyOf = (agentId, sessionId) => JSON.stringify([agentId, sessionId]);
const validId = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 2048;
export const validSessionTitle = (value) => typeof value === "string" && value.trim().length > 0
    && [...value.trim()].length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value);

/** App-owned titles: ACP has no universally available rename operation. */
export const createSessionTitleStore = async ({ filePath, hiddenPromptTexts = [] }) => {
    let titles = new Map();
    let loadError;
    let queue = Promise.resolve();
    try {
        const document = JSON.parse(await readFile(filePath, "utf8"));
        if (document?.version !== 1 || !Array.isArray(document.titles) || document.titles.length > 10_000) throw new Error("Invalid title store");
        for (const entry of document.titles) {
            if (!validId(entry?.agentId) || !validId(entry?.sessionId) || !validSessionTitle(entry?.title)) throw new Error("Invalid title entry");
            const key = keyOf(entry.agentId, entry.sessionId);
            if (titles.has(key)) throw new Error("Duplicate title entry");
            // Let replay replace resource previews cached by older versions.
            if (entry.generated === true && !agentTitle(entry.title, entry.sessionId, hiddenPromptTexts)) continue;
            titles.set(key, { agentId: entry.agentId, sessionId: entry.sessionId, title: entry.title.trim(), generated: entry.generated === true });
        }
    } catch (error) {
        if (error.code !== "ENOENT") {
            titles = new Map();
            loadError = error;
            // Preserve unreadable/corrupt files; never replace them with an empty map.
            console.warn("Session title store could not be read; renaming is unavailable");
        }
    }
    const update = (agentId, sessionId, change) => {
        const operation = queue.then(async () => {
            if (loadError) throw new Error("Session title store is unavailable");
            if (!validId(agentId) || !validId(sessionId)) throw new Error("Invalid session title");
            const key = keyOf(agentId, sessionId);
            const current = titles.get(key);
            const entry = change(current);
            if (entry === current) return current?.title;
            const next = new Map(titles);
            if (entry) next.set(key, entry);
            else next.delete(key);
            if (next.size > 10_000) {
                const oldest = [...next].find(([, value]) => value.generated);
                if (!oldest) throw new Error("Session title capacity reached");
                next.delete(oldest[0]);
            }
            await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
            const temporary = `${filePath}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, JSON.stringify({ version: 1, titles: [...next.values()] }), { encoding: "utf8", mode: 0o600, flag: "wx" });
                await rename(temporary, filePath);
            } finally {
                await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") console.warn("Session title temporary file cleanup failed"); });
            }
            titles = next;
            return entry?.title;
        });
        queue = operation.catch(() => {});
        return operation;
    };
    return {
        resolve(agentId, sessionId, fallback) {
            const entry = titles.get(keyOf(agentId, sessionId));
            if (entry && !entry.generated) return entry.title;
            // Two-argument lookups check for a manual rename, which locks out agent updates.
            if (fallback === undefined) return undefined;
            return agentTitle(fallback, sessionId, hiddenPromptTexts) ?? entry?.title;
        },
        set(agentId, sessionId, value, { generated = false } = {}) {
            return update(agentId, sessionId, current => {
                if (!validSessionTitle(value)) throw new Error("Invalid session title");
                // Check inside the write queue so a late first prompt cannot undo a rename.
                if (generated && (current || !agentTitle(value, sessionId, hiddenPromptTexts))) return current;
                return { agentId, sessionId, title: value.trim(), generated };
            });
        },
        remove(agentId, sessionId) {
            return update(agentId, sessionId, () => undefined);
        },
    };
};

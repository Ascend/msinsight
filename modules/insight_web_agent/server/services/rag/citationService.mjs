/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const citationPattern = /\[\[cite:(r_[0-9a-f-]{36}_[1-9][0-9]*)\]\]/g;
const safeId = /^r_[0-9a-f-]{36}_[1-9][0-9]*$/;
const validSource = (source) => source && safeId.test(source.citationId)
    && ["docName", "title", "section", "repositoryUrl", "sourcePath", "sourceCommit"].every((key) => typeof source[key] === "string")
    && ["package", "derived", "unavailable"].includes(source.sourceUrlOrigin)
    && (source.sourceUrl === null || typeof source.sourceUrl === "string");
const sessionKey = (id) => createHash("sha256").update(id).digest("hex");
// History messages come from several agents; a non-array `content` must drop citations, not throw,
// because restoreMessage runs inside the session-load path where a throw discards loaded history.
const messageText = (message) => (Array.isArray(message.content) ? message.content : [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");

// Read one receipt snapshot written by capture(). Returns the validated source, or undefined.
// Only the current session's own directory is consulted; cross-session IDs never resolve.
const readSnapshot = async (storeDir, sessionId, id) => {
    if (!safeId.test(id)) return undefined;
    try {
        const saved = JSON.parse(await readFile(join(storeDir, sessionKey(sessionId), `${id}.json`), "utf8"));
        if (saved.schemaVersion !== "1.0" || saved.sessionId !== sessionId) return undefined;
        if (saved.source?.citationId !== id || !validSource(saved.source)) return undefined;
        return saved.source;
    } catch { return undefined; }
};

export const createCitationService = ({ state, eventBus, storeDir }) => {
    const publish = (sessionId, message, sources) => {
        message.citations = { ...message.citations, ...Object.fromEntries(sources.map((source) => [source.citationId, source])) };
        eventBus.broadcast({ type: "message_citations", sessionId, id: message.id, citations: message.citations });
    };
    return {
        capture(sessionId, isCurrent = () => true) {
            const context = state.sessionContexts.get(sessionId);
            const message = context?.messages.at(-1);
            const active = () => isCurrent() && state.sessionContexts.get(sessionId) === context && context?.pendingPrompt
                && !context.replayingHistory && !context.refreshingConfigOnly
                && context.messages.at(-1) === message && message?.role === "assistant" && !message.completionStatus;
            if (!active()) return undefined;
            return async (result, internal) => {
                if (!result.sources.length) return;
                if (!active()) return;
                const directory = join(storeDir, sessionKey(sessionId));
                await mkdir(directory, { recursive: true });
                for (const source of result.sources) {
                    if (!safeId.test(source.citationId)) throw new Error("Invalid citation identity");
                    const ordinal = Number(source.citationId.split("_").at(-1)) - 1;
                    const evidence = internal.retrievedChunks[ordinal];
                    const snapshot = {
                        schemaVersion: "1.0", sessionId, messageId: message.id,
                        packageSha256: internal.packageSha256 ?? null,
                        docId: evidence.docId, chunkId: evidence.chunkId, source,
                    };
                    await writeFile(join(directory, `${source.citationId}.json`), JSON.stringify(snapshot), { encoding: "utf8", flag: "wx", mode: 0o600 });
                }
                if (active()) publish(sessionId, message, result.sources);
            };
        },
        async finalizeMessage(sessionId, message) {
            const text = messageText(message);
            const referenced = [...new Set([...text.matchAll(citationPattern)].map((match) => match[1]))];
            if (!referenced.length) return;
            const ids = [];
            const recovered = [];
            for (const id of referenced) {
                if (Object.hasOwn(message.citations ?? {}, id)) { ids.push(id); continue; }
                // A later turn may cite evidence retrieved earlier in the same session. Accept it only
                // if this session holds a validated snapshot for it; bindings stay keyed by this
                // turn's exact text, so a fabricated or cross-session ID still fails.
                const source = await readSnapshot(storeDir, sessionId, id);
                if (!source) continue;
                message.citations = { ...message.citations, [id]: source };
                ids.push(id);
                recovered.push(source);
            }
            if (!ids.length) return;
            const directory = join(storeDir, sessionKey(sessionId), "messages");
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, `${sessionKey(text)}.json`), JSON.stringify({ sessionId, ids }), { encoding: "utf8", flag: "wx", mode: 0o600 })
                .catch((error) => { if (error.code !== "EEXIST") throw error; });
            // The live prompt path only published receipts seen during this turn. Sources recovered
            // from earlier turns must be pushed too, or the UI keeps them as unverified.
            if (recovered.length) publish(sessionId, message, recovered);
        },
        // Drop this session's receipt snapshots when the session is deleted. Best-effort: a
        // locked or already-missing directory must not fail the session deletion itself.
        async discardSession(sessionId) {
            const id = String(sessionId ?? "").trim();
            if (!id) return;
            await rm(join(storeDir, sessionKey(id)), { recursive: true, force: true })
                .catch((error) => console.warn(`Citation store cleanup failed: ${error.code ?? "unknown"}`));
        },
        async restoreMessage(sessionId, message, { broadcast = true } = {}) {
            if (message.role !== "assistant") return;
            const text = messageText(message);
            const ids = [...new Set([...text.matchAll(citationPattern)].map((match) => match[1]))];
            if (!ids.length) return;
            let binding;
            try {
                binding = JSON.parse(await readFile(join(storeDir, sessionKey(sessionId), "messages", `${sessionKey(text)}.json`), "utf8"));
                if (binding.sessionId !== sessionId || !Array.isArray(binding.ids)) return;
            } catch { return; }
            const sources = [];
            for (const id of ids) {
                if (!binding.ids.includes(id)) continue;
                if (message.citations?.[id]) continue;
                const source = await readSnapshot(storeDir, sessionId, id);
                if (source) sources.push(source);
                /* Missing receipts remain unverified rather than using the active pack. */
            }
            if (sources.length && messageText(message) === text) {
                if (broadcast) publish(sessionId, message, sources);
                else message.citations = { ...message.citations, ...Object.fromEntries(sources.map((source) => [source.citationId, source])) };
            }
        },
    };
};

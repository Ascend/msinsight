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
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { projectSelection } from "./selectionProjection.mjs";

const TTL = 24 * 60 * 60 * 1000;
const hash = value => createHash("sha256").update(value).digest("hex");
const keyOf = (agent, sessionId) => JSON.stringify([agent, sessionId]);
const textHash = text => hash(text.trim());
const conflict = { status: 409, error: "SEND_CONFLICT", code: "SEND_CONFLICT" };

export const frozenRequestDigest = request => hash(JSON.stringify(request, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value));

async function load(file) {
    try {
        const value = JSON.parse(await readFile(file, "utf8"));
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn("Selection receipt store could not be read; starting with empty state");
        }
        return {};
    }
}

async function replace(file, payload) {
    const temp = file + "." + randomUUID() + ".tmp";
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    try {
        await writeFile(temp, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
        await rename(temp, file);
    } finally {
        await rm(temp, { force: true }).catch(() => {});
    }
}

const list = value => Array.isArray(value) ? value : [];
const entries = value => list(value).filter(item => Array.isArray(item) && typeof item[0] === "string");
const hasRefs = turn => Array.isArray(turn?.inlineRefs) && turn.inlineRefs.length &&
    turn.inlineRefs.every(ref => ref && typeof ref === "object" && !Array.isArray(ref));
const hasGuide = turn => ["memory-tuning-assistant", "slow-card-analysis-assistant", "rag"].includes(turn?.guideId);

// Keep v1 read-only. The new document contains receipts and display tags, not prompt bodies or turn tokens.
export async function createPromptStore({ filePath, now = Date.now } = {}) {
    const saved = filePath ? await load(filePath + ".v2") : {};
    const history = new Map();
    for (const [key, turns] of entries(saved.history)) {
        if (!Array.isArray(turns)) continue;
        const valid = turns.filter(t => (hasRefs(t) || hasGuide(t)) &&
            typeof t.messageId === "string" && typeof t.textHash === "string");
        if (valid.length || !turns.length) history.set(key, valid);
    }
    const receipts = new Map();
    for (const [id, entry] of entries(saved.receipts)) {
        if (typeof entry?.agent !== "string" || typeof entry.owner !== "string" ||
            typeof entry.digest !== "string" || !Number.isFinite(entry.started)) continue;
        const { result } = entry;
        // Keep an intact reservation even when the acknowledgement is damaged.
        if (result && (result.ok !== true || typeof result.sessionId !== "string" || typeof result.messageId !== "string")) {
            delete entry.result;
        }
        receipts.set(id, entry);
    }
    const pending = new Map();
    const legacy = new Map();
    if (filePath) {
        const old = await load(filePath);
        for (const entry of list(old.sessions)) {
            if (typeof entry?.agentId !== "string" || typeof entry.sessionId !== "string") continue;
            const turns = list(entry.turns).filter(t => hasRefs(t) && Number.isSafeInteger(t.turnIndex) &&
                (!t.binding || (typeof t.binding.messageId === "string" && typeof t.binding.textHash === "string")));
            if (turns.length) legacy.set(keyOf(entry.agentId, entry.sessionId), turns);
        }
    }
    let writes = Promise.resolve();
    const prune = () => {
        for (const [id, entry] of receipts) if (!pending.has(id) && now() - entry.started >= TTL) receipts.delete(id);
    };
    prune();
    function persist() {
        if (!filePath) return;
        const save = () => replace(filePath + ".v2", { version: 2, receipts: [...receipts], history: [...history] })
            .catch(() => console.warn("Selection receipt persistence failed"));
        writes = writes.then(save, save);
        return writes;
    }

    function status(sendId, agent) {
        prune();
        const entry = receipts.get(sendId);
        if (!entry || entry.agent !== agent || entry.rejected) return { status: "not_found" };
        if (!entry.result) return { status: "pending" };
        const { sessionId, messageId, traceId } = entry.result;
        return { status: "accepted", sessionId, messageId, ...(traceId && { traceId }) };
    }

    function send({ agent, text, options }, dispatch) {
        const { sendId, sessionId } = options;
        if (!sendId) return dispatch();
        prune();
        const digest = frozenRequestDigest({ text, options });
        const owner = sessionId ?? "";
        const prior = receipts.get(sendId);
        if (prior) {
            if (prior.agent !== agent || prior.owner !== owner || prior.digest !== digest) return Promise.resolve(conflict);
            // A persisted pending reservation after a crash is indeterminate, never resend it.
            if (pending.has(sendId)) return pending.get(sendId);
            if (!prior.rejected) return Promise.resolve(prior.result ?? { status: 202, pending: true });
        }
        const entry = { agent, owner, digest, started: now() };
        receipts.set(sendId, entry);
        const task = Promise.resolve().then(async () => {
            await persist();
            const result = await dispatch();
            if (result.ok) {
                const { sessionId, messageId, traceId } = result;
                entry.result = { ok: true, sessionId, messageId, ...(traceId && { traceId }) };
                entry.started = now();
            }
            return result;
        }).finally(async () => {
            // Retain the digest on pre-dispatch failure. A scope resync may retry the
            // identical frozen payload but must not silently substitute another one.
            if (!entry.result) entry.rejected = true;
            try {
                await persist();
            } finally {
                pending.delete(sendId);
            }
        });
        pending.set(sendId, task);
        return task;
    }

    function record(agent, sessionId, message, text, sendId) {
        if (!hasRefs(message) && !hasGuide(message)) return;
        const key = keyOf(agent, sessionId);
        const turns = history.get(key) ?? [];
        turns.push({ messageId: message.id, textHash: textHash(text),
            ...(hasRefs(message) && { inlineRefs: structuredClone(message.inlineRefs) }),
            ...(hasGuide(message) && { guideId: message.guideId }),
        });
        history.set(key, turns.slice(-500));
        // Plain guide prompts have no receipt whose final write would flush the history.
        if (!sendId && hasGuide(message)) return persist();
    }

    function hydrateMessages(agent, sessionId, messages) {
        const key = keyOf(agent, sessionId);
        const turns = history.get(key) ?? [];
        const old = history.has(key) && !turns.length ? [] : legacy.get(key) ?? [];
        let index = 0;
        return messages.map(message => {
            if (message.role !== "user") return message;
            const turnIndex = index++;
            const text = typeof message.content === "string" ? message.content :
                message.content.filter(b => b.type === "text").map(b => b.text).join("");
            const digest = textHash(text);
            const exact = turns.find(t => t.messageId === message.id);
            const item = exact ?? old.find(t => t?.turnIndex === turnIndex);
            const binding = exact ?? item?.binding;
            if (!item || (binding && binding.textHash !== digest)) return message;
            const restored = hasGuide(exact) ? { ...message, guideId: exact.guideId } : message;
            if (!hasRefs(item)) return restored;
            try {
                return { ...restored, id: binding?.messageId ?? message.id, inlineRefs: projectSelection(item.inlineRefs) };
            } catch {
                return restored;
            }
        });
    }

    async function clearSession(agent, sessionId) {
        const key = keyOf(agent, sessionId);
        history.set(key, []);
        legacy.delete(key);
        // An accepted send must not create a new session on a delayed retry, even after deletion.
        await persist();
    }

    return { status, send, record, hydrateMessages, clearSession };
}

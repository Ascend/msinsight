/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { capabilityError } from "../capability-center/registry.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const unavailable = () => capabilityError("CONTEXT_UNAVAILABLE", "No active prompt owns this action. Retry in the original session.");

// Only a completed tool result can bind a shared-connection call. Never inspect assistant prose.
const receiptFrom = (value, depth = 0) => {
    if (!value || depth > 6) return;
    if (typeof value === "string") {
        if (!value.includes("actionReceipt")) return;
        try { return receiptFrom(JSON.parse(value), depth + 1); } catch { return; }
    }
    if (typeof value !== "object") return;
    if (typeof value.actionReceipt === "string" && typeof value.sessionId === "string") return value;
    const children = Array.isArray(value) ? value : [value.output, value.content, value.structuredContent, value.result, value.text];
    for (const child of children) {
        const id = receiptFrom(child, depth + 1);
        if (id) return id;
    }
};

export const createSessionActionStore = ({ rootDir, state, projectStore }) => {
    const pending = new Map();
    const slowCardTurns = new WeakSet();
    const directory = agent => join(rootDir, ".msinsight_actions", digest(agent));
    const filename = sessionId => `${digest(sessionId)}.json`;
    const file = (agent, sessionId) => join(directory(agent), filename(sessionId));
    const read = (agent, sessionId) => {
        try {
            const document = JSON.parse(readFileSync(file(agent, sessionId), "utf8"));
            if (document.version !== 1 || document.agent !== agent || document.sessionId !== sessionId || !document.actions) {
                throw new Error("Invalid action file");
            }
            return document;
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
            return { version: 1, agent, sessionId, actions: {} };
        }
    };
    // One synchronous read/merge/rename per batch keeps concurrent calls in this Host serialized.
    const save = (agent, sessionId, actions, boundProject) => {
        const path = file(agent, sessionId);
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
            const document = read(agent, sessionId);
            const project = boundProject ?? projectStore.describe(agent, sessionId);
            for (const action of actions) {
                document.actions[action.actionId] = { ...action, ...project };
            }
            mkdirSync(directory(agent), { recursive: true });
            writeFileSync(temporary, JSON.stringify(document), { flag: "wx", mode: 0o600 });
            renameSync(temporary, path);
        } catch {
            throw capabilityError("STORE_UNAVAILABLE", "Unable to save the session actions.");
        } finally { rmSync(temporary, { force: true }); }
    };
    const turn = id => {
        const context = state.sessionContexts.get(id);
        const message = context?.messages.at(-1);
        if (!state.runtimeReloading && context?.pendingPrompt && !context.collectingHistory && !context.replayingHistory &&
            !context.refreshingConfigOnly && message?.role === "assistant" && !message.completionStatus) return message;
    };
    const prune = () => {
        for (const [id, record] of pending) if (Date.now() >= record.expires) pending.delete(id);
    };
    const persist = (id, record) => {
        save(record.agent, record.sessionId, record.actions, record.project);
        pending.delete(id);
    };
    const readActions = (agent, sessionId, ids) => {
        prune();
        for (const [id, record] of pending) {
            if (record.confirmed && record.agent === agent && record.sessionId === sessionId &&
                record.actions.some(action => ids.includes(action.actionId))) persist(id, record);
        }
        return read(agent, sessionId).actions;
    };
    return {
        async reconcile(agent, visibleIds, listAll) {
            let entries;
            try {
                entries = await readdir(directory(agent), { withFileTypes: true });
            } catch (error) {
                if (error.code === "ENOENT") return;
                throw error;
            }
            const candidates = new Set(entries.filter(entry => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name))
                .map(entry => entry.name));
            const protect = ids => {
                for (const id of ids) candidates.delete(filename(id));
            };
            protect(visibleIds);
            protect(state.sessionContexts.keys());
            if (!candidates.size) return;
            const allIds = await listAll();
            if (!allIds || state.activeAgentName !== agent || state.runtimeReloading) return;
            for (const id of visibleIds) if (!allIds.has(id)) return;
            protect(allIds);
            protect(state.sessionContexts.keys());
            for (const name of candidates) rmSync(join(directory(agent), name), { force: true });
        },
        markSlowCardTurn(assistant) { slowCardTurns.add(assistant); },
        capture({ trustedSession, sessionId }) {
            const agent = state.activeAgentName;
            const owner = turn(sessionId);
            if (!agent || !owner) throw unavailable();
            return {
                slowCard: slowCardTurns.has(owner),
                register(actions) {
                    if (state.activeAgentName !== agent || turn(sessionId) !== owner) throw unavailable();
                    if (trustedSession) {
                        save(agent, sessionId, actions);
                        return;
                    }
                    prune();
                    if (pending.size >= 128) throw unavailable();
                    const id = randomUUID();
                    pending.set(id, { agent, sessionId, owner, actions, expires: Date.now() + 60000 });
                    return id;
                },
            };
        },
        consume(sessionId, source, tool) {
            if (!pending.size || tool.status !== "completed") return;
            const name = source.name ?? source.toolName ?? source.tool_name ?? tool.name;
            if (!/(?:^|[.:_/-])(?:create_action|execute)$/.test(name)) return;
            prune();
            const receipt = receiptFrom([source.rawOutput, source.raw_output, source.output, source.content, tool.output]);
            if (receipt?.sessionId !== sessionId) return;
            const id = receipt.actionReceipt;
            const record = pending.get(id);
            if (!record || record.agent !== state.activeAgentName || record.sessionId !== sessionId ||
                turn(sessionId) !== record.owner) return;
            try {
                if (!record.confirmed) {
                    record.project = projectStore.describe(record.agent, sessionId) ?? {};
                    record.confirmed = true;
                    record.expires = Date.now() + 60000;
                }
                persist(id, record);
            }
            catch {
                if (!record.confirmed || record.retryScheduled) return;
                record.retryScheduled = true;
                console.warn("Failed to persist session actions from ACP receipt, retrying");
                setTimeout(() => {
                    if (pending.get(id) !== record || Date.now() >= record.expires) return;
                    try { persist(id, record); }
                    catch { console.warn("Session actions will retry on lookup"); }
                }, 1000).unref();
            }
        },
        resolve(agent, sessionId, ids) {
            const actions = readActions(agent, sessionId, ids);
            return ids.filter(id => Object.hasOwn(actions, id)).map(id => actions[id]);
        },
        reportActions({ trustedSession, sessionId }, ids, sourceId) {
            if (!trustedSession) {
                throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Shared MCP requires a complete actions array for this report revision. Reference only IDs from that array.");
            }
            if (!turn(sessionId)) throw unavailable();
            const actions = readActions(state.activeAgentName, sessionId, ids);
            return ids.map(id => {
                const action = actions[id];
                if (!action || !sourceId || action.sourceId !== sourceId) {
                    throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Create report actions for the current session and data source.");
                }
                const { label, labelEn, command, args, context } = action;
                return { id, label, labelEn, command, args, context };
            });
        },
        remove(agent, sessionId) {
            for (const [id, record] of pending) if (record.agent === agent && record.sessionId === sessionId) pending.delete(id);
            try { rmSync(file(agent, sessionId), { force: true }); }
            catch { console.warn("Failed to remove session actions"); }
        },
        reset() { pending.clear(); },
    };
};

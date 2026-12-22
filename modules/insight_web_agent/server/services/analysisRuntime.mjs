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
import { join } from "node:path";
import { createImportedDataCatalog } from "./analysis/importedDataCatalog.mjs";
import { createProjectScopeStore } from "./analysis/projectScopeStore.mjs";
import { createSqliteWorkerPool } from "./analysis/sqliteWorkerPool.mjs";
import { normalizePrompt } from "./selectionProjection.mjs";
import { createSelectionTurns } from "./selectionTurns.mjs";
import { createPromptStore } from "./promptStore.mjs";

const failure = (code, status) => ({ error: code, code, status });

export async function createAnalysisRuntime({ rootDir, resourceDir, state, pool = createSqliteWorkerPool({ resourceDir }) }) {
    const turns = createSelectionTurns();
    const store = await createPromptStore({ filePath: rootDir && join(rootDir, "session-inline-refs.json") });
    const projects = createProjectScopeStore();
    const catalog = createImportedDataCatalog({ projectScopeStore: projects, pool, logPath: rootDir });

    // Register before store.send: even persisting the reservation can yield to cancel.
    const preparing = new Map();
    // Cancel can overtake a large POST while the HTTP router is still reading its body.
    const cancelledSendIds = new Map();
    function cancelPreparation(sessionId, sendId) {
        if (typeof sendId === "string" && sendId.length >= 16 && sendId.length <= 256 &&
            store.status(sendId, state.activeAgentName).status !== "accepted") {
            const now = Date.now();
            cancelledSendIds.delete(sendId);
            for (const [id, expires] of cancelledSendIds) {
                if (expires > now && cancelledSendIds.size < 2048) break;
                cancelledSendIds.delete(id);
            }
            cancelledSendIds.set(sendId, now + 120000);
        }
        for (const [controller, owner] of preparing) {
            if (sendId ? owner.sendId === sendId : sessionId && owner.sessionId === sessionId) controller.abort();
        }
    }

    function updateScope(input) {
        try {
            return projects.update(input);
        } catch (error) {
            return {
                ...failure(error.status ? error.message : "INVALID_PROJECT_SCOPE", error.status ?? 400),
                ...(typeof error.scopeVersion === "number" ? { scopeVersion: error.scopeVersion } : {}),
                ...(error.retired && { retired: error.retired }),
            };
        }
    }

    async function prompt(value, input, dispatch) {
        const text = String(value ?? "");
        const agent = state.activeAgentName;
        const generation = turns.generation;
        // null explicitly means no context at submission, not "read the next active project".
        const activeContext = state.activeContext ? Object.freeze(structuredClone(state.activeContext)) : null;
        let normalized;
        let options;
        try {
            options = structuredClone(input);
            normalized = normalizePrompt(text, options);
        } catch (error) {
            return failure(error.code ?? "INVALID_SELECTION", 400);
        }
        const { selections } = normalized;
        const liveTargets = selections.filter(s => s.evidenceState === "live").flatMap(s => s.source.targets);
        const { sendId, expectedAgent } = options;
        // A comparison may span several projects; its first target is not necessarily active.
        const names = new Set(liveTargets.map(target => projects.get(target)?.projectName));
        const projectName = options.project?.name || normalized.ambientContext.activeProjectName ||
            (names.size === 1 ? [...names][0] : undefined);
        const context = projectName && activeContext?.profileId === projectName ? activeContext : null;
        if (options.project?.name && normalized.ambientContext.activeProjectName &&
            options.project.name !== normalized.ambientContext.activeProjectName) normalized.ambientContext = {};
        const controller = new AbortController();
        const { signal } = controller;
        const validateOwner = () => {
            if (signal.aborted || cancelledSendIds.get(sendId) > Date.now()) {
                return failure("prompt_cancelled", 409);
            }
            if (expectedAgent !== agent || turns.generation !== generation || agent !== state.activeAgentName) {
                return failure("AGENT_CHANGED", 409);
            }
            if (state.runtimeReloading) {
                return { ...failure("agent_busy", 409), messageKey: "agent_reloading" };
            }
        };
        const validate = () => {
            const rejected = validateOwner();
            if (rejected) return rejected;
            const sources = liveTargets.map(target => projects.get(target));
            if (sources.some(source => !source)) return failure("PROJECT_SCOPE_MISSING", 409);
        };
        const rejected = validateOwner();
        if (rejected) return rejected;
        try {
            preparing.set(controller, { sessionId: String(options.sessionId ?? "").trim(), sendId: options.sendId });
            return await store.send({ agent, text, options }, async () => {
                const rejected = validate();
                if (rejected) return rejected;
                const proof = await Promise.race([
                    catalog.capture(selections, signal).catch(() => undefined),
                    new Promise(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
                ]);
                const toolsAvailable = agent === "msinsight-native" || Boolean(state.agentCapabilities?.mcp?.http);
                return validate() ?? dispatch(text, options, { ...normalized, agent, proof, validate, validateOwner, activeContext: context, toolsAvailable });
            });
        } catch {
            return failure("PROMPT_RECEIPT_FAILED", 503);
        } finally {
            preparing.delete(controller);
        }
    }

    return {
        turns, catalog, store, prompt, updateScope, cancelPreparation,
        status: id => store.status(id, state.activeAgentName),
        close() {
            turns.reset();
            pool.close();
        },
    };
}

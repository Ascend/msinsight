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
import { randomBytes } from "node:crypto";
import { toolErrorPolicy } from "../utils/toolErrorPolicy.mjs";
import { directoryEntry, INLINE_SELECTIONS_MAX_BYTES, OFFLINE_SELECTIONS_MAX_BYTES, jsonBytes } from "./selectionProjection.mjs";
import { page } from "./analysis/importedDataCatalog.mjs";
import { buildAnalysisGuidance, OFFLINE_DIRECTORY_GUIDANCE } from "../capability-center/analysisDefinitions.mjs";

const freeze = value => {
    if (value && typeof value === "object") {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
    }
    return value;
};

export function selectionBlock(turn, { attachments, ambientContext, toolsAvailable }, messageId, keepMessageId = false) {
    if (!turn && !keepMessageId && !Object.keys(ambientContext).length) return;
    const data = { messageId, ambientContext, attachments };
    if (turn) {
        const { immutableSelections, selectionTurnRef } = turn;
        data.selectionTurnRef = selectionTurnRef;
        const offline = toolsAvailable === false;
        const budget = offline ? OFFLINE_SELECTIONS_MAX_BYTES : INLINE_SELECTIONS_MAX_BYTES;
        const inline = jsonBytes(immutableSelections) <= budget;
        data.guidance = offline && !inline
            ? OFFLINE_DIRECTORY_GUIDANCE
            : buildAnalysisGuidance(immutableSelections, toolsAvailable);
        if (inline) {
            if (offline) data.warning = "当前 ACP 智能体未开启 HTTP MCP 工具，仅可使用本轮内嵌选区证据。";
            data.selections = immutableSelections;
        } else {
            data.directory = immutableSelections.map(directoryEntry);
            if (offline) data.warning = "当前 ACP 智能体未开启 HTTP MCP 工具，选区总量超过 32 KiB，本轮仅提供目录，未内嵌选区明细。";
            else data.paging = '选区超过 16 KiB，可调用 list_imported_data(view="selections", selectionTurnRef="' + selectionTurnRef + '") 按 nextCursor 继续翻页。';
        }
    }
    const body = JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
    return { type: "text", text: '<context ref="insight-selection://project">' + body + "</context>\n" };
}

export function createSelectionTurns() {
    const turns = new Map();
    let agentGeneration = 0;

    function open({ sessionId, messageId, selections, proof }) {
        if (!selections.length) return;
        const selectionTurnRef = randomBytes(32).toString("base64url");
        const immutableSelections = freeze(structuredClone(selections));
        const turn = {
            selectionTurnRef, agentGeneration, sessionId, messageId, immutableSelections,
            proof: proof && { ...proof, selection: immutableSelections[0] },
            abortController: new AbortController(), active: true,
        };
        turns.set(selectionTurnRef, turn);
        return turn;
    }

    function requireActive(ref, sessionId) {
        const turn = turns.get(ref);
        if (!turn?.active || turn.agentGeneration !== agentGeneration || (sessionId && sessionId !== turn.sessionId)) {
            throw Object.assign(new Error(toolErrorPolicy("CONTEXT_EXPIRED").message), { code: "CONTEXT_EXPIRED" });
        }
        return turn;
    }

    function close(turn) {
        if (!turn?.active) return;
        turn.active = false;
        turns.delete(turn.selectionTurnRef);
        turn.abortController.abort();
    }

    return {
        open, requireActive, close,
        get generation() { return agentGeneration; },
        closeSession(sessionId) {
            for (const turn of turns.values()) if (turn.sessionId === sessionId) close(turn);
        },
        reset() {
            agentGeneration++;
            for (const turn of turns.values()) close(turn);
        },
        list(input, sessionId) {
            const turn = requireActive(input.selectionTurnRef, sessionId);
            return page(turn.immutableSelections, input, turn.selectionTurnRef + ":");
        },
    };
}

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
import { json } from "../http/response.mjs";
import { publicState } from "../state/runtimeState.mjs";

export const createChatController = ({ chatService, state }) => ({
    actions(res, body) {
        res.setHeader("Cache-Control", "no-store");
        const { agent, sessionId, ids } = body ?? {};
        if (!agent || agent !== state.activeAgentName || typeof sessionId !== "string" || !sessionId || sessionId.length > 1024 ||
            !Array.isArray(ids) || ids.length > 100 || !ids.every(id => typeof id === "string" && /^act_[a-f0-9]{32}$/.test(id))) {
            return json(res, { error: "invalid_action_request" }, 400);
        }
        return json(res, { actions: chatService.resolveActions(agent, sessionId, ids) });
    },
    traces(res, params) {
        res.setHeader("Cache-Control", "no-store");
        const sessionId = params.get("sessionId");
        if (!sessionId || sessionId.length > 1024) {
            return json(res, { error: "trace_session_mismatch" }, 400);
        }
        if (params.has("agent") && params.get("agent") !== state.activeAgentName) {
            return json(res, { error: "trace_session_mismatch" }, 409);
        }
        const id = params.get("traceId");
        const result = id === null ? chatService.traces(sessionId) : chatService.trace(sessionId, id);
        if (result === null) return json(res, { error: "trace_archive_unavailable" }, 503);
        if (result === undefined) return json(res, { error: "trace_not_found" }, 404);
        return json(res, id === null ? { runs: result } : result);
    },
    getState(_req, res) {
        console.log("Returning public state");
        return json(res, publicState(state));
    },

    projectScope(_req, res, body) {
        const result = chatService.updateScope(body);
        return json(res, normalizeBody(result), result.status ?? 200);
    },

    promptStatus(_req, res, sendId) {
        res.setHeader("cache-control", "no-store");
        return json(res, chatService.promptStatus(sendId));
    },

    async prompt(_req, res, body) {
        console.log(`Prompt requested: sessionId=${String(body?.sessionId ?? "")}, newSession=${Boolean(body?.newSession)}, images=${Array.isArray(body?.images) ? body.images.length : 0}`);
        const result = await chatService.prompt(body?.text, {
            newSession: Boolean(body?.newSession),
            project: body?.project,
            sessionId: body?.sessionId,
            images: Array.isArray(body?.images) ? body.images : [],
            mode: body?.mode,
            effort: body?.effort,
            pageObservation: body?.pageObservation,
            promptPreset: body?.promptPreset,
            ragGuide: body?.ragGuide,
            protocolVersion: body?.protocolVersion,
            sendId: body?.sendId,
            expectedAgent: body?.expectedAgent,
            selections: body?.selections,
            attachments: body?.attachments,
            ambientContext: body?.ambientContext,
        });
        if (result.error) console.warn(`Prompt request failed: sessionId=${String(body?.sessionId ?? "")}, error=${result.error}`);
        else console.log(`Prompt request accepted: sessionId=${result.sessionId}`);
        return json(res, normalizeBody(result), result.status ?? 200);
    },

    async cancel(_req, res, body) {
        console.log(`Cancel prompt requested: sessionId=${String(body?.sessionId ?? "")}`);
        const result = await chatService.cancel(body?.sessionId, body?.sendId);
        if (result.error) console.warn(`Cancel prompt failed: sessionId=${String(body?.sessionId ?? "")}, error=${result.error}`);
        return json(res, normalizeBody(result), result.status ?? 200);
    },
});

const normalizeBody = ({ status, ...body }) => body;

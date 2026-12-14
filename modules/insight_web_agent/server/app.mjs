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
import { createServer } from "node:http";
import { createAgentController } from "./controllers/agentController.mjs";
import { createAgentConfigController } from "./controllers/agentConfigController.mjs";
import { createChatController } from "./controllers/chatController.mjs";
import { createContextController } from "./controllers/contextController.mjs";
import { createEventController } from "./controllers/eventController.mjs";
import { createSessionController } from "./controllers/sessionController.mjs";
import { createSessionBatchExportController } from "./controllers/sessionBatchExportController.mjs";
import { createPermissionController } from "./controllers/permissionController.mjs";
import { createPageController } from "./controllers/pageController.mjs";
import { createFrontendCommandController } from "./controllers/frontendCommandController.mjs";
import { createCapabilityController } from "./controllers/capabilityController.mjs";
import { createRouter } from "./http/router.mjs";
import { applyCors, json } from "./http/response.mjs";
import { hasValidCapability, normalizeRequestOrigin } from "./http/security.mjs";
import { errorBody, normalizeHttpError } from "./http/errors.mjs";

export const createApp = ({ agentService, eventBus, chatService, sessionService, sessionBatchExportService, state, permissionService, agentConfigService, pageContextService, frontendCommandService, capabilityCenter, httpMcpAdapter, capabilityToken, nativeCapabilityToken, artifactService, allowedOrigins = [] }) => {
    const router = createRouter({
        agentController: createAgentController({ agentService, state }),
        agentConfigController: createAgentConfigController({ agentConfigService }),
        chatController: createChatController({ chatService, state }),
        contextController: createContextController({ state }),
        eventController: createEventController({ eventBus }),
        sessionController: createSessionController({ sessionService }),
        sessionBatchExportController: sessionBatchExportService
            ? createSessionBatchExportController({ sessionBatchExportService }) : undefined,
        permissionController: createPermissionController({ permissionService }),
        pageController: createPageController({ pageContextService }),
        frontendCommandController: createFrontendCommandController({ frontendCommandService }),
        capabilityController: capabilityCenter ? createCapabilityController({ capabilityCenter, accessToken: nativeCapabilityToken, state }) : undefined,
        httpMcpAdapter,
        artifactService,
    });

    return createServer(async (req, res) => {
        try {
            applyCors(req, res, allowedOrigins);
            const requestOrigin = normalizeRequestOrigin(req);
            if (requestOrigin && !allowedOrigins.includes(requestOrigin)) {
                return json(res, errorBody({
                    code: "origin_not_allowed",
                    message: "Request origin is not allowed",
                    details: { origin: requestOrigin },
                }), 403);
            }
            const requestPath = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`).pathname;
            if (req.method === "OPTIONS") {
                res.writeHead(204);
                res.end();
                return;
            }
            if (requestPath === "/api/health") {
                return json(res, { ok: true, status: "ready" }, 200);
            }
            if (requestPath.startsWith("/api/")
                && requestPath !== "/api/capabilities/invoke"
                && !hasValidCapability(req, capabilityToken)) {
                return json(res, errorBody({
                    code: "unauthorized",
                    message: "The ACP capability token is missing or invalid",
                }), 401);
            }
            if ((req.url ?? "").startsWith("/mcp/") && req.headers.origin) {
                return json(res, { error: "Origin not allowed" }, 403);
            }

            return await router(req, res);
        } catch (error) {
            const normalized = error?.status && error?.code
                ? { status: error.status, body: errorBody({ code: error.code, message: error.message, details: error.details }) }
                : normalizeHttpError(error);
            console.error(`${req.method ?? "UNKNOWN"} ${req.url ?? "/"}:`, error);
            return json(res, normalized.body, normalized.status);
        }
    });
};

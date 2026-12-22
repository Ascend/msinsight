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
import { sanitizePageObservation } from "./pageContextService.mjs";

const createStructuredDataProvider = () => ({
    name: "structured",
    schemaVersion: "1.0",
    isApplicable: () => true,
    async produce(_sessionContext, activeContext) {
        // TODO: Refine hidden-context normalization after the schema is finalized.
        // For now, /api/context is the source of truth and its raw payload is forwarded unchanged.
        return { contentRefs: activeContext ?? undefined };
    },
});

export const createContextAssembler = ({ state }) => {
    const providers = [createStructuredDataProvider()];
    return {
        async assemble(sessionContext, pageObservation, activeContext = state.activeContext) {
            const sanitizedPageObservation = isObject(pageObservation) ? sanitizePageObservation(pageObservation) : undefined;
            const contextProviders = [];
            for (const provider of providers) {
                if (!provider.isApplicable(sessionContext)) continue;
                const { contentRefs } = await provider.produce(sessionContext, activeContext);
                contextProviders.push({
                    name: provider.name,
                    schemaVersion: provider.schemaVersion,
                    contentRefs,
                });
            }
            return {
                schemaVersion: "1.0",
                ...(activeContext?.projectRoot ? { projectRoot: activeContext.projectRoot } : {}),
                ...(isObject(sanitizedPageObservation) ? { pageObservation: sanitizedPageObservation } : {}),
                session: {
                    id: sessionContext.sessionId,
                    agentId: sessionContext.agentId,
                    agentRuntime: sessionContext.runtime,
                    mode: sessionContext.mode,
                },
                contextProviders,
                hands: {
                    skills: [],
                    tools: ["msinsight"],
                    actions: [],
                    permissions: {},
                },
            };
        },
    };
};

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

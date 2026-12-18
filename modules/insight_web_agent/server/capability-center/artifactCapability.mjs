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
import { capabilityError } from "./registry.mjs";
import { REPORT_COMMANDS } from "../../../lib/src/AgentReport/actions.js";

export const PUBLISH_REPORT_CAPABILITY = Object.freeze({
    name: "publish_report",
    description: "Create or update an interactive HTML report, chart or visualization in Insight's main-area report tab. Provide a complete self-contained HTML document with inline CSS/JavaScript and embedded data snapshots. Use SVG or Canvas for charts. Network requests, external libraries, frames, forms, popups and access to the parent app are blocked; do not use CDNs or fetch APIs. Use responsive layouts. Clearly label sample data and distinguish evidence from inference. Do not include secrets. Return the whole updated document and the previous artifactId/baseVersion when revising a report; set both to null for a new report. The UI displays a report card automatically, so do not repeat the HTML in chat. Keep the returned artifactId/version for future revisions.",
    inputSchema: {
        type: "object",
        properties: {
            title: { type: "string", minLength: 1, maxLength: 120 },
            description: { type: ["string", "null"], maxLength: 500 },
            sourceId: { type: ["string", "null"], description: "For actions only, copy the current observe.app.reportSourceId verbatim. Omit both fields for sample or unrelated data." },
            actions: {
                type: ["array", "null"], minItems: 1, maxItems: 100,
                description: "For static HTML, omit actions only when create_action returned reportBinding=actionId for all referenced targets in this trusted session. Use the returned IDs in data-insight-action. For shared MCP (explicitActions) or dynamic bindings, provide the complete actions array on every revision and use only its IDs. Separate multiple IDs with spaces. Use help to verify arguments. Communication actions require args.rankId and args.operatorName from current slowRankAdvice plus args.scope copied verbatim from the same observe.module.scope, including all null fields. For memory include context.deviceId except selectDevice. Snapshot blocks also require context.sliceIndex. Events use eventId and automatically resolve the slice. Total 64 KiB.",
                items: {
                    type: "object", additionalProperties: false, required: ["id", "label", "command", "args"],
                    properties: {
                        id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" },
                        label: { type: "string", minLength: 1, maxLength: 120 },
                        labelEn: { type: "string", minLength: 1, maxLength: 120, description: "English equivalent of the Chinese action label." },
                        command: { type: "string", enum: REPORT_COMMANDS },
                        args: { type: "object", description: "Only the exact command arguments, e.g. {\"blockId\":123}." },
                        context: {
                            type: ["object", "null"], additionalProperties: false, required: ["deviceId"],
                            properties: {
                                deviceId: { type: "string" }, sliceIndex: { type: "integer", minimum: 0 },
                                eventType: { type: "string" }, threadId: { type: "integer", minimum: 0 },
                            },
                        },
                    },
                },
            },
            html: {
                type: "string", minLength: 1, maxLength: 524288,
                description: "The viewer styles semantic headings, tables and captions. Use .report-summary, .report-metric, .report-table (scroll wrapper), .report-number (numeric cells) and .report-status with data-status=success|warning|danger and visible text. Use the viewer's CSS variables for custom styles and SVG: --mi-bg-color, --mi-bg-color-light, --mi-text-color-primary, --mi-text-color-secondary, --mi-border-color, --mi-color-primary, --mi-color-success, --mi-color-warning, --mi-color-danger, --mi-chart-1 through --mi-chart-3. Keep the platform font and avoid fixed colors. For Canvas, read variables from getComputedStyle(document.documentElement) on each draw and redraw with the current state on matchMedia('(prefers-color-scheme: dark)') changes.",
            },
            artifactId: { type: ["string", "null"], description: "Set null for a NEW report. For updates use the exact ID returned by the earlier publish_report call. Never invent an ID or use an empty string." },
            baseVersion: { type: ["integer", "null"], minimum: 1, description: "Set null for a NEW report. For updates use the previously returned version." },
        },
        required: ["title", "html", "artifactId", "baseVersion"], additionalProperties: false,
    },
});

export const createArtifactCapability = ({ artifactService, frontendCommandService, actionStore }) => ({
    ...PUBLISH_REPORT_CAPABILITY,
    async execute(input, context) {
        if (input.actions != null || input.sourceId != null) {
            const { app } = await frontendCommandService.request({
                command: "observe", args: {}, signal: context.signal, sessionId: context.sessionId,
            });
            if (!app?.reportSourceId || app.reportSourceId !== input.sourceId) {
                throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Data source changed. Query the targets again before publishing actions.");
            }
        }
        return artifactService.publish(input, {
            ...context,
            resolveActions: ids => actionStore.reportActions(context, ids, input.sourceId),
        });
    },
});

/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { randomUUID } from "node:crypto";
import { validateAction } from "../../src/actionValidation.js";
import { capabilityError } from "./registry.mjs";

export const CREATE_ACTION_CAPABILITY = {
    name: "create_action",
    description: "Create verified page actions for this session without executing them. Use help first. Pass the current hidden context createAction.sessionId. Copy each successful marker verbatim into the answer. Correct failed fields or omit the action.",
    inputSchema: {
        type: "object", required: ["actions"], additionalProperties: false,
        properties: {
            sessionId: { type: "string", minLength: 1, maxLength: 1024 },
            actions: {
                type: "array", minItems: 1, maxItems: 100,
                items: {
                    type: "object", required: ["command", "args"], additionalProperties: false,
                    properties: {
                        command: { type: "string" }, args: { type: "object" },
                        targetRank: { type: "string", description: "Required for rank-specific Timeline.selectSlice, e.g. 1. The host resolves cardId." },
                        label: { type: "string", maxLength: 120, description: "Short Chinese button label." },
                        labelEn: { type: "string", maxLength: 120, description: "Equivalent English button label." },
                        description: { type: "string", maxLength: 2000, description: "Brief Chinese confirmation text." },
                        descriptionEn: { type: "string", maxLength: 2000, description: "Equivalent English confirmation text." },
                        context: { type: "object", description: "Optional publish_report device and slice context." },
                    },
                },
            },
        },
    },
};

export const createActionCapability = (frontend, actionStore) => ({
    ...CREATE_ACTION_CAPABILITY,
    async execute(input, context) {
        const { signal, trustedSession } = context;
        const sessionId = trustedSession ? context.sessionId : input.sessionId;
        const { actions } = input;
        if (!Array.isArray(actions) || !actions.length || actions.length > 100 || Object.keys(input).some(key => !["actions", "sessionId"].includes(key))) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Provide 1–100 actions.");
        }
        if (typeof sessionId !== "string" || !sessionId || sessionId.length > 1024 ||
            (input.sessionId !== undefined && input.sessionId !== sessionId)) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Use createAction.sessionId from the current turn.");
        }
        const { register, slowCard } = actionStore.capture({ trustedSession, sessionId });
        const records = [];
        const request = (command, args) => frontend.request({ command, args, signal, sessionId: context.sessionId });
        let catalog;
        const read = async (command, args) => {
            if (command !== "help") return request(command, args);
            catalog ??= await request("help", { command: "all" });
            return { command: catalog.commands.find(entry => entry.name === args.command) };
        };
        const results = [];
        for (const candidate of actions) {
            signal?.throwIfAborted();
            try {
                const checked = await validateAction(candidate, read, undefined, slowCard);
                if (!checked.valid) {
                    results.push({ ...checked, success: false });
                    continue;
                }
                const actionId = `act_${randomUUID().replaceAll("-", "")}`;
                const label = typeof candidate.label === "string" && candidate.label.trim() || checked.action.label;
                const description = typeof candidate.description === "string" && candidate.description.trim() || checked.action.description;
                const labelEn = candidate.labelEn?.trim() || undefined;
                const descriptionEn = candidate.descriptionEn?.trim() || undefined;
                if (label.length > 120 || labelEn?.length > 120 || description.length > 2000 ||
                    descriptionEn?.length > 2000 || JSON.stringify(candidate).length > 16000) {
                    throw capabilityError("INVALID_ARGUMENT", "Action exceeds the size limit.");
                }
                records.push({ ...checked.action, actionId, label, description, labelEn, descriptionEn, context: candidate.context, sourceId: checked.sourceId });
                results.push({ success: true, actionId, marker: `<insight-action>${actionId}</insight-action>` });
            } catch (error) {
                signal?.throwIfAborted();
                results.push({ success: false, code: error.code ?? "COMMAND_UNAVAILABLE", path: "command", message: error.message });
            }
        }
        signal?.throwIfAborted();
        const actionReceipt = records.length ? register(records) : undefined;
        return { sessionId, ...(actionReceipt && { actionReceipt }), reportBinding: trustedSession ? "actionId" : "explicitActions", results };
    },
});

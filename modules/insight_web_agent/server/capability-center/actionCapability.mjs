/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { validateAction } from "../../src/actionValidation.js";
import { capabilityError } from "./registry.mjs";

export const VALIDATE_ACTION_CAPABILITY = {
    name: "validate_action",
    description: "Check proposed insight-action commands against the current workspace without executing them. Use help first. Results follow input order. Correct failed fields or omit the action. Copy only the returned action into chat XML.",
    annotations: { readOnlyHint: true },
    inputSchema: {
        type: "object", required: ["actions"], additionalProperties: false,
        properties: {
            actions: {
                type: "array", minItems: 1, maxItems: 100,
                items: {
                    type: "object", required: ["command", "args"], additionalProperties: false,
                    properties: { command: { type: "string" }, args: { type: "object" } },
                },
            },
        },
    },
};

export const createActionCapability = frontend => ({
    ...VALIDATE_ACTION_CAPABILITY,
    async execute(input, { signal, sessionId }) {
        const { actions } = input;
        if (!Array.isArray(actions) || !actions.length || actions.length > 100 || Object.keys(input).length !== 1) {
            throw capabilityError("CAPABILITY_INVALID_ARGUMENT", "Provide 1–100 actions.");
        }
        const request = (command, args) => frontend.request({ command, args, signal, sessionId });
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
                results.push(await validateAction(candidate, read));
            } catch (error) {
                signal?.throwIfAborted();
                results.push({ valid: false, code: error.code ?? "COMMAND_UNAVAILABLE", path: "command", message: error.message });
            }
        }
        return { results };
    },
});

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
export const getNativeConfigurationError = (env) => {
    const provider = String(env.MSINSIGHT_NATIVE_PROVIDER ?? "").trim();
    const missing = (field, label) => ({
        field,
        message: `Native Agent ${label} is not configured. Open Agent Settings and configure Native Agent before sending a message.`,
    });
    if (!provider) return missing("provider", "provider");
    if (!["openai", "anthropic", "openai-compatible"].includes(provider)) {
        return { field: "provider", message: "Native Agent provider is unsupported. Select OpenAI, Anthropic, or OpenAI-compatible in Agent Settings." };
    }
    const apiKey = String(env.MSINSIGHT_NATIVE_API_KEY ?? "").trim();
    if (!apiKey) return missing("apiKey", "API key");
    if (/\s/.test(apiKey)) return { field: "apiKey", message: "Remove whitespace from the API key in Agent Settings." };
    if (!String(env.MSINSIGHT_NATIVE_MODEL ?? "gpt-4o-mini").trim()) return missing("model", "model");
    const baseUrl = String(env.MSINSIGHT_NATIVE_BASE_URL ?? "").trim();
    if (/\s/.test(baseUrl)) return { field: "baseUrl", message: "Remove whitespace from the base URL in Agent Settings." };
    if (provider === "openai-compatible" && !baseUrl) {
        return missing("baseUrl", "base URL");
    }
    return undefined;
};

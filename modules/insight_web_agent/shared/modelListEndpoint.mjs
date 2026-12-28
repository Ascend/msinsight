/* Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * Licensed under Mulan PSL v2. See http://license.coscl.org.cn/MulanPSL2
 */
const DEFAULT_BASES = {
    openai: "https://api.openai.com/v1",
    anthropic: "https://api.anthropic.com/v1",
};

export const modelListEndpoint = (provider, baseUrl = "") => {
    if (!["openai", "openai-compatible", "anthropic"].includes(provider)) throw new Error("unsupported");
    const address = baseUrl.trim();
    if (/\s/.test(address)) throw new Error("invalid endpoint");
    const url = new URL(address || DEFAULT_BASES[provider]);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid endpoint");
    let path = url.pathname.replace(/\/+$/, "");
    // Anthropic SDK baseURL includes /v1; also accept the official origin without duplicating it.
    if (provider === "anthropic" && !path.endsWith("/v1")) path += "/v1";
    url.pathname = `${path}/models`;
    return url;
};

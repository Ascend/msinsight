/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

// Match the commit-pinned URLs from sourceUrls.mjs and the macOS WebView policy.
const documentUrl = /^https:\/\/(?:gitcode\.com|github\.com)\/([\w.-]+)\/([\w.-]+)\/blob\/(?:[a-f0-9]{40}|[a-f0-9]{64})\/(.+)$/;
const pathSegment = /^(?:[\w.~-]|%(?!2[ef]|5c)[0-9a-f]{2})+$/i;

export const isCitationUrl = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    const match = documentUrl.exec(value);
    if (!match) return false;
    const [, owner, repo, path] = match;
    return [owner, repo, ...path.split('/')].every(part => part !== '.' && part !== '..' && pathSegment.test(part));
};

/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

/* Commit-pinned source URLs. Keep the shared Python/Node fixtures identical. */
const hosts = new Set(["gitcode.com", "github.com"]);
const invalidText = (text) => typeof text !== "string" || /[\p{Cc}\p{Cs}]/u.test(text);
const reject = (code) => { throw Object.assign(new Error(code), { code }); };

export const repositoryUrl = (remote) => {
    if (invalidText(remote) || remote !== remote.trim() || remote.includes("\\")) reject("source_url_invalid_remote");
    // Inspect the raw path before WHATWG URL can normalize dot segments or escapes.
    const match = /^https:\/\/([^/?#]+)(\/[^?#]*)$/i.exec(remote);
    if (!match || match[1].includes("@")) reject("source_url_unsupported_remote");
    let url;
    try { url = new URL(remote); } catch { reject("source_url_invalid_remote"); }
    if (!hosts.has(url.hostname) || url.port || url.username || url.password) reject("source_url_unsupported_remote");
    let path = match[2].replace(/\/$/, "").replace(/\.git$/, "");
    const parts = path.split("/");
    if (parts.length !== 3 || parts[0] || parts.slice(1).some((part) => !/^[A-Za-z0-9_.-]+$/.test(part) || [".", ".."].includes(part))) {
        reject("source_url_invalid_repository");
    }
    return `https://${url.hostname}${path}`;
};

export const documentUrl = (remote, commit, sourcePath) => {
    const base = repositoryUrl(remote);
    if (typeof commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) reject("source_url_invalid_commit");
    if (invalidText(sourcePath) || sourcePath.includes("\\") || sourcePath.split("/").some((part) => ["", ".", ".."].includes(part))) reject("source_url_invalid_path");
    const path = sourcePath.split("/").map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
    return `${base}/blob/${commit}/${path}`;
};

export const sourceProvenance = (pack, chunk) => {
    const document = pack.documentById.get(chunk.docId);
    const source = document && pack.sourceById.get(document.sourceId);
    if (!document || !source) reject("package_semantics_invalid");
    let base;
    let link = null;
    try {
        base = repositoryUrl(source.remote);
        link = documentUrl(source.remote, source.commit, document.sourcePath);
    } catch (error) {
        if (pack.manifest.schemaVersion === "5.1") throw error;
        // Old packages may use other hosts. Display their validated remote, not a guessed route.
        let remote;
        try { remote = new URL(source.remote); } catch { reject("source_url_invalid_remote"); }
        if (invalidText(source.remote) || remote.protocol !== "https:" || remote.username || remote.password || remote.search || remote.hash) reject("source_url_invalid_remote");
        base = source.remote;
    }
    if (pack.manifest.schemaVersion === "5.1" && document.sourceUrl !== link) reject("source_url_mismatch");
    return {
        docName: document.sourcePath.split("/").at(-1),
        repositoryUrl: base,
        sourcePath: document.sourcePath,
        sourceCommit: source.commit,
        sourceUrl: link,
        sourceUrlOrigin: link ? (pack.manifest.schemaVersion === "5.1" ? "package" : "derived") : "unavailable",
    };
};

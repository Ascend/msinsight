/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import { randomUUID } from "node:crypto";

export const projectCitationResult = (query, result, { uuid = randomUUID(), maxContextChars = result.maxContextChars ?? 100000 } = {}) => {
    const projected = {
        schemaVersion: "1.1", status: "no_match", query,
        ...(result.kbId || result.kbVersion ? { knowledgeBase: { id: String(result.kbId ?? ""), version: String(result.kbVersion ?? "") } } : {}),
        sources: [],
    };
    if (!Number.isSafeInteger(maxContextChars) || maxContextChars < 1 || JSON.stringify(projected).length > maxContextChars) {
        throw Object.assign(new Error("RAG response envelope exceeds context budget"), { code: "RAG_CONTEXT_BUDGET" });
    }
    if (result.status !== "ok") return projected;
    for (const [index, source] of (result.retrievedChunks ?? []).entries()) {
        if (!source || !source.knowledgeText) continue;
        const item = {
            citationId: `r_${uuid}_${index + 1}`,
            sourceLabel: String(source.sourceLabel ?? ""),
            projectId: String(source.projectId ?? ""),
            documentCategory: String(source.documentCategory ?? ""),
            title: String(source.title ?? ""), section: String(source.section ?? ""),
            contentFormat: String(source.contentFormat ?? "text"),
            textSummary: String(source.textSummary ?? ""),
            ...(source.answerStatus ? { answerStatus: String(source.answerStatus) } : {}),
            knowledgeText: String(source.knowledgeText),
            docName: String(source.docName ?? ""),
            repositoryUrl: String(source.repositoryUrl ?? ""),
            sourcePath: String(source.sourcePath ?? ""),
            sourceCommit: String(source.sourceCommit ?? ""),
            sourceUrl: source.sourceUrl ?? null,
            sourceUrlOrigin: source.sourceUrlOrigin ?? "unavailable",
        };
        const candidate = { ...projected, status: "ok", sources: [...projected.sources, item] };
        if (JSON.stringify(candidate).length > maxContextChars) break;
        projected.sources.push(item);
        projected.status = "ok";
    }
    return projected;
};

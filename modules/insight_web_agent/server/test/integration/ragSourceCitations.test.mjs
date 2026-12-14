/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createKnowledgePackageService } from "../../services/rag/knowledgePackageService.mjs";
import { createRagService } from "../../services/rag/ragService.mjs";
import { createRagCapability } from "../../capability-center/ragCapability.mjs";
import { createCitationService } from "../../services/rag/citationService.mjs";

const archive = process.env.RAG_PRODUCER_V51_PACKAGE;
const modelDir = process.env.RAG_PRODUCER_MODEL_DIR;
test("Python 5.1 ZIP imports, embeds, retrieves and persists an answer citation", { skip: !archive || !modelDir }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "rag-cross-citations-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const runtimeDir = fileURLToPath(new URL("../../../rag-runtime", import.meta.url));
    const ragDataDir = join(root, "data");
    const service = createKnowledgePackageService({ ragDataDir, runtimeDir, modelDir });
    const imported = await service.importPackage(archive, { mode: "development" });
    await service.activate(imported.version);
    assert.equal((await service.verify()).kbVersion, imported.version);
    const ragService = await createRagService({ config: { enabled: true, ragDataDir, runtimeDir, modelDir, nativeManifestRequired: false, failOpen: false } });
    const message = { id: "answer", role: "assistant", content: [] };
    const state = { sessionContexts: new Map([["session", { pendingPrompt: true, messages: [message] }]]) };
    const citations = createCitationService({ state, eventBus: { broadcast() {} }, storeDir: join(root, "receipts") });
    const capability = createRagCapability({ ragService, citationService: citations });
    const result = await capability.execute({ query: "Check the environment before running" }, { trustedSession: true, sessionId: "session" });
    assert.equal(result.status, "ok");
    assert.equal(result.schemaVersion, "1.1");
    assert.equal(result.sources[0].sourceUrlOrigin, "package");
    assert.match(result.sources[0].sourceUrl, /\/blob\/a{40}\/docs\/user_guide\//);
    assert.equal(result.sources[0].docName, result.sources[0].sourcePath.split("/").at(-1));
    assert.match(result.sources[0].knowledgeText, /Check the environment/);
    const id = result.sources[0].citationId;
    message.content = [{ type: "text", text: `Check the environment. [[cite:${id}]]` }];
    await citations.finalizeMessage("session", message);
    const replay = { ...message, citations: undefined };
    await citations.restoreMessage("session", replay);
    assert.equal(replay.citations[id].sourceUrl, result.sources[0].sourceUrl);
});

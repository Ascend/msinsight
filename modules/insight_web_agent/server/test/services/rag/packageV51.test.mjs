/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createKnowledgePackageService, validatePackageV5MemberBytes } from "../../../services/rag/knowledgePackageService.mjs";
import { loadActiveKnowledgePack } from "../../../services/rag/knowledgePackLoader.mjs";
import { loadRuntimeContract } from "../../../services/rag/runtimeContract.mjs";
import { documentUrl, sourceProvenance } from "../../../services/rag/sourceUrls.mjs";
import { canonicalJsonBytes } from "../../../services/rag/wire/canonicalJson.mjs";
import { MODEL_CONTRACT, sha256 } from "./packageFixture.mjs";
import { createPackageV5Members, emptyBundleVector, writePackageV5Handoff } from "./packageBundleFixture.mjs";

const runtimeDir = fileURLToPath(new URL("../../../../rag-runtime", import.meta.url));
const checksums = (members) => {
    members.set("checksums.json", canonicalJsonBytes({ schemaVersion: "4.0", algorithm: "sha256", files: Object.fromEntries([...members.keys()].filter((key) => key !== "checksums.json").sort().map((key) => [key, sha256(members.get(key))])) }));
    return members;
};
const members51 = () => {
    const members = createPackageV5Members({ kbVersion: "26.3.0", bundle: emptyBundleVector() });
    const manifest = JSON.parse(members.get("manifest.json"));
    manifest.schemaVersion = "5.1";
    members.set("manifest.json", canonicalJsonBytes(manifest));
    const source = JSON.parse(members.get("sources.jsonl"));
    source.remote = "https://gitcode.com/Example/Docs.git";
    members.set("sources.jsonl", canonicalJsonBytes(source));
    const document = JSON.parse(members.get("documents.jsonl"));
    document.sourceUrl = documentUrl(source.remote, source.commit, document.sourcePath);
    members.set("documents.jsonl", canonicalJsonBytes(document));
    return checksums(members);
};

test("5.1 validates pinned URLs and rejects rechecksummed forgery or downgrade", async () => {
    const runtimeContract = (await loadRuntimeContract(runtimeDir, { packageSchemaVersion: "5.1" })).contract;
    const valid = members51();
    const pack = validatePackageV5MemberBytes({ members: valid, runtimeContract, modelContract: MODEL_CONTRACT });
    assert.equal(sourceProvenance(pack, pack.chunks[0]).sourceUrlOrigin, "package");
    for (const mutation of ["url", "missing", "null", "name", "downgrade"]) {
        const members = members51();
        if (mutation === "name") {
            const chunk = JSON.parse(members.get("chunks.jsonl"));
            chunk.docName = "other.md";
            members.set("chunks.jsonl", canonicalJsonBytes(chunk));
        } else if (mutation === "downgrade") {
            const manifest = JSON.parse(members.get("manifest.json"));
            manifest.schemaVersion = "5.0";
            members.set("manifest.json", canonicalJsonBytes(manifest));
        } else {
            const document = JSON.parse(members.get("documents.jsonl"));
            if (mutation === "missing") delete document.sourceUrl;
            else document.sourceUrl = mutation === "null" ? null : document.sourceUrl.replace("/blob/", "/tree/");
            members.set("documents.jsonl", canonicalJsonBytes(document));
        }
        assert.throws(() => validatePackageV5MemberBytes({ members: checksums(members), runtimeContract, modelContract: MODEL_CONTRACT }));
    }
});

test("import, activate, reload and rollback bind distinct immutable runtime identities", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "rag-v51-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const ragDataDir = join(root, "data");
    const oldContractBytes = await readFile(join(runtimeDir, "runtime-contract.json"));
    const service = createKnowledgePackageService({ ragDataDir, modelDir: join(root, "models"), runtimeDir, loadModelContract: async () => ({ manifest: MODEL_CONTRACT }) });
    const old = await writePackageV5Handoff(root, { directory: "old", bundle: emptyBundleVector() });
    await service.importPackage(old.archivePath, { mode: "development" });
    await service.activate("26.1.1");
    const oldInstall = await readFile(join(ragDataDir, "26.1.1/install.json"));
    const newer = await writePackageV5Handoff(root, { directory: "new", members: members51() });
    await service.importPackage(newer.archivePath, { mode: "development" });
    await service.activate("26.3.0");
    const pack = await loadActiveKnowledgePack(ragDataDir, { runtimeDir, modelContract: MODEL_CONTRACT });
    assert.equal(pack.manifest.schemaVersion, "5.1");
    assert.equal(pack.contract.packageSchemaVersion, "5.1");
    const newInstall = JSON.parse(await readFile(join(ragDataDir, "26.3.0/install.json")));
    assert.notEqual(newInstall.runtimeContractSha256, JSON.parse(oldInstall).runtimeContractSha256);
    assert.equal((await service.verify()).kbVersion, "26.3.0");
    await service.rollback();
    assert.equal((await service.verify()).kbVersion, "26.1.1");
    assert.deepEqual(await readFile(join(ragDataDir, "26.1.1/install.json")), oldInstall);
    assert.deepEqual(await readFile(join(runtimeDir, "runtime-contract.json")), oldContractBytes);
});

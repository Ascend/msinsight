/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { documentUrl, repositoryUrl, sourceProvenance } from "../../../services/rag/sourceUrls.mjs";

const cases = JSON.parse(readFileSync(new URL("./fixtures/source-urls.json", import.meta.url), "utf8"));
for (const [index, item] of cases.valid.entries()) {
    test(`source URL cross-language valid ${index}`, () => {
        assert.equal(repositoryUrl(item.remote), item.base);
        for (const commit of ["a".repeat(40), "b".repeat(64)]) {
            assert.equal(documentUrl(item.remote, commit, item.path), `${item.base}/blob/${commit}/${item.encoded}`);
        }
    });
}
for (const [index, item] of cases.invalid.entries()) {
    test(`source URL cross-language invalid ${index}`, () => {
        assert.throws(() => documentUrl(item.remote, "a".repeat(40), item.path), /source_url_/);
    });
}
test("requires a frozen full commit", () => {
    for (const commit of ["main", "A".repeat(40), "a".repeat(39)]) {
        assert.throws(() => documentUrl("https://github.com/a/b", commit, "guide.md"));
    }
});

test("legacy unknown hosts retain metadata without guessing a file URL or exposing credentials", () => {
    const source = { remote: "https://example.com/owner/repo.git", commit: "a".repeat(40) };
    const pack = { manifest: { schemaVersion: "5.0" }, documentById: new Map([["d", { sourceId: "s", sourcePath: "docs/guide.md" }]]), sourceById: new Map([["s", source]]) };
    assert.deepEqual(sourceProvenance(pack, { docId: "d" }), {
        docName: "guide.md", repositoryUrl: source.remote, sourcePath: "docs/guide.md",
        sourceCommit: source.commit, sourceUrl: null, sourceUrlOrigin: "unavailable",
    });
    source.remote = "https://user:secret@example.com/repo";
    assert.throws(() => sourceProvenance(pack, { docId: "d" }), /source_url_invalid_remote/);
});

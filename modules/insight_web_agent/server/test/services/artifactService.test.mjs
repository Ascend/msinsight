/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createArtifactService } from "../../services/artifactService.mjs";
import { createCapabilityCenter } from "../../capability-center/service.mjs";
import { createCapabilityTools } from "../../native-agent/tools/capabilityTools.mjs";
import { PUBLISH_REPORT_CAPABILITY } from "../../capability-center/artifactCapability.mjs";
import { createApp } from "../../app.mjs";

const setup = async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "insight-artifacts-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    return { storeDir, service: createArtifactService({ storeDir }) };
};
const input = { title: "分析报告", description: "数据快照", artifactId: null, baseVersion: null, html: '<!doctype html><h1>分析</h1><script>document.body.dataset.ready="yes"</script>' };

test("snapshots survive restart, retain history and reject concurrent stale updates", async (t) => {
    const { service, storeDir } = await setup(t);
    const first = await service.publish(input);
    assert.equal(first.version, 1);
    assert.equal(first.html, undefined, "tool result carries a reference, not HTML");
    const updates = await Promise.allSettled(["second", "third"].map((title) => service.publish({ ...input, title, artifactId: first.artifactId, baseVersion: 1 })));
    assert.equal(updates.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(updates.find((result) => result.status === "rejected").reason.status, 409);
    const restarted = createArtifactService({ storeDir });
    const original = await restarted.get(first.artifactId, 1);
    assert.equal(original.html, input.html);
    assert.equal(original.title, input.title);
    assert.deepEqual(original.versions.map(({ version }) => version), [1, 2]);
    assert.equal((await restarted.get(first.artifactId)).version, 2);
    await assert.rejects(restarted.get(first.artifactId, 3), { status: 404 });
});

test("rejects traversal, missing reports, oversized UTF-8 input and cancelled publication", async (t) => {
    const { service } = await setup(t);
    for (const id of ["../config", "..%2fconfig", "", null]) await assert.rejects(service.get(id), { status: 400 });
    await assert.rejects(service.get("00000000-0000-0000-0000-000000000000"), { status: 404 });
    for (const value of [{ ...input, html: "字".repeat(180000) }, { ...input, title: " " }, { ...input, baseVersion: 1 }, { ...input, extra: true }]) {
        await assert.rejects(service.publish(value), { status: 400 });
    }
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(service.publish(input, { signal: controller.signal }), { name: "AbortError" });
    assert.equal((await service.publish(input)).version, 1);
    assert.equal((await service.publish({ ...input, description: null })).version, 1);
});

test("native tool publishes through the capability center and authenticated API returns inert JSON", async (t) => {
    const { service } = await setup(t);
    const capabilityCenter = createCapabilityCenter({ artifactService: service });
    const server = createApp({ artifactService: service, capabilityCenter, nativeCapabilityToken: "test-native", capabilityToken: "test-ui" });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const [tool] = createCapabilityTools({ definitions: [{ ...PUBLISH_REPORT_CAPABILITY, requiresApproval: false }], baseUrl, capabilityToken: "test-native" });
    const report = await tool.execute(input, { sessionId: "test-session" });
    const url = `${baseUrl}/api/artifacts/${report.artifactId}?version=1`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { Authorization: "Bearer test-native" } })).status, 401);
    const response = await fetch(url, { headers: { Authorization: "Bearer test-ui" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).html, input.html);
});

const sourceId = "11111111-2222-4333-8888-555555555555";
const block = {
    id: "block-0", label: "定位内存块", command: "MemSnapshot.lifecycleGraph.selectBlock",
    args: { blockId: 0 }, context: { deviceId: "0", sliceIndex: 0 },
};

test("keeps workspace bindings local to one revision and out of references", async (t) => {
    const { service } = await setup(t);
    const actions = [
        block,
        { id: "event", label: "峰值", command: "MemSnapshot.memoryPool.selectEvent", args: { eventId: 0 }, context: { deviceId: "0" } },
    ];
    const first = await service.publish({ ...input, html: '<button data-insight-action="block-0 event">峰值</button>', sourceId, actions });
    assert.equal(first.actions, undefined);
    assert.equal(first.sourceId, undefined);
    await service.publish({ ...input, artifactId: first.artifactId, baseVersion: first.version });
    const doc = await service.get(first.artifactId, 1);
    assert.deepEqual(doc.actions, actions);
    assert.equal(doc.sourceId, sourceId);
    assert.equal(doc.versions.some(item => item.actions || item.sourceId), false);
    assert.equal((await service.get(first.artifactId)).actions, undefined);
});

test("communication targets require the full observed scope and retain it with the revision", async (t) => {
    const { service } = await setup(t);
    const scope = { iterationId: "01", baselineIterationId: null, stage: "0", pgName: "a",
        groupIdHash: "123", baselineGroupIdHash: null, operatorName: "Total Op Info" };
    const target = { rankId: "07", operatorName: "Reduce_1" };
    const action = { id: "locate", label: "定位", command: "Communication.locateInTimeline", args: { ...target, scope } };
    const report = await service.publish({ ...input, sourceId, actions: [action] });
    assert.deepEqual((await service.get(report.artifactId)).actions, [action]);
    for (const args of [target, { ...target, scope: null }, { ...target, scope: { iterationId: "01" } },
        { ...target, scope: { ...scope, stage: 0 } }, { ...target, scope: { ...scope, unknown: null } }]) {
        await assert.rejects(service.publish({ ...input, sourceId, actions: [{ ...action, args }] }), { status: 400 });
    }
});

test("rejects unknown commands, malformed targets, missing data source and oversized bindings", async (t) => {
    const { service } = await setup(t);
    for (const actions of [
        [block, block], [], [null], {}, [{ ...block, command: "framework.switchModule" }],
        [{ ...block, command: "constructor" }], [{ ...block, id: "two ids" }],
        [{ ...block, args: { blockId: 0, url: "/unrelated" } }],
        [{ ...block, args: { blockId: -1 } }], [{ ...block, context: { deviceId: "0" } }],
        [{ ...block, command: "MemScope.context.selectDevice", args: { deviceId: "0" }, context: {} }],
        [{ ...block, command: "Communication.locateInTimeline", args: { rankId: 2, operatorName: "op" }, context: null }],
        Array.from({ length: 101 }, (_, index) => ({ ...block, id: String(index) })),
        Array.from({ length: 10 }, (_, index) => ({
            ...block, id: String(index), command: "MemScope.context.setFunctionFilter", context: { deviceId: "0" },
            args: { functions: Array.from({ length: 50 }, (_, i) => "f".repeat(200) + i) },
        })),
    ]) await assert.rejects(service.publish({ ...input, sourceId, actions }), { status: 400 });
    await assert.rejects(service.publish({ ...input, actions: [block] }), { status: 400 });
    await assert.rejects(service.publish({ ...input, sourceId }), { status: 400 });
});

test("rejects dangling and duplicate static action references before writing a report", async t => {
    const { service } = await setup(t);
    for (const keys of ["missing", "block-0 missing", "block-0 block-0", ""]) {
        const html = `<button DATA-INSIGHT-ACTION='${keys}'>Go</button>`;
        await assert.rejects(service.publish({ ...input, html, sourceId, actions: [block] }), /data-insight-action/);
    }
    await service.publish({ ...input, html: '<script>const example = `data-insight-action="no"`;</script>' });
});

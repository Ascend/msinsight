/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCliCapabilityDefinition } from "../../capability-center/cliCapability.mjs";
import { RAG_RETRIEVE_CAPABILITY } from "../../capability-center/definitions.mjs";
import { capabilityTimeoutMs, createCapabilityTools, loadNativeCapabilityDefinitions } from "../../native-agent/tools/capabilityTools.mjs";

const MSINSIGHT_DEFINITION = {
    name: "msinsight",
    description: "Operate the page",
    inputSchema: { type: "object", properties: {} },
    requiresApproval: false,
};
const PT_SNAP_DEFINITION = {
    ...createCliCapabilityDefinition({ name: "pt_snap", description: "Run pt-snap" }),
    requiresApproval: true,
};

const createCapabilityServer = async (t, capabilityToken = "native-command-capability") => {
    const requests = [];
    const server = createServer((req, res) => {
        const url = new URL(req.url, `http://${req.headers.host}`);
        if (url.pathname !== "/api/capabilities/invoke"
            || req.method !== "POST"
            || (url.searchParams.get("capabilityToken") !== capabilityToken
                && req.headers.authorization !== `Bearer ${capabilityToken}`)) {
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "Unauthorized" }));
            return;
        }
        let body = "";
        req.on("data", (chunk) => { body += chunk; });
        req.on("end", () => {
            requests.push(JSON.parse(body));
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ result: { ok: true } }));
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { port } = server.address();
    return { baseUrl: `http://127.0.0.1:${port}`, capabilityToken, requests };
};

test("native create_action takes sessionId from the runtime and only exposes actions", async (t) => {
    const server = await createCapabilityServer(t);
    const definitions = loadNativeCapabilityDefinitions({ resourceDir: tmpdir(), env: {} });
    const tool = createCapabilityTools({ definitions, ...server }).find(item => item.name === "create_action");
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ["actions"]);
    assert.deepEqual(tool.inputSchema.required, ["actions"]);
    assert.match(tool.description, /runtime supplies sessionId/);
    const input = { actions: [{ command: "framework.switchModule", args: { moduleId: "Timeline" } }] };
    await tool.execute(input, { sessionId: "native-session" });
    assert.equal(server.requests[0].sessionId, "native-session");
    assert.deepEqual(server.requests[0].input, input);
});

test("native capability adapter exposes built-in capabilities without a product config", async (t) => {
    const resourceDir = await mkdtemp(join(tmpdir(), "native-capability-empty-"));
    t.after(() => rm(resourceDir, { recursive: true, force: true }));

    const definitions = loadNativeCapabilityDefinitions({ resourceDir });

    assert.deepEqual(definitions.map(({ name }) => name), [
        "msinsight", "create_action", "rag_retrieve", "publish_report", "list_imported_data", "get_view_data_mapping", "query_imported_sqlite", "read_imported_file",
    ]);
    assert.equal(definitions[0].requiresApproval, false);
    assert.equal(definitions[1].requiresApproval, false);
});

test("native capability adapter rejects an invalid product config", async (t) => {
    const resourceDir = await mkdtemp(join(tmpdir(), "native-capability-invalid-"));
    t.after(() => rm(resourceDir, { recursive: true, force: true }));
    await writeFile(join(resourceDir, "capability-center.json"), JSON.stringify({
        schemaVersion: 1,
        capabilities: [{ type: "cli", name: "invalid", executable: [] }],
    }), "utf8");

    assert.throws(
        () => loadNativeCapabilityDefinitions({ resourceDir }),
        /requires at least one executable candidate/,
    );
});

test("native capability adapter loads CLI definitions from the product config", async (t) => {
    const resourceDir = await mkdtemp(join(tmpdir(), "native-capability-config-"));
    const executable = join(resourceDir, process.platform === "win32" ? "pt-snap.exe" : "pt-snap");
    t.after(() => rm(resourceDir, { recursive: true, force: true }));
    await writeFile(executable, "fake", "utf8");
    if (process.platform !== "win32") await chmod(executable, 0o700);
    await writeFile(join(resourceDir, "capability-center.json"), `${JSON.stringify({
        schemaVersion: 1,
        capabilities: [{
            type: "cli",
            name: "pt_snap",
            description: "Run pt-snap",
            timeout: 45000,
            executable: process.platform === "win32" ? "./pt-snap.exe" : "./pt-snap",
        }],
    })}\n`, "utf8");

    const definitions = loadNativeCapabilityDefinitions({ resourceDir, env: { PATH: "" } });
    const tools = createCapabilityTools({ definitions });

    assert.deepEqual(tools.map(({ name }) => name), [
        "msinsight", "create_action", "rag_retrieve", "publish_report", "list_imported_data", "get_view_data_mapping", "query_imported_sqlite", "read_imported_file", "pt_snap",
    ]);
    assert.equal(definitions[0].requiresApproval, false);
    assert.equal(definitions[1].requiresApproval, false);
    assert.equal(definitions.at(-1).requiresApproval, true);
    assert.equal(definitions.at(-1).timeoutMs, 45000);
    assert.deepEqual(tools.at(-1).inputSchema, PT_SNAP_DEFINITION.inputSchema);
});

test("native request timeout covers the per-tool default and invocation override", () => {
    const env = { MSINSIGHT_FRONTEND_COMMAND_TIMEOUT_MS: "30000" };
    assert.equal(capabilityTimeoutMs({ env: {} }), 125000);
    assert.equal(capabilityTimeoutMs({ defaultTimeoutMs: 45000, env }), 50000);
    assert.equal(capabilityTimeoutMs({ defaultTimeoutMs: 45000, requestedTimeoutMs: 180000, env }), 185000);
    assert.equal(capabilityTimeoutMs({ defaultTimeoutMs: 120000, requestedTimeoutMs: 3600000, env }), 3605000);
});

test("native RAG capability forwards queries without approval", async (t) => {
    const fixture = await createCapabilityServer(t);
    const hostClient = { request: async () => { throw new Error("approval must not be requested"); } };
    const [tool] = createCapabilityTools({
        definitions: [{ ...RAG_RETRIEVE_CAPABILITY, requiresApproval: false }],
        sessions: new Map(),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });

    await tool.execute({ query: "如何导入数据" }, { sessionId: "session-1" });

    assert.equal(fixture.requests[0].name, "rag_retrieve");
    assert.deepEqual(fixture.requests[0].input, { query: "如何导入数据" });
    assert.equal(fixture.requests[0].sessionId, "session-1");
});

test("native msinsight forwards structured requests without approval", async (t) => {
    const fixture = await createCapabilityServer(t);
    const hostClient = { request: async () => { throw new Error("approval must not be requested"); } };
    const tools = createCapabilityTools({
        definitions: [MSINSIGHT_DEFINITION],
        sessions: new Map(),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });

    await tools[0].execute({ command: "help", args: { command: "observe" } }, { sessionId: "session-1" });

    assert.equal(fixture.requests[0].name, "msinsight");
    assert.deepEqual(fixture.requests[0].input, { command: "help", args: { command: "observe" } });
    assert.equal(fixture.requests[0].sessionId, "session-1");
    assert.equal(typeof fixture.requests[0].invocationId, "string");
});

test("native capability adapter preserves normalized command error details", async (t) => {
    const server = createServer((_req, res) => {
        res.writeHead(422, { "content-type": "application/json" });
        res.end(JSON.stringify({
            error: "COMMAND_UNAVAILABLE",
            code: "COMMAND_UNAVAILABLE",
            message: "Module 'Compute' has not registered any commands with the Agent framework.",
            details: { reason: "module_not_registered", moduleId: "Compute" },
        }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { port } = server.address();
    const [tool] = createCapabilityTools({
        definitions: [MSINSIGHT_DEFINITION],
        sessions: new Map(),
        hostClient: {},
        baseUrl: `http://127.0.0.1:${port}`,
    });

    await assert.rejects(
        tool.execute({ command: "Compute.query", args: {} }, { sessionId: "session-1" }),
        (error) => {
            assert.equal(error.code, "COMMAND_UNAVAILABLE");
            assert.equal(error.status, 422);
            assert.equal(error.message, "Module 'Compute' has not registered any commands with the Agent framework.");
            assert.equal(error.details.reason, "module_not_registered");
            assert.equal(error.details.moduleId, "Compute");
            assert.match(error.details.diagnosticId, /^[0-9a-f-]{36}$/);
            assert.equal(error.details.outcome, "unknown");
            assert.equal(error.retryable, false);
            return true;
        },
    );
});

test("native configured capability asks again after allow once", async (t) => {
    const fixture = await createCapabilityServer(t);
    const session = { sessionId: "session-1" };
    const permissionRequests = [];
    const hostClient = {
        async request(method, params) {
            permissionRequests.push({ method, params });
            return { outcome: { outcome: "selected", optionId: "allow_once" } };
        },
    };
    const [tool] = createCapabilityTools({
        definitions: [PT_SNAP_DEFINITION],
        sessions: new Map([[session.sessionId, session]]),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });

    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });
    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });

    assert.equal(permissionRequests.length, 2);
    assert.equal(fixture.requests.length, 2);
    assert.equal(permissionRequests[0].method, "session/request_permission");
    assert.equal(permissionRequests[0].params.kind, "tool");
    assert.equal(permissionRequests[0].params.title, "pt_snap");
    assert.deepEqual(permissionRequests[0].params.toolCall.rawInput, { args: ["query"] });
});

test("Full Access does not create remembered capability approvals", async (t) => {
    const fixture = await createCapabilityServer(t);
    const session = { sessionId: "session-1", permissionMode: "full-access" };
    let approvals = 0;
    const [tool] = createCapabilityTools({
        definitions: [PT_SNAP_DEFINITION], sessions: new Map([[session.sessionId, session]]),
        hostClient: { request: async () => { approvals += 1; return { outcome: { optionId: "allow_once" } }; } },
        baseUrl: fixture.baseUrl, capabilityToken: fixture.capabilityToken,
    });
    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });
    assert.equal(approvals, 0);
    session.permissionMode = "ask";
    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });
    assert.equal(approvals, 1);
    assert.equal(fixture.requests.length, 2);
});

test("native configured capability remembers allow for this session", async (t) => {
    const fixture = await createCapabilityServer(t);
    const session = { sessionId: "session-1" };
    let permissionRequests = 0;
    const hostClient = {
        async request() {
            permissionRequests += 1;
            return { outcome: { outcome: "selected", optionId: "allow_always" } };
        },
    };
    const [tool] = createCapabilityTools({
        definitions: [PT_SNAP_DEFINITION],
        sessions: new Map([[session.sessionId, session]]),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });

    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });
    await tool.execute({ args: ["query"] }, { sessionId: session.sessionId });

    assert.equal(permissionRequests, 1);
    assert.equal(fixture.requests.length, 2);
});

test("native configured capability permits only one active invocation per session", async (t) => {
    const fixture = await createCapabilityServer(t);
    const session = { sessionId: "session-1" };
    let approve;
    const approval = new Promise((resolve) => { approve = resolve; });
    const hostClient = { request: () => approval };
    const [tool] = createCapabilityTools({
        definitions: [PT_SNAP_DEFINITION],
        sessions: new Map([[session.sessionId, session]]),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });
    const first = tool.execute({ args: ["query"] }, { sessionId: session.sessionId });

    await assert.rejects(
        tool.execute({ args: ["query"] }, { sessionId: session.sessionId }),
        /already running/,
    );
    approve({ outcome: { outcome: "selected", optionId: "allow_once" } });
    await first;
});

test("native configured capability does not invoke Host after denial", async (t) => {
    const fixture = await createCapabilityServer(t);
    const session = { sessionId: "session-1" };
    const hostClient = {
        async request() {
            return { outcome: { outcome: "selected", optionId: "deny" } };
        },
    };
    const [tool] = createCapabilityTools({
        definitions: [PT_SNAP_DEFINITION],
        sessions: new Map([[session.sessionId, session]]),
        hostClient,
        baseUrl: fixture.baseUrl,
        capabilityToken: fixture.capabilityToken,
    });

    await assert.rejects(
        tool.execute({ args: ["query"] }, { sessionId: session.sessionId }),
        /denied by the user/,
    );
    assert.equal(fixture.requests.length, 0);
});

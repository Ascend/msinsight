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
import { resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../../app.mjs";
import { createHttpMcpAdapter } from "../../capability-adapters/http-mcp/adapter.mjs";
import { createCliCapability } from "../../capability-center/cliCapability.mjs";
import { createCapabilityCenter } from "../../capability-center/service.mjs";
import { createRuntimeState } from "../../state/runtimeState.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCitationService } from "../../services/rag/citationService.mjs";
import { createCitationCorrelation } from "../../services/rag/citationCorrelation.mjs";
import { createChatService } from "../../services/chatService.mjs";
import { createSessionActionStore } from "../../services/sessionActionStore.mjs";

const startFixture = async ({ actionStore, state = createRuntimeState(), citationService, citationCorrelation, resolveCitationSession, resolveConnectionOwner, knowledgeText = "检索结果", beforeResult } = {}) => {
    const requests = [];
    const frontendCommandService = {
        async request(request) {
            requests.push(request);
            if (actionStore && request.command === "help") return { commands: [{
                name: "framework.switchModule", title: "Switch", description: "Switch module", uiEffect: "workspace", inputSchema: { type: "object" },
            }] };
            if (actionStore && request.command === "observe") return { app: { availableModules: ["Timeline"] } };
            return { activeModule: "Timeline", command: request.command };
        },
    };
    const ragRequests = [];
    const capabilityCenter = createCapabilityCenter({
        actionStore, citationService, citationCorrelation,
        frontendCommandService,
        ragService: {
            isEnabled: () => true,
            getStatus: () => ({ enabled: true }),
            async retrieve(query) {
                ragRequests.push(query);
                await beforeResult?.(query);
                return {
                    status: "ok",
                    kbId: "mindstudio-insight",
                    kbVersion: "26.1.3",
                    retrievedChunks: [{ sourceLabel: "用户指南", knowledgeText: query === "short" ? "short" : knowledgeText }],
                };
            },
        },
    });
    capabilityCenter.register(createCliCapability({
        name: "pt_snap",
        executable: resolve("pt-snap"),
        spawnProcess: () => { throw new Error("not used in this test"); },
    }));
    const accessToken = "global-capability-token";
    const httpMcpAdapter = createHttpMcpAdapter({ capabilityCenter, accessToken, citationCorrelation, resolveCitationSession, resolveConnectionOwner });
    const server = createApp({
        capabilityCenter,
        httpMcpAdapter,
        state, capabilityToken: accessToken,
        chatService: { resolveActions: actionStore?.resolve },
        allowedOrigins: [],
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return { accessToken, httpMcpAdapter, ragRequests, requests, server, url: `http://127.0.0.1:${server.address().port}` };
};

test("OpenCode metadata binds a created marker to its session across HTTP MCP and the UI API", async t => {
    const rootDir = await mkdtemp(join(tmpdir(), "action-mcp-"));
    const state = createRuntimeState();
    state.activeAgentName = "OpenCode";
    state.sessionContexts.set("ses_owner", { pendingPrompt: true, messages: [{ role: "assistant" }] });
    const actionStore = createSessionActionStore({ rootDir, state, projectStore: { describe: () => ({}) } });
    const fixture = await startFixture({ state, actionStore, resolveCitationSession: id => state.sessionContexts.has(id) ? id : undefined });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    t.after(async () => {
        await client.close();
        await fixture.httpMcpAdapter.close();
        fixture.server.close();
        await once(fixture.server, "close");
        await rm(rootDir, { recursive: true, force: true });
    });
    const headers = { Authorization: `Bearer ${fixture.accessToken}` };
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp/capabilities", fixture.url), { requestInit: { headers } }));
    const reply = await client.callTool({ name: "create_action", _meta: { "ai.opencode/sessionID": "ses_owner" },
        arguments: { actions: [{ command: "framework.switchModule", args: { moduleId: "Timeline" } }] } });
    const { actionId } = reply.structuredContent.results[0];
    const resolve = async sessionId => {
        const response = await fetch(`${fixture.url}/api/sessions/actions`, {
            method: "POST", headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ agent: "OpenCode", sessionId, ids: [actionId] }),
        });
        assert.equal(response.status, 200);
        return (await response.json()).actions;
    };
    assert.equal((await resolve("ses_owner"))[0].args.moduleId, "Timeline");
    assert.deepEqual(await resolve("other"), []);
});

test("HTTP MCP adapter exposes and invokes global capability center tools", async (t) => {
    const fixture = await startFixture();
    t.after(async () => {
        await fixture.httpMcpAdapter.close();
        fixture.server.close();
        await once(fixture.server, "close");
    });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
        new URL("/mcp/capabilities", fixture.url),
        { requestInit: { headers: { Authorization: `Bearer ${fixture.accessToken}` } } },
    );
    t.after(() => client.close());
    await client.connect(transport);

    const listed = await client.listTools();
    const result = await client.callTool({ name: "msinsight", arguments: { command: "observe", args: {} } });
    const ragResult = await client.callTool({ name: "rag_retrieve", arguments: { query: "如何导入数据" } });

    assert.deepEqual(listed.tools.map(({ name }) => name), ["msinsight", "create_action", "rag_retrieve", "pt_snap"]);
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.structuredContent, { activeModule: "Timeline", command: "observe" });
    assert.equal(ragResult.isError, undefined);
    assert.equal(ragResult.structuredContent.status, "ok");
    assert.equal(ragResult.structuredContent.sources[0].sourceLabel, "用户指南");
    assert.deepEqual(fixture.ragRequests, ["如何导入数据"]);
    assert.equal(fixture.requests[0].sessionId, "");
});

test("HTTP MCP adapter rejects missing bearer credentials", async (t) => {
    const fixture = await startFixture();
    t.after(async () => {
        await fixture.httpMcpAdapter.close();
        fixture.server.close();
        await once(fixture.server, "close");
    });

    const response = await fetch(`${fixture.url}/mcp/capabilities`, { method: "POST" });

    assert.equal(response.status, 401);
});

test("MCP retrieval and ACP tool completion deliver message citations to the correct chat", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "mcp-citation-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const state = createRuntimeState();
    const events = [];
    const eventBus = { broadcast: (event) => events.push(event) };
    const messages = ["first", "second"].map((id) => ({ id, role: "assistant", content: [] }));
    for (const message of messages) state.sessionContexts.set(message.id, { pendingPrompt: true, messages: [message] });
    const citationService = createCitationService({ state, eventBus, storeDir });
    const citationCorrelation = createCitationCorrelation({ state, citationService });
    const chat = createChatService({ state, eventBus, citationService, citationCorrelation, sessionService: {} });
    const fixture = await startFixture({ citationService, citationCorrelation });
    t.after(async () => { await fixture.httpMcpAdapter.close(); fixture.server.close(); await once(fixture.server, "close"); });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp/capabilities", fixture.url), {
        requestInit: { headers: { Authorization: `Bearer ${fixture.accessToken}` } },
    }));
    const result = await client.callTool({ name: "rag_retrieve", arguments: { query: "guide" } });
    assert.equal(result.content.length, 2);
    assert.equal(messages[0].citations, undefined);
    assert.equal(messages[1].citations, undefined);
    chat.handleAcpNotification({ method: "session/update", params: { sessionId: "second", update: {
        sessionUpdate: "tool_call", toolCallId: "rag-call", name: "msinsight-capabilities_rag_retrieve",
        status: "pending",
    } } });
    chat.handleAcpNotification({ method: "session/update", params: { sessionId: "second", update: {
        sessionUpdate: "tool_call_update", toolCallId: "rag-call", status: "completed", content: result.content,
    } } });
    await citationCorrelation.flush(messages[1]);
    assert.equal(messages[0].citations, undefined);
    assert.ok(messages[1].citations[result.structuredContent.sources[0].citationId]);
    assert.ok(events.some((event) => event.type === "message_citations" && event.sessionId === "second"));
    assert.equal(JSON.stringify(messages[1].content).includes("Insight citation receipt:"), false);
});

test("a scoped MCP connection registers each turn before previewing and discards late results", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "mcp-scoped-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const state = createRuntimeState();
    const message = (id) => ({ id, role: "assistant", content: [] });
    const first = message("first"), second = message("second"), next = message("next"), other = message("other");
    const context = { pendingPrompt: true, messages: [first] };
    state.sessionContexts.set("owner", context);
    state.sessionContexts.set("other", { pendingPrompt: true, messages: [other] });
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const fixture = await startFixture({
        citationService: createCitationService({ state, storeDir, eventBus: { broadcast() {} } }),
        resolveConnectionOwner: (key) => key === "fixture-connection" ? "owner" : undefined,
        knowledgeText: "x".repeat(64 * 1024),
        beforeResult: (query) => { if (query === "late") { started.resolve(); return release.promise; } },
    });
    t.after(async () => { await fixture.httpMcpAdapter.close(); fixture.server.close(); });
    const client = new Client({ name: "client", version: "1" });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp/capabilities", fixture.url), {
        requestInit: { headers: { Authorization: `Bearer ${fixture.accessToken}`, "x-insight-citation-connection": "fixture-connection" } },
    }));
    const retrieve = (query) => client.callTool({ name: "rag_retrieve", arguments: { query } });
    const short = await retrieve("short");
    assert.ok(first.citations[short.structuredContent.sources[0].citationId]);
    context.messages.push(second);
    const long = await retrieve("long");
    assert.ok(long.content[0].text.length > 64 * 1024);
    assert.ok(second.citations[long.structuredContent.sources[0].citationId]);
    const delayed = retrieve("late");
    await started.promise;
    second.completionStatus = "cancelled";
    context.messages.push(next);
    release.resolve();
    const late = await delayed;
    assert.equal(second.citations[late.structuredContent.sources[0].citationId], undefined);
    assert.equal(next.citations, undefined);
    assert.equal(other.citations, undefined);
});

test("authenticated request metadata registers citations without an ACP result receipt", async (t) => {
    const storeDir = await mkdtemp(join(tmpdir(), "mcp-request-citation-"));
    t.after(() => rm(storeDir, { recursive: true, force: true }));
    const state = createRuntimeState();
    const message = { id: "answer", role: "assistant", content: [] };
    const events = [];
    state.sessionContexts.set("ses_owner", { pendingPrompt: true, messages: [message] });
    const citationService = createCitationService({ state, storeDir, eventBus: { broadcast: (event) => events.push(event) } });
    const fixture = await startFixture({ citationService, resolveCitationSession: (id) => id === "ses_owner" ? id : undefined });
    t.after(async () => { await fixture.httpMcpAdapter.close(); fixture.server.close(); await once(fixture.server, "close"); });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp/capabilities", fixture.url), {
        requestInit: { headers: { Authorization: `Bearer ${fixture.accessToken}` } },
    }));
    const retrieve = (sessionId) => client.callTool({ name: "rag_retrieve", arguments: { query: "guide" },
        _meta: { "ai.opencode/sessionID": sessionId } });
    await retrieve("ses_unknown");
    assert.equal(events.length, 0);
    const result = await retrieve("ses_owner");
    assert.equal(result.content.length, 1);
    assert.ok(message.citations[result.structuredContent.sources[0].citationId]);
    assert.ok(events.some((event) => event.type === "message_citations" && event.sessionId === "ses_owner"));
});

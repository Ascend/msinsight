/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createCapabilitySessionIntegration } from "../../capability-center/sessionIntegration.mjs";
import { createRuntimeState, resetRuntimeForAgent, restoreRuntimeState, snapshotRuntimeState } from "../../state/runtimeState.mjs";

const fixture = ({ activeAgentName = "OpenCode", agentInfoName = "OpenCode", connectionScope, configuredServers = [] } = {}) => {
    let connectionVersion = 0;
    let connected = false;
    const state = {
        ...createRuntimeState(),
        activeAgentName,
        agentInfo: { name: agentInfoName },
        agentCapabilities: { mcp: { http: true } },
    };
    const integration = createCapabilitySessionIntegration({
        baseUrl: "http://127.0.0.1:9090",
        accessToken: "capability-token",
        state,
        getMcpServers: () => configuredServers,
        getConnectionScope: () => connectionScope,
        connectionVersion: () => connectionVersion,
        hasConnections: () => connected,
    });
    return {
        integration,
        state,
        connect: () => {
            connectionVersion += 1;
            connected = true;
        },
        disconnect: () => { connected = false; },
    };
};

const expectedMcpServer = {
    type: "http",
    name: "msinsight-capabilities",
    url: "http://127.0.0.1:9090/mcp/capabilities",
    headers: [{ name: "Authorization", value: "Bearer capability-token" }],
};

test("OpenCode receives the global MCP configuration once per agent process", async () => {
    const { integration, connect } = fixture();
    const calls = [];

    await integration.withMcpServers(async (servers) => {
        calls.push(servers);
        connect();
    });
    await integration.withMcpServers(async (servers) => { calls.push(servers); });
    integration.reset();
    await integration.withMcpServers(async (servers) => { calls.push(servers); });

    assert.deepEqual(calls, [[expectedMcpServer], [], [expectedMcpServer]]);
});

test("OpenCode retries MCP injection when no MCP connection was established", async () => {
    const { integration } = fixture();
    const calls = [];

    await integration.withMcpServers(async (servers) => { calls.push(servers); });
    await integration.withMcpServers(async (servers) => { calls.push(servers); });

    assert.deepEqual(calls, [[expectedMcpServer], [expectedMcpServer]]);
});

test("OpenCode reinjects the MCP server after its connection is lost", async () => {
    const { integration, connect, disconnect } = fixture();
    const calls = [];

    await integration.withMcpServers(async (servers) => {
        calls.push(servers);
        connect();
    });
    disconnect();
    await integration.withMcpServers(async (servers) => { calls.push(servers); });

    assert.deepEqual(calls, [[expectedMcpServer], [expectedMcpServer]]);
});

test("other HTTP MCP agents receive the stable configuration for every session", async () => {
    const { integration } = fixture({ activeAgentName: "Codex", agentInfoName: "Codex" });
    const calls = [];

    await integration.withMcpServers(async (servers) => { calls.push(servers); });
    await integration.withMcpServers(async (servers) => { calls.push(servers); });

    assert.deepEqual(calls, [[expectedMcpServer], [expectedMcpServer]]);
});

test("shared and unknown transports do not acquire a session key", async () => {
    for (const [agentInfoName, connectionScope] of [["example", undefined], ["example", "shared"], ["OpenCode", "session"]]) {
        const { integration } = fixture({ agentInfoName, connectionScope });
        await integration.withMcpServers(async (servers) => {
            assert.deepEqual(servers, [expectedMcpServer]);
            return { sessionId: "a" };
        });
        assert.equal(integration.resolveConnectionOwner("a"), undefined);
    }
});

test("exclusive connections follow their confirmed session across resume but not deletion or reset", async () => {
    const { integration, state } = fixture({ agentInfoName: "example", connectionScope: "session" });
    const open = async (id, restoredId) => {
        let key;
        await integration.withMcpServers(async ([server]) => {
            key = server.headers.find(({ name }) => name === "x-insight-citation-connection").value;
            return { sessionId: id };
        }, restoredId);
        return key;
    };
    const [a, b] = await Promise.all([open("a"), open("b")]);
    assert.notEqual(a, b);
    assert.equal(integration.resolveConnectionOwner(a), "a");
    assert.equal(integration.resolveConnectionOwner(b), "b");
    assert.equal(await open("a", "a"), a);
    state.sessionContexts.delete("a");
    assert.notEqual(await open("a"), a);
    assert.equal(integration.resolveConnectionOwner(a), undefined);
    integration.reset();
    assert.equal(integration.resolveConnectionOwner(b), undefined);
});

test("exclusive sessions send configured servers but bind citations only to the host", async () => {
    const remote = { name: "remote", type: "http", url: "https://example.com/mcp", headers: [] };
    const { integration } = fixture({ agentInfoName: "example", connectionScope: "session", configuredServers: [remote] });
    let key;
    await integration.withMcpServers(async ([host, configured]) => {
        key = host.headers.find(header => header.name === "x-insight-citation-connection").value;
        assert.equal(configured.name, "remote");
        assert.deepEqual(configured.headers, []);
        return { sessionId: "a" };
    });
    assert.equal(integration.resolveConnectionOwner(key), "a");
    assert.deepEqual(integration.statuses().map(server => server.name), [expectedMcpServer.name, "remote"]);
});

test("an exclusive connection retains its session when an agent switch rolls back", async () => {
    const { integration, state } = fixture({ agentInfoName: "example", connectionScope: "session" });
    let key;
    await integration.withMcpServers(async ([server]) => {
        key = server.headers.find(({ name }) => name === "x-insight-citation-connection").value;
        return { sessionId: "existing" };
    });
    assert.equal(integration.resolveConnectionOwner(key), "existing");

    const snapshot = snapshotRuntimeState(state);
    resetRuntimeForAgent(state, { agentServers: [], activeAgentName: "replacement" });
    assert.equal(integration.resolveConnectionOwner(key), undefined);
    restoreRuntimeState(state, snapshot);

    assert.equal(integration.resolveConnectionOwner(key), "existing");
    await integration.withMcpServers(async ([server]) => {
        assert.ok(server.headers.some(({ name, value }) => name === "x-insight-citation-connection" && value === key));
    }, "existing");
});

test("session integration skips agents without HTTP MCP and the native agent", async () => {
    const unsupported = fixture();
    unsupported.state.agentCapabilities.mcp.http = false;
    assert.deepEqual(await unsupported.integration.withMcpServers(async (servers) => servers), []);

    const native = fixture({ activeAgentName: "msinsight-native", agentInfoName: "msinsight-native" });
    assert.deepEqual(await native.integration.withMcpServers(async (servers) => servers), []);
});

test("passes configured servers on ACP session requests according to transport support", async () => {
    const stdio = { name: "local", command: process.execPath, args: [], env: [] };
    const http = { name: "remote", type: "http", url: "https://example.com/mcp", headers: [] };
    const sse = { name: "legacy", type: "sse", url: "https://example.com/sse", headers: [] };
    const configuredServers = [stdio, http, sse];
    const native = fixture({ activeAgentName: "msinsight-native", agentInfoName: "msinsight-native", configuredServers });
    native.state.agentCapabilities.mcp.sse = true;
    assert.deepEqual(await native.integration.withMcpServers(async servers => servers), configuredServers);

    const external = fixture({ activeAgentName: "Codex", agentInfoName: "Codex", configuredServers });
    assert.deepEqual(await external.integration.withMcpServers(async servers => servers), [expectedMcpServer, stdio, http]);
    external.state.agentCapabilities.mcp.http = false;
    assert.deepEqual(await external.integration.withMcpServers(async servers => servers), [stdio]);
});

test("OpenCode reuses configured stdio servers and clears delivery status on reset", async () => {
    const stdio = { name: "local", command: process.execPath };
    const { integration, state } = fixture({ configuredServers: [stdio] });
    state.agentCapabilities.mcp.http = false;
    const calls = [];
    const start = servers => { calls.push(servers); return { sessionId: "first" }; };
    await Promise.all([integration.withMcpServers(start), integration.withMcpServers(start)]);
    assert.deepEqual(calls, [[stdio], []]);
    assert.deepEqual(integration.statuses(), [{ name: "local", type: "stdio", status: "sent", sessionId: "first" }]);
    integration.reset();
    assert.deepEqual(integration.statuses(), []);
});

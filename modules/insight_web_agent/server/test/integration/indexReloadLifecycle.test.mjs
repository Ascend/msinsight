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
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { strict as assert } from "node:assert";
import test from "node:test";
import { build } from "esbuild";
import { ACP_AGENT_CATALOG } from "../../services/agentDiscoveryService.mjs";

const serverEntry = fileURLToPath(new URL("../../index.mjs", import.meta.url));
const CAPABILITY_TOKEN = "reload-lifecycle-test-capability";

const fakeAgentSource = `
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import readline from "node:readline";

const mode = process.argv[2] ?? "ok";
const logPath = process.env.FAKE_AGENT_LOG;
const notifyFlagPath = process.env.FAKE_AGENT_NOTIFY_FLAG;
const requiredSkillPath = process.env.FAKE_AGENT_REQUIRED_SKILL;
const requiredClaudeSkillPath = process.env.FAKE_AGENT_REQUIRED_CLAUDE_SKILL;
const requiredCwdMarker = process.env.FAKE_AGENT_REQUIRED_CWD_MARKER;
const oldRuntimeCommandName = process.env.FAKE_AGENT_OLD_COMMAND ?? "stable-live";
const brokenInitDelayMs = Number(process.env.BROKEN_INIT_DELAY_MS ?? 0);
const log = (message) => {
    if (logPath) appendFileSync(logPath, message + "\\n");
};

log("skill_ready:" + String(!requiredSkillPath || existsSync(requiredSkillPath)));
log("claude_skill_ready:" + String(!requiredClaudeSkillPath || existsSync(requiredClaudeSkillPath)));
log("cwd_ready:" + String(!requiredCwdMarker || existsSync(join(process.cwd(), requiredCwdMarker))));
log("start:" + mode + ":" + process.pid);
if (requiredSkillPath && !existsSync(requiredSkillPath)) process.exit(86);
if (requiredCwdMarker && !existsSync(join(process.cwd(), requiredCwdMarker))) process.exit(87);
if (requiredClaudeSkillPath && !existsSync(requiredClaudeSkillPath)) process.exit(88);
let initialized = false;
const notifyFlagInterval = setInterval(() => {
    if (mode !== "ok" || !initialized || !notifyFlagPath || !existsSync(notifyFlagPath)) return;
    unlinkSync(notifyFlagPath);
    notify("session/update", {
        update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: oldRuntimeCommandName, description: "old runtime command" }],
        },
    });
}, 5);
process.on("SIGTERM", () => {
    log("signal:" + mode + ":SIGTERM");
    exitAfterShutdownNotification();
});
process.on("exit", (code) => {
    clearInterval(notifyFlagInterval);
    log("exit:" + mode + ":" + code);
});
process.stdin.on("end", () => {
    log("stdin_end:" + mode);
    exitAfterShutdownNotification();
});

const send = (id, payload) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\\n");
const notify = (method, params) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\\n");
const exitAfterShutdownNotification = () => {
    if (mode !== "fail") {
        process.exit(0);
        return;
    }
    notify("session/update", {
        update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "broken-only", description: "failed runtime command" }],
        },
    });
    setImmediate(() => process.exit(0));
};
const lineReader = readline.createInterface({ input: process.stdin });
lineReader.on("line", (line) => {
    const message = JSON.parse(line);
    if (mode === "fail" && message.method === "initialize") {
        log("initialize:" + mode);
        setTimeout(() => {
            send(message.id, { error: { code: -32000, message: "failed initialize for Broken" } });
        }, brokenInitDelayMs);
        return;
    }
    if (message.method === "initialize") {
        log("initialize:" + mode);
        initialized = true;
        send(message.id, {
            result: {
                agentInfo: { name: "Stable", version: "test" },
                agentCapabilities: { session: { list: true, delete: true } },
            },
        });
        return;
    }
    if (message.method === "session/list") {
        send(message.id, { result: { sessions: [] } });
        return;
    }
    if (message.method === "session/new") {
        send(message.id, { result: { sessionId: "stable-session-" + message.id, configOptions: [] } });
        return;
    }
    if (message.method === "session/delete" || message.method === "session/prompt") {
        send(message.id, { result: {} });
        return;
    }
    send(message.id, { result: null });
});
`;

test("bundled Host listens and serves state while its RAG worker is still initializing", { timeout: 10000 }, async (t) => {
    const fixture = await createServerFixture();
    await writeJson(join(fixture.rootDir, "acp-session-conf.json"), { ...sessionConfig(), rag: { enabled: true, failOpen: true } });
    const entry = join(fixture.rootDir, "index.mjs");
    await bundleHost(entry);
    await writeFile(join(fixture.rootDir, "rag-worker.mjs"), `
        import { parentPort } from 'node:worker_threads';
        const until = Date.now() + 3000;
        while (Date.now() < until) {}
        parentPort.postMessage({ type: 'status', status: { enabled: true, chunks: 2557 } });
        parentPort.on('message', () => {});
    `);
    const server = launchServer(fixture, { autoDiscovery: false, entry });
    t.after(async () => { await stopProcess(server); await rm(fixture.rootDir, { recursive: true, force: true }); });
    const state = await waitFor(async () => {
        const response = await requestJson(fixture.port, "/api/state");
        return response.status === 200 ? response.body : undefined;
    }, { timeoutMs: 2000 });
    assert.equal(state.ragStatus.phase, "initializing");
    await waitFor(async () => {
        const response = await requestJson(fixture.port, "/api/state");
        return response.body.ragStatus.phase === "ready";
    }, { timeoutMs: 5000 });
});

test("fail-closed RAG worker failure shuts down the bundled Host and active ACP process", { timeout: 10000 }, async (t) => {
    const fixture = await createServerFixture();
    await writeJson(join(fixture.rootDir, "acp-session-conf.json"), { ...sessionConfig(), rag: { enabled: true, failOpen: false } });
    const entry = join(fixture.rootDir, "index.mjs");
    await bundleHost(entry);
    await writeFile(join(fixture.rootDir, "rag-worker.mjs"), `
        import { parentPort } from 'node:worker_threads';
        setTimeout(() => { parentPort.postMessage({ type: 'failed', reason: 'checksum_mismatch' }); parentPort.close(); }, 300);
    `);
    const server = launchServer(fixture, { autoDiscovery: false, entry });
    t.after(async () => { await stopProcess(server); await rm(fixture.rootDir, { recursive: true, force: true }); });
    const [code] = await once(server, "exit");
    assert.equal(code, 1);
    await waitFor(async () => /exit:ok:0|stdin_end:ok|signal:ok:SIGTERM/.test(await readText(fixture.logPath)), { timeoutMs: 3000 });
});

test("refresh HTTP responses and SSE notifications share a unique discovery batch ID", { timeout: 10000 }, async (t) => {
    const fixture = await createServerFixture();
    await writeJson(join(fixture.rootDir, "agent-servers.json"), {
        activeAgent: "Stable",
        // Exclude every catalog launch from probing real local installations in this test.
        agentServers: [stableAgent(fixture.fakeAgentPath), ...ACP_AGENT_CATALOG.map(({ config }) => config)],
    });
    const server = launchServer(fixture, { autoDiscovery: false });
    let stream;
    t.after(async () => {
        await stream?.stop();
        await stopProcess(server);
        await rm(fixture.rootDir, { recursive: true, force: true });
    });
    await waitFor(async () => (await requestJson(fixture.port, "/api/state")).body.initialized, { timeoutMs: 5000 });
    stream = await recordStateEvents(fixture.port);
    await stream.ready;
    const ids = new Set();
    for (let index = 0; index < 2; index += 1) {
        const result = await requestJson(fixture.port, "/api/agents/refresh", { method: "POST" });
        assert.equal(result.status, 200);
        assert.equal(typeof result.body.discoveryId, "string");
        assert.ok(result.body.discoveryId);
        assert.equal(ids.has(result.body.discoveryId), false);
        ids.add(result.body.discoveryId);
        await waitFor(() => stream.events.some((event) => event.type === "agent_discovery_completed"
            && event.discoveryId === result.body.discoveryId));
        assert.ok(stream.events.some((event) => event.type === "agent_discovery_started"
            && event.discoveryId === result.body.discoveryId));
    }
});

test("removing custom agents updates the picker and switches only when the active entry is removed", { timeout: 15000 }, async (t) => {
    const fixture = await createServerFixture();
    const configPath = join(fixture.rootDir, "agent-servers.json");
    await writeJson(configPath, {
        activeAgent: "Stable",
        agentServers: [stableAgent(fixture.fakeAgentPath), { name: "My Agent", command: "custom", args: [], env: {} }],
    });
    await mkdir(join(fixture.rootDir, "native-agent"));
    await writeFile(join(fixture.rootDir, "native-agent", "index.mjs"), fakeAgentSource);
    const server = launchServer(fixture, { autoDiscovery: false });
    t.after(async () => { await stopProcess(server); await rm(fixture.rootDir, { recursive: true, force: true }); });
    await waitFor(async () => (await requestJson(fixture.port, "/api/state")).body.initialized, { timeoutMs: 5000 });
    const remove = (name) => requestJson(fixture.port, "/api/agent-config/servers", { method: "DELETE", body: { name } });
    const list = async () => (await requestJson(fixture.port, "/api/agents")).body;
    assert.equal((await remove("Codex")).status, 400);
    assert.equal((await remove("My Agent")).status, 200);
    assert.equal((await list()).agentServers.some(({ name }) => name === "My Agent"), false);
    assert.equal((await list()).activeAgentName, "Stable");
    assert.equal((await readText(fixture.logPath)).match(/start:ok:/g)?.length, 1);
    const result = await remove("Stable");
    assert.equal(result.status, 200);
    assert.equal(result.body.snapshot.activeAgentName, "msinsight-native");
    assert.deepEqual(result.body.snapshot.agentServers, []);
    assert.equal((await list()).activeAgentName, "msinsight-native");
    assert.equal((await list()).agentServers.some(({ name }) => name === "Stable"), false);
    assert.deepEqual(JSON.parse(await readText(configPath)), { activeAgent: "msinsight-native", agentServers: [] });
});

for (const activeAgent of ["Stable", "MyOpenCode"]) {
    test(`removal probes the uncovered catalog launch with ${activeAgent} active`, { timeout: 15000 }, async (t) => {
        const fixture = await createServerFixture();
        const { rootDir, fakeAgentPath, port } = fixture;
        const agent = { ...stableAgent(fakeAgentPath), name: "MyOpenCode", args: [fakeAgentPath, "catalog"] };
        await writeJson(join(rootDir, "agent-servers.json"), {
            activeAgent, agentServers: [stableAgent(fakeAgentPath), agent],
        });
        await mkdir(join(rootDir, "native-agent"));
        await writeFile(join(rootDir, "native-agent", "index.mjs"), fakeAgentSource);
        // Use a private catalog in the child process so no installed tools are started.
        const entry = join(rootDir, "test-entry.mjs");
        const discovery = new URL("../../services/agentDiscoveryService.mjs", import.meta.url);
        const host = new URL("../../index.mjs", import.meta.url);
        const catalog = [
            { id: "opencode", config: { ...agent, name: "OpenCode" } },
            { id: "other", config: { ...agent, name: "Other", args: [fakeAgentPath, "other"] } },
        ];
        await writeFile(entry, `
            import { ACP_AGENT_CATALOG } from "${discovery.href}";
            ACP_AGENT_CATALOG.splice(0, ACP_AGENT_CATALOG.length, ...${JSON.stringify(catalog)});
            await import("${host.href}");
        `);
        const server = launchServer(fixture, { entry, autoDiscovery: true });
        t.after(async () => { await stopProcess(server); await rm(rootDir, { recursive: true, force: true }); });
        const list = async () => (await requestJson(port, "/api/agents")).body;
        await waitFor(async () => !(await list()).discoveryLoading, { timeoutMs: 5000 });
        const countStarts = async (mode) => (await readText(fixture.logPath)).split(`start:${mode}:`).length - 1;
        const before = await countStarts("catalog");
        assert.equal(before, activeAgent === "MyOpenCode" ? 1 : 0);
        const result = await requestJson(port, "/api/agent-config/servers", { method: "DELETE", body: { name: "MyOpenCode" } });
        assert.equal(result.status, 200);
        const picker = await list();
        assert.equal(picker.agentServers.some(({ name }) => name === "MyOpenCode"), false);
        assert.equal(picker.agentServers.find(({ name }) => name === "OpenCode").available, true);
        assert.equal(result.body.snapshot.catalogAgents.find(({ name }) => name === "OpenCode").available, true);
        assert.equal(await countStarts("catalog"), before + 1);
        assert.equal(await countStarts("other"), 1);
    });
}

test("refresh reloads the active agent when only its MCP connection scope changes", { timeout: 15000 }, async (t) => {
    const fixture = await createServerFixture();
    const configPath = join(fixture.rootDir, "agent-servers.json");
    const stable = stableAgent(fixture.fakeAgentPath);
    const saveConfig = (agent) => writeJson(configPath, {
        activeAgent: stable.name,
        agentServers: [agent, ...ACP_AGENT_CATALOG.map(({ config }) => config)],
    });
    const refresh = () => requestJson(fixture.port, "/api/agents/refresh", { method: "POST" });
    await saveConfig(stable);
    const server = launchServer(fixture, { autoDiscovery: false });
    t.after(async () => { await stopProcess(server); await rm(fixture.rootDir, { recursive: true, force: true }); });
    await waitFor(async () => (await requestJson(fixture.port, "/api/state")).body.initialized, { timeoutMs: 5000 });

    await saveConfig({ ...stable, mcpConnectionScope: "session" });
    const enabled = await refresh();
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.runtimeChanged, true);
    assert.equal((await refresh()).body.runtimeChanged, false);

    await saveConfig(stable);
    const disabled = await refresh();
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.runtimeChanged, true);
});

const bundleHost = (outfile) => build({
    entryPoints: [serverEntry],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22.14",
    external: ["node:*", "onnxruntime-node", "@huggingface/tokenizers", "@node-rs/jieba", "@node-rs/jieba/dict.js"],
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});

test("workspace Skills are installed before the ACP process starts", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-index-skill-startup-"));
    const workspaceDir = join(rootDir, "agent-workspace");
    const fakeAgentPath = join(rootDir, "fake-agent.mjs");
    const logPath = join(rootDir, "fake-agent.log");
    const port = await getFreePort();
    const configuredAgent = stableAgent(fakeAgentPath);
    const installedSkillPath = join(workspaceDir, ".agents", "skills", "inspect-memory", "SKILL.md");
    const claudeSkillPath = join(workspaceDir, ".claude", "skills", "inspect-memory", "SKILL.md");

    await Promise.all([
        mkdir(join(rootDir, "prompts"), { recursive: true }),
        mkdir(join(rootDir, "skills"), { recursive: true }),
    ]);
    await writePackagedSkill(rootDir, "inspect-memory", "Inspect memory safely");
    await writeFile(fakeAgentPath, fakeAgentSource, "utf8");
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(join(workspaceDir, ".acp-cwd-marker"), "ok", "utf8");
    configuredAgent.env.FAKE_AGENT_REQUIRED_SKILL = installedSkillPath;
    configuredAgent.env.FAKE_AGENT_REQUIRED_CLAUDE_SKILL = claudeSkillPath;
    configuredAgent.env.FAKE_AGENT_REQUIRED_CWD_MARKER = ".acp-cwd-marker";
    await writeJson(join(rootDir, "agent-servers.json"), {
        activeAgent: configuredAgent.name,
        agentServers: [configuredAgent],
    });
    await writeJson(join(rootDir, "acp-session-conf.json"), sessionConfig());

    const server = launchServer({ rootDir, logPath, port }, {
        workspaceDir,
        autoDiscovery: false,
    });
    t.after(async () => {
        await stopProcess(server);
        await rm(rootDir, { recursive: true, force: true });
    });

    await waitFor(async () => {
        const response = await requestJson(port, "/api/state");
        return response.status === 200 && response.body.initialized ? response.body : undefined;
    }, { timeoutMs: 5000 });

    assert.match(await readFile(installedSkillPath, "utf8"), /Inspect memory safely/);
    assert.match(await readFile(claudeSkillPath, "utf8"), /Inspect memory safely/);
    assert.match(await readFile(logPath, "utf8"), /^skill_ready:true$/m);
    assert.match(await readFile(logPath, "utf8"), /^claude_skill_ready:true$/m);
    assert.match(await readFile(logPath, "utf8"), /^cwd_ready:true$/m);
});

test("workspace setup failure prevents the ACP process from starting", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-index-workspace-startup-failure-"));
    const workspaceDir = join(rootDir, "agent-workspace");
    const fakeAgentPath = join(rootDir, "fake-agent.mjs");
    const logPath = join(rootDir, "fake-agent.log");
    const port = await getFreePort();
    const stable = stableAgent(fakeAgentPath);

    await Promise.all([
        mkdir(join(rootDir, "prompts"), { recursive: true }),
        mkdir(join(rootDir, "skills"), { recursive: true }),
        mkdir(join(workspaceDir, ".claude", "skills"), { recursive: true }),
    ]);
    await writePackagedSkill(rootDir, "inspect-memory", "Inspect memory safely");
    await writeFile(join(rootDir, "prompts", "system.md"), "host rules", "utf8");
    await writeFile(fakeAgentPath, fakeAgentSource, "utf8");
    await writeJson(join(rootDir, "agent-servers.json"), {
        activeAgent: stable.name,
        agentServers: [stable],
    });
    await writeJson(join(rootDir, "acp-session-conf.json"), sessionConfig());

    const server = launchServer({ rootDir, logPath, port }, {
        workspaceDir,
        autoDiscovery: false,
    });
    let serverOutput = "";
    server.stdout.setEncoding("utf8");
    server.stderr.setEncoding("utf8");
    server.stdout.on("data", (chunk) => { serverOutput += chunk; });
    server.stderr.on("data", (chunk) => { serverOutput += chunk; });
    t.after(async () => {
        await stopProcess(server);
        await rm(rootDir, { recursive: true, force: true });
    });

    await once(server, "exit");

    assert.notEqual(server.exitCode, 0);
    assert.match(serverOutput, /Claude Skill path is not a directory link/);
    assert.equal(await readText(join(workspaceDir, "AGENTS.md")), "");
    assert.equal(await readText(join(workspaceDir, "CLAUDE.md")), "");
    assert.equal(await readText(logPath), "");
});

test("settings-triggered reload failure keeps the previous runtime usable and disconnects the failed adapter", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-index-reload-"));
    const workspaceDir = join(rootDir, "agent-workspace");
    const fakeAgentPath = join(rootDir, "fake-agent.mjs");
    const logPath = join(rootDir, "fake-agent.log");
    const port = await getFreePort();

    await Promise.all([
        mkdir(join(rootDir, "prompts"), { recursive: true }),
        mkdir(join(rootDir, "skills"), { recursive: true }),
    ]);
    await writeFile(fakeAgentPath, fakeAgentSource, "utf8");
    await writeJson(join(rootDir, "agent-servers.json"), {
        activeAgent: "Stable",
        agentServers: [stableAgent(fakeAgentPath)],
    });
    await writeJson(join(rootDir, "acp-session-conf.json"), sessionConfig());

    const server = spawn(process.execPath, [serverEntry, "--path", rootDir, "--resource-path", rootDir,
        "--port", String(port)], {
        cwd: rootDir,
        env: {
            ...process.env,
            ACP_CAPABILITY_TOKEN: CAPABILITY_TOKEN,
            ACP_AUTO_DISCOVERY: "0",
            ACP_CWD: workspaceDir,
            FAKE_AGENT_LOG: logPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let serverOutput = "";
    server.stdout.setEncoding("utf8");
    server.stderr.setEncoding("utf8");
    server.stdout.on("data", (chunk) => { serverOutput += chunk; });
    server.stderr.on("data", (chunk) => { serverOutput += chunk; });
    t.after(() => stopProcess(server));

    const initialState = await waitFor(async () => {
        const response = await requestJson(port, "/api/state");
        return response.status === 200 && response.body.initialized ? response.body : undefined;
    }, { timeoutMs: 5000, errorMessage: () => `server did not initialize\n${serverOutput}` });
    assert.equal(initialState.activeAgentName, "Stable");

    const initialObservation = await requestJson(port, "/api/page/observation");
    assert.deepEqual(initialObservation, { status: 200, body: { observation: null, updatedAt: null } });
    const updatedObservation = await requestJson(port, "/api/page/observation", {
        method: "POST",
        body: { observation: { route: "timeline" } },
    });
    assert.equal(updatedObservation.status, 200);
    assert.deepEqual(updatedObservation.body.observation, { route: "timeline" });
    assert.deepEqual((await requestJson(port, "/api/page/observation")).body.observation, { route: "timeline" });

    const reloadResult = await requestJson(port, "/api/agent-config/servers", {
        method: "PUT",
        body: {
            activeAgentName: "Broken",
            agentServers: [stableAgent(fakeAgentPath), brokenAgent(fakeAgentPath)],
        },
    });

    assert.equal(reloadResult.status, 500);
    assert.equal(reloadResult.body.error, "reload_failed");
    assert.equal(reloadResult.body.saved, true);
    assert.equal(JSON.parse(await readFile(join(rootDir, "agent-servers.json"), "utf8")).activeAgent, "Broken");

    const failedDisconnected = await waitFor(async () => {
        const log = await readText(logPath);
        return /signal:fail:SIGTERM|stdin_end:fail/.test(log) ? true : undefined;
    }, { timeoutMs: 500, throwOnTimeout: false });
    const stateAfterFailure = (await requestJson(port, "/api/state")).body;

    assert.deepEqual({
        initialized: stateAfterFailure.initialized,
        activeAgentName: stateAfterFailure.activeAgentName,
        agentInfoName: stateAfterFailure.agentInfo?.name,
        agentServerNames: stateAfterFailure.agentServers.map(({ name }) => name),
        availableCommands: stateAfterFailure.availableCommands,
        failedDisconnected,
    }, {
        initialized: true,
        activeAgentName: "Stable",
        agentInfoName: "Stable",
        agentServerNames: ["OpenCode", "Claude Code", "Codex", "Trae", "msinsight-native", "Stable"],
        availableCommands: [],
        failedDisconnected: true,
    });
});

test("failed settings reload preserves old-runtime notifications and never broadcasts the broken candidate", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-index-reload-staged-"));
    const workspaceDir = join(rootDir, "agent-workspace");
    const fakeAgentPath = join(rootDir, "fake-agent.mjs");
    const logPath = join(rootDir, "fake-agent.log");
    const notifyFlagPath = join(rootDir, "notify-old-runtime");
    const port = await getFreePort();

    await Promise.all([
        mkdir(join(rootDir, "prompts"), { recursive: true }),
        mkdir(join(rootDir, "skills"), { recursive: true }),
    ]);
    await writeFile(fakeAgentPath, fakeAgentSource, "utf8");
    await writeJson(join(rootDir, "agent-servers.json"), {
        activeAgent: "Stable",
        agentServers: [stableAgent(fakeAgentPath)],
    });
    await writeJson(join(rootDir, "acp-session-conf.json"), sessionConfig());

    const server = spawn(process.execPath, [serverEntry, "--path", rootDir, "--resource-path", rootDir,
        "--port", String(port)], {
        cwd: rootDir,
        env: {
            ...process.env,
            ACP_CAPABILITY_TOKEN: CAPABILITY_TOKEN,
            ACP_AUTO_DISCOVERY: "0",
            ACP_CWD: workspaceDir,
            FAKE_AGENT_LOG: logPath,
            FAKE_AGENT_NOTIFY_FLAG: notifyFlagPath,
            FAKE_AGENT_OLD_COMMAND: "stable-live",
            BROKEN_INIT_DELAY_MS: "200",
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let serverOutput = "";
    server.stdout.setEncoding("utf8");
    server.stderr.setEncoding("utf8");
    server.stdout.on("data", (chunk) => { serverOutput += chunk; });
    server.stderr.on("data", (chunk) => { serverOutput += chunk; });
    t.after(() => stopProcess(server));

    await waitFor(async () => {
        const response = await requestJson(port, "/api/state");
        return response.status === 200 && response.body.initialized ? response.body : undefined;
    }, { timeoutMs: 5000, errorMessage: () => `server did not initialize\n${serverOutput}` });

    const recorder = await recordStateEvents(port);
    t.after(() => recorder.stop());
    await recorder.ready;

    const reloadPromise = requestJson(port, "/api/agent-config/servers", {
        method: "PUT",
        body: {
            activeAgentName: "Broken",
            agentServers: [stableAgent(fakeAgentPath), brokenAgent(fakeAgentPath)],
        },
    });
    await waitFor(async () => {
        const log = await readText(logPath);
        return log.includes("initialize:fail") ? true : undefined;
    }, { timeoutMs: 1000, errorMessage: () => `failed runtime was not initialized\n${serverOutput}` });
    await writeFile(notifyFlagPath, "notify", "utf8");
    const duringReload = (await requestJson(port, "/api/state")).body;
    assert.equal(duringReload.activeAgentName, "Stable");
    assert.equal(duringReload.initialized, true);

    const reloadResult = await reloadPromise;
    assert.equal(reloadResult.status, 500);
    assert.equal(reloadResult.body.error, "reload_failed");

    const stateAfterFailure = (await requestJson(port, "/api/state")).body;
    assert.deepEqual(stateAfterFailure.availableCommands, [{ name: "stable-live", description: "old runtime command" }]);
    assert.equal(recorder.states.some((eventState) => eventState.activeAgentName === "Broken" || eventState.initialized === false), false);
});

test("SIGTERM closes the HTTP server and active ACP process", {
    skip: process.platform === "win32" ? "Windows terminates child processes directly instead of delivering SIGTERM" : false,
}, async () => {
    const fixture = await createServerFixture();
    const server = launchServer(fixture);
    await waitFor(async () => (await requestJson(fixture.port, "/api/state")).status === 200, { timeoutMs: 5000 });

    server.kill("SIGTERM");
    await once(server, "exit");

    assert.equal(server.exitCode, 0);
    await waitFor(async () => /signal:ok:SIGTERM|stdin_end:ok/.test(await readText(fixture.logPath)), {
        timeoutMs: 1000,
        errorMessage: "active ACP process was not terminated",
    });
});

test("listen failure disconnects the ACP process and exits unsuccessfully", async () => {
    const fixture = await createServerFixture();
    const blocker = createServer();
    await new Promise((resolve, reject) => {
        blocker.once("error", reject);
        blocker.listen(fixture.port, "127.0.0.1", resolve);
    });
    try {
        const server = launchServer(fixture);
        await once(server, "exit");
        assert.equal(server.exitCode, 1);
        await waitFor(async () => /signal:ok:SIGTERM|stdin_end:ok/.test(await readText(fixture.logPath)), {
            timeoutMs: 1000,
            errorMessage: "ACP process survived HTTP listen failure",
        });
    } finally {
        await new Promise((resolve) => blocker.close(resolve));
    }
});

test("startup rejects a missing capability token even on loopback", async () => {
    const fixture = await createServerFixture();
    const server = launchServer(fixture, { capabilityToken: "" });
    let stderr = "";
    server.stderr.setEncoding("utf8");
    server.stderr.on("data", (chunk) => { stderr += chunk; });

    await once(server, "exit");

    assert.equal(server.exitCode, 1);
    assert.match(stderr, /ACP_CAPABILITY_TOKEN is required/);
});

const stableAgent = (fakeAgentPath) => ({
    name: "Stable",
    command: process.execPath,
    args: [fakeAgentPath, "ok"],
    env: {},
});

const brokenAgent = (fakeAgentPath) => ({
    name: "Broken",
    command: process.execPath,
    args: [fakeAgentPath, "fail"],
    env: {},
});

const writePackagedSkill = async (rootDir, name, instructions) => {
    const directory = join(rootDir, "skills", name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: Test Skill\n---\n\n${instructions}\n`, "utf8");
};

const sessionConfig = () => ({
    requestTimeoutMs: 1000,
    promptRequestTimeoutMs: 1000,
    permissionRequestTimeoutMs: 1000,
    defaultAllowlist: {
        includeDocsRoot: true,
        includeAgentWorkspaceRoot: true,
        includeProjectRoot: true,
        extraPaths: [],
    },
});

const createServerFixture = async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-index-shutdown-"));
    const fakeAgentPath = join(rootDir, "fake-agent.mjs");
    const logPath = join(rootDir, "fake-agent.log");
    await Promise.all([
        mkdir(join(rootDir, "prompts"), { recursive: true }),
        mkdir(join(rootDir, "skills"), { recursive: true }),
    ]);
    await writeFile(fakeAgentPath, fakeAgentSource, "utf8");
    await writeJson(join(rootDir, "agent-servers.json"), {
        activeAgent: "Stable",
        agentServers: [stableAgent(fakeAgentPath)],
    });
    await writeJson(join(rootDir, "acp-session-conf.json"), sessionConfig());
    return { rootDir, fakeAgentPath, logPath, port: await getFreePort() };
};

const launchServer = ({ rootDir, logPath, port }, {
    capabilityToken = CAPABILITY_TOKEN,
    workspaceDir = join(rootDir, "agent-workspace"),
    autoDiscovery,
    entry = serverEntry,
} = {}) => spawn(process.execPath, [
    entry,
    "--path", rootDir,
    "--resource-path", rootDir,
    "--port", String(port),
], {
    cwd: rootDir,
    env: {
        ...process.env,
        ACP_CAPABILITY_TOKEN: capabilityToken,
        ACP_CWD: workspaceDir,
        MSINSIGHT_SECRETS_DPAPI: "0",
        MSINSIGHT_SECRETS_KEY_PATH: join(rootDir, ".secrets", "secrets.key"),
        FAKE_AGENT_LOG: logPath,
        ...(autoDiscovery === undefined ? {} : { ACP_AUTO_DISCOVERY: autoDiscovery ? "1" : "0" }),
    },
    stdio: ["ignore", "pipe", "pipe"],
});

const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");

const readText = async (path) => {
    try {
        return await readFile(path, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
    }
};

const requestJson = async (port, path, { method = "GET", body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
            authorization: `Bearer ${CAPABILITY_TOKEN}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
};

const recordStateEvents = async (port) => {
    const controller = new AbortController();
    const states = [];
    const events = [];
    let resolveReady;
    const ready = new Promise((resolve) => { resolveReady = resolve; });
    const response = await fetch(`http://127.0.0.1:${port}/api/events`, {
        signal: controller.signal,
        headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let pumpError;
    const pump = (async () => {
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                for (let index = buffer.indexOf("\n\n"); index !== -1; index = buffer.indexOf("\n\n")) {
                    const rawEvent = buffer.slice(0, index);
                    buffer = buffer.slice(index + 2);
                    for (const line of rawEvent.split("\n")) {
                        if (!line.startsWith("data: ")) continue;
                        const event = JSON.parse(line.slice("data: ".length));
                        events.push(event);
                        if (event.type !== "state") continue;
                        states.push(event.state);
                        resolveReady();
                    }
                }
            }
        } catch (error) {
            if (!isClosedSseError(error)) pumpError = error;
        }
    })();
    return {
        ready,
        states,
        events,
        async stop() {
            controller.abort();
            await pump;
            if (pumpError) throw pumpError;
        },
    };
};

const isClosedSseError = (error) => error.name === "AbortError" || error.message === "terminated";

const waitFor = async (probe, { timeoutMs = 1000, intervalMs = 25, throwOnTimeout = true, errorMessage } = {}) => {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const result = await probe();
            if (result) return result;
        } catch (error) {
            lastError = error;
        }
        await sleep(intervalMs);
    }
    if (!throwOnTimeout) return false;
    throw lastError ?? new Error(typeof errorMessage === "function" ? errorMessage() : errorMessage ?? "timed out waiting for condition");
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getFreePort = () => new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

const stopProcess = async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => child.kill("SIGKILL"), 1000);
    try {
        await once(child, "exit");
    } finally {
        clearTimeout(killTimer);
    }
};

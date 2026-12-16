/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { createSecretCrypto } from "../../security/secretCrypto.mjs";

const execFileAsync = promisify(execFile);
const moduleRoot = fileURLToPath(new URL("../../..", import.meta.url));
const configModuleUrl = new URL("../../config/index.mjs", import.meta.url).href;

test("normal Native Agent modules load without TypeScript support", async () => {
    await execFileAsync(process.execPath, [
        "--no-experimental-strip-types", "--input-type=module", "--eval",
        'await import("./server/native-agent/acp/sessionUpdates.mjs"); await import("./server/native-agent/runtime/aiSdkRuntime.mjs");',
    ], { cwd: moduleRoot, env: { ...process.env, MSINSIGHT_TRACE_BUILD: "release" } });
});

const loadConfigInChild = (rootDir, env = {}, resourceDir = moduleRoot, flags = []) => execFileAsync(process.execPath, [
    "--input-type=module",
    "--eval",
    "const { config } = await import(process.env.TEST_CONFIG_MODULE_URL); process.stdout.write(JSON.stringify({ captureTraceContent: config.captureTraceContent, activeAgentName: config.activeAgentName, configuredCapabilities: config.configuredCapabilities, configuredMcpServers: Object.keys(config.configuredMcpServers), memoryTuningPrompt: config.memoryTuningPrompt, slowCardAnalysisPrompt: config.slowCardAnalysisPrompt }));",
    "--", "config-probe", ...flags,
], {
    cwd: dirname(fileURLToPath(import.meta.url)),
    env: {
        ...process.env,
        ACP_ROOT: rootDir,
        ACP_RESOURCE_ROOT: resourceDir,
        ACP_CAPABILITY_TOKEN: "test-capability-token",
        TEST_CONFIG_MODULE_URL: configModuleUrl,
        ...env,
    },
});

test("only a loopback debug Host records trace bodies", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "insight-trace-config-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const mode = async (build, value, host = "127.0.0.1") => JSON.parse((await loadConfigInChild(root,
        { HOST: host, MSINSIGHT_TRACE_BUILD: build, INSIGHT_TRACE_CONTENT: value }, root, ["--trace-content"])).stdout).captureTraceContent;
    assert.equal(await mode("release", "1"), false);
    assert.equal(await mode("debug", undefined), true);
    assert.equal(await mode("debug", "0"), false);
    assert.equal(await mode("debug", "1", "0.0.0.0"), false);
});

test("Node startup creates missing ACP configuration files", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-runtime-config-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight-runtime-config-resource-"));
    t.after(() => Promise.all([rootDir, resourceDir].map((path) => rm(path, { recursive: true, force: true }))));
    // A resource fixture must not copy credentials encrypted for the developer's workspace.
    const bundledNativeConfig = { schemaVersion: 1, provider: "openai-compatible", model: "fixture-model", baseUrl: "https://example.invalid/v1", apiKey: "" };
    await writeFile(join(resourceDir, "msinsight-native.json"), JSON.stringify(bundledNativeConfig), "utf8");

    await loadConfigInChild(rootDir, {}, resourceDir);

    const agentConfig = JSON.parse(await readFile(join(rootDir, "agent-servers.json"), "utf8"));
    const nativeConfig = JSON.parse(await readFile(join(rootDir, "msinsight-native.json"), "utf8"));
    const capabilityConfig = JSON.parse(await readFile(join(rootDir, "capability-center.json"), "utf8"));
    assert.deepEqual(capabilityConfig, { schemaVersion: 1, capabilities: [], mcpServers: {} });
    assert.deepEqual(agentConfig, { agentServers: [] });
    assert.equal(nativeConfig.name, undefined);
    assert.equal(nativeConfig.model, bundledNativeConfig.model);
});

test("loads assistant prompts from the runtime resource directory", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-user-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-resource-"));
    t.after(() => Promise.all([rootDir, resourceDir].map((path) => rm(path, { recursive: true, force: true }))));
    await mkdir(join(resourceDir, "prompts"));
    await writeFile(join(resourceDir, "prompts", "memory-tuning-assistant.md"), "\ufeffMemory assistant instructions\r\n", "utf8");
    await writeFile(join(resourceDir, "prompts", "slow-card-analysis-assistant.md"), "﻿Slow card assistant instructions\r\n", "utf8");
    const { stdout } = await loadConfigInChild(rootDir, {}, resourceDir);
    const loaded = JSON.parse(stdout.trim());
    assert.equal(loaded.memoryTuningPrompt, "Memory assistant instructions");
    assert.equal(loaded.slowCardAnalysisPrompt, "Slow card assistant instructions");
});

test("strips leading YAML frontmatter from the memory assistant prompt", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-user-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-resource-"));
    t.after(() => Promise.all([rootDir, resourceDir].map((path) => rm(path, { recursive: true, force: true }))));
    await mkdir(join(resourceDir, "prompts"));
    await writeFile(
        join(resourceDir, "prompts", "memory-tuning-assistant.md"),
        "\ufeff---\r\ndescription: test\r\npermission:\r\n  bash:\r\n    \"*\": ask\r\n---\r\n\r\nMemory body\r\n\r\n---\r\n\r\nTail\r\n",
        "utf8",
    );
    const { stdout } = await loadConfigInChild(rootDir, {}, resourceDir);
    assert.equal(JSON.parse(stdout.trim()).memoryTuningPrompt, "Memory body\r\n\r\n---\r\n\r\nTail");
});

test("bundled memory assistant prompt uses pt-snap 0.4.1 command syntax", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-bundled-"));
    t.after(() => rm(rootDir, { recursive: true, force: true }));
    const { stdout } = await loadConfigInChild(rootDir);
    const prompt = JSON.parse(stdout.trim()).memoryTuningPrompt;
    assert.ok(prompt.length > 0);
    assert.equal(prompt.startsWith("---"), false);
    assert.equal(prompt.includes("permission:"), false);
    assert.equal(/--db\b/.test(prompt.replace("不存在 `--db` 选项", "")), false);
    assert.ok(prompt.includes("pt_snap"));
    assert.ok(prompt.includes("pt-snap 必须从 MindStudio Insight 能力中心指定的内置环境加载"));
    assert.equal(prompt.includes("{{PT_SNAP_COMMAND}}"), false);
    assert.equal(prompt.includes("必须且只能"), false);
    assert.equal(prompt.includes("pt-snap-fragmentation-forensics"), false);
});

test("injects the capability-center pt-snap command into the memory assistant prompt", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-memory-prompt-user-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight memory prompt resource "));
    t.after(() => Promise.all([rootDir, resourceDir].map((path) => rm(path, { recursive: true, force: true }))));
    const pythonName = process.platform === "win32" ? "python.exe" : "python3";
    const python = join(resourceDir, "python dir", pythonName);
    await mkdir(join(resourceDir, "prompts"));
    await mkdir(dirname(python));
    await writeFile(python, "fake", "utf8");
    if (process.platform !== "win32") await chmod(python, 0o700);
    await writeFile(join(resourceDir, "capability-center.json"), `${JSON.stringify({
        schemaVersion: 1,
        capabilities: [],
        mcpServers: {},
    })}\n`, "utf8");
    await writeFile(join(resourceDir, "prompts", "memory-tuning-assistant.md"), "Env:\n\n{{PT_SNAP_COMMAND}}\n", "utf8");

    const capabilityConfig = {
        schemaVersion: 1,
        capabilities: [{
            type: "cli",
            name: "pt_snap",
            command: { default: [{ executable: `./python dir/${pythonName}`, argsPrefix: ["-m", "pt_snap_cli.cli"] }] },
        }],
        mcpServers: { local: { command: process.execPath } },
    };
    await writeFile(join(rootDir, "capability-center.json"), JSON.stringify(capabilityConfig), "utf8");
    const { stdout } = await loadConfigInChild(rootDir, {}, resourceDir);
    const loaded = JSON.parse(stdout.trim());
    assert.deepEqual(loaded.configuredMcpServers, ["local"]);
    const prompt = loaded.memoryTuningPrompt;
    const quote = process.platform === "win32" ? "\"" : "'";
    assert.ok(prompt.includes(`${quote}${python}${quote} -m pt_snap_cli.cli`));
    assert.equal(prompt.includes("{{PT_SNAP_COMMAND}}"), false);
});

test("an older capability file receives the bundled profiler without overwriting local settings", {
    skip: !["win32", "darwin"].includes(process.platform),
}, async t => {
    const root = await mkdtemp(join(tmpdir(), "insight msprof upgrade "));
    t.after(() => rm(root, { recursive: true, force: true }));
    const resource = join(root, "profiler/server/insight_web_agent");
    const library = process.platform === "win32" ? "profiler/server/python/Lib" : "python/lib/python3.12";
    const pkg = join(root, library, "site-packages/msprof_mcp");
    await mkdir(resource, { recursive: true });
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "server.py"), "");
    await writeFile(join(resource, "capability-center.json"), await readFile(join(moduleRoot, "capability-center.json")));
    const file = join(root, "capability-center.json");
    const previous = JSON.stringify({ schemaVersion: 1, capabilities: [], mcpServers: {} });
    await writeFile(file, previous);
    const loaded = await loadConfigInChild(root, {}, resource);
    assert.deepEqual(JSON.parse(loaded.stdout).configuredMcpServers, ["msprof-mcp"]);
    assert.equal(await readFile(file, "utf8"), previous);
});

test("Node startup resolves configured CLI capabilities from PATH", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-runtime-config-cli-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight-runtime-resource-"));
    const binDir = await mkdtemp(join(tmpdir(), "insight-runtime-bin-"));
    const command = process.platform === "win32" ? "custom-cli.exe" : "custom-cli";
    const executable = join(binDir, command);
    t.after(() => Promise.all([
        rm(rootDir, { recursive: true, force: true }),
        rm(resourceDir, { recursive: true, force: true }),
        rm(binDir, { recursive: true, force: true }),
    ]));
    await writeFile(executable, "fake", "utf8");
    if (process.platform !== "win32") await chmod(executable, 0o700);
    await writeFile(join(resourceDir, "capability-center.json"), `${JSON.stringify({
        schemaVersion: 1,
        capabilities: [{ type: "cli", name: "custom_cli", executable: command }],
    })}\n`, "utf8");

    const { stdout } = await loadConfigInChild(rootDir, { PATH: binDir }, resourceDir);
    const [{ name, executable: resolved }] = JSON.parse(stdout.trim()).configuredCapabilities;
    assert.equal(name, "custom_cli");
    assert.equal(resolved, executable);
});

test("Node startup never overwrites existing ACP configuration", async (t) => {
    const rootDir = await mkdtemp(join(tmpdir(), "insight-runtime-config-existing-"));
    const resourceDir = await mkdtemp(join(tmpdir(), "insight-runtime-existing-resource-"));
    t.after(() => Promise.all([rootDir, resourceDir].map((path) => rm(path, { recursive: true, force: true }))));
    const existing = { activeAgent: "Custom", agentServers: [{ name: "Custom", command: "custom-acp", args: [], env: {} }] };
    await writeFile(join(rootDir, "agent-servers.json"), `${JSON.stringify(existing)}\n`, "utf8");

    await loadConfigInChild(rootDir, {}, resourceDir);

    assert.deepEqual(JSON.parse(await readFile(join(rootDir, "agent-servers.json"), "utf8")), existing);
});

test("unreadable capability JSON keeps bundled CLI tools and leaves the original file intact", async t => {
    const root = await mkdtemp(join(tmpdir(), "insight-invalid-capability-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const resource = join(root, "resources");
    await mkdir(resource);
    await writeFile(join(resource, "capability-center.json"), JSON.stringify({
        schemaVersion: 1, capabilities: [{ type: "cli", name: "bundled", executable: process.execPath }],
    }));
    const path = join(root, "capability-center.json");
    const broken = '{"schemaVersion":1,"confidential-value"';
    await writeFile(path, broken);
    const { stdout } = await loadConfigInChild(root, {}, resource);
    assert.deepEqual(JSON.parse(stdout).configuredCapabilities.map(item => item.name), ["bundled"]);
    assert.equal(await readFile(path, "utf8"), broken);
    const log = (await readdir(root)).find(name => name.endsWith(".log"));
    const diagnostics = await readFile(join(root, log), "utf8");
    assert.match(diagnostics, /Cannot load capability-center.json/);
    assert.doesNotMatch(diagnostics, /confidential-value/);
});

test("bad MCP entries and unreadable credentials are isolated without logging their contents", async t => {
    const root = await mkdtemp(join(tmpdir(), "insight-mcp-isolation-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const keyPath = join(root, "key");
    const crypto = createSecretCrypto({ keyPath, protectKey: false });
    const encrypted = crypto.sealAtRest("private-value", "unrelated-binding");
    const path = join(root, "capability-center.json");
    const original = JSON.stringify({ schemaVersion: 1, capabilities: [], mcpServers: {
        invalid: { command: 42, args: ["confidential-argument"] },
        broken: { url: "https://example.invalid/mcp", headers: { Authorization: encrypted } },
        healthy: { command: process.execPath },
    } });
    await writeFile(path, original);
    const env = { MSINSIGHT_SECRETS_KEY_PATH: keyPath, MSINSIGHT_SECRETS_DPAPI: "0" };
    const { stdout } = await loadConfigInChild(root, env, root);
    assert.deepEqual(JSON.parse(stdout).configuredMcpServers, ["healthy"]);
    assert.equal(await readFile(path, "utf8"), original);
    const log = (await readdir(root)).find(name => name.endsWith(".log"));
    const diagnostics = await readFile(join(root, log), "utf8");
    assert.match(diagnostics, /entry #1: invalid configuration/);
    assert.match(diagnostics, /entry #2: credential decryption failed/);
    assert.doesNotMatch(diagnostics, /private-value|confidential-argument|example\.invalid/);
    assert.ok(!diagnostics.includes(encrypted));
});

test("startup accepts workspace MCP ciphertext and migrates previous field bindings", async t => {
    const root = await mkdtemp(join(tmpdir(), "insight-mcp-migration-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const keyPath = join(root, "key");
    const crypto = createSecretCrypto({ keyPath, protectKey: false });
    const binding = "capability-center.json|remote|headers|";
    const existing = crypto.sealAtRest("existing", binding + "Existing");
    const previous = crypto.sealAtRest("previous", JSON.stringify(["capability-center.json", "remote", "headers", "Previous"]));
    const path = join(root, "capability-center.json");
    await writeFile(path, JSON.stringify({ schemaVersion: 1, capabilities: [], mcpServers: {
        remote: { url: "https://example.invalid/mcp", headers: { Existing: existing, Previous: previous } },
    } }));
    const env = { MSINSIGHT_SECRETS_KEY_PATH: keyPath, MSINSIGHT_SECRETS_DPAPI: "0" };
    await loadConfigInChild(root, env, root);
    const persisted = await readFile(path, "utf8");
    const { headers } = JSON.parse(persisted).mcpServers.remote;
    assert.equal(headers.Existing, existing);
    assert.equal(crypto.openAtRest(headers.Previous, binding + "Previous"), "previous");
    await loadConfigInChild(root, env, root);
    assert.equal(await readFile(path, "utf8"), persisted);
});

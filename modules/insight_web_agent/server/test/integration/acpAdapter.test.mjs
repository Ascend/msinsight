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

import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAcpAdapter, resolveCommand } from "../../infrastructure/acpAdapter.mjs";

const createMockChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.stdin = {
        destroyed: false,
        ended: false,
        writes: [],
        write(line) {
            this.writes.push(JSON.parse(line));
        },
        end() {
            this.ended = true;
            queueMicrotask(() => child.emit("exit", 0, null));
        },
    };
    child.kill = () => queueMicrotask(() => child.emit("exit", 0, null));
    return child;
};

const createAdapter = (options = {}) => {
    const children = [];
    const adapter = createAcpAdapter({
        agentServer: { name: options.agentName ?? "mock-agent", command: "mock", args: [] },
        cwd: "/tmp",
        spawnProcess: () => {
            const child = createMockChild();
            children.push(child);
            return child;
        },
        requestTimeoutMs: options.requestTimeoutMs ?? 30000,
        promptRequestTimeoutMs: options.promptRequestTimeoutMs ?? 300000,
        debug: options.debug === true,
    });
    return { adapter, children };
};

const emitLine = (child, message) => child.stdout.emit("data", `${JSON.stringify(message)}\n`);

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("createAcpAdapter returns public adapter shape", () => {
    const { adapter } = createAdapter();
    assert.equal(adapter.runtime, "stdio");
    assert.equal(adapter.agentId, "mock-agent");
    for (const key of ["request", "notify", "registerHandler", "unregisterHandler", "connect", "disconnect", "send", "onMessage"]) {
        assert.equal(typeof adapter[key], "function", key);
    }
});

test("Windows spawns explicit executables directly and retains cmd shims for command-name resolution", () => {
    assert.deepEqual(resolveCommand({ command: "C:\\Program Files\\nodejs\\node.exe", args: ["agent.mjs"] }, "win32"), {
        command: "C:\\Program Files\\nodejs\\node.exe",
        args: ["agent.mjs"],
    });
    assert.deepEqual(resolveCommand({ command: "agent.COM", args: ["serve"] }, "win32"), {
        command: "agent.COM",
        args: ["serve"],
    });
    assert.deepEqual(resolveCommand({ command: "opencode", args: ["acp"] }, "win32"), {
        command: "cmd.exe",
        args: ["/c", "opencode", "acp"],
    });
    assert.deepEqual(resolveCommand({ command: "agent.cmd", args: ["serve"] }, "win32"), {
        command: "cmd.exe",
        args: ["/c", "agent.cmd", "serve"],
    });
});

test("onMessage unsubscribe prevents further notification delivery", async () => {
    const { adapter, children } = createAdapter();
    adapter.connect();
    const messages = [];
    const unsubscribe = adapter.onMessage((message) => messages.push(message));
    emitLine(children[0], { jsonrpc: "2.0", method: "session/update", params: { step: 1 } });
    unsubscribe();
    emitLine(children[0], { jsonrpc: "2.0", method: "session/update", params: { step: 2 } });
    await sleep();
    assert.deepEqual(messages.map((message) => message.params.step), [1]);
});

test("registered ping handler responds with result", async () => {
    const { adapter, children } = createAdapter();
    adapter.connect();
    adapter.registerHandler("ping", () => ({ result: { pong: true } }));
    emitLine(children[0], { jsonrpc: "2.0", id: 1, method: "ping" });
    await sleep();
    assert.deepEqual(children[0].stdin.writes.at(-1), { jsonrpc: "2.0", id: 1, result: { pong: true } });
});

test("registered host handler overrides M0 default stub", async () => {
    const { adapter, children } = createAdapter();
    adapter.connect();
    adapter.registerHandler("fs/read_text_file", () => ({ result: { content: "ok" } }));

    emitLine(children[0], { jsonrpc: "2.0", id: 3, method: "fs/read_text_file", params: { sessionId: "s1", path: "/tmp/a" } });
    await sleep();

    assert.deepEqual(children[0].stdin.writes.at(-1), { jsonrpc: "2.0", id: 3, result: { content: "ok" } });
});

test("unregistered host request returns method_not_found error", async () => {
    const { adapter, children } = createAdapter();
    adapter.connect();
    emitLine(children[0], { jsonrpc: "2.0", id: 2, method: "missing/method" });
    await sleep();
    assert.deepEqual(children[0].stdin.writes.at(-1), {
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32601, message: "method_not_found in M0" },
    });
});

test("request rejects after timeout", async () => {
    const { adapter } = createAdapter({ requestTimeoutMs: 1 });
    adapter.connect();
    await assert.rejects(adapter.request("slow", {}), /ACP request timed out: slow/);
});

test("stdin transport failure rejects initialization without waiting for the request timeout", async () => {
    const child = createMockChild();
    child.stdin = Object.assign(new EventEmitter(), child.stdin);
    const adapter = createAcpAdapter({
        agentServer: { name: "broken", command: "broken", args: [] },
        spawnProcess: () => child,
    });
    const request = adapter.request("initialize", {});
    const failure = assert.rejects(request, /broken pipe/);
    try {
        assert.doesNotThrow(() => child.stdin.emit("error", new Error("broken pipe")));
    } finally {
        await adapter.disconnect();
    }
    await failure;
});

test("registers the pending request before sending and rejects synchronous write failures", async () => {
    const child = createMockChild();
    child.stdin.write = () => { throw new Error("stream closed"); };
    const adapter = createAcpAdapter({
        agentServer: { name: "broken", command: "broken", args: [] },
        spawnProcess: () => child,
    });
    try {
        const request = adapter.request("initialize", {});
        await assert.rejects(request, /stream closed/);
    } finally {
        await adapter.disconnect();
    }
});

test("initialization response delivered during write is not lost", async () => {
    const child = createMockChild();
    child.stdin.write = (line) => {
        const { id } = JSON.parse(line);
        emitLine(child, { jsonrpc: "2.0", id, result: { protocolVersion: 1 } });
    };
    const adapter = createAcpAdapter({
        agentServer: { name: "fast", command: "fast", args: [] },
        spawnProcess: () => child,
    });
    try {
        assert.deepEqual(await adapter.request("initialize", {}), { protocolVersion: 1 });
    } finally {
        await adapter.disconnect();
    }
});

test("a real invalid ACP process returns initialization failure without crashing the Host", async () => {
    const adapter = createAcpAdapter({
        agentServer: { name: "broken", command: process.execPath, args: ["-e", "process.exit(1)"] },
        forwardStderr: false,
    });
    try {
        await assert.rejects(adapter.request("initialize", {}), /ACP server exited|EPIPE|closed|destroyed/i);
    } finally {
        await adapter.disconnect();
    }
});

test("Native receives model idle timeout and survives that interval before Host cancellation", async () => {
    const { adapter, children } = createAdapter({ agentName: "msinsight-native", promptRequestTimeoutMs: 10 });
    const pending = adapter.request("session/prompt", { sessionId: "s1" });
    await sleep(25);
    emitLine(children[0], { jsonrpc: "2.0", id: 1, result: { ok: true } });
    await assert.doesNotReject(pending);
});

test("session/prompt activity refreshes its idle timeout", async () => {
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    adapter.connect();

    const pending = adapter.request("session/prompt", { sessionId: "s1" });
    await sleep(40);
    emitLine(children[0], { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { kind: "agent_message_chunk" } } });
    await sleep(40);
    emitLine(children[0], { jsonrpc: "2.0", id: 1, result: { ok: true } });

    await assert.doesNotReject(pending);
});

test("silent tools protect only their prompt until the last tool finishes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const prompt = adapter.request("session/prompt", { sessionId: "s1" });
    const other = adapter.request("session/prompt", { sessionId: "s2" });
    const child = children[0];
    const update = (value) => emitLine(child, { method: "session/update", params: { sessionId: "s1", update: value } });
    update({ sessionUpdate: "tool_call", toolCallId: "a", status: "in_progress" });
    update({ sessionUpdate: "tool_call", toolCallId: "b", status: "pending" });
    t.mock.timers.tick(500);
    await assert.rejects(other, /idle timed out/);
    assert.equal(child.stdin.writes.at(-1).params.sessionId, "s2");
    update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "b", title: "installing" });
    t.mock.timers.tick(500);
    update({ session_update: "tool_call_update", tool_call_id: "b", status: "failed" });
    t.mock.timers.tick(99);
    assert.equal(child.stdin.writes.length, 3);
    t.mock.timers.tick(1);
    await assert.rejects(prompt, /idle timed out/);
    assert.equal(child.stdin.writes.at(-1).params.sessionId, "s1");
});

test("finishing permission checks keeps a silent tool protected until the prompt responds", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const prompt = adapter.request("session/prompt", { sessionId: "s1" });
    const child = children[0];
    adapter.registerHandler("session/request_permission", () => ({ result: { allowed: true } }));
    emitLine(child, { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "a", status: "in_progress" },
    } });
    emitLine(child, { id: 42, method: "session/request_permission", params: { sessionId: "s1" } });
    await Promise.resolve();
    assert.equal(child.stdin.writes.at(-1).id, 42);
    t.mock.timers.tick(500);
    emitLine(child, { id: 1, result: { stopReason: "end_turn" } });
    await prompt;
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(100);
    await assert.rejects(next, /idle timed out/);
});

test("permission wait pauses prompt timeout and a handler error restarts it", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const prompt = adapter.request("session/prompt", { sessionId: "s1" });
    const decision = Promise.withResolvers();
    adapter.registerHandler("session/request_permission", () => decision.promise);
    emitLine(children[0], { id: 42, method: "session/request_permission", params: { sessionId: "s1" } });
    t.mock.timers.tick(500);
    assert.equal(children[0].stdin.writes.length, 1);
    decision.reject(new Error("permission expired"));
    await Promise.resolve();
    t.mock.timers.tick(99);
    assert.equal(children[0].stdin.writes.at(-1).error.message, "permission expired");
    t.mock.timers.tick(1);
    await assert.rejects(prompt, /idle timed out/);
});

test("cancellation of a silent tool expires without cancelling a resumed prompt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ requestTimeoutMs: 50, promptRequestTimeoutMs: 100 });
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    emitLine(children[0], { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "a", status: "in_progress" },
    } });
    adapter.notify("session/cancel", { sessionId: "s1" });
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(25);
    emitLine(children[0], { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" },
    } });
    t.mock.timers.tick(25);
    await assert.rejects(first, /cancellation timed out/);
    assert.equal(children[0].stdin.writes.length, 3);
    t.mock.timers.tick(49);
    assert.equal(children[0].stdin.writes.length, 3);
    t.mock.timers.tick(1);
    assert.equal(children[0].stdin.writes.at(-1).method, "session/cancel");
    await assert.rejects(next, /idle timed out/);
});

test("late progress after the cancellation deadline cannot pause the next prompt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ requestTimeoutMs: 50, promptRequestTimeoutMs: 100 });
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    const child = children[0];
    const report = (sessionUpdate) => emitLine(child, { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate, toolCallId: "a", status: "in_progress" },
    } });
    report("tool_call");
    adapter.notify("session/cancel", { sessionId: "s1" });
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(50);
    await assert.rejects(first, /cancellation timed out/);
    t.mock.timers.tick(10);
    report("tool_call_update");
    t.mock.timers.tick(39);
    assert.equal(child.stdin.writes.length, 3);
    t.mock.timers.tick(1);
    assert.equal(child.stdin.writes.at(-1).method, "session/cancel");
    await assert.rejects(next, /idle timed out/);
});

test("a cancelled tool's late permission is declined without entering the next prompt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const handler = t.mock.fn(() => new Promise(() => {}));
    adapter.registerHandler("session/request_permission", handler);
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    const child = children[0];
    emitLine(child, { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "a", status: "pending" },
    } });
    adapter.notify("session/cancel", { sessionId: "s1" });
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(25);
    emitLine(child, { id: 42, method: "session/request_permission", params: {
        sessionId: "s1", toolCall: { toolCallId: "a" },
    } });
    assert.equal(handler.mock.callCount(), 0);
    assert.deepEqual(child.stdin.writes.at(-1), { jsonrpc: "2.0", id: 42, result: { outcome: { outcome: "cancelled" } } });
    emitLine(child, { id: 1, result: { stopReason: "cancelled" } });
    await first;
    t.mock.timers.tick(35);
    emitLine(child, { id: 43, method: "session/request_permission", params: {
        session_id: "s1", tool_call: { tool_call_id: "a" },
    } });
    assert.equal(handler.mock.callCount(), 0);
    t.mock.timers.tick(40);
    assert.equal(child.stdin.writes.at(-1).method, "session/cancel");
    await assert.rejects(next, /idle timed out/);
});

test("a permission-only tool is isolated by session until its terminal update", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter();
    const decision = Promise.withResolvers();
    const handler = t.mock.fn(() => decision.promise);
    adapter.registerHandler("session/request_permission", handler);
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    const child = children[0];
    const ask = (id, sessionId) => emitLine(child, {
        id, method: "session/request_permission", params: { sessionId, toolCallId: "a" },
    });
    ask(41, "s1");
    adapter.notify("session/cancel", { sessionId: "s1" });
    emitLine(child, { id: 1, result: { stopReason: "cancelled" } });
    await first;
    ask(42, "s1");
    assert.equal(handler.mock.callCount(), 1);
    ask(43, "s2");
    assert.equal(handler.mock.callCount(), 2);
    emitLine(child, { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "a", status: "cancelled" },
    } });
    ask(44, "s1");
    assert.equal(handler.mock.callCount(), 3);
    decision.resolve({ result: { outcome: { outcome: "cancelled" } } });
});

test("late tool progress before cancellation acknowledgement cannot pause the next prompt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    const report = (sessionUpdate) => emitLine(children[0], { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate, toolCallId: "a", status: "in_progress" },
    } });
    report("tool_call");
    adapter.notify("session/cancel", { sessionId: "s1" });
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(60);
    report("tool_call_update");
    emitLine(children[0], { id: 1, result: { stopReason: "cancelled" } });
    await first;
    t.mock.timers.tick(40);
    assert.equal(children[0].stdin.writes.at(-1).method, "session/cancel");
    await assert.rejects(next, /idle timed out/);
});

test("activity from another session does not refresh a prompt idle timeout", async () => {
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 20 });
    adapter.connect();

    const pending = adapter.request("session/prompt", { sessionId: "s1" });
    await sleep(10);
    emitLine(children[0], { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s2", update: { kind: "agent_message_chunk" } } });

    await assert.rejects(pending, /ACP request idle timed out: session\/prompt/);
    assert.deepEqual(children[0].stdin.writes.at(-1), {
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: "s1", _meta: { msinsightCancelSource: "idle_timeout" } },
    });
});

test("disconnect closes ACP stdin before rejecting pending requests", async () => {
    const { adapter, children } = createAdapter();
    adapter.connect();
    const pending = adapter.request("never", {});
    await adapter.disconnect();
    assert.equal(children[0].stdin.ended, true);
    await assert.rejects(pending, /ACP adapter disconnected/);
});

test("unexpected process exit notifies subscribers", async () => {
    const { adapter, children } = createAdapter();
    const messages = [];
    adapter.onMessage((message) => messages.push(message));
    adapter.connect();

    children[0].emit("exit", 1, null);
    await sleep();

    assert.equal(messages[0].kind, "transport_error");
    assert.match(messages[0].error.message, /ACP server exited/);
});

test("debug transport logs redact non-ACP bodies and ACP notification payloads", async (t) => {
    const marker = "query-body-prompt-context-credential-C:/sensitive/path";
    const logs = [];
    t.mock.method(console, "error", (...values) => logs.push(values.join(" ")));
    const { adapter, children } = createAdapter({ debug: true });
    adapter.connect();

    children[0].stdout.emit("data", `${marker}\n`);
    children[0].stderr.emit("data", marker);
    emitLine(children[0], {
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1", update: { kind: "agent_message_chunk", text: marker } },
    });
    await sleep();

    assert.equal(logs.some((line) => line.includes(marker)), false);
    assert.equal(logs.some((line) => line.includes("bytes=")), true);
    assert.equal(logs.some((line) => line.includes("method=session/update")), true);
    assert.equal(logs.some((line) => line.includes("ACP stderr: bytes=")), true);
});

test("abandoning before cancel isolates stale permissions and subscriber-rejected tools", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 100 });
    const first = adapter.request("session/prompt", { sessionId: "s1" });
    const child = children[0];
    const report = (toolCallId) => emitLine(child, { method: "session/update", params: {
        sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId, status: "in_progress" },
    } });
    report("old");
    adapter.abandonSessionPrompts("s1");
    adapter.notify("session/cancel", { sessionId: "s1" });
    await assert.rejects(first, { code: "ACP_PROMPT_ABANDONED" });
    const next = adapter.request("session/prompt", { sessionId: "s1" });
    t.mock.timers.tick(60);
    emitLine(child, { id: 42, method: "session/request_permission", params: {
        sessionId: "s1", toolCall: { toolCallId: "old" },
    } });
    assert.equal(child.stdin.writes.at(-1).result.outcome.outcome, "cancelled");
    adapter.onMessage(() => false);
    report("filtered");
    t.mock.timers.tick(40);
    assert.equal(child.stdin.writes.at(-1).method, "session/cancel");
    await assert.rejects(next, { code: "ACP_IDLE_TIMEOUT" });
});

test("abandonSessionPrompts removes only matching session/prompt waiters and clears their idle timers", async () => {
    const { adapter, children } = createAdapter({ promptRequestTimeoutMs: 30 });
    adapter.connect();

    const p1 = adapter.request("session/prompt", { sessionId: "s1" });
    const p2 = adapter.request("session/prompt", { sessionId: "s2" });
    const p2Timeout = assert.rejects(p2, (err) => err.code === "ACP_IDLE_TIMEOUT");
    const cfg = adapter.request("session/set_config_option", { sessionId: "s1", configId: "model", value: "m2" });

    assert.equal(adapter.abandonSessionPrompts("s1"), 1);
    await assert.rejects(p1, (err) => err.code === "ACP_PROMPT_ABANDONED");

    // Wait beyond promptRequestTimeoutMs: s1 must NOT emit idle_timeout session/cancel.
    await sleep(50);
    await p2Timeout;
    const cancels = children[0].stdin.writes.filter((w) => w.method === "session/cancel");
    assert.equal(cancels.some((w) => w.params?.sessionId === "s1"), false);
    assert.equal(cancels.some((w) => w.params?.sessionId === "s2"), true);

    // Non-prompt RPC on s1 remains intact and resolves normally.
    emitLine(children[0], { jsonrpc: "2.0", id: 3, result: { configOptions: [] } });
    assert.deepEqual(await cfg, { configOptions: [] });
});

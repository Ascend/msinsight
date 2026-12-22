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

const METHOD_NOT_FOUND = { code: -32601, message: "method_not_found in M0" };
const DEFAULT_HOST_METHODS = [
    "session/request_permission",
    "fs/read_text_file",
    "fs/write_text_file",
    "terminal/create",
    "terminal/output",
    "terminal/release",
    "terminal/wait_for_exit",
    "terminal/kill",
];

const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_PROMPT_TIMEOUT_MS = 5 * 60 * 1000;

export const createAcpAdapter = ({
    agentServer,
    cwd,
    debug,
    spawnProcess = spawn,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    promptRequestTimeoutMs = DEFAULT_PROMPT_TIMEOUT_MS,
    forwardStderr = true,
}) => {
    const { command, args } = resolveCommand(agentServer);
    const subscribers = new Set();
    const pending = new Map();
    // Tool events can outlive both the prompt response and the cancellation deadline.
    const cancelledTools = new Map();
    const pendingHostRequests = new Map();
    const hostHandlers = new Map();
    let child;
    let transportError;
    let disconnecting = false;
    let buffer = "";
    let nextId = 1;

    hostHandlers.set("ping", () => ({ result: { pong: true } }));
    for (const method of DEFAULT_HOST_METHODS) {
        hostHandlers.set(method, () => ({ error: METHOD_NOT_FOUND }));
    }

    const rememberCancelledTools = (waiter) => {
        const ids = cancelledTools.get(waiter.sessionId) ?? new Set();
        for (const id of waiter.tools) ids.add(id);
        for (const id of waiter.permissions.values()) {
            if (id) ids.add(id);
        }
        if (ids.size) cancelledTools.set(waiter.sessionId, ids);
    };

    const notifySubscribers = (message) => {
        for (const subscriber of subscribers) {
            if (subscriber(message) === false) return false;
        }
    };

    const handleTransportError = (error) => {
        transportError = error;
        cancelledTools.clear();
        rejectPending(pending, error);
        rejectPending(pendingHostRequests, error);
        notifySubscribers({ kind: "transport_error", error });
    };

    const connect = () => {
        if (child) return;
        buffer = "";
        transportError = undefined;
        child = spawnProcess(command, args, {
            cwd,
            env: { ...process.env, ...(agentServer.env ?? {}), ...(agentServer.name === "msinsight-native" ? { MSINSIGHT_NATIVE_IDLE_TIMEOUT_MS: String(promptRequestTimeoutMs) } : {}) },
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: process.platform === "win32",
            detached: process.platform !== "win32",
        });

        child.stderr?.setEncoding?.("utf8");
        if (forwardStderr) {
            child.stderr?.on?.("data", (chunk) => {
                console.error(`ACP stderr: bytes=${Buffer.byteLength(String(chunk), "utf8")}`);
            });
        }
        child.on?.("error", handleTransportError);
        child.stdin?.on?.("error", handleTransportError);
        child.on?.("exit", (code, signal) => {
            if (disconnecting) return;
            const error = new Error(`ACP server exited code=${code} signal=${signal}`);
            handleTransportError(error);
            child = undefined;
        });

        child.stdout?.setEncoding?.("utf8");
        child.stdout?.on?.("data", (chunk) => {
            buffer += chunk;
            while (true) {
                const newline = buffer.indexOf("\n");
                if (newline === -1) break;
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                if (line) handleAcpLine({ child, debug, line, hostHandlers, notifySubscribers, pending, cancelledTools });
            }
        });
    };

    const send = (message) => {
        if (!child) connect();
        if (transportError) {
            throw transportError;
        }
        writeJson(child, message);
    };

    return {
        runtime: "stdio",
        agentId: agentServer.name,
        request(method, params) {
            const id = nextId++;
            return new Promise((resolve, reject) => {
                // Native 自主管理模型超时/重试；Host 仅以较宽时限检测进程失联。
                const timeoutMs = method === "session/prompt" ? (agentServer.name === "msinsight-native" ? Math.max(30000, promptRequestTimeoutMs * 2) : promptRequestTimeoutMs) : requestTimeoutMs;
                const sessionId = method === "session/prompt" ? readSessionId(params) : undefined;
                const waiter = { id, resolve, reject, method, sessionId, timeout: undefined };
                if (sessionId) {
                    waiter.tools = new Set();
                    waiter.permissions = new Map();
                }
                const onTimeout = () => {
                    pending.delete(id);
                    if (waiter.cancelling) return reject(new Error("ACP prompt cancellation timed out"));
                    if (sessionId && child && !disconnecting) writeJson(child, { jsonrpc: "2.0", method: "session/cancel", params: { sessionId, _meta: { msinsightCancelSource: "idle_timeout" } } });
                    reject(Object.assign(
                        new Error(`ACP request ${sessionId ? "idle " : ""}timed out: ${method}`),
                        { code: sessionId ? "ACP_IDLE_TIMEOUT" : "ACP_TIMEOUT" },
                    ));
                };
                waiter.refreshTimeout = () => {
                    clearTimeout(waiter.timeout);
                    if (!waiter.cancelling && (waiter.tools?.size || waiter.permissions?.size)) return;
                    waiter.timeout = setTimeout(onTimeout, waiter.cancelling ? requestTimeoutMs : timeoutMs);
                };
                waiter.refreshTimeout();
                pending.set(id, waiter);
                try {
                    send({ jsonrpc: "2.0", id, method, params });
                } catch (error) {
                    pending.delete(id);
                    clearTimeout(waiter.timeout);
                    reject(error);
                }
            });
        },
        notify(method, params) {
            send({ jsonrpc: "2.0", method, params });
            if (method === "session/cancel") {
                // A later prompt may reuse this session before cancellation is acknowledged.
                const sessionId = readSessionId(params);
                for (const waiter of activePrompts(pending, sessionId)) {
                    rememberCancelledTools(waiter);
                    waiter.cancelling = true;
                    waiter.refreshTimeout();
                }
            }
        },
        abandonSessionPrompts(sessionId) {
            const target = String(sessionId ?? "").trim();
            if (!target) return 0;
            let count = 0;
            for (const [id, waiter] of pending) {
                if (waiter.method === "session/prompt" && waiter.sessionId === target) {
                    if (!waiter.cancelling) rememberCancelledTools(waiter);
                    pending.delete(id);
                    clearTimeout(waiter.timeout);
                    waiter.reject(Object.assign(
                        new Error("ACP session prompt abandoned after cancel"),
                        { code: "ACP_PROMPT_ABANDONED" },
                    ));
                    count += 1;
                }
            }
            return count;
        },
        registerHandler(method, handler) {
            hostHandlers.set(method, handler);
        },
        unregisterHandler(method) {
            hostHandlers.delete(method);
        },
        connect,
        async disconnect() {
            const current = child;
            child = undefined;
            disconnecting = true;
            if (current) {
                await new Promise((resolve) => {
                    const timeout = setTimeout(() => {
                        terminateProcessTree(current, "SIGKILL");
                        resolve();
                    }, 1000);
                    current.once?.("exit", () => {
                        clearTimeout(timeout);
                        resolve();
                    });
                    if (!requestGracefulExit(current)) terminateProcessTree(current, "SIGTERM");
                });
            }
            rejectPending(pending, new Error("ACP adapter disconnected"));
            cancelledTools.clear();
            rejectPending(pendingHostRequests, new Error("ACP adapter disconnected"));
            buffer = "";
            disconnecting = false;
        },
        send,
        onMessage(handler) {
            subscribers.add(handler);
            return () => subscribers.delete(handler);
        },
    };
};

const requestGracefulExit = (child) => {
    try {
        if (typeof child?.stdin?.end !== "function" || child.stdin.destroyed) return false;
        child.stdin.end();
        return true;
    } catch {
        return false;
    }
};

const terminateProcessTree = (child, signal) => {
    if (!child?.pid) return;
    try {
        if (process.platform === "win32") {
            spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
                stdio: "ignore",
                windowsHide: true,
            }).unref();
            return;
        }
        if (process.platform !== "win32") {
            process.kill(-child.pid, signal);
            return;
        }
    } catch (error) {
        if (error.code !== "ESRCH") child.kill?.(signal);
    }
};

const handleAcpLine = async ({ child, debug, line, hostHandlers, notifySubscribers, pending, cancelledTools }) => {
    let message;
    try {
        message = JSON.parse(line);
    } catch (_error) {
        if (debug) console.error(`Ignoring non-ACP stdout: bytes=${Buffer.byteLength(line, "utf8")}`);
        return;
    }
    const tool = message.method === "session/update" ? readToolUpdate(message.params) : undefined;
    const permission = message.method === "session/request_permission" && message.id !== undefined;
    const sessionId = readSessionId(message.params);
    const toolId = permission ? readToolId(message.params) : tool?.id;
    const cancelled = cancelledTools.get(sessionId);
    if (toolId && cancelled?.has(toolId)) {
        if (permission) {
            writeJson(child, { jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "cancelled" } } });
        } else {
            updateActiveTools(cancelled, tool);
            if (!cancelled.size) cancelledTools.delete(sessionId);
        }
        return;
    }
    const notification = message.method && message.id === undefined;
    if (notification) {
        if (debug) console.error(`ACP notification: method=${String(message.method)}`);
        if (notifySubscribers(message) === false) return;
    }
    const prompts = activePrompts(pending, sessionId);
    for (const waiter of prompts) {
        if (tool) updateActiveTools(waiter.tools, tool);
        if (permission) waiter.permissions.set(message.id, toolId);
        waiter.refreshTimeout();
    }

    if (notification) return;

    if (message.method && message.id !== undefined) {
        const handler = hostHandlers.get(message.method);
        try {
            if (!handler) {
                writeJson(child, { jsonrpc: "2.0", id: message.id, error: METHOD_NOT_FOUND });
                return;
            }
            const response = await handler(message.params);
            if (response?.error) {
                writeJson(child, { jsonrpc: "2.0", id: message.id, error: response.error });
            } else if (response && Object.hasOwn(response, "result")) {
                writeJson(child, { jsonrpc: "2.0", id: message.id, result: response.result });
            } else {
                writeJson(child, { jsonrpc: "2.0", id: message.id, result: response ?? null });
            }
        } catch (error) {
            writeJson(child, { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: error.message } });
        } finally {
            for (const waiter of prompts) {
                if (!pending.has(waiter.id) || waiter.cancelling) continue;
                if (permission) waiter.permissions.delete(message.id);
                waiter.refreshTimeout();
            }
        }
        return;
    }

    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timeout);

    if (message.error) {
        const errorDetail = message.error.data?.details ?? message.error.message ?? JSON.stringify(message.error);
        const error = new Error(errorDetail);
        if (message.error.code === -32002 && typeof message.error.data?.sessionId === "string") {
            error.missingSessionId = message.error.data.sessionId;
        }
        waiter.reject(error);
    } else {
        waiter.resolve(message.result ?? null);
    }
};

const writeJson = (child, value) => {
    child.stdin.write(`${JSON.stringify(value)}\n`);
};

const readSessionId = (params) => String(params?.sessionId ?? params?.session_id ?? "").trim();

const activePrompts = (pending, sessionId) => {
    if (!sessionId) return [];
    return [...pending.values()].filter((waiter) => waiter.sessionId === sessionId && !waiter.cancelling);
};

const readToolId = (value) => {
    const tool = value?.toolCall ?? value?.tool_call ?? value;
    return String(tool?.toolCallId ?? tool?.tool_call_id ?? tool?.id ?? "").trim();
};

const readToolUpdate = (params) => {
    if (!params) return;
    const update = params.update ?? params.sessionUpdate ?? params.session_update ?? params;
    const kind = update.sessionUpdate ?? update.session_update ?? update.type ?? update.kind;
    if (!["tool_call", "tool_call_update", "toolCall", "toolCallUpdate"].includes(kind)) return;
    const tool = update.toolCall ?? update.tool_call ?? update;
    const id = readToolId(update);
    if (!id) return;
    return { id, kind, status: String(tool.status ?? "").toLowerCase() };
};

const updateActiveTools = (tools, { id, kind, status }) => {
    // A partial tool update can carry only output, without a status change.
    if (["pending", "in_progress", "running", "waiting"].includes(status) ||
        (!status && (kind === "tool_call" || kind === "toolCall"))) {
        tools.add(id);
    } else if (["completed", "success", "succeeded", "done", "failed", "error", "cancelled", "canceled"].includes(status)) {
        tools.delete(id);
    }
};

const rejectPending = (pendingRequests, error) => {
    for (const waiter of pendingRequests.values()) {
        clearTimeout(waiter.timeout);
        waiter.reject(error);
    }
    pendingRequests.clear();
};

export const resolveCommand = (agentServer, platform = process.platform) => {
    if (platform === "win32" && !/\.(?:com|exe)$/i.test(agentServer.command)) {
        return { command: "cmd.exe", args: ["/c", agentServer.command, ...agentServer.args] };
    }
    return { command: agentServer.command, args: agentServer.args };
};

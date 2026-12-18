/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionActionStore } from "../../services/sessionActionStore.mjs";
import { createSessionService } from "../../services/sessionService.mjs";
import { createRuntimeState } from "../../state/runtimeState.mjs";
import { createArtifactService } from "../../services/artifactService.mjs";
import { createCapabilityCenter } from "../../capability-center/service.mjs";

const fixture = t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'session-actions-'));
    t.after(() => rmSync(rootDir, { force: true, recursive: true }));
    const state = { activeAgentName: 'OpenCode', sessionContexts: new Map(['one', 'two'].map(id => [id, {
        pendingPrompt: true, messages: [{ role: 'assistant' }],
    }])) };
    const open = () => createSessionActionStore({ rootDir, state, projectStore: {
        describe: () => ({ projectName: 'A', projectPath: '/a' }),
    } });
    return { state, open, rootDir };
};

const cleanupFixture = (t, request) => {
    const { state, open } = fixture(t);
    const store = open();
    for (const sessionId of state.sessionContexts.keys()) {
        store.capture({ trustedSession: true, sessionId }).register([{ actionId: 'saved' }]);
    }
    Object.assign(state, createRuntimeState(), {
        activeAgentName: 'OpenCode', agentCapabilities: { loadSession: true, session: { list: {}, archive: {} } },
    });
    const service = createSessionService({ state, config: { cwd: '/workspace' }, acpClient: { request }, actionStore: store });
    const exists = id => open().resolve('OpenCode', id, ['saved']).length > 0;
    return { state, service, exists };
};

test('cleanup checks all directories and archived pages without changing the visible list', async t => {
    const calls = [];
    const { service, exists } = cleanupFixture(t, async (method, params) => {
        assert.equal(method, 'session/list');
        calls.push(params);
        if (params.cwd) return { sessions: [] };
        if (!params.cursor) return { sessions: [{ sessionId: 'other' }], nextCursor: 'next' };
        return { sessions: [{ sessionId: 'two', archived: true }] };
    });
    assert.deepEqual(await service.listSessions(), []);
    assert.deepEqual(calls, [{ cwd: '/workspace' }, { archived: 'include' }, { archived: 'include', cursor: 'next' }]);
    assert.equal(exists('one'), false);
    assert.equal(exists('two'), true);
});

for (const scenario of ['unsupported', 'offline', 'repeated cursor', 'malformed', 'switched', 'inconsistent']) {
    test(`retain actions when session listing is ${scenario}`, async t => {
        const { service, state, exists } = cleanupFixture(t, async (method, params) => {
            if (params.cwd) return { sessions: [{ sessionId: 'visible' }] };
            if (scenario === 'offline') throw new Error('disconnected');
            if (scenario === 'switched') state.activeAgentName = 'Other';
            if (scenario === 'malformed') return { sessions: [{ sessionId: 'visible' }, {}] };
            if (scenario === 'inconsistent') return { sessions: [] };
            return { sessions: [{ sessionId: 'visible' }], nextCursor: scenario === 'repeated cursor' ? 'next' : null };
        });
        if (scenario === 'unsupported') delete state.agentCapabilities.session.archive;
        await service.listSessions();
        assert.ok(exists('one') && exists('two'));
    });
}

test('cleanup protects sessions opened during pagination', async t => {
    const { service, state, exists } = cleanupFixture(t, async (method, params) => {
        if (params.archived) state.sessionContexts.set('one', { pendingPrompt: true });
        return { sessions: [] };
    });
    await service.listSessions();
    assert.ok(exists('one'));
    assert.equal(exists('two'), false);
});

test('load only removes actions on a matching structured session-not-found error', async t => {
    let missingSessionId;
    const { service, exists } = cleanupFixture(t, async () => {
        throw Object.assign(new Error('Resource not found'), { missingSessionId });
    });
    await service.loadSessionById('one');
    assert.ok(exists('one'));
    missingSessionId = 'two';
    await service.loadSessionById('one');
    assert.ok(exists('one') && exists('two'));
    missingSessionId = 'one';
    await service.loadSessionById('one');
    assert.equal(exists('one'), false);
    assert.ok(exists('two'));
});

test('a confirmed receipt survives a failed write and retries on lookup after the turn', t => {
    const { open, rootDir, state } = fixture(t);
    const store = open();
    const actionReceipt = store.capture({ trustedSession: false, sessionId: 'one' }).register([{ actionId: 'retry' }]);
    const blocked = join(rootDir, '.msinsight_actions');
    writeFileSync(blocked, 'blocked');
    store.consume('one', { output: { actionReceipt, sessionId: 'one' } }, { name: 'create_action', status: 'completed' });
    state.sessionContexts.clear();
    assert.throws(() => store.resolve('OpenCode', 'one', ['retry']), /Unable to save/);
    rmSync(blocked);
    assert.deepEqual(store.resolve('OpenCode', 'two', ['retry']), []);
    assert.equal(store.resolve('OpenCode', 'one', ['retry'])[0].projectName, 'A');
    assert.equal(open().resolve('OpenCode', 'one', ['retry']).length, 1);
});

test('shared MCP binds only on the completed receipt of an eligible turn', t => {
    const { open, state } = fixture(t);
    const store = open();
    const { register } = store.capture({ trustedSession: false, sessionId: "one" });
    const action = { actionId: 'test-id', label: 'A' };
    const actionReceipt = register([action]);
    const tool = { name: 'msinsight-capabilities_create_action', status: 'completed' };
    const source = { rawOutput: { output: JSON.stringify({ actionReceipt, sessionId: "one" }) } };
    store.consume('two', { output: { actionReceipt, sessionId: 'two' } }, tool);
    store.consume('two', source, tool);
    store.consume('one', source, { ...tool, status: 'failed' });
    assert.deepEqual(store.resolve('OpenCode', 'two', ['test-id']), []);
    assert.deepEqual(store.resolve('OpenCode', 'one', ['test-id']), []);
    store.consume('one', source, tool);
    assert.equal(open().resolve('OpenCode', 'one', ['test-id'])[0].label, 'A');
    assert.deepEqual(store.resolve('Native', 'one', ['test-id']), []);
    const late = register([{ actionId: 'late' }]);
    state.sessionContexts.get('one').messages.push({ role: 'assistant' });
    store.consume('one', { output: { actionReceipt: late, sessionId: 'one' } }, tool);
    assert.deepEqual(store.resolve('OpenCode', 'one', ['late']), []);
});

test('created markers survive restart, resolve in order and become independent report snapshots', async t => {
    const { open, rootDir } = fixture(t);
    const store = open();
    const sourceId = '11111111-2222-4333-8888-555555555555';
    const command = 'MemScope.context.selectDevice';
    const artifactService = createArtifactService({ storeDir: join(rootDir, 'reports') });
    const center = createCapabilityCenter({ actionStore: store, artifactService, frontendCommandService: {
        request: async ({ command: name }) => name === 'observe' ? { app: { reportSourceId: sourceId } } : { commands: [{
            name: command, uiEffect: 'workspace', title: 'Device', description: 'Select device', inputSchema: { type: 'object' },
        }] },
    } });
    const owner = { sessionId: 'one', trustedSession: true };
    const create = deviceId => center.invoke({ ...owner, name: 'create_action', input: { actions: [{
        command, args: { deviceId }, label: '选择设备', labelEn: 'Select device', descriptionEn: 'Switch device',
    }] } });
    const responses = await Promise.all([create('0'), create('1')]);
    assert.equal(responses[0].reportBinding, 'actionId');
    const ids = responses.map(({ results }) => results[0].actionId);
    assert.match(responses[0].results[0].marker, /^<insight-action>act_[a-f0-9]{32}<\/insight-action>$/);
    assert.deepEqual(open().resolve('OpenCode', 'one', ids).map(item => item.args.deviceId), ['0', '1']);
    assert.equal(open().resolve('OpenCode', 'one', ids)[0].descriptionEn, 'Switch device');
    assert.throws(() => store.reportActions(owner, ids, 'reloaded'), /current session and data source/);
    const input = { title: 'Test', html: `<button data-insight-action="${ids[0]}">Go</button>`, sourceId };
    await assert.rejects(center.invoke({ name: 'publish_report', input }), /complete actions array/);
    const explicit = await center.invoke({ name: 'publish_report', input: {
        ...input, html: '<button data-insight-action="device">Go</button>',
        actions: [{ id: 'device', label: 'Select device', command, args: { deviceId: '0' } }],
    } });
    assert.equal((await artifactService.get(explicit.artifactId)).actions[0].id, 'device');
    await assert.rejects(center.invoke({ ...owner, sessionId: 'two', name: 'publish_report', input }));
    const report = await center.invoke({ ...owner, name: 'publish_report', input });
    store.remove('OpenCode', 'one');
    assert.deepEqual(open().resolve('OpenCode', 'one', ids), []);
    assert.equal((await artifactService.get(report.artifactId)).actions[0].args.deviceId, '0');
    assert.equal((await artifactService.get(report.artifactId)).actions[0].labelEn, 'Select device');
});

test('concurrent shared calls only accept the session named by the request, receipt and ACP event', async t => {
    const { open } = fixture(t);
    const actionStore = open();
    const center = createCapabilityCenter({ actionStore, frontendCommandService: {
        request: async ({ command }) => command === 'observe' ? { app: { availableModules: ['Timeline'] } } : { commands: [{
            name: 'framework.switchModule', uiEffect: 'workspace', title: 'Switch', description: 'Navigate', inputSchema: { type: 'object' },
        }] },
    } });
    const call = sessionId => center.invoke({ name: 'create_action', input: { sessionId, actions: [
        { command: 'framework.switchModule', args: { moduleId: 'Timeline' }, label: sessionId },
    ] } });
    await assert.rejects(call(undefined));
    const results = await Promise.all(['one', 'two'].map(call));
    assert.ok(results.every(result => result.reportBinding === 'explicitActions'));
    const ids = results.map(item => item.results[0].actionId);
    const consume = (id, result) => actionStore.consume(id, { output: JSON.stringify(result) }, { name: 'create_action', status: 'completed' });
    consume('two', results[0]);
    consume('one', results[1]);
    for (const id of ['one', 'two']) assert.deepEqual(actionStore.resolve('OpenCode', id, ids), []);
    for (const result of results.reverse()) {
        consume(result.sessionId, result);
        assert.deepEqual(actionStore.resolve('OpenCode', result.sessionId, ids).map(item => item.label), [result.sessionId]);
    }
});

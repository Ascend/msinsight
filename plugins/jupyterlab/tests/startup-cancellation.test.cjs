/* Copyright (c) 2026 Huawei Technologies Co.,Ltd. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function fixture() {
    const requests = [], terminated = [], timers = new Map();
    const window = {
        location: { href: 'http://localhost:8888/lab' },
        setTimeout(callback, timeout) { const key = {}; timers.set(key, { callback, timeout }); return key; },
        clearTimeout(key) { timers.delete(key); },
    };
    class ReactWidget {
        title = {};
        isDisposed = false;
        dispose() { this.isDisposed = true; }
        close() {}
    }
    const connection = {
        makeSettings: () => ({ baseUrl: '/' }),
        makeRequest(url, init) {
            const response = deferred();
            requests.push({ url, signal: init.signal, response });
            const abort = () => response.reject(new Error('aborted'));
            if (init.signal.aborted) abort();
            else init.signal.addEventListener('abort', abort, { once: true });
            return response.promise;
        },
    };
    const modules = {};
    function load(name, imports) {
        const filename = path.resolve(__dirname, '../src', name);
        const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: filename, reportDiagnostics: true,
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
        });
        assert.equal((result.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
        const exports = {};
        vm.runInNewContext(result.outputText, {
            exports, require: id => imports[id] || {}, window, URL, AbortController, console,
        }, { filename });
        return exports;
    }
    modules.static = load('staticMindStudio.ts', {
        '@jupyterlab/services': { ServerConnection: connection },
        './privateMindStudio': {
            getIFrameConfigUrl: () => '/config',
            getMindStudioInstanceUrl: (_base, _proxy, _port, id) => `http://localhost:8888/view?profilerServerId=${id}`,
        },
    });
    modules.api = load('mindstudio.ts', { './staticMindStudio': modules.static });
    modules.manager = load('manager.ts', { './mindstudio': modules.api });
    modules.widget = load('biz/widget.tsx', { '@jupyterlab/apputils': { ReactWidget } });
    const manager = Object.create(modules.manager.MindStudioManager.prototype);
    manager.terminateIframe = async id => { terminated.push(id); };
    const create = () => new modules.widget.MindStudioReactWidget({ mindstudioManager: manager, app: {} });
    const respond = (index, id) => requests[index].response.resolve({ status: 200, json: async () => ({ profilerServerId: id }) });
    return { create, requests, terminated, timers, respond };
}

test('closing a pending tab aborts only its own HTTP startup request', async () => {
    const f = fixture(), first = f.create(), second = f.create();
    const one = first.startIframeUrl(), two = second.startIframeUrl();
    const rejected = assert.rejects(one, /aborted/);
    assert.equal(first.startIframeUrl(), one);
    assert.equal(f.requests.length, 2);
    first.dispose();
    await rejected;
    assert.equal(f.requests[0].signal.aborted, true);
    assert.equal(f.requests[1].signal.aborted, false);
    f.respond(1, 'second');
    await two;
    second.dispose();
    assert.deepEqual(f.terminated, ['second']);
    assert.equal(f.timers.size, 0);
});

test('closing an established tab terminates its paired session once', async () => {
    const f = fixture(), tab = f.create();
    const started = tab.startIframeUrl();
    f.respond(0, 'owned');
    await started;
    tab.dispose();
    tab.dispose();
    assert.deepEqual(f.terminated, ['owned']);
});

test('closing after response headers still reads the ID and reclaims the late session', async () => {
    const f = fixture(), tab = f.create(), body = deferred(), reading = deferred();
    const started = tab.startIframeUrl();
    const rejected = assert.rejects(started, /tab has been closed/);
    f.requests[0].response.resolve({ status: 200, json: () => { reading.resolve(); return body.promise; } });
    await reading.promise;
    tab.dispose();
    assert.equal(f.requests[0].signal.aborted, false);
    body.resolve({ profilerServerId: 'late' });
    await rejected;
    assert.deepEqual(f.terminated, ['late']);
    assert.equal(f.timers.size, 0);
});

test('45-second client deadline aborts a pending startup', async () => {
    const f = fixture(), tab = f.create();
    const started = tab.startIframeUrl();
    const rejected = assert.rejects(started, /aborted/);
    const [timer] = f.timers.values();
    assert.equal(timer.timeout, 45000);
    timer.callback();
    await rejected;
    assert.equal(f.requests[0].signal.aborted, true);
    assert.equal(f.timers.size, 0);
});

test('client timeout after headers reclaims the session without aborting the response body', async () => {
    const f = fixture(), tab = f.create(), body = deferred(), reading = deferred();
    const started = tab.startIframeUrl();
    const rejected = assert.rejects(started, /tab has been closed/);
    f.requests[0].response.resolve({ status: 200, json: () => { reading.resolve(); return body.promise; } });
    await reading.promise;
    const [timer] = f.timers.values();
    timer.callback();
    assert.equal(f.requests[0].signal.aborted, false);
    body.resolve({ profilerServerId: 'timed-out' });
    await rejected;
    assert.deepEqual(f.terminated, ['timed-out']);
});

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
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { runUpdaterTests } = require('./run-updater.cjs');

function invoke(platform, result, arch = 'x64') {
    const calls = [];
    const messages = [];
    const status = runUpdaterTests({
        platform,
        arch,
        execute: (...args) => { calls.push(args); return result; },
        stdout: { write: text => messages.push(text) },
        stderr: { write: text => messages.push(text) },
    });
    return { status, calls, messages: messages.join('') };
}

test('unsupported agents do not report a successful updater test run', () => {
    const result = invoke('freebsd', null);
    assert.equal(result.status, 2);
    assert.equal(result.calls.length, 0);
    assert.match(result.messages, /not executed/);
});

test('the native entry accepts exactly the five supported OS and architecture targets', () => {
    const success = { status: 0, stdout: 'test result: ok. 1 passed; 0 failed;\n' };
    for (const [platform, arch] of [
        ['win32', 'x64'], ['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'x64'], ['darwin', 'arm64'],
    ]) {
        assert.equal(invoke(platform, success, arch).status, 0, `${platform}/${arch}`);
    }
    for (const [platform, arch] of [['win32', 'arm64'], ['win32', 'ia32'], ['linux', 'arm'], ['darwin', 'ia32']]) {
        const result = invoke(platform, success, arch);
        assert.equal(result.status, 2, `${platform}/${arch}`);
        assert.equal(result.calls.length, 0);
    }
});

test('all supported agents select the native manifest without requiring a GUI to run UT', () => {
    for (const platform of ['win32', 'linux', 'darwin']) {
        const result = invoke(platform, { status: 0, stdout: 'test result: ok. 19 passed; 0 failed;\n' });
        assert.equal(result.status, 0, platform);
        const expected = path.resolve(__dirname, '..', ...(platform === 'linux' ? ['linux'] : []));
        assert.equal(result.calls[0][2].cwd, expected);
        assert.ok(result.calls[0][1].includes(path.join(expected, 'Cargo.toml')));
        assert.ok(result.calls[0][1].includes('--no-default-features'));
        assert.ok(result.calls[0][1].includes('http,desktop-updater'));
    }
});

test('the default LLT chain wires native and installer update tests with LF line endings', () => {
    const root = path.resolve(__dirname, '../..');
    const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
    const entry = scripts['test:update:installer'];
    assert.ok(entry);
    for (const name of ['installer.test.cjs', 'unix-installer.test.cjs', 'run-updater.test.cjs']) {
        assert.ok(entry.includes(`platform/tests/${name}`), name);
    }
    const llt = fs.readFileSync(path.join(root, 'build/llt_test.sh'), 'utf8');
    assert.match(llt, /MINGW\*.*Linux\*.*Darwin\*/);
    assert.match(llt, /npm run test:update:installer/);
    assert.match(llt, /set -e/);
    assert.ok(llt.indexOf('npm run test:update:native') < llt.indexOf('npm run test:update:installer'));
    assert.ok(!llt.includes('\r'), 'the shared Bash entry must use LF on Windows too');
    assert.match(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8').replaceAll('\r\n', '\n'),
        /^\/build\/llt_test\.sh text eol=lf$/m);
});

test('required Windows build helpers are not silently excluded from a source delivery', () => {
    const root = path.resolve(__dirname, '../..');
    const { spawnSync } = require('node:child_process');
    for (const file of ['build/windows_update_worker.py', 'build/test_windows_update_worker.py']) {
        assert.ok(fs.existsSync(path.join(root, file)), file);
        const result = spawnSync('git', ['check-ignore', '--no-index', '--', file], {
            cwd: root, encoding: 'utf8', windowsHide: true,
        });
        assert.equal(result.status, 1, `${file} must survive ordinary git add: ${result.stdout}${result.stderr}`);
    }
});

test('the unvalidated Linux bridge remains opt-in instead of adding TLS dependencies to ordinary builds', () => {
    const manifest = fs.readFileSync(path.resolve(__dirname, '../linux/Cargo.toml'), 'utf8');
    assert.match(manifest, /default\s*=\s*\["wry024"\]/);
    assert.match(manifest, /desktop-updater\s*=/);
});

test('Windows entry includes updater and extracted metadata UT with non-empty success', () => {
    const result = invoke('win32', { status: 0, stdout: 'test result: ok. 23 passed; 0 failed;\n' });
    assert.equal(result.status, 0);
    assert.equal(result.calls[0][0], 'cargo');
    assert.ok(result.calls[0][1].includes('update'));
    assert.ok(result.calls[0][1].includes('--color=never'));
    assert.equal(result.calls[0][2].cwd, path.resolve(__dirname, '..'));
});

test('empty or missing summaries fail rather than marking zero tests passed', () => {
    for (const stdout of ['', 'test result: ok. 0 passed; 0 failed;\n']) {
        assert.equal(invoke('win32', { status: 0, stdout }).status, 1);
    }
});

test('cargo failures and missing cargo preserve failure status', () => {
    assert.equal(invoke('win32', { status: 101, stdout: 'failed' }).status, 101);
    assert.equal(invoke('win32', { status: null, error: new Error('cargo unavailable') }).status, 1);
});

test('msinsight2.0 frontend and coverage entries include Framework without replacing prior modules', () => {
    const root = path.resolve(__dirname, '../..');
    const modules = JSON.parse(fs.readFileSync(path.join(root, 'modules/package.json'), 'utf8'));
    const { discoverWorkspace } = require('../../modules/testing/workspace.cjs');
    const workspace = discoverWorkspace();
    const config = require('../../modules/testing/jest.config.cjs');
    assert.equal(modules.scripts.test, 'node testing/run.cjs');
    assert.match(modules.scripts['test:ci'], /node testing\/run\.cjs --ci --coverage/);
    for (const [script, name] of [['testMemory', 'memory'], ['testTimeline', 'timeline'], ['testFramework', 'framework']]) {
        assert.equal(modules.scripts[script], `node testing/run.cjs --module ${name}`);
        assert.ok(workspace.find(module => module.name === name)?.tests.length > 0, name);
        assert.ok(config.projects.some(project => project.displayName === name), name);
        assert.ok(config.collectCoverageFrom.includes(`${name}/src/**/*.{ts,tsx}`), name);
    }
    assert.ok(workspace.find(module => module.name === 'framework').tests.some(file => file.startsWith('src/update/')));
    assert.ok(config.coverageReporters.includes('json-summary'));
    const aggregate = fs.readFileSync(path.join(root, 'build/test_unite.py'), 'utf8');
    assert.match(aggregate, /module-summary\.json/);
    const ci = fs.readFileSync(path.join(root, 'build/llt_test.sh'), 'utf8');
    assert.match(ci, /MINGW\*\|MSYS\*\|CYGWIN\*/);
    assert.match(ci, /npm run test:update:native/);
});

test('update-only coverage cannot overwrite the ordinary Framework coverage directory', () => {
    const file = path.resolve(__dirname, '../../modules/framework/package.json');
    const framework = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.match(framework.scripts['test:update:coverage'], /--coverageDirectory=coverage\/update/);
    for (const reporter of ['json', 'json-summary', 'lcov', 'text-summary']) {
        assert.ok(framework.jest.coverageReporters.includes(reporter));
    }
    assert.ok(framework.jest.collectCoverageFrom.includes('!src/update/testing/**'));
});

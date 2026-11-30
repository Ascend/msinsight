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
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');

test('update cancellation extends the Modern UI callback without redefining it', () => {
    const installer = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8');
    const callback = installer.match(/^!define MUI_CUSTOMFUNCTION_ABORT (\w+)$/m);
    assert.ok(callback, 'Use the Modern UI custom callback, not a second .onUserAbort');
    assert.doesNotMatch(installer, /^Function \.onUserAbort\s*$/m);
    assert.ok(callback.index < installer.indexOf('!insertmacro MUI_LANGUAGE'));
    const body = installer.split(`Function ${callback[1]}`)[1].split('FunctionEnd')[0];
    assert.match(body, /\$\{If\} \$AutoUpdateMode == 1/);
    assert.match(body, /SetErrorLevel 1602/);
});

test('the full installer script compiles with Modern UI and inert fixture files', {
    skip: process.platform !== 'win32',
}, (t) => {
    const nsis = process.env.NSIS_PATH || 'C:\\Program Files (x86)\\NSIS';
    const compiler = path.join(nsis, 'bin', 'makensis.exe');
    if (!fs.existsSync(compiler)) {
        t.skip('Existing NSIS compiler unavailable; platform package compilation remains required');
        return;
    }
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-nsis-callback-'));
    try {
        const script = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8')
            .replaceAll('{plugins_version}', '26.0.2')
            .replaceAll('{plugins_numeric_version}', '26.0.2.0')
            .replace(/^Outfile .*$/m, 'Outfile "callback-fixture.bin"')
            // Compile only. Even accidental execution must abort before installation.
            .replace('Function .onInit', 'Function .onInit\n  Abort');
        for (const relative of ['images/icons/mindstudio.ico', 'license/hwEulaCommunity.txt']) {
            const target = path.join(fixture, 'resources', relative);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(root, 'platform/resources', relative), target);
        }
        fs.mkdirSync(path.join(fixture, 'config'));
        const skills = path.join(fixture, '.mindstudio_insight', 'agent-workspace', '.agents', 'skills');
        fs.mkdirSync(skills, { recursive: true });
        fs.writeFileSync(path.join(skills, 'fixture.md'), 'inert bundled skill');
        fs.writeFileSync(path.join(fixture, 'config', 'fixture.ini'), '[compile-only]\n');
        const inertPe = Buffer.alloc(128);
        inertPe.write('MZ');
        inertPe.writeUInt32LE(80, 60);
        inertPe.write('PE\0\0', 80);
        inertPe.writeUInt16LE(0x8664, 84);
        fs.writeFileSync(path.join(fixture, 'MindStudio-Insight.exe'), inertPe);
        fs.writeFileSync(path.join(fixture, 'msinsight-updater.exe'), inertPe);
        const server = path.join(fixture, 'resources/profiler/server/profiler_server.exe');
        fs.mkdirSync(path.dirname(server), { recursive: true });
        fs.writeFileSync(server, inertPe);
        fs.writeFileSync(path.join(fixture, 'installer.nsi'), script);
        const render = spawnSync('python', ['-B', '-c',
            'import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from windows_update_worker import render_installer;p=Path(sys.argv[2]);n=p/"installer.nsi";n.write_text(render_installer(p,"26.0.2",n.read_text(encoding="utf-8")),encoding="utf-8")',
            path.join(root, 'build'), fixture,
        ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
        assert.ifError(render.error);
        assert.equal(render.status, 0, render.stdout + render.stderr);
        const result = spawnSync(compiler, ['/INPUTCHARSET', 'UTF8', '/V3', 'installer.nsi'], {
            cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 120000,
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.ok(fs.existsSync(path.join(fixture, 'callback-fixture.bin')));
        const generated = fs.readFileSync(path.join(fixture, 'installer.nsi'), 'utf8');
        assert.match(generated, /^!define UPDATE_PAYLOAD_SIZE "[1-9]\d*"$/m);
        assert.ok(!fs.existsSync(path.join(fixture, 'online-install.ps1')));
    } finally {
        const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(fixture));
        assert.ok(relative.startsWith('insight-nsis-callback-') && !relative.includes(path.sep));
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});

test('installer error checks tolerate a missing legacy key without hiding required-operation failures', {
    skip: process.platform !== 'win32',
}, (t) => {
    const nsis = process.env.NSIS_PATH || 'C:\\Program Files (x86)\\NSIS';
    const compiler = path.join(nsis, 'bin', 'makensis.exe');
    if (!fs.existsSync(compiler)) {
        t.skip('Existing NSIS compiler unavailable; runtime error-flag probe remains required');
        return;
    }
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-nsis-errors-'));
    try {
        const installer = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8');
        const section = installer.split('Section "MindStudio Insight"')[1].split('SectionEnd')[0];
        const fragment = section.slice(section.indexOf('  SetErrorLevel 220'));
        assert.match(fragment, /ReadRegStr \$R0 (?:HKLM|SHCTX)/);
        assert.match(fragment, /CreateShortCut/);
        assert.match(fragment, /WriteRegStr/);
        assert.match(fragment, /WriteUninstaller/);
        const results = {};
        for (const scenario of ['missing-legacy', 'shortcut-failure', 'registration-failure', 'uninstaller-failure']) {
            let injected = false;
            // Keep the real error-check control flow; replace every product write with an inert instruction.
            const body = fragment.split(/\r?\n/).map((line) => {
                if (/^\s*ReadRegStr /.test(line)) {
                    return `ReadRegStr $R0 HKCU "Software\\InsightNsisReadOnlyProbe\\${path.basename(fixture)}" "Missing"`;
                }
                if (/^\s*(?:CreateDirectory|CreateShortCut|Delete|RMDir|DeleteRegKey|WriteRegStr|WriteRegDWORD|WriteUninstaller)\b/.test(line)) {
                    const shouldFail = !injected && (
                        (scenario === 'shortcut-failure' && /^\s*CreateShortCut /.test(line)) ||
                        (scenario === 'registration-failure' && /^\s*WriteRegStr /.test(line)) ||
                        (scenario === 'uninstaller-failure' && /^\s*WriteUninstaller /.test(line))
                    );
                    if (shouldFail) {
                        injected = true;
                        return 'SetErrors';
                    }
                    return 'Nop';
                }
                assert.match(line.trim(), /^(?:$|;.*|\$\{(?:If|EndIf)\}.*|(?:SetErrorLevel|ClearErrors|StrCpy|Abort)\b.*)$/,
                    `Unexpected probe instruction: ${line}`);
                return line;
            }).join('\n');
            assert.equal(injected, scenario !== 'missing-legacy');
            assert.doesNotMatch(body, /^\s*(?:CreateDirectory|CreateShortCut|Delete|RMDir|DeleteRegKey|WriteRegStr|WriteRegDWORD|WriteUninstaller|Exec|ExecShell)\b/m);
            const source = `!include LogicLib.nsh
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
OutFile "${scenario}.exe"
Section
${body}
SectionEnd
Function .onInstFailed
  SetErrorLevel 220
FunctionEnd
`;
            fs.writeFileSync(path.join(fixture, `${scenario}.nsi`), source);
            const compiled = spawnSync(compiler, ['/INPUTCHARSET', 'UTF8', '/V2', `${scenario}.nsi`], {
                cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 120000,
            });
            assert.ifError(compiled.error);
            assert.equal(compiled.status, 0, `${compiled.stdout}\n${compiled.stderr}`);
            const executed = spawnSync(path.join(fixture, `${scenario}.exe`), ['/S'], {
                cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 30000,
            });
            assert.ifError(executed.error);
            results[scenario] = executed.status;
        }
        t.diagnostic(JSON.stringify(results));
        assert.deepEqual(results, {
            'missing-legacy': 0,
            'shortcut-failure': 220,
            'registration-failure': 220,
            'uninstaller-failure': 220,
        });
    } finally {
        const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(fixture));
        assert.ok(relative.startsWith('insight-nsis-errors-') && !relative.includes(path.sep));
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});

test('installer retains baseline workspace Skill replacement without changing update error checks', () => {
    const installer = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8');
    const install = installer.split('Section "MindStudio Insight"')[1].split('SectionEnd')[0];
    assert.ok(install.includes('File /r "resources\\*"'));
    assert.ok(install.includes('RMDir /r "$INSTDIR\\resources\\profiler\\server\\insight_web_agent\\skills"'));
    assert.ok(!install.includes('RMDir /r "$INSTDIR\\.mindstudio_insight\\agent-workspace\\.agents\\skills"'));
    assert.ok(install.includes('File /r ".mindstudio_insight\\agent-workspace\\.agents\\skills\\*.*"'));
    assert.doesNotMatch(install, /^\s*(?:RMDir|Delete).*(?:secrets\.key|msinsight-native\.json|agent-servers\.json)/mi);
    const onlineSection = installer.split('Section "-OnlineUpdate"')[1].split('SectionEnd')[0];
    assert.ok(onlineSection.includes('WriteUninstaller "$PLUGINSDIR\\online-stage\\Uninstall.exe"'));
});

test('all installer MessageBox calls define silent defaults and respect explicit /SCOPE and /D', () => {
    const installer = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8');
    const messageBoxes = installer.match(/^\s*MessageBox\b.*$/gm) || [];
    assert.ok(messageBoxes.length > 0);
    for (const line of messageBoxes) {
        assert.match(line, /\s\/SD\s+ID(?:OK|YES|NO|CANCEL|ABORT|RETRY|IGNORE)\b/,
            `MessageBox missing /SD silent default: ${line.trim()}`);
    }
    assert.match(installer, /Var ExplicitScope/);
    assert.match(installer, /Var CustomInstDir/);
    assert.match(installer, /\$\{AndIfNot\} \$\{Silent\}/);
});

test('silent /S /SCOPE=user /D= does not block on existing HKLM entry and keeps custom dir', {
    skip: process.platform !== 'win32',
}, (t) => {
    const nsis = process.env.NSIS_PATH || 'C:\\Program Files (x86)\\NSIS';
    const compiler = path.join(nsis, 'bin', 'makensis.exe');
    if (!fs.existsSync(compiler)) {
        t.skip('Existing NSIS compiler unavailable; silent scope probe skipped');
        return;
    }
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-nsis-silent-'));
    try {
        const installer = fs.readFileSync(path.join(root, 'platform/bundle/installer.nsi'), 'utf8');
        const initMacro = installer.split('!macro InitInstallScope')[1].split('!macroend')[0];
        const onInitBody = installer.split('Function .onInit')[1].split('FunctionEnd')[0];
        const scopePromptBlock = onInitBody.slice(
            onInitBody.indexOf('${If} $IsAdminUser == "0"'),
            onInitBody.indexOf('manual_scope_ready:') + 'manual_scope_ready:'.length,
        );
        const probeDir = path.join(fixture, 'custom-probe-dir');
        const outJson = path.join(fixture, 'result.txt');
        const probeNsi = `!include LogicLib.nsh
!include FileFunc.nsh
RequestExecutionLevel user
AutoCloseWindow true
InstallDir "$PROGRAMFILES\\MindStudio Insight"
OutFile "silent-probe.exe"
Var UpdateScope
Var IsAdminUser
Var ExplicitScope
Var CustomInstDir
Var InstallMutex
!macro InitInstallScope
${initMacro.replace('UserInfo::GetAccountType\r\n  Pop $0', 'StrCpy $0 "User"').replace('UserInfo::GetAccountType\n  Pop $0', 'StrCpy $0 "User"')}
!macroend
Function .onInit
  StrCpy $CustomInstDir "0"
  \${If} $INSTDIR != "$PROGRAMFILES\\MindStudio Insight"
  \${AndIf} $INSTDIR != ""
    StrCpy $CustomInstDir "1"
  \${EndIf}
  !insertmacro InitInstallScope
  \${If} $UpdateScope == "machine"
  \${AndIf} $IsAdminUser == "0"
    \${If} \${Silent}
      SetErrorLevel 105
      Abort
    \${EndIf}
  \${EndIf}
  \${If} $CustomInstDir == "0"
    \${If} $UpdateScope == "user"
      StrCpy $INSTDIR "$LOCALAPPDATA\\Programs\\MindStudio Insight"
    \${Else}
      StrCpy $INSTDIR "$PROGRAMFILES\\MindStudio Insight"
    \${EndIf}
  \${EndIf}
${scopePromptBlock
        .replace(/ReadRegStr \$R0 HKCU .*/, 'StrCpy $R0 ""')
        .replace(/ReadRegStr \$R1 HKLM .*/, 'StrCpy $R1 "D:\\\\MindStudio Insight"')
        .replace(/ExecShell "runas".*/, 'Abort')}
FunctionEnd
Section
  FileOpen $0 "${outJson}" w
  FileWrite $0 "$UpdateScope|$INSTDIR|$ExplicitScope|$CustomInstDir"
  FileClose $0
SectionEnd
`;
        fs.writeFileSync(path.join(fixture, 'silent-probe.nsi'), probeNsi);
        const compiled = spawnSync(compiler, ['/INPUTCHARSET', 'UTF8', '/V2', 'silent-probe.nsi'], {
            cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 60000,
        });
        assert.ifError(compiled.error);
        assert.equal(compiled.status, 0, `${compiled.stdout}\n${compiled.stderr}`);

        const userRun = spawnSync(path.join(fixture, 'silent-probe.exe'), ['/S', '/SCOPE=user', `/D=${probeDir}`], {
            cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 5000,
        });
        assert.ifError(userRun.error);
        assert.equal(userRun.status, 0);
        assert.equal(fs.readFileSync(outJson, 'utf8'), `user|${probeDir}|1|1`);

        // Unspecified /SCOPE= in silent mode also must not block when HKLM exists; defaults to user.
        fs.unlinkSync(outJson);
        const implicitSilent = spawnSync(path.join(fixture, 'silent-probe.exe'), ['/S', `/D=${probeDir}`], {
            cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 5000,
        });
        assert.ifError(implicitSilent.error);
        assert.equal(implicitSilent.status, 0);
        assert.equal(fs.readFileSync(outJson, 'utf8'), `user|${probeDir}|0|1`);

        // Explicit /SCOPE=machine in silent mode when unelevated aborts cleanly with 105 instead of hanging.
        const machineRun = spawnSync(path.join(fixture, 'silent-probe.exe'), ['/S', '/SCOPE=machine'], {
            cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 5000,
        });
        assert.ifError(machineRun.error);
        assert.equal(machineRun.status, 105);
    } finally {
        const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(fixture));
        assert.ok(relative.startsWith('insight-nsis-silent-') && !relative.includes(path.sep));
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});

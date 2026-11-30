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
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runUpdaterTests({
    platform = process.platform,
    arch = process.arch,
    execute = spawnSync,
    stdout = process.stdout,
    stderr = process.stderr,
} = {}) {
    const supported = platform === 'win32' ? arch === 'x64'
        : ['linux', 'darwin'].includes(platform) && ['x64', 'arm64'].includes(arch);
    if (!supported) {
        stderr.write('Updater UT were not executed: use a supported desktop OS and architecture.\n');
        return 2;
    }
    const cwd = path.resolve(__dirname, '..', ...(platform === 'linux' ? ['linux'] : []));
    const result = execute('cargo', [
        'test', '--manifest-path', path.join(cwd, 'Cargo.toml'),
        '--no-default-features', '--features', 'http,desktop-updater',
        'update', '--', '--test-threads=1', '--color=never',
    ], { cwd, encoding: 'utf8' });
    if (result.stdout) { stdout.write(result.stdout); }
    if (result.stderr) { stderr.write(result.stderr); }
    if (result.error) {
        stderr.write(`${result.error.message}\n`);
        return 1;
    }
    if (result.status !== 0) { return result.status ?? 1; }
    if (!/test result: ok\. [1-9]\d* passed;/.test(result.stdout ?? '')) {
        stderr.write('No passing updater UT were reported; refusing an empty success.\n');
        return 1;
    }
    return 0;
}

if (require.main === module) { process.exitCode = runUpdaterTests(); }
module.exports = { runUpdaterTests };

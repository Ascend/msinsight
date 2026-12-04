/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

const fs = require('node:fs');
const path = require('node:path');

module.exports = class RunSummary {
    onRunComplete(_contexts, results) {
        const directory = path.resolve(__dirname, '../test-results');
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'run-summary.json'), JSON.stringify({
            testFiles: results.testResults.map(result => result.testFilePath),
            passed: results.numPassedTests,
            failed: results.numFailedTests,
            failedSuites: results.numFailedTestSuites,
            skipped: results.numPendingTests,
        }, null, 2));
    }
};

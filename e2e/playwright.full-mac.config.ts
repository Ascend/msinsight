import { defineConfig } from '@playwright/test';
import { accessSync, constants, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import base from './playwright.config';

if (process.platform !== 'darwin' || !path.isAbsolute(process.env.MSINSIGHT_GUI_DATA_DIR ?? '')) {
    throw new Error('Run on macOS with MSINSIGHT_GUI_DATA_DIR set to the absolute GUI-test-data path');
}

// Release builds resolve Python relative to the packaged Resources directory (PythonUtil.cpp).
const python = path.resolve(__dirname, '../server/output/darwin/bin/python');
const resources = path.resolve(__dirname, '../Resources');
const runtime = path.join(resources, 'python');
accessSync(path.join(python, 'bin/python3'), constants.X_OK);
mkdirSync(resources, { recursive: true });
try {
    symlinkSync(python, runtime, 'dir');
} catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || realpathSync(runtime) !== realpathSync(python)) {
        throw error;
    }
}

export default defineConfig(base, {
    testMatch: '**/full-test/*.spec.ts',
    updateSnapshots: 'none',
    use: { screenshot: 'only-on-failure' },
});

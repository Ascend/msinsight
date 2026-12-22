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
import React from 'react';
import * as testing from '@testing-library/react';
import UpdatePanel from './UpdatePanel';
import { candidate, installMediaQuery, installUpdateHost, renderUpdate, state } from './testing/fixtures';
import type { UpdateStage } from './state';

const { fireEvent, screen } = testing;

let onCheck: jest.Mock;
let onStart: jest.Mock;
let onCancel: jest.Mock;
let restoreHost: () => void;
let restoreMediaQuery: () => void;

beforeEach(() => {
    onCheck = jest.fn();
    onStart = jest.fn();
    onCancel = jest.fn();
    restoreMediaQuery = installMediaQuery();
    restoreHost = installUpdateHost(jest.fn());
});

afterEach(() => {
    restoreHost();
    restoreMediaQuery();
});

const panel = (patch: Parameters<typeof state>[0] = {}): JSX.Element => (
    <UpdatePanel state={state(patch)} onCheck={onCheck} onStart={onStart} onCancel={onCancel} />
);

test.each(['mac_disk_image', 'mac_move_to_applications', 'mac_instance_busy'])('%s offers a real installation retry in Chinese', (message) => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message }), { language: 'zh' });
    expect(screen.getByRole('alert')).toHaveTextContent(message === 'mac_instance_busy' ? 'profiler_server' : '应用程序');
    fireEvent.click(screen.getByRole('button', { name: '重试安装' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onCheck).not.toHaveBeenCalled();
});

test('a Mac process conflict identifies the backend and offers an installation retry', () => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message: 'mac_instance_busy' }));
    expect(screen.getByRole('alert')).toHaveTextContent('profiler_server');
    fireEvent.click(screen.getByRole('button', { name: 'Retry installation' }));
    expect(onStart).toHaveBeenCalledTimes(1);
});

test('viewing the release does not download and offers a single update action', () => {
    renderUpdate(panel());
    expect(screen.getByText('2026-10-26')).toBeInTheDocument();
    expect(screen.getByText('4 KiB')).toBeInTheDocument();
    expect(onStart).not.toHaveBeenCalled();
    expect(window.ipc.postMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onStart).toHaveBeenCalledTimes(1);
});

test('a connected bridge without an installer permits reading but cannot start', () => {
    renderUpdate(panel({ installationSupported: false }));
    const restart = screen.getByRole('button', { name: 'Download' });
    expect(restart).toBeDisabled();
    fireEvent.click(restart);
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByText(/Online installation is not yet available/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: /More version info/ }));
    expect(window.ipc.postMessage).toHaveBeenCalledWith(`openUrl|${candidate.releaseUrl}`);
});

test('a pending platform installer cannot be retried but checking remains available', () => {
    renderUpdate(panel({
        stage: 'error', message: 'platform_installation_pending', errorStage: 'update', installationSupported: false,
    }));
    expect(screen.getByRole('button', { name: 'Reinstall' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
});

test('full release notes use the existing openUrl command without starting an update', () => {
    renderUpdate(panel());
    fireEvent.click(screen.getByRole('link', { name: /More version info/ }));
    expect(window.ipc.postMessage).toHaveBeenCalledWith(`openUrl|${candidate.releaseUrl}`);
    expect(onStart).not.toHaveBeenCalled();
});

test('renders remote notes as text rather than executable markup', () => {
    const notes = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    renderUpdate(panel({ candidate: { ...candidate, notes } }));
    expect(screen.getByText(notes)).toBeInTheDocument();
    expect(document.querySelector('.update-notes img, .update-notes script')).toBeNull();
});

test('known download size shows native progress and cancel dispatch', () => {
    renderUpdate(panel({ stage: 'downloading', received: 1024, total: 4096 }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByRole('status')).toHaveTextContent('25%');
    expect(screen.getByRole('status')).toHaveTextContent('1 KiB / 4 KiB');
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
});

test.each([null, 0])('unknown total (%s) does not fabricate a percentage', total => {
    renderUpdate(panel({ stage: 'downloading', received: 1024, total }));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 KiB');
});

test('cancellation in progress cannot be requested again', () => {
    renderUpdate(panel({ stage: 'cancelling', received: 1024, total: 4096 }));
    expect(screen.getByRole('button', { name: 'Cancelling download...' })).toBeDisabled();
    expect(onCancel).not.toHaveBeenCalled();
});

test('check in progress disables the main action and keeps cached candidate details visible', () => {
    renderUpdate(panel({ stage: 'checking' }));
    expect(screen.getByRole('button', { name: 'Checking for updates...' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: '26.2.0' })).toBeInTheDocument();
});

test.each(['checking', 'installing'] as const)('%s spinner does not nest a block element in a paragraph', stage => {
    renderUpdate(panel({ stage }));
    expect(screen.getByRole('status').closest('p')).toBeNull();
});

test.each([
    ['idle', 'Check whether a newer version is available for this installation.'],
    ['disabled', 'The update source is not configured. You can continue using the application normally.'],
    ['current', 'There is no newer stable version in the configured update source.'],
    ['unsupported', 'Online installation is not available in this environment.'],
] as Array<[UpdateStage, string]>)('explains %s without empty release details', (stage, message) => {
    renderUpdate(panel({ stage, candidate: null }));
    expect(screen.getByRole('status')).toHaveTextContent(message);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    const check = screen.getByRole('button', { name: 'Check for updates' });
    if (stage === 'unsupported') {
        expect(check).toBeDisabled();
    } else {
        expect(check).not.toBeDisabled();
        fireEvent.click(check);
        expect(onCheck).toHaveBeenCalledTimes(1);
    }
});

test.each(['check', 'update'] as const)('retry routes a %s error to the correct native action', errorStage => {
    renderUpdate(panel({ stage: 'error', errorStage, message: 'authorization' }));
    expect(screen.getByRole('alert')).toHaveTextContent('system authorization was cancelled');
    fireEvent.click(screen.getByRole('button', { name: errorStage === 'update' ? 'Reinstall' : 'Retry' }));
    expect(onCheck).toHaveBeenCalledTimes(errorStage === 'check' ? 1 : 0);
    expect(onStart).toHaveBeenCalledTimes(errorStage === 'update' ? 1 : 0);
});

test('missing optional metadata has explicit fallbacks', () => {
    renderUpdate(panel({ candidate: { ...candidate, publishedAt: 'not a date', sizeBytes: null, notes: '', releaseUrl: null } }));
    expect(screen.getAllByText('Unknown')).toHaveLength(2);
    expect(screen.getByText('Performance improvements and bug fixes.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /More version info/ })).toHaveAttribute(
        'href',
        'https://gitcode.com/vincent_wu1/msinsight/releases/26.2.0',
    );
});

test.each([
    ['trust_unconfigured', 'you can continue using the application'],
    ['metadata_signature', 'signature is missing, invalid, or from an untrusted key'],
    ['installer_signature', 'integrity check failed'],
    ['installation_busy', 'another instance or installer'],
    ['installation_repair', 'unfinished installation'],
    ['installer_layout', 'package or installation layout'],
])('explains %s without automatically retrying or closing the application', (message, description) => {
    renderUpdate(panel({ stage: 'error', errorStage: 'check', message, candidate: null }));
    expect(screen.getByRole('alert').textContent?.toLowerCase()).toContain(description);
    expect(onStart).not.toHaveBeenCalled();
    expect(onCheck).not.toHaveBeenCalled();
    expect(window.ipc.postMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
});

test('preparation has a cancel action and cancellation never offers a premature restart', () => {
    const { rerender } = renderUpdate(panel({ stage: 'preparing', taskId: 'update-123' }));
    expect(screen.getByRole('status')).toHaveTextContent('Preparing the update');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this update' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(panel({ stage: 'cancellingInstall', taskId: 'update-123' }));
    expect(screen.getByRole('button', { name: 'Cancel this update' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument();
});

test('an update error omits check button for installable package and retries via onStart', () => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message: 'installer_protocol' }));
    expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reinstall' }));
    expect(onStart).toHaveBeenCalledTimes(1);
});

test.each(['en', 'zh'] as const)('preparation write failure offers installation retry only in %s', language => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message: 'prepare_write' }), { language });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(language === 'zh' ? '本次更新未完成' : 'Update could not be completed');
    expect(alert).toHaveTextContent(language === 'zh' ? '无法准备安装文件' : 'Unable to prepare installation files');
    expect(screen.queryByRole('button', { name: /Re-download|重新下载/ })).not.toBeInTheDocument();
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '重新安装' : 'Reinstall' }));
    expect(onStart).toHaveBeenCalledTimes(1);
});

test('download write failure still offers Re-download', () => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message: 'write' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Update package download failed');
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to save the installer');
    expect(screen.getByRole('button', { name: 'Re-download' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Retry installation|Reinstall/ })).not.toBeInTheDocument();
});

test('download network error shows Re-download and View update logs invokes onOpenLogs', () => {
    const onOpenLogs = jest.fn();
    renderUpdate(<UpdatePanel state={panel({ stage: 'error', errorStage: 'update', message: 'network' }).props.state}
        onCheck={onCheck} onStart={onStart} onCancel={onCancel} onOpenLogs={onOpenLogs} />);
    expect(screen.getByRole('button', { name: 'Re-download' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View update logs' }));
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
});

test.each([
    { language: 'en', contact: 'Contact maintainers ↗', message: /missing the package SHA-256/ },
    { language: 'zh', contact: '联系维护人员 ↗', message: /更新元数据缺少安装包SHA-256，已阻止下载或安装。请联系发布维护人员。/ },
] satisfies Array<{ language: 'en' | 'zh'; contact: string; message: RegExp }>)('$language checksum errors offer a working support link', ({ language, contact, message }) => {
    renderUpdate(panel({ stage: 'error', errorStage: 'check', message: 'checksum_missing' }), { language });
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    fireEvent.click(screen.getByRole('button', { name: contact }));
    expect(window.ipc.postMessage).toHaveBeenCalledWith('openUrl|https://gitcode.com/Ascend/msinsight/issues');
});

test.each([
    ['installer_tools', '缺少此平台所需的更新工具或运行环境'],
    ['authorization', '安装器未能启动，或系统授权已取消'],
])('Chinese %s errors retry installation through onStart', (message, expected) => {
    renderUpdate(panel({ stage: 'error', errorStage: 'update', message }), { language: 'zh' });
    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByRole('button', { name: '检查更新' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新安装' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onCheck).not.toHaveBeenCalled();
});

test('upgrade log access is a fixed native action, and log failure does not hide normal controls', () => {
    const post = jest.fn();
    const restore = installUpdateHost(post);
    try {
        renderUpdate(panel({ stage: 'idle', logsAvailable: false }));
        expect(screen.getByText(/Normal work is unaffected/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Check for updates' })).not.toBeDisabled();
    } finally { restore(); }
});

test('installing state is not presented as a successful installation', () => {
    renderUpdate(panel({ stage: 'installing' }));
    expect(screen.getByRole('status')).toHaveTextContent('Starting the installer');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test.each(['dark', 'light'] as const)('uses Chinese resources under the %s theme', theme => {
    renderUpdate(panel(), { language: 'zh', theme });
    expect(screen.getByRole('button', { name: '下载更新包' })).toBeInTheDocument();
    expect(screen.getByText('2026-10-26')).toBeInTheDocument();
});
test('downloaded stage displays ready state with restart and later actions', () => {
    renderUpdate(panel({ stage: 'downloaded' }));
    expect(screen.getByText('Update package ready')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install & restart' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Later' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Install & restart' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
});

test('downloaded stage later button prefers onClose when provided', () => {
    const onClose = jest.fn();
    renderUpdate(<UpdatePanel state={state({ stage: 'downloaded' })} onCheck={onCheck} onStart={onStart} onCancel={onCancel} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
});

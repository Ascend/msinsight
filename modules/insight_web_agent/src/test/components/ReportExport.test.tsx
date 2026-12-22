/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React from 'react';
// eslint-disable-next-line import/named
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { fetchReport } from '../../api';
import { revealReport, saveReportAs } from '../../bridge/reportSave';
import { ReportPreview } from '../../components/ReportPreview';
import { ReportSavedNotice } from '../../components/ReportSavedNotice';
import { showMessage } from '../../components/feedback/showMessage';
import { isDesktopWebView } from '../../env';
import { downloadBlob } from '../../sessionExportDownload';
import type { ReportArtifact } from '../../artifacts';

jest.mock('../../api', () => ({ fetchReport: jest.fn() }));
jest.mock('../../bridge/reportSave', () => ({ saveReportAs: jest.fn(), revealReport: jest.fn() }));
jest.mock('../../env', () => ({ isDesktopWebView: jest.fn() }));
jest.mock('../../sessionExportDownload', () => ({ downloadBlob: jest.fn() }));
jest.mock('../../components/feedback/showMessage', () => ({ showMessage: jest.fn() }));

const first: ReportArtifact = {
    kind: 'visualization',
    artifactId: '11111111-2222-4333-8888-555555555555',
    version: 1,
    title: 'Report',
    description: '',
    createdAt: '2026-12-20T00:00:00Z',
};
const second = { ...first, version: 2, title: 'Revised' };
const choose = async (format: RegExp): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: format }));
};

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isDesktopWebView).mockReturnValue(false);
    jest.mocked(fetchReport).mockImplementation(async (id, version) => ({
        ...(version === 1 ? first : second), versions: [first, second], html: '<h2>Original</h2><script>draw()</script>',
    }));
});

test('disables export until ready, closes just the menu on Escape and downloads the selected revision', async () => {
    const close = jest.fn();
    render(<ReportPreview report={first} onClose={close} />);
    const trigger = screen.getByRole('button', { name: 'Export' });
    expect(trigger).toBeDisabled();
    await screen.findByTitle(first.title);
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.change(screen.getByLabelText('Report version'), { target: { value: '2' } });
    await screen.findByTitle(second.title);
    await choose(/HTML/);
    expect(downloadBlob).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/html;charset=utf-8' }), expect.stringMatching(/^Revised_V2_\d{8}\.html$/));
    expect(saveReportAs).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Open containing folder' })).not.toBeInTheDocument();
    jest.mocked(fetchReport).mockRejectedValueOnce(new Error('offline'));
    fireEvent.change(screen.getByLabelText('Report version'), { target: { value: '1' } });
    await screen.findByRole('alert');
    expect(trigger).toBeDisabled();
});

test('accepts only the current sandbox snapshot and clears it on version change for desktop Markdown export', async () => {
    jest.mocked(isDesktopWebView).mockReturnValue(true);
    const path = 'C:\\My reports\\改名后的报告.md';
    jest.mocked(saveReportAs).mockResolvedValue(path);
    render(<ReportPreview report={first} onClose={jest.fn()} />);
    const frame = await screen.findByTitle(first.title) as HTMLIFrameElement;
    const capture = (source: Window | null, origin: string, html: string): void => {
        window.dispatchEvent(new MessageEvent('message', { origin, source, data: { type: 'insightReport/snapshot', html } }));
    };
    capture(window, 'null', 'unrelated');
    capture(frame.contentWindow, 'https://example.com', 'unrelated');
    capture(frame.contentWindow, 'null', '<p>Rendered data</p><script>draw()</script>');
    await choose(/Markdown/);
    expect(await screen.findByText('Report exported')).toBeVisible();
    expect(screen.getByText('改名后的报告.md')).toHaveAttribute('title', path);
    expect(revealReport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open containing folder' }));
    expect(revealReport).toHaveBeenCalledWith(path);
    expect(screen.queryByText('Report exported')).not.toBeInTheDocument();
    expect(saveReportAs).toHaveBeenCalledWith({ filename: expect.stringMatching(/^Report_V1_\d{8}\.md$/), content: '# Report\n\nRendered data\n' });
    fireEvent.change(screen.getByLabelText('Report version'), { target: { value: '2' } });
    await screen.findByTitle(second.title);
    jest.mocked(saveReportAs).mockRejectedValueOnce(new Error('write failed'));
    await choose(/Markdown/);
    await waitFor(() => expect(showMessage).toHaveBeenCalledWith('error', expect.any(String)));
    expect(saveReportAs).toHaveBeenLastCalledWith({ filename: expect.stringMatching(/^Revised_V2_\d{8}\.md$/), content: '# Revised\n\n## Original\n' });
    expect(showMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Open containing folder' })).not.toBeInTheDocument();
    expect(revealReport).toHaveBeenCalledTimes(1);
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
});

test('desktop HTML uses the native chooser and cancels without a toast or browser download', async () => {
    jest.mocked(isDesktopWebView).mockReturnValue(true);
    jest.mocked(saveReportAs).mockResolvedValueOnce(undefined);
    render(<ReportPreview report={first} onClose={jest.fn()} />);
    await screen.findByTitle(first.title);
    await choose(/HTML/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled());
    expect(saveReportAs).toHaveBeenCalledWith({
        filename: expect.stringMatching(/^Report_V1_\d{8}\.html$/),
        content: expect.stringContaining('sandbox="allow-scripts"'),
    });
    expect(showMessage).not.toHaveBeenCalled();
    expect(screen.queryByText('Report exported')).not.toBeInTheDocument();
    expect(revealReport).not.toHaveBeenCalled();
    expect(downloadBlob).not.toHaveBeenCalled();
});

test('desktop HTML lets users dismiss the notice without leaving the report or opening the folder', async () => {
    jest.mocked(isDesktopWebView).mockReturnValue(true);
    jest.mocked(saveReportAs).mockResolvedValue('/Reports/Time line.html');
    const close = jest.fn();
    render(<ReportPreview report={first} onClose={close} />);
    await screen.findByTitle(first.title);
    await choose(/HTML/);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Open containing folder' }), { key: 'Escape' });
    expect(screen.queryByText('Time line.html')).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    await choose(/HTML/);
    await screen.findByText('Time line.html');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Report exported')).not.toBeInTheDocument();
    expect(revealReport).not.toHaveBeenCalled();
});

test('the notice counts eight seconds excluding hover and keyboard focus', () => {
    jest.useFakeTimers();
    try {
        const dismiss = jest.fn();
        render(<ReportSavedNotice path="/Reports/Timeline.html" onDismiss={dismiss} />);
        const notice = screen.getByRole('status');
        const button = screen.getByRole('button', { name: 'Open containing folder' });
        act(() => { jest.advanceTimersByTime(3000); });
        fireEvent.mouseEnter(notice);
        act(() => { jest.advanceTimersByTime(9000); });
        fireEvent.focus(button);
        fireEvent.mouseLeave(notice);
        act(() => { jest.advanceTimersByTime(9000); });
        fireEvent.blur(button);
        act(() => { jest.advanceTimersByTime(4999); });
        expect(dismiss).not.toHaveBeenCalled();
        act(() => { jest.advanceTimersByTime(1); });
        expect(dismiss).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});

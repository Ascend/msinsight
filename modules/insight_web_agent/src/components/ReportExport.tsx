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
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dropdown } from '@insight/lib/components';
import { MAX_SNAPSHOT_CHARS, REPORT_SNAPSHOT, type ReportDocument } from '../artifacts';
import { saveReportAs } from '../bridge/reportSave';
import { isDesktopWebView } from '../env';
import { buildReportFile, type ReportExportOptions } from '../reportFile';
import { reportMarkdown } from '../reportMarkdown';
import { reportStyles } from '../reportStyles';
import { downloadBlob } from '../sessionExportDownload';
import { showMessage } from './feedback/showMessage';
import { ReportSavedNotice } from './ReportSavedNotice';

export const ReportExport = ({ report, frame }: {
    report?: ReportDocument; frame: React.RefObject<HTMLIFrameElement>;
}): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [savedPath, setSavedPath] = useState<string>();
    const dismissNotice = useCallback(() => setSavedPath(undefined), []);
    const trigger = useRef<HTMLButtonElement>(null);
    const snapshot = useRef<string>();

    useLayoutEffect(() => {
        setOpen(false);
        snapshot.current = undefined;
        if (!report) return undefined;
        const capture = (event: MessageEvent): void => {
            if (!frame.current?.contentWindow || event.source !== frame.current.contentWindow || event.origin !== 'null' ||
                event.data?.type !== REPORT_SNAPSHOT || typeof event.data.html !== 'string' || event.data.html.length > MAX_SNAPSHOT_CHARS) return;
            snapshot.current = event.data.html;
            window.removeEventListener('message', capture);
        };
        window.addEventListener('message', capture);
        return () => window.removeEventListener('message', capture);
    }, [report, frame]);

    const save = async (format: string): Promise<void> => {
        setOpen(false);
        if (!report || busy || (format !== 'html' && format !== 'markdown')) return;
        dismissNotice();
        setBusy(true);
        try {
            const options: ReportExportOptions = format === 'html'
                ? { format, styles: reportStyles }
                : { format, markdown: reportMarkdown(report, t('reportExportChartHint'), snapshot.current) };
            const file = buildReportFile(report, options);
            if (isDesktopWebView()) {
                setSavedPath(await saveReportAs(file));
            } else {
                const { content, filename } = file;
                const type = format === 'html' ? 'text/html' : 'text/markdown';
                downloadBlob(new Blob([content], { type: type + ';charset=utf-8' }), filename);
                showMessage('success', t('reportDownloadStarted', { filename }));
            }
        } catch {
            showMessage('error', t('reportExportFailed'));
        } finally {
            setBusy(false);
        }
    };

    const disabled = !report || busy;
    return <span onKeyDown={event => {
        if (open && event.key === 'Escape') {
            event.stopPropagation();
            setOpen(false);
            trigger.current?.focus();
        }
    }}>
        <Dropdown disabled={disabled} open={open && !disabled} onOpenChange={setOpen} trigger={['click']}
            placement="bottomRight" menu={{
                items: [
                    { key: 'html', label: t('reportExportHtml') },
                    { key: 'markdown', label: t('reportExportMarkdown') },
                ],
                onClick: ({ key }) => { void save(key); },
            }}>
            <button className="report-export" type="button" ref={trigger} disabled={disabled} aria-busy={busy}
                aria-haspopup="menu" aria-expanded={open} onKeyDown={event => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}>
                {busy ? t('reportExporting') : t('reportExport')}
            </button>
        </Dropdown>
        {savedPath && <ReportSavedNotice path={savedPath} onDismiss={dismissNotice} />}
    </span>;
};

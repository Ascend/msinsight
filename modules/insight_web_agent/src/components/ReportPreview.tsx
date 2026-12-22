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
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { fetchReport } from '../api';
import { reportSrcDoc, resolveReportActions, type ReportArtifact, type ReportDocument } from '../artifacts';
import { notifyReportRevision } from '../connection';
import { connectReportInput } from '../bridge/reportInput';
import exportIcon from '../icons/export.svg';
import { ReportExport } from './ReportExport';

const Preview = styled.section`
    min-width: 0; flex: 1; display: flex; flex-direction: column;
    background: ${(p): string => p.theme.bgColorLight};
    .report-toolbar { position: relative; display: flex; align-items: center; gap: 8px; padding: 14px 16px; flex-wrap: wrap; }
    .report-heading { flex: 1; min-width: 80px; }
    .report-heading small { font-size: 10px; letter-spacing: 1px; color: ${(p): string => p.theme.primaryColor}; }
    h2 { font-size: 14px; line-height: 22px; margin: 3px 0 0; overflow-wrap: anywhere;
        color: ${(p): string => p.theme.textColorPrimary}; }
    button, select { padding: 6px 9px; border: 1px solid ${(p): string => p.theme.borderColor};
        border-radius: 5px; background: ${(p): string => p.theme.bgColor}; color: inherit; cursor: pointer; font-size: 12px; }
    button:hover:not(:disabled), button[aria-expanded="true"] { border-color: ${(p): string => p.theme.primaryColor}; }
    button:disabled { opacity: .5; cursor: not-allowed; }
    .report-export { display: inline-flex; gap: 6px; align-items: center; vertical-align: middle; }
    .report-export::before { content: ''; width: 14px; height: 14px; background: currentColor;
        mask: url(${exportIcon}) center / contain no-repeat; }
    .report-export::after { content: ''; width: 5px; height: 5px; margin: 0 2px 3px;
        border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
    button:focus-visible, select:focus-visible { outline: 2px solid ${(p): string => p.theme.primaryColor}; outline-offset: 2px; }
    .report-version-select { position: relative; display: inline-flex; }
    .report-version-select select { appearance: none; min-width: 72px; padding: 6px 32px 6px 12px; }
    .report-version-select::after { content: ''; position: absolute; right: 12px; top: 50%;
        width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
        transform: translateY(-70%) rotate(45deg); pointer-events: none; }
    .report-canvas { position: relative; flex: 1; min-height: 0; margin: 0 12px 12px; border-radius: 8px;
        overflow: hidden; border: 1px solid ${(p): string => p.theme.borderColor}; background: ${(p): string => p.theme.bgColor}; }
    iframe { color-scheme: ${(p): string => p.theme.mode}; display: block; width: 100%; height: 100%; border: 0; background: ${(p): string => p.theme.bgColor}; }
    .report-state { display: flex; height: 100%; padding: 24px; flex-direction: column; align-items: center;
        justify-content: center; gap: 16px; color: ${(p): string => p.theme.textColorSecondary}; text-align: center; font-size: 13px; }
    .report-footer { padding: 0 16px 12px; font-size: 11px; opacity: .6; }
`;

export const ReportPreview = ({ report, onClose, workspaceInput = false }: {
    report: ReportArtifact; onClose: () => void; workspaceInput?: boolean;
}): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const [version, setVersion] = useState(report.version);
    const [document, setDocument] = useState<ReportDocument>();
    const [error, setError] = useState(false);
    const [invalidAction, setInvalidAction] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const closeRef = useRef<HTMLButtonElement>(null);
    const bodyFrame = useRef<HTMLIFrameElement>(null);
    useEffect(() => {
        const previousFocus = window.document.activeElement as HTMLElement | null;
        closeRef.current?.focus();
        return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
    }, []);
    useEffect(() => {
        const controller = new AbortController();
        setError(false);
        void fetchReport(report.artifactId, version, controller.signal).then((value) => {
            if (controller.signal.aborted) return;
            if (value.artifactId !== report.artifactId || value.version !== version) {
                setError(true);
                return;
            }
            // A quick V1 → V2 → V1 can reuse the original immutable document.
            // Keep its port alive when the same srcDoc is already mounted.
            setDocument(previous => previous?.artifactId === value.artifactId && previous.version === version ? previous : value);
        }).catch(() => { if (!controller.signal.aborted) setError(true); });
        return () => controller.abort();
    }, [report.artifactId, version, attempt]);
    const ready = document?.artifactId === report.artifactId && document.version === version && !error;
    const srcDoc = useMemo(() => ready && document ? reportSrcDoc(document.html, workspaceInput) : undefined, [ready, document, workspaceInput]);
    useLayoutEffect(() => {
        setInvalidAction(false);
        if (!workspaceInput || window.parent === window) return undefined;
        notifyReportRevision(report.artifactId, version);
        if (!ready || !document) return undefined;
        return connectReportInput(bodyFrame.current, ids => {
            const binding = resolveReportActions(document, ids);
            setInvalidAction(!binding);
            if (binding) notifyReportRevision(document.artifactId, document.version, { ...binding, title: document.title });
        });
    }, [workspaceInput, report.artifactId, version, ready, document]);
    return <Preview aria-label={t('reportPreview')} onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
        <div className="report-toolbar">
            <div className="report-heading"><small>{t('reportPreview')}</small><h2>{ready ? document?.title : report.title}</h2></div>
            <span className="report-version-select">
                <select aria-label={t('reportVersion')} value={version} onChange={(event) => setVersion(Number(event.target.value))}>
                    {(document?.versions ?? [report]).map((item) => <option value={item.version} key={item.version}>V{item.version}</option>)}
                </select>
            </span>
            <ReportExport report={ready ? document : undefined} frame={bodyFrame} />
            <button type="button" ref={closeRef} onClick={onClose} aria-label={t('reportClose')}>✕</button>
        </div>
        <div className="report-canvas">
            {error
                ? <div className="report-state" role="alert">{t('reportLoadFailed')}
                    <button type="button" onClick={() => setAttempt((value) => value + 1)}>{t('reportRetry')}</button></div>
                : srcDoc
                    ? <iframe key={version} ref={bodyFrame} title={document?.title ?? report.title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcDoc} />
                    : <div className="report-state" role="status">{t('reportLoading')}</div>}
        </div>
        <div className="report-footer" role="status">
            {invalidAction
                ? t('reportActionInvalid')
                : ready && document?.actions?.length
                    ? t(workspaceInput && window.parent !== window ? 'reportActionHint' : 'reportActionStandalone')
                    : t('reportSnapshot')}
        </div>
    </Preview>;
};

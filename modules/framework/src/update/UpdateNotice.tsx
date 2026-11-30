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
import { UpdateActions, UpdateButton } from './UpdateControls';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { formatBytes, type UpdateCandidate, type UpdateStage } from './state';

const Notice = styled.aside`
    position: fixed;
    right: 24px;
    bottom: 24px;
    z-index: 1000;
    width: 340px;
    box-sizing: border-box;
    max-width: calc(100vw - 28px);
    padding: 12px 16px 16px;
    border-radius: 8px;
    border: 1px solid ${(p): string => p.theme.borderColor};
    background: ${(p): string => p.theme.mode === 'dark' ? p.theme.contentBackgroundColor : '#ffffff'};
    color: ${(p): string => p.theme.textColorPrimary};
    font-family: 'Inter', 'Source Han Sans SC', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif;
    -webkit-font-smoothing: antialiased;
    box-shadow: 0 6px 24px rgba(0, 0, 0, .12);
    animation: msi-about-slideUp 0.3s ease;
    @keyframes msi-about-slideUp {
        from { transform: translateY(20px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
    }
    h3 { margin: 0 20px 10px 0; color: inherit; font-size: 14px; font-weight: 600; }
    p { margin: 0; overflow-wrap: anywhere; }
    .mini-version { font-size: 13px; color: ${(p): string => p.theme.textColorSecondary}; margin-bottom: 10px; }
    .mini-version.notify { font-size: 14px; color: ${(p): string => p.theme.textColor}; font-weight: 500; margin-bottom: 4px; }
    .mini-meta { font-size: 13px; color: ${(p): string => p.theme.textColorSecondary}; margin-bottom: 14px; }
    .update-summary { white-space: pre-wrap; max-height: 54px; overflow: hidden; font-size: 12px; color: ${(p): string => p.theme.textColorSecondary}; margin-bottom: 12px; }
    .notice-progress-track {
        width: 100%;
        height: 6px;
        background: ${(p): string => p.theme.borderColor};
        border-radius: 3px;
        overflow: hidden;
        margin-bottom: 6px;
    }
    .notice-progress-fill {
        height: 100%;
        border-radius: 3px;
        background: linear-gradient(90deg, #0077FF, #3DB6FC);
        transition: width 0.3s ease;
    }
    .notice-progress-fill.error {
        background: #E2253B;
    }
    .notice-progress-fill.ready {
        background: #2DB47C;
    }
    .update-progress-row { display: flex; justify-content: space-between; font-size: 11px; color: ${(p): string => p.theme.textColorSecondary}; margin-bottom: 14px; }
    .update-error-text { color: #E2253B; font-size: 12px; line-height: 1.5; margin-bottom: 14px; }
    .update-ready-text { color: ${(p): string => p.theme.textColorSecondary}; font-size: 12px; line-height: 1.5; margin-bottom: 14px; }
    .update-dismiss { position: absolute; right: 12px; top: 10px; padding: 4px; border: 0; background: transparent; color: inherit; cursor: pointer; }
    && .mini-actions {
        margin-top: 0;
        gap: 8px;
        flex-wrap: wrap;
        justify-content: flex-end;
    }
    &&& .update-button.ant-btn {
        height: auto;
        min-height: 0;
        min-width: 0;
        padding: 5px 12px;
        font-size: 13px;
        border-radius: 6px;
        line-height: 1.4;
        white-space: nowrap;
        > span {
            font-size: 13px;
            line-height: 1.4;
        }
    }
    &&& .ant-btn-primary.update-button {
        background: #0077FF;
        border-color: #0077FF;
        &:hover:not(:disabled) {
            background: #0064D6;
            border-color: #0064D6;
        }
    }
    &&& .ant-btn-default.update-button {
        background: transparent;
        border-color: ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColorLighter : '#d9d9d9'};
        color: ${(p): string => p.theme.mode === 'dark' ? p.theme.textColorSecondary : '#4E5865'};
        > span { color: inherit; }
        &:hover:not(:disabled) {
            border-color: #0077FF;
            color: #0077FF;
        }
    }
    @media (max-width: 440px) { right: 14px; bottom: 14px; }
`;

export default function UpdateNotice({
    candidate,
    onView,
    onStart,
    onCancel,
    onDismiss,
    onLater,
    canInstall = true,
    stage,
    received = 0,
    total = null,
    errorMessage = null,
}: {
    candidate: UpdateCandidate;
    onView: () => void;
    onStart: (event?: React.MouseEvent) => void;
    onCancel?: (event?: React.MouseEvent) => void;
    onDismiss: () => void;
    onLater?: () => void;
    canInstall?: boolean;
    stage?: UpdateStage;
    received?: number;
    total?: number | null;
    errorMessage?: string | null;
}): JSX.Element {
    const { t } = useTranslation('framework');
    const isDownloaded = stage === 'downloaded';
    const isDownloading = stage === 'downloading' || stage === 'cancelling';
    const isError = stage === 'error';
    const effectiveTotal = typeof total === 'number' && total > 0
        ? total
        : (typeof candidate.sizeBytes === 'number' && candidate.sizeBytes > 0 ? candidate.sizeBytes : null);
    const knownTotal = typeof effectiveTotal === 'number' && effectiveTotal > 0;
    const percent = knownTotal ? Math.min(100, Math.floor(received / (effectiveTotal as number) * 100)) : 0;

    if (isDownloading) {
        return <Notice aria-label={t('onlineUpdate.title')} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.stopPropagation(); onDismiss(); }
        }}>
            <h3>{t('onlineUpdate.downloadingToastTitle')}</h3>
            <p className="mini-version">MindStudio Insight {candidate.version}</p>
            {knownTotal && <div className="notice-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <div className="notice-progress-fill" style={{ width: `${percent}%` }} />
            </div>}
            <div className="update-progress-row" role="status">
                <span>{knownTotal ? `${percent}%` : t('onlineUpdate.downloading')}</span>
                <span>{formatBytes(received)}{knownTotal ? ` / ${formatBytes(effectiveTotal)}` : ''}</span>
            </div>
            <UpdateActions className="mini-actions">
                <UpdateButton onClick={onView}>{t('onlineUpdate.viewDetails')}</UpdateButton>
                {onCancel && <UpdateButton disabled={stage === 'cancelling'} onClick={onCancel}>
                    {t(stage === 'cancelling' ? 'onlineUpdate.cancelling' : 'onlineUpdate.cancelDownload')}
                </UpdateButton>}
            </UpdateActions>
        </Notice>;
    }

    if (isError) {
        return <Notice aria-label={t('onlineUpdate.title')} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.stopPropagation(); onDismiss(); }
        }}>
            <button className="update-dismiss" type="button" aria-label={t('onlineUpdate.dismiss')} onClick={onDismiss}>&times;</button>
            <h3>{t('onlineUpdate.downloadFailed')}</h3>
            <p className="mini-version">MindStudio Insight {candidate.version}</p>
            <div className="notice-progress-track">
                <div className="notice-progress-fill error" style={{ width: `${knownTotal ? percent : 100}%` }} />
            </div>
            <div className="update-progress-row">
                <span>{t('onlineUpdate.downloadFailed')}</span>
                <span>{formatBytes(received)}{knownTotal ? ` / ${formatBytes(effectiveTotal)}` : ''}</span>
            </div>
            <p className="update-error-text" role="alert">{t(`onlineUpdate.error.${errorMessage ?? 'network'}`, { defaultValue: t('onlineUpdate.error.network') })}</p>
            <UpdateActions className="mini-actions">
                <UpdateButton onClick={onView}>{t('onlineUpdate.viewDetails')}</UpdateButton>
                <UpdateButton type="primary" disabled={!canInstall} onClick={onStart}>{t('onlineUpdate.redownload')}</UpdateButton>
            </UpdateActions>
        </Notice>;
    }

    if (isDownloaded) {
        const readySize = formatBytes(candidate.sizeBytes ?? total);
        return <Notice aria-label={t('onlineUpdate.title')} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.stopPropagation(); onDismiss(); }
        }}>
            <button className="update-dismiss" type="button" aria-label={t('onlineUpdate.dismiss')} onClick={onDismiss}>&times;</button>
            <h3>{t('onlineUpdate.miniReadyTitle')}</h3>
            <p className="mini-version">MindStudio Insight {candidate.version}</p>
            <div className="notice-progress-track" role="progressbar" aria-valuenow={100} aria-valuemin={0} aria-valuemax={100}>
                <div className="notice-progress-fill ready" style={{ width: '100%' }} />
            </div>
            <div className="update-progress-row" role="status">
                <span>{t('onlineUpdate.downloadComplete')}</span>
                {readySize && <span>{readySize}</span>}
            </div>
            <p className="update-ready-text">{t(canInstall ? 'onlineUpdate.readyBannerDesc' : 'onlineUpdate.installationPending')}</p>
            <UpdateActions className="mini-actions">
                <UpdateButton onClick={onView}>{t('onlineUpdate.viewDetails')}</UpdateButton>
                <UpdateButton onClick={onLater ?? onDismiss}>{t('onlineUpdate.later')}</UpdateButton>
                <UpdateButton type="primary" disabled={!canInstall} onClick={onStart}>{t('onlineUpdate.restartToInstall')}</UpdateButton>
            </UpdateActions>
        </Notice>;
    }

    const published = candidate.publishedAt ? candidate.publishedAt.slice(0, 10) : null;
    const size = formatBytes(candidate.sizeBytes);
    const metaText = [published, size].filter(Boolean).join(' ｜ ');

    return <Notice aria-label={t('onlineUpdate.title')} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); onDismiss(); }
    }}>
        <button className="update-dismiss" type="button" aria-label={t('onlineUpdate.dismiss')} onClick={onDismiss}>&times;</button>
        <h3>{t('onlineUpdate.newVersionDetected')}</h3>
        <p className="mini-version notify">{candidate.version}</p>
        {metaText && <p className="mini-meta">{metaText}</p>}
        {!canInstall && <p className="update-ready-text">{t('onlineUpdate.installationPending')}</p>}
        <UpdateActions className="mini-actions">
            <UpdateButton onClick={onDismiss}>{t('onlineUpdate.later')}</UpdateButton>
            <UpdateButton onClick={onView}>{t('onlineUpdate.viewDetails')}</UpdateButton>
            <UpdateButton type="primary" disabled={!canInstall} onClick={onStart}>{t('onlineUpdate.restart')}</UpdateButton>
        </UpdateActions>
    </Notice>;
}

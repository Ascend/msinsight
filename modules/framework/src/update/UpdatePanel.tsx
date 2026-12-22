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
import React, { useEffect, useRef } from 'react';
import { Spin } from 'antd';
import { CheckCircleFilled, ExclamationCircleFilled } from '@ant-design/icons';
import { UpdateActions, UpdateButton } from './UpdateControls';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { formatBytes, formatReleaseDate, getReleaseDetailUrl, HELP_FEEDBACK_URL, isDownloadFailure, openExternalUrl, selectLocalizedNotes, type UpdateState } from './state';
import { ReleaseNotesView, parseStructuredNotes, type NoteSection } from './ReleaseNotesView';

export { ReleaseNotesView, parseStructuredNotes, type NoteSection };

const MAC_INSTALL_ERROR_TITLES = new Map([
    ['mac_disk_image', 'onlineUpdate.macDiskImageTitle'],
    ['mac_move_to_applications', 'onlineUpdate.macMoveTitle'],
    ['mac_instance_busy', 'onlineUpdate.macBusyTitle'],
]);

const SUPPORT_REQUIRED_ERRORS = new Set([
    'checksum_missing',
    'version',
    'installer_protocol',
    'installer_tools',
    'install_data_location',
    'user_install_read_only',
    'registration_access',
]);

export const Region = styled.section`
    color: ${(p): string => p.theme.textColorPrimary};
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    position: relative;
    .detail-header {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 0;
        padding: 0;
        margin-bottom: 16px;
        flex-shrink: 0;
    }
    .update-header-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 24px;
        min-width: 0;
        min-height: 32px;
    }
    .update-version-title {
        margin: 0;
        font-size: 28px;
        font-weight: 600;
        line-height: 1.4;
        color: ${(p): string => p.theme.textColorPrimary};
        white-space: nowrap;
        flex-shrink: 0;
        min-height: 32px;
        display: flex;
        align-items: center;
    }
    .update-meta {
        margin-top: 2px;
        font-size: 14px;
        color: ${(p): string => p.theme.mode === 'dark' ? p.theme.textColorSecondary : '#8D98AA'};
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .update-meta-sep {
        width: 1px;
        height: 12px;
        background: ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColorLighter : '#d9d9d9'};
        display: inline-block;
    }
    .update-header-actions {
        margin-top: 4px;
        margin-left: auto;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
        white-space: nowrap;
        height: 32px;
    }
    &&& .update-header-actions .update-button.ant-btn {
        height: 32px;
        min-height: 32px;
        min-width: auto;
        padding: 0 16px;
        border-radius: 8px;
        font-size: 14px;
        line-height: 1;
        > span { font-size: 14px; line-height: 1; }
    }
    &&& .update-header-actions .ant-btn-primary.update-button {
        background: #0077FF;
        border-color: #0077FF;
        &:hover:not(:disabled) {
            background: #0064D6;
            border-color: #0064D6;
        }
    }
    &&& .update-header-actions .ant-btn-default.update-button {
        background: transparent;
        border-color: ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColorLighter : '#d9d9d9'};
        color: ${(p): string => p.theme.mode === 'dark' ? p.theme.textColorSecondary : '#4E5865'};
        > span { color: inherit; }
        &:hover:not(:disabled) {
            border-color: #0077FF;
            color: #0077FF;
        }
    }
    &&& .update-header-actions .ant-btn-link.update-button {
        padding: 0;
        height: auto;
        min-height: auto;
        min-width: auto;
        color: #0077FF;
        > span { font-size: 14px; color: #0077FF; }
    }
    .download-action-group {
        gap: 16px;
    }
    .update-action-divider {
        width: 1px;
        height: 16px;
        background: ${(p): string => p.theme.borderColor};
        display: inline-block;
    }
    .update-progress-section {
        width: 100%;
        margin-top: 8px;
    }
    .update-progress-track {
        width: 100%;
        height: 8px;
        background: ${(p): string => p.theme.borderColor};
        border-radius: 4px;
        overflow: hidden;
        margin-bottom: 8px;
    }
    .update-progress-fill {
        height: 100%;
        border-radius: 4px;
        background: linear-gradient(90deg, #0077FF, #3DB6FC);
        transition: width 0.3s ease;
    }
    .update-progress-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        font-size: 12px;
        color: ${(p): string => p.theme.textColorSecondary};
    }
    .progress-stats {
        display: flex;
        gap: 16px;
        white-space: nowrap;
    }
    .update-banner {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin-top: 8px;
        padding: 8px 12px;
        border-radius: 6px;
        border: 1px solid;
        font-size: 14px;
        line-height: 1.6;
    }
    .update-banner.success {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(45, 180, 124, 0.14)' : '#EEFAF4'};
        border-color: ${(p): string => p.theme.mode === 'dark' ? 'rgba(45, 180, 124, 0.35)' : '#B6E6D0'};
    }
    .update-banner.error {
        background: rgba(226, 37, 59, 0.12);
        border-color: rgba(226, 37, 59, 0.3);
    }
    .update-banner-icon {
        flex-shrink: 0;
        margin-top: 3px;
        font-size: 15px;
    }
    .update-banner.success .update-banner-icon { color: #2DB47C; }
    .update-banner.error .update-banner-icon { color: #E2253B; }
    .update-banner-body { flex: 1; min-width: 0; }
    .update-banner-title {
        font-size: 14px;
        font-weight: 500;
        margin: 0 0 2px;
    }
    .update-banner.success .update-banner-title { color: #2DB47C; }
    .update-banner.error .update-banner-title { color: #E2253B; }
    .update-banner-desc {
        font-size: 14px;
        font-weight: 400;
        color: ${(p): string => p.theme.textColorPrimary};
    }
    .update-summary {
        margin-bottom: 0;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding-right: 8px;
        &::-webkit-scrollbar { width: 6px; }
        &::-webkit-scrollbar-thumb { background: ${(p): string => p.theme.scrollbarColor}; border-radius: 3px; }
        &::-webkit-scrollbar-track { background: transparent; }
    }
    .update-summary.has-overflow {
        -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 20px), transparent 100%);
        mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 20px), transparent 100%);
    }
    .update-summary.has-overflow.scrolled {
        -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%);
        mask-image: linear-gradient(to bottom, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%);
    }
    .update-summary.has-overflow.scrolled.scrolled-bottom {
        -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 20px, #000 100%);
        mask-image: linear-gradient(to bottom, transparent 0, #000 20px, #000 100%);
    }
    .update-notes {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 14px;
        line-height: 1.5;
    }
    .summary-section { margin-bottom: 12px; padding-top: 8px; }
    .summary-section:first-child { padding-top: 0; }
    .summary-section:last-of-type { margin-bottom: 0; }
    .update-category-badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 8px;
        font-size: 12px;
        margin-bottom: 8px;
        font-weight: 500;
    }
    .badge-feature {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(0, 119, 255, 0.18)' : '#EBF3FF'};
        color: ${(p): string => p.theme.mode === 'dark' ? '#60a5fa' : '#0077FF'};
    }
    .badge-ux {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(109, 71, 245, 0.18)' : '#F3F0FD'};
        color: ${(p): string => p.theme.mode === 'dark' ? '#a78bfa' : '#6D47F5'};
    }
    .badge-perf {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(36, 144, 99, 0.18)' : '#EEFAF4'};
        color: ${(p): string => p.theme.mode === 'dark' ? '#34d399' : '#249063'};
    }
    .badge-fix {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(212, 107, 8, 0.18)' : '#FFF4E8'};
        color: ${(p): string => p.theme.mode === 'dark' ? '#fbbf24' : '#D46B08'};
    }
    .update-notes-list { margin: 0; padding-left: 0; list-style: none; }
    .update-notes-list li {
        position: relative;
        padding-left: 16px;
        margin-bottom: 8px;
        line-height: 1.5;
        font-size: 14px;
        color: ${(p): string => p.theme.textColorPrimary};
        &::before {
            content: '•';
            position: absolute;
            left: 0;
            color: ${(p): string => p.theme.textColorPrimary};
        }
    }
    .update-more-link {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-top: 12px;
        font-size: 14px;
        color: ${(p): string => p.theme.primaryColor};
        text-decoration: none;
        cursor: pointer;
    }
    .update-more-link:hover { text-decoration: underline; }
    .update-secondary { font-size: 12px; color: ${(p): string => p.theme.textColorSecondary}; margin: 8px 0; }
    .update-status { margin: 12px 0; font-size: 14px; }
    .update-footer-links {
        margin-top: 12px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
    }
    &&& .update-footer-links .ant-btn-link.update-button {
        height: auto;
        min-height: 0;
        min-width: 0;
        padding: 0;
        font-size: 14px;
        line-height: 1.5;
        color: ${(p): string => p.theme.primaryColor};
        > span {
            font-size: 14px;
            color: ${(p): string => p.theme.primaryColor};
        }
        &:hover > span { text-decoration: underline; }
    }
`;

export default function UpdatePanel({
    state, downloadSpeed, showCheckAction = true, wasDownloadedBeforeCheck,
    onCheck, onStart, onCancel, onClose, onMinimize, onLater, onOpenLogs,
}: {
    state: UpdateState;
    downloadSpeed?: number | null;
    showCheckAction?: boolean;
    wasDownloadedBeforeCheck?: boolean;
    onCheck: (event?: React.MouseEvent) => void;
    onStart: (event?: React.MouseEvent) => void;
    onCancel: (event?: React.MouseEvent) => void;
    onClose?: () => void;
    onMinimize?: () => void;
    onLater?: () => void;
    onOpenLogs?: () => void;
}): JSX.Element {
    const { t, i18n } = useTranslation('framework');
    const { candidate, stage } = state;
    const downloadedVersion = useRef<string>();
    useEffect(() => {
        if (stage !== 'checking') {
            downloadedVersion.current = stage === 'downloaded' ? candidate?.version : undefined;
        }
    }, [stage, candidate?.version]);
    const candidateNotes = candidate ? selectLocalizedNotes(candidate, i18n.language) : '';
    const canInstall = state.installationSupported !== false;
    const downloading = stage === 'downloading' || stage === 'cancelling';

    const renderCandidateHeader = (actions: React.ReactNode, actionsClass = '', extraBelowMeta?: React.ReactNode): JSX.Element | null => {
        if (!candidate) return null;
        const published = formatReleaseDate(candidate.publishedAt, t('onlineUpdate.unknown'));
        const size = formatBytes(candidate.sizeBytes) ?? t('onlineUpdate.unknown');
        return <div className="detail-header">
            <div className="update-header-row">
                <h3 className="update-version-title">{candidate.version}</h3>
                <UpdateActions className={`update-header-actions ${actionsClass}`}>{actions}</UpdateActions>
            </div>
            <div className="update-meta">
                <span>{published}</span>
                <span className="update-meta-sep" aria-hidden="true" />
                <span>{size}</span>
            </div>
            {extraBelowMeta}
        </div>;
    };

    let content: JSX.Element;
    if (stage === 'checking') {
        const showReady = wasDownloadedBeforeCheck ?? (Boolean(candidate?.version) && candidate?.version === downloadedVersion.current);
        const readyBanner = showReady
            ? <div className="update-banner success" role="status">
                <CheckCircleFilled className="update-banner-icon" aria-hidden="true" />
                <div className="update-banner-body">
                    <h4 className="update-banner-title">{t('onlineUpdate.readyBadge')}</h4>
                    <div className="update-banner-desc">{t('onlineUpdate.readyBannerDesc')}</div>
                </div>
            </div>
            : undefined;
        const checkingCandidateActions = showCheckAction
            ? <UpdateButton type="primary" disabled>
                <span role="status" style={{ display: 'inline-flex', alignItems: 'center', marginRight: 6 }}><Spin size="small" /></span>
                {t('onlineUpdate.checking')}
            </UpdateButton>
            : showReady
                ? <>
                    <UpdateButton disabled>{t('onlineUpdate.later')}</UpdateButton>
                    <UpdateButton type="primary" disabled>{t('onlineUpdate.restartToInstall')}</UpdateButton>
                </>
                : <UpdateButton type="primary" disabled>{t('onlineUpdate.restart')}</UpdateButton>;
        content = candidate
            ? <>
                {renderCandidateHeader(checkingCandidateActions, '', showCheckAction ? undefined : readyBanner)}
                <ReleaseNotesView notes={candidateNotes} releaseUrl={getReleaseDetailUrl(candidate.version, candidate.releaseUrl)} fallbackText={t('onlineUpdate.defaultSummary')} />
            </>
            : <>
                <div role="status" className="update-status"><Spin size="small" /> {t('onlineUpdate.checking')}</div>
                {showCheckAction && (
                    <UpdateActions><UpdateButton type="primary" disabled>{t('onlineUpdate.checking')}</UpdateButton></UpdateActions>
                )}
            </>;
    } else if (downloading) {
        const knownTotal = typeof state.total === 'number' && state.total > 0;
        const percent = knownTotal ? Math.min(100, Math.floor(state.received / (state.total as number) * 100)) : 0;
        const minimizeAction = onMinimize ?? onClose;
        const downloadActions = <>
            {minimizeAction && <>
                <UpdateButton type="link" onClick={minimizeAction}>{t('onlineUpdate.minimize')}</UpdateButton>
                <span className="update-action-divider" aria-hidden="true" />
            </>}
            <UpdateButton disabled={stage === 'cancelling'} onClick={onCancel}>
                {t(stage === 'cancelling' ? 'onlineUpdate.cancelling' : 'onlineUpdate.cancelDownload')}
            </UpdateButton>
        </>;
        const progressBlock = <div className="update-progress-section">
            {knownTotal
                ? <div className="update-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                    <div className="update-progress-fill" style={{ width: `${percent}%` }} />
                </div>
                : <Spin size="small" />}
            <div className="update-progress-meta" role="status">
                <span>{knownTotal ? `${percent}%` : t('onlineUpdate.downloading')}</span>
                <div className="progress-stats">
                    <span>{formatBytes(state.received)}{knownTotal ? ` / ${formatBytes(state.total)}` : ''}</span>
                    {typeof downloadSpeed === 'number' && downloadSpeed > 0 && (
                        <span>{formatBytes(downloadSpeed)}/s</span>
                    )}
                </div>
            </div>
        </div>;
        content = <>
            {candidate
                ? renderCandidateHeader(downloadActions, 'download-action-group', progressBlock)
                : <>
                    <h3 className="update-version-title">{t('onlineUpdate.downloading')}</h3>
                    {progressBlock}
                    <UpdateActions>{downloadActions}</UpdateActions>
                </>}
            {candidate && <ReleaseNotesView notes={candidateNotes} releaseUrl={getReleaseDetailUrl(candidate.version, candidate.releaseUrl)} fallbackText={t('onlineUpdate.defaultSummary')} />}
        </>;
    } else if (stage === 'downloaded' && candidate) {
        const readyBanner = <div className="update-banner success" role="status">
            <CheckCircleFilled className="update-banner-icon" aria-hidden="true" />
            <div className="update-banner-body">
                <h4 className="update-banner-title">{t('onlineUpdate.readyBadge')}</h4>
                <div className="update-banner-desc">{t('onlineUpdate.readyBannerDesc')}</div>
            </div>
        </div>;
        content = <>
            {renderCandidateHeader(<>
                <UpdateButton onClick={onLater ?? onClose ?? onCancel}>{t('onlineUpdate.later')}</UpdateButton>
                <UpdateButton type="primary" disabled={!canInstall} onClick={onStart}>{t('onlineUpdate.restartToInstall')}</UpdateButton>
            </>, '', readyBanner)}
            <ReleaseNotesView notes={candidateNotes} releaseUrl={getReleaseDetailUrl(candidate.version, candidate.releaseUrl)} fallbackText={t('onlineUpdate.defaultSummary')} />
        </>;
    } else if (stage === 'preparing' || stage === 'cancellingInstall') {
        content = <>
            <div role="status" className="update-status"><Spin size="small" /> {t(stage === 'cancellingInstall' ? 'onlineUpdate.cancellingPreparation' : 'onlineUpdate.preparing')}</div>
            <UpdateActions><UpdateButton disabled={stage === 'cancellingInstall'} onClick={onCancel}>{t('onlineUpdate.cancelPreparation')}</UpdateButton></UpdateActions>
        </>;
    } else if (stage === 'installing') {
        content = <div role="status" className="update-status"><Spin size="small" /> {t('onlineUpdate.installing')}</div>;
    } else if (stage === 'error') {
        const lastCheckedStr = state.lastCheckedAt
            ? new Date(state.lastCheckedAt * 1000).toLocaleString()
            : null;
        const isUpdateError = state.errorStage === 'update';
        const macErrorTitle = isUpdateError ? MAC_INSTALL_ERROR_TITLES.get(state.message ?? '') : undefined;
        const isDownloadErr = isUpdateError && (
            isDownloadFailure(state) ||
            state.message === 'checksum' ||
            state.message === 'write' ||
            (state.message === 'installer_space' && (state.total == null || state.received < state.total))
        );
        const repairReleaseUrl = candidate?.releaseUrl ?? '';
        const hasRepairReleaseUrl = repairReleaseUrl !== '';
        const shouldRedownload = isDownloadErr || (isUpdateError &&
            ['checksum', 'checksum_missing', 'installer', 'installer_signature', 'installer_layout', 'installer_mount']
                .includes(state.message ?? ''));
        const retryLabel = shouldRedownload
            ? 'onlineUpdate.redownload'
            : macErrorTitle
                ? 'onlineUpdate.retryInstall'
                : isUpdateError
                    ? 'onlineUpdate.reinstall'
                    : 'onlineUpdate.retry';
        const errorActions = <>
            {isUpdateError && !canInstall && <UpdateButton onClick={onCheck}>{t('onlineUpdate.check')}</UpdateButton>}
            {isUpdateError && state.message === 'installation_repair'
                ? <UpdateButton type="primary" onClick={() => openExternalUrl(hasRepairReleaseUrl ? repairReleaseUrl : HELP_FEEDBACK_URL)}>
                    {t(hasRepairReleaseUrl ? 'onlineUpdate.getFullInstaller' : 'onlineUpdate.contactSupport')}
                </UpdateButton>
                : <UpdateButton type="primary" disabled={isUpdateError && !canInstall}
                    onClick={isUpdateError ? onStart : onCheck}>
                    {t(retryLabel)}
                </UpdateButton>}
            {SUPPORT_REQUIRED_ERRORS.has(state.message ?? '') && (
                <UpdateButton type="link" onClick={() => {
                    openExternalUrl(HELP_FEEDBACK_URL);
                }}>{t('onlineUpdate.contactSupport')}</UpdateButton>
            )}
            {onOpenLogs && state.logsAvailable !== false && (
                <UpdateButton type="link" onClick={onOpenLogs}>{t('onlineUpdate.showLogs')}</UpdateButton>
            )}
        </>;
        const errorBanner = <div className="update-banner error" role="alert">
            <ExclamationCircleFilled className="update-banner-icon" aria-hidden="true" />
            <div className="update-banner-body">
                <h4 className="update-banner-title">{t(macErrorTitle ?? (isDownloadErr ? 'onlineUpdate.downloadFailedBannerTitle' : 'onlineUpdate.failed'))}</h4>
                <div className="update-banner-desc">{t(`onlineUpdate.error.${state.message ?? 'network'}`, { defaultValue: t('onlineUpdate.error.network') })}</div>
            </div>
        </div>;
        content = <>
            {candidate
                ? renderCandidateHeader(errorActions, '', errorBanner)
                : errorBanner}
            {lastCheckedStr && (
                <p className="update-secondary">
                    {t('onlineUpdate.lastChecked', { time: lastCheckedStr })}
                </p>
            )}
            {!candidate && <UpdateActions>{errorActions}</UpdateActions>}
            {candidate && <ReleaseNotesView notes={candidateNotes} releaseUrl={getReleaseDetailUrl(candidate.version, candidate.releaseUrl)} fallbackText={t('onlineUpdate.defaultSummary')} />}
        </>;
    } else if (stage === 'available' && candidate) {
        content = <>
            {renderCandidateHeader(
                <UpdateButton type="primary" disabled={!canInstall} onClick={onStart}>{t('onlineUpdate.restart')}</UpdateButton>,
            )}
            {!canInstall && <p className="update-secondary">{t('onlineUpdate.installationPending')}</p>}
            <ReleaseNotesView notes={candidateNotes} releaseUrl={getReleaseDetailUrl(candidate.version, candidate.releaseUrl)} fallbackText={t('onlineUpdate.defaultSummary')} />
        </>;
    } else {
        let message = 'onlineUpdate.checkDescription';
        if (stage === 'unsupported') {
            message = 'onlineUpdate.unsupported';
        } else if (stage === 'disabled') {
            message = 'onlineUpdate.disabled';
        } else if (stage === 'current') {
            message = 'onlineUpdate.current';
        }
        content = <>
            <p role="status" className="update-status">{t(message)}</p>
            {showCheckAction && (
                <UpdateActions>
                    <UpdateButton type="primary" disabled={stage === 'unsupported'} onClick={onCheck}>{t('onlineUpdate.check')}</UpdateButton>
                </UpdateActions>
            )}
        </>;
    }

    return <Region aria-label={t('onlineUpdate.title')}>
        {content}
        {state.logsAvailable === false && (
            <div className="update-footer-links">
                <p className="update-secondary" role="status">{t('onlineUpdate.logsUnavailable')}</p>
            </div>
        )}
    </Region>;
}

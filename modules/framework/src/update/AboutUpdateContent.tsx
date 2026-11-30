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
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import UpdatePanel, { Region as UpdateRegion, ReleaseNotesView } from './UpdatePanel';
import { UpdateButton } from './UpdateControls';
import { compareVersionsDesc, formatReleaseDate, getHistoryReleases, getReleaseDetailUrl, getReleasesPageUrl, normalizeVersion, openExternalUrl, selectLocalizedNotes } from './state';

const AboutSplitBody = styled.div`
    display: flex;
    flex: 1;
    min-height: min(460px, calc(100vh - 300px));
    gap: 20px;
    @media (max-width: 680px) {
        flex-direction: column;
        min-height: 0;
        gap: 12px;
    }
`;

const TimelineSidebar = styled.nav`
    flex: 0 0 180px;
    width: 180px;
    padding: 24px 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    .timeline-list {
        position: relative;
        padding-left: 16px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        &::before {
            content: '';
            position: absolute;
            left: 6px;
            top: 14px;
            bottom: 14px;
            width: 1px;
            background: ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColor : '#e0e0e0'};
        }
    }
    && .timeline-nav-item.ant-btn {
        position: relative;
        z-index: 1;
        width: 100%;
        max-width: 100%;
        min-width: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-start;
        text-align: left;
        border: 0;
        box-shadow: none;
        border-radius: 6px;
        padding: 8px 8px;
        height: auto;
        min-height: 36px;
        font-size: 14px;
        line-height: 1.4;
        background: transparent;
        color: ${(p): string => p.theme.textColorPrimary};
        row-gap: 4px;
        column-gap: 6px;
        transition: all 0.2s;
        > span { color: inherit; margin-inline-start: 0; }
        .timeline-dot {
            position: absolute;
            left: -14px;
            top: 50%;
            transform: translateY(-50%);
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: #d9d9d9;
        }
        .timeline-version {
            font-size: 14px;
            font-weight: 500;
            color: ${(p): string => p.theme.textColorPrimary};
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        &:hover {
            background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(255, 255, 255, 0.06)' : '#f8f9fa'};
        }
    }
    && .timeline-nav-item.timeline-muted-action.ant-btn {
        color: #8D98AA;
        font-size: 13px;
        font-weight: 400;
        > span { color: inherit; font-size: 13px; }
        &:hover {
            color: #0077FF;
            background: transparent;
        }
    }
    && .timeline-nav-item[aria-pressed="true"] {
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(0, 119, 255, 0.16)' : '#EBF3FF'};
        .timeline-dot {
            background: #0077FF;
        }
        .timeline-version {
            color: ${(p): string => p.theme.mode === 'dark' ? '#60a5fa' : '#0077FF'};
        }
    }
    && .timeline-nav-item > .timeline-current-badge,
    && .timeline-nav-item > .timeline-latest-badge {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        padding: 1px 6px;
        font-size: 11px;
        line-height: 1.4;
        font-weight: 400;
        border-radius: 8px;
    }
    && .timeline-nav-item > .timeline-current-badge {
        color: ${(p): string => p.theme.mode === 'dark' ? p.theme.textColorSecondary : '#4E5865'};
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(255, 255, 255, 0.1)' : '#f0f0f0'};
    }
    && .timeline-nav-item > .timeline-latest-badge {
        color: ${(p): string => p.theme.mode === 'dark' ? '#60a5fa' : '#0077FF'};
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(0, 119, 255, 0.22)' : 'rgba(0, 119, 255, 0.12)'};
    }
    @media (max-width: 680px) {
        display: flex;
        width: 100%;
        flex: none;
        padding: 12px 0 0;
        .timeline-list::before, .timeline-dot { display: none; }
        .timeline-list { flex-direction: row; flex-wrap: wrap; padding-left: 0; }
        && .timeline-nav-item { width: auto; min-height: 36px; }
    }
`;

const DetailContent = styled.div`
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 16px 0 24px;
    display: flex;
    flex-direction: column;
    position: relative;
`;

type AboutUpdateContentProps = React.ComponentProps<typeof UpdatePanel> & {
    version: string;
    modifyTime: string;
    selectedHistoryVersion: string | null;
    onSelectHistoryVersion: (version: string | null) => void;
    checkCompletedNotice: boolean;
    onRefreshHistory: () => void;
};

const MAX_TIMELINE_VERSIONS = 5;

export default function AboutUpdateContent({
    version,
    modifyTime,
    selectedHistoryVersion,
    onSelectHistoryVersion,
    checkCompletedNotice,
    onRefreshHistory,
    state,
    onCheck,
    onOpenLogs,
    ...panelProps
}: AboutUpdateContentProps): JSX.Element {
    const { t, i18n } = useTranslation('framework');
    const candidateVersion = state.candidate?.version ?? null;
    const remoteHistory = state.history?.releases ?? [];
    const currentVersion = normalizeVersion(version);
    const historyReleases = getHistoryReleases(remoteHistory, version, modifyTime);
    const showCandidateInSidebar = candidateVersion !== null && candidateVersion !== '' &&
        ['checking', 'available', 'downloading', 'cancelling', 'downloaded', 'preparing', 'cancellingInstall', 'error'].includes(state.stage);
    // Only display versions >= currentVersion; cap total version nodes (including candidate + current) at 5.
    const currentOrNewerHistory = historyReleases.filter(
        (rel) => compareVersionsDesc(rel.version, currentVersion) <= 0,
    );
    const currentItem = currentOrNewerHistory.find((rel) => normalizeVersion(rel.version) === currentVersion) ?? null;
    const newerHistory = currentOrNewerHistory.filter(
        (rel) => normalizeVersion(rel.version) !== currentVersion &&
            (!showCandidateInSidebar || !candidateVersion || normalizeVersion(rel.version) !== normalizeVersion(candidateVersion)),
    );
    type TimelineNode =
        | { kind: 'candidate'; version: string }
        | { kind: 'history'; version: string; release: typeof historyReleases[number] };
    const higherNodes: TimelineNode[] = [
        ...(showCandidateInSidebar && candidateVersion && normalizeVersion(candidateVersion) !== currentVersion
            ? [{ kind: 'candidate' as const, version: candidateVersion }]
            : []),
        ...newerHistory.map((release) => ({ kind: 'history' as const, version: release.version, release })),
    ].sort((a, b) => compareVersionsDesc(a.version, b.version));
    const maxHigherSlots = Math.max(0, MAX_TIMELINE_VERSIONS - (currentItem ? 1 : 0));
    const visibleTimelineNodes: TimelineNode[] = [
        ...higherNodes.slice(0, maxHigherSlots),
        ...(currentItem ? [{ kind: 'history' as const, version: currentItem.version, release: currentItem }] : []),
    ];
    const visibleTimelineHistory = visibleTimelineNodes
        .filter((node): node is { kind: 'history'; version: string; release: typeof historyReleases[number] } => node.kind === 'history')
        .map((node) => node.release);
    const currentHistoryItem = currentItem ?? visibleTimelineHistory[0] ?? null;
    const shouldDefaultCurrent = !showCandidateInSidebar &&
        !['disabled', 'unsupported', 'preparing', 'cancellingInstall', 'installing'].includes(state.stage) &&
        !(state.stage === 'error' && state.errorStage === 'check');
    const effectiveHistoryVersion = selectedHistoryVersion ??
        (shouldDefaultCurrent ? currentHistoryItem?.version ?? null : null);
    const selectedRelease = visibleTimelineHistory.find((rel) => rel.version === effectiveHistoryVersion);
    const isChecking = state.stage === 'checking';
    const checkDisabled = ['checking', 'downloading', 'cancelling', 'preparing', 'cancellingInstall', 'installing', 'unsupported'].includes(state.stage);
    const fallbackReleaseUrl = state.candidate?.releaseUrl ??
        visibleTimelineHistory.find((rel) => rel.releaseUrl)?.releaseUrl ??
        remoteHistory.find((rel) => rel.releaseUrl)?.releaseUrl ??
        null;
    const releasesPageUrl = getReleasesPageUrl(fallbackReleaseUrl);

    return <AboutSplitBody>
        <TimelineSidebar aria-label={t('onlineUpdate.history.navigation')}>
            <div className="timeline-list">
                {visibleTimelineNodes.map((node, index) => {
                    const isCurrent = normalizeVersion(node.version) === currentVersion;
                    const isLatest = index === 0 && !isCurrent;
                    if (node.kind === 'candidate') {
                        return <UpdateButton key={`candidate:${node.version}`} className="timeline-nav-item" type="text"
                            aria-pressed={!selectedRelease}
                            onClick={() => { onSelectHistoryVersion(null); }}>
                            <span className="timeline-dot" aria-hidden="true" />
                            <span className="timeline-version">{node.version}</span>
                            {isLatest && <span className="timeline-latest-badge">{t('onlineUpdate.history.latest')}</span>}
                        </UpdateButton>;
                    }
                    const rel = node.release;
                    return <UpdateButton key={rel.version} className="timeline-nav-item" type="text"
                        aria-pressed={selectedRelease?.version === rel.version}
                        onClick={() => { onSelectHistoryVersion(rel.version); }}>
                        <span className="timeline-dot" aria-hidden="true" />
                        <span className="timeline-version">{rel.version}</span>
                        {isLatest && <span className="timeline-latest-badge">{t('onlineUpdate.history.latest')}</span>}
                        {isCurrent && <span className="timeline-current-badge">{t('onlineUpdate.history.current')}</span>}
                    </UpdateButton>;
                })}
                <UpdateButton className="timeline-nav-item timeline-muted-action" type="text"
                    aria-label={t('onlineUpdate.gitcodeMore')}
                    onClick={() => { openExternalUrl(releasesPageUrl); }}>
                    <span className="timeline-dot" aria-hidden="true" />
                    <span>{t('onlineUpdate.gitcodeMore')}</span>
                </UpdateButton>
                {state.logsAvailable !== false && (
                    <UpdateButton className="timeline-nav-item timeline-muted-action" type="text"
                        aria-label={t('onlineUpdate.showLogs')}
                        onClick={onOpenLogs}>
                        <span className="timeline-dot" aria-hidden="true" />
                        <span>{t('onlineUpdate.showLogs')}</span>
                    </UpdateButton>
                )}
            </div>
            {state.history && ['loading', 'empty', 'unavailable', 'error'].includes(state.history.stage) && (
                <div
                    role={state.history.stage === 'error' ? 'alert' : 'status'}
                    style={{ fontSize: 12, color: '#8D98AA', marginTop: 8, paddingLeft: 18, lineHeight: 1.4 }}>
                    {state.history.stage === 'error'
                        ? <>
                            <span>{t('onlineUpdate.history.failed')}</span>{' '}
                            <button type="button" onClick={() => { onRefreshHistory(); }}
                                style={{ border: 0, background: 'transparent', color: '#0077FF', cursor: 'pointer', padding: 0, fontSize: 12 }}>
                                {t('onlineUpdate.retry')}
                            </button>
                        </>
                        : t(`onlineUpdate.history.${state.history.stage}`)}
                </div>
            )}
        </TimelineSidebar>
        <DetailContent>
            {['preparing', 'cancellingInstall', 'installing'].includes(state.stage)
                ? null
                : selectedRelease
                    ? <UpdateRegion aria-label={selectedRelease.version}>
                        <div className="detail-header">
                            <div className="update-header-row">
                                <h3 className="update-version-title">{selectedRelease.version}</h3>
                                <div className="update-header-actions">
                                    <UpdateButton
                                        type="primary"
                                        disabled={checkDisabled || checkCompletedNotice}
                                        onClick={onCheck}
                                    >
                                        {isChecking
                                            ? t('onlineUpdate.checking')
                                            : checkCompletedNotice
                                                ? t('onlineUpdate.noMoreUpdates')
                                                : t('onlineUpdate.check')}
                                    </UpdateButton>
                                </div>
                            </div>
                            <div className="update-meta">
                                <span>{formatReleaseDate(selectedRelease.publishedAt, t('onlineUpdate.unknown'))}</span>
                            </div>
                        </div>
                        <ReleaseNotesView key={selectedRelease.version}
                            notes={selectLocalizedNotes(selectedRelease, i18n.language)}
                            releaseUrl={getReleaseDetailUrl(selectedRelease.version, selectedRelease.releaseUrl, fallbackReleaseUrl)}
                            fallbackText={t('onlineUpdate.history.noNotes')}
                        />
                    </UpdateRegion>
                    : <UpdatePanel {...panelProps} state={state} showCheckAction={true} onCheck={onCheck} />}
        </DetailContent>
    </AboutSplitBody>;
}

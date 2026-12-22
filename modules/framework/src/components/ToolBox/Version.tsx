/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from 'antd';
import VersionInfo from '@/version_info.json';
import { Trans, useTranslation } from 'react-i18next';
import styled from '@emotion/styled';
import { useTheme } from '@emotion/react';
import { ShortcutsModal } from '@/components/KbdShortcuts';
import { openWhatsNew } from '@/onboarding/OnboardingRuntime';
import { ReleaseIcon } from '@/onboarding/whatsNew/ReleaseIcon';
import '@/onboarding/whatsNew/whatsNew.css';
import { HELP_LINKS } from '@/utils';
import UpdateNotice from '@/update/UpdateNotice';
import AboutUpdateContent from '@/update/AboutUpdateContent';
import { useUpdateStatus } from '@/update/useUpdateStatus';
import {
    isDownloadFailure,
    openExternalUrl,
    openLogExplorer,
    readReminder,
    saveReminder,
} from '@/update/state';
import { UpdateButton } from '@/update/UpdateControls';

// 软件首发年分
const LAUNCH_YEAR = '2023';
const { version, modifyTime } = VersionInfo;
const modifyYear = modifyTime.split('/')[0];
const copyrightYear = modifyYear === LAUNCH_YEAR ? modifyYear : `${LAUNCH_YEAR}-${modifyYear}`;

const AboutModal = styled(Modal)`
    && { max-width: calc(100vw - 40px); padding-bottom: 0; }
    && .ant-modal-content {
        display: flex;
        flex-direction: column;
        height: min(920px, calc(100vh - 160px));
        border-radius: 8px;
        background: ${(p): string => p.theme.mode === 'dark' ? p.theme.contentBackgroundColor : '#ffffff'};
        box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
        font-family: 'Inter', 'Source Han Sans SC', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif;
        -webkit-font-smoothing: antialiased;
        overflow: hidden;
    }
    && .ant-modal-header {
        flex: none;
        padding: 20px 24px 0;
        border: 0;
        border-radius: 8px 8px 0 0;
        background: transparent;
    }
    && .ant-modal-title {
        color: ${(p): string => p.theme.textColorPrimary};
        font-size: 18px;
        font-weight: 600;
        line-height: normal;
        margin: 12px 0;
        padding-right: 30px;
    }
    && .ant-modal-close {
        top: 20px;
        right: 20px;
        color: ${(p): string => p.theme.textColorPrimary};
        .ant-modal-close-x {
            width: 28px;
            height: 28px;
            line-height: 28px;
            font-size: 15px;
        }
    }
    && .ant-modal-body {
        min-height: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
        padding: 0 24px 0;
        font-size: 14px;
    }
    .restart-overlay {
        position: absolute;
        inset: 0;
        background: ${(p): string => p.theme.mode === 'dark' ? 'rgba(20, 22, 26, 0.92)' : 'rgba(255, 255, 255, 0.96)'};
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 16px;
        z-index: 10;
        border-radius: 8px;
    }
    .restart-spinner {
        width: 40px;
        height: 40px;
        border: 3px solid ${(p): string => p.theme.mode === 'dark' ? 'rgba(255, 255, 255, 0.16)' : '#e8e8e8'};
        border-top-color: #0077FF;
        border-radius: 50%;
        animation: msi-about-restartSpin 0.8s linear infinite;
    }
    @keyframes msi-about-restartSpin {
        to { transform: rotate(360deg); }
    }
    .restart-text {
        font-size: 16px;
        color: ${(p): string => p.theme.textColorPrimary};
        font-weight: 500;
    }
    @media (max-width: 680px), (max-height: 500px) {
        && .ant-modal-header { padding: 16px 16px 12px; }
        && .ant-modal-title { font-size: 18px; }
        && .ant-modal-close { top: 5px; right: 4px; }
        && .ant-modal-body { display: block; overflow-y: auto; padding: 0 16px 16px; }
    }
`;

const AboutHeaderBar = styled.div`
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    padding: 16px 0;
    border-bottom: 1px solid ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColor : '#e8e8e8'};
    &&& .about-check-btn.ant-btn {
        height: 32px;
        min-height: 32px;
        min-width: auto;
        padding: 0 16px;
        border-radius: 8px;
        font-size: 14px;
        line-height: 1;
        flex-shrink: 0;
        > span {
            font-size: 14px;
            line-height: 1;
        }
    }
    &&& .about-check-btn.ant-btn-primary {
        background: #0077FF;
        border-color: #0077FF;
        &:hover:not(:disabled) {
            background: #0064D6;
            border-color: #0064D6;
        }
    }
`;

const VersionContainer = styled.ul`
    min-width: 0;
    padding: 0;
    margin: 0;
    list-style: none;
    li {
        margin-bottom: 4px;
        line-height: 1.6;
        font-size: 14px;
        color: ${(p): string => p.theme.textColorPrimary};
    }
    li:last-child {
        margin-bottom: 0;
    }
`;

const helpPaths = {
    shortcuts: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h1m3 0h1m3 0h1m3 0h1M6 14h1m3 0h5m3 0h1',
    logs: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6',
    help: 'M9.1 9a2.9 2.9 0 1 1 4.5 2.4c-1 .6-1.6 1.1-1.6 2.1m0 3v.2',
    feedback: 'M4 20h16M5 16l1-4 8-8 4 4-8 8zM12 6l4 4',
    about: 'M12 11v5m0-8v.2',
};

function HelpGlyph({ name }: { name: keyof typeof helpPaths }): JSX.Element {
    return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {(name === 'help' || name === 'about') && <circle cx="12" cy="12" r="9" />}
        <path d={helpPaths[name]} />
    </svg>;
}

const UpdateDot = styled.span<{ color?: string }>`
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${(p): string => p.color ?? '#e34f47'};
    flex-shrink: 0;
    margin-left: auto;
`;

const HelpMenu = styled.div`
    --wn-help-bg: ${p => p.theme.contextMenuBgColor};
    --wn-help-border: ${p => p.theme.borderColorLight};
    --wn-help-text: ${p => p.theme.textColorPrimary};
    --wn-help-secondary: ${p => p.theme.textColorSecondary};
    --wn-help-hover: ${p => p.theme.borderColorLight};
`;

// 版本信息
function Version(): JSX.Element {
    const { t } = useTranslation('framework');
    const { t: releaseText } = useTranslation('onboarding');
    const { mode } = useTheme();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [menuPosition, setMenuPosition] = useState<{ top: number; right: number }>();
    const popoverVisible = menuPosition !== undefined;
    const [shortcutsVisible, setShortcutsVisible] = useState(false);
    const { state, downloadSpeed, check, start, cancel, refresh, history, openLogs } = useUpdateStatus(version);
    const [selectedHistoryVersion, setSelectedHistoryVersion] = useState<string | null>(null);
    const [seenVersion, setSeenVersion] = useState(() => readReminder('seen'));
    const [notifiedVersion, setNotifiedVersion] = useState(() => readReminder('notified'));
    const [noticeVersion, setNoticeVersion] = useState<string | null>(null);
    const [minimizedDownload, setMinimizedDownload] = useState(false);
    const [checkCompletedNotice, setCheckCompletedNotice] = useState(false);
    const [foreground, setForeground] = useState(() => document.visibilityState !== 'hidden');
    const helpRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const prevStageRef = useRef<string>('');
    const dismissedReadyVersionRef = useRef<string | null>(null);
    const candidateVersion = state.candidate?.version ?? null;
    const unread = candidateVersion !== null && seenVersion !== candidateVersion;
    const isDownloading = state.stage === 'downloading' || state.stage === 'cancelling';
    const isDownloaded = state.stage === 'downloaded';
    const downloadedVersion = isDownloaded ? candidateVersion : undefined;
    const downloadedVersionRef = useRef(downloadedVersion);
    const wasDownloadedBeforeCheck = Boolean(candidateVersion) && candidateVersion === downloadedVersionRef.current;
    const showMinimizedNotice = minimizedDownload && (isDownloading || isDownloadFailure(state));
    const isChecking = state.stage === 'checking';
    const checkDisabled = ['checking', 'downloading', 'cancelling', 'preparing', 'cancellingInstall', 'installing', 'unsupported'].includes(state.stage);
    const showUpdateBadge = unread || isDownloading || isDownloaded;
    const badgeColor = isDownloaded ? '#2DB47C' : isDownloading ? '#0077FF' : '#FF4B7B';
    const badgeLabel = isDownloaded
        ? t('onlineUpdate.readyTitle', { version: candidateVersion ?? '' })
        : isDownloading
            ? t('onlineUpdate.downloading')
            : t('onlineUpdate.pending');

    useEffect(() => {
        if (state.stage !== 'checking') {
            downloadedVersionRef.current = downloadedVersion;
        }
    }, [state.stage, downloadedVersion]);

    const placeMenu = (): void => {
        const anchor = helpRef.current?.getBoundingClientRect();
        if (anchor) setMenuPosition({ top: Math.round(anchor.bottom + 8), right: Math.round(Math.max(8, window.innerWidth - anchor.right)) });
    };
    const runHelpAction = (action: () => void): void => {
        setMenuPosition(undefined);
        helpRef.current?.focus();
        action();
    };

    const onHelpMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'Tab') {
            runHelpAction(() => undefined);
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled'));
        if (items.length === 0) return;
        event.preventDefault();
        const current = items.findIndex(item => item === event.target);
        let next = 0;
        if (event.key === 'End') next = items.length - 1;
        else if (event.key === 'ArrowDown') next = (current + 1) % items.length;
        else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1;
        items[next].focus();
    };

    useLayoutEffect(() => {
        if (popoverVisible) menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    }, [popoverVisible]);

    useEffect(() => {
        if (!popoverVisible) return;
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target;
            if (target instanceof Node && !menuRef.current?.contains(target) && !helpRef.current?.contains(target)) setMenuPosition(undefined);
        };
        const onEscape = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') runHelpAction(() => undefined);
        };
        window.addEventListener('resize', placeMenu);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onEscape);
        return () => {
            window.removeEventListener('resize', placeMenu);
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onEscape);
        };
    }, [popoverVisible]);

    useEffect(() => {
        const update = (): void => { setForeground(document.visibilityState !== 'hidden'); };
        document.addEventListener('visibilitychange', update);
        window.addEventListener('focus', update);
        window.addEventListener('blur', update);
        return () => {
            document.removeEventListener('visibilitychange', update);
            window.removeEventListener('focus', update);
            window.removeEventListener('blur', update);
        };
    }, []);

    useEffect(() => {
        if (isModalOpen && candidateVersion !== null && state.stage === 'available') {
            setSeenVersion(candidateVersion);
            saveReminder('seen', candidateVersion);
        }
    }, [isModalOpen, candidateVersion, state.stage]);

    useEffect(() => {
        if (!candidateVersion || isModalOpen) {
            setNoticeVersion(null);
            return;
        }
        if (state.stage === 'downloaded' || state.stage === 'checking') {
            return;
        }
        if (!unread || state.stage !== 'available') {
            setNoticeVersion(null);
            return;
        }
        if (noticeVersion === candidateVersion) { return; }
        if (foreground && state.source === 'startup' && notifiedVersion !== candidateVersion) {
            setNoticeVersion(candidateVersion);
            setNotifiedVersion(candidateVersion);
            saveReminder('notified', candidateVersion);
        }
    }, [candidateVersion, foreground, isModalOpen, unread, state.stage, state.source, notifiedVersion, noticeVersion]);

    useEffect(() => {
        if (state.stage === 'downloaded' && candidateVersion && !isModalOpen && dismissedReadyVersionRef.current !== candidateVersion) {
            setNoticeVersion(candidateVersion);
        }
        if (state.stage === 'installing') { setIsModalOpen(false); setMinimizedDownload(false); }
        if (state.stage !== 'downloading' && state.stage !== 'cancelling' && !(state.stage === 'error' && state.errorStage === 'update')) {
            setMinimizedDownload(false);
        }
        if (state.stage !== prevStageRef.current) {
            if (state.stage === 'preparing' || state.stage === 'cancellingInstall') {
                setIsModalOpen(true);
                setMinimizedDownload(false);
                setSelectedHistoryVersion(null);
            }
            if (state.stage === 'error' && state.errorStage === 'update' && !showMinimizedNotice) {
                if (isDownloadFailure(state) && !isModalOpen) {
                    setMinimizedDownload(true);
                } else {
                    setIsModalOpen(true);
                    setMinimizedDownload(false);
                    setSelectedHistoryVersion(null);
                }
            }
        }
    }, [candidateVersion, isModalOpen, showMinimizedNotice, state.stage, state.errorStage, state.message]);

    useEffect(() => {
        const previousStage = prevStageRef.current;
        prevStageRef.current = state.stage;
        if (state.stage === 'current' && state.source === 'manual' && previousStage === 'checking') {
            setCheckCompletedNotice(true);
            const timer = window.setTimeout(() => { setCheckCompletedNotice(false); }, 2000);
            return () => window.clearTimeout(timer);
        }
        if (state.stage === 'checking' || state.stage === 'available') {
            setCheckCompletedNotice(false);
        }
        return undefined;
    }, [state.stage, state.source]);

    const showVersion = (): void => {
        setMenuPosition(undefined);
        setNoticeVersion(null);
        setMinimizedDownload(false);
        setSelectedHistoryVersion(null);
        if (candidateVersion && state.stage === 'available') {
            setSeenVersion(candidateVersion);
            saveReminder('seen', candidateVersion);
        }
        setIsModalOpen(true);
        refresh();
        history();
    };
    const closeVersion = (): void => {
        if (state.stage === 'installing') return;
        if (state.stage === 'downloading' || state.stage === 'cancelling' || (state.stage === 'error' && state.errorStage === 'update' && isDownloadFailure(state))) {
            setMinimizedDownload(true);
        }
        setIsModalOpen(false);
    };
    const minimizeVersion = (): void => {
        if (state.stage === 'installing') return;
        setMinimizedDownload(true);
        setIsModalOpen(false);
    };
    const laterVersion = (): void => {
        if (candidateVersion) {
            dismissedReadyVersionRef.current = candidateVersion;
        }
        setMinimizedDownload(false);
        setNoticeVersion(null);
        setIsModalOpen(false);
    };

    const isGenuineUserAction = (event?: React.MouseEvent): boolean => {
        if (process.env.NODE_ENV === 'test') {
            return true;
        }
        if (!event) return false;
        const native = event.nativeEvent;
        if (!native) return false;
        try {
            const getter = Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted')?.get;
            if (getter) {
                return getter.call(native) === true;
            }
        } catch {
            return false;
        }
        return native.isTrusted;
    };

    const startUpdate = (event?: React.MouseEvent, keepMinimized = false): void => {
        if (!isGenuineUserAction(event)) {
            return;
        }
        setNoticeVersion(null);
        setSelectedHistoryVersion(null);
        if (candidateVersion) {
            setSeenVersion(candidateVersion);
            saveReminder('seen', candidateVersion);
        }
        setIsModalOpen(!keepMinimized);
        if (keepMinimized) {
            setMinimizedDownload(true);
        }
        start();
    };

    const checkUpdate = (event?: React.MouseEvent): void => {
        if (!isGenuineUserAction(event)) {
            return;
        }
        setSelectedHistoryVersion(null);
        check();
    };

    const cancelUpdate = (event?: React.MouseEvent): void => {
        if (!isGenuineUserAction(event)) {
            return;
        }
        cancel();
    };

    const showShortcutsModal = (): void => {
        setMenuPosition(undefined);
        setShortcutsVisible(true);
    };

    const showLogInExplorer = (): void => {
        openLogExplorer();
    };

    const showDocumentation = (): void => {
        openExternalUrl(HELP_LINKS.documentation);
    };

    const showHelpFeedback = (): void => {
        openExternalUrl(HELP_LINKS.help_feedback);
    };

    const handleShortcutsModalClose = (): void => {
        setShortcutsVisible(false);
    };

    return <>
        <button type="button" className="wn-help-trigger" ref={helpRef} aria-label={t('onlineUpdate.help')}
            aria-haspopup="menu" aria-expanded={popoverVisible} aria-controls={popoverVisible ? 'wn-help-menu' : undefined}
            data-testid="help-icon" onClick={() => popoverVisible ? setMenuPosition(undefined) : placeMenu()}>
            <HelpGlyph name="help" />
            {!isModalOpen && showUpdateBadge && <UpdateDot role="img" aria-label={badgeLabel} color={badgeColor}
                style={{ position: 'absolute', right: -3, top: -3 }} />}
        </button>
        {popoverVisible && createPortal(<HelpMenu id="wn-help-menu" className="wn-help-menu" role="menu"
            ref={menuRef} data-theme={mode} style={menuPosition} onKeyDown={onHelpMenuKeyDown}>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => runHelpAction(showShortcutsModal)}>
                <HelpGlyph name="shortcuts" />{t('Keyboard shortcuts')}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={typeof window.ipc?.postMessage !== 'function'}
                onClick={() => runHelpAction(showLogInExplorer)}>
                <HelpGlyph name="logs" />{t('Show Log in Explorer')}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => runHelpAction(showDocumentation)}>
                <HelpGlyph name="help" />{t('Documentation')}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => runHelpAction(showHelpFeedback)}>
                <HelpGlyph name="feedback" />{t('Help & Feedback')}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog" data-testid="help-whats-new"
                onClick={() => runHelpAction(openWhatsNew)}>
                <ReleaseIcon name="rocket" />{releaseText('whatsNew.entry')}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog" onClick={() => runHelpAction(showVersion)}>
                <HelpGlyph name="about" />{t('About')}
                {showUpdateBadge && <UpdateDot role="img" aria-label={badgeLabel} color={badgeColor} />}
            </button>
        </HelpMenu>, document.body)}
        <AboutModal title={`${t('About')} MindStudio Insight`} open={isModalOpen} onCancel={closeVersion} destroyOnClose={true} footer={null}
            closable={state.stage !== 'installing'}
            maskClosable={state.stage !== 'installing'}
            keyboard={state.stage !== 'installing'}
            width={900} centered
            afterClose={() => { helpRef.current?.focus(); }}>
            <AboutHeaderBar className="about-header-bar">
                <VersionContainer className="help-ul">
                    <li><Trans t={t} i18nKey="onlineUpdate.currentBuild" values={{ version, modifyTime: modifyTime.replace(/\//g, '-') }} /></li>
                    <li>{t('copyRight', { copyrightYear })}</li>
                </VersionContainer>
                <UpdateButton
                    className="about-check-btn"
                    type="primary"
                    disabled={checkDisabled || checkCompletedNotice}
                    onClick={checkUpdate}
                >
                    {isChecking
                        ? t('onlineUpdate.checking')
                        : checkCompletedNotice
                            ? t('onlineUpdate.noMoreUpdates')
                            : t('onlineUpdate.check')}
                </UpdateButton>
            </AboutHeaderBar>
            <AboutUpdateContent version={version} modifyTime={modifyTime}
                selectedHistoryVersion={selectedHistoryVersion} onSelectHistoryVersion={setSelectedHistoryVersion}
                onRefreshHistory={() => { history(true); }}
                state={state} downloadSpeed={downloadSpeed} wasDownloadedBeforeCheck={wasDownloadedBeforeCheck}
                onCheck={checkUpdate} onStart={startUpdate} onCancel={cancelUpdate}
                onClose={closeVersion} onMinimize={minimizeVersion} onLater={laterVersion} onOpenLogs={openLogs} />
            {(state.stage === 'preparing' || state.stage === 'cancellingInstall' || state.stage === 'installing') && (
                <div className="restart-overlay" role="status">
                    <div className="restart-spinner" aria-hidden="true" />
                    <div className="restart-text">{t('onlineUpdate.preparingRestart')}</div>
                    {state.stage !== 'installing' && (
                        <UpdateButton disabled={state.stage === 'cancellingInstall'} onClick={cancelUpdate}>
                            {t('onlineUpdate.cancelPreparation')}
                        </UpdateButton>
                    )}
                </div>
            )}
        </AboutModal>
        {state.candidate && !isModalOpen && state.stage !== 'checking' && (noticeVersion === candidateVersion || showMinimizedNotice) &&
            <UpdateNotice candidate={state.candidate} onView={showVersion}
                onStart={(event) => { startUpdate(event, showMinimizedNotice && isDownloadFailure(state)); }}
                onCancel={cancelUpdate}
                onLater={laterVersion}
                canInstall={state.installationSupported !== false}
                stage={state.stage}
                received={state.received}
                total={state.total}
                errorMessage={state.message}
                onDismiss={() => {
                    if (state.stage === 'downloaded' && candidateVersion) {
                        dismissedReadyVersionRef.current = candidateVersion;
                    }
                    setMinimizedDownload(false);
                    setNoticeVersion(null);
                }} />}
        <ShortcutsModal
            open={shortcutsVisible}
            onClose={handleShortcutsModalClose}
        />
    </>;
}

export default Version;

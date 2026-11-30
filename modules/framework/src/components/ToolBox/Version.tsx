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
import React, { useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import VersionInfo from '@/version_info.json';
import { Trans, useTranslation } from 'react-i18next';
import { HelpIcon } from '@insight/lib/icon';
import styled from '@emotion/styled';
import { Popover } from '@insight/lib/components';
import { ShortcutsModal } from '@/components/KbdShortcuts';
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
import {
    GoldOutlined,
    FileTextOutlined,
    QuestionCircleOutlined,
    EditOutlined,
    InfoCircleOutlined,
} from '@ant-design/icons';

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
        max-height: min(920px, calc(100vh - 160px));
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

const VersionContainer = styled.ul`
    flex: none;
    padding: 16px 0;
    margin: 0;
    list-style: none;
    border-bottom: 1px solid ${(p): string => p.theme.mode === 'dark' ? p.theme.borderColor : '#e8e8e8'};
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

const PopoverItem = styled.button`
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 4px 16px;
    border: 0;
    background: transparent;
    color: ${(p): string => p.theme.textColorPrimary};
    font: inherit;
    text-align: left;
    cursor: pointer;

    .anticon {
        color: ${(p): string => p.theme.textColorTertiary};
    }

    &:hover {
        color: #ffffff;
        background: ${(p): string => p.theme.primaryColorHover};
        .anticon {
            color: #ffffff;
        }
    }
    &:focus-visible { outline: 2px solid ${(p): string => p.theme.primaryColor}; outline-offset: -2px; }
`;

const HelpTrigger = styled.button`
    position: relative;
    display: inline-flex;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    &:focus-visible { outline: 2px solid ${(p): string => p.theme.primaryColor}; outline-offset: 4px; }
`;

const UpdateDot = styled.span<{ color?: string }>`
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${(p): string => p.color ?? '#e34f47'};
    flex-shrink: 0;
    margin-left: auto;
`;

// 版本信息
function Version(): JSX.Element {
    const { t } = useTranslation('framework');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [popoverVisible, setPopoverVisible] = useState(false);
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
    const prevStageRef = useRef<string>('');
    const dismissedReadyVersionRef = useRef<string | null>(null);
    const candidateVersion = state.candidate?.version ?? null;
    const unread = candidateVersion !== null && seenVersion !== candidateVersion;
    const isDownloading = state.stage === 'downloading' || state.stage === 'cancelling';
    const isDownloaded = state.stage === 'downloaded';
    const showMinimizedNotice = minimizedDownload && (isDownloading || isDownloadFailure(state));
    const showUpdateBadge = unread || isDownloading || isDownloaded;
    const badgeColor = isDownloaded ? '#2DB47C' : isDownloading ? '#0077FF' : '#FF4B7B';
    const badgeLabel = isDownloaded
        ? t('onlineUpdate.readyTitle', { version: candidateVersion ?? '' })
        : isDownloading
            ? t('onlineUpdate.downloading')
            : t('onlineUpdate.pending');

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
        setPopoverVisible(false);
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
        if (state.history?.stage !== 'ready') {
            history();
        }
    };

    const cancelUpdate = (event?: React.MouseEvent): void => {
        if (!isGenuineUserAction(event)) {
            return;
        }
        cancel();
    };

    const showShortcutsModal = (): void => {
        setPopoverVisible(false);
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

    const HelpPopoverContent = (): JSX.Element => {
        return <div role="menu" onKeyDown={(event) => {
            if (event.key === 'Escape') {
                setPopoverVisible(false);
                helpRef.current?.focus();
            }
        }}>
            <PopoverItem type="button" role="menuitem" className="mi-popover-item" onClick={showShortcutsModal}>
                <GoldOutlined />
                {t('Keyboard shortcuts')}
            </PopoverItem>
            <PopoverItem type="button" role="menuitem" className="mi-popover-item" onClick={showLogInExplorer}>
                <FileTextOutlined />
                {t('Show Log in Explorer')}
            </PopoverItem>
            <PopoverItem type="button" role="menuitem" className="mi-popover-item" onClick={showDocumentation}>
                <QuestionCircleOutlined />
                {t('Documentation')}
            </PopoverItem>
            <PopoverItem type="button" role="menuitem" className="mi-popover-item" onClick={showHelpFeedback}>
                <EditOutlined />
                {t('Help & Feedback')}
            </PopoverItem>
            <PopoverItem type="button" role="menuitem" className="mi-popover-item" onClick={showVersion}>
                <InfoCircleOutlined />
                {t('About')}
                {showUpdateBadge && <UpdateDot role="img" aria-label={badgeLabel} color={badgeColor} />}
            </PopoverItem>
        </div>;
    };

    return <>
        <Popover
            content={HelpPopoverContent}
            placement="bottomRight"
            arrowPointAtCenter
            open={popoverVisible}
            trigger="click"
            onOpenChange={setPopoverVisible}
            getPopupContainer={(): HTMLElement => document.body}
        >
            <HelpTrigger ref={helpRef} type="button" aria-label={t('onlineUpdate.help')}
                aria-haspopup="menu" aria-expanded={popoverVisible}>
                <HelpIcon color="currentColor" className="size-20" data-testid="help-icon"/>
                {!isModalOpen && showUpdateBadge && <UpdateDot role="img" aria-label={badgeLabel} color={badgeColor}
                    style={{ position: 'absolute', right: -3, top: -3 }} />}
            </HelpTrigger>
        </Popover>
        <AboutModal title={`${t('About')} MindStudio Insight`} open={isModalOpen} onCancel={closeVersion} destroyOnClose={true} footer={null}
            closable={state.stage !== 'installing'}
            maskClosable={state.stage !== 'installing'}
            keyboard={state.stage !== 'installing'}
            width={900} centered
            afterClose={() => { helpRef.current?.focus(); }}>
            <VersionContainer className="help-ul">
                <li><Trans t={t} i18nKey="onlineUpdate.currentBuild" values={{ version, modifyTime: modifyTime.replace(/\//g, '-') }} /></li>
                <li>{t('copyRight', { copyrightYear })}</li>
            </VersionContainer>
            <AboutUpdateContent version={version} modifyTime={modifyTime}
                selectedHistoryVersion={selectedHistoryVersion} onSelectHistoryVersion={setSelectedHistoryVersion}
                checkCompletedNotice={checkCompletedNotice}
                onRefreshHistory={() => { history(true); }}
                state={state} downloadSpeed={downloadSpeed}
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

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
import React, { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '@emotion/react';
import { observer } from 'mobx-react';
import { Resizer } from '@insight/lib';
import { ACP_MESSAGE_CHANNEL, isCitationUrl } from '@insight/lib/FrontendAgentCommand';
import { parseAgentReportReference, REPORT_OPEN, REPORT_OPENED, type AgentReportReference } from '@insight/lib/AgentReport';
import {
    frameWindowMessageOrigin,
    getWindowMessageRouter,
    recordWindowMessageDebug,
    isWindowMessageChannel,
    matchesWindowMessageOrigin,
    withWindowMessageChannel,
} from '@insight/lib/WindowMessageRouter';

import type { ModuleConfig } from '@/moduleConfig';
import type { Session } from '@/entity/session';
import { agentPageUrl } from './agentPageUrl';
import type { SelectionHub } from '@/agent/SelectionHub';
import { frontendAgentCommandController } from '@/agent/frontendAgentCommandController';
import { currentAgentProject, projectForPrompt } from '@/agent/projectGuard';

export const ACP_SESSION_MIN_WIDTH = 380;
const ACP_SESSION_DEFAULT_WIDTH = 480;
export const ACP_SESSION_GAP = 16;

const openAgentLink = (url: unknown, kind: unknown): boolean => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || typeof window.ipc?.postMessage !== 'function') return false;
    if (kind !== 'web' && !(kind === 'citation' && isCitationUrl(url))) return false;
    try {
        const parsed = new URL(url);
        if (parsed.username || parsed.password) return false;
        window.ipc.postMessage(`openUrl|${parsed.href}`);
        return true;
    } catch {
        return false;
    }
};

interface WebAgentSessionPanelProps {
    selectionHub?: Pick<SelectionHub, 'attachBot'>;
    activeModule: string;
    availableModules: ModuleConfig[];
    moduleFrameMinWidth: number;
    onRequestClose: () => void;
    onOpenReport: (report: AgentReportReference) => void;
    reportSourceId: string | null;
    session: Session;
    show: boolean;
    tabBodyRef: RefObject<HTMLDivElement>;
}

export const WebAgentSessionPanel = observer(({
    selectionHub, activeModule, availableModules, moduleFrameMinWidth, onRequestClose, onOpenReport, reportSourceId, session, show, tabBodyRef,
}: WebAgentSessionPanelProps): JSX.Element => {
    const theme = useTheme();
    const [sessionPanelWidth, setSessionPanelWidth] = useState(ACP_SESSION_DEFAULT_WIDTH);
    const acpSessionFrameRef = useRef<HTMLIFrameElement>(null);
    const acpSessionReadyRef = useRef(false);

    const acpSessionSrc = useMemo(() => agentPageUrl(), []);
    const acpSessionOrigin = useMemo(() => frameWindowMessageOrigin(acpSessionSrc), [acpSessionSrc]);

    const resizeSessionPanel = (moveWidthLength: number): void => {
        const bodyWidth = tabBodyRef.current?.clientWidth ?? window.innerWidth;
        const maxWidth = Math.max(ACP_SESSION_MIN_WIDTH, bodyWidth - moduleFrameMinWidth - ACP_SESSION_GAP);
        setSessionPanelWidth((current) => {
            const nextWidth = Math.min(current, maxWidth) - moveWidthLength;
            return Math.min(maxWidth, Math.max(ACP_SESSION_MIN_WIDTH, nextWidth));
        });
    };

    const { name: profileId, path: projectPath } = currentAgentProject(session);
    const sendAcpSessionContext = useCallback((): void => {
        const targetWindow = acpSessionFrameRef.current?.contentWindow;
        if (!targetWindow) return;
        const contextMessage = withWindowMessageChannel(ACP_MESSAGE_CHANNEL, {
            event: 'insightWebAgent/context',
            body: {
                profileId,
                projectPath,
                activeModule,
            },
        });
        recordWindowMessageDebug({
            direction: 'outbound',
            data: contextMessage,
            origin: window.location.origin,
            target: 'AcpSession',
        });
        targetWindow.postMessage(contextMessage, acpSessionOrigin);
    }, [profileId, projectPath, activeModule, acpSessionOrigin]);

    useEffect(() => {
        const frame = acpSessionFrameRef.current;
        if (!frame) return;
        const detachCommands = frontendAgentCommandController.attachAgentFrame(frame);
        const detachSelections = selectionHub?.attachBot(frame);
        return () => { detachSelections?.(); detachCommands?.(); };
    }, [acpSessionOrigin, selectionHub]);

    useEffect(() => frontendAgentCommandController.setFrameworkObservationProvider(() => ({
        activeModule,
        reportSourceId,
        availableModules: availableModules.map(module => module.name),
        scene: session.scene,
        loading: session.loading,
        selectedProjectName: session.activeDataSource.projectName,
        hasSelectedFile: Boolean(session.activeDataSource.selectedFilePath),
        selectedFileType: session.activeDataSource.selectedFileType,
        clusterPageInfo: {
            selectedClusterPath: session.clusterPageInfo.selectedClusterPath,
            clusterCount: session.clusterPageInfo.clusterList.length,
        },
        timelinePageInfo: {
            unitCount: session.timelinePageInfo.unitCount,
        },
    })), [activeModule, availableModules, reportSourceId, session]);

    useEffect(() => {
        const handleAgentEvent = (event: MessageEvent): void => {
            if (event.source !== acpSessionFrameRef.current?.contentWindow || !matchesWindowMessageOrigin(event.origin, acpSessionOrigin)) return;
            const eventName = (event.data as { event?: string })?.event;
            if (eventName === 'insightWebAgent/getProject') {
                const port = event.ports[0];
                if (!port) return;
                const project = projectForPrompt(session);
                port.postMessage(project && { ...project, sourceId: reportSourceId });
                port.close();
            } else if (eventName === 'insightWebAgent/ready') {
                acpSessionReadyRef.current = true;
                sendAcpSessionContext();
            } else if (eventName === 'insightWebAgent/close') {
                onRequestClose();
            } else if (eventName === 'insightWebAgent/openLink') {
                const accepted = openAgentLink(event.data?.body?.url, event.data?.body?.kind);
                const port = event.ports[0];
                port?.postMessage(accepted);
                port?.close();
            } else if (eventName === REPORT_OPEN) {
                const report = parseAgentReportReference(event.data?.body?.report);
                const requestId = event.data?.requestId;
                if (!report || typeof requestId !== 'string' || requestId.length > 100) return;
                onOpenReport(report);
                acpSessionFrameRef.current?.contentWindow?.postMessage(withWindowMessageChannel(ACP_MESSAGE_CHANNEL, {
                    event: REPORT_OPENED, requestId,
                }), acpSessionOrigin);
            }
        };
        return getWindowMessageRouter().subscribe(handleAgentEvent, isWindowMessageChannel(ACP_MESSAGE_CHANNEL));
    }, [acpSessionOrigin, onRequestClose, onOpenReport, reportSourceId, sendAcpSessionContext, session]);

    useEffect(() => {
        if (acpSessionReadyRef.current) sendAcpSessionContext();
    }, [sendAcpSessionContext]);

    return <div className="acp-session-wrapper" style={{
        display: show ? 'block' : 'none',
        width: sessionPanelWidth,
    }}>
        <Resizer
            className="acp-session-resizer"
            callback={resizeSessionPanel}
            style={{
                left: -ACP_SESSION_GAP / 2,
                top: '50%',
                width: 3,
                height: 48,
                zIndex: 2,
                borderRadius: 2,
                background: theme.scrollbarColor,
                cursor: 'col-resize',
                transform: 'translate(-50%, -50%)',
            }}
        />
        <iframe
            ref={acpSessionFrameRef}
            className="acp-session-panel"
            id="AcpSession"
            name="AcpSession"
            src={acpSessionSrc}
            title="ACP Session"
        />
    </div>;
});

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
import styled from '@emotion/styled';
import { Image } from 'antd';
import type { TFunction } from 'i18next';
import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatMessage, ConversationNotice, MessageContentBlock, PermissionDecision, ToolCallItem } from '../types';
import { isReportTool } from '../artifacts';
import { HistorySelections } from './SelectionChips';
import { GuideLabel } from './GuideLabel';
import { getUserPromptText } from '../userPromptText';
import { ReportCard } from './ReportWorkspace';
import arrowDownIcon from '../icons/arrow-down.svg';
import { CommandChip, findLeadingCompletion, type CompletionItem } from './CommandChip';
import { ActionReference, LegacyAction } from './SessionActions';
import { ConfirmationActions, ConfirmationCard } from './messageActions';
import { parseActionMarkup } from './actionMarkup';
import { MarkdownRenderer } from './markdown/MarkdownRenderer';
import { CitationContext, citationView } from './markdown/Citations';
import './messageImagePreview.css';

const Container = styled.div`
    display: flex;
    flex-direction: column;
    gap: 14px;

    .message-turn {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 14px;
    }

    .empty {
        margin: auto;
        max-width: 260px;
        color: ${(props): string => props.theme.textColorSecondary};
        line-height: 1.5;
        text-align: center;
    }


    .message {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        border-radius: ${(props): string => props.theme.borderRadiusBase};
        padding: 12px 14px;
        line-height: 1.55;
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .user-prompt-sticky {
        position: sticky;
        top: 0;
        z-index: 4;
        min-width: 0;
        background: ${(props): string => props.theme.bgColor};
    }

    .user-prompt-fade {
        visibility: hidden;
        position: absolute;
        top: 100%;
        right: 0;
        left: 0;
        height: 46px;
        background: linear-gradient(180deg, ${(props): string => props.theme.bgColor} -1.275%, transparent 148.726%);
        pointer-events: none;
    }

    .user-prompt-sticky.stuck .user-prompt-fade {
        visibility: visible;
    }

    .message.user {
        position: relative;
        z-index: 1;
        display: grid;
        grid-template-columns: 24px minmax(0, 1fr);
        align-items: start;
        gap: 8px;
        overflow: hidden;
        border: 0;
        border-radius: 16px 0 16px 16px;
        padding: 12px 16px;
        background: ${(props): string => props.theme.agentUserMessageBackgroundColor};
    }

    .message.user:not(.overflowing) {
        grid-template-columns: minmax(0, 1fr);
    }

    .user-prompt-toggle {
        width: 24px;
        height: 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        cursor: pointer;
    }

    .user-prompt-toggle:disabled {
        cursor: default;
    }

    .user-prompt-chevron {
        width: 16px;
        height: 16px;
        background: currentColor;
        -webkit-mask: url(${arrowDownIcon}) center / contain no-repeat;
        mask: url(${arrowDownIcon}) center / contain no-repeat;
        transform: rotate(-90deg);
        transition: transform 0.18s ease;
    }

    .message.user.expanded .user-prompt-chevron {
        transform: rotate(0deg);
    }

    .user-prompt-shell {
        position: relative;
        min-width: 0;
    }

    .user-prompt-content {
        max-height: 65px;
        overflow: hidden;
        font-size: 14px;
        line-height: 1.55;
        transition: max-height 0.2s ease;
    }

    .user-prompt-text {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }

    .user-prompt-text .command-chip {
        margin-inline-end: 4px;
    }

    .message.user.expanded .user-prompt-content {
        max-height: 300px;
        overflow-y: auto;
        scrollbar-gutter: stable;
    }

    .message.user.overflowing:not(.expanded) .user-prompt-shell::after {
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        height: 28px;
        pointer-events: none;
        background: linear-gradient(
            to bottom,
            transparent,
            ${(props): string => props.theme.agentUserMessageBackgroundColor}
        );
        content: "";
    }

    .message.assistant {
        border: 0;
        padding: 0;
        background: transparent;
    }

    .thinking-summary,
    .thinking-timeline {
        min-width: 0;
        max-width: 100%;
        margin-bottom: 10px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        overflow-wrap: anywhere;
    }

    .message.assistant > .thinking-timeline:last-child {
        margin-bottom: 0;
    }

    .message.assistant > .rich-text:first-child > :first-child,
    .message.assistant > :is(.thinking-timeline, .thinking-summary) + .rich-text > :first-child {
        margin-top: 0;
    }

    .thinking-summary {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .thinking-timeline > summary {
        width: fit-content;
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        list-style: none;
        user-select: none;
    }

    .thinking-sparkle {
        display: inline-flex;
        align-items: center;
        flex: 0 0 auto;
    }

    .thinking-sparkle::before {
        width: 8px;
        height: 8px;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: rgba(75, 112, 247, 1);
        content: "";
        animation: pulse 1s ease-in-out infinite;
    }

    .thinking-timeline > summary::-webkit-details-marker {
        display: none;
    }

    .thinking-chevron,
    .timeline-tool-chevron {
        width: 16px;
        height: 16px;
        flex: 0 0 auto;
        background: currentColor;
        -webkit-mask: url(${arrowDownIcon}) center / contain no-repeat;
        mask: url(${arrowDownIcon}) center / contain no-repeat;
        transform: rotate(-90deg);
        transition: transform 0.18s ease;
    }

    .timeline-tool-chevron {
        width: 12px;
        height: 12px;
        margin-top: 3px;
    }

    .thinking-timeline[open] > summary .thinking-chevron,
    .timeline-tool-details[open] > summary .timeline-tool-chevron {
        transform: rotate(0deg);
    }

    .thinking-summary-label,
    .timeline-title {
        color: ${(props): string => props.theme.textColorPrimary};
        font-weight: 500;
    }

    .thinking-summary-duration,
    .timeline-duration {
        color: ${(props): string => props.theme.textColorSecondary};
        white-space: nowrap;
    }

    .thinking-timeline[open] > .timeline-list {
        margin-top: 14px;
    }

    .timeline-list {
        position: relative;
        display: grid;
        gap: 0;
        padding-left: 30px;
    }

    .timeline-item {
        position: relative;
        min-width: 0;
        padding: 0 0 20px;
    }

    .timeline-item:last-child {
        padding-bottom: 0;
    }

    .timeline-item:not(:last-child)::before {
        position: absolute;
        top: calc((1.5em + 8px) / 2 + 3px);
        bottom: calc((8px - 1.5em) / 2 + 3px);
        left: -23px;
        width: 1px;
        background: ${(props): string => props.theme.borderColor};
        content: "";
    }

    .timeline-marker {
        position: absolute;
        z-index: 1;
        top: calc((1.5em - 8px) / 2);
        left: -27px;
        width: 8px;
        height: 8px;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: rgba(191, 191, 191, 1);
    }

    .timeline-item.failed .timeline-marker {
        background: ${(props): string => props.theme.dangerColor};
    }

    .timeline-list.processing > .timeline-item:last-child > .timeline-marker {
        background: ${(props): string => props.theme.primaryColor};
        animation: pulse 1.6s ease-in-out infinite;
    }

    @media (prefers-reduced-motion: reduce) {
        .timeline-list.processing > .timeline-item:last-child > .timeline-marker {
            animation: none;
        }
    }

    .timeline-heading {
        min-width: 0;
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 0 12px;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
        line-height: 1.5;
    }

    .timeline-body {
        margin-top: 6px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        line-height: 1.7;
    }

    .timeline-body.rich-text {
        display: grid;
        gap: 6px;
    }

    .thinking-content {
        color: rgba(119, 119, 119, 1);
        font-size: 14px;
        font-weight: 400;
    }

    .thinking-content :where(strong, b) {
        font-weight: 400;
    }

    .timeline-item.thinking .timeline-title {
        color: rgba(119, 119, 119, 1);
        font-size: 14px;
        font-weight: 400;
    }

    .timeline-item.tool .timeline-title {
        min-width: 0;
        font-weight: 400;
        overflow-wrap: anywhere;
    }

    .timeline-item.tool .timeline-duration {
        font-size: 12px;
        line-height: 21px;
    }

    .timeline-tool-details {
        margin-top: 2px;
    }

    .timeline-tool-details > summary {
        width: fit-content;
        max-width: 100%;
        display: flex;
        align-items: flex-start;
        gap: 4px;
        cursor: pointer;
        list-style: none;
        user-select: none;
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .timeline-tool-details > summary::-webkit-details-marker {
        display: none;
    }

    .timeline-tool-details > summary:hover,
    .timeline-tool-details > summary:hover .timeline-tool-target {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .timeline-tool-target {
        min-width: 0;
        margin-top: 2px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
        line-height: 18px;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
    }

    .timeline-tool-details > summary .timeline-tool-target {
        margin-top: 0;
    }

    .timeline-tool-sections {
        display: grid;
        gap: 8px;
        margin: 6px 0 0 16px;
    }

    .timeline-answer .timeline-title,
    .timeline-item.analyzing .timeline-title {
        font-weight: 400;
    }

    .model-retry-alert {
        margin-top: 10px;
        border: 1px solid ${(props): string => props.theme.warningColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 8px 12px;
        background: ${(props): string => props.theme.warningColorLight5};
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 12px;
        line-height: 1.5;
    }

    .rich-text {
        min-width: 0;
        max-width: 100%;
        display: grid;
        gap: 8px;
        color: inherit;
        overflow-wrap: anywhere;
    }

    .rich-text :where(p, ul, ol, li, h1, h2, h3, h4, h5, h6, blockquote, table, th, td, code, pre) {
        color: inherit;
    }

    .rich-text a {
        color: inherit;
    }

    .rich-text.muted {
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .rich-text p,
    .rich-text ul,
    .rich-text ol,
    .rich-text li,
    .rich-text pre,
    .rich-text h3,
    .rich-text h4,
    .rich-text h5 {
        min-width: 0;
        max-width: 100%;
        margin: 0;
        overflow-wrap: anywhere;
    }

    /* Keep headings readable inside the narrow chat panel: the browser defaults make
       h1 twice the body size while h5/h6 shrink below it. Grid gap (8px) does not
       collapse with margins, so the heading margins below add up to 20/16/12px above. */
    .rich-text :where(h1, h2, h3, h4, h5, h6) {
        margin: 0;
        font-weight: 600;
        line-height: 1.4;
    }

    .rich-text h1 {
        margin-top: 12px;
        font-size: 18px;
    }

    .rich-text h2 {
        margin-top: 8px;
        font-size: 16px;
    }

    .rich-text h3 {
        margin-top: 4px;
        font-size: 14px;
        font-weight: 700;
    }

    .rich-text :is(h4, h5, h6) {
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        font-weight: 500;
    }

    .rich-text ul {
        padding-left: 18px;
    }

    .rich-text pre {
        max-width: 100%;
        overflow-x: auto;
        overflow-y: hidden;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 10px;
        background: ${(props): string => props.theme.bgColorDark};
    }

    .rich-text table {
        display: block;
        max-width: 100%;
        overflow-x: auto;
        overflow-y: hidden;
        border-collapse: collapse;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
    }

    .rich-text th,
    .rich-text td {
        padding: 6px 10px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        text-align: left;
        vertical-align: top;
    }

    .rich-text th {
        background: ${(props): string => props.theme.bgColorDark};
        font-weight: 700;
    }

    .rich-text code {
        overflow-wrap: anywhere;
        white-space: normal;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 2px 8px;
        background: ${(props): string => props.theme.bgColorLight};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 0.92em;
    }

    .rich-text pre code {
        overflow-wrap: normal;
        white-space: pre;
        border: 0;
        padding: 0;
        background: transparent;
    }

    .action-literal {
        max-width: 100%;
        margin: 0;
        overflow-x: auto;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 8px;
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.textColorPrimary};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
        white-space: pre-wrap;
    }

    .tool-calls {
        display: grid;
        gap: 6px;
        margin: 8px 0;
    }

    .tool-call {
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        background: ${(props): string => props.theme.bgColorLight};
        font-size: 12px;
    }

    .tool-call summary {
        display: grid;
        min-width: 0;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: center;
        gap: 6px 8px;
        cursor: pointer;
        padding: 7px 9px;
        list-style: none;
    }

    .tool-call summary::-webkit-details-marker {
        display: none;
    }

    .tool-status {
        width: 8px;
        height: 8px;
        flex: 0 0 auto;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: ${(props): string => props.theme.textColorSecondary};
    }

    .tool-call.in_progress .tool-status {
        background: ${(props): string => props.theme.primaryColor};
        animation: pulse 1s ease-in-out infinite;
    }

    .tool-call.completed .tool-status {
        background: ${(props): string => props.theme.successColor};
    }

    .tool-call.failed .tool-status {
        background: ${(props): string => props.theme.dangerColor};
    }

    .tool-summary {
        min-width: 0;
        display: grid;
        gap: 2px;
    }

    .tool-name {
        min-width: 0;
        font-weight: 400;
        overflow-wrap: anywhere;
    }

    .tool-target {
        min-width: 0;
        color: ${(props): string => props.theme.textColorSecondary};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
        word-break: break-word;
    }

    .tool-details {
        display: grid;
        gap: 8px;
        padding: 0 9px 9px 25px;
    }

    .tool-section {
        min-width: 0;
    }

    .tool-label {
        margin-bottom: 3px;
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .tool-value {
        max-height: 180px;
        margin: 0;
        overflow: auto;
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 7px;
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.textColorPrimary};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 11px;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
        word-break: break-word;
    }

    .permission-title {
        font-size: 16px;
        font-weight: 700;
    }

    .permission-path {
        overflow-wrap: anywhere;
        border: 1px solid ${(props): string => props.theme.borderColorLight};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 8px;
        background: ${(props): string => props.theme.bgColorDark};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
    }

    .permission-state,
    .permission-error {
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
    }

    .permission-error {
        color: ${(props): string => props.theme.dangerColor};
    }

    .attachments {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 8px;
    }

    .attachment {
        min-width: 0;
        max-width: 100%;
        display: grid;
        gap: 6px;
        padding: 8px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        background: ${(props): string => props.theme.bgColor};
    }

    .attachment img {
        width: 72px;
        height: 72px;
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        max-width: 100%;
        object-fit: contain;
        cursor: zoom-in;
    }

    .attachment .ant-image:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: 2px;
    }

    @keyframes pulse {
        0%, 100% {
            opacity: 0.35;
            transform: scale(0.82);
        }

        50% {
            opacity: 1;
            transform: scale(1);
        }
    }
`;

interface MessageListProps {
    completions?: CompletionItem[];
    messages: ChatMessage[];
    notices?: ConversationNotice[];
    pendingPrompt: boolean;
    onResumeWorkspace?: () => Promise<void>;
    onPermissionDecision: (sessionId: string, requestId: string, decision: PermissionDecision) => Promise<void>;
}

const EMPTY_NOTICES: ConversationNotice[] = [];

const MessageListInner = ({ completions, messages, notices = EMPTY_NOTICES, pendingPrompt, onPermissionDecision, onResumeWorkspace }: MessageListProps): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const now = useToolClock(pendingPrompt);
    const [dismissedPause, setDismissedPause] = useState<string>();
    const lastMessage = messages.findLast((message) => !message.permission);
    if (!messages.length) {
        return <Container>
            <div className="empty">{t('noLocalMessages')}</div>
            {notices.map((notice) => <ModelSwitchNotice key={notice.id} notice={notice} />)}
        </Container>;
    }

    const messageIds = new Set(messages.map((message) => message.id));
    const leadingNotices = notices.filter((notice) => !notice.afterMessageId);
    const trailingNotices = notices.filter((notice) => Boolean(notice.afterMessageId) && !messageIds.has(notice.afterMessageId as string));

    return (
        <Container>
            {leadingNotices.map((notice) => <ModelSwitchNotice key={notice.id} notice={notice} />)}
            {groupMessagesIntoTurns(messages, notices).map((turn) => (
                <section className="message-turn" key={turn[0].message.id}>
                    {turn.map(({ message, index }) => {
                        const attachedNotices = notices.filter((notice) => notice.afterMessageId === message.id).map((notice) => (
                            <ModelSwitchNotice key={notice.id} notice={notice} />
                        ));
                        if (isHiddenPermissionMessage(message)) {
                            return attachedNotices.length ? <Fragment key={message.id}>{attachedNotices}</Fragment> : null;
                        }
                        if (message.role === 'user') {
                            return (
                                <Fragment key={message.id}>
                                    <UserPromptCard message={message} completions={completions} />
                                    {pendingPrompt && message === lastMessage && <div className="thinking-summary" role="status">
                                        <ThinkingSparkle />
                                        <span>{t('preparingReply')}</span>
                                    </div>}
                                    {attachedNotices}
                                </Fragment>
                            );
                        }
                        return (
                            <Fragment key={message.id}>
                            <article className={`message ${message.role}`}>
                                <AssistantContent
                                    index={index}
                                    message={message}
                                    messages={messages}
                                    now={now}
                                    pendingPrompt={pendingPrompt}
                                />
                                {message === lastMessage && message.completionStatus === 'workspace_interference' &&
                                    !pendingPrompt && dismissedPause !== message.id && onResumeWorkspace &&
                                    <ConfirmationActions>
                                        <button type="button" onClick={() => setDismissedPause(message.id)}>{t('dismissWorkspacePause')}</button>
                                        <button type="button" className="primary" onClick={onResumeWorkspace}>{t('resumeWorkspaceAnalysis')}</button>
                                    </ConfirmationActions>}
                                {message.permission
                                    ? <PermissionCard message={message} onDecision={onPermissionDecision} />
                                    : null}
                                {message.activity === 'compacting'
                                    ? <div className="model-retry-alert" role="status">{t('compactingContext')}</div>
                                    : null}
                                {typeof message.activity === 'object' && message.activity.type === 'model_retry'
                                    ? <div className="model-retry-alert" role="status">
                                        {message.activity.retryAt !== undefined && now >= message.activity.retryAt
                                            ? t('modelRetryConnecting', { attempt: message.activity.attempt, maxAttempts: message.activity.maxAttempts })
                                            : t('modelRetrying', {
                                                seconds: Math.max(0, Math.ceil(((message.activity.retryAt ?? (now + (message.activity.retryAfterSeconds ?? 0) * 1000)) - now) / 1000)),
                                                attempt: message.activity.attempt,
                                                maxAttempts: message.activity.maxAttempts,
                                            })}
                                    </div>
                                    : null}
                            </article>
                            {attachedNotices}
                            </Fragment>
                        );
                    })}
                </section>
            ))}
            {trailingNotices.map((notice) => <ModelSwitchNotice key={notice.id} notice={notice} />)}
        </Container>
    );
};

// Typing updates the composer draft in ChatStateProvider; keep the (potentially large)
// message list memoized so keystrokes do not re-render every Markdown block.
export const MessageList = memo(MessageListInner);

const ModelSwitchNoticeShell = styled.div`
    width: 100%;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(16px, 1fr) auto minmax(16px, 1fr);
    align-items: center;
    gap: 12px;
    padding: 8px 0;
    color: ${(props): string => props.theme.textColorSecondary};
    font-size: 12px;
    line-height: 18px;

    .model-switch-wave {
        height: 6px;
        background: currentColor;
        opacity: 0.4;
        -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='6' viewBox='0 0 12 6'%3E%3Cpath fill='none' stroke='black' stroke-width='1' d='M0 3 Q 3 0 6 3 T 12 3'/%3E%3C/svg%3E") center / 12px 6px repeat-x;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='6' viewBox='0 0 12 6'%3E%3Cpath fill='none' stroke='black' stroke-width='1' d='M0 3 Q 3 0 6 3 T 12 3'/%3E%3C/svg%3E") center / 12px 6px repeat-x;
    }
`;

export const ModelSwitchNotice = ({ notice }: { notice: ConversationNotice }): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    return (
        <ModelSwitchNoticeShell className="model-switch-notice" role="status">
            <span aria-hidden="true" className="model-switch-wave" />
            <span>{t('modelSwitched', { model: notice.model })}</span>
            <span aria-hidden="true" className="model-switch-wave" />
        </ModelSwitchNoticeShell>
    );
};

// ACP agents can interleave progress text with reasoning and tools in one replay message.
const processEnd = (content: MessageContentBlock[]): number => content.reduce((end, block, index) =>
    block.type === 'thinking' || block.type === 'tool' ? index + 1 : end, 0);

const isMergeableHistory = (message: ChatMessage): boolean => message.role === 'assistant' &&
    !message.permission && !message.activity && !message.pending && !message.completionStatus &&
    message.startedAt === undefined && message.durationMs === undefined && message.completedAt === undefined &&
    !message.actionSourceId && !message.citations && message.content.every(block => block.type !== 'image');

type MessageTurn = Array<{ message: ChatMessage; index: number }>;

const groupMessagesIntoTurns = (messages: ChatMessage[], notices: ConversationNotice[]): MessageTurn[] => {
    const boundaries = new Set(notices.map(notice => notice.afterMessageId));
    let process: ChatMessage | undefined;
    return messages.reduce<MessageTurn[]>((turns, message, index) => {
        if (message.role === 'user' || !turns.length) turns.push([]);
        const end = isMergeableHistory(message) && !boundaries.has(message.id) ? processEnd(message.content) : 0;
        if (end > 0) {
            if (process) {
                process.content.push(...message.content);
            } else {
                process = { ...message, content: [...message.content] };
                turns[turns.length - 1].push({ message: process, index });
            }
            if (end < message.content.length) process = undefined;
            return turns;
        }
        process = undefined;
        turns[turns.length - 1].push({ message, index });
        return turns;
    }, []);
};

const COLLAPSED_PROMPT_HEIGHT = 65;

const UserPromptCard = ({ message, completions }: { message: ChatMessage; completions?: CompletionItem[] }): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const stickyRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const [stuck, setStuck] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [overflowing, setOverflowing] = useState(false);
    const [previewVisible, setPreviewVisible] = useState(false);
    const text = getUserPromptText(message.content);
    const completion = findLeadingCompletion(text, completions);
    const imageBlocks = message.content.filter((block) => block.type === 'image');

    useEffect(() => {
        if (!previewVisible) return undefined;
        // The preview toolbar is a separate portal and can move focus outside the dialog.
        const closeOnEscape = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setPreviewVisible(false);
        };
        window.addEventListener('keydown', closeOnEscape);
        return () => window.removeEventListener('keydown', closeOnEscape);
    }, [previewVisible]);

    useEffect(() => {
        const sticky = stickyRef.current;
        const turn = sticky?.closest('.message-turn');
        const scroller = sticky?.closest('.messages');
        if (!sticky || !turn || !scroller) return undefined;
        const measure = (): void => {
            const top = scroller.getBoundingClientRect().top + scroller.clientTop;
            setStuck(turn.getBoundingClientRect().top < top - 0.5 && sticky.getBoundingClientRect().bottom > top);
        };
        measure();
        scroller.addEventListener('scroll', measure, { passive: true });
        window.addEventListener('resize', measure);
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(turn);
        observer?.observe(scroller);
        return () => {
            scroller.removeEventListener('scroll', measure);
            window.removeEventListener('resize', measure);
            observer?.disconnect();
        };
    }, []);

    useEffect(() => {
        const content = contentRef.current;
        if (!content) return undefined;
        const measure = (): void => setOverflowing(content.scrollHeight > COLLAPSED_PROMPT_HEIGHT + 1);
        measure();
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(content);
        window.addEventListener('resize', measure);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', measure);
        };
    }, [message.content, completion]);

    const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
        if (!expanded) return;
        const content = event.currentTarget;
        const canScrollUp = event.deltaY < 0 && content.scrollTop > 0;
        const canScrollDown = event.deltaY > 0 && content.scrollTop + content.clientHeight < content.scrollHeight - 1;
        if (canScrollUp || canScrollDown) event.stopPropagation();
    };

    const toggleExpanded = (): void => {
        if (expanded && contentRef.current) contentRef.current.scrollTop = 0;
        setExpanded((current) => !current);
    };

    const className = `message user${overflowing ? ' overflowing' : ''}${expanded ? ' expanded' : ''}`;
    return (
        <div className={`user-prompt-sticky${stuck ? ' stuck' : ''}`} ref={stickyRef}>
            <article className={className}>
                {overflowing ? (
                    <button
                        aria-label={expanded ? t('collapse') : t('expand')}
                        className="user-prompt-toggle"
                        onClick={toggleExpanded}
                        type="button"
                    >
                        <span aria-hidden="true" className="user-prompt-chevron" />
                    </button>
                ) : null}
                <div>
                    <div className="user-prompt-shell">
                        <div className="user-prompt-content" onWheel={handleWheel} ref={contentRef}>
                            {message.guideId && <GuideLabel id={message.guideId} />}
                            {(text || message.inlineRefs?.length)
                                ? <div className="user-prompt-text">
                                    {completion && <CommandChip item={completion} />}
                                    {message.inlineRefs?.length
                                        ? <HistorySelections text={text} refs={message.inlineRefs} offset={completion ? completion.name.length + 1 : 0} />
                                        : text.slice(completion ? completion.name.length + 1 : 0)}
                                </div>
                                : null}
                            {message.content.map((block) => block.type === 'tool'
                                ? <ContentBlock block={block} key={block.id} streaming={false} />
                                : null)}
                        </div>
                    </div>
                    {imageBlocks.length
                        ? <div className="attachments">
                            <Image.PreviewGroup preview={{ visible: previewVisible, onVisibleChange: setPreviewVisible, rootClassName: 'message-image-preview' }}>
                                {imageBlocks.map((block) => <ContentBlock block={block} key={block.id} streaming={false} />)}
                            </Image.PreviewGroup>
                        </div>
                        : null}
                </div>
            </article>
            <span aria-hidden="true" className="user-prompt-fade" />
        </div>
    );
};

const ContentBlock = memo(function ContentBlock({ block, streaming, sourceId }: { block: MessageContentBlock; streaming: boolean; sourceId?: string }): JSX.Element | null {
    const segments = useMemo(
        () => (block.type === 'text'
            ? parseActionMarkup(block.text, { streaming, keyPrefix: block.id })
            : []),
        [block, streaming],
    );
    if (block.type === 'thinking') return null;
    if (block.type === 'image') {
        return <div className="attachment">
            <Image
                alt={block.name}
                aria-label={block.name}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.currentTarget.click();
                    }
                }}
                preview={{ mask: false, rootClassName: 'message-image-preview' }}
                role="button"
                src={`data:${block.mimeType};base64,${block.data}`}
                tabIndex={0}
            />
        </div>;
    }
    if (block.type === 'text') {
        return <>{segments.map((segment) => {
            if (segment.type === 'reference') return <ActionReference key={segment.key} id={segment.id} />;
            if (segment.type === 'action') return <LegacyAction action={segment.action} sourceId={sourceId} key={segment.key} />;
            if (segment.type === 'literal') return <pre className="action-literal" key={segment.key}>{segment.text}</pre>;
            return <div className="rich-text" key={segment.key}><MarkdownRenderer streaming={streaming} text={segment.text} /></div>;
        })}</>;
    }
    return <ToolCalls toolCalls={[block.toolCall]} />;
});

const AssistantContent = ({
    index,
    message,
    messages,
    now,
    pendingPrompt,
}: {
    index: number;
    message: ChatMessage;
    messages: ChatMessage[];
    now: number;
    pendingPrompt: boolean;
}): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const streaming = isStreamingAssistantMessage(messages, index, pendingPrompt);
    const end = processEnd(message.content);
    const timelineEntries = message.content.slice(0, end);
    const answerBlocks = message.content.slice(end);
    // Match citationService's replay binding: include progress text, but not thinking.
    const citations = useMemo(() => citationView(message.content
        .flatMap((block) => block.type === 'text' ? [block.text] : [])
        .join(''), message.citations), [message.content, message.citations]);

    return <CitationContext.Provider value={citations}>
        {timelineEntries.length ? <ThinkingTimeline
            analyzing={message.activity === 'analyzing_tool_results'}
            entries={timelineEntries}
            message={message}
            now={now}
            open={streaming}
            hasTrailingText={answerBlocks.some((block) => block.type === 'text' && block.text.trim())}
            t={t}
        /> : <AnswerMeta inProgress={streaming} message={message} now={now} />}
        {message.content.map((block) => block.type === 'tool' && isReportTool(block.toolCall)
            ? <ReportCard key={block.id} tool={block.toolCall} />
            : null)}
        {answerBlocks.map((block) => <ContentBlock
            block={block}
            key={block.id}
            sourceId={message.actionSourceId}
            streaming={streaming}
        />)}
    </CitationContext.Provider>;
};

type TimelineEntry = MessageContentBlock;

const ThinkingTimeline = ({
    analyzing,
    entries,
    message,
    now,
    open: expanded,
    hasTrailingText,
    t,
}: {
    analyzing: boolean;
    entries: TimelineEntry[];
    message: ChatMessage;
    now: number;
    open: boolean;
    hasTrailingText: boolean;
    t: TFunction;
}): JSX.Element => {
    const [open, setOpen] = useState(expanded);
    useEffect(() => setOpen(expanded), [expanded]);
    const thinking = expanded;
    const totalDuration = processingDuration(message, now, expanded);
    const showAnalyzing = expanded && analyzing && !hasTrailingText;
    const activeIndex = showAnalyzing ? -1 : entries.reduce((last, entry, entryIndex) => {
        if (expanded && entry.type === 'tool' && entry.toolCall.status === 'in_progress') return entryIndex;
        if (thinking && entry.type === 'thinking' && entryIndex === entries.length - 1 && !hasTrailingText) return entryIndex;
        return last;
    }, -1);

    return (
        <details className="thinking-timeline answer-meta-details" onToggle={(event) => setOpen(event.currentTarget.open)} open={open}>
            <summary>
                {thinking ? <ThinkingSparkle /> : null}
                <span>{analysisStatusLabel(expanded, message, totalDuration, t)}</span>
                <span aria-hidden="true" className="thinking-chevron" />
            </summary>
            <div className={`timeline-list${expanded ? ' processing' : ''}`}>
                {entries.map((entry, entryIndex) => (
                    <TimelineNode
                        active={entryIndex === activeIndex}
                        duration={timelineEntryDuration(entries, entryIndex, message, now, entryIndex === activeIndex)}
                        entry={entry}
                        sourceId={message.actionSourceId}
                        key={entry.id}
                        t={t}
                    />
                ))}
                {showAnalyzing
                    ? (
                        <div className="timeline-item analyzing active">
                            <span aria-hidden="true" className="timeline-marker" />
                            <div className="timeline-heading"><span className="timeline-title">{t('analyzingToolResults')}</span></div>
                        </div>
                    )
                    : null}
            </div>
        </details>
    );
};

const TimelineNode = ({
    active,
    duration,
    entry,
    sourceId,
    t,
}: {
    active: boolean;
    duration?: string;
    entry: TimelineEntry;
    sourceId?: string;
    t: TFunction;
}): JSX.Element => {
    if (entry.type === 'text' || entry.type === 'image') return <div className="timeline-item progress completed">
        <span aria-hidden="true" className="timeline-marker" />
        <ContentBlock block={entry} streaming={false} sourceId={sourceId} />
    </div>;
    if (entry.type === 'thinking') {
        return (
            <div className={`timeline-item thinking ${active ? 'active' : 'completed'}`}>
                <span aria-hidden="true" className="timeline-marker" />
                <div className="timeline-heading">
                    <span className="timeline-title">{t(active ? 'thinking' : 'thinkingCompleted')}</span>
                    {duration ? <span className="timeline-duration">{duration}</span> : null}
                </div>
                <div className="timeline-body rich-text thinking-content">
                    <CitationContext.Provider value={null}>
                        <MarkdownRenderer streaming={active} text={entry.text} />
                    </CitationContext.Provider>
                </div>
            </div>
        );
    }

    const toolCall = entry.toolCall;
    const target = isReportTool(toolCall) ? undefined : toolCallTarget(toolCall.input);
    const outputLabel = t(toolCall.status === 'failed' ? 'toolError' : 'toolOutput');
    const hasDetails = !isReportTool(toolCall) && (toolCall.input || toolCall.output || toolCall.process);
    return (
        <div className={`timeline-item tool ${toolCall.status === 'failed' || processWarning(toolCall) ? 'failed' : active ? 'active' : 'completed'}`}>
            <span aria-hidden="true" className="timeline-marker" />
            <div className="timeline-heading">
                <span className="timeline-title">{toolCallSummary(toolCall, t)}</span>
                {duration && <span className="timeline-duration">{duration}</span>}
            </div>
            {hasDetails
                ? (
                    <details className="timeline-tool-details">
                        <summary>
                            <span aria-hidden="true" className="timeline-tool-chevron" />
                            <span className="timeline-tool-target">{target ?? (toolCall.input ? t('toolInput') : outputLabel)}</span>
                        </summary>
                        <div className="timeline-tool-sections">
                            {toolCall.process && <div>{processExitLabel(toolCall.process, t)}</div>}
                            {toolCall.input ? <ToolSection label={t('toolInput')} value={toolCall.input} /> : null}
                            {toolCall.output ? <ToolSection label={outputLabel} value={toolCall.output} structuredError={toolCall.status === 'failed'} /> : null}
                        </div>
                    </details>
                )
                : target
                    ? <div className="timeline-tool-target">{target}</div>
                    : null}
        </div>
    );
};

const thinkingBlockDuration = (entries: TimelineEntry[], index: number, message: ChatMessage, now: number, active: boolean): number | undefined => {
    const entry = entries[index];
    if (entry.type !== 'thinking') return undefined;
    if (entry.durationMs !== undefined) return entry.durationMs;
    if (entry.startedAt === undefined) return undefined;
    const nextStartedAt = entries.slice(index + 1).map(getTimelineEntryStartedAt).find((startedAt): startedAt is number => startedAt !== undefined);
    const end = nextStartedAt ?? (active ? now : message.completedAt ??
        (message.startedAt !== undefined && message.durationMs !== undefined ? message.startedAt + message.durationMs : undefined));
    return end !== undefined && end >= entry.startedAt ? end - entry.startedAt : undefined;
};

const timelineEntryDuration = (entries: TimelineEntry[], index: number, message: ChatMessage, now: number, active: boolean): string | undefined => {
    const entry = entries[index];
    if (entry.type === 'tool') return formatToolDuration(entry.toolCall, now);
    const duration = thinkingBlockDuration(message.content, message.content.findIndex((block) => block.id === entry.id), message, now, active);
    return duration === undefined ? undefined : formatDuration(duration);
};

const getTimelineEntryStartedAt = (entry: TimelineEntry): number | undefined => (
    entry.type === 'tool' ? entry.toolCall.startedAt : entry.type === 'image' ? undefined : entry.startedAt
);

const AnswerMeta = ({ inProgress = false, message, now }: { inProgress?: boolean; message: ChatMessage; now: number }): JSX.Element | null => {
    const { t } = useTranslation('insightWebAgent');
    const thinking = inProgress;
    const label = analysisStatusLabel(inProgress, message, processingDuration(message, now, inProgress), t);
    return message.startedAt === undefined ? null : (
        <div className="thinking-summary">
            {thinking ? <ThinkingSparkle /> : null}
            <span>{label}</span>
        </div>
    );
};

const ThinkingSparkle = (): JSX.Element => <span aria-hidden="true" className="thinking-sparkle" />;

const analysisStatusLabel = (inProgress: boolean, message: ChatMessage, duration: string | undefined, t: TFunction): string => {
    if (inProgress) return t('analysisInProgress', { duration: duration ?? formatDuration(0) });
    if (message.completionStatus === 'workspace_interference') return t('analysisPausedWorkspace');
    const elapsed = duration ? t('thinkingDuration', { duration }) : undefined;
    if (message.completionStatus === 'failed' || message.completionStatus === 'cancelled') {
        const status = t(message.completionStatus === 'failed' ? 'analysisFailed' : 'analysisCancelled');
        return elapsed ? `${status} · ${elapsed}` : status;
    }
    return elapsed ?? t('analysisCompleted');
};

const processingDuration = (message: ChatMessage, now: number, inProgress: boolean): string | undefined => {
    const end = message.completedAt ?? (inProgress ? now : undefined);
    if (message.startedAt !== undefined && end !== undefined) {
        return formatDuration(end - message.startedAt);
    }
    // Older messages may only have the recorded first-output duration.
    return message.durationMs === undefined ? undefined : formatDuration(message.durationMs);
};

const isHiddenPermissionMessage = (message: ChatMessage): boolean => {
    const state = message.permission?.state;
    return state === 'allowed_once' || state === 'allowed_always';
};

const ToolCalls = ({ toolCalls }: { toolCalls: ToolCallItem[] }): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const hasRunningTool = toolCalls.some((toolCall) => toolCall.status === 'in_progress');
    const now = useToolClock(hasRunningTool);
    return (
        <div className="tool-calls">
            {toolCalls.map((toolCall) => {
                const duration = formatToolDuration(toolCall, now);
                return <details className={`tool-call ${toolCall.status} ${processWarning(toolCall) ? 'failed' : ''}`} key={toolCall.toolCallId}>
                    <summary>
                        <span className="tool-status" />
                        <span className="tool-summary">
                            <span>
                                <span className="tool-name">{toolCallSummary(toolCall, t)}</span>
                                {duration && <> <span className="timeline-duration">{duration}</span></>}
                            </span>
                            {toolCallTarget(toolCall.input) ? <span className="tool-target">{toolCallTarget(toolCall.input)}</span> : null}
                        </span>
                    </summary>
                    {toolCall.input || toolCall.output || toolCall.process ? (
                        <div className="tool-details">
                            {toolCall.process && <div>{processExitLabel(toolCall.process, t)}</div>}
                            {toolCall.input ? <ToolSection label={t('toolInput')} value={toolCall.input} /> : null}
                            {toolCall.output ? <ToolSection label={toolCall.status === 'failed' ? t('toolError') : t('toolOutput')} value={toolCall.output} structuredError={toolCall.status === 'failed'} /> : null}
                        </div>
                    ) : null}
                </details>;
            })}
        </div>
    );
};

const formatErrorForDisplay = (value: string): string => {
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return value;
        const error = parsed as Record<string, unknown>;
        if (typeof error.code !== 'string' || typeof error.message !== 'string' || typeof error.retryable !== 'boolean') return value;
        return JSON.stringify(error, null, 2);
    } catch {
        return value;
    }
};

const ToolSection = ({ label, value, structuredError = false }: { label: string; value: string; structuredError?: boolean }): JSX.Element => (
    <div className="tool-section">
        <div className="tool-label">{label}</div>
        <pre className="tool-value">{structuredError ? formatErrorForDisplay(value) : value}</pre>
    </div>
);

const useToolClock = (enabled: boolean): number => {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!enabled) return undefined;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [enabled]);
    return enabled ? Date.now() : now;
};

const formatToolDuration = (toolCall: ToolCallItem, now: number): string | undefined => {
    const duration = toolCall.status === 'in_progress' && toolCall.startedAt !== undefined
        ? now - toolCall.startedAt
        : toolCall.durationMs;
    return duration === undefined ? undefined : formatDuration(duration);
};

const formatDuration = (value: number): string => {
    const durationMs = Math.max(0, value);
    if (durationMs < 1000) return `${durationMs}ms`;
    if (durationMs < 10000) return `${(durationMs / 1000).toFixed(1)}s`;
    const totalSeconds = Math.round(durationMs / 1000);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m${String(seconds).padStart(2, '0')}s`;
};

const processExitLabel = (process: NonNullable<ToolCallItem['process']>, t: TFunction): string =>
    t('toolProcessExit', { code: process.exitCode ?? t('toolExitUnknown') }) + (process.signal ? ` (${process.signal})` : '');

const toolCallSummary = (toolCall: ToolCallItem, t: TFunction): string => {
    if (isReportTool(toolCall)) return t(toolCall.status === 'completed' ? 'reportReady' : toolCall.status === 'failed' ? 'reportFailed' : 'reportGenerating');
    if (toolCall.status === 'in_progress' && toolCall.progress) return toolCall.progress;
    const displayName = toolCallDisplayName(toolCall);
    if (toolCall.process && toolCall.status === 'completed') return t('toolCommandEnded', { name: displayName });
    if (toolCall.status === 'completed') return t('toolCallCompleted', { name: displayName });
    if (toolCall.status === 'failed') return t('toolCallFailed', { name: displayName });
    return t('toolCallRunning', { name: displayName });
};

const processWarning = (toolCall: ToolCallItem): boolean => Boolean(
    toolCall.process && (toolCall.process.exitCode !== 0 || toolCall.process.signal),
);

export const toolCallDisplayName = (toolCall: ToolCallItem): string => {
    if (toolCall.name !== 'msinsight' || !toolCall.input) return toolCall.name;
    try {
        const command = (JSON.parse(toolCall.input) as Record<string, unknown>).command;
        return typeof command === 'string' && command.trim() ? command.trim() : toolCall.name;
    } catch (_error) {
        return toolCall.name;
    }
};

const TOOL_TARGET_MAX_LENGTH = 50;

const toolCallTarget = (input?: string): string | undefined => {
    if (!input) return undefined;
    try {
        const value = JSON.parse(input) as Record<string, unknown>;
        const path = value.file_path ?? value.path;
        if (typeof path === 'string' && path.trim()) return compactPath(path.trim(), TOOL_TARGET_MAX_LENGTH);
        const target = value.pattern ?? value.query ?? value.command;
        if (typeof target === 'string' && target.trim()) return truncateTarget(target.trim(), TOOL_TARGET_MAX_LENGTH);
    } catch (_error) {
        return truncateTarget(input.trim(), TOOL_TARGET_MAX_LENGTH) || undefined;
    }
    return undefined;
};

const compactPath = (path: string, maxLength: number): string => {
    if (path.length <= maxLength) return path;
    const separator = path.includes('\\') ? '\\' : '/';
    const segments = path.split(/[\\/]+/).filter(Boolean);
    const fileName = segments[segments.length - 1] ?? path;
    const shortSuffix = `…${separator}${fileName}`;
    if (shortSuffix.length >= maxLength) return `…${fileName.slice(-(maxLength - 1))}`;
    const firstSegment = segments.length > 1 ? segments[0] : '';
    const prefix = path.startsWith(separator) ? separator : firstSegment;
    const suffix = prefix.endsWith(separator)
        ? `…${separator}${fileName}`
        : `${separator}…${separator}${fileName}`;
    const compactPrefix = prefix.slice(0, maxLength - suffix.length);
    return compactPrefix ? `${compactPrefix}${suffix}` : shortSuffix;
};

const truncateTarget = (target: string, maxLength: number): string => (
    target.length <= maxLength ? target : `${target.slice(0, maxLength - 1)}…`
);

const PermissionCard = ({
    message,
    onDecision,
}: {
    message: ChatMessage;
    onDecision: (sessionId: string, requestId: string, decision: PermissionDecision) => Promise<void>;
}): JSX.Element | null => {
    const { t } = useTranslation('insightWebAgent');
    const permission = message.permission;
    if (!permission) return null;
    const pending = permission.state === 'pending';
    return (
        <ConfirmationCard className="permission-card">
            <div className="permission-title">{permission.title ?? permissionTitle(permission.kind, t)}</div>
            <div className="permission-path" title={permission.target}>{truncatePermissionTarget(permission.target)}</div>
            {permission.kind === 'bash' && permission.details?.cwd ? <div className="permission-state">{t('workingDirectory')}: {String(permission.details.cwd)}</div> : null}
            {permission.kind === 'tool' && permission.details?.input ? <ToolSection label={t('toolInput')} value={formatPermissionInput(permission.details.input)} /> : null}
            {pending ? (
                <ConfirmationActions>
                    {permission.actions.includes('deny') ? (
                        <button
                            disabled={Boolean(permission.loadingDecision)}
                            onClick={() => { onDecision(permission.sessionId, permission.requestId, 'deny'); }}
                            type="button"
                        >
                            {permission.loadingDecision === 'deny' ? t('denying') : t('deny')}
                        </button>
                    ) : null}
                    {permission.actions.includes('allow_always') ? (
                        <button
                            disabled={Boolean(permission.loadingDecision)}
                            onClick={() => { onDecision(permission.sessionId, permission.requestId, 'allow_always'); }}
                            type="button"
                        >
                            {permission.loadingDecision === 'allow_always' ? t('allowing') : t('allowAlways')}
                        </button>
                    ) : null}
                    {permission.actions.includes('allow_once') ? (
                        <button
                            className="primary"
                            disabled={Boolean(permission.loadingDecision)}
                            onClick={() => { onDecision(permission.sessionId, permission.requestId, 'allow_once'); }}
                            type="button"
                        >
                            {permission.loadingDecision === 'allow_once' ? t('allowing') : t('allowOnce')}
                        </button>
                    ) : null}
                </ConfirmationActions>
            ) : <div className="permission-state">{permissionStateText(permission.state, t)}</div>}
            {permission.error ? <div className="permission-error">{permission.error}</div> : null}
        </ConfirmationCard>
    );
};

const permissionTitle = (kind: NonNullable<ChatMessage['permission']>['kind'], t: TFunction): string => {
    if (kind === 'bash') return t('allowBashCommand');
    if (kind === 'tool') return t('allowToolUse');
    return t('allowFileRead');
};

const formatPermissionInput = (input: unknown): string => {
    try {
        const value = JSON.stringify(input, null, 2);
        return value.length <= 4000 ? value : `${value.slice(0, 3999)}…`;
    } catch (_error) {
        return String(input);
    }
};

const truncatePermissionTarget = (target: string): string => target.length <= 2000 ? target : `${target.slice(0, 1999)}…`;

const permissionStateText = (state: NonNullable<ChatMessage['permission']>['state'], t: TFunction): string => {
    if (state === 'allowed_once') return t('allowedOnce');
    if (state === 'allowed_always') return t('allowedAlways');
    if (state === 'denied') return t('denied');
    if (state === 'expired') return t('expired');
    if (state === 'invalidated') return t('invalidated');
    return t('pending');
};

const isStreamingAssistantMessage = (messages: ChatMessage[], index: number, pendingPrompt: boolean): boolean => {
    const message = messages[index];
    if (!pendingPrompt || message.role !== 'assistant' || message.permission) return false;
    return !messages.slice(index + 1).some(item => !item.permission);
};

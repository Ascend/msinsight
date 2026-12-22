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
import { datedSessionTitle, formatSessionTitle } from '../formatSessionTitle';
import { matchesSessionTitle } from '../sessionTitleMatch';
import { projectLabel } from '../projectLabel';
import type { TFunction } from 'i18next';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '@insight/lib/utils';
import type { SessionItem } from '../types';
import deleteIcon from '../icons/delete.svg';
import editIcon from '../icons/edit.svg';
import exportIcon from '../icons/export.svg';
import searchIcon from '../icons/search.svg';

interface SessionHistoryPopoverProps {
    anchorRef: RefObject<HTMLElement>;
    currentSessionId?: string;
    onClose: () => void;
    onDelete: (session: SessionItem) => void;
    onExport: (session: SessionItem) => void;
    onRename?: (session: SessionItem, title: string) => Promise<void>;
    onAttentionChange?: (attentionRequired: boolean) => void;
    onSelect: (session: SessionItem) => void;
    open: boolean;
    sessions: SessionItem[];
}

interface PopoverPosition {
    left: number;
    top: number;
}

const POPOVER_WIDTH = 300;
const POPOVER_MAX_HEIGHT = 500;
const POPOVER_GAP = 8;
const VIEWPORT_PADDING = 8;

const PopoverContainer = styled.div`
    position: fixed;
    z-index: 1200;
    width: ${POPOVER_WIDTH}px;
    max-height: ${POPOVER_MAX_HEIGHT}px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid ${(props): string => props.theme.borderColorLight};
    border-radius: 12px;
    padding: 8px;
    background: ${(props): string => props.theme.mode === 'dark' ? props.theme.bgColorLight : props.theme.bgColor};
    box-shadow: ${(props): string => props.theme.mode === 'dark' ? props.theme.boxShadow : props.theme.boxShadowDark};
    color: ${(props): string => props.theme.textColorPrimary};

    .history-header {
        flex: 0 0 auto;
        padding: 0 0 8px;
    }

    .history-title {
        margin: 2px 4px 8px;
        color: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.textColorTertiary
        : props.theme.textColorDisabled};
        font-size: 12px;
        line-height: 18px;
    }

    .history-search {
        height: 32px;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 0 12px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: transparent;
    }

    .history-search:focus-within {
        border-color: ${(props): string => props.theme.primaryColor};
        box-shadow: 0 0 0 2px ${(props): string => props.theme.primaryColorLight5};
    }

    .search-icon {
        width: 16px;
        height: 16px;
        flex: 0 0 16px;
    }

    .history-search input {
        width: 100%;
        min-width: 0;
        border: 0;
        outline: 0;
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
    }

    .history-search input::placeholder {
        color: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.textColorTertiary
        : props.theme.textColorDisabled};
    }

    .history-list {
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 2px;
        overflow-y: auto;
        scrollbar-gutter: stable;
    }

    .project-toggle {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 7px 8px;
        background: transparent;
        color: inherit;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        font: inherit;
        cursor: pointer;
    }

    .project-toggle:hover {
        background: ${(props): string => props.theme.primaryColorLight5};
    }

    .project-toggle::before {
        content: '';
        width: 6px;
        height: 6px;
        border: solid currentColor;
        border-width: 0 1.5px 1.5px 0;
        transform: rotate(-45deg);
    }

    .project-toggle[aria-expanded='true']::before { transform: rotate(45deg); }
    .project-toggle.current { color: ${(props): string => props.theme.primaryColor}; }
    .project-toggle .session-title { font-weight: 600; text-align: left; flex: 1; }
    .project-sessions {
        margin: 0 0 4px 11px;
        padding-left: 5px;
        border-left: 1px solid ${(props): string => props.theme.borderColorLight};
    }

    .history-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        min-width: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
    }

    .history-row:hover {
        background: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.agentWelcomeCardBackgroundColor
        : props.theme.bgColorLight};
    }

    .history-row.active {
        background: ${(props): string => props.theme.primaryColorLight5};
    }

    .history-session {
        grid-area: 1 / 1 / 2 / -1;
        width: 100%;
        min-width: 0;
        height: 30px;
        display: grid;
        grid-template-columns: 14px minmax(0, 1fr) auto;
        align-items: center;
        gap: 8px;
        border: 0;
        padding: 0 8px;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
    }

    .history-session:disabled {
        color: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.textColorTertiary
        : props.theme.textColorDisabled};
        cursor: not-allowed;
    }

    .session-state {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: ${(props): string => props.theme.borderColor};
    }

    .history-row.unread .session-state {
        background: ${(props): string => props.theme.primaryColor};
    }

    .history-row:is([data-status='loading'], [data-status='working']) .session-state {
        width: 12px;
        height: 12px;
        border: 0;
        background: conic-gradient(
            ${(props): string => props.theme.primaryColor} 0 60%,
            ${(props): string => props.theme.borderColor} 60% 100%
        );
        mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 0);
        -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 0);
        animation: session-state-spin 1s linear infinite;
    }

    @keyframes session-state-spin {
        to { transform: rotate(360deg); }
    }

    @media (prefers-reduced-motion: reduce) {
        .history-row:is([data-status='loading'], [data-status='working']) .session-state {
            animation: none;
        }
    }

    .history-row[data-status='error'] .session-state {
        background: ${(props): string => props.theme.dangerColor};
    }

    .session-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
        line-height: 20px;
    }

    .session-meta {
        justify-self: end;
        text-align: right;
        color: ${(props): string => props.theme.textColorDisabled};
        font-size: 12px;
        line-height: 18px;
    }

    .history-row:is(:hover, :focus-within) .history-session {
        grid-column-end: 2;
        grid-template-columns: 14px minmax(0, 1fr);
    }

    .history-row:is(:hover, :focus-within) .session-meta {
        display: none;
    }

    .session-actions {
        display: inline-flex;
        align-items: center;
        grid-area: 1 / 2;
        align-self: center;
        margin-right: 2px;
        opacity: 0;
        pointer-events: none;
    }

    .history-row:is(:hover, :focus-within) .session-actions {
        opacity: 1;
        pointer-events: auto;
        transition: opacity 120ms ease;
    }

    .session-action {
        width: 24px;
        height: 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 4px;
        background: transparent;
        cursor: pointer;
    }

    .session-action:hover {
        background: ${(props): string => props.theme.bgColorDark};
    }

    .session-action img {
        width: 16px;
        height: 16px;
        opacity: 0.65;
        filter: ${(props): string => props.theme.mode === 'dark' ? 'invert(1)' : 'none'};
    }

    .rename-editor { grid-column: 1 / -1; display: grid; gap: 8px; padding: 8px; }
    .rename-editor input {
        min-width: 0; width: 100%; padding: 6px 8px;
        border: 1px solid ${(props): string => props.theme.primaryColor};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
    }
    .rename-editor .rename-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .rename-editor button {
        padding: 4px 10px; cursor: pointer;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
    }
    .rename-editor button[type='submit'] { background: ${(props): string => props.theme.primaryColor}; color: #fff; }
    .rename-editor button:disabled { opacity: 0.5; cursor: not-allowed; }
    .rename-error { font-size: 12px; color: ${(props): string => props.theme.dangerColor}; }

    .history-empty {
        padding: 48px 12px;
        color: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.textColorTertiary
        : props.theme.textColorDisabled};
        font-size: 13px;
        text-align: center;
    }
`;

export const SessionHistoryPopover = ({
    anchorRef,
    currentSessionId,
    onClose,
    onDelete,
    onExport,
    onRename,
    onAttentionChange,
    onSelect,
    open,
    sessions,
}: SessionHistoryPopoverProps): JSX.Element | null => {
    const { t, i18n } = useTranslation('insightWebAgent');
    const popoverRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const previousStatusesRef = useRef<Map<string, string>>(new Map());
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(new Set());
    const [editor, setEditor] = useState<{ session: SessionItem; title: string }>();
    const [renaming, setRenaming] = useState(false);
    const [renameError, setRenameError] = useState('');
    const renameGeneration = useRef(0);
    const validTitle = Boolean(editor?.title.trim()) && [...(editor?.title.trim() ?? '')].length <= 200 && !/[\u0000-\u001f\u007f]/u.test(editor?.title ?? '');
    useEffect(() => {
        if (!open) { setEditor(undefined); setRenameError(''); setRenaming(false); }
        return () => { renameGeneration.current += 1; };
    }, [open]);
    const saveTitle = async (): Promise<void> => {
        if (!editor || !onRename || !validTitle || renaming) return;
        const generation = renameGeneration.current;
        setRenaming(true);
        setRenameError('');
        try {
            await onRename(editor.session, editor.title.trim());
            if (generation === renameGeneration.current) setEditor(undefined);
        } catch (error) {
            if (generation === renameGeneration.current) setRenameError(error instanceof Error ? error.message : t('sessionRenameFailed'));
        } finally {
            if (generation === renameGeneration.current) setRenaming(false);
        }
    };
    const [position, setPosition] = useState<PopoverPosition | null>(null);
    const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(new Set());
    const language = i18n.language;
    const newSessionLabel = t('newSession');
    const untitledLabel = t('untitledSession');
    const sessionTitles = useMemo(() => sessions.map((session) => {
        const originalTitle = session.title?.trim() && session.title !== session.sessionId ? session.title : '';
        const displayTitle = originalTitle
            ? formatSessionTitle(originalTitle, language, newSessionLabel)
            : datedSessionTitle(untitledLabel, language, new Date(session.updatedAt ?? ''));
        return { session, originalTitle, displayTitle };
    }), [language, newSessionLabel, untitledLabel, sessions]);
    const unbound = t('sessionUnbound');
    const groups = useMemo(() => {
        const projects = new Map<string, { key: string; label: string; path: string; items: typeof sessionTitles }>();
        for (const item of sessionTitles) {
            const { projectName, projectPath } = item.session;
            const key = projectName ? JSON.stringify([projectName, projectPath]) : '';
            const label = projectName ? projectLabel(projectName) : unbound;
            const matchesProject = projectName && matchesSessionTitle(label, query);
            if (!matchesProject && !matchesSessionTitle(item.displayTitle, query) &&
                !matchesSessionTitle(item.originalTitle, query)) continue;
            let group = projects.get(key);
            if (!group) {
                group = { key, label, path: projectPath || projectName || '', items: [] };
                projects.set(key, group);
            }
            group.items.push(item);
        }
        return [...projects.values()].sort((left, right) => Number(!left.key) - Number(!right.key));
    }, [query, sessionTitles, unbound]);

    useEffect(() => {
        const nextStatuses = new Map<string, string>();
        const completedSessionIds: string[] = [];
        sessions.forEach((session) => {
            const status = getEffectiveStatus(session);
            const previousStatus = previousStatusesRef.current.get(session.sessionId);
            nextStatuses.set(session.sessionId, status);
            if (status === 'completed' && previousStatus !== undefined && previousStatus !== 'completed') {
                completedSessionIds.push(session.sessionId);
            }
        });
        previousStatusesRef.current = nextStatuses;
        setUnreadSessionIds((current) => {
            const next = new Set([...current].filter((sessionId) => nextStatuses.has(sessionId)));
            completedSessionIds.forEach((sessionId) => {
                if (sessionId !== currentSessionId) next.add(sessionId);
            });
            if (currentSessionId) next.delete(currentSessionId);
            return areStringSetsEqual(current, next) ? current : next;
        });
    }, [currentSessionId, sessions]);

    useEffect(() => {
        const hasUnfinishedSession = sessions.some((session) => {
            return session.isPending === true ||
                session.pendingPrompt === true ||
                session.status === 'loading' ||
                session.status === 'working';
        });
        onAttentionChange?.(hasUnfinishedSession || unreadSessionIds.size > 0);
    }, [onAttentionChange, sessions, unreadSessionIds]);

    useEffect(() => {
        if (!open) {
            setQuery('');
            setPosition(null);
            return;
        }
        const handlePointerDown = (event: PointerEvent): void => {
            const target = event.target as Node;
            if (!anchorRef.current?.contains(target) && !popoverRef.current?.contains(target)) onClose();
        };
        const handleKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        requestAnimationFrame(() => searchRef.current?.focus());
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [anchorRef, onClose, open]);

    useLayoutEffect(() => {
        if (!open) return;
        const updatePosition = (): void => {
            const anchor = anchorRef.current;
            if (!anchor) return;
            const anchorRect = anchor.getBoundingClientRect();
            const popoverHeight = Math.min(popoverRef.current?.offsetHeight ?? POPOVER_MAX_HEIGHT, POPOVER_MAX_HEIGHT);
            const left = Math.min(
                Math.max(VIEWPORT_PADDING, anchorRect.right - POPOVER_WIDTH),
                Math.max(VIEWPORT_PADDING, window.innerWidth - POPOVER_WIDTH - VIEWPORT_PADDING),
            );
            const spaceBelow = window.innerHeight - anchorRect.bottom - POPOVER_GAP - VIEWPORT_PADDING;
            const top = spaceBelow >= popoverHeight
                ? anchorRect.bottom + POPOVER_GAP
                : Math.max(VIEWPORT_PADDING, anchorRect.top - POPOVER_GAP - popoverHeight);
            setPosition({ left, top });
        };
        updatePosition();
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        return () => {
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
        };
    }, [anchorRef, groups, collapsed, searchCollapsed, open]);

    if (!open) return null;
    const popoverStyle: CSSProperties = position
        ? { left: position.left, top: position.top }
        : { left: 0, top: 0, visibility: 'hidden' };
    const renderSession = ({ session, originalTitle, displayTitle: sessionTitle }: typeof sessionTitles[number]): JSX.Element => {
        const active = session.sessionId === currentSessionId;
        const status = getEffectiveStatus(session);
        const unread = unreadSessionIds.has(session.sessionId);
        return (
            <div className={`history-row ${active ? 'active' : ''} ${unread ? 'unread' : ''}`} data-status={status} key={session.sessionId}>
                <button
                    aria-label={sessionTitle}
                    className="history-session"
                    disabled={session.isPending}
                    onClick={() => {
                        setUnreadSessionIds((current) => {
                            if (!current.has(session.sessionId)) return current;
                            const next = new Set(current);
                            next.delete(session.sessionId);
                            return next;
                        });
                        onSelect(session);
                        onClose();
                    }}
                    title={sessionTitle}
                    type="button"
                >
                    <span aria-hidden="true" className="session-state" />
                    <span className="session-title">{sessionTitle}</span>
                    <span className="session-meta">{getSessionMeta(session, t, unread)}</span>
                </button>
                <div className="session-actions">
                    {onRename && <button
                        aria-label={t('renameSession', { title: sessionTitle })}
                        className="session-action"
                        disabled={session.isPending || renaming}
                        onClick={() => { setEditor({ session, title: originalTitle }); setRenameError(''); }}
                        title={t('renameSession', { title: sessionTitle })}
                        type="button"
                    >
                        <img alt="" src={editIcon} />
                    </button>}
                    <button
                        aria-label={t('exportSession', { title: sessionTitle })}
                        className="session-action"
                        onClick={() => onExport(session)}
                        title={t('exportSession', { title: sessionTitle })}
                        type="button"
                    >
                        <img alt="" src={exportIcon} />
                    </button>
                    <button
                        aria-label={t('deleteSession', { title: sessionTitle })}
                        className="session-action"
                        onClick={() => onDelete(session)}
                        title={t('deleteSession', { title: sessionTitle })}
                        type="button"
                    >
                        <img alt="" src={deleteIcon} />
                    </button>
                </div>
                {editor?.session.sessionId === session.sessionId && <form
                    className="rename-editor"
                    onSubmit={(event) => { event.preventDefault(); void saveTitle(); }}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            event.stopPropagation(); event.preventDefault();
                            if (!renaming) { setEditor(undefined); setRenameError(''); }
                        }
                        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
                    }}
                >
                    <input
                        aria-label={t('sessionTitle')}
                        aria-invalid={!validTitle}
                        autoFocus
                        disabled={renaming}
                        maxLength={400}
                        onChange={(event) => { setEditor({ ...editor, title: event.target.value }); setRenameError(''); }}
                        value={editor.title}
                    />
                    {!validTitle && <span className="rename-error" role="alert">{t('sessionTitleInvalid')}</span>}
                    {renameError && <span className="rename-error" role="alert">{renameError}</span>}
                    <div className="rename-actions">
                        <button type="button" disabled={renaming} onClick={() => { setEditor(undefined); setRenameError(''); }}>{t('cancelRename')}</button>
                        <button type="submit" disabled={!validTitle || renaming}>{t('saveSessionTitle')}</button>
                    </div>
                </form>}
            </div>
        );
    };

    return createPortal(
        <PopoverContainer aria-label={t('sessionHistory')} ref={popoverRef} role="dialog" style={popoverStyle}>
            <div className="history-header">
                <div className="history-title">{t('sessionHistory')}</div>
                <label className="history-search">
                    <img alt="" className="search-icon" src={searchIcon} />
                    <input
                        aria-label={t('searchSessions')}
                        onChange={(event) => {
                            setSearchCollapsed(new Set());
                            setQuery(event.target.value);
                        }}
                        placeholder={t('searchSessionsPlaceholder')}
                        ref={searchRef}
                        type="search"
                        value={query}
                    />
                </label>
            </div>
            <div className="history-list">
                {groups.length === 0 && <div className="history-empty">{t('noMatchingSessions')}</div>}
                {groups.map(({ key, label, path, items }) => {
                    const expanded = !(query.trim() ? searchCollapsed : collapsed).has(key);
                    const toggle = query.trim() ? setSearchCollapsed : setCollapsed;
                    const current = items.some(item => item.session.sessionId === currentSessionId);
                    const unread = items.some(item => unreadSessionIds.has(item.session.sessionId));
                    return <div key={key}>
                        <button className={`project-toggle${current ? ' current' : ''}`} type="button"
                            title={path || label} aria-label={label} aria-expanded={expanded}
                            onClick={() => toggle(previous => {
                                const next = new Set(previous);
                                if (expanded) next.add(key);
                                else next.delete(key);
                                return next;
                            })}>
                            <span className="session-title">{label}</span>
                            {unread && !expanded && <span className="session-state" style={{ background: 'currentColor' }} />}
                            <span className="session-meta">{items.length}</span>
                        </button>
                        {expanded && <div className="project-sessions">{items.map(renderSession)}</div>}
                    </div>;
                })}
            </div>
        </PopoverContainer>,
        document.body,
    );
};

const getSessionMeta = (session: SessionItem, t: TFunction, unread: boolean): string => {
    if (session.pendingPrompt === true || session.status === 'working') return t('working');
    if (session.status === 'completed' && unread) return t('completed');
    if (session.status === 'loading') return t('loading');
    if (session.status === 'error') return t('loadFailed');
    return session.updatedAt ? formatRelativeTime(session.updatedAt) : '';
};

const getEffectiveStatus = (session: SessionItem): string => {
    return session.pendingPrompt === true || session.status === 'working' ? 'working' : session.status ?? '';
};

const areStringSetsEqual = (left: Set<string>, right: Set<string>): boolean => {
    return left.size === right.size && [...left].every((value) => right.has(value));
};

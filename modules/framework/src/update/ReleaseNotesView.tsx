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
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExportOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from './state';

type BadgeKind = 'feature' | 'ux' | 'perf' | 'fix';

const CATEGORY_MAP: Array<{ pattern: RegExp; kind: BadgeKind }> = [
    { pattern: /^(?:新增功能|功能新增|new features?|features?)$/i, kind: 'feature' },
    { pattern: /^(?:交互优化|体验优化|ui\/ux|ux|improvements?)$/i, kind: 'ux' },
    { pattern: /^(?:性能优化|performance)$/i, kind: 'perf' },
    { pattern: /^(?:问题修复|缺陷修复|bug\s*fixes?|fixes?)$/i, kind: 'fix' },
];

export interface NoteSection {
    heading: string;
    kind: BadgeKind;
    items: string[];
}

export function parseStructuredNotes(raw: string, defaultHeading = ''): NoteSection[] | null {
    const lines = raw.split(/\r?\n/);
    const sections: NoteSection[] = [];
    let current: NoteSection | null = null;
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const isMarkdownHeading = /^#{1,4}\s+/.test(trimmed);
        const cleanHeading = trimmed.replace(/^#{1,4}\s*/, '').replace(/[:：]$/, '').trim();
        const matched = CATEGORY_MAP.find((entry) => entry.pattern.test(cleanHeading));
        if (Boolean(matched) || isMarkdownHeading) {
            current = {
                heading: cleanHeading,
                kind: matched ? matched.kind : 'feature',
                items: [],
            };
            sections.push(current);
            continue;
        }
        if (!current) {
            current = { heading: defaultHeading, kind: 'feature', items: [] };
            sections.push(current);
        }
        current.items.push(trimmed.replace(/^[-*•]\s*/, ''));
    }
    const nonEmpty = sections.filter((s) => s.items.length > 0);
    return nonEmpty.length > 0 ? nonEmpty : null;
}

export function ReleaseNotesView({ notes, releaseUrl, fallbackText }: {
    notes: string;
    releaseUrl?: string | null;
    fallbackText: string;
}): JSX.Element {
    const { t } = useTranslation('framework');
    const rawNotes = notes || fallbackText;
    const sections = parseStructuredNotes(rawNotes, t('onlineUpdate.notesDefaultCategory'));
    const summaryRef = useRef<HTMLDivElement>(null);
    const [scrollMaskClass, setScrollMaskClass] = useState('');

    const syncScrollMask = useCallback(() => {
        const el = summaryRef.current;
        if (!el) return;
        const classes: string[] = [];
        if (el.scrollHeight > el.clientHeight + 2) {
            classes.push('has-overflow');
            if (el.scrollTop > 0) classes.push('scrolled');
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) classes.push('scrolled-bottom');
        }
        setScrollMaskClass(classes.join(' '));
    }, []);

    useEffect(() => {
        syncScrollMask();
        window.addEventListener('resize', syncScrollMask);
        return () => window.removeEventListener('resize', syncScrollMask);
    }, [notes, fallbackText, syncScrollMask]);

    return <div ref={summaryRef} className={`update-summary ${scrollMaskClass}`} tabIndex={0} onScroll={syncScrollMask}>
        {sections
            ? <div className="update-notes">
                {sections.map((sec, sIdx) => <div key={`${sec.heading}-${sIdx}`} className="summary-section">
                    {sec.heading && <span className={`update-category-badge badge-${sec.kind}`}>{sec.heading}</span>}
                    <ul className="update-notes-list">
                        {sec.items.map((item, idx) => <li key={idx}>{item}</li>)}
                    </ul>
                </div>)}
            </div>
            : <div className="update-notes">{rawNotes}</div>}
        {releaseUrl && <a className="update-more-link" href={releaseUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => {
            e.preventDefault();
            openExternalUrl(releaseUrl);
        }}>
            <span>{t('onlineUpdate.moreVersions')}</span>
            <ExportOutlined aria-hidden="true" style={{ fontSize: 13 }} />
        </a>}
    </div>;
}

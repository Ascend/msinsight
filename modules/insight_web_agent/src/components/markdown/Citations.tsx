/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import { createContext } from 'react';
import { CitationBadgeView } from './CitationBadgeView';
import type { CitationSource } from '../../types';

export interface CitationView {
    sources: Record<string, CitationSource>;
    numbers: Record<string, number>;
    references: CitationSource[];
}

// A missing context preserves literal markup; an empty assistant view still flags unknown IDs.
export const CitationContext = createContext<CitationView | null>(null);
const marker = /\[\[cite:(r_[0-9a-f-]{36}_[1-9][0-9]*)\]\]/g;
const plainParts = (text: string): string[] => text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g);

export const citationView = (text: string, sources: Record<string, CitationSource> = {}): CitationView => {
    const numbers: Record<string, number> = {};
    const references: CitationSource[] = [];
    const keys = new Map<string, number>();
    for (const [index, part] of plainParts(text).entries()) {
        if (index % 2) continue;
        for (const match of part.matchAll(marker)) {
            const id = match[1];
            if (!Object.prototype.hasOwnProperty.call(sources, id)) continue;
            const source = sources[id];
            const key = JSON.stringify([source.repositoryUrl, source.sourceCommit, source.sourcePath]);
            let number = keys.get(key);
            if (!number) {
                references.push(source);
                number = references.length;
                keys.set(key, number);
            }
            numbers[id] = number;
        }
    }
    return { sources, numbers, references };
};

export const citationUrl = (source: CitationSource): string | undefined => {
    if (!source.sourceUrl) return undefined;
    try {
        const url = new URL(source.sourceUrl);
        if (url.protocol === 'https:' && !url.username && !url.password && !/[\s()<>]/.test(source.sourceUrl)) return source.sourceUrl;
    } catch { /* An invalid receipt is displayed without a link. */ }
    return undefined;
};

export const renderCitationMarkers = (text: string, view: CitationView, streaming: boolean, unverified = '引用未验证'): string => plainParts(text).map((part, index) => {
    if (index % 2) return part;
    let value = part.replace(/\[\[cite:([^\]]+)\]\]/g, (_marker, id: string) => {
        const number = view.numbers[id];
        if (!number || !Object.prototype.hasOwnProperty.call(view.sources, id)) return `[${unverified}]`;
        const url = citationUrl(view.sources[id]);
        return url ? `[${number}](#rag-cite-${id})` : `[${number}]`;
    });
    if (streaming) {
        const start = value.lastIndexOf('[[cite:');
        if (start >= 0 && !value.slice(start).includes(']]')) value = value.slice(0, start);
    }
    return value;
}).join('');

export function CitationBadge({ source, number }: { source: CitationSource; number: number }): JSX.Element {
    const url = citationUrl(source);
    if (!url) return <span>[{number}]</span>;
    return <CitationBadgeView url={url} number={number} title={source.title || source.docName} docName={source.docName} />;
}

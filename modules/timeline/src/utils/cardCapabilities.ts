/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 */

import { ProjectType, type InsightUnit } from '../entity/insight';
import type { CardMetaData, InsightMetaData, MetaDataEnumType } from '../entity/data';
import type { Session } from '../entity/session';

export type ClockDomain = 'relative' | 'epoch';

export const NSYS_GROUP = 'NSYS_GROUP';
export const NSYS_GPU = 'NSYS_GPU';
export const NSYS_ALL_STREAMS = 'NSYS_ALL_STREAMS';
export const NSYS_GPU_NVTX = 'NSYS_GPU_NVTX';

export function isNsysStreamOverview(metaType: unknown): boolean {
    return metaType === NSYS_ALL_STREAMS || metaType === NSYS_GPU_NVTX;
}

export function isNsysDisplayRow(metaType: unknown): boolean {
    return metaType === NSYS_GROUP || metaType === NSYS_GPU;
}

export function hasGpuActivity(unit: InsightMetaData<keyof MetaDataEnumType>): boolean {
    return (unit.type === 'process' && (unit.metadata.metaType === NSYS_GPU || unit.metadata.label === 'GPU')) ||
        (unit.children?.some(hasGpuActivity) ?? false);
}

export const isGpuCard = (source?: { projectType?: ProjectType }): boolean => source?.projectType === ProjectType.NSYS_REP;

export function cardCapabilities(card?: InsightUnit): {
    singleClockOffset: boolean;
    eventsOnly: boolean;
    supportsOperatorAlign: boolean;
} {
    const gpu = isGpuCard(card);
    // Older import responses provide the project type but omit the clock domain.
    const domain = (card?.metadata as CardMetaData | undefined)?.clockDomain ?? (gpu ? 'relative' : 'epoch');
    return { singleClockOffset: domain === 'relative', eventsOnly: gpu, supportsOperatorAlign: !gpu };
}

export function hasOnlyEventCards(units: InsightUnit[]): boolean {
    const cards = units.filter(unit => unit.name === 'Card');
    return cards.length > 0 && cards.every(card => cardCapabilities(card).eventsOnly);
}

export const findCard = (session: Session, cardId: unknown): InsightUnit | undefined =>
    session.units.find(unit => unit.metadata.cardId === cardId);

/** Find the most specific user-imported path containing this card's files. */
export const getImportedSourcePath = (sourcePaths: string[], cardPaths: string[]): string | undefined => {
    const normalize = (path: string): string => {
        if (path === '/') { return path; }
        const normalized = path.replace(/\\/g, '/').replace(/\/$/, '');
        return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
    };
    const files = cardPaths.map(normalize);
    return sourcePaths.map(normalize).filter(root => root !== '' && files.some(file =>
        file === root || file.startsWith(root === '/' ? '/' : `${root}/`))).sort((a, b) => b.length - a.length)[0];
};

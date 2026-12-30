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

import type { InsightUnit } from '../entity/insight';
import type { Session } from '../entity/session';
import type { ThreadMetaData } from '../entity/data';
import type { StackStatusData } from '../entity/chart';
import { NSYS_ALL_STREAMS, NSYS_GPU_NVTX } from './cardCapabilities';
import { findOperatorUnit } from './operatorUnit';

/** Keep virtual lane identity; merged lanes have no threadId and use each slice's source thread. */
export const getSelectedThreadId = (metadata: Pick<ThreadMetaData, 'threadId'>, sliceThreadId?: string): string => {
    return metadata.threadId || (sliceThreadId ?? '');
};

export const getSliceSelection = (metadata: ThreadMetaData, slice: StackStatusData): StackStatusData & {
    processId: string; threadId: string; metaType: string;
} => ({
    ...slice,
    processId: metadata.processId ?? '',
    threadId: getSelectedThreadId(metadata, slice.threadId),
    metaType: metadata.metaType ?? '',
    ...slice.source,
});

export const getSliceSourceUnit = (unit: InsightUnit, slice: StackStatusData): InsightUnit => {
    if (slice.source === undefined || slice.source.metaType === NSYS_GPU_NVTX) { return unit; }
    const context = unit.parent?.metadata.metaType === NSYS_ALL_STREAMS ? unit.parent.parent : unit.parent;
    return findOperatorUnit(context?.children ?? [], {
        cardId: unit.metadata.cardId as string,
        dbPath: unit.metadata.dbPath as string,
        pid: slice.source.processId,
        tid: slice.source.threadId,
        metaType: slice.source.metaType,
    }) ?? unit;
};

/**
 * Returns the lane that owns the currently selected slice.
 *
 * selectedUnits remains the range-selected lane collection, so its first item is
 * only a compatibility fallback for selection paths that do not provide a source.
 */
export const getSelectedDataUnit = (session: Session): InsightUnit | undefined => {
    return session.selectedDataUnit ?? session.selectedUnits[0];
};

/** Selects the renderer without allowing a range-selection lane to override slice context. */
export const getBottomPanelUnit = (session: Session, isSliceDetail: boolean): InsightUnit | undefined => {
    if (isSliceDetail && session.selectedDataUnit !== undefined) {
        return session.selectedDataUnit.bottomPanelRender === undefined ? undefined : session.selectedDataUnit;
    }
    return session.selectedUnits.find(unit => unit.bottomPanelRender !== undefined);
};

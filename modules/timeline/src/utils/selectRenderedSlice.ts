/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import { pick } from 'lodash';
import { runInAction } from 'mobx';
import type { ChartClickReaction, StackStatusData } from '../entity/chart';
import type { ThreadMetaData } from '../entity/data';
import type { Session } from '../entity/session';
import type { InsightUnit } from '../entity/insight';
import { getOffsetSide } from '../insight/units/offset';

type RenderedSlice = StackStatusData & Partial<Pick<ThreadMetaData, 'cardId' | 'dbPath' | 'processId' | 'metaType'>>;

export const selectRenderedSlice = (
    session: Session, metadata: ThreadMetaData, slice: RenderedSlice | undefined,
    onClick: ChartClickReaction<'stackStatus'> | undefined, unit: InsightUnit,
    trigger: 'click' | 'programmatic' = 'programmatic',
): void => {
    // 锁定范围后，仅允许手动点击算子查看详情。
    if (session.selectedRangeIsLock && (trigger !== 'click' || slice === undefined)) return;
    if (slice) slice.showSelectedData = true;
    const owner = unit.metadata as ThreadMetaData;
    const metaType = slice?.metaType ?? metadata.metaType;
    const processId = slice?.processId ?? metadata.processId ?? '';
    // A virtual Python stack owns its logical ID, not the underlying trace's raw tid.
    const threadId = !metadata.threadSourceList && metadata.threadId?.startsWith('python_stack:')
        ? metadata.threadId
        : slice?.threadId ?? metadata.threadId ?? '';
    runInAction(() => {
        const previous = session.selectedData;
        const next = slice
            ? {
                ...slice,
                threadId,
                processId,
                timestamp: slice.originalStartTime as number,
                metaType,
                offsetSide: getOffsetSide(slice.metaType ?? owner.metaType, owner.offsetSide),
            }
            : undefined;
        // Flow callbacks need a fresh selection identity, but a repeat hit must not lose threadDetail.
        if (next?.id && previous && session.selectedDataUnit === unit && previous.id === next.id &&
            previous.metaType === next.metaType && previous.cardId === next.cardId && previous.dbPath === next.dbPath &&
            previous.processId === next.processId && previous.threadId === next.threadId &&
            previous.startTime === next.startTime && previous.duration === next.duration) {
            Object.assign(next, pick(previous, ['rawStartTime', 'taskId', 'streamId', 'connectionId']));
        }
        session.selectedData = next;
        session.selectedDataUnit = slice === undefined ? undefined : unit;
        if (!session.selectedData) session.drawLineMode = 'all';
        const source = slice && metadata.threadSourceList
            ? {
                ...metadata,
                threadId,
                processId,
                metaType,
                cardId: slice.cardId ?? metadata.cardId,
                dbPath: slice.dbPath ?? metadata.dbPath,
            }
            : metadata;
        onClick?.(slice, session, source);
        if (!session.selectedRangeIsLock) {
            session.selectedRangeData = undefined;
        }
    });
};

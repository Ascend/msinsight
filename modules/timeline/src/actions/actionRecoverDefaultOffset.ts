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

import { runInAction } from 'mobx';
import { register } from './register';
import type { Session } from '../entity/session';
import type { CardMetaData } from '../entity/data';
import { getCardOffsetKey, getTimeOffset } from '../insight/units/offset';
import { cardCapabilities } from '../utils/cardCapabilities';

export function recoverCardCategoryOffsets(session: Session): void {
    const nextOffsets: Record<string, number> = {};
    const hasReport = session.units.some(unit => cardCapabilities(unit).singleClockOffset);
    const selected = session.selectedData;
    const selectedOffset = hasReport && selected !== undefined ? getTimeOffset(session, selected) : 0;
    session.units.forEach((unit) => {
        const cardId = (unit.metadata as CardMetaData)?.cardId;
        if (cardId === undefined) {
            return;
        }
        const offset = hasReport ? unit.alignStartTimestamp ?? 0 : 0;
        nextOffsets[getCardOffsetKey(session, { cardId, side: 'host' })] = offset;
        nextOffsets[getCardOffsetKey(session, { cardId, side: 'device' })] = offset;
    });
    session.replaceTimestampOffsets(nextOffsets);
    session.setDomainWithoutHistory({ domainStart: 0, domainEnd: session.endTimeAll ?? session.domain.defaultDuration });
    runInAction(() => {
        if (hasReport && selected !== undefined) {
            selected.startTime += selectedOffset - getTimeOffset(session, selected);
        }
        session.benchMarkData = undefined;
        session.alignSliceData = [];
        session.alignRender = !session.alignRender;
    });
}

export const actionRecoverDefaultOffset = register({
    name: 'recoverDefaultOffset',
    label: 'timeline:contextMenu.Recover cards default offset',
    perform: recoverCardCategoryOffsets,
});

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

import React from 'react';
import { runInAction } from 'mobx';
import { EyeCloseOtuLine } from '@insight/lib/icon';
import { unit, type InsightUnit } from '../../entity/insight';
import type { EmptyMetaData } from '../../entity/data';

const MAX_RECURSIVE_COUNT = 10;
const initiallyHidden = new WeakMap<InsightUnit, 'source' | 'initial'>();

// Source lanes remain searchable but do not contribute to the hidden siblings placeholder.
export function hideInitialSource(lane: InsightUnit): void {
    initiallyHidden.set(lane, 'source');
    lane.isUnitVisible = false;
}

const EmptyUnit = unit<EmptyMetaData>({
    name: 'Empty',
    pinType: 'copied',
    renderInfo: (_session, metadata) =>
        <div>
            <EyeCloseOtuLine style={{ width: '15px', height: '15px', top: '3px', position: 'relative' }}/>
            <span style={{
                marginLeft: 3,
                overflow: 'hidden',
                fontSize: 14,
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
            }}>
                {metadata.count}{' unit'}{metadata.count > 1 ? 's' : ''}{' hidden'}
            </span>
        </div>,
});

const setSubtreeVisibility = (lane: InsightUnit, visible: boolean, depth = 0): void => {
    if (visible && initiallyHidden.get(lane) === 'source') { return; }
    lane.isUnitVisible = visible;
    if (depth <= MAX_RECURSIVE_COUNT) {
        lane.children?.forEach(child => setSubtreeVisibility(child, visible, depth + 1));
    }
};

// Hidden subtrees share one placeholder per parent, used by the existing Show all action.
export function hideSiblingUnits(siblings: InsightUnit[], units: InsightUnit[], reason: 'user' | 'initial' = 'user'): void {
    if (units.length === 0) {
        return;
    }
    runInAction(() => {
        units.forEach(lane => {
            if (reason === 'initial') {
                initiallyHidden.set(lane, 'initial');
            } else {
                initiallyHidden.delete(lane);
            }
            setSubtreeVisibility(lane, false);
        });
        const placeholder = siblings.find(lane => lane.name === 'Empty');
        if (placeholder) {
            (placeholder.metadata as EmptyMetaData).count += units.length;
        } else {
            siblings.push(new EmptyUnit({ count: units.length, dataSource: units[0].metadata.dataSource }));
        }
    });
}

export const isInitiallyHidden = (lane: InsightUnit): boolean => !lane.isUnitVisible && initiallyHidden.has(lane);

// A successful jump reveals only the matching branch. Manually hidden siblings stay hidden.
export function revealInitialUnit(siblings: InsightUnit[], lane: InsightUnit): void {
    runInAction(() => {
        const source = initiallyHidden.get(lane) === 'source';
        initiallyHidden.delete(lane);
        setSubtreeVisibility(lane, true);
        if (source) { return; }
        const index = siblings.findIndex(item => item.name === 'Empty');
        if (index === -1) { return; }
        const placeholder = siblings[index].metadata as EmptyMetaData;
        placeholder.count--;
        if (placeholder.count === 0) {
            siblings.splice(index, 1);
        }
    });
}

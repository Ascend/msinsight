/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
// Draft cards and persisted inline references share this bounded projection.
const physical = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:home|workspace|data|tmp|Users|mnt|var)\/)[^\s,;，；]*|\/[^\s,;，；]+\.(?:json|db|bin|pkl|sqlite|csv|trace)\b/gi;
const label = text => text.replace(physical, '[file]');
const clip = text => text.length > 80 ? text.slice(0, 80) + '…' : text;
const isNs = value => typeof value === 'string' && /^-?\d{1,19}$/.test(value);
const isTimeline = item => item.module === 'timeline' || item.viewKey.startsWith('timeline.');

exports.redactSelectionPaths = label;

exports.selectionCount = item => {
    const { scope, locators, evidence, rows } = item;
    if (isTimeline(item)) {
        if (locators?.length) return locators.length;
        if (evidence?.lanes?.length) return evidence.lanes.length;
        if (scope.mode === 'range') return 1;
    }
    return scope.selectedCount ?? scope.totalCount ?? locators?.length ?? rows?.values.length ?? 1;
};

function displayRange({ scope, locators }) {
    const point = locators?.[0];
    if (isNs(point?.displayStartNs) && isNs(point.durationNs) && BigInt(point.durationNs) >= 0n) {
        return { startNs: point.displayStartNs, endNs: String(BigInt(point.displayStartNs) + BigInt(point.durationNs)) };
    }
    const { displayStartNs, displayEndNs } = scope.params ?? {};
    if (isNs(displayStartNs) && isNs(displayEndNs) && BigInt(displayStartNs) <= BigInt(displayEndNs)) {
        return { startNs: displayStartNs, endNs: displayEndNs };
    }
    if (scope.timeRange) {
        const { startNs, endNs } = scope.timeRange;
        return { startNs, endNs };
    }
    return undefined;
}

exports.inlinePreview = item => {
    const { evidence, rows, scope } = item;
    const preview = scope.mode === 'all_filtered' ? { scopeMode: scope.mode } : {};
    const { sourceModule, startDepth, endDepth } = scope.params ?? {};
    if (item.viewKey === 'ui.term' && typeof sourceModule === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(sourceModule)) {
        preview.sourceModule = sourceModule;
    }
    if (isTimeline(item)) {
        const range = displayRange(item);
        if (range) preview.timeRange = range;
        if (Number.isSafeInteger(startDepth) && Number.isSafeInteger(endDepth) && startDepth >= 0 && endDepth >= startDepth) {
            preview.depthRange = { startDepth, endDepth };
        }
    }
    const text = evidence?.selectedText?.text;
    if (text) {
        const safeText = label(text);
        preview.previewText = clip(item.viewKey === 'ui.term' ? safeText.trim() : safeText);
    } else if (scope.params?.wholeLane === true && ['timeline.lane', 'timeline.counter'].includes(item.viewKey) && evidence?.lanes?.length) {
        preview.previewRows = evidence.lanes.slice(0, 3).map(lane => {
            const target = item.source.targets[lane.targetIndex];
            const rank = /^\d+$/.test(target?.rankId) ? `Rank ${target.rankId}` : '';
            const device = /^\d+$/.test(target?.deviceId) ? `Device ${target.deviceId}` : '';
            return clip(label([rank, device, lane.metaType, lane.laneKey].filter(Boolean).join(' · ')));
        });
    } else if (rows?.values.length) {
        const columns = rows.columns.slice(0, 3);
        preview.previewRows = rows.values.slice(0, 3).map(row => {
            const line = columns.map(({ label: colLabel, key }, i) =>
                `${colLabel?.length ? colLabel : key}: ${row[i] ?? '—'}`).join(' · ');
            return clip(label(line));
        });
    }
    return preview;
};

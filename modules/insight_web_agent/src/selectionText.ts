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
import { isEqual, sortBy } from 'lodash';
import { captureBatch, MAX_SELECTIONS, SELECTION_PROTOCOL_VERSION, selectionId, selectionToken, SelectionError, snapshotIfChanged } from '@insight/lib/selection/selection';
import type { SelectionPreview } from '@insight/lib/selection';
import type { SelectionAttachment, SelectionContext, SelectionPrompt, UiSelection } from '@insight/lib/selection/types';

export interface ComposerChip extends SelectionAttachment {
    selection: UiSelection;
    compareRevision: number;
}

export interface EditorValue {
    text: string;
    chips: ComposerChip[];
}

export interface InlineRef extends SelectionPreview {
    module?: string;
    selectionId?: string;
    token?: string;
    title?: string;
    start?: number;
    end?: number;
    viewKey?: string;
    evidenceState?: UiSelection['evidenceState'];
    count?: number;
}

function wholeLaneIdentity(item: UiSelection): object | undefined {
    if (item.scope.params?.wholeLane !== true || item.evidenceState !== 'live') return;
    // Compare copies only: targetIndex refers to the original, capture-ordered source array.
    const { targets, ...source } = item.source;
    const targetKeys = targets.map(target => JSON.stringify(target, Object.keys(target).sort()));
    const resolve = ({ targetIndex, ...fields }: { targetIndex?: number }): object => ({
        ...fields, target: targetIndex === undefined ? undefined : targetKeys[targetIndex],
    });
    const order = (values: object[]): object[] => sortBy(values, value => JSON.stringify(value));
    const lanes = (item.evidence?.lanes ?? []).map(({ threads, ...lane }) => ({
        ...resolve(lane), threads: order((threads ?? []).map(resolve)),
    }));
    const { cardOffsets, series, ...params } = item.scope.params;
    const resolveOffset = (value: unknown): object => {
        try {
            const entry = JSON.parse(String(value));
            if (Number.isInteger(entry?.targetIndex) && targetKeys[entry.targetIndex]) return resolve(entry);
        } catch { /* Keep unrecognized offsets distinct. */ }
        return { value };
    };
    const offsets = Array.isArray(cardOffsets) ? order(cardOffsets.map(resolveOffset)) : cardOffsets;
    return {
        viewKey: item.viewKey,
        source,
        targets: sortBy(targetKeys),
        lanes: order(lanes),
        scope: { ...item.scope, params, offsets, series: Array.isArray(series) ? sortBy(series) : series },
    };
}

export function appendSelections(value: EditorValue, items: UiSelection[], context: SelectionContext): EditorValue {
    if (value.chips.length + items.length > MAX_SELECTIONS) throw new SelectionError('tooMany');
    let text = value.text;
    const chips = [...value.chips];
    if (text && !/\s$/.test(text)) text += ' ';
    for (const selection of captureBatch(items)) {
        const identity = wholeLaneIdentity(selection);
        if (chips.some(c => c.selectionId === selection.id || (identity !== undefined && isEqual(identity, wholeLaneIdentity(c.selection))))) {
            throw new SelectionError('invalid', 'duplicateSelection');
        }
        const token = selectionToken(selection);
        const start = text.length;
        text += token;
        chips.push({ selection, selectionId: selection.id, token, start, end: text.length, compareRevision: context.compareRevision });
        text += ' ';
    }
    return { text, chips };
}

export function refreshEvidence(value: EditorValue, context: SelectionContext): EditorValue {
    let changed = false;
    const chips = value.chips.map(chip => {
        const selection = snapshotIfChanged(chip.selection, context, chip.compareRevision);
        if (chip.selection === selection) return chip;
        changed = true;
        return { ...chip, selection };
    });
    return changed ? { ...value, chips } : value;
}

function inferRange(old: string, text: string, cursor: number | undefined, chips: ComposerChip[]): [number, number] {
    // An IME may keep selectionStart at the start of the composition, not after the inserted text.
    const limit = Math.min(old.length, text.length);
    let prefix = 0;
    let suffix = 0;
    while (prefix < limit && old[prefix] === text[prefix]) prefix++;
    while (suffix < limit && old[old.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++;
    if (prefix + suffix <= limit) return [prefix, old.length - suffix];

    // Overlapping matches allow the same edit at multiple positions. Only then use the caret.
    const delta = text.length - old.length;
    const deleted = Math.max(-delta, 0);
    const low = limit - suffix;
    const high = prefix;
    const hint = cursor === undefined ? high : Math.max(low, Math.min(high, cursor - Math.max(delta, 0)));
    const candidates = [hint, high, low];
    for (const { start, end } of chips) candidates.push(start, end, start - deleted, end - deleted);

    let best = hint;
    let bestDistance = Infinity;
    let fewestRemoved = Infinity;
    for (const start of candidates) {
        const distance = Math.abs(start - hint);
        if (start < low || start > high || distance > bestDistance) continue;
        const end = start + deleted;
        const touched = chips.filter(chip => start < chip.end && end > chip.start);
        if (touched.some(chip => start > chip.start || end < chip.end)) continue;
        if (distance === bestDistance && touched.length >= fewestRemoved) continue;
        best = start;
        bestDistance = distance;
        fewestRemoved = touched.length;
        if (distance === 0) break;
    }
    return [best, best + deleted];
}

export function editSelectionText(previous: EditorValue, text: string, cursor?: number, replacedRange?: [number, number]): EditorValue {
    const { text: old, chips } = previous;
    if (!chips.length) return { text, chips };
    const delta = text.length - old.length;
    const [from, to] = replacedRange ?? [-1, -1];
    const exact = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to && to <= old.length &&
        to + delta >= from && text.startsWith(old.slice(0, from)) && text.endsWith(old.slice(to));
    if (old === text && (!exact || from === to)) return previous;
    const [start, end] = exact ? [from, to] : inferRange(old, text, cursor, chips);
    const [left, right] = atomicRange(chips, start, end);
    // Without the original selection, shared replacement text may belong to the user.
    if ((left !== start || right !== end) && (exact || start === end || end + delta === start)) {
        text = old.slice(0, left) + text.slice(start, end + delta) + old.slice(right);
    }
    const shift = text.length - old.length;
    const result: ComposerChip[] = [];
    for (const chip of chips) {
        if (chip.end <= left) result.push(chip);
        else if (chip.start >= right) result.push({ ...chip, start: chip.start + shift, end: chip.end + shift });
    }
    return { text, chips: result };
}

export function atomicRange(chips: ComposerChip[], start: number, end: number, key?: string): [number, number] {
    for (const chip of chips) {
        if (start !== end) {
            if (start < chip.end && end > chip.start) {
                start = Math.min(start, chip.start);
                end = Math.max(end, chip.end);
            }
            continue;
        }
        const inside = chip.start < start && start < chip.end;
        if ((key === 'Backspace' && (inside || start === chip.end)) || (key === 'Delete' && (inside || start === chip.start))) {
            return [chip.start, chip.end];
        }
        if (inside) {
            const target = start - chip.start < chip.end - start ? chip.start : chip.end;
            return [target, target];
        }
    }
    return [start, end];
}

export function freezeSelectionPrompt(value: EditorValue, context?: SelectionContext): SelectionPrompt {
    const current = context ? refreshEvidence(value, context) : value;
    const selections = captureBatch(current.chips.map(c => c.selection));
    let position = 0;
    const attachments = current.chips.map(({ selectionId, token, start, end, selection }) => {
        if (selectionId !== selection.id || !Number.isInteger(start) || !Number.isInteger(end) || start < position ||
            end > value.text.length || token !== selectionToken(selection) || value.text.slice(start, end) !== token) {
            throw new SelectionError('changed');
        }
        position = end;
        return { selectionId, token, start, end };
    });
    return {
        protocolVersion: SELECTION_PROTOCOL_VERSION,
        sendId: selectionId(),
        selections,
        attachments,
        ambientContext: context && { ...context.ambient },
    };
}

// Reserve exact offsets before recovering legacy or whitespace-shifted display metadata.
export function historyRanges(text: string, refs: readonly InlineRef[]): {
    ranges: Array<{ ref: InlineRef; start: number; end: number }>; extra: InlineRef[];
} {
    const ranges: Array<{ ref: InlineRef; start: number; end: number }> = [];
    const extra: InlineRef[] = [];
    const legacy: InlineRef[] = [];
    const available = (a: number, b: number): boolean => !ranges.some(r => r.start < b && r.end > a);
    for (const ref of refs) {
        if (!ref || (ref.token != null && typeof ref.token !== 'string') ||
            (ref.title != null && typeof ref.title !== 'string') || (!ref.token && !ref.title)) continue;
        const { start, end } = ref;
        if (start === undefined || end === undefined) legacy.push(ref);
        else if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= text.length &&
            (!ref.token || text.slice(start, end) === ref.token) && available(start, end)) ranges.push({ ref, start, end });
        else if (ref.token) legacy.push(ref);
        else extra.push(ref);
    }
    for (const ref of legacy) {
        const token = ref.token?.length ? ref.token : `# ${ref.title}`;
        let start = -1;
        for (let i = text.indexOf(token); i !== -1; i = text.indexOf(token, i + 1)) {
            if (!available(i, i + token.length)) continue;
            if (start !== -1) {
                start = -1;
                break;
            }
            start = i;
        }
        if (start < 0) extra.push(ref);
        else ranges.push({ ref, start, end: start + token.length });
    }
    return { ranges: ranges.sort((a, b) => a.start - b.start), extra };
}

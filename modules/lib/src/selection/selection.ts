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
import type { SelectionContext, SelectionSource, SelectionTarget, UiSelection } from './types';

export const SELECTION_PROTOCOL_VERSION = 2;
export const MAX_SELECTIONS = 12;
export const MAX_SELECTION_BYTES = 24 * 1024;
export const MAX_COMPOSITE_LOCATORS = 50;
export const MAX_STABLE_KEY_LOCATORS = 200;

export type SelectionErrorDetail =
    | 'unsupportedLane' | 'laneNotReady'
    | 'parsingNotReady' | 'timeRangeInvalid' | 'timeOutOfRange' | 'sliceMissingField' | 'sliceSourceMismatch'
    | 'boxSelectionInvalid' | 'tooManyLanes' | 'tooManyThreads' | 'payloadTooLarge' | 'duplicateSelection';

export class SelectionError extends Error {
    constructor(readonly reason: 'tooLarge' | 'invalid' | 'changed' | 'unavailable' | 'tooMany', readonly detail?: SelectionErrorDetail) {
        super(reason);
    }
}

export function selectionErrorI18nKey(error: unknown): string {
    if (!(error instanceof SelectionError)) return 'lib:selection.invalid';
    return error.detail ? 'lib:selection.reasons.' + error.detail : 'lib:selection.' + error.reason;
}

export function selectionId(): string {
    return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

const physicalPath = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:home|workspace|data|tmp|Users|mnt|var)\/)[^\s,;，；]*|\/[^\s,;，；]+\.(?:json|db|bin|pkl|sqlite|csv|trace)\b/gi;

export function selectionTitle(value: string): string {
    const clean = value.replace(physicalPath, '[file]').replace(/\s+/g, ' ').trim();
    return clean.length <= 250 ? clean : clean.slice(0, 249).replace(/[\ud800-\udbff]$/, '') + '…';
}

export function selectionToken(item: Pick<UiSelection, 'title'>): string {
    return '# ' + selectionTitle(item.title);
}

export function selectionBytes(value: unknown): number {
    const json = JSON.stringify(value);
    return typeof TextEncoder === 'undefined' ? new Blob([json]).size : new TextEncoder().encode(json).length;
}

function requireValid(valid: unknown): asserts valid {
    if (!valid) throw new SelectionError('invalid');
}

function decimal(value: unknown): bigint {
    requireValid(typeof value === 'string' && /^-?\d{1,19}$/.test(value));
    const n = BigInt(value);
    requireValid(BigInt.asIntN(64, n) === n);
    return n;
}

function address(value: string): bigint {
    requireValid(typeof value === 'string' && /^(?:0x[0-9a-f]{1,16}|\d{1,20})$/i.test(value));
    const n = BigInt(value);
    requireValid(BigInt.asUintN(64, n) === n);
    return n;
}

function validateId(key: string, value: unknown): void {
    if (/^(rowid|timestamp|levelId)$/i.test(key)) decimal(value);
    if (/^(pid|tid|rankId|flowId)$/i.test(key)) requireValid(typeof value === 'string');
}

export function isInternalField(key: string): boolean {
    return /^(?:__proto__|constructor|prototype|detailId|allowedRoots|selectionTurnRef)$/i.test(key.trim());
}

const named = (s: string): boolean => typeof s === 'string' && Boolean(s.trim()) && s.length <= 256;
const count = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

function validateEvidence({ evidence, source }: UiSelection): void {
    if (!evidence) return;
    const target = ({ targetIndex }: { targetIndex?: number }): void => {
        if (targetIndex !== undefined) requireValid(count(targetIndex) && targetIndex < source.targets.length);
    };
    const validClock = (clock?: string): boolean => clock === undefined || clock === 'host' || clock === 'device';
    const { lanes = [], flow, selectedText, freeAttribution: free } = evidence;
    if (lanes.length > 64) throw new SelectionError('tooLarge', 'tooManyLanes');
    for (const lane of lanes) {
        target(lane);
        requireValid(named(lane.laneKey) && validClock(lane.clock));
        if ((lane.threads?.length ?? 0) > 64) throw new SelectionError('tooLarge', 'tooManyThreads');
        for (const thread of lane.threads ?? []) {
            target(thread);
            requireValid(named(thread.pid) && named(thread.tid) && validClock(thread.clock));
        }
    }
    if (flow) {
        target(flow.from);
        target(flow.to);
    }
    if (selectedText) {
        const { startLine, selectedStartLine, selectedEndLine, endLine } = selectedText;
        let previous = 1;
        for (const line of [startLine, selectedStartLine, selectedEndLine, endLine]) {
            if (line === undefined) continue;
            requireValid(Number.isSafeInteger(line) && line >= previous);
            previous = line;
        }
    }
    if (free) {
        for (const ns of [free.rawStartNs, free.rawEndNs, free.totalFreeNs]) {
            if (ns !== undefined) decimal(ns);
        }
        for (const candidate of free.candidates) {
            target(candidate);
            if (candidate.startNs !== undefined) decimal(candidate.startNs);
            if (candidate.durationNs !== undefined) requireValid(decimal(candidate.durationNs) >= BigInt(0));
        }
    }
}

function validateShape(item: UiSelection): void {
    requireValid([item.id, item.title, item.module, item.viewKey].every(named));
    requireValid(item.variant === undefined || named(item.variant));
    requireValid(Array.isArray(item.source?.targets) && item.scope);
    requireValid(item.evidenceState === 'snapshot' || (item.evidenceState === 'live' && item.source.targets.length));
    const { locators = [], rows, scope, source } = item;
    requireValid(['pending', 'ready', 'failed', 'unknown'].includes(source.parseState));
    requireValid(['db', 'text', 'bin', 'pkl', 'mixed', 'unknown'].includes(source.dataFormat));
    requireValid(['explicit', 'all_filtered', 'range', 'point', 'view_only'].includes(scope.mode));
    for (const value of [scope.totalCount, scope.selectedCount, scope.retainedCount, source.scopeVersion]) {
        if (value !== undefined) requireValid(count(value));
    }
    for (const t of source.targets) {
        requireValid(named(t.projectKey) && count(t.generation));
        requireValid(['primary', 'baseline', 'comparison', 'cluster', 'aux'].includes(t.role));
    }
    for (const clause of scope.filterClauses ?? []) {
        requireValid(named(clause.field) && !isInternalField(clause.field) && !/^(?:callStack|pythonStack|cStack)/i.test(clause.field));
    }
    if (locators.length > MAX_STABLE_KEY_LOCATORS) throw new SelectionError('tooLarge');
    let stableKey: string | undefined;
    for (const row of locators) {
        const keys = Object.keys(row).filter(key => key !== 'targetIndex');
        requireValid(keys.length && Object.values(row).every(v => ['string', 'number', 'boolean'].includes(typeof v)));
        if (row.targetIndex !== undefined) requireValid(Number.isInteger(row.targetIndex) && row.targetIndex >= 0 && row.targetIndex < source.targets.length);
        if (locators.length <= MAX_COMPOSITE_LOCATORS) continue;
        stableKey ??= keys[0];
        const value = row[stableKey];
        if (keys.length !== 1 || keys[0] !== stableKey || !/^(?:id|rowid|\w+Id|\w+_id|key|pc)$/i.test(stableKey) ||
            typeof value !== 'string' || !value.trim() || value.length > 256) throw new SelectionError('tooLarge');
    }
    for (const { low, high } of scope.addressRanges ?? []) requireValid(address(low) <= address(high));
    if (scope.timeRange) {
        const { startNs, endNs, hostOffsetNs, deviceOffsetNs } = scope.timeRange;
        requireValid(decimal(startNs) <= decimal(endNs));
        if (hostOffsetNs !== undefined) decimal(hostOffsetNs);
        if (deviceOffsetNs !== undefined) decimal(deviceOffsetNs);
    }
    validateEvidence(item);
    if (!rows) return;
    requireValid(scope.mode !== 'all_filtered');
    requireValid(rows.columns.length <= 256 && rows.columns.every(c => named(c.key) && !isInternalField(c.key)));
    for (const row of rows.values) {
        requireValid(row.length === rows.columns.length);
        row.forEach((value, index) => {
            requireValid(value === null || ['string', 'number', 'boolean'].includes(typeof value));
            if (value !== null && value !== '') validateId(rows.columns[index].key, value);
        });
    }
    for (const [key, state] of Object.entries(rows.cellStates ?? {})) {
        const [r, c] = key.split(':').map(Number);
        requireValid(/^\d+:\d+$/.test(key) && r < rows.values.length && c < rows.columns.length && ['missing', 'uncollected', 'na'].includes(state));
    }
}

// Remove only surrounding lines. A byte slice could bisect a character or silently lose selected code.
function trimSourceContext(item: UiSelection): void {
    const snippet = item.evidence?.selectedText;
    if (!snippet) return;
    const { startLine, selectedStartLine, selectedEndLine, endLine } = snippet;
    if (!startLine || !selectedStartLine || !selectedEndLine || !endLine) return;
    const lines: string[] = snippet.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    if (snippet.text.endsWith('\n') && lines.length === endLine - startLine) lines.push('');
    if (lines.length !== endLine - startLine + 1 || selectedStartLine < startLine ||
        selectedStartLine > selectedEndLine || selectedEndLine > endLine) return;
    const before = selectedStartLine - startLine;
    const after = endLine - selectedEndLine;
    const retain = (radius: number): void => {
        const left = Math.max(0, before - radius);
        const right = Math.max(0, after - radius);
        Object.assign(snippet, {
            text: lines.slice(left, lines.length - right).join(''),
            startLine: startLine + left,
            endLine: endLine - right,
            contextTrimmed: true,
        });
    };
    let low = 0;
    let high = Math.max(before, after);
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        retain(mid);
        if (selectionBytes(item) <= MAX_SELECTION_BYTES) low = mid;
        else high = mid - 1;
    }
    retain(low);
}

export type SelectionInput = Omit<UiSelection, 'id' | 'evidenceState'> & Partial<Pick<UiSelection, 'id' | 'evidenceState'>>;

export function buildSelection(input: SelectionInput): UiSelection {
    const value = { ...input, id: input.id ?? selectionId(), evidenceState: input.evidenceState ?? 'live', title: selectionTitle(input.title) };
    const item = JSON.parse(JSON.stringify(value, (key, field: unknown) => {
        if (isInternalField(key)) return undefined;
        if (/^(?:callStack|pythonStack|cStack)/i.test(key) &&
            !(typeof field === 'string' && /^(?:available|unavailable|present|absent|missing|empty|uncollected|collected|unknown|na|not_collected|none|hidden)$/i.test(field))) return undefined;
        if (typeof field === 'number') requireValid(Number.isFinite(field) && (!Number.isInteger(field) || Number.isSafeInteger(field)));
        if (typeof field === 'bigint') field = String(field);
        if (Array.isArray(field) && field.length > 512) throw new SelectionError('tooLarge');
        if (field !== null && field !== undefined) validateId(key, field);
        return field;
    })) as UiSelection;
    validateShape(item);
    if (selectionBytes(item) > MAX_SELECTION_BYTES) trimSourceContext(item);
    if (selectionBytes(item) > MAX_SELECTION_BYTES) throw new SelectionError('tooLarge', 'payloadTooLarge');
    return item;
}

export function serializeSelection(input: SelectionInput): string {
    return JSON.stringify(buildSelection(input));
}

export function captureBatch(items: UiSelection[]): UiSelection[] {
    if (items.length > MAX_SELECTIONS) throw new SelectionError('tooMany');
    requireValid(items.length > 0 && new Set(items.map(s => s.id)).size === items.length);
    return items.map(buildSelection);
}

export function selectionSource(context: SelectionContext, options: Partial<SelectionTarget> = {}): SelectionSource {
    const byRole = options.role === 'baseline'
        ? context.ambient.baselineProjectKey
        : options.role === 'comparison' ? context.comparisonProjectKey : context.ambient.activeProjectKey;
    if ((options.role === 'baseline' || options.role === 'comparison') && options.projectKey && options.projectKey !== byRole) {
        throw new SelectionError('changed');
    }
    const projectKey = options.projectKey ?? byRole;
    const project = context.projects.find(p => p.projectKey === projectKey);
    if (!project || (options.generation !== undefined && options.generation !== project.generation)) throw new SelectionError('changed');
    const { generation, dataFormat, parseState, selectedClusterPath } = project;
    return {
        scopeVersion: context.scopeVersion,
        dataFormat,
        parseState,
        selectedClusterPath,
        targetScope: 'single',
        targets: [{ role: 'primary', ...options, projectKey: project.projectKey, generation }],
    };
}

// Target order is stable: locators, lanes and flow endpoints refer to this array
// by index. Never deduplicate equal rank IDs from two different projects.
export function multiSelectionSource(
    context: SelectionContext, targets: ReadonlyArray<Partial<SelectionTarget>>,
    targetScope: 'multi' | 'compare' | 'cluster' | 'all' = 'multi',
): SelectionSource {
    requireValid(targets.length > 0);
    if (targetScope === 'compare') {
        requireValid(targets.some(t => t.role === 'baseline') && targets.some(t => t.role === 'comparison'));
    }
    const sources = targets.map(t => selectionSource(context, t));
    const first = sources[0];
    const states = new Set(sources.map(s => s.parseState));
    return {
        targetScope,
        scopeVersion: context.scopeVersion,
        targets: sources.map(s => s.targets[0]),
        dataFormat: sources.every(s => s.dataFormat === first.dataFormat) ? first.dataFormat : 'mixed',
        parseState: states.has('failed') ? 'failed' : states.has('pending') ? 'pending' : states.has('unknown') ? 'unknown' : 'ready',
        selectedClusterPath: sources.every(s => s.selectedClusterPath === first.selectedClusterPath) ? first.selectedClusterPath : undefined,
    };
}

export function snapshotIfChanged(item: UiSelection, context: SelectionContext, compareRevision: number): UiSelection {
    if (item.evidenceState === 'snapshot') return item;
    const missing = item.source.targets.some(target => !context.projects.some(project =>
        project.projectKey === target.projectKey && project.generation === target.generation));
    const compared = item.source.targetScope === 'compare' ||
        item.source.targets.some(target => target.role === 'baseline' || target.role === 'comparison');
    return missing || (compared && compareRevision !== context.compareRevision) ? { ...item, evidenceState: 'snapshot' } : item;
}

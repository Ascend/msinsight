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
import i18n from 'i18next';
import {
    viewLabel, buildSelection, getSelectionContext, getSelectionSession, multiSelectionSource, selectionSource, selectionTitle,
    SelectionError, type SelectionErrorDetail, type SelectionLocator, type SelectionSource, type SelectionTarget, type UiSelection, type SelectionScope,
} from '@insight/lib/selection';
import { getCardFlowSourceDbPaths, type CounterMetaData, type ThreadMetaData } from '../entity/data';
import type { SelectedDataType, Session } from '../entity/session';
import { getCardSideOffset, getOffsetSide, getTimeOffset } from '../insight/units/offset';

interface Card { cardId: string; dbPath?: string }
type Lane = Card & Partial<ThreadMetaData & CounterMetaData>;
type Unit = Session['selectedUnits'][number];

// Pinned rows and the main list may show the same lane. Resolve the actual row, even when the selection is locked.
export const laneHeaders = new WeakMap<Element, { session: Session; unit: Unit }>();

function valid(condition: unknown, detail: SelectionErrorDetail): asserts condition {
    if (!condition) throw new SelectionError('invalid', detail);
}

function ns(value: number): string {
    valid(Number.isFinite(value), 'timeRangeInvalid');
    const rounded = Math.round(value);
    valid(Number.isSafeInteger(rounded), 'timeOutOfRange');
    return String(rounded);
}

function isInt64(value: unknown): value is string {
    if (typeof value !== 'string' || !/^-?\d{1,19}$/.test(value)) return false;
    const time = BigInt(value);
    return BigInt.asIntN(64, time) === time;
}

function addTime(start: string, delta: string): string {
    const time = BigInt(start) + BigInt(delta);
    valid(BigInt.asIntN(64, time) === time, 'timeOutOfRange');
    return String(time);
}

function rawTime(session: Session, relative: number): string {
    valid(isInt64(session.startTime), 'parsingNotReady');
    return addTime(session.startTime, ns(relative));
}

// cardId may be a file name/path. It is not a logical rank in that case.
function rank(cardId: string): string | undefined {
    return /[\\/]|\.(db|json|bin|sqlite|trace)$/i.test(cardId) ? undefined : cardId;
}

function timelineSource(session: Session, cards: Card[], overlap = false): SelectionSource {
    const context = getSelectionContext();
    const active = context.projects.find(p => p.projectKey === context.ambient.activeProjectKey);
    if (session.projectName && active?.projectName !== session.projectName) throw new SelectionError('changed');
    const roots = session.units.flatMap(unit => unit.name === 'Root' ? unit.children ?? [] : [unit]);
    const registered = Array.from(session.rankCardInfoMap?.values() ?? []);
    const targets: Array<Partial<SelectionTarget>> = [];
    let pending = false;
    for (const { cardId, dbPath } of cards) {
        valid(cardId, 'sliceMissingField');
        const units = roots.filter(unit => unit.metadata?.cardId === cardId);
        const paths = new Set(units.flatMap(unit => overlap
            ? getCardFlowSourceDbPaths(unit, cardId)
            : typeof unit.metadata.dbPath === 'string' ? [unit.metadata.dbPath] : []));
        const path = dbPath?.length ? dbPath : (paths.size === 1 ? [...paths][0] : undefined);
        const matching = registered.filter(c => c.rankInfo.rankId === cardId && c.dbPath === path);
        const merged = overlap && (paths.size > 1 || new Set(registered
            .filter(c => c.rankInfo.rankId === cardId).map(c => c.dbPath)).size > 1);
        const base = session.baselineCardInfo;
        const baseline = cardId.startsWith('Baseline_') || (base && (base.cardId ?? base.rankId) === cardId && base.dbPath === path);
        const rankId = rank(baseline && base ? base.rankId : cardId);
        const unverified = merged || !rankId || !path || matching.length !== 1 || !paths.has(path) ||
            units.length !== 1 || units[0].phase !== 'download';
        pending ||= units.some(unit => unit.isParseLoading);
        targets.push({
            rankId,
            role: baseline ? 'baseline' : context.ambient.compareEnabled ? 'comparison' : 'primary',
            deviceId: matching.length === 1 ? matching[0].rankInfo.deviceId : undefined,
            sourceHint: path && path !== cardId ? path : undefined,
            merged,
            unverified,
        });
    }
    const source = targets.length === 1 ? selectionSource(context, targets[0]) : multiSelectionSource(context, targets);
    // A mixed project can still have a single, physically identified card.
    if (targets.length === 1 && !targets[0].unverified && ['mixed', 'unknown'].includes(source.dataFormat)) {
        const path = targets[0].sourceHint ?? '';
        const card = registered.find(c => c.dbPath === path && c.rankInfo.rankId === cards[0].cardId);
        if (/(?:^|[\\/_])mindstudio_insight_data\.db$/i.test(path) && !card?.isFullDb) source.dataFormat = 'text';
        else if (card?.isFullDb && /\.(db|sqlite3?)$/i.test(path)) source.dataFormat = 'db';
    }
    if (pending && source.parseState !== 'failed') source.parseState = 'pending';
    else if (source.parseState === 'ready' && targets.some(t => t.unverified)) source.parseState = 'unknown';
    return source;
}

function physicalVariant(source: SelectionSource, key: string): string | undefined {
    if (source.dataFormat === 'db') return 'native_db';
    if (source.dataFormat === 'text' && !['timeline.metadata', 'timeline.hostRuntime', 'timeline.deviceTask'].includes(key)) return 'materialized_db';
    if (source.dataFormat === 'bin' && key === 'timeline.slice') return 'bin_tlv';
    return undefined;
}

function offsets(session: Session, cardId: string): { hostOffsetNs: string; deviceOffsetNs: string } {
    return {
        hostOffsetNs: ns(getCardSideOffset(session, cardId, 'host')),
        deviceOffsetNs: ns(getCardSideOffset(session, cardId, 'device')),
    };
}

function sliceKey(meta: string, tid: string): string {
    switch (meta) {
        case 'PYTORCH_API': case 'Python': return 'timeline.python';
        case 'PYTORCH_API_PYTHON_STACK': return 'timeline.pythonStack';
        case 'CANN_API': case 'CANN': return 'timeline.cann';
        case 'MSTX_EVENTS': return 'timeline.mstx';
        case 'OSRT_API': case 'GC_RECORD': return 'timeline.hostRuntime';
        case 'CCU': case 'DPU': return 'timeline.deviceTask';
        case 'HCCL': return tid.endsWith('group') ? 'timeline.hccl' : 'timeline.hcclTask';
        case 'OVERLAP_ANALYSIS': return 'timeline.systemView.overlap';
        case 'STEP': case 'Step': case 'STEP_TIME': return 'timeline.step';
        default: return 'timeline.slice';
    }
}

function sliceFields(data: SelectedDataType, lane?: Lane): { cardId: string; metaType: string; pid: string; tid: string } | undefined {
    const cardId = data.cardId?.length ? data.cardId : lane?.cardId;
    const metaType = data.metaType?.length ? data.metaType : lane?.metaType;
    const pid = data.processId || lane?.processId;
    const merged = Boolean(lane?.threadIdList?.length) || Boolean(lane?.threadSourceList?.length);
    const tid = lane?.threadId && !(merged && data.threadId) ? lane.threadId : data.threadId;
    if (cardId && metaType && pid && tid && data.id != null && data.id !== '' && data.duration >= 0) {
        return { cardId, metaType, pid, tid };
    }
    return undefined;
}

function laneGuard(unit: Session['selectedUnits'][number]): () => boolean {
    const lane = unit.metadata as Lane;
    if (!lane) return () => unit.metadata === lane;
    const { cardId, dbPath, metaType, processId, threadId, offsetSide } = lane;
    return () => unit.metadata === lane && lane.cardId === cardId && lane.dbPath === dbPath && lane.metaType === metaType &&
        lane.processId === processId && lane.threadId === threadId && lane.offsetSide === offsetSide;
}

// Keep identity stable while threadDetail fills in rawStartTime and hardware IDs.
function sliceGuard(session: Session): (() => boolean) | undefined {
    const { selectedData: data, selectedDataUnit: unit } = session;
    if (!unit?.metadata || !data || !sliceFields(data, unit.metadata as Lane)) return;
    const sameLane = laneGuard(unit);
    const { id, cardId, dbPath, metaType, processId, threadId, startTime, duration, depth, timestamp, offsetSide } = data;
    return () => session.selectedData === data && session.selectedDataUnit === unit && sameLane() &&
        data.id === id && data.cardId === cardId && data.dbPath === dbPath && data.metaType === metaType &&
        data.processId === processId && data.threadId === threadId && data.startTime === startTime &&
        data.duration === duration && data.depth === depth && data.timestamp === timestamp && data.offsetSide === offsetSide;
}

function rangeGuard(session: Session): (() => boolean) | undefined {
    const { selectedRange: range, sliceSelection: box } = session;
    if (!range || !(range[0] < range[1]) || !range.every(Number.isFinite)) return;
    const [start, end] = range;
    const sameRange = (): boolean => range[0] === start && range[1] === end;
    if (box.active) {
        const { targetUnit, rangeOfLevels: [low, high] } = box;
        if (box.selecting || targetUnit?.name !== 'Thread' || !targetUnit.metadata?.cardId ||
            !(low >= 0 && Number.isFinite(high) && Math.ceil(low) <= Math.floor(high))) return;
        const sameLane = laneGuard(targetUnit);
        return () => sameRange() && !box.selecting && box.targetUnit === targetUnit && sameLane() &&
            box.rangeOfLevels[0] === low && box.rangeOfLevels[1] === high;
    }
    const lanes = session.selectedUnits.map(unit => ({ unit, matches: laneGuard(unit) }));
    return () => sameRange() && session.selectedUnits.length === lanes.length &&
        lanes.every(({ unit, matches }, i) => unit === session.selectedUnits[i] && matches());
}

export function timelineContextGuard(session: Session): (() => boolean) | undefined {
    const owner = getSelectionSession();
    if (!owner?.draftId || !owner.generation) return;
    const { context, draftId, generation } = owner;
    const { scopeVersion, ambient: { activeProjectKey } } = context;
    const project = context.projects.find(p => p.projectKey === activeProjectKey);
    const { projectName, startTime } = session;
    if (!project || project.projectName !== projectName) return;
    const projectGeneration = project.generation;
    return () => owner === getSelectionSession() && owner.draftId === draftId && owner.generation === generation &&
        owner.context === context && context.scopeVersion === scopeVersion && context.ambient.activeProjectKey === activeProjectKey &&
        context.projects.find(p => p.projectKey === activeProjectKey) === project && project.generation === projectGeneration &&
        project.projectName === projectName && session.projectName === projectName && session.startTime === startTime;
}

export function timelineCapture(session: Session, sameContext = timelineContextGuard(session)): (() => UiSelection[]) | undefined {
    if (!sameContext) return;
    const { sliceSelection: box, selectedRange } = session;
    // A range can coexist with the previous slice. Never fall back to it for an empty box.
    const { active } = box;
    const isRange = active || selectedRange !== undefined;
    const matches = isRange ? rangeGuard(session) : sliceGuard(session);
    if (!matches) return;
    return () => {
        if (!sameContext() || session.sliceSelection !== box || box.active !== active || session.selectedRange !== selectedRange || !matches()) {
            throw new SelectionError('changed');
        }
        return isRange ? captureRange(session) : [slice(session)];
    };
}

export function slice(session: Session): UiSelection {
    const data = session.selectedData;
    const lane = session.selectedDataUnit?.metadata as Lane | undefined;
    const fields = data && sliceFields(data, lane);
    valid(data && fields, 'sliceMissingField');
    const { cardId, metaType, pid, tid } = fields;
    let dbPath = data.dbPath?.length ? data.dbPath : lane?.dbPath;
    if (lane?.threadSourceList?.length) {
        // Never use the representative database to break a tie between merged sources.
        const matches = lane.threadSourceList.filter(t => t.cardId === cardId && (t.processId ?? lane.processId) === pid &&
            t.threadId === tid && (!data.dbPath || t.dbPath === data.dbPath));
        valid(matches.length === 1 && matches[0].dbPath, 'sliceSourceMismatch');
        dbPath = matches[0].dbPath;
    } else {
        valid((!lane?.cardId || cardId === lane.cardId) && (!lane?.dbPath || lane.dbPath === dbPath), 'sliceSourceMismatch');
        valid(metaType !== 'TEXT' || ((!data.threadId || data.threadId === tid) && (!lane?.processId || lane.processId === pid)),
            'sliceSourceMismatch');
    }
    const clock = getOffsetSide(metaType, data.offsetSide ?? lane?.offsetSide);
    const offset = getCardSideOffset(session, cardId, clock);
    const relative = data.timestamp ?? data.startTime + offset;
    const rawStart = typeof data.rawStartTime === 'string' ? data.rawStartTime.trim() : '';
    const hasRawStart = isInt64(rawStart);
    const startNs = hasRawStart ? rawStart : rawTime(session, relative);
    const durationNs = ns(data.duration);
    const viewKey = metaType === 'TEXT' && /^ProfilerStep#\d+$/.test(data.name) ? 'timeline.step' : sliceKey(metaType, tid);
    const source = timelineSource(session, [{ cardId, dbPath }], metaType === 'OVERLAP_ANALYSIS');
    const locator: SelectionLocator = {
        id: String(data.id),
        name: data.name,
        metaType,
        pid,
        tid,
        depth: data.depth,
        durationNs,
        rawStartTimeNs: startNs,
    };
    if (!hasRawStart || Number.isSafeInteger(Math.round(relative))) locator.relativeStartNs = ns(relative);
    if (!hasRawStart || Number.isSafeInteger(Math.round(data.startTime))) locator.displayStartNs = ns(data.startTime);
    for (const field of ['taskId', 'streamId', 'connectionId'] as const) {
        const value = (data as Partial<Record<typeof field, unknown>>)[field];
        if (typeof value === 'string' || Number.isSafeInteger(value)) locator[field] = String(value);
    }
    return buildSelection({
        module: 'timeline',
        viewKey,
        variant: physicalVariant(source, viewKey),
        source,
        note: metaType === 'Ascend Hardware' && (!hasRawStart || locator.taskId === undefined)
            ? '硬件切片详情尚未完整回填，不能仅凭界面显示时间判定切片与 TASK 记录同源。'
            : undefined,
        title: [viewLabel(viewKey), data.name].filter(Boolean).join(' · '),
        locators: [locator],
        scope: {
            mode: 'point',
            clock,
            timeRange: { startNs, endNs: addTime(startNs, durationNs), ...offsets(session, cardId), unit: 'ns' },
        },
        evidence: {
            lanes: [{
                laneKey: selectionTitle(lane?.threadName && lane.threadName !== cardId ? lane.threadName : tid),
                pid,
                tid,
                metaType,
                targetIndex: 0,
            }],
        },
    });
}

export function rangeClock(session: Session, metadata: Lane[]): { clock: 'host' | 'device'; shift: number } | undefined {
    const first = metadata[0];
    if (!first) return undefined;
    const clock = getOffsetSide(first.metaType, first.offsetSide);
    const shift = getTimeOffset(session, first);
    for (const lane of metadata) {
        if (getOffsetSide(lane.metaType, lane.offsetSide) !== clock || getTimeOffset(session, lane) !== shift) return undefined;
        for (const thread of lane.threadSourceList ?? []) {
            const side = getOffsetSide(thread.metaType ?? lane.metaType, lane.offsetSide);
            if (side !== clock || getCardSideOffset(session, thread.cardId, side) !== shift) return undefined;
        }
    }
    return { clock, shift };
}

function lanePid(lane: Lane): string | undefined {
    return lane.processId ?? (typeof lane.pid === 'string' ? lane.pid : undefined);
}

export function captureRange(session: Session): UiSelection[] {
    const range = session.selectedRange;
    const box = session.sliceSelection;
    valid(range && range[0] < range[1] && range.every(Number.isFinite), 'timeRangeInvalid');
    const start = Math.floor(range[0]);
    const end = Math.ceil(range[1]);
    if (box.active) {
        valid(!box.selecting && box.targetUnit?.name === 'Thread' && box.targetUnit.metadata?.cardId, 'boxSelectionInvalid');
        return [laneRange(session, [box.targetUnit.metadata as Lane], 'timeline.lane', start, end, 'box')];
    }

    const cards: Lane[] = [];
    const lanes: Lane[] = [];
    const counters: Lane[] = [];
    for (const unit of session.selectedUnits) {
        const m = unit.metadata as Lane;
        if (!m?.cardId) continue;
        if (unit.name === 'Card') {
            cards.push(m);
        } else if ([lanePid(m), m.threadId, m.threadIdList?.length, m.threadSourceList?.length, m.metaType, m.dataType?.length].some(Boolean)) {
            if (unit.name === 'Counter' || m.dataType?.length) counters.push(m);
            else lanes.push(m);
        }
    }
    if (!lanes.length && !counters.length && !cards.length) {
        const context = getSelectionContext();
        const active = context.projects.find(p => p.projectKey === context.ambient.activeProjectKey);
        if (!active || active.projectName !== session.projectName) throw new SelectionError('changed');
        return [buildSelection({
            module: 'timeline',
            viewKey: 'timeline.metadata',
            source: selectionSource(context, { derived: true }),
            scope: {
                mode: 'range',
                clock: 'relative',
                timeRange: { startNs: rawTime(session, start), endNs: rawTime(session, end), unit: 'ns' },
                params: { displayStartNs: ns(start), displayEndNs: ns(end) },
            },
            title: viewLabel('timeline.metadata'),
        })];
    }
    const items: UiSelection[] = [];
    if (lanes.length) items.push(laneRange(session, lanes, 'timeline.lane', start, end));
    if (counters.length) items.push(laneRange(session, counters, 'timeline.counter', start, end));
    if (!items.length) items.push(laneRange(session, cards, 'timeline.metadata', start, end));
    return items;
}

function wholeLaneKind(unit: Unit): 'lane' | 'counter' | undefined {
    const m = unit.metadata as Lane;
    if (!m?.cardId) return;
    if (['Counter', 'LLC Cache', 'Thread State'].includes(unit.name)) {
        return [m.dataType?.length, m.threadName].some(Boolean) ? 'counter' : undefined;
    }
    if (unit.name !== 'Thread') return;
    if (m.threadSourceList?.length) return 'lane';
    if (lanePid(m) && [m.threadId, m.threadIdList?.length].some(Boolean)) return 'lane';
}

function wholeLaneGuard(session: Session, unit: Unit): () => boolean {
    const sameLane = laneGuard(unit);
    const m = unit.metadata as Lane;
    const shifts = (id: string): number[] => [getCardSideOffset(session, id, 'host'), getCardSideOffset(session, id, 'device')];
    const identity = (): string => JSON.stringify([
        unit.name, m.threadName, m.pid, m.threadIdList, m.dataType, shifts(m.cardId),
        m.threadSourceList?.map(t => [t.cardId, t.dbPath, t.processId, t.threadId, t.metaType, shifts(t.cardId)]),
    ]);
    const original = identity();
    return () => sameLane() && original === identity();
}

export function wholeLaneCapture(session: Session, header: Element, sameContext: (() => boolean) | undefined): (() => UiSelection[]) | undefined {
    const row = laneHeaders.get(header);
    if (!sameContext || row?.session !== session || !wholeLaneKind(row.unit)) return;
    const selected = session.selectedUnits.includes(row.unit);
    const units = selected ? [...session.selectedUnits] : [row.unit];
    const end = session.endTimeAll;
    const guards = units.length > 64 ? [] : units.map(unit => wholeLaneKind(unit) && wholeLaneGuard(session, unit));
    return () => {
        const current = session.selectedUnits;
        if (!sameContext() || !header.isConnected || laneHeaders.get(header)?.unit !== row.unit || session.endTimeAll !== end ||
            selected !== current.includes(row.unit) || (selected && (units.length !== current.length || units.some((u, i) => u !== current[i]))) ||
            guards.some(matches => matches?.() === false)) {
            throw new SelectionError('changed');
        }
        return captureWholeLanes(session, units);
    };
}

export function captureWholeLanes(session: Session, units: Unit[]): UiSelection[] {
    const end = session.endTimeAll;
    valid(session.phase === 'download' && isInt64(session.startTime) && end !== undefined && Number.isFinite(end) && end > 0, 'laneNotReady');
    valid(units.length, 'unsupportedLane');
    if (units.length > 64) throw new SelectionError('tooLarge', 'tooManyLanes');
    const lanes: Lane[] = [];
    const counters: Lane[] = [];
    for (const unit of units) {
        const kind = wholeLaneKind(unit);
        valid(kind, 'unsupportedLane');
        valid(!unit.isParseLoading && !unit.isWaitingParseSuccessEvent, 'laneNotReady');
        (kind === 'counter' ? counters : lanes).push(unit.metadata as Lane);
    }
    const items: UiSelection[] = [];
    if (lanes.length) items.push(laneRange(session, lanes, 'timeline.lane', 0, Math.ceil(end), 'wholeLane'));
    if (counters.length) items.push(laneRange(session, counters, 'timeline.counter', 0, Math.ceil(end), 'wholeLane'));
    valid(items.every(item => item.source.parseState !== 'pending' && item.source.parseState !== 'failed'), 'laneNotReady');
    return items;
}

function laneRange(session: Session, metadata: Lane[], viewKey: string, start: number, end: number,
    kind: 'range' | 'box' | 'wholeLane' = 'range'): UiSelection {
    if (metadata.length > 64) throw new SelectionError('tooLarge', 'tooManyLanes');
    const cards: Card[] = [];
    const index = (card: Card): number => {
        valid(card.cardId, 'sliceMissingField');
        const position = cards.findIndex(c => c.cardId === card.cardId && c.dbPath === card.dbPath);
        return position >= 0 ? position : cards.push(card) - 1;
    };
    const lanes = metadata.map(m => {
        const pid = lanePid(m);
        const targetIndex = index(m);
        const clock = getOffsetSide(m.metaType, m.offsetSide);
        if ((m.threadSourceList?.length ?? 0) > 64 || (m.threadIdList?.length ?? 0) > 64) {
            throw new SelectionError('tooLarge', 'tooManyThreads');
        }
        const threads = m.threadSourceList?.length
            ? m.threadSourceList.map(t => {
                const process = t.processId?.length ? t.processId : pid;
                valid(process && t.threadId, 'sliceMissingField');
                return { pid: process, tid: t.threadId, targetIndex: index(t), clock: getOffsetSide(t.metaType ?? m.metaType, m.offsetSide) };
            })
            : m.threadIdList?.map(tid => {
                valid(pid && tid, 'sliceMissingField');
                return { pid, tid, targetIndex, clock };
            });
        const name = [m.threadName, m.threadId, m.processName, pid, m.metaType].find(Boolean) ?? 'Card';
        return {
            laneKey: selectionTitle(name === m.cardId && !rank(name) ? 'Card' : name),
            targetIndex,
            clock,
            metaType: m.metaType,
            pid,
            tid: m.threadId,
            threads,
        };
    });
    const source = timelineSource(session, cards, metadata.some(m => m.metaType === 'OVERLAP_ANALYSIS'));
    const timing = rangeClock(session, metadata);
    const shift = timing?.shift ?? 0;
    const params: NonNullable<SelectionScope['params']> = { displayStartNs: ns(start), displayEndNs: ns(end) };
    if (kind === 'wholeLane') params.wholeLane = true;
    if (kind === 'box') {
        const [low, high] = session.sliceSelection.rangeOfLevels;
        valid(low >= 0 && Number.isFinite(high) && Math.ceil(low) <= Math.floor(high), 'boxSelectionInvalid');
        params.startDepth = Math.ceil(low);
        params.endDepth = Math.floor(high);
    }
    if (viewKey === 'timeline.counter') {
        params.series = metadata.flatMap(m => m.dataType ?? []);
        params.viewport = false;
    }
    if (!timing) {
        // The wire format accepts only scalars or arrays of scalars in scope.params.
        params.mixedOffsets = true;
        params.cardOffsets = cards.map((card, targetIndex) => JSON.stringify({ targetIndex, ...offsets(session, card.cardId) }));
    }
    const title = kind === 'wholeLane'
        ? [viewLabel(viewKey), i18n.t('lib:selection.fullTime'),
            cards.length === 1 && rank(cards[0].cardId) ? `Rank ${cards[0].cardId}` : undefined,
            lanes.length === 1 ? lanes[0].laneKey : i18n.t('lib:selection.laneCount', { count: lanes.length })].filter(Boolean)
        : [viewLabel(viewKey), ...lanes.map(l => l.laneKey)];
    return buildSelection({
        module: 'timeline',
        viewKey,
        source,
        scope: {
            mode: 'range',
            clock: timing?.clock ?? 'relative',
            params,
            timeRange: {
                startNs: rawTime(session, start + shift),
                endNs: rawTime(session, end + shift),
                ...(timing && offsets(session, cards[0].cardId)),
                unit: 'ns',
            },
        },
        note: timing ? undefined : '选区跨多卡偏移或混合 Host/Device 时钟，timeRange 为相对时间，查物理库时请按各卡偏移换算。',
        evidence: { lanes },
        variant: physicalVariant(source, viewKey),
        title: title.join(' · '),
    });
}

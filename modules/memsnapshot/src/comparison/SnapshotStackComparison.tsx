import { LiveBlockPicker } from './LiveBlockPicker';
import { allocationSiteLabels } from './allocationSiteLabels';
import { ComparisonSelect } from './ComparisonSelect';
import { SnapshotRoleBadge } from './SnapshotChartCard';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FrameTreePanel } from '../components/FrameTreePanel';
import { FRAME_TREE_COMMAND, type FrameTreePageRequest } from '../frameTree/types';
import { InlineRetry } from '../components/InlineRetry';
import { AimOutlined, EnterOutlined, DownOutlined, ArrowUpOutlined, ArrowDownOutlined, MinusOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, AutoComplete, Empty, Input, Segmented, Spin, Table } from 'antd';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../common/utils/utils';
import { CallStackViewer } from '../components/CallStackViewer';
import { groupAllocationSites, percentOf, stackShare, peakContributions, peakErrorDetails, matchesStackContribution, type SiteGroup, queryStackPages, type PeakContribution, type StackSample } from './stackComparison';
import type { ComparisonEvent } from './useComparisonEvent';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

const format = (bytes: bigint): string => bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? formatBytes(Number(bytes)) : `${bytes} B`;

const Delta = styled.strong`
    display: inline-flex; align-items: center; gap: 5px; justify-self: end;
    font-variant-numeric: tabular-nums; font-weight: 650; line-height: 1.4;
    .direction { display: inline-grid; place-items: center; width: 1.45em; height: 1.45em;
        border-radius: 50%; font-size: .82em; background: ${p => p.theme.bgColorLight};
        color: ${p => p.theme.textColorSecondary}; }
    &[data-direction=increase] .direction { background: ${p => p.theme.mode === 'light' ? '#fff0dd' : '#493925'};
        color: ${p => p.theme.mode === 'light' ? '#935600' : '#ffc47c'}; }
    &[data-direction=decrease] .direction { background: ${p => p.theme.mode === 'light' ? '#e2f3ef' : '#213e39'};
        color: ${p => p.theme.mode === 'light' ? '#116353' : '#8ad9c3'}; }

`;

function ChangeValue({ value, baseline }: { value: bigint; baseline?: bigint }): React.ReactElement {
    const { t } = useTranslation('leaks');
    const magnitude = value < 0n ? -value : value;
    const direction = value > 0n ? 'increase' : value < 0n ? 'decrease' : 'unchanged';
    const Icon = { increase: ArrowUpOutlined, decrease: ArrowDownOutlined, unchanged: MinusOutlined }[direction];
    return <Delta className="change-value" data-direction={direction}>
        <span className="direction" role="img" aria-label={t(`snapshotComparison.${direction}`)}><Icon aria-hidden /></span>
        <span>{baseline === undefined ? format(magnitude) : percentOf(magnitude, baseline)}</span>
    </Delta>;
}

const Section = styled.section`
    display: grid;
    gap: 16px;
    min-width: 0;
`;

const Heading = styled.header`
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 3px 10px; margin-bottom: 4px;

    h3 { margin: 0; font-size: 14px; font-weight: 600; color: ${props => props.theme.textColorPrimary}; }

`;
const EventHeader = styled.div`
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px;
    fieldset, .event-ids { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
    fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
    label, button { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; cursor: pointer; }
    label input { margin: 0; accent-color: ${p => p.theme.primaryColor}; }
    .event-ids { margin-inline-start: auto; border-inline-start: 1px solid ${p => p.theme.borderColor}; padding-inline-start: 12px; }
    .event-ids.custom-events {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 5px 12px;
        flex: 0 0 100%; margin: 0; padding: 0; border: 0;
    }
    button { border: 0; background: transparent; font: inherit; font-variant-numeric: tabular-nums;
        color: ${p => p.theme.textColorPrimary}; padding: 2px 0; }
    button:enabled:hover { color: ${p => p.theme.primaryColor}; }
    button span::before { border-radius: 50%; }
    @container (max-width: 420px) {
        .event-ids { flex-basis: 100%; padding-inline-start: 0; border: 0; }
    }
`;

const ChangeHeader = styled.header`
    border-bottom: 1px solid ${p => p.theme.borderColorLighter}; padding: 6px 0 12px;
    h2 { color: ${p => p.theme.textColorPrimary}; margin: 0 0 8px; font-size: 17px; font-weight: 700; line-height: 1.4; }
`;

const Values = styled.div`
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px;
    font-variant-numeric: tabular-nums;
    > div { display: grid; align-content: start; justify-items: start; gap: 4px; padding: 7px 10px;
        min-width: 0; border: 1px solid ${p => p.theme.borderColorLighter}; border-radius: 6px; }
    .caption { color: ${p => p.theme.textColorSecondary}; font-size: 12px; }
    .value, .change-value { font-size: 15px; font-weight: 650; justify-self: start; overflow-wrap: anywhere; }
    @container (max-width: 490px) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
`;

const Overlap = styled.svg`
    display: block; width: 100%; max-width: 500px; height: auto; margin: 4px auto 8px;
    background: var(--overview-data-surface);
    g { cursor: pointer; outline: none; }
    g[aria-pressed=true] text { font-weight: 650; }
    path { stroke: ${p => p.theme.borderColor}; stroke-width: 1; }
    g:hover path { stroke: currentColor; }
    g:focus-visible path {
        stroke: ${p => p.theme.primaryColor}; stroke-width: 2;
    }
    text { fill: ${p => p.theme.textColorPrimary}; text-anchor: middle; pointer-events: none; font-size: 12px; }
    .share { font-size: 11px; font-variant-numeric: tabular-nums; }
    @container (max-width: 420px) {
        text { font-size: 15px; }
        .share { font-size: 13px; }
    }
`;
const regions = [
    { key: 'onlyBaseline', x: 83, color: '#4f91df', path: 'M250 9 C170 -6 4 0 4 40 S170 86 250 71 C118 63 118 17 250 9Z' },
    { key: 'onlyCandidate', x: 417, color: '#a278d2', path: 'M250 9 C330 -6 496 0 496 40 S330 86 250 71 C382 63 382 17 250 9Z' },
    { key: 'sharedSites', x: 250, color: '#7987ce', path: 'M250 9 C382 17 382 63 250 71 C118 63 118 17 250 9Z' },
] as const;

// Keep a visible gap between exclusive sets when no identified stack is shared.
const disjointRegions = [
    { key: 'onlyBaseline', x: 116, color: regions[0].color, path: 'M4 40a112 34 0 1 0 224 0a112 34 0 1 0 -224 0Z' },
    { key: 'onlyCandidate', x: 384, color: regions[1].color, path: 'M272 40a112 34 0 1 0 224 0a112 34 0 1 0 -224 0Z' },
] as const;

const SiteToolbar = styled.div`
    display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 8px; align-items: center;
    @container (max-width: 380px) {
        grid-template-columns: minmax(0, 1fr);
        .ant-select { justify-self: start; }
    }
    padding-block: 8px 6px; border-top: 1px solid ${p => p.theme.borderColorLighter};
    .ant-input-affix-wrapper { min-width: 0; border-radius: 6px; }
    .ant-input-prefix { color: ${p => p.theme.textColorSecondary}; }
    + div { margin-bottom: 6px; }
`;
const MissingStackShare = styled.button`
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
    margin: 0 auto 8px; padding: 3px 8px; font: inherit; font-size: 12px;
    font-variant-numeric: tabular-nums; cursor: pointer; border: 1px solid transparent;
    border-radius: 5px; color: ${p => p.theme.textColorSecondary}; background: transparent;
    &:hover, &[aria-pressed=true] { background: ${p => p.theme.bgColorLight}; border-color: ${p => p.theme.borderColor}; }
    &:focus-visible { outline: 2px solid ${p => p.theme.primaryColor}; }
`;
const SiteRow = styled.button`
    display: grid; grid-template-columns: 12px minmax(0, 1fr) auto; align-items: center; gap: 8px;
    width: 100%; padding: 4px; border: 0; background: transparent; cursor: pointer;
    text-align: start; color: ${p => p.theme.textColorPrimary}; font: inherit;
    &:focus-visible { outline: 2px solid ${p => p.theme.primaryColor}; outline-offset: -2px; }
    > .anticon { font-size: 10px; color: ${p => p.theme.textColorSecondary}; transform: rotate(-90deg); }
    &[aria-expanded=true] > .anticon { transform: rotate(0); }
    .frames { display: grid; gap: 2px; min-width: 0; }
    .frame, .context { overflow-wrap: anywhere; }
    .frame { font-size: 14px; font-weight: 550; display: -webkit-box; -webkit-line-clamp: 2;
        -webkit-box-orient: vertical; overflow: hidden; }
    .context { font-size: 12px; color: ${p => p.theme.textColorSecondary}; }
    .change-value { border-radius: 5px; padding: 2px 7px; font-size: 12px; background: ${p => p.theme.bgColorLight};
        border: 1px solid ${p => p.theme.borderColorLighter}; }
`;

const RankTable = styled(Table<PeakContribution>)`
    min-width: 0;
    font-variant-numeric: tabular-nums;

    .ant-table {
        background: var(--overview-data-surface);
        color: ${props => props.theme.textColorPrimary};
    }
    .ant-table-container { overflow: hidden; border-radius: 7px; border: 1px solid ${p => p.theme.borderColorLighter}; }
    .ant-table-thead > tr > th,
    .ant-table-tbody > tr.ant-table-expanded-row > td {
        background: ${props => props.theme.bgColorLight};
        color: ${props => props.theme.textColorPrimary};
    }
    .ant-table-thead > tr > th,
    .ant-table-tbody > tr > td { border-bottom-color: ${props => props.theme.borderColor}; }
    .ant-table-thead > tr > th::before { display: none; }
    .ant-table-tbody > tr.ant-table-row:hover > td,
    .ant-table-row:has(button[aria-expanded="true"]) > td { background: ${props => props.theme.bgColorLight}; }

    @container (max-width: 460px) {
        .ant-table-thead > tr > th,
        .ant-table-tbody > tr > td { padding-inline: 6px; }
    }
`;

const Evidence = styled.div`
    display: grid; gap: 10px; min-width: 0;
    .sides { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: 8px; }
    .source-row { display: contents; }
    dl { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; margin: 0; }
    dl > div { display: grid; align-content: start; min-width: 0; padding: 5px 8px; border-radius: 6px;
        background: var(--overview-data-surface); border: 1px solid ${p => p.theme.borderColorLighter}; }
    dt { color: ${p => p.theme.textColorSecondary}; font-size: 12px; }
    dd { display: flex; align-items: center; justify-content: space-between; gap: 2px; min-height: 23px;
        margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    @container (max-width: 530px) {
        .sides { grid-template-columns: minmax(0, 1fr); }
        .source-row { display: grid; min-width: 0; gap: 4px; }
        dl > div { padding: 4px 5px; }
    }
`;

function StackEvidence({ stack }: { stack: string }): React.ReactElement {
    const { t } = useTranslation('leaks');
    const lines = useMemo(() => stack.trimEnd().split(/\r?\n/), [stack]);
    return <div style={{ height: Math.min(180, 48 + lines.length * 20) }}>
        <CallStackViewer initialOrder="reverse" groups={[{ key: 'stack', label: t('snapshotComparison.fullStack'), lines }]} />
    </div>;
}

interface Result {
    key: string;
    a?: StackSample;
    b?: StackSample;
    reasons: Array<{ side: 'baseline' | 'candidate'; detail: string }>;
}

export const useMosaicComparison = (a: SnapshotComparisonSide, b: SnapshotComparisonSide, enabled: boolean, targets?: ComparisonEvent[]): {
    result?: Result; loading: boolean; retry: () => void;
} => {
    const [result, setResult] = useState<Result>();
    const [attempt, setAttempt] = useState(0);
    const sourceKey = (side: SnapshotComparisonSide): unknown[] => [side.source?.path, side.source?.revision, side.deviceId];
    const key = JSON.stringify([attempt, sourceKey(a), sourceKey(b), targets?.map(target => [target.eventId, target.sliceIndex])]);
    const canRun = !!(enabled && a.source && b.source && a.deviceId && b.deviceId &&
        a.slices.length && b.slices.length && (targets ? targets.every(target => target.sliceIndex !== undefined) : a.slices.every(slice => slice.ready) && b.slices.every(slice => slice.ready)));
    useEffect(() => {
        if (!canRun || !a.source || !b.source) return;
        const controller = new AbortController();
        const queries = [a, b].map(async (side, index): Promise<StackSample> => {
            const source = side.source;
            if (!source) throw new Error('Missing snapshot');
            const target = targets?.[index];
            if (!target) return queryStackPages(source, side.deviceId, undefined, controller.signal);
            if (target.sliceIndex === undefined || target.eventId === undefined) throw new Error('Missing event window');
            return queryStackPages(source, side.deviceId, { eventId: target.eventId, sliceIndex: target.sliceIndex }, controller.signal);
        });
        void Promise.allSettled(queries).then(([left, right]) => {
            if (!controller.signal.aborted) {
                setResult({
                    key,
                    reasons: [left, right].flatMap((item, index) => item.status === 'rejected'
                        ? [{ side: index === 0 ? 'baseline' : 'candidate', detail: peakErrorDetails(item.reason) }]
                        : []),
                    a: left.status === 'fulfilled' ? left.value : undefined,
                    b: right.status === 'fulfilled' ? right.value : undefined,
                });
            }
        });
        return () => controller.abort();
    }, [key, canRun]);
    const current = canRun && result?.key === key ? result : undefined;
    return { result: current, loading: canRun && current === undefined, retry: () => setAttempt(value => value + 1) };
};

interface EventComparisonProps {
    a: SnapshotComparisonSide;
    b: SnapshotComparisonSide;
    locate: (role: 'A' | 'B', id: number, eventId: number, sliceIndex?: number) => void;
    locateEvent: (side: SnapshotComparisonSide, eventId: number) => void;
}

const Controls = styled.div`
    --overview-data-surface: ${p => p.theme.mode === 'light' ? p.theme.backgroundColor : p.theme.bgColorCommon};
    min-width: 0; container-type: inline-size;
    display: grid; grid-template-rows: auto minmax(0, 1fr);
    overflow: hidden; background: var(--overview-data-surface);
    .mode-bar { max-height: 38vh; overflow: auto; font-size: 12px; }

    .mode-bar { padding: 6px 8px; background: var(--overview-data-surface);
        border-bottom: 1px solid ${p => p.theme.borderColorLighter}; }
    .mode-content { min-height: 0; overflow: auto; scrollbar-gutter: stable; overscroll-behavior: contain; padding: 6px 8px;
        background: var(--overview-data-surface); }
    .change-value { white-space: nowrap; }

    [role="alert"] { width: 100%; }
    section, section > div { min-width: 0; }
    && .ant-segmented { background: ${p => p.theme.bgColor}; color: ${p => p.theme.textColorSecondary}; }
    && .ant-segmented-item:hover { color: ${p => p.theme.textColorPrimary}; }
    && .ant-segmented-item-selected, && .ant-segmented-thumb {
        background: ${p => p.theme.bgColorCommon}; color: ${p => p.theme.primaryColor};
        box-shadow: inset 0 0 0 1px ${p => p.theme.borderColor};
    }
    && .ant-input, && .ant-input-affix-wrapper, && .ant-select-selector {
        color: ${p => p.theme.textColorPrimary}; background: ${p => p.theme.bgColor};
        border-color: ${p => p.theme.borderColor};
    }
    && .ant-input::placeholder, && .ant-select-arrow, && .ant-input-clear-icon { color: ${p => p.theme.textColorSecondary}; }
    && .ant-input:focus, && .ant-input-affix-wrapper-focused, && .ant-select-focused .ant-select-selector {
        border-color: ${p => p.theme.primaryColor};
    }
    @container (max-width: 460px) {
        table { overflow-wrap: anywhere; }
        section { gap: 8px; }
        .ant-pagination { flex-wrap: wrap; }
        th, td { padding-inline: 4px; }
        h3 { font-size: 13px; }
    }
`;

const EventOption = styled.span`
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    white-space: nowrap; font-variant-numeric: tabular-nums;
    .event-type { padding: 0 6px; border-radius: 4px; border: 1px solid ${p => p.theme.borderColorLighter};
        background: ${p => p.theme.bgColorLight}; color: ${p => p.theme.textColorSecondary};
        font-size: 11px; font-weight: 500; line-height: 18px; }
`;

const EventForm = styled.form`
    min-width: 0; align-self: start; container: event-input / inline-size;
    .required-mark { color: ${p => p.theme.mode === 'dark' ? p.theme.dangerColorDark : p.theme.dangerColor}; font-weight: 700; }
    .event-line { display: flex; gap: 5px; align-items: center; }
    @container event-input (max-width: 300px) {
        .event-line { flex-direction: column; align-items: stretch; gap: 2px; }
    }
    .event-control { display: flex; align-items: center; flex: 1; min-width: 0; min-height: 26px;
        border: 1px solid ${p => p.theme.borderColor}; border-radius: 4px; background: var(--overview-data-surface); }
    .event-control:focus-within { border-color: ${p => p.theme.primaryColor}; }
    input { width: 100%; min-width: 0; height: 24px; box-sizing: border-box;
        padding: 0 6px; border: 0;
        font: inherit; font-variant-numeric: tabular-nums; background: var(--overview-data-surface); color: ${p => p.theme.textColorPrimary}; }
    button { min-height: 24px; padding: 2px 5px; border-radius: 4px; }
    button:focus-visible { outline: 1px solid ${p => p.theme.primaryColor}; }
    button:enabled:hover, button[aria-pressed=true] { background: ${p => p.theme.bgColorLight}; color: ${p => p.theme.primaryColor}; }
    button:disabled { cursor: default; opacity: .5; }
    .event-action { flex: none; margin-inline-end: 1px; padding-inline: 7px; font-size: 12px; color: ${p => p.theme.primaryColor}; }
    .event-action[aria-pressed=true] { background: color-mix(in srgb, currentColor 18%, transparent); }
    .event-field { display: flex; align-items: center; flex: 1; min-width: 0; position: relative; }
    .event-field[data-choices] input { padding-inline-end: 25px; }
    .event-field .ant-select { flex: 1; min-width: 0; }
    .event-field .event-chevron { position: absolute; inset-inline-end: 8px; pointer-events: none;
        font-size: 11px; color: ${p => p.theme.textColorSecondary}; }
    [role=alert] { padding: 3px 8px; }
`;

type PickOnChart = (side: SnapshotComparisonSide) => void;

function EventInput({ target, side, active, pickOnChart, cancelPick }: {
    target: ComparisonEvent; side: SnapshotComparisonSide;
    active: boolean; pickOnChart: PickOnChart; cancelPick: () => void;
}): React.ReactElement {
    const { t } = useTranslation('leaks');
    const { eventId } = target;
    const committed = String(eventId ?? '');
    const [draft, setDraft] = useState(committed);
    const [invalid, setInvalid] = useState(false);
    useEffect(() => { setDraft(committed); setInvalid(false); }, [committed, target.block, side.session, side.deviceId]);
    const inputId = React.useId();
    const role = t(side.role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate');
    const label = t('frameTree.event');
    const action = t(active ? 'snapshotComparison.cancelPick' : 'snapshotComparison.pickOnChart');
    const resetDraft = (): void => { setDraft(committed); setInvalid(false); };
    return <EventForm className="custom-target" aria-label={role} onSubmit={e => {
        e.preventDefault();
        const value = draft.trim().replace(/^#/, '');
        const id = Number(value);
        const ok = /^\d+$/.test(value) && target.valid(id);
        setInvalid(!ok);
        if (ok) {
            cancelPick();
            if (id !== target.eventId) {
                if (target.choices.some(choice => choice.id === id)) target.chooseRelated(id);
                else target.pickEvent(id);
            }
            setDraft(String(id));
        }
    }}>
        <div className="event-line">
            <label htmlFor={inputId}><SnapshotRoleBadge role={side.role} /><span className="required-mark" aria-hidden>*</span></label>
            <div className="event-control">
                <div className="event-field" data-choices={target.choices.length > 0 || undefined}>
                    <AutoComplete id={inputId} value={draft} disabled={!side.slice?.ready}
                        aria-label={`${role} · ${label}`} aria-required="true" aria-invalid={invalid} aria-describedby={invalid ? `${inputId}-error` : undefined}
                        dropdownMatchSelectWidth={false} defaultActiveFirstOption={false} filterOption={false}
                        options={(draft === committed ? target.choices : []).map(({ id, label: kind }) => {
                            const typeLabel = t(`slice.${kind}`);
                            return {
                                value: String(id),
                                'aria-label': `#${id} ${typeLabel}`,
                                label: <EventOption><span>#{id}</span><span className="event-type">{typeLabel}</span></EventOption>,
                            };
                        })}
                        onChange={value => { cancelPick(); setDraft(value); setInvalid(false); }}
                        onSelect={value => { cancelPick(); setDraft(value); setInvalid(false); target.chooseRelated(Number(value)); }}
                        onInputKeyDown={e => { if (e.key === 'Escape') resetDraft(); }}>
                        <input type="text" inputMode="numeric" placeholder={active ? label : t('snapshotComparison.enterEventIdOr')} onFocus={e => e.target.select()} />
                    </AutoComplete>
                    {target.choices.length > 0 && <DownOutlined className="event-chevron" aria-hidden />}
                </div>
                {draft !== committed && <button type="submit" title={t('snapshotComparison.applyEvent')}
                    aria-label={t('snapshotComparison.applyEvent')}><EnterOutlined /></button>}
                <button type="button" className="event-action" aria-label={`${role} · ${action}`} aria-pressed={active}
                    disabled={!side.slice?.ready} onClick={() => { resetDraft(); if (active) cancelPick(); else pickOnChart(side); }}>
                    {action}
                </button>
            </div>
        </div>
        {target.loading && <Spin size="small" />}
        {invalid && <div id={`${inputId}-error`} role="alert">{t('snapshotComparison.invalidEvent')}</div>}
        {target.error && <InlineRetry label={label} reason={target.error} retry={target.retry} />}
        {target.block !== undefined && !target.loading && !target.error && !target.choices.length &&
            <div role="alert">{t('snapshotComparison.noRelatedEvents')}</div>}
    </EventForm>;
}

const BreakdownEventButton = styled.button`
    display: inline-flex; align-items: center; gap: 6px; min-height: 26px; padding: 2px 9px;
    border: 1px solid ${p => p.theme.borderColorLighter}; border-radius: 6px;
    background: ${p => p.theme.bgColorLight}; color: ${p => p.theme.textColorPrimary};
    font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer;
    .anticon { color: ${p => p.theme.primaryColor}; }
    &:enabled:hover, &:focus-visible { border-color: ${p => p.theme.primaryColor}; }
    &:disabled { opacity: .5; cursor: default; }
`;

const BreakdownEmpty = styled(Empty)`
    margin: clamp(8px, 4vh, 32px) auto;
    .ant-empty-description { color: ${p => p.theme.textColorSecondary}; }
    .ant-empty-footer { margin-top: 8px; }
`;

export function SnapshotMemoryBreakdown({ side, setRole, eventId, pickOnChart }: {
    side: SnapshotComparisonSide;
    setRole: (role: SnapshotComparisonSide['role']) => void;
    eventId?: number;
    pickOnChart: PickOnChart;
}): React.ReactElement {
    const { t } = useTranslation('leaks');
    const { role } = side;
    const scope = side.session?.comparisonScope;
    const request = useMemo<FrameTreePageRequest>(() => params =>
        window.request({ command: FRAME_TREE_COMMAND, params: { ...params, ...scope } }), [scope]);
    const action = t('snapshotComparison.pickOnChart');
    const eventLabel = eventId === undefined ? action : `${t('frameTree.event')} #${eventId}`;
    const eventControl = <BreakdownEventButton type="button" title={action} aria-label={eventId === undefined ? action : `${action} · ${eventLabel}`}
        disabled={!side.slice?.ready} onClick={() => pickOnChart(side)}><AimOutlined />{eventLabel}</BreakdownEventButton>;
    return <Controls>
        <div className="mode-bar">
            <Segmented value={role} size="small" onChange={value => setRole(value === 'A' ? 'A' : 'B')}
                options={(['A', 'B'] as const).map(value => ({ value, label: <SnapshotRoleBadge role={value} /> }))} />
        </div>
        <div className="mode-content">
            {scope && eventId !== undefined
                ? <FrameTreePanel embedded contextControl={eventControl} request={request} context={{
                    datasetKey: JSON.stringify([role, scope.snapshotComparisonFile, scope.snapshotComparisonRevision]),
                    deviceId: side.deviceId,
                    eventId,
                }} />
                : <BreakdownEmpty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('snapshotComparison.noPickedEvent')}>
                    {eventControl}
                </BreakdownEmpty>}
        </div>
    </Controls>;
}

export const SnapshotStackComparison = (props: EventComparisonProps & {
    analysis: ReturnType<typeof useMosaicComparison>;
    pickOnChart: PickOnChart;
    pickingRole?: SnapshotComparisonSide['role']; cancelPick: () => void;
    custom: boolean; setCustom: (custom: boolean) => void; targets: ComparisonEvent[];
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { custom, targets } = props;
    const { result, loading, retry } = props.analysis;
    return <Controls>
        <div className="mode-bar">
            <EventHeader>
                <fieldset aria-label={t('snapshotComparison.resultsTitle')}>
                    {['peak', 'custom'].map(mode => <label key={mode}>
                        <input type="radio" name="snapshot-comparison-event-mode" checked={custom === (mode === 'custom')}
                            onChange={() => props.setCustom(mode === 'custom')} />
                        {t(mode === 'peak' ? 'snapshotComparison.peakEvents' : 'snapshotComparison.customEvents')}
                    </label>)}
                </fieldset>
                <div className={custom ? 'event-ids custom-events' : 'event-ids'}>{[props.a, props.b].map((side, i) => {
                    if (custom) {
                        return <EventInput key={side.role} side={side} target={targets[i]}
                            active={props.pickingRole === side.role} pickOnChart={props.pickOnChart} cancelPick={props.cancelPick} />;
                    }
                    const id = (i === 0 ? result?.a : result?.b)?.eventId;
                    return <button key={side.role} type="button" disabled={id === undefined}
                        onClick={() => { if (id !== undefined) props.locateEvent(side, id); }}>
                        <SnapshotRoleBadge role={side.role} />{id === undefined ? '—' : `#${id}`}
                    </button>;
                })}</div>
            </EventHeader>
        </div>
        <div className="mode-content">
            {result && <EventComparison key={result.key} {...props} result={result} retry={retry} />}
            {!result && (!custom || targets.every(target => target.eventId !== undefined)) &&
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={loading ? <Spin size="small" /> : t('snapshotComparison.analysisEmpty')} />}
        </div>
    </Controls>;
};

function EventComparison({ a, b, locate, result, retry, custom }: EventComparisonProps & {
    custom: boolean;
    result: Result; retry: () => void;
}): React.ReactElement {
    const { t } = useTranslation('leaks');
    const container = useRef<HTMLElement>(null);
    const [compact, setCompact] = useState(false);
    useEffect(() => {
        if (!container.current) return;
        const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 600));
        observer.observe(container.current);
        return () => observer.disconnect();
    }, []);
    const left = result.a;
    const right = result.b;
    const baseline = BigInt(left?.allocatedBytes ?? 0);
    const candidate = BigInt(right?.allocatedBytes ?? 0);
    const { groups, initial } = useMemo(() => groupAllocationSites(
        left && right ? peakContributions(left, right) : [], baseline, candidate,
    ), [left, right, baseline, candidate]);
    const [filter, setFilter] = useState<SiteGroup>(initial);
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [expandedKey, setExpanded] = useState<string | undefined>(() =>
        initial === 'onlyCandidate' ? groups.onlyCandidate.rows[0]?.key : undefined);
    const hasShared = groups.sharedSites.rows.length > 0;
    const hasKnown = hasShared || groups.onlyBaseline.rows.length > 0 || groups.onlyCandidate.rows.length > 0;
    const group = groups[filter];
    const siteLabels = useMemo(() => allocationSiteLabels(group.rows), [group.rows]);
    const filtered = useMemo(() => {
        const query = search.trim().toLowerCase();
        return query ? group.rows.filter(row => matchesStackContribution(row, query)) : group.rows;
    }, [group, search]);
    const incomplete = [left, right].some(sample => sample && !sample.coverageComplete);
    const label = (key: string): string => t(`snapshotComparison.${key}`);
    const toggleStack = (key: string): void => setExpanded(current => current === key ? undefined : key);
    const allocationSite = (row: PeakContribution): React.ReactElement => {
        const site = siteLabels.get(row.key);
        const title = site?.title ?? label('unattributed');
        const context = site?.context ?? (site?.pathNumber ? t('snapshotComparison.stackPathNumber', { number: site.pathNumber }) : '');
        return <SiteRow type="button" title={[title, context].filter(Boolean).join('\n')} aria-expanded={row.key === expandedKey} onClick={() => toggleStack(row.key)}>
            <DownOutlined aria-hidden /><span className="frames"><span className="frame">{title}</span>
                {context && <span className="context">{context}</span>}
            </span>
            <ChangeValue value={row.delta} />
        </SiteRow>;
    };

    const chooseGroup = (value: SiteGroup): void => {
        setFilter(value);
        setPage(1);
        setExpanded(undefined);
    };
    const change = left && right ? candidate - baseline : undefined;

    return <Section ref={container} data-testid="snapshotStackComparison">
        <ChangeHeader>
            <h2>{t('snapshotComparison.netAllocated')}</h2>
            <Values>
                <div><SnapshotRoleBadge role="A" /><span className="value">{left ? format(baseline) : '—'}</span></div>
                <div><SnapshotRoleBadge role="B" /><span className="value">{right ? format(candidate) : '—'}</span></div>
                <div><span className="caption">{label('absoluteChange')}</span>{change !== undefined ? <ChangeValue value={change} /> : '—'}</div>
                <div title={label('rateDefinition')}><span className="caption">{label('changeRate')}</span>
                    {change !== undefined && baseline > 0n ? <ChangeValue value={change} baseline={baseline} /> : '—'}</div>
            </Values>
        </ChangeHeader>
        {result.reasons.length > 0 && <InlineRetry label={t('snapshotComparison.analysisError')}
            reason={result.reasons.map(({ side, detail }) => `${t(`snapshotComparison.${side}`)} · ${detail}`).join('\n')} retry={retry} />}
        {incomplete && <Alert type="warning" message={t(custom ? 'snapshotComparison.eventIncomplete' : 'snapshotComparison.analysisIncomplete')} />}
        {left?.coverageComplete && right?.coverageComplete && <div>
            <Heading><h3>{label('stackOverview')}</h3>
                {!hasShared && <span>{label(hasKnown ? 'noSharedStacks' : 'noIdentifiedStacks')}</span>}
            </Heading>
            {hasKnown && <Overlap viewBox="0 0 500 80" role="group" aria-label={label('stackOverview')}>
                {(hasShared ? regions : disjointRegions).map(({ key, x, color, path }) => {
                    const shared = key === 'sharedSites';
                    const share = key === 'onlyCandidate' ? stackShare(groups[key].candidate, candidate) : stackShare(groups[key].baseline, baseline);
                    const name = shared ? label('sharedShort') : label(key);
                    return <g key={key} role="button" tabIndex={0} aria-label={label(key)} aria-pressed={filter === key}
                        onClick={() => chooseGroup(key)} onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseGroup(key); }
                        }}>
                        <path d={path} fill={color} fillOpacity={filter === key ? 0.32 : 0.13} />
                        <text x={x} y={shared ? 31 : 36}>{name}</text>
                        {shared
                            ? <>
                                <title>{label('coverageDefinition')}</title>
                                <text className="share" x={x} y={46}>{label('baseline')} {stackShare(groups[key].baseline, baseline)}</text>
                                <text className="share" x={x} y={59}>{label('candidate')} {stackShare(groups[key].candidate, candidate)}</text>
                            </>
                            : <text className="share" x={x} y={52}>{share}</text>}
                    </g>;
                })}
            </Overlap>}
            {groups.missingStack.rows.length > 0 && <MissingStackShare type="button" aria-pressed={filter === 'missingStack'}
                title={label('missingStackDefinition')} onClick={() => chooseGroup('missingStack')}>
                <strong>{label('missingStack')}</strong>
                <span>{label('baseline')} {stackShare(groups.missingStack.baseline, baseline)}</span>
                <span>{label('candidate')} {stackShare(groups.missingStack.candidate, candidate)}</span>
            </MissingStackShare>}
            <SiteToolbar>
                <ComparisonSelect<SiteGroup> size="small" aria-label={label('siteFilter')} value={filter}
                    options={[...regions.map(region => region.key), ...(groups.missingStack.rows.length ? ['missingStack'] : [])]
                        .map(key => ({ value: key, label: label(key) }))} onChange={chooseGroup} />
                <Input size="small" prefix={<SearchOutlined />} allowClear aria-label={label('searchStack')} placeholder={label('searchStack')}
                    value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
            </SiteToolbar>
            <RankTable size="small" rowKey="key" dataSource={filtered} tableLayout="fixed"
                locale={{ emptyText: label('noMatches') }}
                pagination={{ simple: compact, current: page, onChange: setPage, showSizeChanger: false, pageSize: 10, hideOnSinglePage: true }}
                expandable={{
                    showExpandColumn: false,
                    expandedRowKeys: expandedKey === undefined ? [] : [expandedKey],
                    expandedRowRender: row => row.key === expandedKey && <Evidence>
                        <div className="sides">
                            {([[a, row.baseline, left], [b, row.candidate, right]] as const).map(([side, site, sample]) =>
                                site && <div className="source-row" key={side.role}><SnapshotRoleBadge role={side.role} />
                                    <dl>
                                        <div><dt>{label('allocatedMemory')}</dt><dd>{format(site.bytes)}</dd></div>
                                        <div><dt title={label('liveBlocksDefinition')}>{label('liveBlocks')}</dt>
                                            <dd>{site.count}{site.count > 0 && side.source && <LiveBlockPicker site={site} source={side.source}
                                                key={JSON.stringify([side.source.path, side.source.revision, side.deviceId, sample.eventId, custom, site.key])}
                                                deviceId={side.deviceId} eventId={sample.eventId} sliceIndex={sample.peakSliceIndex}
                                                mosaicPeak={!custom} locate={id => locate(side.role, id, sample.eventId, sample.peakSliceIndex)} />}</dd>
                                        </div>
                                        <div><dt>{label('meanBlockSize')}</dt><dd>{row.stack && site.count ? format(site.bytes / BigInt(site.count)) : '—'}</dd></div>
                                    </dl>
                                </div>)}
                        </div>
                        {row.stack && <StackEvidence stack={row.stack} />}
                    </Evidence>,
                }}
                showHeader={false}
                columns={[{
                    title: label('allocSite'),
                    render: (_, row) => allocationSite(row),
                }]} />
        </div>}
    </Section>;
}

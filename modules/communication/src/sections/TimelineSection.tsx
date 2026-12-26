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
import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { observer } from 'mobx-react';
import { Alert } from 'antd';
import { defaultOperator } from '../api';
import type { Services } from '../app/services';
import { DEFAULT_TIMELINE_SORT, TOTAL_OPERATOR, type Group, type LocationIntent, type Operator, type RankSelection, type Scope, type Timeline, type TimelineSort } from '../domain/types';
import { ChartToolbar } from '../components/chartToolbar';
import { Refresh, Result, Section } from '../components/Section';
import { Selector, options } from '../components/Selector';
import { OperatorTimeline, type Highlight } from '../features/operatorTimeline';
import type { Range } from '../features/operatorTimeline/navigation';
import { useCommunicationStore } from '../store/context';
import { matchesLocation } from '../store/CommunicationStore';
import { useQuery, type Query } from '../state/useQuery';
import { useScopedState } from '../state/useScopedState';
import { useTranslation } from 'react-i18next';

interface Props {
    groups?: Group[];
    scope: Scope;
    services: Services;
    intent?: LocationIntent;
    alignment: string;
    onAlignmentChange: (name: string) => void;
}

export interface TimelineHandle { highlight: (target: Highlight) => void }

interface ThumbnailView { alignment: string; sort: TimelineSort }
interface PendingRefresh { operator: string; view: ThumbnailView; previous: Timeline; previousAlignment: string }

/** Timeline supplies ranks that can belong to several groups. Search only when the current group misses. */
function useThumbnailOperators({ scope, groups, services, intent }: Props, key: string, choice: string): Query<string[]> {
    const { api, store } = services;
    const located = useRef<{ group: Group; names: string[] }>();
    const operators = useQuery(key, store.durationReady, async signal => {
        // Reuse the matching list once, when the located group becomes active.
        const result = located.current;
        located.current = undefined;
        return result?.group === scope.group ? result.names : api.operators(scope, false, signal);
    });
    const missing = !!intent?.operatorName && intent.operatorName === choice && operators.data?.includes(choice) === false;
    const candidates = missing && intent ? groups?.filter(group => group.key !== scope.group.key && matchesLocation(group, intent)) : undefined;
    const match = useQuery(JSON.stringify([scope, intent]), !!candidates?.length, async signal => {
        for (const group of candidates ?? []) {
            if (signal.aborted) { break; }
            const names = await api.operators({ ...scope, group }, false, signal);
            if (names.includes(choice)) { return { group, names }; }
        }
        return null;
    });
    useEffect(() => {
        if (match.data && store.locationIntent === intent) {
            located.current = match.data;
            store.applyLocation({ ...intent, groupIdHash: match.data.group.groupIdHash });
        }
    }, [store, intent, match.data]);
    const locating = match.loading || !!match.data;
    return locating || match.error ? { loading: locating, error: match.error, retry: match.retry } : operators;
}

export const TimelineSection = observer(React.forwardRef<TimelineHandle, Props>(function TimelineSection(props, ref) {
    const { scope, services, intent, alignment: alignmentTarget, onAlignmentChange } = props;
    const { dark, durationReady, canLocate } = useCommunicationStore();
    const { t } = useTranslation('communication');
    const { api, bridge } = services;
    const key = JSON.stringify(scope);
    const [thumbnailChoice, setThumbnailChoice] = useScopedState(key, '');
    const thumbnailOperators = useThumbnailOperators(props, key, thumbnailChoice);
    const [appliedSort, setSort] = useScopedState<TimelineSort>(key, DEFAULT_TIMELINE_SORT);
    const [pending, setPending] = useScopedState<PendingRefresh | undefined>(key, undefined);
    const thumbnailOp = thumbnailOperators.data?.includes(thumbnailChoice) ? thumbnailChoice : defaultOperator(thumbnailOperators.data ?? []);
    const sectionRef = useRef<HTMLElement>(null);
    const timelineRange = useRef<Range>([0, 100]);
    const [highlight, setHighlight] = useScopedState<Highlight | undefined>(key, undefined);
    const [locateError, setLocateError] = useScopedState(key, false);
    const locateRequest = useRef<AbortController>();
    useEffect(() => {
        timelineRange.current = [0, 100];
        return () => locateRequest.current?.abort();
    }, [key]);
    const activeRefresh = pending?.operator === thumbnailOp && !highlight ? pending : undefined;
    const applied = { alignment: activeRefresh?.previousAlignment ?? alignmentTarget, sort: appliedSort };
    const requested = activeRefresh?.view ?? applied;
    const { alignment, sort } = requested;
    const thumbnail = useQuery(JSON.stringify([scope, thumbnailOp, alignment, sort]), durationReady && !!thumbnailOp,
        signal => api.timeline(scope, thumbnailOp, alignment, sort, signal));
    const selectOperator = useCallback((name: string, target?: Highlight) => {
        timelineRange.current = [0, 100];
        // Filtering can hide the alignment target. Only a diagnostic highlight needs unaligned times.
        if (target) { onAlignmentChange(''); }
        setThumbnailChoice(name);
        setHighlight(target);
    }, [onAlignmentChange]);
    useImperativeHandle(ref, () => ({
        highlight: target => selectOperator(TOTAL_OPERATOR, target),
    }), [selectOperator]);
    useEffect(() => {
        if (highlight && thumbnail.data) {
            sectionRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }, [highlight, thumbnail.data]);
    const view = thumbnail.error ? applied : requested;
    useEffect(() => {
        if (!pending) { return; }
        if (activeRefresh) {
            // A filter may cancel this request. Only a failed refresh should undo the user's choice.
            if (alignmentTarget !== view.alignment) { onAlignmentChange(view.alignment); }
            if (!thumbnail.data) { return; }
            setSort(activeRefresh.view.sort);
        }
        setPending(undefined);
    }, [pending, activeRefresh, thumbnail.data, alignmentTarget, view.alignment, onAlignmentChange]);
    const visibleData = thumbnail.data ?? activeRefresh?.previous;
    const chartQuery = visibleData ? { data: visibleData, loading: false, retry: thumbnail.retry } : thumbnail;
    const refresh = (change: Partial<ThumbnailView>): void => {
        setHighlight(undefined);
        if (visibleData) {
            setPending({ operator: thumbnailOp, view: { ...view, ...change }, previous: visibleData, previousAlignment: applied.alignment });
        } else if (change.sort) {
            setSort(change.sort);
        }
        if (thumbnail.error) { thumbnail.retry(); }
    };
    useEffect(() => {
        if (!intent?.operatorName) { return; }
        selectOperator(intent.operatorName);
        // The host can deliver the jump while this iframe is still hidden. Observe the viewport,
        // since the thumbnail itself can be entirely below the fold.
        const observer = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting || !entry.intersectionRect.height) { return; }
            observer.disconnect();
            sectionRef.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
        });
        observer.observe(document.documentElement);
        return () => observer.disconnect();
    }, [intent, key, selectOperator]);
    const locate = async ({ rankId, dbPath }: RankSelection, op: Operator): Promise<void> => {
        locateRequest.current?.abort(); const controller = new AbortController(); locateRequest.current = controller; setLocateError(false);
        try {
            const result = await api.locate({ rankId, dbPath }, op.operatorName, scope.clusterPath, controller.signal);
            if (controller.signal.aborted) { return; }
            bridge.send('switchModule', {
                switchTo: 'timeline',
                toModuleEvent: 'locateUnit',
                params: {
                    ...result,
                    dbPath,
                    name: op.operatorName,
                    clusterPath: scope.clusterPath,
                    processId: result.pid,
                    startTime: result.startTime,
                    rankId: result.rankId,
                    duration: result.duration ?? op.duration,
                    showSelectedData: true,
                },
            });
        } catch { if (!controller.signal.aborted) { setLocateError(true); } }
    };
    return (
        <Section ref={sectionRef} title={t('sessionTitle.Communication')} tools={<ChartToolbar>
            <Selector label={t('searchCriteria.OperatorName')} value={thumbnailOp} options={options(thumbnailOperators.data ?? [])}
                loading={thumbnailOperators.loading} onChange={value => selectOperator(value)} />
            <Selector label={t('modern.rankOrder')} width={190} value={view.sort.orderBy === 'rank' ? 'rank' : view.sort.order}
                options={[
                    { value: 'rank', label: t('modern.rankIdAsc') },
                    { value: 'descend', label: t('modern.durationDesc') },
                    { value: 'ascend', label: t('modern.durationAsc') },
                ]} onChange={value => refresh({
                    sort: value === 'ascend' || value === 'descend' ? { orderBy: 'duration', order: value } : DEFAULT_TIMELINE_SORT,
                })} />
        </ChartToolbar>}>
            {!durationReady
                ? <Alert type="info" message={t('modern.parsing')} />
                : <Refresh loading={thumbnailOperators.loading || thumbnail.loading}>
                    <Result query={thumbnailOperators}>{() => <Result query={chartQuery} empty={!visibleData?.rows.length}>{data =>
                        <OperatorTimeline data={data} dark={dark} canLocate={canLocate} highlight={highlight}
                            viewportKey={JSON.stringify([key, thumbnailOp])} initialRange={timelineRange.current}
                            onRangeChange={value => { timelineRange.current = value; }}
                            onLocate={(row, op) => { void locate(row, op); }} onAlign={value => refresh({ alignment: value })} aligned={view.alignment} />
                    }</Result>}</Result>
                </Refresh>}
            {visibleData && thumbnail.error && <Result query={thumbnail}>{() => null}</Result>}
            {locateError && <Alert type="error" message={t('modern.timelineUnavailable')} />}
        </Section>
    );
}));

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
import React, { useMemo } from 'react';
import styled from '@emotion/styled';
import { observer } from 'mobx-react';
import { MITooltipHelp } from '@insight/lib/components';
import type { CommunicationApi } from '../api';
import { TRANSPORTS, type BarDatum } from '../domain/types';
import { Selector, options } from '../components/Selector';
import { RefreshingResult } from '../components/Section';
import { BarChart } from '../features/BarChart';
import { useCommunicationStore } from '../store/context';
import { useQuery } from '../state/useQuery';
import { useScopedState } from '../state/useScopedState';
import { useTranslation } from 'react-i18next';
import { Subtitle, TwoColumnGrid } from '../components/layout';

const ChartHeading = styled(Subtitle)({ lineHeight: '32px', margin: 0 });
const rangeLimits = ['10', '20', '50', '100'].map(value => ({ value, label: `Top ${value}` }));
const HeadingWithFilter = styled.div({
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 32,
});

export const GroupOverview = observer(function GroupOverview({ api, clusterPath, generation, iterationId }: {
    api: CommunicationApi; clusterPath: string; generation: number; iterationId: string;
}): JSX.Element {
    const { dark, selectGroupByHash } = useCommunicationStore();
    const { t } = useTranslation('communication');
    const [transport, setTransport] = useScopedState(String(generation), 'SDMA');
    const [rangeLimit, setRangeLimit] = useScopedState(String(generation), '20');
    const range = useQuery(JSON.stringify([generation, clusterPath, iterationId]), true, signal => api.groupRange(clusterPath, iterationId, signal));
    const bandwidth = useQuery(JSON.stringify([generation, clusterPath, iterationId, transport]), true, signal => api.groupBandwidth(clusterPath, iterationId, transport, signal));
    const ranked = useMemo(() => (range.data?.items ?? [])
        .filter((item): item is BarDatum & { value: number } => item.value !== null)
        .sort((a, b) => b.value - a.value), [range.data]);
    const visibleRange = useMemo(() => ({
        items: rangeLimit === 'all' ? ranked : ranked.slice(0, Number(rangeLimit)),
    }), [ranked, rangeLimit]);
    return <TwoColumnGrid>
        <div>
            <HeadingWithFilter>
                <ChartHeading aria-label={t('modern.rangeAnalysis')}>
                    {t('modern.rangeAnalysis')} <MITooltipHelp title={t('modern.rangeAnalysisHelp')} />
                </ChartHeading>
                <Selector width={112} label={t('modern.rangeLimit')} value={rangeLimit} onChange={setRangeLimit}
                    options={[...rangeLimits, { value: 'all', label: t('All', { ns: 'translation' }) }]} />
            </HeadingWithFilter>
            <RefreshingResult query={range} empty={!visibleRange.items.length}>
                {() => <BarChart data={visibleRange} dark={dark} metric={t('modern.rangeTime')} unit="ms" onBarClick={selectGroupByHash} />}
            </RefreshingResult>
        </div>
        <div>
            <HeadingWithFilter>
                <ChartHeading>{t('sessionTitle.BandwidthAnalysis')}</ChartHeading>
                <Selector width={112} label={t('modern.bandwidthType')} value={transport} options={options([...TRANSPORTS])} onChange={setTransport} />
            </HeadingWithFilter>
            <RefreshingResult query={bandwidth} empty={!bandwidth.data?.items.length}>
                {data => <BarChart data={data} dark={dark} metric={t('searchCriteria.Bandwidth')} unit="GB/s" />}
            </RefreshingResult>
        </div>
    </TwoColumnGrid>;
});

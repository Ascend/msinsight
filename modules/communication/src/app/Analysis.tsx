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
import React, { useEffect } from 'react';
import { observer } from 'mobx-react';
import { Button, Tooltip } from '@insight/lib/components';
import { Alert } from 'antd';
import type { Group, LocationIntent, Scope } from '../domain/types';
import type { Services } from './services';
import { useCommunicationStore } from '../store/context';
import { useQuery, type Query } from '../state/useQuery';
import { useScopedState } from '../state/useScopedState';
import { useTranslation } from 'react-i18next';
import { Selector } from '../components/Selector';
import { Refresh, Section, Result } from '../components/Section';
import { TimelineSection, type TimelineHandle } from '../sections/TimelineSection';
import type { Highlight } from '../features/operatorTimeline';
import { FluctuationSection } from '../sections/FluctuationSection';
import { MatrixSection } from '../sections/MatrixSection';
import { RankStatisticsSection } from '../sections/RankStatisticsSection';
import { AdviceSection } from '../sections/AdviceSection';
import { GroupOverview } from '../sections/GroupOverview';
import { ScopeFilterRow } from './styles';

export function Analysis({ services, clusterPath, generation, iterations, iterationId }: {
    services: Services; clusterPath: string; generation: number; iterations: Query<string[]>; iterationId: string;
}): JSX.Element {
    const { t } = useTranslation('communication');
    const resolving = iterations.loading || (!iterationId && Boolean(iterations.data?.length));
    return <>
        <Section title={t('modern.groupAnalysis')}>
            <Refresh loading={resolving}>
                <Result query={iterations} empty={!iterationId}>{() =>
                    <GroupOverview api={services.api} clusterPath={clusterPath} generation={generation} iterationId={iterationId} />
                }</Result>
            </Refresh>
        </Section>
        {(resolving || iterationId) && <GroupAnalysis services={services} iterationId={iterationId} />}
        <AdviceSection api={services.api} />
    </>;
}

const GroupAnalysis = observer(function GroupAnalysis({ services, iterationId }: { services: Services; iterationId: string }): JSX.Element {
    const { t } = useTranslation('communication');
    const store = useCommunicationStore();
    const { clusterPath, generation, locationIntent, group, scope } = store;
    const groups = useQuery(JSON.stringify([clusterPath, iterationId]), !!iterationId, signal => services.api.groups(clusterPath, iterationId, signal));
    useEffect(() => {
        if (groups.data) { store.resolveGroup(generation, iterationId, groups.data); }
    }, [store, generation, iterationId, locationIntent, groups.data]);
    return <><ScopeFilterRow><Selector label={t('searchCriteria.CommunicationGroup')} value={group?.key ?? ''} width={420}
        options={(groups.data ?? []).map(item => ({ label: item.label, value: item.key, ranks: item.stage }))}
        dropdownMatchSelectWidth optionRender={option => (
            <Tooltip placement="right" title={option.ranks} overlayInnerStyle={{ maxHeight: '40vh', overflowY: 'auto', overflowWrap: 'anywhere' }}>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{option.label}</div>
            </Tooltip>
        )}
        loading={groups.loading} onChange={value => {
            const selected = groups.data?.find(item => item.key === value);
            if (selected) { store.selectGroup(selected); }
        }} />
    {groups.error && <Alert type="error" message={t('modern.failed')} action={<Button type="primary" onClick={groups.retry}>{t('framework:clusterView.retry')}</Button>} />}</ScopeFilterRow>
    <Refresh loading={!iterationId || (!scope && (groups.loading || Boolean(groups.data?.length)))}>
        <ScopedCharts generation={generation} scope={scope} groups={groups.data} services={services} intent={locationIntent} />
    </Refresh></>;
});

/** Each section subscribes to its own shared fields within the selected scope. */
const ScopedCharts = React.memo(function ScopedCharts({ generation, scope, groups, services, intent }: {
    generation: number; scope?: Scope; groups?: Group[]; services: Services; intent?: LocationIntent;
}): JSX.Element | null {
    const { api } = services;
    const timeline = React.useRef<TimelineHandle>(null);
    const onHighlight = React.useCallback((target: Highlight) => timeline.current?.highlight(target), []);
    // Refresh can skip an intermediate cluster, so a round trip can end at the same path.
    const [alignment, setAlignment] = useScopedState(String(generation), '');
    if (!scope) { return null; }
    return <div>
        <TimelineSection ref={timeline} scope={scope} groups={groups} services={services} intent={intent}
            alignment={alignment} onAlignmentChange={setAlignment} />
        <FluctuationSection scope={scope} api={api} onHighlight={onHighlight} />
        <MatrixSection scope={scope} api={api} />
        <RankStatisticsSection scope={scope} api={api} />
    </div>;
});

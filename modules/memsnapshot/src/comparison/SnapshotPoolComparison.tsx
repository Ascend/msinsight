import { UnorderedListOutlined } from '@ant-design/icons';
import React, { useEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { InlineRetry } from '../components/InlineRetry';
import { runInAction, toJS } from 'mobx';
import { observer } from 'mobx-react';
import { useTranslation } from 'react-i18next';
import { getMemoryStateData } from '../api/requests';
import { EventList, StateDiagramCanvas } from '../components/MemoryStateDiagram';
import { getBlockRenderer } from '../common/leaksWorker/blockWorker/worker';
import { getStateRenderer } from '../rendering/stateWorker/worker';
import useStateWorkerMessage from '../workers/useStateWorkerMessage';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';
import { ComparisonSplit, SidebarSplit } from './ComparisonSplit';
import { SnapshotRoleBadge } from './SnapshotChartCard';

const PoolColumn = styled.section`
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    row-gap: 6px;
    container: pool-column / inline-size;
    > header { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
    .event-toggle { display: none; }
    @container pool-column (max-width: 560px) {
        .event-toggle {
            display: inline-flex; align-items: center; gap: 5px; min-height: 24px;
            border: 0; border-radius: 3px; padding: 0 6px; cursor: pointer;
            color: ${p => p.theme.textColorSecondary}; background: transparent;
        }
        .event-toggle:is(:hover, [aria-expanded=true]) { color: ${p => p.theme.primaryColor}; background: ${p => p.theme.bgColorLight}; }
        > div { position: relative; }
        > div > :is([role=separator], aside, div:not([data-sidebar-content])) { display: none; }
        [data-sidebar-content] { isolation: isolate; }
        &[data-events-open=true] > div > aside {
            display: block; position: absolute; inset: 0; z-index: 2;
            width: 100% !important; max-width: none; background: ${p => p.theme.mode === 'light' ? p.theme.backgroundColor : p.theme.bgColorCommon};
        }
    }
    min-height: 0;
    min-width: 0;
    border: 1px solid ${props => props.theme.borderColorLighter};
    border-radius: 6px;
    padding: 8px 12px;
    @media (max-width: 1000px) { padding: 3px 4px; }
`;

const PoolSurface = styled.div`
    position: relative;
    width: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    contain: size;
`;

const PoolNotice = styled.div`
    position: absolute;
    inset: 38px 0 0;
    display: grid;
    place-content: center;
    text-align: center;
    background: ${props => props.theme.bgColorCommon};
`;

const EventListPanel = styled.div`
    display: flex;
    flex-direction: column;
    gap: 6px;
    height: 100%;
    min-height: 0;
    container: pool-events / inline-size;
`;

const PoolEventList = observer(({ side, open, onRowChoose, onSelect }: { side: SnapshotComparisonSide; open: boolean; onRowChoose: () => void; onSelect: (id: number) => void }): React.ReactElement => {
    const session = side.session;
    return <EventListPanel>
        {session && <EventList session={session} fillHeight locateVisible={open} onRowChoose={onRowChoose} selectedEventId={side.eventId} onSelectEvent={row => {
            onSelect(row.id);
            side.selectEvent(row.id);
            const selectionVersion = session.selectionVersion + 1;
            runInAction(() => {
                session.selectionVersion = selectionVersion;
                session.leaksWorkerInfo.clickItem = null;
                session.stateWorkerInfo.clickItem = null;
                session.clickEventItem = row;
            });
            getBlockRenderer(session).selectItem({ item: null, selectionVersion });
            getStateRenderer(session).selectItem({ item: null, selectionVersion });
        }} />}
    </EventListPanel>;
});

interface PoolResult { key: string; segments?: Segment[] }

export const useSnapshotPoolState = (side: SnapshotComparisonSide, visible: boolean): { result?: PoolResult; retry: () => void } => {
    const { source, session, eventId, slice } = side;
    const [result, setResult] = useState<PoolResult>();
    const [attempt, setAttempt] = useState(0);
    const key = JSON.stringify([source?.path, source?.revision, side.deviceId, slice?.index, eventId, attempt]);
    const ready = slice?.ready === true;
    useEffect(() => {
        if (!visible || !ready || result?.key === key || !session || !source || !slice || eventId === undefined) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            getMemoryStateData({
                deviceId: session.deviceId,
                eventId,
                sliceIndex: slice.index,
                snapshotComparisonFile: source.path,
                snapshotComparisonRevision: source.revision,
            }).then(({ segments }) => {
                if (!cancelled) setResult({ key, segments });
            }).catch(() => {
                if (!cancelled) setResult({ key });
            });
        }, 0);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [key, ready, visible]);
    return { result: result?.key === key ? result : undefined, retry: () => setAttempt(value => value + 1) };
};

const PoolCanvas = ({ side, result, retry, onInspect }: {
    side: SnapshotComparisonSide; result?: PoolResult; retry: () => void; onInspect: () => void;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { session, eventId } = side;
    useStateWorkerMessage(session, onInspect);
    useEffect(() => {
        if (!session) return;
        const renderer = getStateRenderer(session);
        const selected = session.stateWorkerInfo.clickItem;
        const restoreSelection = selected !== null && selected.data.eventId === eventId;
        const transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
        runInAction(() => {
            session.stateWorkerInfo.eventId = result?.segments ? eventId ?? -1 : -1;
            session.stateWorkerInfo.hoverItem = null;
            if (!restoreSelection) session.stateWorkerInfo.clickItem = null;
            session.loadingState = result === undefined;
            session.stateWorkerInfo.renderOptions.transform = transform;
        });
        renderer.setMemoryStateData({ data: result?.segments ?? [] });
        if (restoreSelection && result?.segments) {
            renderer.selectItem({ item: toJS(selected), selectionVersion: session.selectionVersion });
        }
        renderer.transform({ transform });
    }, [session, result, eventId]);
    return <PoolSurface>
        {session && <StateDiagramCanvas session={session} observeSize />}
        {result && !result.segments && <PoolNotice>
            <InlineRetry label={t('snapshotComparison.poolError')} retry={retry} />
        </PoolNotice>}
        {result?.segments?.length === 0 && <PoolNotice>{t('snapshotComparison.poolEmpty')}</PoolNotice>}
    </PoolSurface>;
};

type PoolState = ReturnType<typeof useSnapshotPoolState>;

type PoolPick = (side: SnapshotComparisonSide, id: number) => void;

const PoolPane = observer(({ side, pool, visible, onInspect, onEventPick }: { side: SnapshotComparisonSide; pool: PoolState; visible: boolean; onInspect: () => void; onEventPick: PoolPick }): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const [open, setOpen] = useState(false);
    const pendingLocate = side.session?.pendingEventLocate;
    useEffect(() => {
        if (pendingLocate) setOpen(true);
    }, [pendingLocate]);
    const stateSelection = side.session?.stateWorkerInfo.clickItem;
    useEffect(() => {
        if (stateSelection) setOpen(false);
    }, [stateSelection]);
    const trigger = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const session = side.session;
        if (open || !visible || !session) return;
        // A cached canvas can become visible without a data or size change.
        const frame = requestAnimationFrame(() => {
            getStateRenderer(session).transform({ transform: { ...session.stateWorkerInfo.renderOptions.transform } });
        });
        return () => cancelAnimationFrame(frame);
    }, [open, visible, side.session]);
    const close = (): void => {
        setOpen(false);
        if (trigger.current?.offsetWidth) trigger.current.focus();
    };
    const role = t(side.role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate');
    const label = `${role} · ${t('snapshotComparison.eventList')}`;
    return <PoolColumn aria-label={`${role} ${t('stateDiagram')}`} data-events-open={open}
        onKeyDown={ev => { if (open && ev.key === 'Escape') close(); }}>
        <header><SnapshotRoleBadge role={side.role} />
            <button ref={trigger} type="button" className="event-toggle" aria-label={label} aria-expanded={open}
                onClick={() => setOpen(value => !value)}><UnorderedListOutlined />{t('snapshotComparison.eventList')}</button>
        </header>
        <SidebarSplit icon={<UnorderedListOutlined />} label={label} initialWidth="38%" reveal={side.session?.pendingEventLocate}
            sidebar={<PoolEventList key={JSON.stringify([side.path, side.source?.revision, side.deviceId])} side={side} open={open} onRowChoose={close}
                onSelect={id => { onEventPick(side, id); onInspect(); }} />}>
            <PoolCanvas key={JSON.stringify([side.source?.path, side.source?.revision, side.deviceId])}
                side={side} result={pool.result} retry={pool.retry} onInspect={onInspect} />
        </SidebarSplit>
    </PoolColumn>;
});

export const SnapshotPoolComparison = observer(({ a, b, aPool, bPool, visible, onInspect, onEventPick }: {
    a: SnapshotComparisonSide; b: SnapshotComparisonSide; aPool: PoolState; bPool: PoolState; visible: boolean; onInspect: () => void; onEventPick: PoolPick;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    return <ComparisonSplit stackBelow={570} label={t('snapshotComparison.resizePoolColumns')} left={<PoolPane side={a} pool={aPool} visible={visible} onInspect={onInspect} onEventPick={onEventPick} />} right={<PoolPane side={b} pool={bPool} visible={visible} onInspect={onInspect} onEventPick={onEventPick} />} />;
});

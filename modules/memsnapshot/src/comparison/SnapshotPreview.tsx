import type { BlockHitPoint } from '../common/types/blockPicking';
import React, { useEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { ComparisonSelect } from './ComparisonSelect';
import { Empty } from 'antd';
import { CloseOutlined, LoadingOutlined } from '@ant-design/icons';
import { InlineRetry } from '../components/InlineRetry';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react';
import { useTranslation } from 'react-i18next';
import type { MemSnapshotSession } from '../application/session';
import { COMPACT_AXIS_LEFT, COMPACT_GRAPH_LAYOUT, MemoryBlockDiagram } from '../common/components/leaks/MemoryBlockDiagram';
import { getBlockRenderer } from '../common/leaksWorker/blockWorker/worker';
import useBlockWorkerMessage from '../common/shared/workers/useBlockWorkerMessage';
import { getBarNewData } from '../loaders/data';
import { getStateRenderer } from '../rendering/stateWorker/worker';
import { getRendererSessionKey } from '../common/shared/workers/RendererRegistry';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';
import type { ComparisonSource } from './queries';
import type { SnapshotEventMarker } from '../frameTree/timeline';
import { SnapshotChartCard } from './SnapshotChartCard';
import { findEventBlock, getBlockEvents } from './useComparisonEvent';

const LIFECYCLE_PLOT_ASPECT_RATIO = 2.25;

const Plot = styled.div`
    container-type: inline-size;
    width: 100%;
    @container (min-width: 520px) { --lifecycle-axis-left: 80px; }
    @container (min-width: 660px) { --lifecycle-axis-left: 96px; }
    max-width: min(100%, max(1px, calc((100cqh - ${COMPACT_GRAPH_LAYOUT.top + COMPACT_GRAPH_LAYOUT.bottom + COMPACT_GRAPH_LAYOUT.toolbar}px) * ${LIFECYCLE_PLOT_ASPECT_RATIO} + ${COMPACT_AXIS_LEFT} + ${COMPACT_GRAPH_LAYOUT.right}px)));
    position: relative;
    overflow: hidden;
`;

interface EventMarkerProps {
    marker?: SnapshotEventMarker;
    onPickCoordinate?: (coordinate: number, point?: BlockHitPoint) => void;
}
const CancelPick = styled.button`
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    min-height: 24px; padding: 2px 9px; flex: none; white-space: nowrap;
    margin-inline-end: ${COMPACT_GRAPH_LAYOUT.right}px;
    font: inherit; font-size: 12px; font-weight: 600; border: 0; border-radius: 5px;
    color: ${p => p.theme.mode === 'light' ? '#fff' : '#172135'}; background: var(--pick-accent); cursor: pointer;
    &:hover { background: color-mix(in srgb, var(--pick-accent) 86%, ${p => p.theme.mode === 'light' ? '#000' : '#fff'}); }
    &:focus-visible { outline: 2px solid var(--pick-accent); outline-offset: 2px; }
`;
const PickError = styled.div`
    position: absolute; z-index: 6; inset: auto 8px 8px; width: fit-content;
    max-height: 40%; overflow: auto; overflow-wrap: anywhere; padding: 4px 8px; border-radius: 4px;
    color: ${p => p.theme.textColorPrimary}; background: ${p => p.theme.bgColorLight};
    border: 1px solid ${p => p.theme.borderColor};
`;
const SnapshotLifecyclePreview = observer(({ role, source, session, slice, onSelectEvent, marker, onPickCoordinate, cancelPick, resolving }: EventMarkerProps & {
    role: 'A' | 'B';
    source: ComparisonSource;
    session: MemSnapshotSession;
    slice: NonNullable<SnapshotComparisonSide['slice']>;
    onSelectEvent: (eventId: number, fromTimeline: boolean) => void;
    cancelPick?: () => void;
    resolving?: boolean;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { deviceId, eventType } = session;
    const sliceIndex = slice.index;
    const markerId = marker?.eventId;
    const knownBlock = marker?.blockId;
    const [association, setAssociation] = useState<{ event: number; slice: number; type: string; block?: number }>();
    useEffect(() => {
        if (knownBlock !== undefined || markerId === undefined || markerId < slice.startEventId || markerId > slice.endEventId) return;
        let current = true;
        void findEventBlock(session, sliceIndex, markerId).then(block => {
            if (current) setAssociation({ event: markerId, slice: sliceIndex, type: eventType, block });
        }).catch(() => { /* A missing association still leaves the event marker visible. */ });
        return () => { current = false; };
    }, [session, sliceIndex, slice.startEventId, slice.endEventId, eventType, markerId, knownBlock]);
    const matchesMarker = association && association.event === markerId && association.slice === sliceIndex && association.type === eventType;
    const markedBlockId = knownBlock ?? (matchesMarker ? association.block : undefined);
    const hover = onPickCoordinate && session.leaksWorkerInfo.hoverItem;
    // The first visible coordinate can belong to a block allocated in an earlier window.
    const boundaryBlock = hover?._startTimestamp === slice.startEventId ? hover.id : undefined;
    const [boundary, setBoundary] = useState<{ key: string; id?: number }>();
    const boundaryKey = JSON.stringify([source.path, source.revision, deviceId, sliceIndex, boundaryBlock]);
    useEffect(() => {
        if (boundaryBlock === undefined) return;
        let current = true;
        void getBlockEvents(session, sliceIndex, boundaryBlock).then(({ choices }) => {
            if (current) setBoundary({ key: boundaryKey, id: choices.find(choice => choice.label === 'Alloc Event')?.id });
        }).catch(() => { if (current) setBoundary({ key: boundaryKey }); });
        return () => { current = false; };
    }, [session, boundaryKey]);
    const previewAllocation = boundaryBlock === undefined ? hover?._startTimestamp : boundary?.key === boundaryKey ? boundary.id : undefined;
    const pendingClick = useRef<number>();
    const [failure, setFailure] = useState<string>();
    const [lineError, setLineError] = useState<string>();
    const [retry, setRetry] = useState(0);
    const mounted = useRef(false);
    useBlockWorkerMessage(session, (block, selectionVersion) => {
        if (selectionVersion === undefined || selectionVersion !== pendingClick.current) return;
        pendingClick.current = undefined;
        if (block) onSelectEvent(block.id, true);
    });
    const globalMaxSize = session.snapshotGlobalMaxSizes[deviceId]?.[eventType] ?? 0;

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => {
        let current = true;
        setFailure(undefined);
        setLineError(undefined);
        runInAction(() => {
            if (session.selectedSliceIndex !== sliceIndex) {
                session.selectionVersion++;
                session.leaksWorkerInfo.clickItem = null;
                session.stateWorkerInfo.clickItem = null;
                session.clickEventItem = null;
                session.blocksCurrentPage = 1;
                session.eventsCurrentPage = 1;
            }
            session.selectedSliceIndex = sliceIndex;
            session.minTime = slice.startEventId;
            session.maxTime = slice.endEventId;
            session.loadingBlocks = true;
        });
        const timer = window.setTimeout(() => {
            void getBarNewData(session, {
                role,
                scope: { snapshotComparisonFile: source.path, snapshotComparisonRevision: source.revision },
                isMounted: () => mounted.current && current,
                onError: error => setFailure(String(error)),
                onOverviewError: error => setLineError(String(error)),
            }).catch(error => { if (current) { runInAction(() => { session.loadingBlocks = false; }); setFailure(String(error)); } });
        }, 0);
        return () => { current = false; window.clearTimeout(timer); };
    }, [session, sliceIndex, eventType, retry]);
    useEffect(() => {
        getBlockRenderer(session).setBlockGraphGlobalMaxSize({ maxSize: globalMaxSize });
    }, [session, globalMaxSize]);

    const cancelButton = cancelPick && <CancelPick type="button" title={`${t('snapshotComparison.cancelPick')} (Esc)`} aria-keyshortcuts="Escape"
        onClick={cancelPick}>{resolving ? <LoadingOutlined role="status" aria-label={t('frameTree.resolving')} /> : <CloseOutlined aria-hidden />}
        {t('snapshotComparison.cancelPick')}</CancelPick>;
    return <Plot>
        {(failure ?? lineError) && <InlineRetry label={t(failure ? 'snapshotComparison.previewError' : 'snapshotComparison.lineError')}
            reason={failure ?? lineError} retry={() => setRetry(retry + 1)} />}
        {failure && cancelButton}
        <div style={{ display: failure ? 'none' : undefined }}>
            <MemoryBlockDiagram session={session} plotAspectRatio={LIFECYCLE_PLOT_ASPECT_RATIO} compact windowKey={session.selectedSliceIndex}
                compactToolbarAction={failure ? undefined : cancelButton} pickEventOnPlot previewAllocation={previewAllocation}
                onSelectTimestamp={session.loadingBlocks ? undefined : onPickCoordinate}
                timeMarkers={marker ? [{ ...marker, blockId: markedBlockId }] : []}
                onSelectBlock={(selectionVersion, source): void => {
                    pendingClick.current = source === 'click' ? selectionVersion : undefined;
                    getStateRenderer(session).selectItem({ item: null, selectionVersion });
                    runInAction(() => {
                        session.stateWorkerInfo.clickItem = null;
                        session.clickEventItem = null;
                    });
                }} />
        </div>
    </Plot>;
});

const SnapshotPreview = observer(({ side, onBlock, cancelPick, pickError, resolving, ...marker }: EventMarkerProps & {
    side: SnapshotComparisonSide;
    onBlock?: (id: number) => void;
    cancelPick?: () => void;
    pickError?: string;
    resolving?: boolean;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { role, source, session, slice } = side;
    return <SnapshotChartCard picking={Boolean(cancelPick)} control={session && <>
        <ComparisonSelect<string> size="small" style={{ width: 145 }} aria-label={t('Type')} value={session.eventType}
            options={session.deviceIds[session.deviceId].map((value: string) => ({ value, label: value === 'BLOCK' ? 'PTA_BLOCK' : value }))}
            onChange={(value: string) => runInAction(() => { session.eventType = value; })} />
    </>} side={side} label={t(role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate')}>
        {!source && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t(role === 'A' ? 'snapshotComparison.baselineEmpty' : 'snapshotComparison.candidateEmpty')} />}
        {source && slice && session && <SnapshotLifecyclePreview key={getRendererSessionKey(session)}
            role={role} source={source} session={session} slice={slice} cancelPick={cancelPick} resolving={resolving} {...marker}
            onSelectEvent={(id, timeline) => { side.selectEvent(id, timeline); onBlock?.(id); }} />}
        {pickError && <PickError role="alert">{pickError}</PickError>}
    </SnapshotChartCard>;
});

export default SnapshotPreview;

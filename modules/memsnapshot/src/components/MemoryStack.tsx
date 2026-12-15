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
import type { MemSnapshotContext } from '../state/MemSnapshotContext';
import { getStateRenderer } from '../rendering/stateWorker/worker';
import { useLifecycleRange } from '../common/shared/hooks/useLifecycleRange';
import React, { useEffect, useRef, useState } from 'react';
import { Select, CollapsiblePanel } from '@insight/lib/components';
import { useTranslation } from 'react-i18next';
import { observer } from 'mobx-react';
import { runInAction } from 'mobx';

import { message } from 'antd';

import { Label } from '../common/components/Common';
import { getBarNewData, getBlockTableData, getEventTableData, getPotentialLeakStats, preloadSnapshotSliceOverviews } from '../loaders/data';

import { MemoryBlockDiagram } from '../common/components/leaks/MemoryBlockDiagram';
import { getInitialZoomDomain } from '../common/components/leaks/zoomDomain';
import MemoryDataZoom from '../common/components/MemoryDataZoom';
import { getBlockRenderer } from '../common/leaksWorker/blockWorker/worker';
import { MemoryStateDiagram } from './MemoryStateDiagram';
import PotentialLeakStats from './PotentialLeakStats';
import { overviewCacheKey } from '../common/components/snapshotOverview';
import MemSnapshotSliceOverview from './MemSnapshotSliceOverview';
import { FrameTreePanel } from './FrameTreePanel';
import { FrameTreeTabs } from '../frameTree/FrameTreeTabs';
import { resolveFrameTreeEvent } from '../frameTree/timeline';
import type { SnapshotEventMarker } from '../frameTree/timeline';
interface FrameTreeSelection {
    markers: SnapshotEventMarker[];
    activeId?: number;
}
const isValidRange = (range: [number, number]): boolean => Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] < range[1];
const MemoryStack = observer(({ session }: {
    session: MemSnapshotContext;
}): React.ReactElement => {
    const { removeMemoryBlockCaches: workerRemoveMemoryBlockCaches, setBlockGraphGlobalMaxSize: workerSetBlockGraphGlobalMaxSize } = getBlockRenderer(session);
    const { selectItem: workerSelectStateItem } = getStateRenderer(session);

    const { t } = useTranslation('leaks');
    const frameTreeScopeKey = JSON.stringify([
        session.fileHash, session.dbPath, session.deviceId, session.eventType,
        session.memSnapshotParseFileId, session.memSnapshotParseLoading, session.memSnapshotCacheRefreshPending,
    ]);
    const frameTreeDataKey = JSON.stringify([frameTreeScopeKey, session.selectedSliceIndex]);
    const frameTreeScopeKeyRef = useRef(frameTreeScopeKey);
    frameTreeScopeKeyRef.current = frameTreeScopeKey;
    const frameTreeSequence = useRef(0);
    const frameTreeEpoch = useRef(0);
    const [frameTreeSelections, setFrameTreeSelections] = useState<{ key: string; slices: Record<number, FrameTreeSelection> }>({
        key: frameTreeScopeKey, slices: {},
    });
    const frameTreeSelection = frameTreeSelections.key === frameTreeScopeKey
        ? frameTreeSelections.slices[session.selectedSliceIndex]
        : undefined;
    const updateFrameTreeSelection = (
        update: (current: FrameTreeSelection) => FrameTreeSelection,
        sliceIndex = session.selectedSliceIndex,
    ): void => {
        setFrameTreeSelections(current => {
            const slices = current.key === frameTreeScopeKey ? current.slices : {};
            return { key: frameTreeScopeKey, slices: { ...slices, [sliceIndex]: update(slices[sliceIndex] ?? { markers: [] }) } };
        });
    };
    // Only custom names are stored; default names follow the current language and resolved event.
    const timeMarkers = (frameTreeSelection?.markers ?? []).map(marker => ({
        ...marker, label: marker.label || t('frameTree.marker', { event: marker.eventId ?? Math.floor(marker.coordinate) }),
    }));
    const activeTimeMarker = frameTreeSelection?.activeId;
    useEffect(() => {
        frameTreeEpoch.current++;
        setFrameTreeSelections({ key: frameTreeScopeKey, slices: {} });
        return () => { frameTreeEpoch.current++; };
    }, [frameTreeScopeKey]);
    const removeTimeMarker = (id: number): void => {
        updateFrameTreeSelection(current => {
            const index = current.markers.findIndex(marker => marker.id === id);
            const markers = current.markers.filter(marker => marker.id !== id);
            return {
                ...current,
                markers,
                activeId: current.activeId === id
                    ? markers[Math.max(0, index - 1)]?.id
                    : current.activeId,
            };
        });
    };
    const locateTimeMarker = (id: number): void => {
        updateFrameTreeSelection(current => current.markers.some(marker => marker.id === id) ? { ...current, activeId: id } : current);
    };
    const selectFrameTreeEvent = (coordinate: number): void => {
        const key = frameTreeScopeKey;
        const deviceId = session.deviceId;
        const sliceIndex = session.selectedSliceIndex;
        const epoch = frameTreeEpoch.current;
        const id = ++frameTreeSequence.current;
        const marker: SnapshotEventMarker = { id, coordinate, label: '', resolving: true };
        updateFrameTreeSelection(current => ({ activeId: id, markers: [...current.markers, marker] }));
        const finish = (result: Partial<SnapshotEventMarker>): void => {
            if (frameTreeEpoch.current !== epoch || frameTreeScopeKeyRef.current !== key) return;
            updateFrameTreeSelection(current => {
                if (!current.markers.some(item => item.id === id)) return current;
                const duplicate = result.eventId === undefined
                    ? undefined
                    : current.markers.find(other => other.id !== id && other.eventId === result.eventId);
                return {
                    ...current,
                    activeId: duplicate && current.activeId === id ? duplicate.id : current.activeId,
                    markers: current.markers.flatMap(item => item.id !== id
                        ? [item]
                        : duplicate
                            ? []
                            : [{
                                ...item,
                                resolving: false,
                                ...result,
                            }]),
                };
            }, sliceIndex);
        };
        if (session.memSnapshotParseLoading || session.memSnapshotCacheRefreshPending || !session.snapshotParsingComplete) {
            finish({ error: t('frameTree.parsing') });
            return;
        }
        void resolveFrameTreeEvent(coordinate, deviceId, sliceIndex)
            .then(eventId => finish(eventId === null ? { error: t('frameTree.noEvent') } : { eventId }))
            .catch(error => finish({ error: error instanceof Error ? error.message : String(error) }));
    };
    const [zoomData, setZoomData] = useState<Array<[number, number]>>([]);
    const [zoomMinTime, setZoomMinTime] = useState<number>(Number.MAX_SAFE_INTEGER);
    const [zoomMaxTime, setZoomMaxTime] = useState<number>(Number.MIN_SAFE_INTEGER);
    const {
        selectedRange, setSelectedRange, selectedRangeRef, zoomRangeRef, debouncedRangeRequestRef,
        debouncedCommitRangeRef, rangeRequestSeqRef, commitRangeSideEffects,
        requestRangeData, selectedZoomChange, syncDataZoomRange,
    } = useLifecycleRange(session, {
        synchronizeSlider: true,
        onRangeCommit: (): void => {
            if (session.autoFilterPotentialLeaks) { void getBlockTableData(session); void getEventTableData(session); }
        },
    });
    const deviceSlices = session.snapshotSlices[session.deviceId];
    const readySlicesSignature = JSON.stringify(deviceSlices?.readySlices ?? []);

    useEffect(() => {
        const newIdOpts = Object.keys(session.deviceIds).map((id: string) => ({ label: id, value: id }));
        if (newIdOpts.length > 0) {
            const nextDeviceId = newIdOpts.some((option: {
                value: string;
            }) => option.value === session.deviceId)
                ? session.deviceId
                : newIdOpts[0].value;
            const newTypeOpts = session.deviceIds[nextDeviceId].map((type: string) => ({ label: type, value: type }));
            const nextEventType = newTypeOpts.some((option: {
                value: string;
            }) => option.value === session.eventType)
                ? session.eventType
                : newTypeOpts[0].value;
            runInAction(() => {
                session.deviceIdOpts = newIdOpts;
                session.typeOpts = newTypeOpts;
                session.deviceId = nextDeviceId;
                session.eventType = nextEventType;
            });
        }
        return () => {
        };
    }, [session.deviceIds]);
    useEffect(() => {
        debouncedRangeRequestRef.current?.cancel();
        debouncedCommitRangeRef.current?.cancel();
        rangeRequestSeqRef.current++;
        selectedRangeRef.current = undefined;
        setSelectedRange(undefined);
        if (session.deviceId === '') { return; }
        // Replace invalidated trace requests after cancelling the previous context's zoom work.
        void getBarNewData(session);
    }, [session, session.fileHash, session.module, session.deviceIds, session.deviceId,
        session.eventType, session.selectedSliceIndex]);
    useEffect(() => {
        if (session.deviceId === '' || !deviceSlices) {
            return;
        }
        if (!deviceSlices.readySlices.includes(session.selectedSliceIndex)) {
            const nextSlice = deviceSlices.readySlices.length > 0 ? Math.max(...deviceSlices.readySlices) : -1;
            runInAction(() => {
                session.selectedSliceIndex = nextSlice;
            });
        }
        // 新分窗就绪时只补齐全局缩略趋势，不刷新当前分窗。
        void preloadSnapshotSliceOverviews(session);
    }, [session.module, session.deviceId, session.eventType, readySlicesSignature,
        session.snapshotParsingComplete, session.memSnapshotCacheRefreshPending]);
    useEffect(() => {
        if (session.memSnapshotParseLoading || !session.memSnapshotCacheRefreshPending ||
                session.deviceId === '' || session.selectedSliceIndex < 0) {
            return;
        }
        const refreshFinalizedSnapshot = async (): Promise<void> => {
            const fileHash = session.fileHash;
            let cacheRemovalSucceeded = false;
            try {
                try {
                    await workerRemoveMemoryBlockCaches({ fileHash });
                    cacheRemovalSucceeded = true;
                } catch (error) {
                    message.error(error instanceof Error ? error.message : String(error));
                }
                if (session.fileHash !== fileHash || session.module !== 'memsnapshot') {
                    return;
                }
                if (cacheRemovalSucceeded) {
                    runInAction(() => {
                        session.memSnapshotCacheRefreshPending = false;
                    });
                }
                // 所有反插和完整性校验结束后，再统一刷新一次当前分窗。
                // 删除缓存失败时先保持 pending，让本次 getBarNewData 绕过过期 OPFS 缓存。
                debouncedRangeRequestRef.current?.cancel();
                selectedRangeRef.current = undefined;
                setSelectedRange(undefined);
                await getBarNewData(session);
            } finally {
                if (session.fileHash === fileHash && session.module === 'memsnapshot') {
                    runInAction(() => {
                        session.memSnapshotCacheRefreshPending = false;
                    });
                }
            }
        };
        void refreshFinalizedSnapshot();
    }, [
        session.memSnapshotParseLoading,
        session.memSnapshotCacheRefreshPending,
        session.module,
        session.deviceId,
        session.selectedSliceIndex,
        session.fileHash,
    ]);
    const snapshotGlobalMaxSize = session.snapshotGlobalMaxSizes[session.deviceId]?.[session.eventType] ?? 0;
    useEffect(() => {
        workerSetBlockGraphGlobalMaxSize({
            maxSize: snapshotGlobalMaxSize,
        });
    }, [session.module, session.fileHash, session.deviceId, session.eventType, snapshotGlobalMaxSize]);
    useEffect(() => {
        setZoomData([]);
        const { minTime, maxTime } = getInitialZoomDomain({
            blockMinTimestamp: session.leaksWorkerInfo.sizeInfo.minTimestamp,
            blockMaxTimestamp: session.leaksWorkerInfo.sizeInfo.maxTimestamp,
            allocationMinTimestamp: session.allocationData.minTimestamp,
            allocationMaxTimestamp: session.allocationData.maxTimestamp,
            funcMinTimestamp: 0,
            funcMaxTimestamp: 0,
        });
        setZoomMinTime(minTime);
        setZoomMaxTime(maxTime);
        zoomRangeRef.current = { min: minTime, max: maxTime };
        if (selectedRangeRef.current === undefined) {
            commitRangeSideEffects([minTime, maxTime]);
        }
    }, [
        session.module,
        session.allocationData.allocations,
        session.leaksWorkerInfo.sizeInfo.minTimestamp,
        session.leaksWorkerInfo.sizeInfo.maxTimestamp,
        0,
        0,
    ]);
    useEffect(() => {
        if (session.selectedSliceIndex < 0) {
            debouncedRangeRequestRef.current?.cancel();
            debouncedCommitRangeRef.current?.cancel();
        }
    }, [session.module, session.selectedSliceIndex, session.memSnapshotParseFileId]);
    useEffect(() => {
        // Leak stats should only follow the committed session range after the selected
        // snapshot slice is ready. Importing a new pickle must not query the unfinished db.
        getPotentialLeakStats(session);
    }, [session.module, session.deviceId, session.minTime, session.maxTime, session.selectedSliceIndex]);

    return (<>
        <div data-testid="blockDiagramPanel">
            <CollapsiblePanel title={t('BlockGraph')} style={{ minWidth: 1000 }}>
                <Label name={t('DeviceID')}/>
                <Select id={'select-deviceId'} style={{ marginRight: 20 }} value={session.deviceId} size="middle" onChange={(value): void => {
                    runInAction(() => {
                        session.typeOpts = session.deviceIds[value].map((type: string) => ({ label: type, value: type }));
                        session.deviceId = value;
                        session.eventType = session.deviceIds[value][0];
                    });
                }} options={session.deviceIdOpts}/>
                <Label name={t('Type')}/>
                <Select id={'select-type'} value={session.eventType} size="middle" onChange={(value): void => {
                    runInAction(() => {
                        session.eventType = value;
                    });
                }} options={session.typeOpts.map((option: {
                    label: string | number;
                    value: string | number;
                }) => ({
                    ...option,
                    label: option.value === 'BLOCK' ? 'PTA_BLOCK' : option.label,
                }))}/>
                {<PotentialLeakStats session={session}/>}
                <div id="barContent" style={{ overflow: 'hidden', padding: 0, position: 'relative' }}>
                    <MemoryBlockDiagram session={session} enhancedControls windowKey={session.selectedSliceIndex}
                        timeMarkers={timeMarkers} onSelectTimestamp={selectFrameTreeEvent}
                        onRemoveTimeMarker={removeTimeMarker} onLocateTimeMarker={locateTimeMarker}
                        onUpdateTimeMarker={(id, updates): void => updateFrameTreeSelection(current => ({
                            ...current, markers: current.markers.map(marker => marker.id === id ? { ...marker, ...updates } : marker),
                        }))}
                        onClearTimeMarkers={(): void => updateFrameTreeSelection(() => ({ markers: [] }))}
                        onSelectBlock={(selectionVersion): void => {
                            workerSelectStateItem({ item: null, selectionVersion });
                            runInAction(() => { session.stateWorkerInfo.clickItem = null; session.clickEventItem = null; });
                        }} onResetTransform={() => {
                            const { min, max } = zoomRangeRef.current;
                            const fullRange: [number, number] = [min, max];
                            if (!isValidRange(fullRange)) {
                                return;
                            }
                            selectedRangeRef.current = fullRange;
                            setSelectedRange(fullRange);
                            debouncedRangeRequestRef.current?.cancel();
                            debouncedCommitRangeRef.current?.cancel();
                            commitRangeSideEffects(fullRange);
                            requestRangeData(fullRange);
                        }} onTransformChange={syncDataZoomRange}/>
                    {deviceSlices
                        ? <MemSnapshotSliceOverview deviceSlices={deviceSlices} overviewData={session.sliceOverviewData[overviewCacheKey(session.deviceId, session.eventType)] ?? {}} selectedSliceIndex={session.selectedSliceIndex} selectedRange={selectedRange} onSelectSlice={(sliceIndex): void => {
                            if (!(deviceSlices.slices[sliceIndex]?.ready)) {
                                return;
                            }
                            runInAction(() => {
                                session.selectedSliceIndex = sliceIndex;
                            });
                        }} onRangeChange={selectedZoomChange}/>
                        : <MemoryDataZoom session={session} module={session.module} offsetLeft={95} offsetRight={105} dataSource={zoomData} minTime={zoomMinTime} maxTime={zoomMaxTime} selectedRange={selectedRange} selectedZoomChange={selectedZoomChange}/>}
                </div>
            </CollapsiblePanel>
        </div>
        <CollapsiblePanel title={t('frameTree.title')} testId="frameTreePanel" collapsible destroy={false}>
            {timeMarkers.length === 0
                ? <FrameTreePanel context={null} embedded />
                : <FrameTreeTabs type="editable-card" hideAdd size="small" activeKey={String(activeTimeMarker)}
                    onChange={(id): void => locateTimeMarker(Number(id))}
                    onEdit={(id, action): void => { if (action === 'remove') removeTimeMarker(Number(id)); }}
                    items={timeMarkers.map(marker => ({
                        key: String(marker.id),
                        label: <span title={`${marker.label} \u00b7 ${t('frameTree.event')} ${marker.eventId ?? Math.floor(marker.coordinate)}`}>{marker.label}</span>,
                        children: <div data-testid="snapshot-breakdown" data-marker-id={marker.id}>
                            <FrameTreePanel embedded context={marker.eventId === undefined
                                ? null
                                : {
                                    datasetKey: frameTreeDataKey, deviceId: session.deviceId, eventId: marker.eventId,
                                }} resolving={marker.resolving} selectionError={marker.error} />
                        </div>,
                    }))} />}
        </CollapsiblePanel>
        {<CollapsiblePanel title={t('stateDiagram')} testId="stateDiagramPanel" style={{ minWidth: 1000 }}>
            <MemoryStateDiagram session={session}/>
        </CollapsiblePanel>}
    </>);
});
export default MemoryStack;

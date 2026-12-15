import { useMemo, useState } from 'react';
import { runInAction } from 'mobx';
import { createSession } from '../application/session';
import type { MemSnapshotSliceInfo } from '../state/MemSnapshotState';
import type { ComparisonSource } from './queries';

export const useSnapshotComparisonSide = (role: 'A' | 'B', path: string, source?: ComparisonSource,
    preferredDevice?: string, preferredWindow?: number): SnapshotComparisonSide => {
    const [selection, setSelection] = useState<{ path: string; device?: string; window?: number }>();
    const chosen = selection?.path === path ? selection : undefined;
    const deviceId = [chosen?.device, preferredDevice, ...Object.keys(source?.devices ?? {})]
        .find(id => id !== undefined && source?.devices[id]) ?? '';
    const slices = source?.devices[deviceId]?.slices ?? [];
    const requestedWindow = chosen ? chosen.window : preferredWindow;
    const slice = slices.find(item => item.index === requestedWindow) ?? slices[0];
    const revision = source?.revision;
    const session = useMemo(() => {
        if (!source || !deviceId) return undefined;
        const preview = createSession();
        runInAction(() => {
            preview.dbPath = source.path;
            preview.fileHash = source.revision;
            preview.comparisonScope = { snapshotComparisonFile: source.path, snapshotComparisonRevision: source.revision };
            preview.deviceId = deviceId;
            preview.deviceIds = { [deviceId]: source.types?.[deviceId]?.length ? source.types[deviceId] : ['BLOCK'] };
            preview.eventType = preview.deviceIds[deviceId][0];
            preview.snapshotSlices = source.devices;
            preview.selectedSliceIndex = slice?.index ?? -1;
            preview.loadingBlocks = true;
        });
        return preview;
    }, [path, revision, deviceId]);
    const [event, setEvent] = useState<{ session: typeof session; slice: number; id: number }>();
    const eventId = event && event.session === session && event.slice === slice?.index ? event.id : slice?.endEventId;
    const selectEvent = (id: number, fromTimeline = false, targetSliceIndex = slice?.index): void => {
        const target = slices.find(item => item.index === targetSliceIndex);
        if (!session || !target || !Number.isSafeInteger(id) || id < target.startEventId || id > target.endEventId ||
            (target.index === slice?.index && id === eventId)) return;
        runInAction(() => {
            if (!fromTimeline) {
                session.selectionVersion++;
                if (session.clickEventItem?.id !== id) session.clickEventItem = null;
            }
            session.stateWorkerInfo.clickItem = null;
        });
        if (target.index !== slice?.index) setSelection({ path, device: deviceId, window: target.index });
        setEvent({ session, slice: target.index, id });
    };
    return {
        role,
        path,
        source,
        session,
        deviceId,
        slices,
        slice,
        eventId,
        selectEvent,
        selectDevice: device => {
            setSelection({ path, device });
            setEvent(undefined);
        },
        selectSlice: index => {
            if (index === slice?.index) return;
            setSelection({ path, device: deviceId, window: index });
            setEvent(undefined);
        },
    };
};

export interface SnapshotComparisonSide {
    role: 'A' | 'B';
    path: string;
    source?: ComparisonSource;
    session?: ReturnType<typeof createSession>;
    deviceId: string;
    slices: MemSnapshotSliceInfo[];
    slice?: MemSnapshotSliceInfo;
    eventId?: number;
    selectDevice: (device: string) => void;
    selectSlice: (index: number) => void;
    selectEvent: (id: number, fromTimeline?: boolean, targetSliceIndex?: number) => void;
}

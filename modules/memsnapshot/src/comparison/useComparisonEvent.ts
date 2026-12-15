import { useEffect, useState } from 'react';
import { getSnapshotBlockTable, getSnapshotDetail } from '../api/requests';
import { peakErrorDetails } from './stackComparison';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

interface Choice { id: number; label: string }
interface BlockEvents { block: number; choices: Choice[] }
interface Pick { scope: string; block?: number; blockSlice?: number; event?: number; choices?: Choice[] }

export async function getBlockEvents(session: NonNullable<SnapshotComparisonSide['session']>, sliceIndex: number | undefined, block: number): Promise<BlockEvents> {
    const detail = await getSnapshotDetail({ type: 'block', id: block, deviceId: session.deviceId, sliceIndex, ...session.comparisonScope });
    const choices = ['Alloc Event', 'Free Requested Event', 'Free Completed Event'].flatMap(label => {
        const id = detail[label]?.ID;
        return Number.isSafeInteger(id) && id >= 0 ? [{ id, label }] : [];
    });
    return { block, choices };
}

// Resolve an event chosen by ID or on the time axis in the displayed device and window.
export async function findEventBlock(session: NonNullable<SnapshotComparisonSide['session']>, sliceIndex: number, id: number): Promise<number | undefined> {
    const scope = { ...session.comparisonScope, deviceId: session.deviceId, sliceIndex };
    const eventType = session.eventType;
    const event = await getSnapshotDetail({ ...scope, type: 'event', id });
    if (event.ID !== id) return undefined;
    const column = event.Action === 'alloc' ? 'allocEventId' : event.Action === 'free_completed' ? 'freeEventId' : undefined;
    const params = { ...scope, eventType, isTable: true, orderBy: 'id', currentPage: 1 };
    if (column) {
        const page = await getSnapshotBlockTable({ ...params, rangeFilters: { [column]: [id, id] }, pageSize: 1 });
        return page.total === 1 ? page.blocks[0]?.id : undefined;
    }
    if (event.Action !== 'free_requested' || !event.Address) return undefined;
    // Addresses can be reused. Limit candidates to the event instant and verify the exact address
    // because the table's text filter is a substring search.
    const address = BigInt(event.Address);
    const pageSize = 16;
    for (let currentPage = 1; ; currentPage++) {
        const page = await getSnapshotBlockTable({
            ...params,
            currentPage,
            pageSize,
            startTimestamp: id,
            endTimestamp: id,
            filters: { address: BigInt.asIntN(64, address).toString() },
        });
        for (const block of page.blocks) {
            if (block.address !== address.toString()) continue;
            const related = await getBlockEvents(session, sliceIndex, block.id);
            if (related.choices.some(choice => choice.label === 'Free Requested Event' && choice.id === id)) return block.id;
        }
        if (!page.blocks.length || currentPage * pageSize >= page.total) return undefined;
    }
}

export interface ComparisonEvent {
    eventId?: number;
    sliceIndex?: number;
    choices: Choice[];
    block?: number;
    blockSlice?: number;
    error?: string;
    loading: boolean;
    retry: () => void;
    valid: (id: number) => boolean;
    pickBlock: (id: number) => void;
    pickEvent: (id: number, related?: BlockEvents) => void;
    chooseRelated: (id: number) => void;
}

export function useComparisonEvent(side: SnapshotComparisonSide, enabled: boolean): ComparisonEvent {
    const scope = JSON.stringify([side.path, side.source?.revision, side.deviceId]);
    const [pick, setPick] = useState<Pick>();
    const [resolved, setResolved] = useState<{ key: string; choices: Choice[]; error?: string }>();
    const current = pick?.scope === scope ? pick : undefined;
    const block = current?.block;
    const key = JSON.stringify([scope, current?.blockSlice, block]);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!enabled || block === undefined || !side.session || current?.choices) return;
        let active = true;
        void getBlockEvents(side.session, current?.blockSlice, block).then(({ choices }) => {
            if (active) setResolved({ key, choices });
        }).catch(reason => { if (active) setResolved({ key, choices: [], error: peakErrorDetails(reason) }); });
        return () => { active = false; };
    }, [enabled, key, attempt, current?.choices]);
    const result = resolved?.key === key ? resolved : undefined;
    const choices = current?.choices ?? result?.choices ?? [];
    const eventId = current?.event ?? choices[0]?.id;
    const sliceFor = (id?: number): SnapshotComparisonSide['slice'] => side.slices.find(s => s.ready && id !== undefined && id >= s.startEventId && id <= s.endEventId);
    return {
        eventId,
        sliceIndex: sliceFor(eventId)?.index,
        choices,
        block,
        blockSlice: current?.blockSlice,
        error: current?.choices ? undefined : result?.error,
        loading: block !== undefined && !current?.choices && !result,
        retry: () => { setResolved(undefined); setAttempt(n => n + 1); },
        valid: (id: number) => Number.isSafeInteger(id) && !!sliceFor(id),
        pickBlock: (id: number) => setPick({ scope, block: id, blockSlice: side.slice?.index }),
        pickEvent: (id: number, related?: BlockEvents) => setPick({ scope, event: id, ...related, blockSlice: related && side.slice?.index }),
        chooseRelated: (id: number) => setPick({ ...current, scope, event: id }),
    };
}

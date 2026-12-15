import type { BlockHitPoint } from '../common/types/blockPicking';
import { Popover } from 'antd';
import { SettingOutlined, AreaChartOutlined, BarChartOutlined, DatabaseOutlined, ProfileOutlined, ApartmentOutlined, TableOutlined } from '@ant-design/icons';
import React, { useEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { observer } from 'mobx-react';
import { createPortal } from 'react-dom';
import { ComparisonSelect } from './ComparisonSelect';
import { useTranslation } from 'react-i18next';
import { runInAction } from 'mobx';
import type { MemSnapshotContext } from '../state/MemSnapshotContext';
import { SnapshotWindowSelect } from '../components/SnapshotWindowSelect';
import { getBlockEvents, useComparisonEvent } from './useComparisonEvent';
import { getBlockRenderer } from '../common/leaksWorker/blockWorker/worker';
import { getStateRenderer } from '../rendering/stateWorker/worker';
import { resolveFrameTreeEvent } from '../frameTree/timeline';
import { peakErrorDetails } from './stackComparison';
import SnapshotPreview from './SnapshotPreview';
import { sourceAccent } from './SnapshotChartCard';
import { normalizeSnapshotPath, type ComparisonSource } from './queries';
import { useSnapshotComparisonSide, type SnapshotComparisonSide } from './useSnapshotComparisonSide';
import { SnapshotPoolComparison, useSnapshotPoolState } from './SnapshotPoolComparison';
import { SnapshotSelectionDetails } from './SnapshotSelectionDetails';
import { SnapshotMemoryBreakdown, SnapshotStackComparison, useMosaicComparison } from './SnapshotStackComparison';
import { SnapshotSidePanels } from './SnapshotSidePanels';
import MemoryTable from '../components/MemoryTable';
import { isMemoryBlockLoadReady } from '../common/components/blockLoadState';
import { STACKED_LIFECYCLE_CONTAINER, ComparisonColumnProvider, ComparisonSplit, EXPANDED_LIFECYCLE_CONTAINER, FOLDED_RAIL_SIZE, SplitHandle } from './ComparisonSplit';

const DeviceControls = styled.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    > .ant-select { flex: none; max-width: 100%; }
`;

const SourceControls = ({ side }: { side: SnapshotComparisonSide }): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { role, source, deviceId, session, slice } = side;
    const anchor = useRef<HTMLDivElement>(null);
    const [compact, setCompact] = useState(true);
    useEffect(() => {
        const toolbar = anchor.current?.closest('[data-comparison]');
        if (!toolbar) return;
        const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= 1280));
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, []);
    const controls = <DeviceControls>
        {source && <ComparisonSelect<string> style={{ width: 112 }} size="small" value={deviceId} aria-label={`${t(role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate')} ${t('DeviceID')}`}
            options={Object.keys(source.devices).map(id => ({ value: id, label: `Device ${id}` }))}
            onChange={side.selectDevice} />}
        {session && slice && <SnapshotWindowSelect key={deviceId} session={session} index={slice.index} deviceId={deviceId}
            width={120} label={`${t(role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate')} ${t('snapshotWindow')}`}
            onSelect={side.selectSlice} />}
    </DeviceControls>;
    const label = `${t(role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate')} · Device ${deviceId}`;
    return <div ref={anchor}>{compact
        ? <Popover trigger="click" placement="bottomRight" content={controls}>
            <button type="button" className="scope-settings" aria-label={label} title={label}><SettingOutlined /></button>
        </Popover>
        : controls}</div>;
};

const MAIN_DIVIDER = 10;
const MIN_PANE_WIDTH = 320;
const MIN_PANE_HEIGHT = 160;
const SNAP_DISTANCE = 24;

const Workspace = styled.div<{ $columns: boolean; $share: number }>`
    display: grid;
    position: relative;
    --comparison-content-inset: 6px 8px;
    @media (max-width: 1000px) { --comparison-content-inset: 2px; }
    isolation: isolate;
    ${props => {
        const minimum = `min(${props.$columns ? MIN_PANE_WIDTH : MIN_PANE_HEIGHT}px, calc((100% - ${MAIN_DIVIDER}px) / 3))`;
        const track = (share: number): string => share === 0 ? `${FOLDED_RAIL_SIZE}px` : `minmax(${minimum}, ${share}fr)`;
        const tracks = `${track(props.$share)} ${MAIN_DIVIDER}px ${track(1 - props.$share)}`;
        return props.$columns
            ? { gridTemplateColumns: tracks, gridTemplateRows: 'minmax(0, 1fr)' }
            : { gridTemplateRows: tracks, gridTemplateColumns: 'minmax(0, 1fr)' };
    }}
    > [role='separator'] { grid-area: ${props => props.$columns ? '1 / 2' : '2 / 1'}; }
    > [data-folded-rail][data-drop-target=true] { border-color: ${p => p.theme.primaryColor}; }
    @media (hover: hover) and (pointer: fine) {
        * { scrollbar-color: transparent transparent; }
        *:hover, *:focus-within { scrollbar-color: ${p => p.theme.borderColorLighter} transparent; }
        *:not(:hover):not(:focus-within)::-webkit-scrollbar-thumb { background: transparent; }
    }
    > [hidden] { display: none; }
    min-width: 0;
    flex: 1;
    min-height: 0;
`;

const Charts = styled.div<{ $stacked: boolean }>`
    flex: 1;
    min-height: 0;
    overflow: hidden;
    container-name: ${props => props.$stacked ? STACKED_LIFECYCLE_CONTAINER : EXPANDED_LIFECYCLE_CONTAINER};
    container-type: size;
    height: 100%;
    padding: var(--comparison-content-inset);
    box-sizing: border-box;
    display: grid;
    > [data-comparison-split][data-stacked] > div:not([role="separator"]) { overflow: hidden; }
`;

const Pane = styled.section`
    container: dock-pane / inline-size;
    min-width: 0;
    min-height: 0;
    border: 1px solid ${p => p.theme.borderColorLighter};
    border-radius: 6px;
    background: ${p => p.theme.mode === 'light' ? p.theme.backgroundColor : p.theme.bgColorCommon};
    position: relative;
`;
// Reserve the same room for translated tab names in both languages.
const TAB_STRIP_PADDING = 16;
const TAB_WIDTH_BUDGET = 164;
const TIMELINE_LABEL_EXTRA = 100;
const TabStrip = styled.div<{ $fullWidth: number }>`
    display: flex;
    align-items: center;
    min-height: 38px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    button { flex: none; }
    padding-inline: 8px;
    .dock-icon { display: inline-flex; }
    @container dock-pane (max-width: ${p => p.$fullWidth}px) {
        button:not([aria-selected=true]) .dock-label { display: none; }
    }
    @container dock-pane (max-width: 580px) {
        --tab-gap: 2px;
        min-height: 28px; padding-inline: 2px;
        && button { height: 24px; width: 32px; padding: 0; }
        .dock-label { display: none; }
        .dock-icon { display: inline-flex; font-size: 15px; }
    }
    gap: var(--tab-gap, 4px);
    border-radius: 6px 6px 0 0;
    border-bottom: 1px solid ${p => p.theme.borderColorLighter};
    [data-folded-rail] > & {
        box-sizing: border-box;
        height: 100%;
        border-bottom: 0;
    }
    &[aria-orientation=vertical] {
        flex-direction: column;
        padding-block: 4px;
        overflow-y: auto;
    }
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 30px;
        border-radius: 7px;
        border: 0;
        background: transparent;
        color: ${p => p.theme.textColorSecondary};
        white-space: nowrap;
        padding: 0 8px;
        cursor: default;
        user-select: none;
        transition: background-color 100ms ease-out;
    }
    @media (hover: hover) {
        &[data-dragging=false] button:not([aria-selected=true]):hover {
            background: color-mix(in srgb, ${p => p.theme.textColorPrimary} 5%, transparent);
            color: ${p => p.theme.textColorPrimary};
        }
    }
    button[data-source=true] { opacity: 0; }
    button[aria-selected=true] {
        color: ${p => p.theme.textColorPrimary};
        background: color-mix(in srgb, ${p => p.theme.textColorPrimary} 10%, transparent);
    }
    &[data-dragging=true] button { transition: transform 145ms ease-out; }
    button[data-shift="1"] { transform: translateX(calc(var(--drag-width) + var(--tab-gap, 4px))); }
    button[data-shift="-1"] { transform: translateX(calc(0px - var(--drag-width) - var(--tab-gap, 4px))); }
    position: relative;
    button[data-movable=true] { touch-action: none; }
    button > span { pointer-events: none; }
    .drop-slot {
        position: absolute;
        pointer-events: none;
        top: 50%;
        left: 0;
        border-radius: 7px;
        background: color-mix(in srgb, ${p => p.theme.textColorPrimary} 6%, transparent);
        transition: transform 145ms ease-out;
    }
    @media (prefers-reduced-motion: reduce) {
        && button, .drop-slot { transition: none; }
    }
`;
const FloatingTab = styled.div`
    position: fixed;
    inset: 0 auto auto 0;
    z-index: 1000;
    pointer-events: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    white-space: nowrap;
    border-radius: 7px;
    background: ${p => p.theme.mode === 'light' ? p.theme.backgroundColor : p.theme.bgColorCommon};
    color: ${p => p.theme.textColorPrimary};
    box-shadow: 0 2px 8px #0002, 0 0 0 1px ${p => p.theme.borderColorLight};
`;
const ViewBody = styled.div`
    position: relative;
    z-index: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    margin: 40px 2px 2px;
    container: analysis-pane / inline-size;
`;

const PanelContent = styled.div`
    container-type: inline-size;
    padding: var(--comparison-content-inset);
`;

const SplitContent = styled(PanelContent)`
    height: 100%;
    grid-template-rows: minmax(0, 1fr);
    display: grid;
    box-sizing: border-box;
    > div { min-width: 0; min-height: 0; }
`;
const OverviewContent = styled(SplitContent)`
    padding: 0;
`;
const PoolContent = styled(SplitContent)`
    > div { grid-auto-rows: minmax(0, 1fr); }
    > div > div { min-height: 0; }
`;
const SystemContent = styled(SplitContent)`
    section[data-detail-column] {
        min-height: 0;
        overflow: hidden;
        display: flex;
        flex-direction: column;
    }
`;

const RESULTS = 'results';
const TREE = 'tree';
const POOL = 'pool';
const DETAILS = 'details';
const SYSTEM = 'system';

const SnapshotPairPreview = observer(({ session, baselinePath, candidatePath, baselineDevice, baselineWindow, baselineControls, candidateControls, columns }: {
    columns: boolean;
    baselineControls: HTMLDivElement | null;
    candidateControls: HTMLDivElement | null;
    baselinePath: string;
    candidatePath: string;
    session: MemSnapshotContext;
    baselineDevice?: string;
    baselineWindow?: number;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const chartsRef = useRef<HTMLDivElement>(null);
    const [groups, setGroups] = useState<string[][]>([['charts'], [POOL, DETAILS, SYSTEM, TREE, RESULTS]]);
    const [selected, setSelected] = useState<string[]>(['charts', POOL]);
    const [visited, setVisited] = useState(new Set(['charts', POOL, DETAILS]));
    const drag = useRef<{
        key: string; pointerId: number; x: number; y: number; moving: boolean;
        rect: DOMRect; iconOnly: boolean; font: string; transform: string;
    }>();
    const floating = useRef<HTMLDivElement>(null);
    const suppressTabClick = useRef(false);
    const [draggingKey, setDraggingKey] = useState<string>();
    const [target, setTarget] = useState<{ pane: number; index: number; x: number }>();
    const workspace = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const root = workspace.current;
        if (!root) return;
        const observer = new ResizeObserver(entries => {
            for (const { target: strip } of entries) {
                const pane = strip.parentElement?.dataset.dockPane;
                root.style.setProperty(`--dock-header-${pane}`, `${strip.getBoundingClientRect().height + 2}px`);
            }
        });
        root.querySelectorAll('section[data-dock-pane] > [role="tablist"]').forEach(strip => observer.observe(strip));
        return () => observer.disconnect();
    }, []);
    const columnSplit = useState(0.5);
    const rowSplit = useState(0.5);
    const [share, setShare] = columns ? columnSplit : rowSplit;
    const restore = useRef({ columns: 0.5, rows: 0.5 });
    const layout = columns ? 'columns' : 'rows';
    const cursor = useRef(0);
    const available = (): number => Math.max(0, (workspace.current?.[columns ? 'clientWidth' : 'clientHeight'] ?? 0) - MAIN_DIVIDER);
    const minimum = (size: number): number => Math.min(columns ? MIN_PANE_WIDTH : MIN_PANE_HEIGHT, size / 3);
    const startResize = (): void => {
        const size = available();
        const host = workspace.current;
        const divider = host?.querySelector(':scope > [role="separator"]');
        const axis = columns ? 'left' : 'top';
        cursor.current = host && divider
            ? divider.getBoundingClientRect()[axis] - host.getBoundingClientRect()[axis]
            : size * share;
        if (share > 0 && share < 1) restore.current[layout] = share;
    };
    const resize = (delta: number): void => {
        const size = available();
        if (!size || !delta || (share === 0 && delta < 0) || (share === 1 && delta > 0)) return;
        const min = minimum(size);
        cursor.current = Math.max(0, Math.min(size, cursor.current + delta));
        const snap = Math.min(SNAP_DISTANCE, min / 2);
        const reopen = Math.min(min, FOLDED_RAIL_SIZE + SNAP_DISTANCE);
        if ((share === 0 && cursor.current < reopen) || (share === 1 && size - cursor.current < reopen)) return;
        if (cursor.current <= snap || cursor.current >= size - snap) {
            setShare(cursor.current <= snap ? 0 : 1);
        } else {
            setShare(Math.max(min, Math.min(size - min, cursor.current)) / size);
        }
    };
    const togglePane = (): void => {
        if (share === 0 || share === 1) setShare(restore.current[layout]);
        else {
            restore.current[layout] = share;
            setShare(1);
        }
    };
    const collapsed = (pane: number): boolean => share === pane;
    const activate = (key: string, pane = groups.findIndex(group => group.includes(key))): void => {
        setSelected(previous => previous.map((old, i) => i === pane ? key : old));
        setVisited(previous => previous.has(key) ? previous : new Set([...previous, key]));
        if (collapsed(pane)) setShare(restore.current[layout]);
    };
    const revealBeside = (source: string, view: string): void => {
        if (!isViewVisible(source)) return;
        const pane = 1 - groups.findIndex(keys => keys.includes(source));
        if (!groups[pane].includes(view)) {
            setGroups(groups.map((keys, i) => i === pane ? [...keys, view] : keys.filter(key => key !== view)));
        }
        activate(view, pane);
    };
    const endDrag = (): void => {
        drag.current = undefined;
        setDraggingKey(undefined);
        setTarget(undefined);
    };
    const destination = (clientX: number, clientY: number, key: string): typeof target => {
        const root = workspace.current;
        // Pointer capture keeps events on the source tab even over a different pane.
        const el = root?.ownerDocument.elementFromPoint(clientX, clientY);
        const host = el?.closest<HTMLElement>('[data-dock-pane]');
        if (!el || !host || !root?.contains(host)) return undefined;
        const pane = Number(host.dataset.dockPane);
        const strip = root.querySelector<HTMLElement>(`section[data-dock-pane="${pane}"] [role="tablist"]`);
        if (!strip) return undefined;
        const tabs = Array.from(strip.querySelectorAll<HTMLElement>('[data-dock-tab]')).filter(tab => tab.dataset.dockTab !== key);
        // Translated neighbours must not move their hit thresholds during the preview.
        const localX = clientX - strip.getBoundingClientRect().left + strip.scrollLeft;
        const before = !collapsed(pane) && strip.contains(el)
            ? tabs.findIndex(tab => localX < tab.offsetLeft + tab.offsetWidth / 2)
            : -1;
        const index = before < 0 ? tabs.length : before;
        const style = getComputedStyle(strip);
        const gap = parseFloat(style.columnGap);
        const x = tabs.slice(0, index).reduce((left, tab) => left + tab.offsetWidth + gap, parseFloat(style.paddingLeft));
        return { pane, index, x };
    };
    const startTabDrag = (ev: React.PointerEvent<HTMLButtonElement>, key: string, movable: boolean): void => {
        if (!ev.isPrimary || ev.button !== 0) return;
        suppressTabClick.current = false;
        if (!movable) return;
        const button = ev.currentTarget;
        const label = button.querySelector('.dock-label');
        drag.current = {
            key,
            pointerId: ev.pointerId,
            x: ev.clientX,
            y: ev.clientY,
            moving: false,
            rect: button.getBoundingClientRect(),
            iconOnly: !!label && getComputedStyle(label).display === 'none',
            font: getComputedStyle(button).font,
            transform: '',
        };
        ev.currentTarget.setPointerCapture(ev.pointerId);
    };
    const moveTabDrag = (ev: React.PointerEvent): void => {
        const current = drag.current;
        if (!current || current.pointerId !== ev.pointerId) return;
        if (!current.moving) {
            if (Math.hypot(ev.clientX - current.x, ev.clientY - current.y) < 5) return;
            current.moving = true;
            suppressTabClick.current = true;
            setDraggingKey(current.key);
        }
        current.transform = `translate3d(${current.rect.left + ev.clientX - current.x}px, ${current.rect.top + ev.clientY - current.y}px, 0)`;
        if (floating.current) floating.current.style.transform = current.transform;
        const dest = destination(ev.clientX, ev.clientY, current.key);
        if (target?.pane !== dest?.pane || target?.index !== dest?.index || target?.x !== dest?.x) setTarget(dest);
    };
    const drop = (ev: React.PointerEvent): void => {
        const current = drag.current;
        if (!current || current.pointerId !== ev.pointerId) return;
        const key = current.key;
        const dest = current.moving && destination(ev.clientX, ev.clientY, key);
        endDrag();
        if (!dest || groups[dest.pane].indexOf(key) === dest.index) return;
        const next = groups.map(group => group.filter(item => item !== key));
        const group = next[dest.pane];
        group.splice(dest.index, 0, key);
        setGroups(next);
        const nextSelected = selected.map((old, i) => i === dest.pane ? key : next[i].includes(old) ? old : next[i][0] ?? '');
        setSelected(nextSelected);
        setVisited(previous => new Set([...previous, ...nextSelected.filter(Boolean)]));
        if (collapsed(dest.pane)) setShare(restore.current[layout]);
    };
    const findSource = (path: string): ComparisonSource | undefined => session.comparisonSources.find(source =>
        normalizeSnapshotPath(source.path) === normalizeSnapshotPath(path));
    const a = useSnapshotComparisonSide('A', baselinePath, findSource(baselinePath), baselineDevice, baselineWindow);
    const b = useSnapshotComparisonSide('B', candidatePath, findSource(candidatePath), baselineDevice);
    const isViewVisible = (view: string): boolean => selected.some((key, i) => key === view && !collapsed(i));
    const poolVisible = isViewVisible(POOL);
    const detailsVisible = isViewVisible(DETAILS);
    useEffect(() => {
        for (const preview of [a.session, b.session]) {
            if (!preview) continue;
            getBlockRenderer(preview).setSelectionVisible(detailsVisible);
            getStateRenderer(preview).setSelectionVisible(detailsVisible);
        }
    }, [a.session, b.session, detailsVisible]);
    const aPool = useSnapshotPoolState(a, poolVisible);
    const bPool = useSnapshotPoolState(b, poolVisible);
    const [pendingSample, setPendingSample] = useState<{
        role: 'A' | 'B';
        session: NonNullable<typeof a.session>;
        sliceIndex: number;
        blockId: number;
    }>();
    const pendingSide = pendingSample?.role === 'A' ? a : b;
    const pendingSession = pendingSample?.session;
    const pendingReady = !!pendingSession && !pendingSession.loadingBlocks && isMemoryBlockLoadReady(pendingSession) &&
        pendingSession.selectedSliceIndex === pendingSample?.sliceIndex;
    useEffect(() => {
        if (!pendingSample) return;
        if (pendingSide.session !== pendingSample.session || pendingSide.slice?.index !== pendingSample.sliceIndex) {
            setPendingSample(undefined);
            return;
        }
        if (!pendingReady) return;
        runInAction(() => { pendingSample.session.pendingBlockLocateId = pendingSample.blockId; });
        chartsRef.current?.querySelector(`[data-snapshot-role="${pendingSample.role}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        setPendingSample(undefined);
    }, [pendingSample, pendingSide.session, pendingSide.slice?.index, pendingReady]);
    const [custom, setCustom] = useState(false);
    const aTarget = useComparisonEvent(a, custom);
    const bTarget = useComparisonEvent(b, custom);
    const targets = [aTarget, bTarget];
    const analysis = useMosaicComparison(a, b, visited.has(RESULTS), custom ? targets : undefined);
    type Role = SnapshotComparisonSide['role'];
    type PreviewSession = NonNullable<SnapshotComparisonSide['session']>;
    const [treeRole, setTreeRole] = useState<Role>('A');
    const [treeEvents, setTreeEvents] = useState<Partial<Record<Role, { session: PreviewSession; id: number; slice: number; blockId?: number }>>>({});
    const [picker, setPicker] = useState<{
        view: typeof TREE | typeof RESULTS; role: Role; session: PreviewSession; slice: number; coordinate?: number; point?: BlockHitPoint; error?: string;
    }>();
    const pickingSide = picker?.role === 'A' ? a : b;
    const picking = picker && picker.session === pickingSide.session && picker.slice === pickingSide.slice?.index &&
        (picker.view === TREE ? treeRole === picker.role : custom) &&
        selected.every((key, i) => !collapsed(i) && (key === picker.view || key === 'charts'))
        ? picker
        : undefined;
    const startPicker = (view: typeof TREE | typeof RESULTS, side: SnapshotComparisonSide): void => {
        if (!side.session || !side.slice?.ready) return;
        revealBeside(view, 'charts');
        setPicker({ view, role: side.role, session: side.session, slice: side.slice.index });
    };
    useEffect(() => {
        if (!picking) {
            if (picker) setPicker(undefined);
            return;
        }
        if (picking.coordinate === undefined) return;
        let current = true;
        const { coordinate, session: sourceSession, role, slice, view } = picking;
        const resolvePick = async (): Promise<void> => {
            const block = picking.point ? await getBlockRenderer(sourceSession).findBlock(picking.point) : null;
            if (!current) return;
            const related = block === null ? undefined : await getBlockEvents(sourceSession, slice, block);
            const id = related
                ? related.choices.find(choice => choice.label === 'Alloc Event')?.id
                : await resolveFrameTreeEvent(coordinate, sourceSession.deviceId, slice, sourceSession.comparisonScope);
            if (!current) return;
            if (id === null || id === undefined) {
                setPicker({ ...picking, coordinate: undefined, error: t(related ? 'snapshotComparison.noAllocationEvent' : 'frameTree.noEvent') });
                return;
            }
            if (view === TREE) setTreeEvents(previous => ({ ...previous, [role]: { session: sourceSession, id, slice, blockId: related?.block } }));
            else (role === 'A' ? aTarget : bTarget).pickEvent(id, related);
            setPicker(undefined);
        };
        void resolvePick().catch(reason => {
            if (current) setPicker({ ...picking, coordinate: undefined, error: peakErrorDetails(reason) });
        });
        return () => { current = false; };
    }, [picker, picking]);
    const treeEvent = (side: SnapshotComparisonSide): number | undefined => {
        const value = treeEvents[side.role];
        return value && value.session === side.session ? value.id : undefined;
    };
    const analysisViews = [
        { key: POOL, label: t('snapshotComparison.poolTitle'), icon: <DatabaseOutlined /> },
        { key: DETAILS, label: t('snapshotComparison.detailsTitle'), icon: <ProfileOutlined /> },
        { key: SYSTEM, label: t('snapshotComparison.records'), icon: <TableOutlined /> },
        { key: TREE, label: t('frameTree.title'), icon: <ApartmentOutlined /> },
        { key: RESULTS, label: t('snapshotComparison.resultsTitle'), icon: <BarChartOutlined /> },
    ];
    const views = [{ key: 'charts', label: t('BlockGraph'), icon: <AreaChartOutlined /> }, ...analysisViews];
    const markerView = isViewVisible('charts')
        ? analysisViews.find(({ key }) => (key === RESULTS || key === TREE) && isViewVisible(key))
        : undefined;
    const renderChart = (side: SnapshotComparisonSide, target: typeof aTarget): React.ReactElement => {
        const active = picking?.role === side.role ? picking : undefined;
        const sample = side.role === 'A' ? analysis.result?.a : analysis.result?.b;
        const id = markerView?.key === TREE ? treeEvent(side) : custom ? target.eventId : sample?.eventId;
        const treePick = treeEvents[side.role];
        const blockSlice = markerView?.key === TREE ? treePick?.slice : target.blockSlice;
        const sourceBlock = markerView?.key === TREE ? treePick?.blockId : custom ? target.block : undefined;
        const blockId = blockSlice === side.slice?.index ? sourceBlock : undefined;
        const marker = markerView && id !== undefined
            ? { id, coordinate: id, eventId: id, blockId, label: markerView.label, icon: markerView.icon, color: sourceAccent(side.role) }
            : undefined;
        const inspectBlock = (blockId: number): void => {
            target.pickBlock(blockId);
            revealBeside('charts', DETAILS);
        };
        return <SnapshotPreview side={side} onBlock={inspectBlock} marker={marker}
            cancelPick={active && (() => setPicker(undefined))} pickError={active?.error} resolving={active?.coordinate !== undefined}
            onPickCoordinate={active && ((coordinate, point) => setPicker({ ...active, coordinate, point, error: undefined }))} />;
    };
    const locateEvent = (side: typeof a, eventId: number): void => {
        const preview = side.session;
        const targetSlice = side.slices.find(slice => slice.ready && eventId >= slice.startEventId && eventId <= slice.endEventId);
        if (!preview || !targetSlice) return;
        side.selectEvent(eventId, false, targetSlice.index);
        runInAction(() => { preview.pendingEventLocate = { eventId, deviceId: side.deviceId }; });
        activate(POOL);
    };
    const locate = (role: 'A' | 'B', id: number, eventId: number, peakSliceIndex?: number): void => {
        const side = role === 'A' ? a : b;
        const preview = side.session;
        if (!preview) return;
        activate('charts');
        if (peakSliceIndex !== undefined && peakSliceIndex >= 0 && side.slice?.index !== peakSliceIndex) {
            side.selectEvent(eventId, false, peakSliceIndex);
            setPendingSample({ role, session: preview, sliceIndex: peakSliceIndex, blockId: id });
            return;
        }
        if (preview.loadingBlocks && side.slice) {
            setPendingSample({ role, session: preview, sliceIndex: side.slice.index, blockId: id });
            side.selectEvent(eventId);
            return;
        }
        side.selectEvent(eventId);
        runInAction(() => { preview.pendingBlockLocateId = id; });
        chartsRef.current?.querySelector(`[data-snapshot-role="${role}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    const contents: Record<string, React.ReactElement> = {
        charts: <Charts ref={chartsRef} $stacked={columns} data-testid="blockDiagramPanel">
            <ComparisonSplit label={t('snapshotComparison.resizeLifecycleColumns')} stackOnNarrow={false}
                left={renderChart(a, aTarget)} right={renderChart(b, bTarget)} />
        </Charts>,
        [RESULTS]: <OverviewContent data-testid="snapshotComparisonResults">
            <SnapshotStackComparison a={a} b={b} custom={custom} setCustom={setCustom} targets={targets} analysis={analysis}
                pickingRole={picking?.view === RESULTS ? picking.role : undefined} cancelPick={() => setPicker(undefined)}
                locate={locate} locateEvent={locateEvent} pickOnChart={side => startPicker(RESULTS, side)} />
        </OverviewContent>,
        [TREE]: <OverviewContent data-testid="snapshotComparisonTree">
            <SnapshotMemoryBreakdown side={treeRole === 'A' ? a : b} setRole={setTreeRole}
                eventId={treeEvent(treeRole === 'A' ? a : b)} pickOnChart={side => startPicker(TREE, side)} />
        </OverviewContent>,
        [POOL]: <PoolContent data-testid="snapshotPoolComparison">
            <SnapshotPoolComparison a={a} b={b} aPool={aPool} bPool={bPool} visible={poolVisible} onInspect={() => revealBeside(POOL, DETAILS)} onEventPick={(side, id) => {
                (side.role === 'A' ? aTarget : bTarget).pickEvent(id);
            }} />
        </PoolContent>,
        [DETAILS]: <SplitContent data-testid="snapshotSelectionDetails">
            <SnapshotSelectionDetails a={a} b={b} onNavigate={(side, type, eventId) => {
                revealBeside(DETAILS, type === 'block' ? 'charts' : POOL);
                const preview = side.session;
                if (eventId !== undefined && preview) {
                    side.selectEvent(eventId);
                    if (type === 'event') runInAction(() => { preview.pendingEventLocate = { eventId, deviceId: side.deviceId }; });
                }
            }} />
        </SplitContent>,
        [SYSTEM]: <SystemContent data-testid="snapshotSystemView">
            <SnapshotSidePanels a={a} b={b} inlineIdentity render={(side, identity) => side.session
                ? <MemoryTable session={side.session} identity={identity} onLocateEvent={eventId => locateEvent(side, eventId)} />
                : identity} />
        </SystemContent>,
    };
    const area = (pane: number): string => pane === 0 ? '1 / 1' : columns ? '1 / 3' : '3 / 1';
    const lifted = draggingKey ? drag.current : undefined;
    const liftedView = views.find(view => view.key === draggingKey);
    const tabShift = (pane: number, index: number): number => {
        if (!lifted) return 0;
        const source = groups[pane].indexOf(lifted.key);
        const closeGap = source >= 0 && index > source ? 1 : 0;
        const openGap = target?.pane === pane && index - closeGap >= target.index ? 1 : 0;
        return openGap - closeGap;
    };
    return <ComparisonColumnProvider value={columns}><Workspace ref={workspace} $columns={columns} $share={share}
        onPointerMove={moveTabDrag} onPointerUp={drop}
        onLostPointerCapture={ev => { if (drag.current?.pointerId === ev.pointerId) endDrag(); }}
        onPointerCancel={ev => { if (drag.current?.pointerId === ev.pointerId) endDrag(); }}
        onKeyDownCapture={ev => {
            if (ev.key === 'Escape') { endDrag(); setPicker(undefined); }
        }}>
        {baselineControls && createPortal(<SourceControls side={a} />, baselineControls)}
        {candidateControls && createPortal(<SourceControls side={b} />, candidateControls)}
        {lifted && liftedView && createPortal(<FloatingTab ref={floating} aria-hidden="true" data-dock-preview
            style={{ width: lifted.rect.width, height: lifted.rect.height, font: lifted.font, transform: lifted.transform }}>
            {liftedView.icon}{!lifted.iconOnly && liftedView.label}
        </FloatingTab>, document.body)}
        {groups.map((keys, pane) => <Pane key={pane} data-dock-pane={pane}
            data-folded-rail={collapsed(pane) || undefined} data-drop-target={target?.pane === pane}
            data-testid={pane === 1 ? 'snapshotComparisonPane' : undefined} style={{ gridArea: area(pane) }}>
            <TabStrip $fullWidth={TAB_STRIP_PADDING + keys.length * TAB_WIDTH_BUDGET + (keys.includes('charts') ? TIMELINE_LABEL_EXTRA : 0)}
                role="tablist" aria-orientation={collapsed(pane) && columns ? 'vertical' : 'horizontal'}
                data-dragging={!!lifted} style={{ '--drag-width': `${lifted?.rect.width ?? 0}px` } as React.CSSProperties}>
                {keys.map((key, index) => <button key={key} type="button" role="tab" data-dock-tab={key}
                    aria-label={views.find(view => view.key === key)?.label} title={views.find(view => view.key === key)?.label}
                    aria-selected={selected[pane] === key} aria-expanded={collapsed(pane) ? false : undefined}
                    data-movable={!collapsed(pane) && keys.length > 1}
                    onPointerDown={ev => startTabDrag(ev, key, !collapsed(pane) && keys.length > 1)}
                    data-source={key === draggingKey} data-shift={tabShift(pane, index)}
                    onClick={ev => { if (ev.detail === 0 || !suppressTabClick.current) activate(key); }}>
                    <span className="dock-icon" aria-hidden="true">{views.find(view => view.key === key)?.icon}</span><span className="dock-label">{views.find(view => view.key === key)?.label}</span></button>)}
                {lifted && !collapsed(pane) && target?.pane === pane && <span aria-hidden="true" className="drop-slot"
                    style={{ width: lifted.rect.width, height: lifted.rect.height, transform: `translate(${target.x}px, -50%)` }} />}
            </TabStrip>
        </Pane>)}
        {views.filter(view => visited.has(view.key)).map(view => {
            const pane = groups.findIndex(group => group.includes(view.key));
            return <ViewBody role="tabpanel" aria-label={view.label} key={view.key} data-dock-pane={pane}
                hidden={collapsed(pane) || selected[pane] !== view.key} style={{ gridArea: area(pane), marginTop: `var(--dock-header-${pane}, 40px)` }}>{contents[view.key]}</ViewBody>;
        })}
        <SplitHandle axis={columns ? 'vertical' : 'horizontal'} label={t('snapshotComparison.resizePane')}
            onStart={startResize} onMove={resize} onToggle={togglePane} />
    </Workspace></ComparisonColumnProvider>;
});

export default SnapshotPairPreview;

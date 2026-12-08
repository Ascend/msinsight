/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
import React, { useEffect, useMemo, useRef, useState } from 'react';
import i18n from '@insight/lib/i18n';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react';
import { Tag } from 'antd';
import { ResizeTable, fetchColumnFilterProps, type ResizeTableRef } from '@insight/lib/resize';
import { Tooltip } from '@insight/lib/components';
import {
    AgentTableError,
    TABLE_ERROR_CODES,
    useAgentTableController,
    type TableController,
    type TableQueryState,
    type TableStableSnapshot,
    type TransitionContext,
} from '@insight/lib/AgentTable';
import type { MemSnapshotContext as Session } from '../state/MemSnapshotContext';
import { getBlockTableData } from '../loaders/data';
import { generateJsonShow } from '../common/utils/utils';
import { applyMemSnapshotEventLocate, isMemSnapshotSliceReadyForQuery } from '../utils/memSnapshotSlices';
import { createMemoryBlockContextKey, isMemoryBlockLoadReady } from '../common/components/blockLoadState';
import type { BlocksTableData } from '../common/shared/api/types';
import {
    createMemSnapshotSystemTableController,
    requireMemSnapshotTableData,
    filtersToAgentQuery,
    queryToBusinessFilters,
    type MemSnapshotSystemTableView,
} from '../agent/systemTableController';
import { memSnapshotTableControllerRegistry } from '../agent/runtime';

const DEFAULT_TABLE_HEIGHT = 400;
const TABLE_CHROME_HEIGHT = 88;
const MIN_TABLE_SCROLL_Y = 120;

const getRecordValue = (record: any, keys: string[]): any => {
    for (const key of keys) {
        if (record?.[key] !== undefined && record?.[key] !== null && record?.[key] !== '') return record[key];
    }
    return undefined;
};

const toNumber = (value: any): number | null => {
    const num = Number(value);
    return Number.isNaN(num) ? null : num;
};

const isValidBlockId = (value: number | null): boolean => value !== null;
const isValidEventId = (value: number | null): boolean => value !== null && value >= 0;
const isBlockIdColumn = (col: any): boolean => ['id', 'ID', 'blockId', 'Block ID'].includes(String(col.key ?? col.name));
const isAllocEventIdColumn = (col: any): boolean => ['Alloc Event ID', 'allocEventId', 'allocOrMapEventId'].includes(String(col.key ?? col.name));
const isFreeEventIdColumn = (col: any): boolean => ['Free Event ID', 'freeEventId', 'freeOrUnmapEventId'].includes(String(col.key ?? col.name));

const LocateLink = ({ disabled, children, onClick }: { disabled: boolean; children: React.ReactNode; onClick: () => void }): React.ReactElement => (
    <button
        type="button"
        disabled={disabled}
        onClick={(event): void => {
            event.stopPropagation();
            if (!disabled) onClick();
        }}
        onMouseEnter={(event): void => {
            if (!disabled) event.currentTarget.style.textDecoration = 'underline';
        }}
        onMouseLeave={(event): void => {
            event.currentTarget.style.textDecoration = 'none';
        }}
        style={{
            border: 0,
            padding: 0,
            color: disabled ? 'inherit' : '#1677ff',
            background: 'transparent',
            cursor: disabled ? 'default' : 'pointer',
            textAlign: 'left',
            font: 'inherit',
        }}
        className="locate-link"
    >
        {children}
    </button>
);

const columnRender = (col: any, text: string, record: any, t: TFunction, session: Session): React.ReactNode => {
    const tags: { [key: string]: boolean } = { 'early-alloc': record.lazyUsed, 'late-free': record.delayedFree, idle: record.longIdle };
    const showTag = Object.keys(tags).filter(tag => tags[tag]);
    const blockId = toNumber(getRecordValue(record, ['id', 'ID', 'blockId', 'Block ID']));
    const allocEventId = toNumber(getRecordValue(record, ['Alloc Event ID', 'allocEventId', 'allocOrMapEventId']));
    const freeEventId = toNumber(getRecordValue(record, ['Free Event ID', 'freeEventId', 'freeOrUnmapEventId']));
    const locateEvent = (eventId: number | null): void => {
        if (!isValidEventId(eventId)) return;
        runInAction(() => {
            applyMemSnapshotEventLocate(session, eventId as number, session.deviceId);
        });
    };
    if (isBlockIdColumn(col)) {
        return <>
            <LocateLink disabled={!isValidBlockId(blockId)} onClick={(): void => {
                if (!isValidBlockId(blockId)) return;
                runInAction(() => { session.pendingBlockLocateId = blockId as number; });
            }}>
                <span style={{ marginRight: '5px' }}>{text}</span>
            </LocateLink>
            {showTag.map((tag) => <Tag key={tag} color="red">{t(tag)}</Tag>)}
        </>;
    }
    if (session.module !== 'leaks' && isAllocEventIdColumn(col)) {
        return <LocateLink disabled={!isValidEventId(allocEventId)} onClick={(): void => locateEvent(allocEventId)}>{text ?? ''}</LocateLink>;
    }
    if (session.module !== 'leaks' && isFreeEventIdColumn(col)) {
        return <LocateLink disabled={!isValidEventId(freeEventId)} onClick={(): void => locateEvent(freeEventId)}>{text ?? ''}</LocateLink>;
    }
    return <Tooltip title={col.key === 'attr' && text ? generateJsonShow(text) : text || ''} placement="top">
        {text ?? ''}
    </Tooltip>;
};

const getTableColumns = (t: TFunction, session: Session, query: TableQueryState): any => session.blocksTableHeader.map((col: any) => {
    const filter = query.filters.find(({ columnId }) => columnId === col.key);
    const sort = query.sort;
    const filteredValue = filter?.operator === 'between' && typeof filter.value === 'object' && filter.value !== null && !Array.isArray(filter.value)
        ? [filter.value.min, filter.value.max]
        : filter === undefined ? null : [filter.value];
    const item = {
        dataIndex: col.key,
        key: col.key,
        title: isBlockIdColumn(col) ? t('blockId', { keyPrefix: 'tableHead' }) : t(col.name, { defaultValue: col.name, keyPrefix: 'tableHead' }),
        sorter: col.sortable,
        sortOrder: sort !== null && sort.columnId === col.key ? (sort.direction === 'desc' ? 'descend' : 'ascend') : null,
        ellipsis: { showTitle: false },
        showSorterTooltip: t(col.name, { keyPrefix: 'tableHeadTooltip', defaultValue: '' }) === ''
            ? true
            : { title: t(col.name, { keyPrefix: 'tableHeadTooltip' }) },
        render: (text: string, record: any): React.ReactNode => columnRender(col, text, record, t, session),
    };
    if (col.searchable) {
        return { ...item, ...fetchColumnFilterProps(col.key, col.name.replace(' ', '')), filteredValue };
    }
    if (col.rangeFilterable) {
        const filterOptions = { min: col.min, max: col.max };
        return { ...item, ...fetchColumnFilterProps(col.key, col.name.replace(' ', ''), true, filterOptions), filteredValue };
    }
    return item;
});

const queryFromSession = (session: Session): TableQueryState => ({
    filters: [
        ...Object.entries(session.blocksFilters).map(([columnId, value]) => ({ columnId, operator: 'contains' as const, value })),
        ...Object.entries(session.blocksRangeFilters).map(([columnId, value]) => ({
            columnId,
            operator: 'between' as const,
            value: { min: value[0], max: value[1] },
        })),
    ].sort((left, right) => left.columnId.localeCompare(right.columnId)),
    sort: session.blocksOrder !== '' && session.blocksOrderBy
        ? { columnId: session.blocksOrderBy, direction: session.blocksOrder ? 'desc' : 'asc' }
        : null,
    page: session.blocksCurrentPage,
    pageSize: session.blocksPageSize,
});

const applyQuery = (session: Session, query: TableQueryState): void => {
    const { filters, rangeFilters } = queryToBusinessFilters(query);
    runInAction(() => {
        session.blocksFilters = filters;
        session.blocksRangeFilters = rangeFilters;
        session.blocksOrder = query.sort ? query.sort.direction === 'desc' : '';
        session.blocksOrderBy = query.sort?.columnId ?? '';
        session.blocksCurrentPage = query.page;
        session.blocksPageSize = query.pageSize;
    });
};

const BlocksTable = observer(({
    session,
    height,
    visible,
}: {
    session: Session;
    height?: number;
    visible: boolean;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const {
        deviceId, eventType, blocksTableData, blocksTableHeader, tableKey,
        blocksCurrentPage, blocksPageSize, blocksTotal, maxTime, minTime,

        autoFilterPotentialLeaks,
    } = session;
    const lazyUsedThreshold = null;
    const delayedFreeThreshold = null;
    const longIdleThreshold = null;
    const onlyInefficient = false;
    const sliceReady = isMemSnapshotSliceReadyForQuery(session);
    const blockLoadReady = isMemoryBlockLoadReady(session);
    const { fileHash, module, deviceIds, selectedSliceIndex, loadedMemoryBlockContextKey, loadingBlocks } = session;
    const [loading, setLoading] = useState(false);
    const tableRef = useRef<ResizeTableRef>(null);
    const controllerRef = useRef<TableController>();
    const latestRequestRef = useRef(0);
    const manualQueryVersion = useRef(0);
    const lastAutoQueryKeyRef = useRef<string>();
    const mountedRef = useRef(false);
    const requestSequencesRef = useRef(new Map<string, { sequence: number; isCurrentContext: () => boolean }>());
    const contextIdentityRef = useRef({ session, deviceIds, generation: 0 });
    if (contextIdentityRef.current.session !== session || contextIdentityRef.current.deviceIds !== deviceIds) {
        contextIdentityRef.current = { session, deviceIds, generation: contextIdentityRef.current.generation + 1 };
    }
    const contextGeneration = contextIdentityRef.current.generation;
    const contextKey = JSON.stringify([createMemoryBlockContextKey(session), contextGeneration, tableKey, minTime, maxTime]);
    const stableQueryRef = useRef(queryFromSession(session));
    const stableContextKeyRef = useRef(contextKey);
    const committedContextKeyRef = useRef(contextKey);
    if (stableContextKeyRef.current !== contextKey) {
        stableContextKeyRef.current = contextKey;
        stableQueryRef.current = queryFromSession(session);
    }
    const listenersRef = useRef(new Set<(snapshot: TableStableSnapshot) => void>());
    const viewRef = useRef<MemSnapshotSystemTableView>({
        columns: [], rows: [], query: stableQueryRef.current, total: 0, busy: false, visible: true, ready: false,
    });

    // User transitions bypass the registry, so readiness is checked here as well.
    const isQueryReady = (): boolean => session.deviceId !== '' && session.maxTime !== 0 &&
        session.maxTime !== undefined && isMemSnapshotSliceReadyForQuery(session);
    const requestContextKey = (): string => JSON.stringify([
        createMemoryBlockContextKey(session), contextIdentityRef.current.generation,
        session.minTime, session.maxTime, session.tableKey, session.tableType,
        session.loadedMemoryBlockContextKey, session.loadingBlocks,
        isMemSnapshotSliceReadyForQuery(session), isMemoryBlockLoadReady(session),
    ]);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            latestRequestRef.current++;
            requestSequencesRef.current.clear();
            lastAutoQueryKeyRef.current = undefined;
        };
    }, [session]);

    viewRef.current = {
        columns: blocksTableHeader.map((column: any) => ({
            ...column,
            name: t(column.name, { defaultValue: column.name, keyPrefix: 'tableHead' }),
        })),
        rows: committedContextKeyRef.current === contextKey && isQueryReady()
            ? blocksTableData as unknown as Array<Record<string, unknown>>
            : [],
        query: stableQueryRef.current,
        contextKey,
        total: committedContextKeyRef.current === contextKey && isQueryReady() ? blocksTotal : 0,
        busy: loading,
        visible: visible && session.tableType === 'blocks',
        ready: isQueryReady() && blocksTableHeader.length > 0 && committedContextKeyRef.current === contextKey,
    };

    const currentSnapshot = (): TableStableSnapshot => controllerRef.current?.getSnapshot() ?? {
        state: { query: stableQueryRef.current, total: 0, rowCount: 0, selectedRowIds: [], expandedRowIds: [] },
        columns: [],
        capabilities: [],
        dataAccess: { maxRowsPerRequest: 1, availableRows: 0 },
    };

    const publishStable = (): TableStableSnapshot => {
        const snapshot = currentSnapshot();
        listenersRef.current.forEach((listener) => listener(snapshot));
        return snapshot;
    };

    const runQueryTransition = async (query: TableQueryState, context: TransitionContext): Promise<TableStableSnapshot> => {
        if (!isQueryReady()) {
            throw new AgentTableError({
                code: TABLE_ERROR_CODES.NOT_READY,
                message: 'The MemSnapshot block table is not ready for this context.',
                retryable: true,
            });
        }
        const requestSequence = ++latestRequestRef.current;
        const manualVersionAtStart = manualQueryVersion.current;
        const targetAtStart = stableContextKeyRef.current;
        const frozenContextKey = requestContextKey();
        const frozenDeviceIds = session.deviceIds;
        const isCurrentContext = (): boolean => mountedRef.current && contextIdentityRef.current.session === session &&
            session.deviceIds === frozenDeviceIds && requestContextKey() === frozenContextKey;
        const ownsTransition = (): boolean => requestSequence === latestRequestRef.current && isCurrentContext();
        requestSequencesRef.current.set(context.requestId, { sequence: requestSequence, isCurrentContext });
        const assertCurrent = (): void => {
            if (context.signal.aborted) {
                throw context.signal.reason ?? new AgentTableError({
                    code: TABLE_ERROR_CODES.COMMAND_CANCELLED,
                    message: 'The MemSnapshot block table command was cancelled.',
                    retryable: true,
                });
            }
            if (!ownsTransition()) {
                throw new AgentTableError({
                    code: TABLE_ERROR_CODES.COMMAND_SUPERSEDED,
                    message: 'The MemSnapshot block table context or command was superseded.',
                    retryable: true,
                    details: stableContextKeyRef.current !== targetAtStart || manualQueryVersion.current !== manualVersionAtStart
                        ? { reason: 'workspace_target_changed' }
                        : undefined,
                });
            }
        };
        let nextQuery = query;
        try {
            assertCurrent();
            applyQuery(session, nextQuery);
            viewRef.current = { ...viewRef.current, busy: true };
            setLoading(true);
            let data = await getBlockTableData(session);
            assertCurrent();
            let response = requireMemSnapshotTableData<BlocksTableData>(data, isQueryReady(), 'blocks');
            const maxPage = Math.max(Math.ceil(response.total / nextQuery.pageSize), 1);
            if (nextQuery.page > maxPage) {
                nextQuery = { ...nextQuery, page: maxPage };
                applyQuery(session, nextQuery);
                data = await getBlockTableData(session);
                assertCurrent();
                response = requireMemSnapshotTableData<BlocksTableData>(data, isQueryReady(), 'blocks');
            }
            runInAction(() => {
                session.blocksTableData = response.blocks;
                session.blocksTableHeader = response.headers;
                session.blocksTotal = response.total;
            });
            stableQueryRef.current = nextQuery;
            committedContextKeyRef.current = stableContextKeyRef.current;
            viewRef.current = {
                ...viewRef.current,
                rows: response.blocks as unknown as Array<Record<string, unknown>>,
                columns: response.headers.map((column: any) => ({
                    ...column,
                    name: t(column.name, { defaultValue: column.name, keyPrefix: 'tableHead' }),
                })),
                query: nextQuery,
                total: response.total,
                ready: isQueryReady() && response.headers.length > 0,
                busy: false,
            };
            return publishStable();
        } catch (error) {
            if (ownsTransition()) {
                applyQuery(session, stableQueryRef.current);
                viewRef.current = { ...viewRef.current, busy: false };
            }
            throw error;
        } finally {
            requestSequencesRef.current.delete(context.requestId);
            if (ownsTransition()) setLoading(false);
        }
    };

    const controller = useMemo(() => createMemSnapshotSystemTableController({
        tableKey: 'memsnapshot.system.blocks',
        title: 'Block View',
        getView: () => viewRef.current,
        runQueryTransition,
        copyDisplayedData: async () => {
            if (!tableRef.current) throw new Error('The MemSnapshot block table copy command is unavailable.');
            await tableRef.current.copy();
            return { rowCount: viewRef.current.rows.length, columnCount: viewRef.current.columns.length };
        },
        subscribeStable: (listener) => {
            listenersRef.current.add(listener);
            return () => listenersRef.current.delete(listener);
        },
        cancel: (requestId) => {
            const request = requestSequencesRef.current.get(requestId);
            requestSequencesRef.current.delete(requestId);
            if (!request || request.sequence !== latestRequestRef.current) return;
            latestRequestRef.current++;
            if (!request.isCurrentContext()) return;
            applyQuery(session, stableQueryRef.current);
            viewRef.current = { ...viewRef.current, busy: false };
            setLoading(false);
        },
    }), [session]);
    controllerRef.current = controller;
    useAgentTableController(controller, memSnapshotTableControllerRegistry);
    const tableHeaderKey = JSON.stringify(blocksTableHeader);
    useEffect(() => {
        publishStable();
    }, [visible, session.tableType, fileHash, module, deviceId, eventType, selectedSliceIndex,
        contextGeneration, deviceIds, tableKey, minTime, maxTime, sliceReady, blockLoadReady,
        loadedMemoryBlockContextKey, loadingBlocks, tableHeaderKey]);

    const runUiQuery = (query: TableQueryState, manual: boolean): void => {
        if (manual) manualQueryVersion.current++;
        const context: TransitionContext = {
            requestId: crypto.randomUUID(),
            transitionId: crypto.randomUUID(),
            source: 'user',
            deadline: Date.now() + 30000,
            signal: new AbortController().signal,
        };
        void runQueryTransition(query, context).catch(() => undefined);
    };

    const columns = useMemo(
        () => getTableColumns(t, session, stableQueryRef.current),
        [tableHeaderKey, JSON.stringify(stableQueryRef.current), session.module, t],
    );
    const displayedRows = committedContextKeyRef.current === contextKey && isQueryReady() ? blocksTableData : [];
    const defaultDataSource = process.env.NODE_ENV === 'development' ? [{}] : [];
    const scrollX = Math.max(120 * columns.length, 1000);
    const tableHeight = Math.max(height ?? DEFAULT_TABLE_HEIGHT, MIN_TABLE_SCROLL_Y + TABLE_CHROME_HEIGHT);
    const scrollY = Math.max(MIN_TABLE_SCROLL_Y, tableHeight - TABLE_CHROME_HEIGHT);

    const onTableChange = (_pagination: any, filters: Record<string, unknown>, sorter: any, extra: any): void => {
        if (extra.action !== 'sort' && extra.action !== 'filter') return;
        const current = stableQueryRef.current;
        runUiQuery({
            ...current,
            ...(extra.action === 'sort'
                ? {
                    sort: sorter.order
                        ? { columnId: String(sorter.field), direction: sorter.order === 'descend' ? 'desc' : 'asc' }
                        : null,
                }
                : {}),
            ...(extra.action === 'filter' ? { filters: filtersToAgentQuery(filters, viewRef.current.columns) } : {}),
            page: 1,
        }, true);
    };

    const onChange = (newCurrent: number, newPageSize: number): void => {
        const current = stableQueryRef.current;
        if (current.page === newCurrent && current.pageSize === newPageSize) return;
        runUiQuery({
            ...current,
            page: current.pageSize === newPageSize ? newCurrent : 1,
            pageSize: newPageSize,
        }, true);
    };

    useEffect(() => {
        if (!isQueryReady()) {
            latestRequestRef.current++;
            requestSequencesRef.current.clear();
            lastAutoQueryKeyRef.current = undefined;
            stableQueryRef.current = queryFromSession(session);
            runInAction(() => {
                session.blocksTableData = [];
                session.blocksTotal = 0;
            });
            viewRef.current = { ...viewRef.current, rows: [], total: 0, query: stableQueryRef.current, ready: false, busy: false };
            setLoading(false);
            publishStable();
            return;
        }
        const queryKey = JSON.stringify({
            contextKey,
            sliceReady,
            blockLoadReady,
            loadedMemoryBlockContextKey,
            loadingBlocks,
            lazyUsedThreshold,
            delayedFreeThreshold,
            longIdleThreshold,
            onlyInefficient,
            autoFilterPotentialLeaks,
        });
        if (lastAutoQueryKeyRef.current === queryKey) return;
        // A graph reload can clear/invalidate table data even when the selected range is unchanged.
        latestRequestRef.current++;
        requestSequencesRef.current.clear();
        lastAutoQueryKeyRef.current = queryKey;
        stableQueryRef.current = queryFromSession(session);
        viewRef.current = { ...viewRef.current, query: stableQueryRef.current };
        runUiQuery(stableQueryRef.current, false);
    }, [fileHash, module, deviceId, eventType, selectedSliceIndex, deviceIds, contextGeneration,
        tableKey, minTime, maxTime, sliceReady, blockLoadReady, loadedMemoryBlockContextKey, loadingBlocks,
        JSON.stringify(lazyUsedThreshold), JSON.stringify(delayedFreeThreshold), JSON.stringify(longIdleThreshold),
        onlyInefficient, autoFilterPotentialLeaks]);

    return <ResizeTable
        ref={tableRef}
        data-testid="blocksTable"
        columns={columns}
        dataSource={displayedRows.length === 0 ? defaultDataSource : displayedRows.map((item: any, index: number) => ({ ...item, key: `${item.id ?? item.ID}_${index}` }))}
        rowKey={(record: any, index?: number): string => `${record.id ?? record.ID ?? 'block'}_${index ?? 0}`}
        onChange={onTableChange}
        pagination={{
            current: blocksCurrentPage,
            pageSize: blocksPageSize,
            pageSizeOptions: [10, 20, 30, 50, 100],
            onChange,
            total: blocksTotal,
            showTotal: (totalNum: number): string => i18n.t('PaginationTotal', { total: totalNum }),
            showQuickJumper: true,
        }}
        scroll={{ x: scrollX, y: scrollY }}
        style={{ height: tableHeight }}
        loading={loading}
        key={`${tableKey}_BLocks`}
    />;
});

export default BlocksTable;

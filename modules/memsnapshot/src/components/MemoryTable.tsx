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
import React, { useLayoutEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { Segmented } from 'antd';
import type { CheckboxChangeEvent } from 'antd/lib/checkbox';
import { useTranslation } from 'react-i18next';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react';
import { Radio, Checkbox } from '@insight/lib/components';
import type { MemSnapshotContext as Session } from '../state/MemSnapshotContext';

import BlocksTable from './BlocksTable';
import EventsTable from './EventsTable';

const SYSTEM_TABLE_TOOLBAR_HEIGHT = 42;
const Toolbar = styled.div`
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 4px 8px;
    &[data-compact=true] {
        flex: none; flex-wrap: nowrap;
        .ant-segmented { margin-inline-start: auto; background: ${p => p.theme.bgColorLight}; color: ${p => p.theme.textColorSecondary}; }
        .ant-segmented-item-selected, .ant-segmented-thumb { background: ${p => p.theme.bgColorCommon}; color: ${p => p.theme.primaryColor}; }
    }
    &[data-comparison] {
        align-items: center;
        justify-content: flex-start;
        padding-bottom: 6px;
        border-bottom: 1px solid ${props => props.theme.borderColor};
        .ant-checkbox-wrapper { margin-inline-start: auto; }
        .ant-radio-group { display: inline-flex; flex-wrap: wrap; gap: 2px; }
        .ant-radio-wrapper {
            position: relative;
            margin: 0;
            padding: 3px 0;
            color: ${props => props.theme.textColorSecondary};
        }
        .ant-radio { position: absolute; opacity: 0; }
        .ant-radio-wrapper-checked {
            color: ${props => props.theme.primaryColor};
            box-shadow: inset 0 -2px currentColor;
        }
        .ant-radio-wrapper:focus-within { outline: 1px solid ${props => props.theme.primaryColor}; }
    }
`;
const TableArea = styled.div`
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    &[data-compact=true] {
        .ant-pagination.ant-table-pagination { flex-wrap: nowrap; align-items: center; margin: 3px 0; }
        .ant-pagination-simple-pager input { color: ${p => p.theme.textColorPrimary}; background: ${p => p.theme.bgColorCommon}; }
        .ant-pagination-total-text { margin-inline-end: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    }
`;

const MemoryTable = observer(({ session, height, onLocateEvent, identity }: {
    identity?: React.ReactNode;
    session: Session;
    height?: number;
    onLocateEvent?: (eventId: number) => void;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const { tableType, autoFilterPotentialLeaks } = session;

    const closeAutoFilter = (): void => {
        runInAction(() => {
            session.autoFilterPotentialLeaks = false;
            session.blocksCurrentPage = 1;
        });
    };
    const autoFilterChange = (event: CheckboxChangeEvent): void => {
        if (event.target.checked) {
            runInAction(() => { session.autoFilterPotentialLeaks = true; });
            return;
        }
        closeAutoFilter();
    };
    const changeView = (type: typeof tableType): void => {
        runInAction(() => {
            session.tableType = type;
            if (type === 'blocks') {
                session.blocksTableData = [];
                session.blocksTableHeader = [];
                session.blocksCurrentPage = 1;
                session.blocksPageSize = 10;
                session.blocksTotal = 0;
                session.blocksOrder = '';
                session.blocksOrderBy = '';
                session.blocksFilters = {};
                session.blocksRangeFilters = {};
            } else {
                session.eventsTableData = [];
                session.eventsTableHeader = [];
                session.eventsCurrentPage = 1;
                session.eventsPageSize = 10;
                session.eventsTotal = 0;
                session.eventsOrder = '';
                session.eventsOrderBy = '';
                session.eventsFilters = {};
                session.eventsRangeFilters = {};
            }
        });
    };
    const area = useRef<HTMLDivElement>(null);
    const [available, setAvailable] = useState<number>();
    const [compact, setCompact] = useState(false);
    useLayoutEffect(() => {
        const element = area.current;
        if (!element) return;
        const measure = (): void => {
            // Use the allocated box so toggling a scrollbar cannot switch the layout back.
            const { offsetWidth, offsetHeight } = element;
            if (offsetWidth === 0 || offsetHeight === 0) return;
            setAvailable(offsetHeight);
            setCompact(offsetWidth <= 560);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element, { box: 'border-box' });
        return () => observer.disconnect();
    }, [Boolean(identity)]);
    const tableHeight = identity ? available : height === undefined ? undefined : height - SYSTEM_TABLE_TOOLBAR_HEIGHT;
    const table = tableType === 'blocks'
        ? <BlocksTable session={session} height={tableHeight} compact={Boolean(identity) && compact}
            onLocateEvent={onLocateEvent} />
        : <EventsTable session={session} height={tableHeight} compact={Boolean(identity) && compact}
            onLocateEvent={onLocateEvent} />;
    return (<>
        <Toolbar data-compact={Boolean(identity) && compact} data-comparison={identity ? true : undefined}>
            {identity}
            {identity && compact
                ? <Segmented size="small" value={tableType} onChange={v => changeView(v === 'blocks' ? 'blocks' : 'events')}
                    options={[
                        { value: 'blocks', label: <span data-testid="blockViewRadio">{t('snapshotComparison.block')}</span>, title: t('Block View') },
                        { value: 'events', label: <span data-testid="eventViewRadio">{t('snapshotComparison.event')}</span>, title: t('Event View') },
                    ]} />
                : <Radio.Group value={tableType} style={{ marginBottom: identity ? 0 : 10 }} onChange={e => changeView(e.target.value)}>
                    <Radio data-testid={'blockViewRadio'} value={'blocks'}>{t('Block View')}</Radio>
                    <Radio data-testid={'eventViewRadio'} value={'events'}>{t('Event View')}</Radio>
                </Radio.Group>}
            {!session.comparisonScope && tableType === 'blocks'
                ? <Checkbox checked={autoFilterPotentialLeaks} onChange={autoFilterChange}>{t('autoFilterPotentialLeaks')}</Checkbox>
                : <></>}
        </Toolbar>
        {identity ? <TableArea ref={area} data-compact={compact}>{table}</TableArea> : table}
    </>);
});
export default MemoryTable;

import React, { useEffect, useMemo, useState } from 'react';
import { AimOutlined, LeftOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { Input, Popover, Spin } from 'antd';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { InlineRetry } from '../components/InlineRetry';
import { loadBlockPage, firstBlockCursor, peakErrorDetails, type PeakStack } from './stackComparison';
import type { ComparisonSource } from './queries';

const Trigger = styled.button`
    display: inline-grid; place-items: center; width: 23px; height: 23px; border: 0; padding: 0;
    border-radius: 4px; color: ${p => p.theme.primaryColor}; background: transparent; cursor: pointer;
    &:hover, &[aria-expanded=true] { background: ${p => p.theme.bgColorLight}; }
`;

const Menu = styled.div`
    display: grid; gap: 5px; width: min(210px, 65vw); color: ${p => p.theme.textColorPrimary};
    .ids { display: grid; max-height: 176px; overflow-y: auto; scrollbar-gutter: stable; }
    button { border: 0; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
    .ids button { text-align: start; padding: 4px 8px; font-variant-numeric: tabular-nums; }
    button:enabled:hover, button:focus-visible { background: ${p => p.theme.bgColorLight}; color: ${p => p.theme.primaryColor}; }
    button:disabled, small { color: ${p => p.theme.textColorSecondary}; }
    footer { display: flex; justify-content: flex-end; align-items: center; gap: 6px; font-size: 12px; }
`;

const PAGE_SIZE = 40;

export function LiveBlockPicker({ site, source, deviceId, eventId, sliceIndex, mosaicPeak, locate }: {
    site: PeakStack; source: ComparisonSource; deviceId: string; eventId: number; sliceIndex: number;
    mosaicPeak: boolean; locate: (id: number) => void;
}): React.ReactElement {
    const { t } = useTranslation('leaks');
    const [open, setOpen] = useState(false);
    const [ids, setIds] = useState(() => [...new Set(site.samples)]);
    const [cursor, setCursor] = useState(() => firstBlockCursor(site));
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(0);
    const query = search.trim().replace(/^#/, '');
    const matches = useMemo(() => query ? ids.filter(id => String(id).includes(query)) : ids, [ids, query]);
    const needsPage = open && !!cursor && (query.length > 0 || matches.length < (page + 1) * PAGE_SIZE);
    useEffect(() => {
        if (!needsPage || !cursor || error) return;
        let cancelled = false;
        void loadBlockPage(site, source, deviceId, eventId, sliceIndex, mosaicPeak, cursor)
            .then(result => {
                if (cancelled) return;
                setIds(current => [...new Set([...current, ...result.ids])]);
                setCursor(result.next);
            })
            .catch(reason => { if (!cancelled) setError(peakErrorDetails(reason)); });
        return () => { cancelled = true; };
    }, [needsPage, cursor, error, site, source, deviceId, eventId, sliceIndex, mosaicPeak]);
    const pages = Math.ceil((cursor && !query ? site.count : matches.length) / PAGE_SIZE);
    const title = t('snapshotComparison.locateLiveBlock');
    const menu = <Menu>
        <Input size="small" autoFocus allowClear prefix={<SearchOutlined />} value={search} aria-label={title}
            placeholder={t('snapshotComparison.searchBlockId')} onChange={e => { setSearch(e.target.value); setPage(0); }} />
        {error && <InlineRetry label={t('snapshotComparison.blockListFailed')} reason={error} retry={() => setError('')} />}
        {!error && needsPage && <Spin size="small" />}
        {!cursor && ids.length !== site.count && <small>{t('snapshotComparison.locatableCount', { available: ids.length, total: site.count })}</small>}
        {!cursor && matches.length === 0 && <small>{t('snapshotComparison.noMatches')}</small>}
        <div className="ids" key={page}>{matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(id =>
            <button type="button" key={id} onClick={() => { setOpen(false); locate(id); }}>#{id}</button>)}</div>
        {pages > 1 && <footer><button type="button" aria-label={t('snapshotComparison.previousBlocks')} disabled={!page}
            onClick={() => setPage(n => n - 1)}><LeftOutlined /></button>{page + 1} / {pages}
        <button type="button" aria-label={t('snapshotComparison.nextBlocks')} disabled={page + 1 >= pages}
            onClick={() => setPage(n => n + 1)}><RightOutlined /></button></footer>}
    </Menu>;
    return <Popover trigger="click" placement="bottomRight" open={open} content={menu}
        onOpenChange={value => { setOpen(value); setSearch(''); setPage(0); }}>
        <Trigger type="button" aria-label={title} title={title} aria-expanded={open}><AimOutlined /></Trigger>
    </Popover>;
}

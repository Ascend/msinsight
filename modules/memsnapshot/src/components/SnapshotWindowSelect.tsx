import React, { useRef, useState } from 'react';
import styled from '@emotion/styled';
import { useTheme } from '@emotion/react';
import { DownOutlined } from '@ant-design/icons';
import { Popover } from 'antd';
import { observer } from 'mobx-react';
import { useTranslation } from 'react-i18next';
import { getOverviewSummary, overviewCacheKey } from '../common/components/snapshotOverview';
import type { MemSnapshotContext } from '../state/MemSnapshotContext';
import { formatBytes } from '../common/utils/utils';
import { OverviewCurve } from './MemSnapshotSliceOverview';

const Trigger = styled.button`
    display: inline-flex; align-items: center; justify-content: space-between; gap: 6px;
    max-width: 100%; min-height: 24px; padding: 0 8px; border-radius: 6px; cursor: pointer;
    font: inherit; font-size: 12px; color: ${p => p.theme.textColorPrimary};
    background: ${p => p.theme.bgColorCommon}; border: 1px solid ${p => p.theme.borderColorLighter};
    > span:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .anticon { font-size: 10px; color: ${p => p.theme.textColorSecondary}; }
    &:hover, &[aria-expanded=true] { border-color: ${p => p.theme.primaryColor}; }
    &:focus-visible { outline: 2px solid ${p => p.theme.primaryColor}; outline-offset: 1px; }
`;

const Preview = styled.div`
    box-sizing: border-box; width: min(460px, calc(100vw - 24px)); padding: 10px 12px;
    color: ${p => p.theme.textColorPrimary};
    .track { display: flex; overflow-x: auto; margin: 6px 0; border-radius: 4px; }
    .track button {
        position: relative; min-width: 16px; flex-basis: 0; padding: 0; height: 52px; overflow: hidden; cursor: pointer;
        background: ${p => p.theme.bgColorLight}; border: 0; border-inline-end: 1px solid ${p => p.theme.borderColor};
    }
    .track button::after {
        content: ''; position: absolute; inset: 0; pointer-events: none;
        background: ${p => p.theme.primaryColor}; opacity: 0; transition: opacity 100ms;
    }
    .track button:hover:not(:disabled)::after { opacity: .12; }
    .track button:active:not(:disabled)::after { opacity: .24; }
    .track button[aria-pressed=true] { outline: 2px solid ${p => p.theme.primaryColor}; outline-offset: -2px; }
    .track button:focus-visible::after { outline: 1px dashed currentColor; outline-offset: -4px; background: transparent; opacity: 1; }
    .track button:disabled { cursor: not-allowed; opacity: .5; }
    .skeleton {
        display: inline-block; border-radius: 3px; vertical-align: middle;
        width: 5em; max-width: 80%; height: .65em;
        background: ${p => p.theme.borderColor}; animation: window-pulse 1.2s ease-in-out infinite alternate;
    }
    .track .skeleton { width: 80%; height: 8px; }
    @keyframes window-pulse { to { opacity: .35; } }
    @media (prefers-reduced-motion: reduce) { .skeleton { animation: none; } .track button::after { transition: none; } }
    small { color: ${p => p.theme.textColorSecondary}; }
`;

export const SnapshotWindowSelect = observer(({ session, index, deviceId, onSelect, label, id, width }: {
    session: MemSnapshotContext; index: number; deviceId: string; onSelect: (value: number) => void;
    label: string; id?: string; width: string | number;
}): React.ReactElement | null => {
    const { t } = useTranslation('leaks');
    const theme = useTheme();
    const trigger = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const [hovered, setHovered] = useState<number>();
    const [focused, setFocused] = useState<number>();
    const slices = session.snapshotSlices[deviceId]?.slices;
    if (!slices?.length) return null;
    const data = session.sliceOverviewData[overviewCacheKey(deviceId, session.eventType)] ?? {};
    const current = slices.find(s => s.index === (hovered ?? focused ?? index)) ?? slices[0];
    const peak = (i: number): number | undefined => data[i] && getOverviewSummary(data[i].allocations).peak?.totalSize;
    const busy = !current.ready || !data[current.index];
    const currentPeak = open && !busy ? peak(current.index) : undefined;
    const max = open ? slices.reduce((v, s) => Math.max(v, peak(s.index) ?? 0), 1) : 1;
    const windowName = (i: number): string => `${t('snapshotWindow')} ${i + 1}`;
    const close = (): void => { setOpen(false); setHovered(undefined); setFocused(undefined); };
    const dismiss = (): void => { close(); trigger.current?.focus(); };
    const entry = slices.find(s => s.index === index && s.ready) ?? slices.find(s => s.ready);
    return <Popover trigger="click" placement="bottomRight" open={open} onOpenChange={visible => visible ? setOpen(true) : close()}
        destroyTooltipOnHide overlayInnerStyle={{ padding: 0, background: theme.bgColorCommon, border: `1px solid ${theme.borderColorLighter}`, borderRadius: 6 }}
        content={<Preview role="dialog" aria-label={label} onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); dismiss(); }
        }}>
            <strong>{t('overviewExpandedTitle')}</strong>
            <div className="track" onMouseLeave={() => setHovered(undefined)} onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
                const next = buttons.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowLeft' ? -1 : 1);
                event.preventDefault();
                buttons[next]?.focus();
            }}>
                {slices.map(s => <button type="button" key={s.index} autoFocus={entry?.index === s.index}
                    disabled={!s.ready} aria-busy={!s.ready || !data[s.index]}
                    aria-label={windowName(s.index)} aria-pressed={s.index === index}
                    onFocus={() => { setHovered(undefined); setFocused(s.index); }} onBlur={() => setFocused(undefined)}
                    onMouseEnter={() => setHovered(s.index)} onClick={() => { onSelect(s.index); dismiss(); }}
                    style={{ flexGrow: Math.max(1, s.endEventId - s.startEventId + 1) }}>
                    {s.ready && data[s.index]
                        ? <OverviewCurve points={data[s.index].allocations} start={s.startEventId}
                            end={s.endEventId} min={0} max={max} height={48} />
                        : <span aria-hidden="true" className="skeleton" />}
                </button>)}
            </div>
            <small>{windowName(current.index)} · #{current.startEventId} – #{current.endEventId} · {busy
                ? <span aria-busy="true" className="skeleton" />
                : currentPeak === undefined
                    ? t('overviewNoData')
                    : `${t('overviewPeak')} ${formatBytes(currentPeak)}`}</small>
        </Preview>}>
        <Trigger ref={trigger} id={id} type="button" style={{ width }} aria-label={index >= 0 ? `${label} ${index + 1}` : label}
            aria-haspopup="dialog" aria-expanded={open} onKeyDown={event => {
                if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
                if (event.key === 'Escape' && open) dismiss();
            }}>
            <span>{index >= 0 ? windowName(index) : t('snapshotWindow')}</span><DownOutlined />
        </Trigger>
    </Popover>;
});

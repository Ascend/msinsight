import React, { useEffect, useRef, useState } from 'react';
import type { TraceRow, Lane } from './TraceExplorer';

export type ChartRange = { lo: number; hi: number };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const duration = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;

function fitRange(total: number, left: number, size: number): ChartRange {
    const width = clamp(Math.ceil(size), 1, total);
    const lo = clamp(Math.round(left), 0, total - width);
    return { lo, hi: lo + width };
}

export function TraceChart({ rows, startedAt, lanes, labels, pairs, selected, choose, range, setRange }: {
    rows: TraceRow[]; startedAt?: number; lanes: Record<Lane, string>; labels: (s?: string) => string;
    pairs: Map<number, TraceRow>; selected?: number; choose: (r: TraceRow) => void;
    range: ChartRange | null; setRange: (range: ChartRange | null) => void;
}) {
    const total = Math.max(1, rows.length);
    const { lo, hi } = range ?? { lo: 0, hi: total };
    const width = hi - lo;
    const indexAt = (fraction: number) => lo + fraction * width;
    const apply = (next: ChartRange) => setRange(next.lo === 0 && next.hi >= total ? null : next);
    const area = useRef<HTMLDivElement>(null);
    const drag = useRef<{ id: number; left: number; px: number; x: number; indexAt: typeof indexAt } | null>(null);
    const [brush, setBrush] = useState<[number, number] | null>(null);
    const suppressClick = useRef(false);
    const remainder = useRef(0);
    useEffect(() => {
        const plot = area.current;
        if (!plot) return;
        const wheel = (e: WheelEvent) => {
            if (drag.current || e.ctrlKey || e.metaKey || !e.deltaY || rows.length < 2) return;
            const track = plot.querySelector('.tx-track')?.getBoundingClientRect();
            if (!track?.width || e.clientX < track.left || e.clientX > track.right) return;
            if ((width <= 1 && e.deltaY < 0) || (width >= total && e.deltaY > 0)) { remainder.current = 0; return; }
            e.preventDefault();
            const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
            if (Math.sign(delta) !== Math.sign(remainder.current)) remainder.current = 0;
            remainder.current += delta;
            if (Math.abs(remainder.current) < 32) return;
            const factor = 2 ** clamp(remainder.current / 100, -2, 2);
            remainder.current = 0;
            const scaled = width * factor;
            const size = clamp(factor < 1 ? Math.min(width-1, Math.round(scaled)) : Math.max(width+1, Math.round(scaled)), 1, total);
            const anchor = clamp((e.clientX - track.left) / track.width, 0, 1);
            const next = fitRange(total, indexAt(anchor) - anchor * size, size);
            setRange(next.hi - next.lo >= total ? null : next);
        };
        plot.addEventListener('wheel', wheel, { passive: false });
        return () => plot.removeEventListener('wheel', wheel);
    });
    const cancel = () => { drag.current = null; setBrush(null); };
    const windowRows = rows.slice(lo, hi);
    const ticks = new Set([0, Math.floor((width-1)/2), width-1]);
    return <div className="tx-chart"><div className="tx-chart-label"><b>事件分布</b>
        <button type="button" disabled={!range} onClick={() => { remainder.current = 0; setRange(null); }}>全图</button>
        </div>
        <div className="tx-ticks" aria-label="事件序号与实测相对时间">{[...ticks].filter(i => windowRows[i]).map(i =>
            <span key={i} style={{ left: `${100*i/width}%` }}>#{windowRows[i].seq}{startedAt !== undefined && ` · +${duration(windowRows[i].at! - startedAt)}`}</span>)}</div>
        <div className="tx-plot" ref={area}
            onPointerDown={e => {
                if (e.button !== 0 || drag.current) return;
                suppressClick.current = false;
                const track = area.current?.querySelector('.tx-track')?.getBoundingClientRect();
                if (!track || !track.width || e.clientX < track.left || width <= 1) return;
                drag.current = { id: e.pointerId, left: track.left, px: track.width, x: e.clientX, indexAt };
                // Capture on the hit element so a simple tap on a marker still selects the row.
                (e.target as Element).setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
                const d = drag.current;
                if (!d || d.id !== e.pointerId || Math.abs(e.clientX - d.x) < 4 && !brush) return;
                const a = clamp((d.x-d.left)/d.px,0,1), b = clamp((e.clientX-d.left)/d.px,0,1);
                setBrush([Math.min(a,b),Math.max(a,b)]);
            }}
            onPointerUp={e => {
                const d = drag.current;
                if (!d || d.id !== e.pointerId) return;
                if (Math.abs(e.clientX - d.x) >= 4) {
                    const coord = (x: number) => d.indexAt(clamp((x-d.left)/d.px,0,1));
                    const a = Math.floor(coord(Math.min(d.x,e.clientX))), b = Math.ceil(coord(Math.max(d.x,e.clientX)));
                    apply(fitRange(total,a,b-a));
                    suppressClick.current = true;
                }
                cancel();
            }}
            onPointerCancel={cancel} onLostPointerCapture={cancel}
            onClickCapture={e => { if (suppressClick.current) { suppressClick.current = false; e.stopPropagation(); } }}>
            {(Object.keys(lanes) as Lane[]).filter(l => windowRows.some(r => r.lane === l)).map(l => <div className="tx-lane" key={l}><span>{lanes[l]}</span>
                <div className="tx-track">{windowRows.map((r,i) => {
                    if (r.lane !== l) return null;
                    const peer = pairs.get(r.seq);
                    const elapsed = r.at !== undefined && peer?.at !== undefined && (r.seq - peer.seq) * (r.at - peer.at) >= 0
                        ? ` · ${duration(Math.abs(r.at - peer.at))}` : '';
                    return <button type="button" key={r.seq} tabIndex={-1} aria-label={`定位事件 ${r.seq}`}
                        title={`#${r.seq} ${r.title}${r.status ? ' · ' + labels(r.status) : ''}${elapsed}`}
                        className={`tx-mark ${l} ${r.status ?? ''}`} aria-pressed={selected === r.seq}
                        style={{ left: `${100*i/width}%`, width: `${100/width}%` }}
                        onClick={() => choose(r)}>{width <= 32 && <span>#{r.seq} {r.title}</span>}</button>;
                })}</div></div>)}
            {brush && <div className="tx-brush-overlay"><i style={{ left: `${brush[0]*100}%`, width: `${(brush[1]-brush[0])*100}%` }} /></div>}
        </div>
        {startedAt !== undefined && windowRows.length > 1 && windowRows.length <= 8 && <div className="tx-gaps" aria-label="相邻事件实测间隔">
            <b>间隔</b>{windowRows.slice(1).map((r,i) => <span key={r.seq}>#{windowRows[i].seq} → #{r.seq} <strong>{duration(r.at! - windowRows[i].at!)}</strong></span>)}</div>}
    </div>;
}

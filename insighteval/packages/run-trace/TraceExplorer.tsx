import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RunTrace, ToolGroup } from './contract';
import './explorer.css';
import { TraceChart, type ChartRange } from './TraceChart';

export const lanes = { input: '输入', context: '上下文', assistant: '助手', tool: '工具', host: '运行' };
const groupLabels: Record<ToolGroup, string> = {
    skill: '加载技能', insight: 'Insight 页面命令', snapshot: '性能快照', retrieval: '知识库检索',
    read: '读取', edit: '写入 / 编辑', move: '移动', delete: '删除', search: '搜索', execute: '执行命令',
    fetch: '网络获取', think: '分析', switch_mode: '切换模式', agent: '子任务', plan: '计划', report: '发布报告', custom: '自定义工具',
};
export type Lane = keyof typeof lanes;
const laneKeys = Object.keys(lanes) as Lane[];
export interface TraceRow {
    seq: number; at?: number; turn?: number | null; lane: Lane; kind: string; title: string; summary: string;
    step?: string; call?: string; status?: string; fields: object; group?: ToolGroup; input?: string; output?: string;
}
export interface TraceView {
    id: string; source: string; schema: string; phase?: string; capture?: RunTrace['capture']; truncated?: boolean; rows: TraceRow[];
}
const states: Record<string, string> = { running: '运行中', in_progress: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消' };
const stateName = (s?: string) => s ? states[s] ?? s : '—';
const clock = (at: number) => `${new Date(at).toLocaleTimeString('zh-CN', { hour12: false })}.${String(new Date(at).getMilliseconds()).padStart(3, '0')}`;
const duration = (ms: number) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
export function projectRun(trace: RunTrace): TraceView {
    const inputs = new Map<number, string>();
    let step: string | undefined;
    return {
        id: trace.traceId, source: 'Host / ACP', schema: trace.schema, capture: trace.capture, phase: trace.phase, truncated: trace.truncated,
        rows: trace.events.map(e => {
            if (e.kind === 'context.prepared') step = e.attempt + '.' + e.step;
            if (e.kind === 'prompt.ended') step = undefined;
            const base = { step, seq: e.seq, at: e.at, fields: e, kind: e.kind };
            switch (e.kind) {
                case 'prompt.accepted': return { ...base, lane: 'input', title: '用户输入', input: e.text, summary: e.text?.slice(0,120) || (e.preset === 'none' ? '' : e.preset) };
                case 'assistant.output': return { ...base, lane: 'assistant', title: '助手回答', output: e.text, summary: e.text?.slice(0,100) || '' };
                case 'context.session': return { ...base, lane: 'context', title: '会话上下文', input: e.history,
                    summary: [`历史消息 ${e.priorMessages} 条`, e.pageContext && '页面上下文', e.images && `图片 ${e.images} 张`].filter(Boolean).join(' · ') };
                case 'context.usage': return { ...base, lane: 'context', title: '上下文占用', summary: `${e.tokens} / ${e.budget} tokens` };
                case 'context.injected': return { ...base, lane: 'context', title: e.resource === 'assistant_preset' ? '助手预设' : '项目上下文',
                    summary: `${e.chars} UTF-16` };
                case 'context.prepared': return { ...base, lane: 'context', title: `模型步骤 ${step}`,
                    summary: [`${e.projectedMessages} 条消息`, e.inputTokens !== undefined && `输入 ${e.inputTokens} tokens`,
                        e.outputTokens !== undefined && `输出 ${e.outputTokens} tokens`].filter(Boolean).join(' · ') };
                case 'context.compacting': return { ...base, lane: 'context', title: '上下文压缩', summary: '进行中' };
                case 'context.compaction_result': return { ...base, lane: 'context', title: '上下文压缩',
                    summary: `${{committed:'已保存',failed:'失败',cancelled:'已取消'}[e.outcome]} · ${e.coveredMessages} 条消息` };
                case 'acp.tool':
                    if (e.input !== undefined) inputs.set(e.call, e.input);
                    return { ...base, lane: 'tool', title: e.tool, group: e.group, input: inputs.get(e.call), output: e.output,
                        summary: `${groupLabels[e.group]} · 调用 #${e.call}${(e.output || e.input) ? ' · ' + (e.output || e.input)!.slice(0,120) : ''}`, call: String(e.call), status: e.status };
                case 'prompt.ended': return { ...base, lane: 'host', title: '运行结束', summary: '', status: e.status };
            }
        }),
    };
}

function Body({ label, value }: { label: string; value: string }) {
    const [copied, setCopied] = useState('');
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied('已复制');
        } catch {
            setCopied('复制失败');
        }
    };
    return <div className="tx-content">
        <h4>{label}<button type="button" aria-label={`复制${label}`} onClick={copy} onBlur={() => setCopied('')}>{copied || '复制'}</button></h4>
        <pre>{value || '（空）'}</pre>
    </div>;
}

function Inspector({ row, view, peer, jump, close }: {
    row: TraceRow; view: TraceView; peer?: TraceRow; jump: (row: TraceRow) => void; close: () => void;
}) {
    const [tab, setTab] = useState('概述');
    const start = view.rows[0]?.at;
    const tool = row.kind === 'acp.tool';
    const raw = row.fields;
    const tabs = ['概述'];
    if (tool && row.input !== undefined) tabs.push('参数');
    if (tool && row.output !== undefined) tabs.push('结果');
    tabs.push('原始数据');
    const elapsed = peer?.at !== undefined && row.at !== undefined && (row.seq - peer.seq) * (row.at - peer.at) >= 0
        ? Math.abs(row.at - peer.at) : undefined;
    const prepared = row.kind === 'context.prepared' ? raw as Extract<RunTrace['events'][number], {kind: 'context.prepared'}> : undefined;
    return <aside className="tx-inspector" aria-label="事件详情">
        <div className="tx-inspect-head">
            <h3><span className={`tx-dot ${row.lane}`} />{row.title}</h3>
            <button type="button" aria-label="收起详情" onClick={close}>×</button>
        </div>
        <div className="tx-detail-tabs">{tabs.map(t => <button type="button" key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}</div>
        {tab === '原始数据' ? <Body label={view.schema} value={JSON.stringify(raw, null, 2)} /> :
            tab === '参数' ? <Body label="调用参数" value={row.input!} /> :
            tab === '结果' ? <Body label="返回结果" value={row.output!} /> :
            <>
                {row.input !== undefined && <Body label={tool ? '调用参数' : row.kind === 'context.session' ? '历史快照' : '输入'} value={row.input} />}
                {row.output !== undefined && <Body label={tool ? '返回结果' : '输出'} value={row.output} />}
                {!tool && row.input === undefined && row.output === undefined && row.summary && <p>{row.summary}</p>}
                {row.kind === 'context.session' && row.input !== undefined && <p>{row.summary}</p>}
                <dl>
                    {row.status && <><dt>状态</dt><dd>{stateName(row.status)}</dd></>}
                    {row.step && <><dt>模型步骤</dt><dd>{row.step}</dd></>}
                    {prepared && <>
                        <dt>消息组成</dt><dd>用户 {prepared.user} · 助手 {prepared.assistant} · 工具 {prepared.tool} · 系统 {prepared.system}</dd>
                        <dt>摘要覆盖</dt><dd>{prepared.summarizedMessages} 条</dd>
                        <dt>工具选择</dt><dd>{prepared.toolChoice === 'none' ? '禁用' : '自动'}</dd>
                    </>}
                    {row.turn != null && <><dt>轮次</dt><dd>{row.turn}</dd></>}
                    {row.group && <><dt>工具类别</dt><dd>{groupLabels[row.group]}</dd></>}
                    {row.call && <><dt>调用</dt><dd>#{row.call}</dd></>}
                    {peer && <><dt>关联事件</dt><dd><button type="button" className="tx-jump" onClick={() => jump(peer)}>
                        {peer.seq < row.seq ? '开始' : '结束'} #{peer.seq} ↗</button></dd></>}
                    {elapsed !== undefined && <><dt>调用耗时</dt><dd>{duration(elapsed)}</dd></>}
                    {row.at !== undefined && <><dt>时间</dt><dd>{clock(row.at)}{start !== undefined && row.at >= start && ` · +${duration(row.at - start)}`}</dd></>}
                    <dt>事件</dt><dd>#{row.seq} · {row.kind}</dd>
                    <dt>来源</dt><dd>{view.source}</dd>
                </dl>
            </>}
    </aside>;
}

export function TraceExplorer({ view }: { view: TraceView }) {
    const [seq, setSeq] = useState<number>();
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<Lane | ''>('');
    const [group, setGroup] = useState('');
    const [step, setStep] = useState('');
    const following = useRef(view.phase === 'running');
    const pendingScroll = useRef<number>();
    const [details, setDetails] = useState(true);
    const [windowRange, setRange] = useState<ChartRange | null>(null);
    const list = useRef<HTMLDivElement>(null);
    const rows = view.rows;
    const groups = [...new Set(rows.flatMap(r => r.group ? [r.group] : []))];
    const steps = rows.filter(r => r.kind === 'context.prepared');
    const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return rows.filter(r => (!filter || r.lane === filter) && (!group || r.group === group) && (!step || r.step === step) &&
            (!needle || [r.seq, r.kind, r.title, r.summary, r.call, r.status, stateName(r.status), lanes[r.lane],
                r.group && groupLabels[r.group], r.input, r.output].some(value => value != null && String(value).toLowerCase().includes(needle))));
    }, [rows, filter, group, step, query]);
    const reset = () => { setFilter(''); setGroup(''); setStep(''); setQuery(''); setRange(null); };
    const first = rows[0]?.at, last = rows[rows.length - 1]?.at;
    const timed = first !== undefined && last !== undefined && last >= first && rows.every((r, i) => r.at !== undefined && (i === 0 || r.at >= rows[i - 1].at!));
    const span = timed ? last! - first! : undefined;
    const choose = (r: TraceRow, scroll = false) => {
        following.current = false;
        setSeq(r.seq);
        setDetails(true);
        if (scroll) pendingScroll.current = r.seq;
    };
    const callStarts = new Map<string, TraceRow>();
    const pairs = new Map<number, TraceRow>();
    rows.forEach(r => {
        if (!r.call) return;
        const key = `${r.turn ?? ''}:${r.call}`;
        if (r.status === 'in_progress') { if (!callStarts.has(key)) callStarts.set(key, r); }
        else if (r.status === 'completed' || r.status === 'failed') {
            const begin = callStarts.get(key);
            if (begin) {
                pairs.set(r.seq, begin);
                pairs.set(begin.seq, r);
                callStarts.delete(key);
            }
        }
    });
    const range = windowRange && windowRange.hi <= filtered.length ? windowRange : null;
    const visible = range ? filtered.slice(range.lo, range.hi) : filtered;
    const active = visible.find(r => r.seq === seq) ?? visible.find(r => r.status === 'failed') ?? visible[0];
    const selected = details ? active?.seq : undefined;
    const tail = visible[visible.length - 1]?.seq;
    const tracking = !filter && !step && !query && !range;
    useLayoutEffect(() => {
        const el = list.current;
        if (!el) return;
        if (pendingScroll.current !== undefined) {
            el.querySelector(`[data-seq="${pendingScroll.current}"]`)?.scrollIntoView?.({ block: 'nearest' });
            pendingScroll.current = undefined;
        } else if (tracking && following.current) {
            el.scrollTop = el.scrollHeight;
        }
    }, [tail, seq, tracking, details]);
    const jump = (target: TraceRow) => {
        if (!visible.includes(target)) reset();
        choose(target, true);
    };
    return <section className="tx" aria-label="运行轨迹工作区">
        <header className="tx-heading">
            <h2>运行轨迹 {view.phase && <span className={`tx-phase ${view.phase}`}>{stateName(view.phase)}</span>}</h2>
            {view.capture === 'metadata' && <span className="tx-phase">仅元数据</span>}
            {view.truncated && <span className="tx-phase failed">已截断</span>}
            {span !== undefined && <div className="tx-meta">{view.phase === 'running' ? '已记录' : '总耗时'} <strong>{duration(span)}</strong></div>}
            <div className="tx-meta">调用 <strong>{new Set(rows.filter(r => r.call).map(r => `${r.turn}:${r.call}`)).size}</strong></div>
        </header>
        <TraceChart rows={filtered} startedAt={timed ? first : undefined} lanes={lanes} labels={stateName} pairs={pairs}
            selected={selected} choose={r => choose(r,true)} range={range} setRange={setRange} />
        <div className="tx-toolbar"><div className="tx-stream-title"><b>事件流</b><span>{visible.length} / {rows.length}</span></div>
            <div className="tx-filters" role="group" aria-label="筛选轨迹事件">
                <div className="tx-types" role="group" aria-label="筛选事件类型">
                    {(['', ...laneKeys.filter(l => rows.some(r => r.lane === l))] as const).map(l =>
                        <button type="button" key={l} aria-pressed={filter === l} onClick={() => { setFilter(l); setGroup(''); setRange(null); }}>
                            {l ? lanes[l] : '全部'}</button>)}
                </div>
                <input type="search" aria-label="搜索轨迹事件" placeholder="搜索事件与正文" value={query} onChange={e => { setQuery(e.target.value); setRange(null); }} />
                {steps.length > 1 && <select aria-label="模型步骤" value={step} onChange={event => { setStep(event.target.value); setRange(null); }}>
                    <option value="">全部步骤</option>
                    {steps.map(r => <option key={r.seq} value={r.step}>{r.title}</option>)}
                </select>}
                {(filter || group || query || step) && <button type="button" className="tx-clear" onClick={reset}>清除筛选</button>}
            </div></div>
        {filter === 'tool' && groups.length > 1 && <div className="tx-subfilter" role="group" aria-label="细分工具事件">
            <span>工具类别</span>{(['', ...groups] as const).map(g =>
                <button type="button" aria-pressed={group === g} key={g} onClick={() => { setGroup(g); setRange(null); }}>
                    {g ? groupLabels[g] : '所有工具'}</button>)}
        </div>}
        <div className="tx-body"><div className="tx-list" ref={list} onScroll={event => {
            const el = event.currentTarget;
            following.current = tracking && el.scrollHeight - el.scrollTop - el.clientHeight < 12;
        }}>
            <div className="tx-row tx-columns"><span>#</span><span>类型</span><span>事件</span><span>时间</span></div>
            {visible.map(r => <button type="button" data-seq={r.seq} aria-pressed={selected === r.seq}
                key={r.seq} className={`tx-row${r.kind === 'context.prepared' ? ' tx-step' : ''}`} onClick={() => choose(r)}>
                <span className="tx-ordinal">{String(r.seq).padStart(2, '0')}</span><span className={`tx-tag ${r.lane}`}>{lanes[r.lane]}</span>
                <span className="tx-description"><strong>{r.title}</strong>
                    {r.status && <span className={`tx-state ${r.status}`}>{stateName(r.status)}</span>}
                    {r.summary && <small>{r.summary}</small>}</span>
                <time>{r.at === undefined ? '—' : clock(r.at)}</time></button>)}
            {!visible.length && <p className="tx-empty">{rows.length ? '没有匹配事件' : '暂无事件'}</p>}
        </div>{active && details && <Inspector key={active.seq} row={active} view={view} peer={pairs.get(active.seq)} jump={jump} close={() => setDetails(false)} />}</div>
    </section>;
}

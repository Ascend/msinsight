import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { fetchSessionRun, fetchSessionRuns } from '../api';
import { accepts, enabled, previousTurnId, RunView, type PanelTrace } from './traceViewerPort';
import { downloadJson } from '../sessionExportDownload';

const phases: Record<string, string> = { running: '运行中', completed: '已完成', failed: '失败', cancelled: '已取消' };

const RunsPanel = styled.section`
    grid-row: 2 / 4;
    grid-column: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 0 12px 10px;
    --trace-paper: ${p => p.theme.bgColor};
    --trace-soft: ${p => p.theme.bgColorLight};
    --trace-ink: ${p => p.theme.textColorPrimary};
    --trace-rule: ${p => p.theme.borderColor};
    --trace-muted: ${p => p.theme.mode === 'dark' ? '#b3bdca' : '#617084'};
    --trace-accent: ${p => p.theme.mode === 'dark' ? '#96c0ff' : '#205db2'};

    > .tx { flex: 1; height: auto; min-height: 0; }
    .session-run-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 0 8px; font-size: 12px; }
    .session-run-controls label { display: flex; gap: 6px; align-items: center; white-space: nowrap; min-width: 0; }
    .session-run-controls select { min-width: 0; }
    .session-run-controls button:last-child { margin-left: auto; }
    .session-run-controls button:enabled:hover { color: ${p => p.theme.primaryColor}; border-color: currentColor; }
    .session-run-controls button:disabled { opacity: .5; cursor: default; }
    .session-run-controls button, .session-run-controls select { cursor: pointer; font: inherit; color: inherit; border-radius: 4px; border: 1px solid ${p => p.theme.borderColor}; background: ${p => p.theme.bgColor}; padding: 4px 8px; }
`;

export function useSessionTrace(agent?: string, sessionId?: string) {
    const scope = enabled && agent && sessionId
        ? JSON.stringify([agent, sessionId]) : undefined;
    const [opened, setOpened] = useState<string>();
    const previousFocus = useRef<HTMLElement | null>(null);
    const restoreFocus = useRef(false);
    const showingTrace = !!scope && opened === scope;
    useEffect(() => { setOpened(undefined); }, [scope]);
    useLayoutEffect(() => {
        if (!showingTrace && restoreFocus.current) {
            if (previousFocus.current?.isConnected) previousFocus.current.focus();
            restoreFocus.current = false;
        }
    }, [showingTrace]);
    const closeTrace = () => { restoreFocus.current = true; setOpened(undefined); };
    const toggleTrace = () => {
        if (showingTrace) closeTrace();
        else { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setOpened(scope); }
    };
    return { showingTrace, toggleTrace: scope ? toggleTrace : undefined, closeTrace };
}

export function SessionRuns({ sessionId, agent }: { sessionId: string; agent: string }): JSX.Element {
    const [runs, setRuns] = useState<{ traceId: string; phase: string; startedAt: number }[]>([]);
    const [selected, select] = useState('');
    const [trace, setTrace] = useState<PanelTrace>();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        setLoading(true);
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        let settled: PanelTrace | undefined;
        async function refresh() {
            try {
                const list = await fetchSessionRuns(sessionId, agent, controller.signal);
                const id = selected || list.runs[0]?.traceId;
                if (controller.signal.aborted) return;
                const doc = id && settled?.traceId === id ? settled :
                    id ? await fetchSessionRun(sessionId, agent, id, controller.signal) : undefined;
                if (controller.signal.aborted) return;
                if (doc !== undefined && !accepts(doc)) throw new Error('无法识别的轨迹格式');
                if (doc && doc.phase !== 'running') settled = doc;
                setRuns(list.runs); setTrace(doc); setError('');
            } catch {
                if (!controller.signal.aborted) setError('轨迹加载失败');
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                    if (!selected || !settled) timer = setTimeout(refresh, 1500);
                }
            }
        }
        void refresh();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [selected, sessionId, agent]);
    const previous = trace && previousTurnId(trace);
    const index = runs.findIndex(run => run.traceId === trace?.traceId);
    const next = index > 0 ? runs[index - 1].traceId : undefined;
    const navigate = (id: string) => { setLoading(true); setError(''); setTrace(undefined); select(id); };
    return <RunsPanel className="session-runs" aria-label="Agent 运行轨迹">
        <div className="session-run-controls">
            <label>运行轮次 <select value={selected} onChange={e => navigate(e.target.value)}>
                <option value="">最新轮次</option>
                {runs.map(r => <option value={r.traceId} key={r.traceId}>{new Date(r.startedAt).toLocaleString()} · {phases[r.phase] ?? r.phase} · {r.traceId.slice(0, 8)}</option>)}
            </select></label>
            {previous && runs.some(r => r.traceId === previous) && <button type="button" onClick={() => navigate(previous)}>上一轮</button>}
            {next && <button type="button" onClick={() => navigate(next)}>下一轮</button>}
            <button type="button" disabled={!trace || !!error || trace.phase === 'running'} onClick={() => trace && downloadJson(trace, `${trace.traceId}.json`)}>导出本轮轨迹</button>
        </div>
        {error ? <p role="alert">{error}</p> : trace ? <RunView trace={trace} /> :
            <p role="status">{loading ? '加载中…' : '暂无运行轨迹'}</p>}
    </RunsPanel>;
}

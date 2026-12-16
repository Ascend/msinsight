import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { fetchSessionRun, fetchSessionRuns } from '../../api';
import { SessionRuns, useSessionTrace } from '../../components/SessionRuns';
import { downloadJson } from '../../sessionExportDownload';
import { RunView, enabled } from '../../components/traceViewerPort';

const viewerTest = enabled ? test : test.skip;

viewerTest('switching Agent or session closes the viewer and never reopens an old turn', () => {
    const initialProps = { agent: 'native', session: 'one' };
    const { result, rerender } = renderHook(({ agent, session }) => useSessionTrace(agent, session), { initialProps });
    expect(result.current.showingTrace).toBe(false);
    act(() => result.current.toggleTrace?.());
    expect(result.current.showingTrace).toBe(true);
    rerender({ agent: 'another', session: 'one' });
    expect(result.current.showingTrace).toBe(false);
    rerender(initialProps);
    expect(result.current.showingTrace).toBe(false);
    act(() => result.current.toggleTrace?.());
    rerender({ agent: 'native', session: 'two' });
    expect(result.current.showingTrace).toBe(false);
    rerender({ agent: 'native', session: '' });
    expect(result.current.toggleTrace).toBeUndefined();
});

viewerTest('rich trace separates host history, ACP input and reported output', async () => {
    const trace = { schema: 'msinsight.agent-run.v2', capture: 'content', traceId: '12345678-1234-1234-1234-123456789012',
        phase: 'completed', truncated: false, events: [
            { seq: 1, at: 0, kind: 'prompt.accepted', preset: 'none', text: 'read my note' },
            { seq: 2, at: 1, kind: 'context.session', priorMessages: 2, history: 'user: earlier question', images: 0, pageContext: false },
            { seq: 3, at: 2, kind: 'acp.tool', call: 1, tool: 'Read', group: 'read', status: 'in_progress', input: '{"file":"note"}' },
            { seq: 4, at: 3, kind: 'acp.tool', call: 1, tool: 'Read', group: 'read', status: 'completed', output: 'note body' },
            { seq: 5, at: 4, kind: 'acp.tool', call: 2, tool: 'Bash', group: 'execute', status: 'completed' },
            { seq: 6, at: 5, kind: 'prompt.ended', status: 'completed' },
        ] };
    render(<RunView trace={trace} />);
    fireEvent.click(await screen.findByRole('button', { name: /02 上下文/ }));
    expect(screen.getByText('user: earlier question')).toBeTruthy();
    expect(screen.queryByRole('group', { name: '细分工具事件' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    fireEvent.click(screen.getByRole('button', { name: '读取' }));
    expect(screen.getByRole('button', { name: '工具' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name:'定位事件 5' })).toBeNull();
    expect(screen.getByRole('button', { name:'定位事件 3' }).style.left).toBe('0%');
    expect(screen.getByRole('button', { name:'定位事件 4' }).style.left).toBe('50%');
    expect(screen.getByText('#3 · +2 ms')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /04 工具 Read/ }));
    expect(screen.getByText('{"file":"note"}')).toBeTruthy();
    expect(screen.getByText('note body', {selector:'pre'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '参数' }));
    expect(screen.getByText('{"file":"note"}')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '结果' }));
    expect(screen.getByText('note body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    expect(screen.queryByRole('group', { name: '细分工具事件' })).toBeNull();
    expect(screen.queryByRole('button', { name: /04 工具 Read/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getByRole('button', { name: /04 工具 Read/ })).toBeTruthy();
});

jest.mock('../../api', () => ({ fetchSessionRuns: jest.fn(), fetchSessionRun: jest.fn() }));
jest.mock('../../sessionExportDownload', () => ({ downloadJson: jest.fn() }));

viewerTest('previous turn navigation loads a separate document from the same session', async () => {
    const previous = '00000000-0000-0000-0000-000000000001';
    const current = '00000000-0000-0000-0000-000000000002';
    const doc = (id: string) => ({ schema: 'msinsight.agent-run.v2', capture: 'content', traceId: id, phase: 'completed', truncated: false, events: [
        { seq: 1, at: 0, kind: 'prompt.accepted', preset: 'none', text: id === current ? 'Second turn' : 'First turn' },
        { seq: 2, at: 1, kind: 'context.session', priorMessages: id === current ? 2 : 0, images: 0, pageContext: false,
            ...(id === current ? { previousTraceId: previous } : {}) },
        { seq: 3, at: 2, kind: 'prompt.ended', status: 'completed' },
    ] });
    (fetchSessionRuns as jest.Mock).mockResolvedValue({runs:[current, previous].map(traceId => ({ traceId, phase:'completed', startedAt:0 }))});
    (fetchSessionRun as jest.Mock).mockImplementation(async (_sid, agent, id) => agent === 'native' && doc(id));
    render(<SessionRuns sessionId="chat-a" agent="native" />);
    fireEvent.click(await screen.findByRole('button', {name:'上一轮'}));
    expect(await screen.findByText('First turn', {selector:'pre'})).toBeInTheDocument();
    expect(fetchSessionRun).toHaveBeenCalledWith('chat-a', 'native', previous, expect.anything());
    expect(screen.queryByRole('button', {name:'上一轮'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name:'下一轮'}));
    expect(await screen.findByText('Second turn', {selector:'pre'})).toBeInTheDocument();
});

viewerTest('sparse trace defaults to readable event slots without changing elapsed time', async () => {
    const trace = { schema: 'msinsight.agent-run.v2', capture: 'metadata', traceId: '12345678-1234-1234-1234-123456789012',
        phase: 'completed', truncated: false, events: [
            { seq: 1, at: 0, kind: 'prompt.accepted', preset: 'none' },
            { seq: 2, at: 7183, kind: 'assistant.output' },
            { seq: 3, at: 12473, kind: 'prompt.ended', status: 'completed' },
        ] };
    render(<RunView trace={trace} />);
    expect(await screen.findByText('7.18 s')).toBeTruthy();
    expect(screen.getByText('5.29 s')).toBeTruthy();
    const plot = screen.getByRole('button', { name: '定位事件 1' }).closest('.tx-plot')!;
    const bounds = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 300, width: 300 } as DOMRect);
    fireEvent.wheel(plot, { clientX: 275, deltaY: -100 });
    expect(screen.queryByRole('button', { name: '定位事件 1' })).toBeNull();
    fireEvent.wheel(plot, { clientX: 275, deltaY: 200 });
    expect(screen.getByRole('button', { name: '定位事件 1' })).toBeTruthy();
    fireEvent.wheel(plot, { clientX: 0, deltaY: -100 });
    expect(screen.queryByRole('button', { name: '定位事件 3' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全图' }));
    bounds.mockRestore();
    expect(screen.getByRole('button', { name: '定位事件 3' })).toBeTruthy();
    const output = screen.getByRole('button', { name: '定位事件 2' });
    fireEvent.click(output);
    expect(screen.getByRole('heading', { name: '助手回答' })).toBeTruthy();
});

viewerTest('opening a product session displays and exports the same Host run', async () => {
    const traceId = '12345678-1234-1234-1234-123456789012';
    const doc = { schema: 'msinsight.agent-run.v2', capture: 'metadata', traceId, phase: 'completed', truncated: false, events: [
        { seq: 1, at: 100, kind: 'prompt.accepted', preset: 'none' },
        { seq: 2, at: 101, kind: 'acp.tool', call: 1, tool: 'rag_retrieve', group: 'retrieval', status: 'completed' },
        { seq: 3, at: 102, kind: 'prompt.ended', status: 'completed' },
    ] };
    (fetchSessionRuns as jest.Mock).mockResolvedValue({ runs: [{ traceId, phase: doc.phase, startedAt: 100 }] });
    (fetchSessionRun as jest.Mock).mockResolvedValue(doc);
    render(<SessionRuns sessionId="session-a" agent="owner-a" />);
    await screen.findByRole('heading', { name: /运行轨迹/ });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rag_retrieve' } });
    fireEvent.click(screen.getByRole('button', { name: /02 工具 rag_retrieve/ }));
    fireEvent.click(screen.getByRole('button', { name: '原始数据' }));
    expect(screen.getByText(/"call": 1/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '结果' })).toBeNull();
    expect(screen.getByText('仅元数据')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nonsense' } });
    expect(screen.getByText(/没有匹配事件/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '导出本轮轨迹' }));
    expect(downloadJson).toHaveBeenCalledWith(doc, `${traceId}.json`);
});

viewerTest('a 19-event 22-second run reserves space for simultaneous and short events', async () => {
    const times = [0,0,1626,1835,2693,2696,3805,4458,4700,5668,5767,6265,6597,7485,7983,8281,14411,22019,22020];
    const trace = { schema: 'msinsight.agent-run.v2', capture: 'metadata', traceId: '12345678-1234-1234-1234-123456789012',
        phase: 'completed', truncated: false, events: times.map((at,i) => ({ at, seq:i+1, ...(i === 0 ? {kind:'prompt.accepted',preset:'none'}
            : i === times.length-1 ? {kind:'prompt.ended',status:'completed'} : {kind:'acp.tool', group:'execute', tool:'shell', call:i, status:'completed'}) })) };
    render(<RunView trace={trace} />);
    const markers = await screen.findAllByRole('button', { name: /定位事件/ });
    expect(markers).toHaveLength(19);
    const starts = markers.map(el => parseFloat(el.style.left)).sort((a,b) => a-b);
    for (const [i, start] of starts.entries()) expect(start).toBeCloseTo(i * 100 / 19);
    for (const marker of markers) expect(parseFloat(marker.style.width)).toBeCloseTo(100 / 19);
    expect(screen.getByText('#19 · +22.02 s')).toBeTruthy();
    const track = markers[0].parentElement!;
    jest.spyOn(track, 'getBoundingClientRect').mockReturnValue({left:0, right:600, width:600} as DOMRect);
    track.setPointerCapture = jest.fn();
    for (const [type, x] of [['pointerdown', 150], ['pointermove', 320], ['pointerup', 320]] as const) {
        fireEvent(track, Object.assign(new MouseEvent(type, { bubbles:true, clientX:x }), {pointerId:1}));
    }
    expect(screen.queryByRole('button', { name:'定位事件 1' })).toBeNull();
    const selected = screen.getAllByRole('button', {name:/定位事件/});
    expect(selected.length).toBeGreaterThan(1);
    expect(selected.length).toBeLessThan(19);
    fireEvent.click(screen.getByRole('button', { name: /07 工具 shell/ }));
    const highlighted = () => screen.queryAllByRole('button', { name: /定位事件/, pressed: true });
    expect(highlighted()).toEqual([screen.getByRole('button', { name: '定位事件 7' })]);
    expect(highlighted()[0]).toHaveTextContent('#7 shell');
    fireEvent.click(screen.getByRole('button', {name:'全图'}));
    expect(screen.getAllByRole('button', {name:/定位事件/})).toHaveLength(19);
    expect(highlighted()).toEqual([screen.getByRole('button', { name: '定位事件 7' })]);
    fireEvent.click(screen.getByRole('button', { name: '收起详情' }));
    expect(highlighted()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    expect(screen.queryByRole('group', { name:'细分工具事件' })).toBeNull();
    expect(screen.getAllByRole('button', {name:/定位事件/})).toHaveLength(17);
});

viewerTest('step usage, full-text search and paired tool navigation use recorded events', async () => {
    const result = 'x'.repeat(5000) + 'match beyond preview\n';
    const writeText = jest.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const step = { kind: 'context.prepared', attempt: 1, user: 1, assistant: 0, tool: 0, system: 0,
        projectedMessages: 1, summarizedMessages: 0, toolChoice: 'auto' };
    try {
        const trace = { schema: 'msinsight.agent-run.v2', capture: 'content',
            traceId: '12345678-1234-1234-1234-123456789012', phase: 'completed', truncated: false, events: [
                { seq: 1, at: 0, kind: 'prompt.accepted', preset: 'none', text: 'go' },
                { seq: 2, at: 5, ...step, step: 1, inputTokens: 330, outputTokens: 18 },
                { seq: 3, at: 20, kind: 'acp.tool', call: 1, tool: 'Read', group: 'read', status: 'in_progress' },
                { seq: 4, at: 47, kind: 'acp.tool', call: 1, tool: 'Read', group: 'read', status: 'completed', output: result },
                { seq: 5, at: 50, ...step, step: 2 },
                { seq: 6, at: 100, kind: 'prompt.ended', status: 'completed' },
            ] };
        render(<RunView trace={trace} />);
        const steps = await screen.findByRole('combobox', { name: '模型步骤' });
        fireEvent.change(steps, { target: { value: '1.1' } });
        expect(screen.queryByRole('button', { name: '定位事件 5' })).toBeNull();
        expect(screen.getByRole('button', { name: /模型步骤 1.1/ })).toHaveTextContent('输入 330 tokens · 输出 18 tokens');
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'MATCH BEYOND' } });
        expect(screen.getByText('27 ms')).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: '复制返回结果' }));
        expect(await screen.findByText('已复制')).toBeVisible();
        expect(writeText).toHaveBeenCalledWith(result);
        fireEvent.click(screen.getByRole('button', { name: /开始 #3/ }));
        expect(screen.getByRole('button', { name: /结束 #4/ })).toBeVisible();
        const start = screen.getByRole('button', { name: '定位事件 3' });
        const end = screen.getByRole('button', { name: '定位事件 4' });
        expect(start).toHaveAttribute('aria-pressed', 'true');
        expect(end).not.toHaveClass('linked');
        fireEvent.click(screen.getByRole('button', { name: /04 工具 Read/ }));
        expect(start).not.toHaveClass('linked');
        expect(start).toHaveAttribute('aria-pressed', 'false');
        expect(end).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: /开始 #3/ })).toBeVisible();
    } finally {
        if (original) Object.defineProperty(navigator, 'clipboard', original);
        else Reflect.deleteProperty(navigator, 'clipboard');
    }
});

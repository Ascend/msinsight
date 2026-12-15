import { waitFor } from '@testing-library/react';
import type { CommandDefinition, CommandHandler, JsonObject } from '@insight/lib/FrontendAgentCommand';
import type { ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import { AnalysisType, defaultCondition, prepareAnalysisType } from '../components/communication/Filter';
import { getSlowRankList, queryTimelineUnitKernelDetail } from '../utils/RequestUtils';
import type { Session } from '../entity/session';
import connector from '../connection';
import eventBus from '../utils/eventBus';
import {
    registerCommunicationCommands, setCommunicationAgentState, setCommunicationAgentSession,
    updateCommunicationPageState, observeCommunication, registerCommunicationChartConsumer,
} from './communicationController';

jest.mock('../components/communication/Filter', () => ({
    AnalysisType: { COMMUNICATION_MATRIX: 'CommunicationMatrix', COMMUNICATION_DURATION_ANALYSIS: 'CommunicationDurationAnalysis' },
    defaultCondition: { type: 'CommunicationMatrix', stage: 'stage-one' },
    prepareAnalysisType: jest.fn(),
}));
jest.mock('../utils/RequestUtils', () => ({
    ...jest.requireActual<typeof import('../utils/RequestUtils')>('../utils/RequestUtils'),
    queryTimelineUnitKernelDetail: jest.fn(),
}));
jest.mock('../store', () => ({ store: { sessionStore: { activeSession: { selectedClusterPath: '/cluster' } } } }));
jest.mock('@insight/lib/utils', () => ({
    createCancelableApi: (fn: unknown) => fn,
    createSmartDebounceRequestFunc: (fn: unknown) => fn,
}));
jest.mock('../connection', () => ({ __esModule: true, default: { send: jest.fn() } }));
jest.mock('../utils/eventBus', () => ({ __esModule: true, default: { emit: jest.fn() } }));

const handlers = new Map<string, CommandHandler>();
const definitions = new Map<string, CommandDefinition>();
const client = {
    registerCommand(definition: CommandDefinition, handler: CommandHandler): () => void {
        handlers.set(definition.name, handler);
        definitions.set(definition.name, definition);
        return () => { handlers.delete(definition.name); definitions.delete(definition.name); };
    },
} as ModuleAgentCommandClient;

const invoke = (name: string, args: JsonObject = {}, signal = new AbortController().signal): Promise<unknown> => Promise.resolve().then(() => handlers.get(name)?.(args, {
    requestId: 'test-request', deadline: Date.now() + 5000, signal,
}));
const consumers: Array<() => void> = [];
const chartConsumer = (session: Session, chart: ReturnType<typeof durationState>['chart']): void => {
    consumers.push(registerCommunicationChartConsumer(session, chart, target => eventBus.emit('onClickSlowRankOp', target)));
};

const durationState = () => ({
    conditions: { ...defaultCondition, type: AnalysisType.COMMUNICATION_DURATION_ANALYSIS },
    slowRanks: {
        hasAdvice: true, fastRankId: '0', fastTotalElapseTime: 100,
        data: [{ rankId: '3', totalElapseTime: 200, totalDiffTime: 100, opList: [{
            name: 'AllReduce', startTime: 1000, elapseTime: 2000, diffTime: 100,
            maxStartTime: 2000, maxTime: 3000,
        }] }],
    },
    chart: { minTime: 0, maxTime: 10, data: [{ rankId: '3', dbPath: '/data/rank3', lists: { compare: [], baseline: [], diff: [] } }] },
    unitcount: 1,
    isCompare: false,
});

const target = { rankId: '3', operatorName: 'AllReduce' };

test('Timeline backend errors retain their cause rather than claiming the operator is absent', async () => {
    publish();
    (queryTimelineUnitKernelDetail as jest.Mock).mockResolvedValue({
        error: { code: 'DB_QUERY_FAILED', message: 'Missing TASK table' },
    });
    await expect(invoke('Communication.locateInTimeline', target)).rejects.toMatchObject({
        code: 'COMMAND_EXECUTION_FAILED', message: 'Missing TASK table', details: { backendCode: 'DB_QUERY_FAILED' },
    });
    expect(connector.send).not.toHaveBeenCalled();
});
test('backend auth headers are redacted from command failure messages', async () => {
    publish();
    (queryTimelineUnitKernelDetail as jest.Mock).mockResolvedValue({
        error: { code: 'DB_QUERY_FAILED', message: 'Authorization: Basic ZmFrZTpwYXNz' },
    });
    await expect(invoke('Communication.locateInTimeline', target)).rejects.toMatchObject({
        code: 'COMMAND_EXECUTION_FAILED',
        message: expect.not.stringContaining('ZmFrZTpwYXNz'),
        details: { backendCode: 'DB_QUERY_FAILED' },
    });
});
const publish = (state = durationState()) => {
    const session = {
        clusterCompleted: true, durationFileCompleted: true, isCompare: false,
        selectedClusterPath: '/cluster', unitcount: 1,
    } as Session;
    setCommunicationAgentSession(session);
    updateCommunicationPageState({
        analysisType: AnalysisType.COMMUNICATION_DURATION_ANALYSIS,
        scope: { iterationId: null, baselineIterationId: null, stage: 'stage-one', pgName: null,
            groupIdHash: null, baselineGroupIdHash: null, operatorName: null }, selection: null,
    });
    const published = { ...state, adviceStatus: 'ready' as const, chartStatus: 'ready' as const,
        slowRanksContext: { result: state.slowRanks, session,
            clusterPath: '/cluster', conditions: { ...state.conditions }, isCompare: false },
        chartContext: { result: state.chart, session, clusterPath: '/cluster', conditions: { ...state.conditions }, isCompare: false } };
    setCommunicationAgentState(published);
    chartConsumer(session, state.chart);
    return { state: published, session };
};

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(prepareAnalysisType).mockReset();
    handlers.clear();
    definitions.clear();
    setCommunicationAgentState(undefined);
    registerCommunicationCommands(client);
});

afterEach(() => {
    consumers.splice(0).forEach(dispose => dispose());
    setCommunicationAgentSession(undefined);
    setCommunicationAgentState(undefined);
});

test.each([undefined, 'AllReduce'])('string wire IDs remain consistent through observation, highlight (%s) and locate', async operatorName => {
    const state = durationState();
    const wire = {
        ...state.slowRanks, fastRankId: '0',
        data: state.slowRanks.data.map(rank => ({ ...rank, rankId: '3' })),
    };
    window.requestDataDebounced = Object.assign(jest.fn().mockResolvedValue(wire), {
        cancel: jest.fn(),
        flush: jest.fn(),
        getPendingCount: jest.fn(() => 0),
        getPendingKeys: jest.fn(() => [] as string[]),
    });
    const result = await getSlowRankList({ ...state.conditions, isCompare: state.isCompare });
    expect(result).toBe(wire);
    const published = publish({ ...state, slowRanks: result });
    const advice = observeCommunication().slowRankAdvice as { fastRankId: string; ranks: Array<{ rankId: string; operators: Array<{ name: string }> }> };
    expect(advice).toMatchObject({ status: 'ready', fastRankId: '0', ranks: [{ rankId: '3' }] });
    const rankId = advice.ranks[0].rankId;
    const args: JsonObject = { rankId };
    if (operatorName !== undefined) args.operatorName = advice.ranks[0].operators[0].name;
    expect(await invoke('Communication.highlightSlowRank', args)).toEqual({ rankId: '3', operatorName: 'AllReduce' });
    expect(eventBus.emit).toHaveBeenCalledWith('onClickSlowRankOp', { rankId: '3', name: 'AllReduce', startValue: 2, endValue: 5 });
    jest.mocked(queryTimelineUnitKernelDetail).mockResolvedValue({ pid: 12, startTime: 0, rankId: '3' });
    expect(await invoke('Communication.locateInTimeline', target)).toEqual({ rankId: '3', operatorName: 'AllReduce', navigated: true });
    expect(queryTimelineUnitKernelDetail).toHaveBeenCalledWith({ name: 'AllReduce', rankId: '3', dbPath: '/data/rank3' });
    expect(connector.send).toHaveBeenCalledWith(expect.objectContaining({ body: expect.objectContaining({
        params: expect.objectContaining({ rankId: '3', duration: 2000000, processId: 12, startTime: 0 }),
    }) }));
    // Membership is checked against the current chart, not just the advice rows.
    const chart = { ...state.chart, data: [] };
    setCommunicationAgentState({ ...published.state, chart, chartContext: { ...published.state.chartContext, result: chart } });
    await expect(invoke('Communication.highlightSlowRank', args)).rejects.toThrow('not available in the current communication chart');
    await expect(invoke('Communication.highlightSlowRank', { rankId, operatorName: 'Missing' })).rejects.toThrow('not in the current advice');
});

const showView = (state: ReturnType<typeof publish>['state']): void => {
    setCommunicationAgentState(state);
    updateCommunicationPageState({ analysisType: state.conditions.type, scope: state.conditions, selection: null });
};
const showMatrix = (state: ReturnType<typeof publish>['state']): void => {
    showView({ ...state, conditions: { ...state.conditions, type: AnalysisType.COMMUNICATION_MATRIX } });
};

test('switches normalized analysis without waiting for business results', async () => {
    expect([...definitions.keys()]).toEqual(['Communication.switchAnalysis', 'Communication.highlightSlowRank', 'Communication.locateInTimeline']);
    const { state } = publish();
    consumers.splice(0).forEach(dispose => dispose());
    showMatrix(state);
    jest.mocked(prepareAnalysisType).mockImplementation(async () => {
        setCommunicationAgentState({ ...state, adviceStatus: 'pending', chartStatus: 'pending' });
        updateCommunicationPageState({ analysisType: state.conditions.type, scope: state.conditions, selection: null });
        return state.conditions;
    });
    await expect(invoke('Communication.switchAnalysis', { type: state.conditions.type })).resolves.toEqual({ analysisType: state.conditions.type });
    expect(prepareAnalysisType).toHaveBeenCalledWith(state.conditions.type, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(eventBus.emit).not.toHaveBeenCalled();
    await expect(invoke('Communication.switchAnalysis', { type: 'unknown' })).rejects.toThrow('type must be');
});

test.each(['highlightSlowRank', 'locateInTimeline'])('checks %s scope again after automatic analysis preparation', async command => {
    const { state } = publish();
    const scope = observeCommunication().scope as JsonObject;
    showMatrix(state);
    jest.mocked(prepareAnalysisType).mockImplementation(async () => {
        const conditions = { ...state.conditions, iterationId: '2', pgName: '', groupIdHash: '', operatorName: '' };
        showView({
            ...state,
            conditions,
            slowRanksContext: { ...state.slowRanksContext, conditions },
            chartContext: { ...state.chartContext, conditions },
        });
        return conditions;
    });
    await expect(invoke(`Communication.${command}`, { ...target, scope })).rejects.toThrow('scope changed');
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
    expect(connector.send).not.toHaveBeenCalled();
});

test('accepts an unchanged scope copied from the current observation', async () => {
    publish();
    const scope = observeCommunication().scope as JsonObject;
    await expect(invoke('Communication.highlightSlowRank', { ...target, scope })).resolves.toEqual(target);
});

test.each(['highlightSlowRank', 'locateInTimeline'])('does not execute %s when preparation fails', async command => {
    const { state } = publish();
    showMatrix(state);
    jest.mocked(prepareAnalysisType).mockRejectedValue(new Error('Filter options failed'));
    await expect(invoke(`Communication.${command}`, target)).rejects.toThrow('Filter options failed');
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    expect(connector.send).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test('prepares Duration and waits for the parent, data and chart before highlighting', async () => {
    const { state, session } = publish();
    consumers.splice(0).forEach(dispose => dispose());
    showMatrix(state);
    jest.mocked(prepareAnalysisType).mockResolvedValue(state.conditions);
    const settled = jest.fn();
    const pending = invoke('Communication.highlightSlowRank', target).then(settled);
    await waitFor(() => expect(prepareAnalysisType).toHaveBeenCalledWith(AnalysisType.COMMUNICATION_DURATION_ANALYSIS, expect.any(Object)));
    expect(settled).not.toHaveBeenCalled();
    setCommunicationAgentState({ ...state, adviceStatus: 'pending', chartStatus: 'pending' });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    updateCommunicationPageState({ analysisType: state.conditions.type, scope: state.conditions, selection: null });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    setCommunicationAgentState(state);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    chartConsumer(session, state.chart);
    await pending;
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
});

test.each(['cancel', 'page-clear'])('prevents late execution after %s while preparing', async reason => {
    const { state, session } = publish();
    consumers.splice(0).forEach(dispose => dispose());
    showMatrix(state);
    jest.mocked(prepareAnalysisType).mockResolvedValue(state.conditions);
    const abort = new AbortController();
    const pending = invoke('Communication.highlightSlowRank', target, abort.signal);
    const failure = expect(pending).rejects.toThrow();
    await waitFor(() => expect(prepareAnalysisType).toHaveBeenCalled());
    if (reason === 'cancel') abort.abort();
    else setCommunicationAgentState(undefined);
    await failure;
    showView(state);
    chartConsumer(session, state.chart);
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test.each(['advice', 'chart'])('rejects a failed %s resource without highlighting', async resource => {
    const { state } = publish();
    setCommunicationAgentState({ ...state, [`${resource}Status`]: 'error' });
    await expect(invoke('Communication.highlightSlowRank', target)).rejects.toThrow('load');
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test('highlights an advised slow-rank operator', async () => {
    publish();
    await expect(invoke('Communication.highlightSlowRank', { rankId: '7' })).rejects.toThrow('not in the current advice');
    expect(await invoke('Communication.highlightSlowRank', { rankId: '3' })).toEqual({ rankId: '3', operatorName: 'AllReduce' });
    expect(eventBus.emit).toHaveBeenCalledWith('onClickSlowRankOp', {
        rankId: '3', name: 'AllReduce', startValue: 2, endValue: 5,
    });
});

test.each(['0', '01', 'worker-A'])('preserves opaque rank %s from highlight through Timeline navigation', async rankId => {
    const state = durationState();
    state.slowRanks.data[0].rankId = rankId;
    state.chart.data[0].rankId = rankId;
    state.chart.data[0].dbPath = `/data/${rankId}`;
    publish(state);
    expect(observeCommunication().slowRankAdvice).toMatchObject({ status: 'ready', ranks: [{ rankId }] });
    expect(definitions.get('Communication.highlightSlowRank')?.inputSchema).toMatchObject({
        properties: { rankId: { type: 'string', minLength: 1 } },
    });

    expect(await invoke('Communication.highlightSlowRank', { rankId })).toEqual({ rankId, operatorName: 'AllReduce' });
    expect(eventBus.emit).toHaveBeenCalledWith('onClickSlowRankOp', expect.objectContaining({ rankId }));
    (queryTimelineUnitKernelDetail as jest.Mock).mockResolvedValue({ pid: 12, startTime: 0, rankId });
    await invoke('Communication.locateInTimeline', { rankId, operatorName: 'AllReduce' });
    expect(queryTimelineUnitKernelDetail).toHaveBeenCalledWith({ name: 'AllReduce', rankId, dbPath: `/data/${rankId}` });
    expect(connector.send).toHaveBeenCalledWith(expect.objectContaining({
        body: expect.objectContaining({ params: expect.objectContaining({ rankId }) }),
    }));
});

test('does not match rank 01 to rank 1 in advice or the rendered chart', async () => {
    const state = durationState();
    state.slowRanks.data[0].rankId = '01';
    state.chart.data[0].rankId = '1';
    publish(state);
    await expect(invoke('Communication.highlightSlowRank', { rankId: '1' })).rejects.toThrow('not in the current advice');
    await expect(invoke('Communication.highlightSlowRank', { rankId: '01' })).rejects.toThrow('not available in the current communication chart');
    await expect(invoke('Communication.locateInTimeline', { ...target, rankId: '1' })).rejects.toThrow('not available');
    await expect(invoke('Communication.locateInTimeline', { ...target, rankId: '01' })).rejects.toThrow('not available');
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test.each([3, 0, '', null])('rejects non-string or empty rank identity %s', async rankId => {
    publish();
    await expect(invoke('Communication.highlightSlowRank', { rankId })).rejects.toThrow('rankId must be a non-empty string');
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test('navigates without a chart consumer or prior highlight', async () => {
    publish();
    consumers.splice(0).forEach(dispose => dispose());
    (queryTimelineUnitKernelDetail as jest.Mock).mockResolvedValue({ pid: 12, startTime: 0, rankId: '3' });
    await invoke('Communication.locateInTimeline', target);
    expect(eventBus.emit).not.toHaveBeenCalled();
    expect(queryTimelineUnitKernelDetail).toHaveBeenCalledWith({ name: 'AllReduce', rankId: '3', dbPath: '/data/rank3' });
    expect(connector.send).toHaveBeenCalledWith(expect.objectContaining({
        event: 'switchModule', body: expect.objectContaining({
            switchTo: 'timeline', toModuleEvent: 'locateUnit',
            params: expect.objectContaining({ duration: 2000000, processId: 12, startTime: 0 }),
        }),
    }));
    expect(prepareAnalysisType).not.toHaveBeenCalled();
});

test('prepares Duration from Matrix before locating with the normalized data', async () => {
    const { state } = publish();
    consumers.splice(0).forEach(dispose => dispose());
    showMatrix(state);
    const conditions = { ...state.conditions, iterationId: '2' };
    const chart = { ...state.chart, data: [{ ...state.chart.data[0], dbPath: '/data/normalized-rank3' }] };
    const normalized = { ...state, conditions, chart,
        slowRanksContext: { ...state.slowRanksContext, conditions },
        chartContext: { ...state.chartContext, conditions, result: chart } };
    let complete!: (value: typeof conditions) => void;
    const preparation = new Promise<typeof conditions>(resolve => { complete = resolve; });
    jest.mocked(prepareAnalysisType).mockReturnValueOnce(preparation);
    jest.mocked(queryTimelineUnitKernelDetail).mockResolvedValue({ pid: 12, startTime: 0, rankId: '3' });

    const pending = invoke('Communication.locateInTimeline', target);
    await waitFor(() => expect(prepareAnalysisType).toHaveBeenCalledWith(
        AnalysisType.COMMUNICATION_DURATION_ANALYSIS, expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    expect(connector.send).not.toHaveBeenCalled();
    complete(conditions);
    await preparation;
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    setCommunicationAgentState({ ...normalized, adviceStatus: 'pending', chartStatus: 'pending' });
    updateCommunicationPageState({ analysisType: conditions.type, scope: conditions, selection: null });
    await Promise.resolve();
    expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
    showView(normalized);
    await expect(pending).resolves.toEqual({ ...target, navigated: true });
    expect(queryTimelineUnitKernelDetail).toHaveBeenCalledWith({ name: 'AllReduce', rankId: '3', dbPath: '/data/normalized-rank3' });
    expect(connector.send).toHaveBeenCalledWith(expect.objectContaining({ event: 'switchModule', body: expect.objectContaining({ switchTo: 'timeline' }) }));
    expect(eventBus.emit).not.toHaveBeenCalled();
});

test('publishes the explicit target schema and context requirement', () => {
    expect(definitions.get('Communication.locateInTimeline')).toMatchObject({
        description: expect.stringContaining('No prior highlight is required'),
        inputSchema: { required: ['rankId', 'operatorName'], additionalProperties: false,
            properties: { rankId: { type: 'string', minLength: 1 },
                operatorName: { type: 'string', minLength: 1 } } },
    });
});

test.each<JsonObject>([{}, { rankId: '3' }, { operatorName: 'AllReduce' }, { ...target, rankId: 3 },
    { ...target, rankId: '' }, { ...target, rankId: null },
    { ...target, rankId: -1 }, { ...target, rankId: 1.5 }, { ...target, rankId: Number.MAX_SAFE_INTEGER + 1 },
    { ...target, operatorName: '' }, { ...target, operatorName: ' ' }, { ...target, operatorName: 3 }])(
    'rejects invalid explicit parameters without requests: %j', async args => {
        publish();
        await expect(invoke('Communication.locateInTimeline', args)).rejects.toThrow('rankId must be');
        expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
        expect(connector.send).not.toHaveBeenCalled();
    },
);

test.each(['rank', 'operator', 'chart', 'timeline', 'session-timeline', 'advice', 'provenance', 'cluster', 'compare', 'page'])(
    'rejects unavailable target or context: %s', async change => {
        const { state, session } = publish();
        let args = target;
        if (change === 'rank') args = { ...target, rankId: '99' };
        if (change === 'operator') args = { ...target, operatorName: 'allreduce' };
        if (change === 'chart') state.chart.data = [];
        if (change === 'timeline') state.unitcount = 0;
        if (change === 'session-timeline') session.unitcount = 0;
        if (change === 'advice') state.slowRanks.hasAdvice = false;
        if (change === 'provenance') state.slowRanksContext.result = durationState().slowRanks;
        if (change === 'cluster') session.selectedClusterPath = '/other';
        if (change === 'compare') session.isCompare = true;
        if (change === 'page') updateCommunicationPageState({ analysisType: 'CommunicationMatrix',
            scope: { iterationId: null, baselineIterationId: null, stage: null, pgName: null,
                groupIdHash: null, baselineGroupIdHash: null, operatorName: null }, selection: null });
        await expect(invoke('Communication.locateInTimeline', args)).rejects.toThrow();
        expect(queryTimelineUnitKernelDetail).not.toHaveBeenCalled();
        expect(connector.send).not.toHaveBeenCalled();
    },
);

const addOtherTarget = (state: ReturnType<typeof durationState>) => {
    state.slowRanks.data.push({ ...state.slowRanks.data[0], rankId: '4',
        opList: [{ ...state.slowRanks.data[0].opList[0], name: 'OtherReduce', elapseTime: 4000 }] });
    state.chart.data.push({ ...state.chart.data[0], rankId: '4', dbPath: '/data/rank4' });
};

test('explicit targets ignore latest highlights including during pending details, without cross-target pollution', async () => {
    const { state } = publish();
    addOtherTarget(state);
    await invoke('Communication.highlightSlowRank', { rankId: '4' });
    let complete!: (detail: unknown) => void;
    jest.mocked(queryTimelineUnitKernelDetail).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const first = invoke('Communication.locateInTimeline', target);
    await waitFor(() => expect(queryTimelineUnitKernelDetail).toHaveBeenCalledTimes(1));
    await invoke('Communication.highlightSlowRank', target);
    await invoke('Communication.highlightSlowRank', { rankId: '4' });
    complete({ pid: 12, startTime: 0, rankId: '3' });
    await expect(first).resolves.toEqual({ ...target, navigated: true });
    jest.mocked(queryTimelineUnitKernelDetail).mockResolvedValue({ pid: 13, startTime: 10, rankId: '4' });
    await invoke('Communication.locateInTimeline', { rankId: '4', operatorName: 'OtherReduce' });
    expect(queryTimelineUnitKernelDetail).toHaveBeenNthCalledWith(1, { name: 'AllReduce', rankId: '3', dbPath: '/data/rank3' });
    expect(queryTimelineUnitKernelDetail).toHaveBeenNthCalledWith(2, { name: 'OtherReduce', rankId: '4', dbPath: '/data/rank4' });
    expect(connector.send).toHaveBeenNthCalledWith(2, expect.objectContaining({ body: expect.objectContaining({
        params: expect.objectContaining({ name: 'OtherReduce', rankId: '4', duration: 4000000 }),
    }) }));
});

test.each(['cancel', 'session', 'cluster', 'filter', 'state', 'target', 'chart', 'compare', 'timeline', 'page'])(
    'refuses stale async navigation after %s', async change => {
        const { state, session } = publish();
        let complete!: (detail: unknown) => void;
        jest.mocked(queryTimelineUnitKernelDetail).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
        const abort = new AbortController();
        const pending = Promise.resolve().then(() => handlers.get('Communication.locateInTimeline')?.(target, {
            requestId: 'pending', deadline: Date.now() + 5000, signal: abort.signal,
        }));
        const failure = expect(pending).rejects.toThrow();
        await waitFor(() => expect(queryTimelineUnitKernelDetail).toHaveBeenCalledTimes(1));
        if (change === 'cancel') abort.abort();
        if (change === 'session') setCommunicationAgentSession({ ...session } as Session);
        if (change === 'cluster') session.selectedClusterPath = '/other';
        if (change === 'filter') state.conditions.stage = 'changed';
        if (change === 'state') setCommunicationAgentState({ ...state });
        if (change === 'target') state.slowRanks.data[0].opList[0].elapseTime++;
        if (change === 'chart') state.chart.data[0].dbPath = '/other';
        if (change === 'compare') session.isCompare = true;
        if (change === 'timeline') session.unitcount = 0;
        if (change === 'page') updateCommunicationPageState({ analysisType: 'CommunicationMatrix',
            scope: { iterationId: null, baselineIterationId: null, stage: null, pgName: null,
                groupIdHash: null, baselineGroupIdHash: null, operatorName: null }, selection: null });
        complete({ pid: 12, startTime: 0, rankId: '3' });
        await failure;
        expect(connector.send).not.toHaveBeenCalled();
    },
);

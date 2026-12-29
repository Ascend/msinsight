/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 * http://license.coscl.org.cn/MulanPSL2
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import type { Session } from '../../entity/session';
import parallelismStore, { defaultGenerateConditions } from '../../store/parallelism';
import { getParallelismPerformanceDataCancelable, queryAllConnections, queryParallelismArrangementCancelable, slowRankAdvisor } from '../../utils/RequestUtils';
import Index from '../summary/Index';

jest.mock('../../utils/RequestUtils', () => ({
    queryAllConnections: jest.fn(),
    queryParallelismArrangementCancelable: { invoke: jest.fn() },
    getParallelismPerformanceDataCancelable: { invoke: jest.fn() },
    slowRankAdvisor: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../connection', () => ({ send: jest.fn() }));
jest.mock('../../utils/eventBus', () => ({ useEventBus: jest.fn() }));
jest.mock('react-i18next', () => ({ ...jest.requireActual('react-i18next'), useTranslation: () => ({ t: () => [] }) }));
jest.mock('@insight/lib/components', () => ({
    Layout: 'div',
    CollapsiblePanel: ({ children }: React.PropsWithChildren) => children,
    FormItem: () => null,
    Tooltip: () => null,
}));
jest.mock('@insight/lib/icon', () => ({ HelpIcon: () => null }));
jest.mock('../communicatorContainer/CommunicatorContainer', () => ({ CommunicatorContainer: () => null }));
jest.mock('../summary/BaseInfo', () => () => null);
jest.mock('../summary/Filter', () => ({ Filter: () => null }));
jest.mock('../summary/FlowChart', () => ({}));
jest.mock('../summary/StatisticsTable', () => ({}));
jest.mock('../summary/expert-load-balancing', () => ({ ExpertLoadBalancingBox: () => null }));
jest.mock('../ClusterSelect', () => ({ ClusterSelect: () => null }));
jest.mock('../summary/SlowRankTable', () => ({ SlowRankTable: () => null }));
jest.mock('../summary/PerformanceChart', () => ({ PerformanceChart: ({ advices }: { advices: string[] }) => <div>{advices}</div> }));

function pending(): { promise: Promise<unknown>; finish: (value: unknown) => Promise<void> } {
    let resolve: (value: unknown) => void;
    const promise = new Promise(done => { resolve = done; });
    return { promise, finish: async value => { await act(async () => { resolve(value); }); } };
}

const performanceResult = (index: number): object => ({
    performance: [{ index, indicators: {}, commTimeIndicator: { diff: { [index]: 1 } } }],
    advice: [`advice-${index}`],
});

afterEach(() => {
    jest.clearAllMocks();
    parallelismStore.updateGenerateConditions(defaultGenerateConditions);
});

it.each([true, false])('waits for current TP=2 strategy and ignores stale performance (full first: %s)', async fullFirst => {
    const full = pending();
    const current = pending();
    const stale = pending();
    const latest = pending();
    const arrangement = queryParallelismArrangementCancelable.invoke as jest.Mock;
    const performance = getParallelismPerformanceDataCancelable.invoke as jest.Mock;
    (queryAllConnections as jest.Mock).mockReturnValue(full.promise);
    arrangement.mockReturnValueOnce(current.promise).mockResolvedValue({});
    performance.mockReturnValueOnce(stale.promise).mockReturnValueOnce(latest.promise);
    const session = { isClusterPathInList: true, setRankDyeingData: jest.fn() } as unknown as Session;
    const view = render(<Index session={session} clusterPath="a"/>);
    const select = (): void => parallelismStore.updateGenerateConditions({ tpSize: 2, dpSize: 2, ppSize: 2 });
    act(select);
    expect(arrangement).toHaveBeenCalledWith(expect.objectContaining({ dimension: 'ep-dp-pp', tpSize: 2 }));
    expect(queryAllConnections).toHaveBeenCalledWith(expect.objectContaining({ dimension: 'ep-dp-pp-cp-tp' }));
    if (fullFirst) { await full.finish({ connections: [] }); }
    expect(performance).not.toHaveBeenCalled();
    await current.finish({});
    expect(performance).toHaveBeenCalledTimes(1);
    if (!fullFirst) { await full.finish({ connections: [] }); }
    expect(slowRankAdvisor).not.toHaveBeenCalled();
    view.rerender(<Index session={session} clusterPath="b"/>);
    expect(arrangement).toHaveBeenCalledTimes(1);
    expect(queryAllConnections).toHaveBeenCalledTimes(1);
    await act(async () => { select(); });
    await latest.finish(performanceResult(2));
    await stale.finish(performanceResult(1));
    expect(session.performanceData[0].index).toBe(2);
    expect(session.performanceDataMap.has(2)).toBe(true);
    expect(session.dynamicsIndicatorList[0].key).toBe('2');
    expect(session.setRankDyeingData).toHaveBeenCalledTimes(1);
    expect(screen.getByText('advice-2')).toBeTruthy();
    expect(slowRankAdvisor).toHaveBeenCalledTimes(1);
});

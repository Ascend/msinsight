/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import * as testingLibrary from '@testing-library/react';
import { runInAction } from 'mobx';
import Filter, { AnalysisType } from '../communication/Filter';
import { Session } from '../../entity/session';
import { queryIterations, queryMatrixOperators, queryOperators, queryStages } from '../../utils/RequestUtils';

const { act, fireEvent, render, screen, waitFor } = testingLibrary;

jest.mock('../../utils/RequestUtils', () => ({
    queryIterations: jest.fn(), queryMatrixOperators: jest.fn(), queryOperators: jest.fn(), queryStages: jest.fn(),
}));
jest.mock('@insight/lib/icon', () => ({ HelpIcon: () => null, ResetIcon: () => null }), { virtual: true });

let currentSession: Session;
let changed: jest.Mock;
beforeEach(() => {
    window.matchMedia = jest.fn().mockImplementation(() => ({
        matches: false,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
    currentSession = new Session();
    currentSession.selectedClusterPath = 'cluster';
    currentSession.clusterList = ['cluster', 'other'].map(path => ({ name: path, path, parsed: true, durationParsed: true }));
    changed = jest.fn();
    (queryIterations as jest.Mock).mockResolvedValue({ iterationOrRankId: { compare: ['1', '2'], baseline: ['3', '4'] } });
    (queryStages as unknown as jest.Mock).mockResolvedValue({
        data: [{
            group: '(0, 1)', parallelStrategy: 'dp', groupIdHash: { compare: 'group', baseline: 'base' },
        }],
    });
    (queryMatrixOperators as jest.Mock).mockResolvedValue({ operatorName: ['Total Op Info', 'allReduce'] });
    (queryOperators as jest.Mock).mockResolvedValue({ operatorName: ['Total Op Info'] });
});
const mount = async (): Promise<void> => {
    await act(async () => { render(<Filter session={currentSession} handleFilterChange={changed} />); });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ stage: '(0, 1)' })));
};
const choose = async (id: string, label: string): Promise<void> => {
    fireEvent.mouseDown(document.getElementById(id) as HTMLElement);
    const option = await screen.findByText(label, { selector: '.ant-select-item-option-content' });
    await act(async () => { fireEvent.click(option); });
};
const enterAll = async (): Promise<void> => {
    await choose('communicationGroup-select', 'ALL');
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ aggregateAll: true })));
};

it('allows ALL for a valid P2P-only Step without ordinary groups', async () => {
    (queryStages as unknown as jest.Mock).mockResolvedValue({ data: [] });
    await act(async () => { render(<Filter session={currentSession} handleFilterChange={changed} />); });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ iterationId: '1', stage: '' })));
    await enterAll();
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({
        aggregateAll: true, stage: 'ALL', groupIdHash: '', baselineGroupIdHash: '', operatorName: 'Total Op Info',
    }));
    expect(queryMatrixOperators).not.toHaveBeenCalled();
});

it.each([false, true])('requires the current Step to offer ALL (compare=%s)', async (isCompare) => {
    currentSession.isCompare = isCompare;
    (queryIterations as jest.Mock).mockResolvedValue({ iterationOrRankId: { compare: [], baseline: ['3'] } });
    await mount();
    fireEvent.mouseDown(document.getElementById('communicationGroup-select') as HTMLElement);
    expect(screen.queryByText('ALL', { selector: '.ant-select-item-option-content' })).not.toBeInTheDocument();
});

it('does not offer ALL when comparison has no baseline Step', async () => {
    currentSession.isCompare = true;
    (queryIterations as jest.Mock).mockResolvedValue({ iterationOrRankId: { compare: ['1'], baseline: [] } });
    await mount();
    fireEvent.mouseDown(document.getElementById('communicationGroup-select') as HTMLElement);
    expect(screen.queryByText('ALL', { selector: '.ant-select-item-option-content' })).not.toBeInTheDocument();
});

it('leaves ALL when comparison is enabled without a baseline Step', async () => {
    (queryIterations as jest.Mock).mockResolvedValue({ iterationOrRankId: { compare: ['1'], baseline: [] } });
    await mount();
    await enterAll();
    await act(async () => runInAction(() => { currentSession.isCompare = true; }));
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ aggregateAll: false, baselineIterationId: '' })));
    fireEvent.mouseDown(document.getElementById('communicationGroup-select') as HTMLElement);
    expect(screen.queryByText('ALL', { selector: '.ant-select-item-option-content' })).not.toBeInTheDocument();
});

it('keeps ALL across Steps with only P2P totals in comparison mode', async () => {
    currentSession.isCompare = true;
    (queryStages as unknown as jest.Mock).mockResolvedValue({ data: [] });
    await act(async () => { render(<Filter session={currentSession} handleFilterChange={changed} />); });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ iterationId: '1', baselineIterationId: '3' })));
    await enterAll();
    await choose('step-select', '2');
    await choose('baseline-step-select', '4');
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ iterationId: '2', baselineIterationId: '4', aggregateAll: true })));
});

it('preserves duration analysis when switching to another supported cluster', async () => {
    await mount();
    await act(async () => { fireEvent.click(screen.getByText('Communication Duration Analysis')); });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ type: AnalysisType.COMMUNICATION_DURATION_ANALYSIS })));
    (queryMatrixOperators as jest.Mock).mockClear();
    await act(async () => runInAction(() => { currentSession.selectedClusterPath = 'other'; }));
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({
        clusterPath: 'other', type: AnalysisType.COMMUNICATION_DURATION_ANALYSIS, aggregateAll: false,
    })));
    expect(queryMatrixOperators).not.toHaveBeenCalled();
    expect(queryOperators).toHaveBeenLastCalledWith(expect.objectContaining({ iterationId: '1', stage: '(0, 1)', groupIdHash: 'group' }));
});

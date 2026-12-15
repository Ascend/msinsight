/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import type { ReportAction } from '@insight/lib/AgentReport';
import { CommandError, type CommandDefinition, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import { planReportAction, runReportAction } from './reportNavigation';

const sourceId = '11111111-2222-4333-8888-555555555555';
const scope = {
    iterationId: '1',
    baselineIterationId: null,
    stage: '0',
    pgName: 'group-a',
    groupIdHash: '123',
    baselineGroupIdHash: null,
    operatorName: 'Total Op Info',
};
const snapshot: ReportAction = {
    id: 'block',
    label: 'Block',
    command: 'MemSnapshot.lifecycleGraph.selectBlock',
    args: { blockId: 0 },
    context: { deviceId: '1', sliceIndex: 2 },
};

// Infer the fixture's mock signatures, including mock.calls and mockImplementationOnce.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(action = snapshot, missingCommand?: string) {
    const abort = new AbortController();
    const controls = {
        device: { current: '0' },
        slice: { current: 0 },
        thread: { current: 0 },
        functions: { ready: true, available: true, current: [] as string[] },
    };
    const observation = { app: { reportSourceId: sourceId }, module: { moduleId: action.command.split('.')[0], controls, scope: { ...scope } } };
    let ready = false;
    let selected = false;
    const executeUserCommand = jest.fn(async (name: string, args: JsonObject): Promise<unknown> => {
        if (name === 'observe') return observation;
        if (name.endsWith('.selectDevice')) controls.device.current = String(args.deviceId);
        if (name.endsWith('.selectSlice')) controls.slice.current = Number(args.sliceIndex);
        if (name.endsWith('.selectThread')) controls.thread.current = Number(args.threadId);
        if (name.endsWith('.setFunctionFilter')) controls.functions.current = args.functions as string[];
        if (name.endsWith('.lifecycleGraph.getSummary')) {
            if (!ready) { ready = true; return { ready: false }; }
            return { ready, selectedBlock: selected ? { id: 0 } : null };
        }
        if (name.endsWith('.selectBlock')) selected = true;
        if (name.endsWith('.memoryPool.getSummary')) return { selectedEventId: 0, selectedEvent: { id: 0 } };
        if (name === 'Communication.locateInTimeline') return { navigated: true };
        return { accepted: true };
    });
    const getWorkspaceCommand = jest.fn((name: string): CommandDefinition | undefined => {
        if (name === missingCommand) return undefined;
        return { name, title: name, description: name, inputSchema: {}, uiEffect: 'workspace' };
    });
    const controller = { executeUserCommand, getWorkspaceCommand };
    const plan = planReportAction(action, controller);
    const run = (): ReturnType<typeof runReportAction> => runReportAction(controller, plan, sourceId, abort.signal);
    const commands = (): string[] => executeUserCommand.mock.calls.map(([name]) => name).filter(name => name !== 'observe');
    return { abort, controls, observation, controller, run, commands };
}

test('prepares device and slice, waits for graph readiness, then verifies the selected block', async () => {
    const { run, commands } = setup();
    await expect(run()).resolves.toBe('completed');
    expect(commands()).toEqual([
        'framework.switchModule', 'MemSnapshot.context.selectDevice', 'MemSnapshot.context.selectSlice',
        'MemSnapshot.lifecycleGraph.getSummary', 'MemSnapshot.lifecycleGraph.getSummary',
        'MemSnapshot.lifecycleGraph.selectBlock', 'MemSnapshot.lifecycleGraph.getSummary',
    ]);
});

test('leaves slice resolution to the memory pool and avoids resetting the same device', async () => {
    const { run, commands } = setup({
        ...snapshot, context: { deviceId: '0' }, command: 'MemSnapshot.memoryPool.selectEvent', args: { eventId: 0 },
    });
    await expect(run()).resolves.toBe('completed');
    expect(commands()).toEqual(['framework.switchModule', 'MemSnapshot.memoryPool.selectEvent', 'MemSnapshot.memoryPool.getSummary']);
});

const filter = { ...snapshot, command: 'MemScope.context.setFunctionFilter', context: { deviceId: '0', threadId: 8 }, args: { functions: ['new'] } };

test('waits for new thread functions even when the previous thread still has a registered filter', async () => {
    const { run, controls, commands } = setup(filter);
    controls.functions = { ready: false, available: true, current: ['old'] };
    const pending = run();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(controls.thread.current).toBe(8);
    expect(commands()).not.toContain(filter.command);
    controls.functions = { ready: true, available: true, current: [] };
    await expect(pending).resolves.toBe('completed');
    expect(commands()).toEqual(['framework.switchModule', 'MemScope.context.selectThread', 'MemScope.context.setFunctionFilter']);
    expect(controls.functions.current).toEqual(['new']);
});

test('does not report success if the applied function filter is missing on readback', async () => {
    const { run, controller } = setup(filter);
    const dispatch = controller.executeUserCommand.getMockImplementation();
    controller.executeUserCommand.mockImplementation(async (name, args) =>
        name === filter.command ? { functions: args.functions } : dispatch?.(name, args));
    await expect(run()).resolves.toBe('unconfirmed');
});

test('does not select a slice when the device changes during dynamic registration', async () => {
    const slice = 'MemSnapshot.context.selectSlice';
    const { run, controls, controller, commands } = setup(snapshot, slice);
    const pending = run();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(controls.device.current).toBe('1');
    controls.device.current = 'other';
    controller.getWorkspaceCommand.mockReturnValue({ name: slice, title: slice, description: slice, inputSchema: {}, uiEffect: 'workspace' });
    await expect(pending).rejects.toThrow('reportActionInterrupted');
    expect(commands()).not.toContain(slice);
});

test.each(['highlightSlowRank', 'locateInTimeline'])('routes %s through Communication with the exact rank and operator', async name => {
    const command = 'Communication.' + name;
    const args = { rankId: '07', operatorName: 'AllReduce_3', scope };
    const { run, controller, commands } = setup({ ...snapshot, context: null, command, args });
    await expect(run()).resolves.toBe(name === 'locateInTimeline' ? 'requested' : 'completed');
    expect(commands()).toEqual(['framework.switchModule', command]);
    expect(controller.executeUserCommand.mock.calls.slice(-1)[0][1]).toEqual(args);
});

test.each(['highlightSlowRank', 'locateInTimeline'])('blocks %s for the same operator on another iteration or group', async name => {
    const command = 'Communication.' + name;
    const args = { rankId: '07', operatorName: 'AllReduce_3', scope };
    for (const change of [{ iterationId: '2' }, { stage: '1' }, { groupIdHash: '456' }, { operatorName: 'Other' }]) {
        const { run, observation, commands } = setup({ ...snapshot, context: null, command, args });
        Object.assign(observation.module.scope, change);
        await expect(run()).rejects.toThrow('reportActionScopeChanged');
        expect(commands()).not.toContain(command);
    }
});

test('maps a late scope change reported by the communication module to the same localized warning', async () => {
    const args = { rankId: '07', operatorName: 'AllReduce_3', scope };
    const { run, controller, observation } = setup({ ...snapshot, context: null, command: 'Communication.highlightSlowRank', args });
    controller.executeUserCommand.mockImplementation(async name => {
        if (name === 'observe') return observation;
        if (name === 'framework.switchModule') return {};
        throw new CommandError({ code: 'COMMAND_UNAVAILABLE', details: { reason: 'communication_scope_changed' }, message: 'Changed', retryable: false });
    });
    await expect(run()).rejects.toThrow('reportActionScopeChanged');
});

test('refuses stale sources before navigation', async () => {
    const { run, observation, commands } = setup();
    observation.app.reportSourceId = 'new';
    await expect(run()).rejects.toThrow('reportActionStale');
    expect(commands()).toEqual([]);
});

test('a changed definition invalidates approval before dispatch', async () => {
    const { run, controller, commands } = setup();
    controller.getWorkspaceCommand.mockReturnValueOnce({ name: 'changed', title: 'changed', description: '', inputSchema: {} });
    await expect(run()).rejects.toThrow('reportActionUnavailable');
    expect(commands()).toEqual(['framework.switchModule']);
});

test('aborting a pending module switch prevents the remaining actions', async () => {
    const { run, controller, abort, observation, commands } = setup();
    controller.executeUserCommand.mockResolvedValueOnce(observation).mockImplementationOnce(async () => { abort.abort(); });
    await expect(run()).rejects.toThrow('reportActionInterrupted');
    expect(commands()).toEqual(['framework.switchModule']);
});

test('stops on a device change while the graph is loading', async () => {
    const { run, controls, commands } = setup();
    const pending = run();
    await new Promise(resolve => setTimeout(resolve, 50));
    controls.device.current = 'other';
    await expect(pending).rejects.toThrow('reportActionInterrupted');
    expect(commands()).not.toContain('MemSnapshot.lifecycleGraph.selectBlock');
});

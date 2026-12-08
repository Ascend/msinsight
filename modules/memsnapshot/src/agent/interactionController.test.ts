/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { runInAction } from 'mobx';
import { type CommandHandler, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import { ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import { createSession } from '../application/session';
import { observeMemSnapshotInteractions, registerMemSnapshotInteractionCommands, setMemSnapshotInteractionSession, notifyMemSnapshotInteractionsChanged, registerBottomDrawerController } from './interactionController';

const handlers = new Map<string, CommandHandler>();
let session = createSession();
let stop: () => void;
let stopDrawer: (() => void) | undefined;
const invoke = async (id: string, args: JsonObject): Promise<unknown> => {
    const handler = handlers.get(`MemSnapshot.${id}`);
    if (!handler) {
        throw new Error('Missing command');
    }
    return await handler(args, { requestId: 'test', signal: new AbortController().signal, deadline: Date.now() + 1000 });
};
beforeEach(() => {
    session = createSession();
    setMemSnapshotInteractionSession(session);
    const client = new ModuleAgentCommandClient({ moduleId: 'MemSnapshot', observe: () => ({}) });
    jest.spyOn(client, 'registerCommand').mockImplementation((definition, handler) => {
        handlers.set(definition.name, handler);
        return () => { handlers.delete(definition.name); };
    });
    stop = registerMemSnapshotInteractionCommands(client);
});
afterEach(() => {
    stopDrawer?.();
    stopDrawer = undefined;
    stop();
    setMemSnapshotInteractionSession(undefined);
    jest.restoreAllMocks();
});
test('does not expose controls belonging only to online memory', () => {
    expect([...handlers.keys()]).toEqual(['MemSnapshot.context.getOptions']);
});
test('registers the drawer only while mounted, and table commands only while visible', async () => {
    let open = false;
    let tab: 'sliceDetail' | 'systemView' = 'sliceDetail';
    stopDrawer = registerBottomDrawerController({ observe: () => ({ open, tab }), setOpen: value => { open = value; }, selectTab: value => { tab = value; } });
    expect(handlers.has('MemSnapshot.systemTable.selectView')).toBe(false);
    expect(observeMemSnapshotInteractions().systemTable).toEqual({ available: false, view: null });
    await invoke('bottomDrawer.setOpen', { open: true });
    await invoke('bottomDrawer.selectTab', { tab: 'systemView' });
    expect(handlers.has('MemSnapshot.systemTable.selectView')).toBe(true);
    expect(observeMemSnapshotInteractions().systemTable).toEqual({ available: true, view: session.tableType });
    stopDrawer();
    expect(handlers.has('MemSnapshot.bottomDrawer.setOpen')).toBe(false);
    expect(observeMemSnapshotInteractions().systemTable).toEqual({ available: false, view: null });
});
test('only ready windows can be selected', async () => {
    runInAction(() => {
        session.deviceId = '0';
        session.snapshotSlices = { '0': { eventCount: 200, sliceCount: 2, readySlices: [0], slices: [{ index: 0, startEventId: 0, endEventId: 99, ready: true }, { index: 1, startEventId: 100, endEventId: 199, ready: false }] } };
    });
    notifyMemSnapshotInteractionsChanged();
    await expect(invoke('context.selectSlice', { sliceIndex: 1 })).rejects.toThrow();
    await invoke('context.selectSlice', { sliceIndex: 0 });
    expect(session.selectedSliceIndex).toBe(0);
});
test('bounds returned options without exposing a full list', async () => {
    runInAction(() => { session.deviceIdOpts = Array.from({ length: 120 }, (_, i) => ({ label: String(i), value: String(i) })); });
    const result = await invoke('context.getOptions', { control: 'device', limit: 2 }) as JsonObject;
    expect(result.options).toHaveLength(2);
    expect(result).toMatchObject({ total: 120, truncated: true });
});

test('bounds ready-window options before creating result objects', async () => {
    runInAction(() => {
        session.deviceId = '0';
        session.snapshotSlices = { '0': { eventCount: 120, sliceCount: 120, readySlices: Array.from({ length: 120 }, (_, i) => i), slices: [] } };
    });
    const result = await invoke('context.getOptions', { control: 'slice', limit: 2 });
    expect(result).toEqual({ control: 'slice', total: 120, truncated: true, options: [{ label: '0', value: 0 }, { label: '1', value: 1 }] });
});

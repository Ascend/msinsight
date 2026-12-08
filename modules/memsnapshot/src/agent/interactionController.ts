/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { runInAction } from 'mobx';
import { COMMAND_ERROR_CODES, CommandError, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import { registerDynamicCommands, type DynamicCommandBinding, type ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import type { MemSnapshotSession } from '../application/session';
import type { BottomDrawerController, SystemTableView } from './interactionController.d';

export type { BottomDrawerTab, SystemTableView } from './interactionController.d';
let activeSession: MemSnapshotSession | undefined;
let drawer: BottomDrawerController | undefined;
const listeners = new Set<() => void>();

export const notifyMemSnapshotInteractionsChanged = (): void => {
    listeners.forEach(listener => listener());
};
export const setMemSnapshotInteractionSession = (session: MemSnapshotSession | undefined): void => {
    activeSession = session;
    notifyMemSnapshotInteractionsChanged();
};
export const registerBottomDrawerController = (controller: BottomDrawerController): (() => void) => {
    drawer = controller;
    notifyMemSnapshotInteractionsChanged();
    return () => {
        if (drawer === controller) {
            drawer = undefined;
            notifyMemSnapshotInteractionsChanged();
        }
    };
};
export const observeMemSnapshotInteractions = (): JsonObject => {
    const drawerState = drawer?.observe();
    const tableAvailable = Boolean(activeSession && drawerState?.open && drawerState.tab === 'systemView');
    return {
        bottomDrawer: { available: Boolean(drawer), open: drawerState?.open ?? false, tab: drawerState?.tab ?? null },
        systemTable: { available: tableAvailable, view: tableAvailable ? activeSession?.tableType ?? null : null },
        controls: {
            device: { current: activeSession?.deviceId ?? null, optionCount: activeSession?.deviceIdOpts.length ?? 0 },
            eventType: { current: activeSession?.eventType ?? null, optionCount: activeSession?.typeOpts.length ?? 0 },
            slice: { current: activeSession?.selectedSliceIndex ?? null, optionCount: activeSession?.snapshotSlices[activeSession.deviceId]?.readySlices.length ?? 0 },
        },
    };
};
export const selectSystemTableView = (session: MemSnapshotSession, view: SystemTableView): void => {
    if (session.tableType === view) {
        return;
    }
    runInAction(() => {
        session.tableType = view;
        if (view === 'blocks') {
            session.blocksTableData = [];
            session.blocksTableHeader = [];
            session.blocksCurrentPage = 1;
            session.blocksPageSize = 10;
            session.blocksTotal = 0;
            session.blocksOrder = '';
            session.blocksOrderBy = '';
            session.blocksFilters = {};
            session.blocksRangeFilters = {};
        } else {
            session.eventsTableData = [];
            session.eventsTableHeader = [];
            session.eventsCurrentPage = 1;
            session.eventsPageSize = 10;
            session.eventsTotal = 0;
            session.eventsOrder = '';
            session.eventsOrderBy = '';
            session.eventsFilters = {};
            session.eventsRangeFilters = {};
        }
    });
};
const invalid = (message: string): CommandError => new CommandError({ code: COMMAND_ERROR_CODES.INVALID, message, retryable: false });
const sessionRequired = (): MemSnapshotSession => {
    if (!activeSession) {
        throw new CommandError({ code: COMMAND_ERROR_CODES.UNAVAILABLE, message: 'No active snapshot session.', retryable: true });
    }
    return activeSession;
};
const schema = (properties: JsonObject, required: string[]): JsonObject => ({ type: 'object', properties, required, additionalProperties: false });
const definitions: Record<string, { properties: JsonObject; key: string }> = {
    'bottomDrawer.setOpen': { properties: { open: { type: 'boolean' } }, key: 'open' },
    'bottomDrawer.selectTab': { properties: { tab: { type: 'string', enum: ['sliceDetail', 'systemView'] } }, key: 'tab' },
    'systemTable.selectView': { properties: { view: { type: 'string', enum: ['blocks', 'events'] } }, key: 'view' },
    'context.selectDevice': { properties: { deviceId: { type: 'string' } }, key: 'deviceId' },
    'context.selectEventType': { properties: { eventType: { type: 'string' } }, key: 'eventType' },
    'context.selectSlice': { properties: { sliceIndex: { type: 'integer', minimum: 0 } }, key: 'sliceIndex' },
};
const execute = (id: string, args: JsonObject): JsonObject => {
    const session = sessionRequired();
    switch (id) {
        case 'bottomDrawer.setOpen':
            if (!drawer || typeof args.open !== 'boolean') {
                throw invalid('Drawer is unavailable or open is invalid.');
            }
            drawer.setOpen(args.open);
            break;
        case 'bottomDrawer.selectTab':
            if (!drawer || (args.tab !== 'sliceDetail' && args.tab !== 'systemView')) {
                throw invalid('Drawer is unavailable or tab is invalid.');
            }
            drawer.selectTab(args.tab);
            break;
        case 'systemTable.selectView':
            if (!drawer?.observe().open || drawer.observe().tab !== 'systemView' || (args.view !== 'blocks' && args.view !== 'events')) {
                throw invalid('System table is unavailable or view is invalid.');
            }
            selectSystemTableView(session, args.view);
            break;
        case 'context.selectDevice': {
            const deviceId = args.deviceId;
            if (typeof deviceId !== 'string' || !session.deviceIdOpts.some(option => option.value === deviceId)) {
                throw invalid('Device is unavailable.');
            }
            const types: unknown = session.deviceIds[deviceId];
            if (!Array.isArray(types) || types.length === 0) {
                throw invalid('Device event types are unavailable.');
            }
            runInAction(() => {
                session.deviceId = deviceId;
                session.typeOpts = types.map(value => ({ label: String(value), value: String(value) }));
                session.eventType = String(types[0]);
            });
            break;
        }
        case 'context.selectEventType':
            if (typeof args.eventType !== 'string' || !session.typeOpts.some(option => option.value === args.eventType)) {
                throw invalid('Event type is unavailable.');
            }
            runInAction(() => { session.eventType = args.eventType as string; });
            break;
        case 'context.selectSlice':
            if (typeof args.sliceIndex !== 'number' || !Number.isInteger(args.sliceIndex) || !session.snapshotSlices[session.deviceId]?.readySlices.includes(args.sliceIndex)) {
                throw invalid('Snapshot window is unavailable.');
            }
            runInAction(() => { session.selectedSliceIndex = args.sliceIndex as number; });
            break;
        default:
            throw invalid('Unknown snapshot control.');
    }
    notifyMemSnapshotInteractionsChanged();
    return { ...args };
};
export const registerMemSnapshotInteractionCommands = (client: ModuleAgentCommandClient): (() => void) => {
    const stopOptions = client.registerCommand({
        name: 'MemSnapshot.context.getOptions',
        uiEffect: 'none',
        title: 'Get snapshot control options',
        description: 'Returns at most 100 options for a snapshot device, event type, or ready window.',
        inputSchema: schema({ control: { type: 'string', enum: ['device', 'eventType', 'slice'] }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }, ['control']),
    }, args => {
        const session = sessionRequired();
        const limit = args.limit ?? 50;
        if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw invalid('limit must be an integer from 1 to 100.');
        }
        if (args.control === 'slice') {
            const slices = session.snapshotSlices[session.deviceId]?.readySlices ?? [];
            return { control: args.control, total: slices.length, truncated: slices.length > limit, options: slices.slice(0, limit).map(value => ({ label: String(value), value })) };
        }
        const options = args.control === 'device' ? session.deviceIdOpts : args.control === 'eventType' ? session.typeOpts : undefined;
        if (!options) {
            throw invalid('Unknown context control.');
        }
        return { control: args.control, total: options.length, truncated: options.length > limit, options: options.slice(0, limit).map(option => ({ label: String(option.label), value: option.value })) };
    });
    const stopDynamic = registerDynamicCommands(client, {
        listCommandIds: () => activeSession
            ? [
                ...(drawer ? ['bottomDrawer.setOpen', 'bottomDrawer.selectTab'] : []),
                ...(drawer?.observe().open && drawer.observe().tab === 'systemView' ? ['systemTable.selectView'] : []),
                ...(activeSession.deviceIdOpts.length ? ['context.selectDevice'] : []),
                ...(activeSession.typeOpts.length ? ['context.selectEventType'] : []),
                ...(activeSession.snapshotSlices[activeSession.deviceId]?.readySlices.length ? ['context.selectSlice'] : []),
            ]
            : [],
        subscribeCommandsChanged: listener => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    }, id => ({
        definition: { name: `MemSnapshot.${id}`, uiEffect: 'workspace', title: id, description: `Updates the visible snapshot ${id} control.`, inputSchema: schema(definitions[id].properties, [definitions[id].key]) },
        handler: args => execute(id, args),
    } satisfies DynamicCommandBinding));
    return () => {
        stopDynamic();
        stopOptions();
    };
};

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import { observeTableCommands, registerTableCommands, TableControllerRegistry } from '@insight/lib/AgentTable';
import { ModuleAgentCommandClient } from '@insight/lib/ModuleAgentCommandClient';
import { registerMemSnapshotGraphCommands } from './graphController';
import { observeMemSnapshotInteractions, registerMemSnapshotInteractionCommands } from './interactionController';

const MODULE_ID = 'MemSnapshot';

export const memSnapshotTableControllerRegistry = new TableControllerRegistry();

const moduleAgentCommandClient = new ModuleAgentCommandClient({
    moduleId: MODULE_ID,
    observe: () => ({
        moduleId: MODULE_ID,
        observedAt: Date.now(),
        tables: observeTableCommands(MODULE_ID, memSnapshotTableControllerRegistry),
        ...observeMemSnapshotInteractions(),
    }),
});

registerTableCommands(moduleAgentCommandClient, MODULE_ID, memSnapshotTableControllerRegistry);
registerMemSnapshotGraphCommands(moduleAgentCommandClient);
registerMemSnapshotInteractionCommands(moduleAgentCommandClient);

let stopClient: (() => void) | undefined;

export const startMemSnapshotAgentRuntime = (): void => {
    if (stopClient) return;
    stopClient = moduleAgentCommandClient.start();
};

export const stopMemSnapshotAgentRuntime = (): void => {
    stopClient?.();
    stopClient = undefined;
};

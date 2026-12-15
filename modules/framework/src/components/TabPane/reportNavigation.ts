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
import { matchesCommunicationScope, type ReportAction } from '@insight/lib/AgentReport';
import { CommandError, type CommandDefinition, type JsonObject } from '@insight/lib/FrontendAgentCommand';
import type { FrontendAgentCommandController } from '../../agent/frontendAgentCommandController/FrontendAgentCommandController';

type Controller = Pick<FrontendAgentCommandController, 'executeUserCommand' | 'getWorkspaceCommand'>;
type Control = 'device' | 'eventType' | 'slice' | 'thread';
interface Step {
    command: string;
    args: JsonObject;
    definition?: CommandDefinition;
    control?: Control;
}

export interface ReportPlan {
    moduleId: string;
    steps: Step[];
}

// The caller has already validated the binding. Only the host can insert
// preparation steps, in dependency order. Selecting a device resets event type.
export function planReportAction(action: ReportAction, controller: Controller): ReportPlan {
    const moduleId = action.command.split('.')[0];
    const steps: Step[] = [];
    const append = (command: string, args: JsonObject, control?: Control): void => {
        steps.push({ command, args, control, definition: controller.getWorkspaceCommand(command) });
    };
    const context = action.context;
    if (context) {
        append(moduleId + '.context.selectDevice', { deviceId: context.deviceId }, 'device');
        if (context.eventType !== undefined) append(moduleId + '.context.selectEventType', { eventType: context.eventType }, 'eventType');
        if (context.sliceIndex !== undefined) append(moduleId + '.context.selectSlice', { sliceIndex: context.sliceIndex }, 'slice');
        if (context.threadId !== undefined) append(moduleId + '.context.selectThread', { threadId: context.threadId }, 'thread');
    }
    if (action.command.endsWith('.bottomDrawer.selectTab')) append(moduleId + '.bottomDrawer.setOpen', { open: true });
    append(action.command, action.args);
    return { moduleId, steps };
}

interface Observation {
    app?: { reportSourceId?: string };
    module?: {
        moduleId?: string;
        scope?: unknown;
        controls?: Partial<Record<Control, { current?: unknown }>> & {
            functions?: { ready?: boolean; available?: boolean; current?: string[]; truncated?: boolean };
        };
    };
}

export class ReportNavigationError extends Error {}

export async function runReportAction(
    controller: Controller, plan: ReportPlan, sourceId: string, signal: AbortSignal,
): Promise<'completed' | 'requested' | 'unconfirmed'> {
    const deadline = Date.now() + 30000;
    const check = (): void => {
        if (signal.aborted || Date.now() >= deadline) throw new ReportNavigationError('reportActionInterrupted');
    };
    const execute = async (command: string, args: JsonObject = {}): Promise<unknown> => {
        check();
        try {
            const result = await controller.executeUserCommand(command, args, signal, deadline);
            check();
            return result;
        } catch (error) {
            if (error instanceof CommandError && error.details?.reason === 'communication_scope_changed') {
                throw new ReportNavigationError('reportActionScopeChanged');
            }
            throw error;
        }
    };
    const until = async (predicate: () => Promise<boolean>, timeout: number): Promise<boolean> => {
        const end = Math.min(Date.now() + timeout, deadline);
        do {
            check();
            if (await predicate()) return true;
            await new Promise(resolve => window.setTimeout(resolve, 150));
        } while (Date.now() < end);
        return false;
    };
    const { moduleId, steps } = plan;
    const expected = new Map<Control, unknown>();
    const observe = async (): Promise<NonNullable<Observation['module']>> => {
        const { app, module } = await execute('observe') as Observation;
        if (app?.reportSourceId !== sourceId) throw new ReportNavigationError('reportActionStale');
        if (module?.moduleId !== moduleId || [...expected].some(([key, value]) => module.controls?.[key]?.current !== value)) {
            throw new ReportNavigationError('reportActionInterrupted');
        }
        return module;
    };

    const initial = await execute('observe') as Observation;
    if (initial.app?.reportSourceId !== sourceId) throw new ReportNavigationError('reportActionStale');
    await execute('framework.switchModule', { moduleId });
    for (const step of steps) {
        const { command, args, control, definition } = step;
        const target = control && Object.values(args)[0];
        if (control && (await observe()).controls?.[control]?.current === target) {
            expected.set(control, target);
            continue;
        }
        const filter = command === 'MemScope.context.setFunctionFilter';
        if (filter) {
            const ready = await until(async () => {
                const functions = (await observe()).controls?.functions;
                if (!functions?.ready) return false;
                if (!functions.available) throw new ReportNavigationError('reportActionUnavailable');
                return true;
            }, 12000);
            if (!ready) throw new ReportNavigationError('reportActionFunctionsNotReady');
        }
        if (command.endsWith('.lifecycleGraph.selectBlock')) {
            const ready = await until(async () => {
                const summary = await execute(moduleId + '.lifecycleGraph.getSummary') as JsonObject;
                return summary.ready === true;
            }, 12000);
            if (!ready) throw new ReportNavigationError('reportActionNotReady');
        }
        // Device-dependent controls are registered dynamically when their data arrives.
        if ((!definition || filter) && !await until(async () => Boolean(controller.getWorkspaceCommand(command)), 4000)) {
            throw new ReportNavigationError('reportActionUnavailable');
        }
        // A dynamic command may have registered for a different device while we waited.
        // Only previously confirmed controls are preconditions for this step.
        const before = await observe();
        if (moduleId === 'Communication' && !matchesCommunicationScope(args.scope, before.scope)) {
            throw new ReportNavigationError('reportActionScopeChanged');
        }
        if (filter && !before.controls?.functions?.ready) throw new ReportNavigationError('reportActionFunctionsNotReady');
        const current = controller.getWorkspaceCommand(command);
        if (!current || (definition && JSON.stringify(current) !== JSON.stringify(definition))) {
            throw new ReportNavigationError('reportActionUnavailable');
        }
        const result = await execute(command, args);
        if (control) {
            expected.set(control, target);
            await observe();
        }
        if (filter) {
            const functions = (await observe()).controls?.functions;
            const requested = args.functions as string[];
            const selected = functions?.current;
            if (!functions?.ready || functions.truncated === true || selected?.length !== requested.length) return 'unconfirmed';
            return requested.every(name => selected.includes(name.trim())) ? 'completed' : 'unconfirmed';
        }
        if (command.endsWith('.lifecycleGraph.selectBlock') || command.endsWith('.memoryPool.selectEvent')) {
            const block = 'blockId' in args;
            const selected = await until(async () => {
                const summary = await execute(moduleId + (block ? '.lifecycleGraph.getSummary' : '.memoryPool.getSummary')) as {
                    ready?: boolean; selectedBlock?: { id: number }; selectedEvent?: { id: number }; selectedEventId?: number;
                };
                return block
                    ? summary.ready === true && summary.selectedBlock?.id === args.blockId
                    : summary.selectedEventId === args.eventId && summary.selectedEvent?.id === args.eventId;
            }, 8000);
            await observe();
            return selected ? 'completed' : 'unconfirmed';
        }
        // The communication module sends a locate request to Timeline asynchronously.
        if (command === 'Communication.locateInTimeline') {
            if ((result as { navigated?: boolean })?.navigated !== true) throw new ReportNavigationError('reportActionUnavailable');
            return 'requested';
        }
    }
    return 'completed';
}

/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import {
    COMMAND_ERROR_CODES,
    CommandError,
    FRONTEND_AGENT_EXECUTE_COMMAND,
    type CommandContext,
    type CommandDefinition,
    type CommandHandler,
    type FrontendAgentExecuteCommandMessage,
    type FrontendAgentCommandOutcome,
    type JsonObject,
    type ObservationData,
    type ObservationProvider,
    withAbortSignal,
} from '@insight/lib/FrontendAgentCommand';
import { WorkspaceControlState } from '../WorkspaceControlState';
import { AgentFrameTransport } from './AgentFrameTransport';
import { CommandCatalog, type GlobalCommandEntry } from './CommandCatalog';
import { ModuleFrameTransport } from './ModuleFrameTransport';

interface RunningCommand {
    controller: AbortController;
    cancel?: () => Promise<void> | void;
    workspaceTarget?: string;
    switchingModule?: boolean;
    interruption?: CommandError;
}

const DEBUG_COMMAND_TIMEOUT_MS = 30000;

export class FrontendAgentCommandController {
    readonly workspaceControl = new WorkspaceControlState();
    private readonly catalog = new CommandCatalog();
    private readonly moduleTransports = new Map<string, ModuleFrameTransport>();
    private readonly running = new Map<string, RunningCommand>();
    private agentTransport?: AgentFrameTransport;
    private activeModule = '';
    private manualDeparture?: { from: string; to: string; epoch: number };
    private attributedInputRevision = 0;
    private frameworkObservation?: ObservationProvider;
    private disposed = false;

    registerGlobalCommand(definition: CommandDefinition, handler: CommandHandler): () => void {
        this.ensureActive();
        return this.catalog.registerGlobal(definition, handler);
    }

    setFrameworkObservationProvider(provider: ObservationProvider): () => void {
        this.ensureActive();
        this.frameworkObservation = provider;
        return () => {
            if (this.frameworkObservation === provider) this.frameworkObservation = undefined;
        };
    }

    attachAgentFrame(frame: HTMLIFrameElement): () => void {
        this.ensureActive();
        if (this.agentTransport) {
            this.agentTransport.dispose();
            this.abortRunning(connectionLost('The Agent iframe connection was replaced.'));
        }
        const transport = new AgentFrameTransport({
            frame,
            execute: async message => {
                const outcome = await this.execute(message);
                // Selecting via postMessage does not move keyboard focus across frames.
                if (message.initiator === 'user' && message.command === 'Timeline.selectSlice' &&
                    (outcome.result as JsonObject | null)?.status === 'selected' &&
                    this.activeModule === 'Timeline' && document.activeElement === frame) {
                    this.moduleTransports.get('Timeline')?.focus();
                }
                return outcome;
            },
            cancel: targetRequestId => this.cancel(targetRequestId),
            onReload: () => this.abortRunning(connectionLost('The Agent iframe was reloaded.')),
        });
        this.agentTransport = transport;
        return () => {
            if (this.agentTransport !== transport) return;
            transport.dispose();
            this.agentTransport = undefined;
            this.abortRunning(connectionLost('The Agent iframe was detached.'));
        };
    }

    attachModuleFrame(moduleId: string, frame: HTMLIFrameElement): () => void {
        this.ensureActive();
        this.detachModule(moduleId);
        const transport = new ModuleFrameTransport({
            moduleId,
            frame,
            onCommandsChanged: commands => this.catalog.replaceModule(moduleId, commands),
            onDisconnect: () => this.catalog.removeModule(moduleId),
        });
        this.moduleTransports.set(moduleId, transport);
        return () => {
            if (this.moduleTransports.get(moduleId) !== transport) return;
            this.detachModule(moduleId);
        };
    }

    setActiveModule(moduleId: string): void {
        this.ensureActive();
        if (moduleId !== this.activeModule && this.manualDeparture?.to !== moduleId) this.manualDeparture = undefined;
        this.activeModule = moduleId;
    }

    // Only the workspace tab menu calls this. Agent navigation and automatic tab updates go through setActiveModule.
    userSelectedModule(moduleId: string): void {
        const epoch = this.workspaceControl.getInputEpoch();
        if (epoch === null) return;
        let interrupted = false;
        for (const running of this.running.values()) {
            if (!running.workspaceTarget || running.workspaceTarget === moduleId || running.controller.signal.aborted) continue;
            if (!running.switchingModule && running.workspaceTarget !== this.activeModule) continue;
            // Parallel commands can lose their target together. Attribute this selection only once.
            if (!interrupted) running.interruption = workspaceInterrupted();
            running.controller.abort(running.interruption ?? cancelled());
            void ignoreCancelError(running.cancel);
            interrupted = true;
        }
        if (interrupted) this.attributedInputRevision = this.workspaceControl.getInputRevision();
        if (moduleId !== this.activeModule) {
            this.manualDeparture = interrupted ? undefined : { from: this.activeModule, to: moduleId, epoch };
        }
    }

    // Only the trusted workspace calls this entry point. Report frames never
    // receive an Agent transport, a command catalog or an observation result.
    getWorkspaceCommand(name: string): CommandDefinition | undefined {
        const entry = this.catalog.getVisible(name, name.split('.')[0]);
        return entry?.source === 'module' && entry.definition.uiEffect === 'workspace' ? entry.definition : undefined;
    }

    async executeUserCommand(command: string, args: JsonObject, signal: AbortSignal, deadline: number): Promise<unknown> {
        if (signal.aborted) throw cancelled();
        const requestId = crypto.randomUUID();
        const abort = (): void => { void this.cancel(requestId); };
        signal.addEventListener('abort', abort, { once: true });
        try {
            const response = await this.execute({
                event: FRONTEND_AGENT_EXECUTE_COMMAND, initiator: 'user', command, args, requestId, deadline,
            });
            return response.result;
        } finally {
            signal.removeEventListener('abort', abort);
        }
    }

    /**
     * 重放一条已捕获的前端命令，走与 Agent 请求完全相同的执行路径
     * （目录查找、help/observe 内置命令处理、模块 transport），仅跳过 agent iframe 这一跳。
     * 仅供 window message 调试面板使用，用于定位命令失败的具体环节。
     */
    replayCommandForDebug(command: string, args: JsonObject): Promise<unknown> {
        this.ensureActive();
        return this.execute({
            event: FRONTEND_AGENT_EXECUTE_COMMAND,
            requestId: crypto.randomUUID(),
            command,
            args,
            deadline: Date.now() + DEBUG_COMMAND_TIMEOUT_MS,
        }).then(receipt => receipt.result);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.agentTransport?.dispose();
        this.agentTransport = undefined;
        this.abortRunning(connectionLost('The framework command controller was disposed.'));
        this.workspaceControl.dispose();
        [...this.moduleTransports.keys()].forEach(moduleId => this.detachModule(moduleId));
        this.frameworkObservation = undefined;
    }

    private async execute(message: FrontendAgentExecuteCommandMessage): Promise<FrontendAgentCommandOutcome> {
        this.ensureActive();
        if (typeof message.command !== 'string' || !message.command.trim() ||
            typeof message.requestId !== 'string' || !message.requestId.trim() ||
            !Number.isFinite(message.deadline)) {
            throw invalid('Command request is malformed.');
        }
        const commandName = message.command;
        const args = asJsonObject(message.args);
        if (Date.now() >= message.deadline) throw timeout();
        if (this.running.has(message.requestId)) throw invalid(`Request '${message.requestId}' is already running.`);
        const entry = this.catalog.getVisible(commandName, this.activeModule);
        if (!entry) {
            const departure = this.manualDeparture;
            if (message.initiator === 'agent' && departure?.to === this.activeModule &&
                departure.epoch === this.workspaceControl.getInputEpoch() &&
                this.catalog.getVisible(commandName, departure.from)?.definition.uiEffect === 'workspace') {
                this.manualDeparture = undefined;
                throw workspaceInterrupted();
            }
            throw this.commandUnavailable(commandName);
        }
        if (commandName === 'help') return { result: this.help(args) };
        const controller = new AbortController();
        const running: RunningCommand = { controller };
        const dispatchedAt = Date.now();
        const inputAtDispatch = this.workspaceControl.getInputRevision();
        let finishIndicator: (() => void) | undefined;
        const timeoutId = window.setTimeout(() => {
            const running = this.running.get(message.requestId);
            if (running?.controller !== controller) return;
            controller.abort(timeout());
            void ignoreCancelError(running.cancel);
        }, message.deadline - Date.now());
        try {
            if (commandName === 'observe') {
                validateArgs(args, []);
                const moduleTransport = this.activeModule ? this.moduleTransports.get(this.activeModule) : undefined;
                this.running.set(message.requestId, {
                    controller,
                    cancel: moduleTransport ? () => moduleTransport.cancel(message.requestId) : undefined,
                });
                return { result: await this.observe(moduleTransport, message.requestId, message.deadline, controller.signal) };
            }
            if (entry.source === 'global') {
                const switchTarget = commandName === 'framework.switchModule' && typeof args.moduleId === 'string'
                    ? args.moduleId.trim()
                    : undefined;
                finishIndicator = this.trackDispatch(message, entry.definition, running, switchTarget);
                const result = await this.executeGlobal(entry, args, message, controller.signal);
                return finishIndicator ? { result, workspaceAction: true } : { result };
            }
            // Built-in help/observe are handled above; reaching here means the catalog returned an entry that cannot be dispatched.
            if (entry.source !== 'module') throw this.commandUnavailable(commandName);
            const transport = this.requireModuleTransport(entry.moduleId);
            running.cancel = () => transport.cancel(message.requestId);
            finishIndicator = this.trackDispatch(message, entry.definition, running, entry.moduleId);
            const result = await withAbortSignal(
                transport.execute(entry.definition.name, args, message.requestId, message.deadline),
                controller.signal,
                cancelled,
            );
            if (finishIndicator && this.manualDeparture?.to === entry.moduleId) this.manualDeparture = undefined;
            return finishIndicator ? { result, workspaceAction: true } : { result };
        } catch (error) {
            if (running.interruption) throw running.interruption;
            const inputRevision = this.workspaceControl.getInputRevision(dispatchedAt);
            if (finishIndicator && !controller.signal.aborted && error instanceof CommandError &&
                error.details?.reason === 'workspace_target_changed' &&
                inputRevision > inputAtDispatch && inputRevision > this.attributedInputRevision) {
                this.attributedInputRevision = inputRevision;
                throw workspaceInterrupted();
            }
            throw error;
        } finally {
            window.clearTimeout(timeoutId);
            if (this.running.get(message.requestId)?.controller === controller) this.running.delete(message.requestId);
            finishIndicator?.();
        }
    }

    private trackDispatch(
        message: FrontendAgentExecuteCommandMessage,
        definition: CommandDefinition,
        running: RunningCommand,
        target?: string,
    ): (() => void) | undefined {
        this.running.set(message.requestId, running);
        if (message.initiator === 'agent' && definition.uiEffect === 'workspace') {
            running.workspaceTarget = target;
            running.switchingModule = definition.name === 'framework.switchModule';
            return this.workspaceControl.begin(message.requestId, running.controller.signal);
        }
        return undefined;
    }

    private help(args: JsonObject): JsonObject {
        validateArgs(args, ['command']);
        const commandName = args.command;
        if (commandName !== undefined && (typeof commandName !== 'string' || !commandName.trim())) {
            throw invalid('help.command must be a non-empty string.');
        }
        if (commandName === 'all') {
            return {
                activeModule: this.activeModule || null,
                commands: this.catalog.listRegistered().map(entry => ({
                    ...toJsonObject(entry.definition),
                    source: entry.source,
                    moduleId: entry.source === 'module' ? entry.moduleId : null,
                    requiresModuleSwitch: entry.source === 'module' && entry.moduleId !== this.activeModule,
                })),
            };
        }
        if (typeof commandName === 'string') {
            const entry = this.catalog.getVisible(commandName, this.activeModule);
            if (!entry) {
                const error = this.commandUnavailable(commandName);
                if (error.details?.reason === 'module_not_active') {
                    const targetModule = error.details.targetModule;
                    const target = typeof targetModule === 'string' ? this.catalog.getVisible(commandName, targetModule) : undefined;
                    // 仅为跨页预检补充可信定义，不放宽命令执行范围。
                    if (target?.source === 'module') {
                        throw new CommandError({
                            ...error.toJSON(),
                            details: { ...error.details, commandDefinition: toJsonObject(target.definition) },
                        });
                    }
                    throw error;
                }
                throw unavailableHelpCommand(commandName);
            }
            return { command: toJsonObject(entry.definition) };
        }
        return {
            commands: this.catalog.listVisible(this.activeModule).map(({ name, title, description, approval }) => {
                const summary: JsonObject = { name, title, description };
                if (approval) summary.approval = approval;
                return summary;
            }),
        };
    }

    private async observe(
        moduleTransport: ModuleFrameTransport | undefined,
        requestId: string,
        deadline: number,
        signal: AbortSignal,
    ): Promise<ObservationData> {
        const appPromise = this.frameworkObservation ? this.frameworkObservation(signal) : {};
        const modulePromise = this.observeModule(moduleTransport, requestId, deadline);
        try {
            const [app, module] = await withAbortSignal(Promise.all([appPromise, modulePromise]), signal, cancelled);
            return { collectedAt: Date.now(), app, module };
        } catch (error) {
            if (moduleTransport && !signal.aborted) await ignoreCancelError(() => moduleTransport.cancel(requestId));
            throw error;
        }
    }

    private async observeModule(
        moduleTransport: ModuleFrameTransport | undefined,
        requestId: string,
        deadline: number,
    ): Promise<ObservationData> {
        if (!moduleTransport) return {};
        try {
            return await moduleTransport.observe(requestId, deadline);
        } catch (error) {
            const shape = error instanceof CommandError ? error.toJSON() : connectionLost(String(error)).toJSON();
            return { error: toJsonObject(shape) };
        }
    }

    private async executeGlobal(
        entry: GlobalCommandEntry,
        args: JsonObject,
        message: FrontendAgentExecuteCommandMessage,
        signal: AbortSignal,
    ): Promise<unknown> {
        const context: CommandContext = {
            requestId: message.requestId,
            deadline: message.deadline,
            signal,
        };
        return withAbortSignal(entry.handler(args, context), signal, cancelled);
    }

    private async cancel(targetRequestId: string): Promise<void> {
        const running = this.running.get(targetRequestId);
        if (!running) return;
        running.controller.abort(cancelled());
        await ignoreCancelError(running.cancel);
        if (this.running.get(targetRequestId) === running) this.running.delete(targetRequestId);
    }

    private detachModule(moduleId: string): void {
        this.moduleTransports.get(moduleId)?.dispose();
        this.moduleTransports.delete(moduleId);
        this.catalog.removeModule(moduleId);
    }

    private abortRunning(error: CommandError): void {
        this.manualDeparture = undefined;
        this.running.forEach(({ controller, cancel }) => {
            controller.abort(error);
            void ignoreCancelError(cancel);
        });
        this.running.clear();
    }

    private requireModuleTransport(moduleId: string): ModuleFrameTransport {
        const transport = this.moduleTransports.get(moduleId);
        if (transport) return transport;
        throw connectionLost(`Module '${moduleId}' is not connected to the Agent framework.`);
    }

    private commandUnavailable(commandName: string): CommandError {
        const separator = commandName.indexOf('.');
        if (separator <= 0) return commandNotFound(commandName);

        const targetModule = commandName.slice(0, separator);
        if (targetModule === 'framework') return commandNotFound(commandName, targetModule);
        if (targetModule !== this.activeModule) {
            if (this.catalog.hasModuleCommand(targetModule, commandName)) {
                return inactiveModule(commandName, targetModule, this.activeModule);
            }
            return commandNotFound(commandName);
        }
        if (this.catalog.hasModule(targetModule)) return commandNotFound(commandName, targetModule);
        // An attached active iframe without a catalog entry has not completed command registration.
        if (this.moduleTransports.has(targetModule)) {
            return moduleNotRegistered(commandName, targetModule, this.activeModule);
        }
        return commandNotFound(commandName);
    }

    private ensureActive(): void {
        if (this.disposed) throw connectionLost('The framework command controller has been disposed.');
    }
}

const asJsonObject = (value: unknown): JsonObject => {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Command args must be an object.');
    return value as JsonObject;
};
const toJsonObject = (value: object): JsonObject => value as JsonObject;
const validateArgs = (args: JsonObject, allowed: string[]): void => {
    const unknown = Object.keys(args).find(key => !allowed.includes(key));
    if (unknown) throw invalid(`Unknown command argument '${unknown}'.`);
};
const ignoreCancelError = async (cancel?: () => Promise<void> | void): Promise<void> => {
    await Promise.resolve().then(cancel).catch(() => undefined);
};
const invalid = (message: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.INVALID,
    message,
    retryable: false,
});
const commandNotFound = (name: string, moduleId?: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.NOT_FOUND,
    message: moduleId
        ? `Command '${name}' is not registered by module '${moduleId}'. Use help with empty args to discover the current commands.`
        : `Command '${name}' is not recognized. Use help with empty args to discover the current commands.`,
    retryable: false,
    details: moduleId
        ? { reason: 'command_not_registered', command: name, moduleId }
        : { reason: 'command_not_found', command: name },
});
const inactiveModule = (name: string, targetModule: string, activeModule: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.UNAVAILABLE,
    message: `Command '${name}' belongs to module '${targetModule}', but the active module is '${activeModule || 'none'}'. Open '${targetModule}' and retry.`,
    retryable: true,
    details: {
        reason: 'module_not_active',
        command: name,
        targetModule,
        activeModule: activeModule || null,
    },
});
const moduleNotRegistered = (name: string, moduleId: string, activeModule: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.UNAVAILABLE,
    message: `Command '${name}' cannot run because module '${moduleId}' has not registered any commands with the Agent framework.`,
    retryable: false,
    details: {
        reason: 'module_not_registered',
        command: name,
        moduleId,
        activeModule: activeModule || null,
    },
});
const unavailableHelpCommand = (name: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.UNAVAILABLE,
    message: `Command '${name}' is unavailable. Use help with empty args to discover the current fully qualified command names.`,
    retryable: false,
});
const timeout = (): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.TIMEOUT,
    message: 'The frontend command exceeded its deadline.',
    retryable: true,
});
const cancelled = (): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.CANCELLED,
    message: 'The frontend command was cancelled.',
    retryable: true,
});
const workspaceInterrupted = (): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.WORKSPACE_INTERRUPTED,
    message: 'The workspace target changed after user input. Inspect the current view before continuing.',
    retryable: true,
});
const connectionLost = (message: string): CommandError => new CommandError({
    code: COMMAND_ERROR_CODES.CONNECTION_LOST,
    message,
    retryable: true,
});

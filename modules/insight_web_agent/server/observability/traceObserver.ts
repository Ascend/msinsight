/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { TraceRun, type TraceArchive } from './runTrace.ts';
import type { Phase } from './hostWire.ts';
import { visibleWorkspaceResult } from '../services/workspaceTurnCorrelation.mjs';
import { visibleCitationResult } from '../services/rag/citationCorrelation.mjs';

type Session = {
    messages: unknown[];
    pendingPrompt: boolean;
    replayingHistory?: boolean;
    collectingHistory?: boolean;
    refreshingConfigOnly?: boolean;
};
type Host = { activeAgentName?: string; sessionContexts: Map<string, Session> };
type Store = Pick<TraceArchive, 'save' | 'latestId' | 'get' | 'list'>;
type Preset = ConstructorParameters<typeof TraceRun>[0];
type ToolCall = { toolCallId: string; name?: string; status?: string };
type ToolSource = Record<string, unknown> & {
    kind?: string;
    _meta?: { 'msinsight.dev/tool-trace'?: { input?: unknown; output?: unknown; truncated?: boolean } };
};
type Update = {
    activity?: string;
    used?: number;
    size?: number;
    detail?: Parameters<TraceRun['stepUsage']>[0];
};

function recordTool(run: TraceRun, native: boolean, source: ToolSource, call: ToolCall) {
    const { toolCallId, name, status } = call;
    if (run.trace.capture !== 'content') {
        run.tool(toolCallId, name, status, source.kind);
        return;
    }
    const first = (...keys: string[]) => {
        const key = keys.find(k => Object.hasOwn(source, k));
        return key === undefined ? undefined : source[key];
    };
    const payload = native && source._meta?.['msinsight.dev/tool-trace'];
    const input = payload ? payload.input : first('rawInput', 'raw_input', 'input');
    const output = payload ? payload.output : first('rawOutput', 'raw_output', 'output', 'content', 'message');
    run.tool(toolCallId, name, status, source.kind, input,
        visibleCitationResult(visibleWorkspaceResult(output)), !!payload && payload.truncated === true);
}

// A trace belongs to the original session object and Agent, including during cancellation.
// Keep recorders out of the chat state, its snapshots and the history replay path.
export function createTraceObserver(store: Store, state: Host, capture: boolean) {
    const current = new WeakMap<Session, ReturnType<typeof start>>();
    const owner = () => state.activeAgentName ?? '';

    function start(sid: string, session: Session, preset: Preset,
        prompt: string, images: number, pageContext: boolean) {
        const agent = owner();
        const native = agent === 'msinsight-native';
        const run = new TraceRun(preset, capture, prompt);
        const previous = current.get(session);
        run.context({
            images, pageContext, priorMessages: session.messages.length,
            previousTraceId: previous?.agent === agent ? previous.trace.traceId : store.latestId(agent, sid),
        });
        const turn = {
            agent,
            trace: run.trace,
            request(blocks: { resource?: { uri: string; text: string } }[]) {
                for (const { resource } of blocks) {
                    if (resource?.uri === 'insight-assistant-preset://project') run.injected('assistant_preset', resource.text.length);
                    if (resource?.uri === 'insight-hidden-context://project') run.injected('project_context', resource.text.length);
                }
            },
            update(kind: string, update: Update) {
                if (kind === 'agent_status_update' && update.activity === 'compacting') run.compacting();
                if (kind === 'usage_update' && update.used !== undefined && update.size !== undefined) {
                    run.usage(update.used, update.size);
                }
                if (!native) return;
                if (kind === 'native_context_prepared') run.prepared(update.detail);
                if (kind === 'native_step_usage') run.stepUsage(update.detail);
                if (kind === 'native_compaction_result') run.compactionResult(update.detail);
            },
            usage(tokens: number, budget: number) { run.usage(tokens, budget); },
            tool(source: ToolSource, call: ToolCall) {
                try {
                    recordTool(run, native, source, call);
                } catch {
                    // Deep or malformed tool envelopes must not interrupt chat delivery.
                    run.trace.truncated = true;
                }
            },
            output(blocks: { type: string; text?: string }[]) {
                for (const block of blocks) {
                    if (block?.type === 'text' && typeof block.text === 'string') run.output(block.text);
                }
            },
            finish(status: Exclude<Phase, 'running'> | 'workspace_interference') {
                if (run.trace.phase !== 'running') return;
                run.finish(status === 'workspace_interference' ? 'cancelled' : status);
                if (store.save(agent, sid, run.trace) && current.get(session) === turn) current.delete(session);
            },
        };
        current.set(session, turn);
        return turn;
    }

    function find(session?: Session) {
        const turn = session && current.get(session);
        return turn?.agent === owner() ? turn : undefined;
    }

    // Keep an unavailable archive distinct from an empty list or a missing trace.
    function readArchive<T>(read: () => T): T | null {
        try {
            return read();
        } catch {
            return null;
        }
    }

    return {
        start,
        active(session: Session) {
            if (!session.pendingPrompt || session.replayingHistory || session.collectingHistory || session.refreshingConfigOnly) return;
            return find(session);
        },
        traces(sid: string) {
            const live = find(state.sessionContexts.get(sid))?.trace;
            const rows = readArchive(() => store.list(owner(), sid));
            if (!live) return rows;
            const latest = { traceId: live.traceId, phase: live.phase, startedAt: live.events[0].at };
            return [latest, ...(rows ?? []).filter(row => row.traceId !== live.traceId)];
        },
        trace(sid: string, id: string) {
            const live = find(state.sessionContexts.get(sid))?.trace;
            return live && live.traceId === id ? live : readArchive(() => store.get(owner(), sid, id));
        },
    };
}

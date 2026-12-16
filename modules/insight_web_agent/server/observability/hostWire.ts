// Generated wire-only snapshot from insighteval/packages/run-trace/contract.ts; see sync-host-wire.ts.
/** Wire contract shared by the ACP Host, the product panel and InsightEval. */
export const TRACE_SCHEMA = 'msinsight.agent-run.v2';
export const TRACE_LIMIT = 512;
export const TEXT_BUDGET = 512 * 1024; // UTF-16 code units across the run; comfortably below the Eval import limit.
export const phases = ['running', 'completed', 'failed', 'cancelled'] as const;
export type Phase = typeof phases[number];
export const toolGroups = ['skill', 'insight', 'snapshot', 'retrieval', 'read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'think', 'switch_mode', 'agent', 'plan', 'report', 'custom'] as const;
export type ToolGroup = typeof toolGroups[number];
export type PreparedContext = {
    attempt: number; step: number; user: number; assistant: number; tool: number; system: number;
    inputTokens?: number; outputTokens?: number;
    summarizedMessages: number; projectedMessages: number; toolChoice: 'auto' | 'none';
};
export type CompactionResult = { outcome: 'committed' | 'failed' | 'cancelled'; coveredMessages: number };
export type EventBody =
    | { kind: 'prompt.accepted'; preset: 'none' | 'memory-tuning-assistant' | 'slow-card-analysis-assistant'; text?: string }
    | { kind: 'acp.tool'; call: number; tool: string; group: ToolGroup; status: 'in_progress' | 'completed' | 'failed'; input?: string; output?: string }
    | { kind: 'assistant.output'; text?: string }
    // history is read-only compatibility with earlier v2 archives; new turns link by ID.
    | { kind: 'context.session'; priorMessages: number; previousTraceId?: string; pageContext: boolean; images: number; history?: string }
    | { kind: 'context.usage'; tokens: number; budget: number }
    | { kind: 'context.compacting' }
    | ({ kind: 'context.prepared' } & PreparedContext)
    | ({ kind: 'context.compaction_result' } & CompactionResult)
    | { kind: 'context.injected'; resource: 'assistant_preset' | 'project_context'; chars: number }
    | { kind: 'prompt.ended'; status: Exclude<Phase, 'running'> };
export type RunEvent = EventBody & { seq: number; at: number };
export interface RunTrace {
    schema: typeof TRACE_SCHEMA;
    capture: 'metadata' | 'content';
    traceId: string;
    phase: Phase;
    truncated: boolean;
    events: RunEvent[];
}
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const exact = (v: object, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const oneOf = (v: unknown, values: readonly string[]) => typeof v === 'string' && values.includes(v);
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
export function isPreparedContext(value: unknown): value is PreparedContext {
    const p = obj(value);
    const counts = ['attempt','step','user','assistant','tool','system','summarizedMessages','projectedMessages'];
    for (const key of ['inputTokens', 'outputTokens']) if (key in p) counts.push(key);
    return exact(p, [...counts,'toolChoice']) && counts.every(k => count(p[k])) && Number(p.attempt) > 0 && Number(p.step) > 0 &&
        Number(p.projectedMessages) === Number(p.user) + Number(p.assistant) + Number(p.tool) + Number(p.system) &&
        oneOf(p.toolChoice, ['auto','none']);
}
export function isCompactionResult(value: unknown): value is CompactionResult {
    const p = obj(value);
    return exact(p, ['outcome','coveredMessages']) && count(p.coveredMessages) && oneOf(p.outcome, ['committed','failed','cancelled']);
}
export function isRunTrace(value: unknown): value is RunTrace {
    const t = obj(value);
    if (t.schema !== TRACE_SCHEMA || !exact(t, ['schema', 'traceId', 'phase', 'truncated', 'events', 'capture']) ||
        !oneOf(t.capture, ['metadata','content']) || !uuid(t.traceId) ||
        !oneOf(t.phase, phases) || typeof t.truncated !== 'boolean' || !Array.isArray(t.events) ||
        !t.events.length || t.events.length > TRACE_LIMIT) return false;
    const n = t.events.length;
    let remaining = TEXT_BUDGET;
    return t.events.every((raw, i) => {
        const e = obj(raw);
        const keys = ['seq', 'at', 'kind'];
        const content = (...fields: string[]) => fields.every(k => {
            if (!(k in e)) return true;
            if (t.capture !== 'content' || typeof e[k] !== 'string') return false;
            keys.push(k);
            remaining -= (e[k] as string).length;
            return remaining >= 0;
        });
        if (e.seq !== i + 1 || typeof e.at !== 'number' || !Number.isSafeInteger(e.at) || e.at < 0 ||
            e.at > 8640000000000000 || (i === 0) !== (e.kind === 'prompt.accepted') ||
            (i === n - 1 && t.phase !== 'running') !== (e.kind === 'prompt.ended')) return false;
        switch (e.kind) {
            case 'prompt.accepted': return content('text') && exact(e, [...keys, 'preset']) && oneOf(e.preset, ['none', 'memory-tuning-assistant', 'slow-card-analysis-assistant']);
            case 'acp.tool': return content('input', 'output') && exact(e, [...keys, 'call', 'tool', 'status', 'group']) && Number.isInteger(e.call) &&
                Number(e.call) >= 1 && Number(e.call) <= TRACE_LIMIT && typeof e.tool === 'string' && e.tool.length > 0 && e.tool.length <= 160 && oneOf(e.group, toolGroups) && oneOf(e.status, ['in_progress', 'completed', 'failed']);
            case 'assistant.output': return content('text') && exact(e, keys);
            case 'context.session': return content('history') && exact(e, [...keys, 'priorMessages', 'pageContext', 'images', ...('previousTraceId' in e ? ['previousTraceId'] : [])]) &&
                (!('previousTraceId' in e) || uuid(e.previousTraceId)) && count(e.priorMessages) && count(e.images) && typeof e.pageContext === 'boolean';
            case 'context.usage': return exact(e, [...keys, 'tokens', 'budget']) && count(e.tokens) && count(e.budget) && Number(e.budget) > 0;
            case 'context.compacting': return exact(e, keys);
            case 'context.injected': return exact(e, [...keys,'resource','chars']) && oneOf(e.resource, ['assistant_preset','project_context']) && count(e.chars);
            case 'context.prepared':
            case 'context.compaction_result': {
                const { kind, seq, at, ...payload } = e;
                return kind === 'context.prepared' ? isPreparedContext(payload) : isCompactionResult(payload);
            }
            case 'prompt.ended': return exact(e, [...keys, 'status']) && e.status === t.phase;
            default: return false;
        }
    });
}

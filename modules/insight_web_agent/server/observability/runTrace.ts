import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TRACE_SCHEMA, TRACE_LIMIT, TEXT_BUDGET, toolGroups, isRunTrace, isPreparedContext, isCompactionResult } from './hostWire.ts';
import type { EventBody, Phase, RunTrace, ToolGroup } from './hostWire.ts';
import { toolBody } from './toolPayload.ts';

const sessionKey = (owner: string, session: string) => createHash('sha256').update(JSON.stringify([owner, session])).digest('hex');

const aliases: Record<string, ToolGroup> = {
    skill: 'skill', msinsight: 'insight', pt_snap: 'snapshot', rag_retrieve: 'retrieval', publish_report: 'report',
    bash: 'execute', shell: 'execute', terminal: 'execute', write: 'edit', apply_patch: 'edit', multiedit: 'edit',
    glob: 'search', grep: 'search', websearch: 'search', webfetch: 'fetch', list: 'read',
    task: 'agent', todowrite: 'plan', todoread: 'plan',
};
function groupOf(name: string, acpKind?: string): ToolGroup {
    const key = name.toLowerCase().split(/[\s:(]/, 1)[0].split(/__|\./).pop() ?? '';
    const byName = Object.hasOwn(aliases, key) ? aliases[key] : toolGroups.find(g => g === key);
    return byName ?? toolGroups.find(g => g === acpKind) ?? 'custom';
}
type Context = { priorMessages: number; previousTraceId?: string; pageContext: boolean; images: number };
export class TraceRun {
    readonly trace: RunTrace;
    private calls = new Map<string, { call: number; tool: string; group: ToolGroup; status: string }>();
    private remaining = TEXT_BUDGET;
    constructor(preset: Extract<EventBody, { kind: 'prompt.accepted' }>['preset'], captureContent = false, text = '') {
        this.trace = { schema: TRACE_SCHEMA, capture: captureContent ? 'content' : 'metadata', traceId: randomUUID(), phase: 'running', truncated: false, events: [] };
        this.add({ kind: 'prompt.accepted', preset, ...(captureContent && { text: this.take(text) }) });
    }
    private take(text: string) {
        if (text.length > this.remaining) this.trace.truncated = true;
        const part = text.slice(0, this.remaining);
        this.remaining -= part.length;
        return part;
    }
    context({ priorMessages, previousTraceId, pageContext, images }: Context) {
        if (this.room()) this.add({ kind: 'context.session', priorMessages, pageContext, images,
            ...(previousTraceId && { previousTraceId }) });
    }
    usage(tokens: number, budget: number) {
        if (Number.isSafeInteger(tokens) && tokens >= 0 && Number.isSafeInteger(budget) && budget > 0 && this.room())
            this.add({ kind: 'context.usage', tokens, budget });
    }
    compacting() {
        if (this.trace.events.at(-1)?.kind !== 'context.compacting' && this.room()) this.add({ kind: 'context.compacting' });
    }
    prepared(payload: unknown) {
        if (isPreparedContext(payload) && this.room()) this.add({ kind: 'context.prepared', ...payload });
    }
    stepUsage(payload: { attempt?: number; step?: number; inputTokens?: number; outputTokens?: number } | undefined) {
        if (!payload || this.trace.phase !== 'running') return;
        const row = this.trace.events.findLast(event => event.kind === 'context.prepared' &&
            event.attempt === payload.attempt && event.step === payload.step);
        if (row?.kind !== 'context.prepared') return;
        for (const key of ['inputTokens', 'outputTokens'] as const) {
            const value = payload[key];
            if (value !== undefined && Number.isSafeInteger(value) && value >= 0) row[key] = value;
        }
    }
    compactionResult(payload: unknown) {
        if (isCompactionResult(payload) && this.room()) this.add({ kind: 'context.compaction_result', ...payload });
    }
    injected(resource: 'assistant_preset' | 'project_context', chars: number) {
        if (this.room()) this.add({ kind: 'context.injected', resource, chars });
    }
    private add(body: EventBody) {
        this.trace.events.push({ seq: this.trace.events.length + 1, at: Date.now(), ...body });
    }
    private room() {
        if (this.trace.phase !== 'running') return false;
        if (this.trace.events.length < TRACE_LIMIT - 1) return true;
        this.trace.truncated = true;
        return false;
    }
    output(text: string) {
        if (!text || this.trace.phase !== 'running') return;
        const last = this.trace.events.at(-1);
        if (last?.kind === 'assistant.output') {
            if (this.trace.capture === 'content') last.text = (last.text ?? '') + this.take(text);
        } else if (this.room()) this.add({ kind: 'assistant.output', ...(this.trace.capture === 'content' && { text: this.take(text) }) });
    }
    tool(id: string, name: string | undefined, status: string | undefined, kind?: string, rawInput?: unknown, rawOutput?: unknown, sourceTruncated = false) {
        if (this.trace.phase !== 'running' || !id || id.length > 512) return;
        const prev = this.calls.get(id);
        const group = groupOf(name ?? prev?.tool ?? '', toolGroups.find(g => g === kind) ?? prev?.group);
        const detail = this.trace.capture === 'content';
        const tool = (name && (detail || /^[\w.:-]{1,160}$/.test(name)) ? name.slice(0,160) : prev?.tool) || group;
        const next = status === 'completed' || status === 'failed' ? status : 'in_progress';
        if ((prev?.tool === tool && prev.group === group && prev.status === next &&
            (!detail || rawInput === undefined && rawOutput === undefined)) || !this.room()) return;
        const call = prev?.call ?? this.calls.size + 1;
        this.calls.set(id, { call, tool, group, status: next });
        if (detail && sourceTruncated) this.trace.truncated = true;
        const input = detail ? toolBody(rawInput) : undefined, output = detail ? toolBody(rawOutput) : undefined;
        this.add({ kind: 'acp.tool', call, tool, group, status: next,
            ...(input !== undefined && { input: this.take(input) }), ...(output !== undefined && { output: this.take(output) }) });
    }
    finish(status: Exclude<Phase, 'running'>) {
        if (this.trace.phase !== 'running') return;
        this.trace.phase = status;
        this.add({ kind: 'prompt.ended', status });
        this.calls.clear();
    }
}

/** Completed rows survive Host restarts. Storage failures must never fail an Agent prompt. */
export class TraceArchive {
    private path: string;
    private db?: DatabaseSync;
    constructor(path: string) { this.path = path; }
    static forHost(rootDir: string) {
        return new TraceArchive(join(rootDir, 'agent-traces.sqlite'));
    }
    private open() {
        if (!this.db) {
            const db = new DatabaseSync(this.path);
            try {
                db.exec(`CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, session TEXT NOT NULL, doc TEXT NOT NULL);
                         CREATE INDEX IF NOT EXISTS runs_session ON runs(session);`);
            } catch (err) { db.close(); throw err; }
            this.db = db;
        }
        return this.db;
    }
    save(owner: string, session: string, trace: RunTrace) {
        try {
            const db = this.open();
            const key = sessionKey(owner, session);
            db.prepare('INSERT OR IGNORE INTO runs VALUES(?,?,?)').run(trace.traceId, key, JSON.stringify(trace));
            db.prepare('DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs WHERE session=? ORDER BY rowid DESC LIMIT -1 OFFSET 16)').run(key);
            db.prepare('DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs ORDER BY rowid DESC LIMIT -1 OFFSET 2048)').run();
            return true;
        } catch {
            console.warn('Agent trace archive write unavailable');
            return false;
        }
    }
    list(owner: string, session: string) {
        return this.open().prepare(`SELECT id AS traceId, json_extract(doc,'$.phase') AS phase,
            json_extract(doc,'$.events[0].at') AS startedAt FROM runs WHERE session=? AND json_extract(doc,'$.schema')=? ORDER BY rowid DESC LIMIT 16`)
            .all(sessionKey(owner, session), TRACE_SCHEMA);
    }
    latestId(owner: string, session: string) {
        try {
            return this.open().prepare(`SELECT id FROM runs WHERE session=? AND json_extract(doc,'$.schema')=?
                ORDER BY rowid DESC LIMIT 1`).get(sessionKey(owner, session), TRACE_SCHEMA)?.id as string | undefined;
        } catch { return undefined; } // An unavailable archive must not block a new prompt.
    }
    get(owner: string, session: string, id: string) {
        const row = this.open().prepare('SELECT doc FROM runs WHERE session=? AND id=?').get(sessionKey(owner, session), id);
        if (!row) return undefined;
        const doc: unknown = JSON.parse(String(row.doc));
        return isRunTrace(doc) ? doc : undefined;
    }
    remove(owner: string, session: string) {
        this.open().prepare('DELETE FROM runs WHERE session=?').run(sessionKey(owner, session));
    }
    close() { this.db?.close(); this.db = undefined; }
}

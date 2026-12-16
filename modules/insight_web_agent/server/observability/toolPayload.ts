import { TEXT_BUDGET } from './hostWire.ts';

// Also used by the Native child, before sending a trace-only payload over stdio.
export function toolBody(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value, (key, v) => {
            if (/^(authorization|cookie|set-cookie|password|token|access[_-]?token|api[_-]?key|secret|refresh[_-]?token)$/i.test(key)) return '[redacted]';
            if (v && typeof v === 'object' && ('blob' in v || (['image','audio'].includes(v.type) && 'data' in v))) return '[binary omitted]';
            return v;
        });
    } catch { return '[payload not serializable]'; }
}

export function nativeToolPayload(raw: { input?: unknown; output?: unknown }) {
    const input = toolBody(raw.input), output = toolBody(raw.output);
    const remaining = Math.max(0, TEXT_BUDGET - (input?.length ?? 0));
    return {
        input: input?.slice(0, TEXT_BUDGET),
        output: output?.slice(0, remaining),
        truncated: (input?.length ?? 0) + (output?.length ?? 0) > TEXT_BUDGET,
    };
}

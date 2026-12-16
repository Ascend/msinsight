import React, { lazy, Suspense } from 'react';
import { isRunTrace } from './contract';
import type { RunTrace } from './contract';

const Viewer = lazy(async () => {
    const { TraceExplorer, projectRun } = await import('./TraceExplorer');
    return { default: ({ trace }: { trace: RunTrace }) => <TraceExplorer view={projectRun(trace)} /> };
});

export type PanelTrace = RunTrace;
export const enabled = true;
export const accepts = isRunTrace;
export function previousTurnId(trace: RunTrace): string | undefined {
    const context = trace.events.find(e => e.kind === 'context.session');
    return context?.kind === 'context.session' ? context.previousTraceId : undefined;
}
export function RunView({ trace }: { trace: unknown }) {
    return isRunTrace(trace) ? <Suspense fallback={<p role="status">正在加载轨迹视图…</p>}>
        <Viewer key={trace.traceId} trace={trace} />
    </Suspense> : null;
}

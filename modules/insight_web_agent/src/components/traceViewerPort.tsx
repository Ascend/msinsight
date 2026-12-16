// The production build replaces the whole session panel, including its polling client.
export function useSessionTrace() {
    return { showingTrace: false, toggleTrace: undefined, closeTrace: undefined };
}
export function SessionRuns(): null { return null; }
export const enabled = false;
export interface PanelTrace { traceId: string; phase: string }
export function accepts(_value: unknown): _value is PanelTrace { return false; }
export function previousTurnId(_trace: PanelTrace): string | undefined { return undefined; }
export function RunView(_props: { trace: PanelTrace }): JSX.Element | null { return null; }

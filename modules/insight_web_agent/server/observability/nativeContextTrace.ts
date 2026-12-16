/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { CompactionResult, PreparedContext } from './hostWire.ts';

type Usage = Pick<PreparedContext, 'inputTokens' | 'outputTokens'>;
type Notifier = {
    sendContextTrace(session: string, kind: string, detail: PreparedContext | CompactionResult | Usage): void;
};

// Trace IDs follow model requests, independently of the retry budget and token estimates.
export function createNativeContextTrace(notifier: Notifier, session: string) {
    let attempts = 0;
    const send = (kind: string, detail: PreparedContext | CompactionResult | Usage) => {
        try {
            notifier.sendContextTrace(session, kind, detail);
        } catch {
            // A diagnostic write must not turn a committed checkpoint into a failed compaction.
            console.warn('Native context trace unavailable');
        }
    };
    return {
        compaction(outcome: CompactionResult['outcome'], coveredMessages: number) {
            send('native_compaction_result', { outcome, coveredMessages });
        },
        beginAttempt() {
            const attempt = ++attempts;
            let step: number | undefined;
            return {
                prepared(index: number, messages: { role: string }[], summarizedMessages: number, finalStep: boolean) {
                    const roles = { user: 0, assistant: 0, tool: 0, system: 0 };
                    for (const { role } of messages) {
                        if (role === 'user' || role === 'assistant' || role === 'tool' || role === 'system') roles[role]++;
                    }
                    step = index + 1;
                    send('native_context_prepared', {
                        attempt, step, ...roles, projectedMessages: messages.length, summarizedMessages,
                        toolChoice: finalStep ? 'none' : 'auto',
                    });
                },
                finished(usage?: Usage) {
                    if (step === undefined) return;
                    send('native_step_usage', { attempt, step, inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens });
                    step = undefined;
                },
            };
        },
    };
}

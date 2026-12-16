/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPreparedContext, isRunTrace, TEXT_BUDGET, TRACE_LIMIT, TRACE_SCHEMA } from './contract.ts';

const accepted = { seq: 1, at: 0, kind: 'prompt.accepted', preset: 'none' };
const ended = { seq: 2, at: 1, kind: 'prompt.ended', status: 'completed' };
const trace = {
    schema: TRACE_SCHEMA, traceId: '12345678-1234-1234-1234-123456789012',
    capture: 'metadata', phase: 'completed', truncated: false, events: [accepted, ended],
};
const tool = { seq: 2, at: 1, kind: 'acp.tool', call: TRACE_LIMIT, tool: 'read', group: 'read', status: 'completed' };
const withTool = (fields: object) => [accepted, { ...tool, ...fields }, { ...ended, seq: 3 }];

test('a completed trace keeps its endpoints and contiguous sequence even when truncated', () => {
    assert.ok(isRunTrace(trace));
    assert.ok(isRunTrace({ ...trace, phase: 'running', events: [accepted] }));
    assert.ok(isRunTrace({ ...trace, truncated: true, events: withTool({}) }));
    for (const [reason, changes] of Object.entries({
        empty: { events: [] },
        missingStart: { events: [{ ...tool, seq: 1 }, ended] },
        missingEnd: { events: [accepted, tool] },
        skippedSequence: { events: [accepted, { ...ended, seq: 3 }] },
        wrongPhase: { phase: 'cancelled' },
        runningWithEnd: { phase: 'running' },
        metadataText: { events: [{ ...accepted, text: '' }, ended] },
        metadataInput: { events: withTool({ input: 'a' }) },
        callZero: { events: withTool({ call: 0 }) },
        callOverflow: { events: withTool({ call: TRACE_LIMIT + 1 }) },
    })) {
        assert.equal(isRunTrace({ ...trace, truncated: true, ...changes }), false, reason);
    }
});

test('the text limit is inclusive and counts UTF-16 units across fields and events', () => {
    const content = (text: string) => ({ ...trace, capture: 'content', truncated: true,
        events: [{ ...accepted, text }, { ...tool, input: 'a', output: 'b' }, { ...ended, seq: 3 }] });
    const text = '😀'.repeat(TEXT_BUDGET / 2 - 1);
    assert.ok(isRunTrace(content(text)));
    assert.equal(isRunTrace(content(text + 'x')), false);
});

test('prepared context counts must match the projected messages', () => {
    const prepared = { attempt: 1, step: 1, user: 2, assistant: 3, tool: 4, system: 1,
        projectedMessages: 10, summarizedMessages: 2, toolChoice: 'auto', inputTokens: 0 };
    assert.ok(isPreparedContext(prepared));
    for (const changes of [{ projectedMessages: 9 }, { step: 0 }, { attempt: 0 }, { inputTokens: -1 }]) {
        assert.equal(isPreparedContext({ ...prepared, ...changes }), false);
    }
});

/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { buildSelection, captureBatch, MAX_SELECTION_BYTES, selectionBytes, SelectionError, selectionErrorI18nKey, selectionTitle, selectionToken } from './selection';
import { parseBaselineMessage } from './channel';
import i18n from 'i18next';
import { moduleLabel, viewLabel } from './viewLabel';
import type { UiSelection } from './types';

test('localized view names use the current language and never expose unknown keys', () => {
    const language = i18n.language;
    try {
        i18n.language = 'zhCN';
        expect(viewLabel('timeline.slice')).toBe('时间线切片');
        expect(viewLabel('ui.term')).toBe('界面术语');
        i18n.language = 'enUS';
        expect(viewLabel('ui.term')).toBe('UI term');
        expect(viewLabel('timeline.systemView.summary')).toBe('System summary');
        expect(viewLabel('unknown.view')).toBe('Selection');
    } finally {
        i18n.language = language;
    }
});

test('page labels cover all term sources without introducing extra view keys', () => {
    const language = i18n.language;
    const keys = ['timeline', 'operator', 'memory', 'communication', 'summary', 'statistic', 'memscope', 'memsnapshot',
        'details', 'source', 'cacheframe', 'numa', 'rl', 'onchip'];
    try {
        i18n.language = 'zhCN';
        expect(keys.map(moduleLabel)).toEqual(['时间线', '算子分析', '内存分析', '通信分析', '集群概览', '统计分析', '内存洞察', '内存快照',
            '算子详情', '源码分析', '缓存分析', 'NUMA 分析', '强化学习', '片上内存']);
        expect(viewLabel('memory')).toBe('选区');
        i18n.language = 'enUS';
        expect(keys.map(moduleLabel)).toEqual(['Timeline', 'Operator Analysis', 'Memory Analysis', 'Communication Analysis',
            'Cluster Overview', 'Statistical Analysis', 'Memory Insights', 'Memory Snapshot', 'Operator Details', 'Source Code Analysis',
            'Cache Analysis', 'NUMA Analysis', 'Reinforcement Learning', 'On-Chip Memory']);
        expect(moduleLabel('unknown')).toBe('');
        expect(moduleLabel('constructor')).toBe('');
    } finally {
        i18n.language = language;
    }
});

function item(): UiSelection {
    return {
        id: 'sel',
        module: 'timeline',
        viewKey: 'timeline.slice',
        title: '/group/op',
        evidenceState: 'live',
        source: { dataFormat: 'db', parseState: 'ready', targets: [{ projectKey: 'p', generation: 1, role: 'primary' }] },
        scope: { mode: 'explicit' },
    };
}

test('error details select localized reasons without changing the legacy error message', () => {
    const error = new SelectionError('invalid', 'parsingNotReady');
    expect(error.message).toBe('invalid');
    expect(selectionErrorI18nKey(error)).toBe('lib:selection.reasons.parsingNotReady');
    expect(selectionErrorI18nKey(new SelectionError('changed'))).toBe('lib:selection.changed');
    expect(selectionErrorI18nKey(new Error('unknown'))).toBe('lib:selection.invalid');
});

test('exact UTF-8 limit, locator limits and batch limits are inclusive', () => {
    const exact = { ...item(), note: '中' };
    exact.note += 'x'.repeat(MAX_SELECTION_BYTES - selectionBytes(exact));
    expect(selectionBytes(buildSelection(exact))).toBe(MAX_SELECTION_BYTES);
    expect(() => buildSelection({ ...exact, note: exact.note + '中' })).toThrow(
        expect.objectContaining({ reason: 'tooLarge', detail: 'payloadTooLarge' }),
    );
    const ids = Array.from({ length: 201 }, (_, i) => ({ rowid: String(i) }));
    const pairs = ids.map(row => ({ ...row, pid: 'Ascend Hardware' }));
    for (const [locators, limit] of [[ids, 200], [pairs, 50]] as const) {
        expect(buildSelection({ ...item(), locators: locators.slice(0, limit) }).locators).toHaveLength(limit);
        expect(() => buildSelection({ ...item(), locators: locators.slice(0, limit + 1) })).toThrow('tooLarge');
    }
    const items = ids.slice(0, 13).map(row => ({ ...item(), id: row.rowid }));
    expect(captureBatch(items.slice(0, 12))).toHaveLength(12);
    expect(() => captureBatch(items)).toThrow('tooMany');
});

test('DB IDs stay exact, logical IDs are opaque, PC bounds are uint64 and labels distinguish paths', () => {
    const input = item();
    input.locators = [{ rowid: '9223372036854775807', pid: 'PLATFORM_METRICS', tid: 'HBM 0 read/Bandwidth' }];
    input.scope.addressRanges = [{ low: '12', high: '0xffffffffffffffff' }];
    expect(buildSelection(input).locators).toEqual(input.locators);
    expect(selectionToken(input)).toBe('# /group/op');
    expect(selectionTitle('Rank /workspace/trace_view.json')).not.toContain('trace_view');
    for (const rowid of ['9223372036854775808', '1e3', 42]) {
        expect(() => buildSelection({ ...input, locators: [{ rowid }] })).toThrow('invalid');
    }
    input.scope.addressRanges = [{ low: '0x20', high: '31' }];
    expect(() => buildSelection(input)).toThrow('invalid');
});

test('source trimming retains every selected line without mutating the original', () => {
    const selectedText = {
        text: '前'.repeat(12000) + '\nkeep\nalso keep\n' + '后'.repeat(12000),
        startLine: 7,
        selectedStartLine: 8,
        selectedEndLine: 9,
        endLine: 10,
    };
    const input = { ...item(), evidence: { selectedText } };
    expect(buildSelection(input).evidence?.selectedText).toMatchObject({
        text: 'keep\nalso keep\n', startLine: 8, endLine: 9, contextTrimmed: true,
    });
    expect(selectedText.startLine).toBe(7);
    selectedText.selectedStartLine = 7;
    expect(() => buildSelection(input)).toThrow('tooLarge');
});

test('lane, thread and target limits reject rather than truncating the evidence', () => {
    const threads = Array.from({ length: 64 }, (_, i) => ({ pid: 'HW', tid: String(i) }));
    const lane = { laneKey: 'device', threads };
    const capture = (lanes: NonNullable<UiSelection['evidence']>['lanes']): UiSelection =>
        buildSelection({ ...item(), evidence: { lanes } });
    expect(capture([lane]).evidence?.lanes?.[0].threads).toHaveLength(64);
    expect(() => capture([{ ...lane, threads: [...threads, threads[0]] }])).toThrow(expect.objectContaining({ detail: 'tooManyThreads' }));
    expect(() => capture(Array(65).fill({ laneKey: 'lane' }))).toThrow(expect.objectContaining({ detail: 'tooManyLanes' }));
    expect(() => capture(Array(64).fill(lane))).toThrow('tooLarge');
    expect(() => capture([{ ...lane, targetIndex: 1 }])).toThrow('invalid');
    const clock = 'relative' as 'host';
    expect(() => capture([{ ...lane, clock }])).toThrow('invalid');
    expect(() => capture([{ ...lane, threads: [{ ...threads[0], clock }] }])).toThrow('invalid');
});

test('baseline parsing rejects ambiguous cards and ignores other origins', () => {
    const data = { event: 'baseline/add', body: { baseLine: [{ result: true, dbPath: 'x', rankId: '0' }] } };
    const event = { source: window, origin: 'https://host.test', data };
    const card = { dbPath: 'x', rankInfo: { rankId: '0', deviceId: '1' } };
    expect(parseBaselineMessage(event, [card], window, event.origin)?.deviceId).toBe('1');
    expect(parseBaselineMessage(event, [card, card], window, event.origin)).toBeNull();
    expect(parseBaselineMessage(event, [], window, 'https://other.test')).toBeUndefined();
});

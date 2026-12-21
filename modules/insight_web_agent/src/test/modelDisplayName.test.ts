/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { modelDisplayOptions } from '../modelDisplayName';

test.each([
    ['CodeasierRouterOpenAIChat/deepseek-v4.1-flash-1017', 'CodeasierRouterOpenAIChat / dsv4.1-flash-1017', 'dsv4.1-flash-1017'],
    ['gateway/id', '华为云（生产）/East / org/team/model:latest@20261201#high', 'org/team/model:latest@20261201#high'],
    ['gateway/id', 'https://example.com/v1 / GPT-5 (High)', 'GPT-5 (High)'],
    ['A.*[x]/id', 'A.*[x] / GPT / High', 'GPT / High'],
    ['az/GPT-5', 'Azure / East / GPT-5', 'GPT-5'],
    ['az/id', 'A / B / C / D', 'A / B / C / D'],
    ['az/id', 'Qwen/Qwen3', 'Qwen/Qwen3'],
    ['az/org/model', ' ', 'org/model'],
    ['az/id', 'az / ', 'az /'],
    ['plain', '', 'plain'],
])('formats %s with label %s', (value, name, expected) => {
    const option = { value, name };
    expect(modelDisplayOptions([option], 'OpenCode')[0]).toMatchObject({ value, name: expected, title: name.trim() || value });
    expect(option).toEqual({ value, name });
});

test('uses consistent provider evidence regardless of order and rejects conflicting aliases', () => {
    const target = { value: 'az/id', name: 'Azure / East / GPT / High' };
    const known = { value: 'az/m', name: 'Azure / East / m' };
    expect(modelDisplayOptions([target, known], 'opencode')[0].name).toBe('GPT / High');
    expect(modelDisplayOptions([target, known, { value: 'az/n', name: 'Other / n' }], 'opencode')[0].name).toBe(target.name);
});

test('distinguishes providers with identical labels and only adds details for same-group duplicates', () => {
    const options = ['a/m', 'b/m'].map(value => ({ value, name: 'Router / Model' }));
    const items = modelDisplayOptions([...options, { value: 'a/n', name: 'Router / Model' }], 'OpenCode');
    expect(items.map(item => item.group?.label)).toEqual(['Router (a)', 'Router (b)', 'Router (a)']);
    expect(items.map(item => item.detail)).toEqual(['a/m', undefined, 'a/n']);
    expect(modelDisplayOptions(options, 'Codex')).toBe(options);
});

test('keeps provider ids stable for special display names and leaves unknown ids ungrouped', () => {
    const items = modelDisplayOptions([
        { value: 'az/m', name: 'Azure / East / m' },
        { value: 'az/org/id', name: 'Azure / East / GPT / High' },
        { value: 'plain', name: 'Custom' },
    ], 'OpenCode');
    expect(items[1]).toMatchObject({ group: { id: 'az', label: 'Azure / East' }, name: 'GPT / High' });
    expect(items[2].group).toBeUndefined();
});

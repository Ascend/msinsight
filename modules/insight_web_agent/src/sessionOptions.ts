/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { ConfigOption, ConfigOptionValue } from './types';

// Use the same effort names in every locale; only the picker heading is translated.
const effortNames = new Map([
    ['default', 'Default'],
    ['none', 'None'],
    ['minimal', 'Minimal'],
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
    ['xhigh', 'Xhigh'],
    ['max', 'Max'],
]);

export const effortLabel = (value: string, name: string): string => effortNames.get(value.toLowerCase()) ?? (name || value);

export const flattenConfigValues = (options: ConfigOptionValue[]): ConfigOptionValue[] => options.flatMap((option) => {
    if (Array.isArray(option.options)) return flattenConfigValues(option.options);
    return option.value ? [option] : [];
});

export const getModelConfig = (options: ConfigOption[]): ConfigOption | undefined =>
    options.find(option => option.category === 'model') ?? options.find(option => option.id.toLowerCase().includes('model'));

export const getModeConfig = (options: ConfigOption[]): ConfigOption | undefined =>
    options.find(option => option.category === 'mode') ?? options.find(option => option.id.toLowerCase() === 'mode');

export const getEffortConfig = (options: ConfigOption[]): ConfigOption | undefined => {
    const selects = options.filter(option => option.type === 'select' && Array.isArray(option.options));
    return selects.find(option => option.category === 'thought_level') ??
        selects.find(option => !option.category && /^(reasoning_)?effort$/i.test(option.id));
};

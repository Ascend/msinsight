/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { ConfigOptionValue } from './types';

const separator = ' / ';
export type ModelOption = ConfigOptionValue & { title?: string; detail?: string; group?: { id: string; label: string } };

const parseOption = ({ name, value }: ConfigOptionValue): { title: string; providerId: string; provider: string; fallback: string } => {
    const slash = value.indexOf('/');
    const providerId = slash > 0 && slash < value.length - 1 ? value.slice(0, slash) : '';
    const modelId = providerId ? value.slice(slash + 1) : value;
    const title = name?.trim() || value;
    const first = title.indexOf(separator);
    let provider = '';
    if (providerId && title.startsWith(providerId + separator)) {
        provider = providerId;
    } else if (first > 0 && first === title.lastIndexOf(separator)) {
        provider = title.slice(0, first);
    } else if (providerId && title.endsWith(separator + modelId)) {
        provider = title.slice(0, -separator.length - modelId.length);
    }
    return { title, providerId, provider, fallback: name?.trim() || modelId };
};

export const modelDisplayOptions = (options: ConfigOptionValue[], agentName?: string): ModelOption[] => {
    if (agentName?.trim().toLowerCase() !== 'opencode') return options;

    // Only reuse a provider display name when the catalog agrees on its boundary.
    const providers = new Map<string, string>();
    const parsed = options.map(parseOption);
    for (const { providerId, provider } of parsed) {
        if (!providerId || !provider) continue;
        const known = providers.get(providerId);
        providers.set(providerId, known === undefined || known === provider ? provider : '');
    }

    const providerLabels = new Map<string, string>();
    const repeatedLabels = new Set<string>();
    for (const { providerId } of parsed) {
        if (!providerId || providerLabels.has(providerId)) continue;
        const alias = providers.get(providerId) ?? '';
        const label = alias.length > 0 ? alias : providerId;
        providerLabels.set(providerId, label);
    }
    const seen = new Set<string>();
    for (const label of providerLabels.values()) {
        if (seen.has(label)) repeatedLabels.add(label);
        seen.add(label);
    }

    // Scope duplicate model labels to their provider, even when search filters out a sibling.
    const counts = new Map<string, Map<string, number>>();
    const labels = parsed.map(({ title, providerId, provider, fallback }) => {
        const prefix = provider || providers.get(providerId);
        const matched = prefix !== undefined && prefix !== '' && title.startsWith(prefix + separator);
        const name = matched ? title.slice(prefix.length + separator.length).trim() || fallback : fallback;
        const names = counts.get(providerId) ?? new Map<string, number>();
        names.set(name, (names.get(name) ?? 0) + 1);
        counts.set(providerId, names);
        const label = providerLabels.get(providerId);
        const group = label ? { id: providerId, label: repeatedLabels.has(label) ? `${label} (${providerId})` : label } : undefined;
        return { name, title, group, names };
    });
    return options.map((option, index) => {
        const { name, title, group, names } = labels[index];
        return {
            ...option,
            name,
            title,
            group,
            detail: names.get(name) === 1 ? undefined : option.value,
        };
    });
};

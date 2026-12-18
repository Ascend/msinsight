/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { ActionItem } from './types';

export function validateAction(
    candidate: Pick<ActionItem, 'command' | 'args'> & Partial<Pick<ActionItem, 'label' | 'labelEn' | 'targetRank'>>,
    read: (command: string, args: Record<string, unknown>) => Promise<unknown>,
    expectedSource?: string | null,
    slowCard?: boolean,
): Promise<{ valid: true; action: Omit<ActionItem, 'actionId'>; sourceId?: string | null } | { valid: false; code: string; path: string; message: string }>;

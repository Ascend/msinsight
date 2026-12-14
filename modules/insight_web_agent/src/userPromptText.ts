/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { MessageContentBlock } from './types';

// ACP replay may split a single word across blocks with different IDs.
export const getUserPromptText = (content: MessageContentBlock[]): string =>
    content.map((block) => block.type === 'text' ? block.text : '').join('');

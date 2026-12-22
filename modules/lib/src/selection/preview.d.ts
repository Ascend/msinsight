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
import type { UiSelection } from './types';

export interface SelectionPreview {
    sourceModule?: string;
    timeRange?: { startNs: string; endNs: string };
    depthRange?: { startDepth: number; endDepth: number };
    previewText?: string;
    previewRows?: string[];
    scopeMode?: UiSelection['scope']['mode'];
}

export function selectionCount(item: UiSelection): number;
export function inlinePreview(item: UiSelection): SelectionPreview;
export function redactSelectionPaths(text: string): string;

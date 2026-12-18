/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import type { JsonObject } from '../FrontendAgentCommand';

export interface ReportAction {
    id: string;
    label: string;
    labelEn?: string;
    command: string;
    args: JsonObject;
    context?: { deviceId: string; sliceIndex?: number; eventType?: string; threadId?: number } | null;
}

export interface ReportBinding {
    sourceId: string;
    actions: ReportAction[];
}

export const REPORT_COMMANDS: string[];
export const COMMUNICATION_SCOPE_SCHEMA: JsonObject;
export function matchesCommunicationScope(expected: unknown, current: unknown): boolean;
export function isReportBinding(value: unknown, limit?: number): value is ReportBinding;

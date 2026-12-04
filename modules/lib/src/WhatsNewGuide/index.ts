/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
export const WHATS_NEW_GUIDE_CHANNEL = 'insight:whats-new-guide';
export type AssistantGuideControl = 'settings' | 'new-chat' | 'history';

export interface GuideRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface GuideRequest {
    event: 'locate';
    requestId: number;
    control: AssistantGuideControl;
}

interface GuideResponse {
    event: 'position';
    requestId: number;
    rect: GuideRect | null;
}

const isRequestId = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const isCoordinate = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function parseGuideRequest(value: unknown): GuideRequest | undefined {
    if (!value || typeof value !== 'object' || !('event' in value) || value.event !== 'locate' ||
        !('requestId' in value) || !isRequestId(value.requestId) || !('control' in value)) return undefined;
    const { requestId, control } = value;
    if (control !== 'settings' && control !== 'new-chat' && control !== 'history') return undefined;
    return { event: 'locate', requestId, control };
}

export function parseGuideResponse(value: unknown): GuideResponse | undefined {
    if (!value || typeof value !== 'object' || !('event' in value) || value.event !== 'position' ||
        !('requestId' in value) || !isRequestId(value.requestId) || !('rect' in value)) return undefined;
    const { requestId, rect } = value;
    if (rect === null) return { event: 'position', requestId, rect };
    if (!rect || typeof rect !== 'object' || !('x' in rect) || !isCoordinate(rect.x) ||
        !('y' in rect) || !isCoordinate(rect.y) || !('width' in rect) || !isCoordinate(rect.width) || rect.width === 0 ||
        !('height' in rect) || !isCoordinate(rect.height) || rect.height === 0) return undefined;
    return { event: 'position', requestId, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
}

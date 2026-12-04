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
import { parseGuideRequest, WHATS_NEW_GUIDE_CHANNEL, type AssistantGuideControl } from '@insight/lib/WhatsNewGuide';
import { connectWorkspaceInputChild } from '@insight/lib/WorkspaceInput';
import {
    getWindowMessageRouter, isWindowMessageChannel, matchesWindowMessageOrigin, parentWindowMessageOrigin, withWindowMessageChannel,
} from '@insight/lib/WindowMessageRouter';

export function registerWhatsNewGuideAnchors(findButton: (control: AssistantGuideControl) => HTMLButtonElement | null): () => void {
    if (window.parent === window) return () => {};
    const origin = parentWindowMessageOrigin();
    const unsubscribe = getWindowMessageRouter().subscribe((event) => {
        if (event.source !== window.parent || !matchesWindowMessageOrigin(event.origin, origin)) return;
        const request = parseGuideRequest(event.data);
        if (!request) return;
        const bounds = findButton(request.control)?.getBoundingClientRect();
        const rect = bounds && bounds.width > 0 && bounds.height > 0 && bounds.left >= 0 && bounds.top >= 0 &&
            bounds.right <= window.innerWidth && bounds.bottom <= window.innerHeight
            ? { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height }
            : null;
        window.parent.postMessage(withWindowMessageChannel(WHATS_NEW_GUIDE_CHANNEL, {
            event: 'position', requestId: request.requestId, rect,
        }), origin);
    }, isWindowMessageChannel(WHATS_NEW_GUIDE_CHANNEL));
    const input = connectWorkspaceInputChild();
    return () => {
        input.dispose();
        unsubscribe();
    };
}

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
import { parseGuideResponse, WHATS_NEW_GUIDE_CHANNEL, type AssistantGuideControl } from '@insight/lib/WhatsNewGuide';
import {
    frameWindowMessageOrigin, getWindowMessageRouter, isWindowMessageChannel, matchesWindowMessageOrigin, withWindowMessageChannel,
} from '@insight/lib/WindowMessageRouter';

let nextRequestId = 0;
const anchorRefreshMs = 200;
const anchorResponseTimeoutMs = 1000;
export type GuideAnchor = Pick<DOMRectReadOnly, 'left' | 'bottom' | 'width'>;

export function observeAssistantGuideAnchor(
    frame: HTMLIFrameElement, control: AssistantGuideControl, onPosition: (position?: GuideAnchor) => void,
): () => void {
    const origin = frameWindowMessageOrigin(frame.src);
    let pending: { id: number; sentAt: number } | undefined;
    const request = (): void => {
        const bounds = frame.getBoundingClientRect();
        if (!bounds.width || !bounds.height) {
            pending = undefined;
            onPosition();
            return;
        }
        const now = Date.now();
        if (pending && now - pending.sentAt < anchorResponseTimeoutMs) return;
        if (pending) onPosition();
        const requestId = ++nextRequestId;
        pending = { id: requestId, sentAt: now };
        frame.contentWindow?.postMessage(withWindowMessageChannel(WHATS_NEW_GUIDE_CHANNEL, {
            event: 'locate', requestId, control,
        }), origin);
    };
    const unsubscribe = getWindowMessageRouter().subscribe((event) => {
        if (event.source !== frame.contentWindow || !matchesWindowMessageOrigin(event.origin, origin)) return;
        const response = parseGuideResponse(event.data);
        if (!response || response.requestId !== pending?.id) return;
        const { rect } = response;
        if (rect && (rect.x + rect.width > frame.clientWidth || rect.y + rect.height > frame.clientHeight)) return;
        pending = undefined;
        if (!rect) {
            onPosition();
            return;
        }
        const bounds = frame.getBoundingClientRect();
        if (!bounds.width || !bounds.height || !frame.offsetWidth || !frame.offsetHeight) {
            onPosition();
            return;
        }
        // The child reports viewport coordinates; the tooltip is fixed to the host viewport.
        const scaleX = bounds.width / frame.offsetWidth;
        const scaleY = bounds.height / frame.offsetHeight;
        onPosition({
            left: bounds.left + (frame.clientLeft + rect.x) * scaleX,
            bottom: bounds.top + (frame.clientTop + rect.y + rect.height) * scaleY,
            width: rect.width * scaleX,
        });
    }, isWindowMessageChannel(WHATS_NEW_GUIDE_CHANNEL));
    const onLoad = (): void => { pending = undefined; onPosition(); request(); };
    frame.addEventListener('load', onLoad);
    // The toolbar may mount after the iframe loads and move independently while the guide is open.
    const timer = window.setInterval(request, anchorRefreshMs);
    request();
    return () => {
        window.clearInterval(timer);
        frame.removeEventListener('load', onLoad);
        unsubscribe();
    };
}

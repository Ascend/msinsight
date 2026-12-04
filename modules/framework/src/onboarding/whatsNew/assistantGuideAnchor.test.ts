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
import { WHATS_NEW_GUIDE_CHANNEL } from '@insight/lib/WhatsNewGuide';
import { observeAssistantGuideAnchor } from './assistantGuideAnchor';

it('locates the requested control in the host viewport and ignores unrelated or stale replies', () => {
    jest.useFakeTimers();
    const frame = document.createElement('iframe');
    frame.src = 'https://assistant.example/';
    document.body.append(frame);
    const child = frame.contentWindow;
    if (!child) throw new Error('Missing iframe window');
    const post = jest.spyOn(child, 'postMessage').mockImplementation(() => {});
    const position = jest.fn();
    Object.defineProperties(frame, {
        clientWidth: { value: 400 },
        clientHeight: { value: 600 },
        offsetWidth: { value: 400 },
        offsetHeight: { value: 600 },
        getBoundingClientRect: { value: () => ({ left: 500, top: 80, width: 400, height: 600 }) },
    });
    const stop = observeAssistantGuideAnchor(frame, 'settings', position);
    const send = (id: number, origin: string, rect: unknown): void => {
        window.dispatchEvent(new MessageEvent('message', {
            source: child, origin, data: { channel: WHATS_NEW_GUIDE_CHANNEL, event: 'position', requestId: id, rect },
        }));
    };
    try {
        const [first] = post.mock.calls[0];
        const origin = 'https://assistant.example';
        expect(first).toMatchObject({ channel: WHATS_NEW_GUIDE_CHANNEL, event: 'locate', control: 'settings' });
        expect(post).toHaveBeenCalledWith(first, origin);
        const rect = { x: 330, y: 12, width: 24, height: 24 };
        send(first.requestId, 'https://other.example', rect);
        send(first.requestId, origin, { ...rect, x: 399 });
        expect(position).not.toHaveBeenCalled();
        position.mockClear();
        send(first.requestId, origin, rect);
        expect(position).toHaveBeenCalledWith({ left: 830, bottom: 116, width: 24 });
        position.mockClear();
        jest.advanceTimersByTime(200);
        const [second] = post.mock.calls[1];
        jest.advanceTimersByTime(400);
        expect(post).toHaveBeenCalledTimes(2);
        send(first.requestId, origin, null);
        expect(position).not.toHaveBeenCalled();
        send(second.requestId, origin, null);
        expect(position).toHaveBeenCalledWith();
        stop();
        jest.advanceTimersByTime(400);
        expect(post).toHaveBeenCalledTimes(2);
    } finally {
        stop();
        frame.remove();
        jest.useRealTimers();
    }
});

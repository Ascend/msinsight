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
import { attachWorkspaceInputFrame, connectWorkspaceInputChild, observeWorkspaceInputFrame } from '@insight/lib/WorkspaceInput';

it('keeps guide observation separate from Agent control and rejects stale or foreign input', () => {
    const frame = document.createElement('iframe');
    frame.src = 'https://module.example/';
    document.body.append(frame);
    const child = frame.contentWindow;
    if (!child) throw new Error('Missing module window');
    const post = jest.spyOn(child, 'postMessage').mockImplementation(() => {});
    const recordInput = jest.fn();
    const activity = jest.fn();
    const detach = attachWorkspaceInputFrame(frame, {
        subscribe: () => () => {},
        getInputEpoch: () => 7,
        recordInput,
    });
    const control = post.mock.calls[0][0];
    const stop = observeWorkspaceInputFrame(frame, activity);
    const observation = post.mock.calls[1][0];
    const send = (data: object, origin = 'https://module.example', source: Window = child): void => {
        window.dispatchEvent(new MessageEvent('message', {
            source, origin, data: { channel: 'workspaceInput', occurredAt: 100, kind: 'pointer', ...data },
        }));
    };
    try {
        expect(control).toMatchObject({ event: 'listen', epoch: 7 });
        expect(observation).toMatchObject({ event: 'observe' });
        expect(observation.binding).not.toBe(control.binding);
        send({ event: 'activity', binding: observation.binding }, 'https://other.example');
        send({ event: 'activity', binding: observation.binding }, 'https://module.example', window);
        send({ event: 'activity', binding: observation.binding, kind: 'unknown' });
        send({ event: 'activity', binding: observation.binding, occurredAt: NaN });
        expect(activity).not.toHaveBeenCalled();
        send({ event: 'activity', binding: observation.binding });
        expect(activity).toHaveBeenCalledTimes(1);
        expect(recordInput).not.toHaveBeenCalled();
        send({ event: 'input', binding: control.binding, epoch: 7 });
        expect(recordInput).toHaveBeenCalledWith(7, 100);

        frame.dispatchEvent(new Event('load'));
        send({ event: 'activity', binding: observation.binding });
        expect(activity).toHaveBeenCalledTimes(1);
        const renewed = post.mock.calls.filter(([message]) => message.event === 'observe').at(-1)?.[0];
        send({ event: 'activity', binding: renewed.binding });
        expect(activity).toHaveBeenCalledTimes(2);

        stop();
        stop();
        expect(post.mock.calls.filter(([message]) => message.event === 'unobserve')).toHaveLength(2);
        expect(post.mock.calls.filter(([message]) => message.event === 'detach')).toHaveLength(0);
        send({ event: 'activity', binding: renewed.binding });
        expect(activity).toHaveBeenCalledTimes(2);
        const renewedControl = post.mock.calls.filter(([message]) => message.event === 'listen').at(-1)?.[0];
        send({ event: 'input', binding: renewedControl.binding, epoch: 7 });
        expect(recordInput).toHaveBeenCalledTimes(2);
    } finally {
        stop();
        detach();
        post.mockRestore();
        frame.remove();
    }
});

it('releases child input capture after ready, frame load and observer disposal', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const peer = frame.contentWindow;
    if (!peer) throw new Error('Missing module window');
    const parent = jest.spyOn(window, 'parent', 'get').mockReturnValue(peer);
    // Deliver the two ends' messages synchronously while using the real child capture and router.
    const post = jest.spyOn(peer, 'postMessage').mockImplementation(data => {
        window.dispatchEvent(new MessageEvent('message', { data, source: peer, origin: window.location.origin }));
    });
    const add = jest.spyOn(document, 'addEventListener');
    const remove = jest.spyOn(document, 'removeEventListener');
    const stop = observeWorkspaceInputFrame(frame, jest.fn());
    const child = connectWorkspaceInputChild();
    try {
        expect(add.mock.calls.filter(([event]) => event === 'pointerdown')).toHaveLength(1);
        frame.dispatchEvent(new Event('load'));
        stop();
        const captures = add.mock.calls.filter(([event]) => event === 'pointerdown');
        const released = remove.mock.calls.filter(([event]) => event === 'pointerdown');
        expect(released).toEqual(captures.map(([event, listener]) => [event, listener, true]));
    } finally {
        stop();
        child.dispose();
        remove.mockRestore();
        add.mockRestore();
        post.mockRestore();
        parent.mockRestore();
        frame.remove();
    }
});

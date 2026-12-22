/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { render } from '@testing-library/react';
import { ACP_MESSAGE_CHANNEL } from '@insight/lib/FrontendAgentCommand';
import type { Session } from '../../entity/session';
import { WebAgentSessionPanel } from './WebAgentSessionPanel';

jest.mock('@insight/lib', () => ({ Resizer: () => null }));
jest.mock('../../moduleConfig', () => ({ ACP_SESSION_SRC: './plugins/InsightWebAgent/index.html' }));
jest.mock('../../centralServer/websocket/defs', () => ({ ACP_STATUS: 'ready' }));
jest.mock('@/agent/frontendAgentCommandController', () => ({
    frontendAgentCommandController: { attachAgentFrame: jest.fn(), setFrameworkObservationProvider: jest.fn() },
}));

const mountPanel = (attachBot = jest.fn()): HTMLIFrameElement => {
    const session = { activeDataSource: { projectName: '', projectPath: [] }, dataSources: [] } as unknown as Session;
    const view = render(<WebAgentSessionPanel selectionHub={{ attachBot }} activeModule="Timeline" availableModules={[]} moduleFrameMinWidth={0}
        onRequestClose={jest.fn()} onOpenReport={jest.fn()} reportSourceId={null} session={session} show tabBodyRef={React.createRef()} />);
    return view.getByTitle('ACP Session') as HTMLIFrameElement;
};

test('a browser host leaves citation links to normal browser navigation', () => {
    expect(new URL(mountPanel().src).searchParams.has('hostOpensLinks')).toBe(false);
});

test('only the Agent frame can open pinned source documents through desktop IPC', () => {
    const postMessage = jest.fn();
    const original = window.ipc;
    window.ipc = { postMessage };
    try {
        const attachBot = jest.fn();
        const frame = mountPanel(attachBot);
        expect(attachBot).toHaveBeenCalledWith(frame);
        expect(new URL(frame.src).searchParams.get('hostOpensLinks')).toBe('true');
        const reply = jest.fn();
        const port = { postMessage: reply, close: jest.fn() } as unknown as MessagePort;
        const send = (url: unknown, kind = 'citation', source = frame.contentWindow, origin = new URL(frame.src).origin): void => {
            const data = { channel: ACP_MESSAGE_CHANNEL, event: 'insightWebAgent/openLink', body: { url, kind } };
            window.dispatchEvent(new MessageEvent('message', { data, source, origin, ports: [port] }));
        };
        const url = `https://gitcode.com/Ascend/msinsight/blob/${'a'.repeat(40)}/docs/user%20guide.md`;
        send(url, 'citation', window);
        send(url, 'citation', frame.contentWindow, 'https://example.org');
        expect(reply).not.toHaveBeenCalled();
        send(url.replace('gitcode.com', 'gitcode.com.example.org'));
        send(url.replace('https:', 'file:'));
        send(url.replace('a'.repeat(40), 'master'));
        send(url.replace('docs/', '../'));
        for (const path of ['docs//guide.md', 'docs/', '%2e%2E/guide.md', 'docs%2Fguide.md', 'docs%5cguide.md', 'docs/%xy.md']) {
            send(url.replace('docs/user%20guide.md', path));
            expect(reply).toHaveBeenLastCalledWith(false);
        }
        send([url]);
        send('file:///tmp/doc.md', 'web');
        send('https://user@example.org/', 'web');
        send('https://example.org/', 'unknown');
        expect(postMessage).not.toHaveBeenCalled();
        send(url);
        expect(reply).toHaveBeenLastCalledWith(true);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(postMessage).toHaveBeenCalledWith(`openUrl|${url}`);
        const githubUrl = `https://github.com/example/docs/blob/${'b'.repeat(64)}/%E6%96%87%E6%A1%A3.md`;
        send(githubUrl);
        expect(postMessage).toHaveBeenLastCalledWith(`openUrl|${githubUrl}`);
        send('https://example.org/guide?q=x#intro', 'web');
        expect(postMessage).toHaveBeenLastCalledWith('openUrl|https://example.org/guide?q=x#intro');
        postMessage.mockImplementationOnce(() => { throw new Error('IPC unavailable'); });
        send(url);
        expect(reply).toHaveBeenLastCalledWith(false);
        expect(port.close).toHaveBeenCalledTimes(reply.mock.calls.length);
    } finally {
        window.ipc = original;
    }
});

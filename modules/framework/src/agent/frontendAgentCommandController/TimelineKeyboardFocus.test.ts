/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * -------------------------------------------------------------------------
 */
import {
    ACP_MESSAGE_CHANNEL,
    FRONTEND_AGENT_EXECUTE_COMMAND,
    MODULE_AGENT_COMMAND_RESPONSE,
    MODULE_AGENT_COMMANDS_CHANGED,
    MODULE_AGENT_HELLO,
    MODULE_AGENT_MESSAGE_CHANNEL,
    MODULE_AGENT_READY,
} from '@insight/lib/FrontendAgentCommand';
import { withWindowMessageChannel } from '@insight/lib/WindowMessageRouter';
import { FrontendAgentCommandController } from './FrontendAgentCommandController';

const send = (source: Window, channel: string, message: object): void => {
    window.dispatchEvent(new MessageEvent('message', {
        source,
        origin: window.location.origin,
        data: withWindowMessageChannel(channel, message),
    }));
};

describe('Insight Bot timeline keyboard focus', () => {
    test.each([
        ['user', 'Timeline.selectSlice', 'selected', 'bot', 'timeline'],
        ['agent', 'Timeline.selectSlice', 'selected', 'bot', 'bot'],
        ['user', 'Timeline.selectSlice', 'needsChoice', 'bot', 'bot'],
        ['user', 'Timeline.zoom', 'selected', 'bot', 'bot'],
        ['user', 'Timeline.selectSlice', 'selected', 'other', 'other'],
        ['user', 'Timeline.selectSlice', 'selected', 'switched', 'bot'],
    ])('%s %s (%s, %s) leaves focus on %s', async (initiator, command, status, target, expected) => {
        const controller = new FrontendAgentCommandController();
        const bot = document.createElement('iframe');
        const timeline = document.createElement('iframe');
        const other = document.createElement('input');
        const originalUUID = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
        Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: () => 'connection' });
        document.body.append(bot, timeline, other);
        try {
            const botWindow = bot.contentWindow;
            const moduleWindow = timeline.contentWindow;
            if (!botWindow || !moduleWindow) throw new Error('Expected both frames to be mounted');
            // jsdom does not implement Window.focus().
            moduleWindow.focus = jest.fn(() => timeline.focus());
            const response = new Promise<unknown>(resolve => { botWindow.postMessage = resolve; });
            moduleWindow.postMessage = ({ event, moduleId, connectionToken, requestId }) => {
                const base = { moduleId, connectionToken };
                if (event === MODULE_AGENT_HELLO) {
                    send(moduleWindow, MODULE_AGENT_MESSAGE_CHANNEL, { ...base, event: MODULE_AGENT_READY });
                    send(moduleWindow, MODULE_AGENT_MESSAGE_CHANNEL, {
                        ...base,
                        event: MODULE_AGENT_COMMANDS_CHANGED,
                        commands: [{ name: command, title: command, description: command, inputSchema: { type: 'object' }, uiEffect: 'workspace' }],
                    });
                } else {
                    send(moduleWindow, MODULE_AGENT_MESSAGE_CHANNEL, { ...base, event: MODULE_AGENT_COMMAND_RESPONSE, requestId, result: { status } });
                }
            };
            controller.attachAgentFrame(bot);
            controller.attachModuleFrame('Timeline', timeline);
            controller.setActiveModule('Timeline');
            bot.focus();
            send(botWindow, ACP_MESSAGE_CHANNEL, {
                event: FRONTEND_AGENT_EXECUTE_COMMAND, initiator, command, args: {}, requestId: 'action', deadline: Date.now() + 5000,
            });
            if (target === 'other') other.focus();
            if (target === 'switched') controller.setActiveModule('Memory');
            await expect(response).resolves.toMatchObject({ result: { status } });
            expect(moduleWindow.focus).toHaveBeenCalledTimes(expected === 'timeline' ? 1 : 0);
            expect(document.activeElement).toBe(expected === 'timeline' ? timeline : expected === 'other' ? other : bot);
        } finally {
            if (originalUUID) Object.defineProperty(crypto, 'randomUUID', originalUUID);
            else Reflect.deleteProperty(crypto, 'randomUUID');
            controller.dispose();
            bot.remove();
            timeline.remove();
            other.remove();
        }
    });
});

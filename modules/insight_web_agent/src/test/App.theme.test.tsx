/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { act, render } from '@testing-library/react';
import { themeInstance } from '@insight/lib/theme';
import App from '../App';
import { registerHostEventHandlers } from '../connection';

jest.mock('../env', () => ({ ACP_STATUS: 'ready' }));
jest.mock('../api', () => ({}));
jest.mock('../connection', () => ({
    registerHostEventHandlers: jest.fn(),
    requestHostInitStatus: jest.fn(),
    notifyHostReady: jest.fn(),
}));
jest.mock('../hooks/useChatState', () => ({ ChatStateProvider: () => null }));
jest.mock('../components/ChatPage', () => ({ ChatPage: () => null }));
jest.mock('../components/BackendUnavailableDialog', () => ({ BackendUnavailableDialog: () => null }));
jest.mock('../components/ReportPage', () => ({ ReportPage: () => null }));

test('applies the stored theme before host notification and follows subsequent host changes', () => {
    const originalTheme = themeInstance.getCurrentTheme();
    const originalClass = document.body.className;
    const stored = localStorage.getItem('theme');
    try {
        // ThemeStore restores the initial value without setting the body class.
        themeInstance.setCurrentTheme('dark');
        document.body.className = '';
        jest.mocked(registerHostEventHandlers).mockReturnValue(() => {});
        render(<App />);
        expect(document.body.classList.contains('theme_dark')).toBe(true);
        const [host] = jest.mocked(registerHostEventHandlers).mock.calls[0];
        act(() => host.setTheme(false));
        expect(document.body.classList.contains('theme_light')).toBe(true);
        expect(themeInstance.getCurrentTheme()).toBe('light');
    } finally {
        themeInstance.setCurrentTheme(originalTheme);
        document.body.className = originalClass;
        if (stored === null) localStorage.removeItem('theme');
        else localStorage.setItem('theme', stored);
    }
});

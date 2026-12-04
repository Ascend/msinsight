/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import React from 'react';
import { ThemeProvider } from '@emotion/react';
import { act, fireEvent, render } from '@testing-library/react';
import { Modal } from 'antd';
import { runInAction } from 'mobx';
import { createSession as createFeatureSession, type MemScopeSession as Session } from '../application/session';
import { LifecycleMemoryMarkerManager } from '../common/components/leaks/LifecycleMemoryMarkerManager';

let mockLanguage: 'zhCN' | 'enUS' = 'enUS';
const mockTranslations: Record<'zhCN' | 'enUS', Record<string, string>> = {
    enUS: {
        clearAllMemoryMarkersConfirm: 'Clear all flags in this context?',
        clearAllMemoryMarkersDescription: 'This removes every flag for the current context.',
        clearAllMemoryMarkersConfirmButton: 'OK',
        clearAllMemoryMarkersCancelButton: 'Cancel',
    },
    zhCN: {
        clearAllMemoryMarkersConfirm: '清空当前全部 Flag？',
        clearAllMemoryMarkersDescription: '该操作会清空当前上下文中的全部 Flag。',
        clearAllMemoryMarkersConfirmButton: '确定',
        clearAllMemoryMarkersCancelButton: '取消',
    },
};

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { count?: number; id?: number | string; marker?: string }) => {
            if (key === 'memoryMarkerCount') return `${options?.count ?? 0} markers`;
            if (key === 'linkedBlockId') return `Block ${options?.id ?? '--'}`;
            if (key === 'renameMemoryMarker') return `Rename ${options?.marker ?? ''}`;
            if (key === 'hideMemoryMarker') return `Hide ${options?.marker ?? ''}`;
            if (key === 'showMemoryMarker') return `Show ${options?.marker ?? ''}`;
            if (key in mockTranslations[mockLanguage]) {
                return mockTranslations[mockLanguage][key];
            }
            return key;
        },
    }),
}));

jest.mock('@insight/lib/utils', () => ({
    safeJSONParse: (value: string) => JSON.parse(value),
}), { virtual: true });

const theme = {
    bgColorCommon: '#fff',
    bgColorLight: '#f5f5f5',
    borderColor: '#ccc',
    borderColorLight: '#ddd',
    boxShadow: 'none',
    contentBackgroundColor: '#fff',
    iconColor: '#666',
    primaryColor: '#1677ff',
    textColorPrimary: '#111',
    textColorSecondary: '#666',
} as any;

const createSession = (): Session => {
    const session = createFeatureSession();
    session.module = 'memsnapshot';
    session.fileHash = 'snapshot';
    session.deviceId = '0';
    session.eventType = 'malloc';
    session.addLifecycleMemoryMarker(250, 'ordinary');
    session.addLifecycleMemoryMarker(500, 'middle');
    session.addLifecycleMemoryMarker(750, 'block', 'block', '#FF7A45', 202);
    return session;
};

describe('LifecycleMemoryMarkerManager', () => {
    beforeEach(() => {
        mockLanguage = 'enUS';
    });

    it('shows spatial relationships and edits color or individual flags', () => {
        const session = createSession();
        const view = render(<ThemeProvider theme={theme}>
            <LifecycleMemoryMarkerManager session={session} onClose={jest.fn()} />
        </ThemeProvider>);
        expect(view.getAllByTestId('memoryMarkerManagerRow')).toHaveLength(3);
        expect(view.getByText('3 markers')).toBeTruthy();
        expect(view.getByText('Block 202')).toBeTruthy();
        expect(view.getAllByTestId('memoryMarkerManagerGap')).toHaveLength(2);
        expect(view.getAllByTestId('memoryMarkerManagerGapDirection')).toHaveLength(2);
        expect([...view.getByTestId('memoryMarkerManagerFooter').children].map(element => element.textContent)).toEqual(['clearAllMemoryMarkers', '3 markers']);

        const nameInput = view.getByRole('textbox', { name: 'Rename Flag 1' });
        expect((nameInput as HTMLInputElement).value).toBe('Flag 1');
        fireEvent.change(nameInput, { target: { value: 'Peak memory' } });
        fireEvent.blur(nameInput);
        expect(session.getLifecycleMemoryMarkers()[0].name).toBe('Peak memory');
        fireEvent.click(view.getByRole('button', { name: 'Hide Flag 2' }));
        expect(session.getLifecycleMemoryMarkers().find(marker => marker.id === 'middle')?.hidden).toBe(true);
        expect(view.getByTestId('memoryMarkerManagerGap').style.height).toBe('216px');
        expect(view.getAllByTestId('memoryMarkerManagerNode')[1].getAttribute('data-hidden')).toBe('true');
        fireEvent.click(view.getByRole('button', { name: 'Show Flag 2' }));
        expect(view.getAllByTestId('memoryMarkerManagerGap')).toHaveLength(2);

        fireEvent.change(view.getByLabelText('markerColor: Flag 1'), { target: { value: '#00aa00' } });
        expect(session.getLifecycleMemoryMarkers().find(marker => marker.id === 'ordinary')?.color).toBe('#00AA00');
        fireEvent.click(view.getByRole('button', { name: 'deleteMemoryMarker: Flag 3' }));
        expect(session.getLifecycleMemoryMarkers().map(marker => marker.id)).toEqual(['ordinary', 'middle']);
    });

    it('replaces the compact baseline with the unrounded value while hovered', () => {
        const session = createFeatureSession();
        session.module = 'memsnapshot';
        session.fileHash = 'snapshot';
        session.deviceId = '0';
        session.eventType = 'malloc';
        session.addLifecycleMemoryMarker(536872960, 'precise');
        const view = render(<ThemeProvider theme={theme}>
            <LifecycleMemoryMarkerManager session={session} onClose={jest.fn()} />
        </ThemeProvider>);

        const baseline = view.getByTestId('memoryMarkerBaseline');
        expect(baseline.textContent).toBe('memoryMarkerBaseline: 512.001... MB');
        expect(baseline.getAttribute('data-full-precision')).toBe('false');

        fireEvent.mouseEnter(baseline);
        expect(baseline.textContent).toBe('memoryMarkerBaseline: 512.001953125 MB');
        expect(baseline.getAttribute('data-full-precision')).toBe('true');
        expect(view.queryByRole('tooltip')).toBeNull();

        fireEvent.mouseLeave(baseline);
        expect(baseline.textContent).toBe('memoryMarkerBaseline: 512.001... MB');
        expect(baseline.getAttribute('data-full-precision')).toBe('false');
    });

    it('closes after clearing the active context and supports external dismissal', () => {
        const session = createSession();
        const onClose = jest.fn();
        const confirm = jest.spyOn(Modal, 'confirm').mockImplementation(options => {
            (options.onOk as (() => void))();
            return { destroy: jest.fn(), update: jest.fn() } as any;
        });
        const view = render(<ThemeProvider theme={theme}>
            <LifecycleMemoryMarkerManager session={session} onClose={onClose} />
        </ThemeProvider>);
        fireEvent.click(view.getByRole('button', { name: 'clearAllMemoryMarkers' }));
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Clear all flags in this context?',
            content: 'This removes every flag for the current context.',
            okText: 'OK',
            cancelText: 'Cancel',
        }));
        expect(session.getLifecycleMemoryMarkers()).toEqual([]);
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(2);
        confirm.mockRestore();
    });

    it('updates an open clear confirmation when the language changes', () => {
        const session = createSession();
        const onClose = jest.fn();
        const update = jest.fn();
        let confirmOptions: Parameters<typeof Modal.confirm>[0] | undefined;
        const confirm = jest.spyOn(Modal, 'confirm').mockImplementation(options => {
            confirmOptions = options;
            return { destroy: jest.fn(), update } as any;
        });
        const view = render(<ThemeProvider theme={theme}>
            <LifecycleMemoryMarkerManager session={session} onClose={onClose} />
        </ThemeProvider>);

        fireEvent.click(view.getByRole('button', { name: 'clearAllMemoryMarkers' }));
        expect(session.getLifecycleMemoryMarkers()).toHaveLength(3);

        act(() => {
            mockLanguage = 'zhCN';
            runInAction(() => {
                session.language = 'zhCN';
            });
        });

        expect(update).toHaveBeenLastCalledWith({
            title: '清空当前全部 Flag？',
            content: '该操作会清空当前上下文中的全部 Flag。',
            okText: '确定',
            cancelText: '取消',
        });
        expect(session.getLifecycleMemoryMarkers()).toHaveLength(3);
        expect(onClose).not.toHaveBeenCalled();

        act(() => {
            (confirmOptions?.onOk as (() => void))();
        });
        expect(session.getLifecycleMemoryMarkers()).toEqual([]);
        expect(onClose).toHaveBeenCalledTimes(1);
        confirm.mockRestore();
    });
});

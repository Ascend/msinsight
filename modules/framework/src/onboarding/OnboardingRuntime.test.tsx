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
import React from 'react';
import { act, fireEvent, render, type RenderResult } from '@testing-library/react';
import { ThemeProvider, type Theme } from '@emotion/react';
import { LocalStorageKey, localStorageService } from '@insight/lib';
import type { WhatsNewContent } from './whatsNew/content/types';
import { createWhatsNewStorage, type WhatsNewStorage, type WhatsNewStateRequest } from './whatsNew/storage';
import {
    OnboardingRuntime,
    openWhatsNew,
    resetWhatsNewAutoCheckForTest,
} from './OnboardingRuntime';

jest.mock('../version_info.json', () => ({ version: '26.0.0' }));
jest.mock('./whatsNew/content/catalog.cjs', () => []);

const catalog = jest.requireMock<WhatsNewContent[]>('./whatsNew/content/catalog.cjs');
const testRelease: WhatsNewContent = {
    version: 'V26.2.2.beta',
    groups: [{
        id: 'group',
        title: { zh: '分组', en: 'Group' },
        sections: [{
            id: 'section',
            title: { zh: '章节', en: 'Section' },
            blocks: [{ type: 'paragraph', text: { zh: '测试正文', en: 'Fixture text' } }],
        }],
    }],
};

jest.mock('react-i18next', () => ({
    useTranslation: (): {
        t: (key: string) => string;
        i18n: { resolvedLanguage: string; language: string };
    } => ({
        t: (key: string): string => key,
        i18n: { resolvedLanguage: 'zhCN', language: 'zhCN' },
    }),
}));

jest.mock('@insight/lib', () => {
    const store = new Map<string, unknown>();
    return {
        LocalStorageKey: {
            WHATS_NEW_SHOWN: 'insight_whats_new_seen_version',
            WHATS_NEW_SHOWN_VERSIONS: 'insight_whats_new_seen_versions',
        },
        localStorageService: {
            __store: store,
            getItem: (key: string): unknown => (store.has(key) ? store.get(key) : null),
            setItem: (key: string, value: unknown): boolean => {
                store.set(key, value);
                return true;
            },
            removeItem: (key: string): void => { store.delete(key); },
        },
    };
});

const service = localStorageService as unknown as {
    __store: Map<string, unknown>;
};

const mockTheme = {
    maskColor: 'rgba(0, 0, 0, 0.55)',
    borderColor: '#363c46',
    contentBackgroundColor: '#1f2329',
    textColor: '#D2DCE9',
    boxShadow: 'none',
    primaryColor: '#0077FF',
    textColorFourth: '#ffffff',
    solidLine: '#2e2f31',
    backgroundColor: '#1f2329',
    textColorPrimary: '#ffffff',
    textColorTertiary: '#8D98AA',
    textColorSecondary: '#d3dce9',
    bgColorLight: '#2a2f37',
    scrollbarColor: '#606060',
    borderColorLighter: '#576372',
    borderColorLight: '#3e4551',
    successColor: '#24AB36',
    warningColor: '#EBAF00',
} as unknown as Theme;

let storage: WhatsNewStorage;
let highest: string | undefined;
let request: jest.Mock<ReturnType<WhatsNewStateRequest>, Parameters<WhatsNewStateRequest>>;

function renderRuntime(strict = false): RenderResult {
    const runtime = <OnboardingRuntime storage={storage} />;
    return render(
        <ThemeProvider theme={mockTheme}>
            {strict ? <React.StrictMode>{runtime}</React.StrictMode> : runtime}
        </ThemeProvider>,
    );
}

describe('OnboardingRuntime', () => {
    beforeAll(() => {
        HTMLDialogElement.prototype.showModal = function (): void { this.setAttribute('open', ''); };
        HTMLDialogElement.prototype.close = function (): void { this.removeAttribute('open'); };
    });

    beforeEach(() => {
        service.__store.clear();
        catalog.splice(0, catalog.length, testRelease);
        resetWhatsNewAutoCheckForTest();
        highest = undefined;
        request = jest.fn(async (input) => {
            if (input.kind === 'merge') highest = input.version;
            return highest
                ? { state: 'ready', highestShownVersion: highest }
                : { state: 'missing', highestShownVersion: null };
        });
        storage = createWhatsNewStorage(request);
    });

    it('does not auto-open or record a version without release content, but keeps the manual empty state', () => {
        catalog.length = 0;
        const view = renderRuntime();
        expect(view.queryByRole('dialog')).toBeNull();
        expect(service.__store.size).toBe(0);

        act(() => { openWhatsNew(); });
        expect(view.getByText('whatsNew.emptyTitle')).toBeTruthy();
        expect(view.queryByText(testRelease.version)).toBeNull();
        expect(service.__store.size).toBe(0);
        expect(request).not.toHaveBeenCalled();
    });

    it('auto-shows the configured release once even when the build version differs', async () => {
        const view = renderRuntime();
        await act(async () => {});
        expect(view.getByText('V26.2.2.beta').closest('h1')).not.toBeNull();
        expect(highest).toBe('26.2.2');
        expect(service.__store.size).toBe(0);
        view.unmount();

        resetWhatsNewAutoCheckForTest();
        storage = createWhatsNewStorage(request);
        const secondView = renderRuntime();
        await act(async () => {});
        expect(secondView.queryByRole('dialog')).toBeNull();
        secondView.unmount();
    });

    it('does not auto-show an unseen older release when a newer release was shown', async () => {
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN, '26.2.0');
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS, ['26.2.1', '26.2.3']);
        const view = renderRuntime();
        await act(async () => {});
        expect(view.queryByRole('dialog')).toBeNull();
        expect(highest).toBe('26.2.3');
        expect(service.__store.get(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS))
            .toEqual(['26.2.1', '26.2.3']);
        view.unmount();
    });

    it('can still be opened manually when returning to an already shown older release', async () => {
        service.__store.set(LocalStorageKey.WHATS_NEW_SHOWN_VERSIONS, ['26.2.1', '26.2.2']);
        const removeSpy = jest.spyOn(window, 'removeEventListener');

        const view = renderRuntime();
        await act(async () => {});
        expect(view.queryByRole('dialog')).toBeNull();

        await act(async () => {
            openWhatsNew();
        });
        expect(view.getByText('V26.2.2.beta').closest('h1')).not.toBeNull();
        expect(highest).toBe('26.2.2');

        fireEvent.click(view.getByLabelText('whatsNew.close'));
        expect(view.queryByRole('dialog')).toBeNull();

        view.unmount();
        expect(removeSpy).toHaveBeenCalledWith('insight:onboarding:open', expect.any(Function));
        removeSpy.mockRestore();
    });

    it('records a manually opened older release without lowering an existing file record', async () => {
        highest = '26.3.0';
        const view = renderRuntime();
        await act(async () => {});
        expect(view.queryByRole('dialog')).toBeNull();
        await act(async () => { openWhatsNew(); });
        expect(view.getByText('V26.2.2.beta')).toBeTruthy();
        expect(highest).toBe('26.3.0');
        expect(request).toHaveBeenLastCalledWith({ kind: 'merge', version: '26.3.0' });
    });

    it('waits for storage instead of opening before the version is known', async () => {
        let finish: (value: unknown) => void = () => {};
        request.mockImplementationOnce(async () => new Promise(resolve => { finish = resolve; }));
        const view = renderRuntime();
        expect(view.queryByRole('dialog')).toBeNull();
        await act(async () => {
            finish({ state: 'ready', highestShownVersion: '26.3.0' });
        });
        expect(view.queryByRole('dialog')).toBeNull();
    });

    it('keeps a manual close closed when the startup read arrives late', async () => {
        let finish: (value: unknown) => void = () => {};
        request.mockImplementationOnce(async () => new Promise(resolve => { finish = resolve; }));
        const view = renderRuntime();
        act(() => { openWhatsNew(); });
        expect(view.getByRole('dialog')).toBeTruthy();
        fireEvent.click(view.getByLabelText('whatsNew.close'));
        await act(async () => { finish({ state: 'missing', highestShownVersion: null }); });
        expect(view.queryByRole('dialog')).toBeNull();
        expect(highest).toBe('26.2.2');
    });

    it('does not commit a delayed startup result after unmounting', async () => {
        let finish: (value: unknown) => void = () => {};
        request.mockImplementationOnce(async () => new Promise(resolve => { finish = resolve; }));
        const view = renderRuntime();
        view.unmount();
        await act(async () => { finish({ state: 'missing', highestShownVersion: null }); });
        expect(request).toHaveBeenCalledTimes(1);
        expect(highest).toBeUndefined();
    });

    it('preserves startup display under React StrictMode without repeated writes', async () => {
        const view = renderRuntime(true);
        await act(async () => {});
        expect(view.getByRole('dialog')).toBeTruthy();
        expect(request.mock.calls.filter(([input]) => input.kind === 'read')).toHaveLength(1);
        expect(highest).toBe('26.2.2');
        fireEvent.click(view.getByLabelText('whatsNew.close'));
        await act(async () => {});
        expect(view.queryByRole('dialog')).toBeNull();
    });

    it('keeps fail-open startup and manual reading when persistence fails', async () => {
        request.mockRejectedValue(new Error('unavailable'));
        const view = renderRuntime();
        await act(async () => {});
        expect(view.getByRole('dialog')).toBeTruthy();
        fireEvent.click(view.getByLabelText('whatsNew.close'));
        view.unmount();
        const second = renderRuntime();
        await act(async () => {});
        expect(second.queryByRole('dialog')).toBeNull();
        await act(async () => { openWhatsNew(); });
        expect(second.getByRole('dialog')).toBeTruthy();
    });
});

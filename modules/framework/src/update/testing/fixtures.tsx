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
import { render, type RenderResult } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@emotion/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import en from '../../../../lib/src/i18n/framework/en.json';
import zh from '../../../../lib/src/i18n/framework/zh.json';
import enOnboarding from '../../../../lib/src/i18n/onboarding/en.json';
import zhOnboarding from '../../../../lib/src/i18n/onboarding/zh.json';
import { dark } from '../../../../lib/src/theme/dark';
import { light } from '../../../../lib/src/theme/light';
import type { UpdateCandidate, UpdateState } from '../state';

export const candidate: Readonly<UpdateCandidate> = Object.freeze({
    version: '26.2.0',
    publishedAt: '2026-10-26',
    notes: 'First improvement.\nSecond improvement.\nThird improvement.',
    sizeBytes: 4096,
    releaseUrl: 'https://example.invalid/releases/26.2.0',
});

export const state = (patch: Partial<UpdateState> = {}): UpdateState => ({
    stage: 'available',
    candidate: { ...candidate },
    received: 0,
    total: null,
    message: null,
    errorStage: null,
    source: 'startup',
    ...patch,
});

export const renderUpdate = (
    ui: React.ReactElement,
    { language = 'en', theme = 'dark' }: { language?: 'en' | 'zh'; theme?: 'dark' | 'light' } = {},
): RenderResult => {
    const i18n = createInstance() as React.ComponentProps<typeof I18nextProvider>['i18n'];
    void i18n.use(initReactI18next).init({
        resources: { en: { ...en, ...enOnboarding }, zh: { ...zh, ...zhOnboarding } },
        lng: language,
        fallbackLng: 'en',
        initImmediate: false,
        interpolation: { escapeValue: false },
    });
    const Wrapper = ({ children }: { children: React.ReactNode }): JSX.Element => (
        <ThemeProvider theme={theme === 'dark' ? dark : light}>
            <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
        </ThemeProvider>
    );
    return render(ui, { wrapper: Wrapper });
};

const restoreWindowProperty = (key: string, descriptor: PropertyDescriptor | undefined): void => {
    if (descriptor) {
        Object.defineProperty(window, key, descriptor);
    } else {
        Reflect.deleteProperty(window, key);
    }
};

export const installUpdateHost = (
    postMessage: Window['ipc']['postMessage'],
    supported = true,
): (() => void) => {
    const ipc = Object.getOwnPropertyDescriptor(window, 'ipc');
    const support = Object.getOwnPropertyDescriptor(window, 'msinsightUpdaterSupported');
    Object.defineProperty(window, 'ipc', { configurable: true, writable: true, value: { postMessage } });
    Object.defineProperty(window, 'msinsightUpdaterSupported', { configurable: true, writable: true, value: supported });
    return () => {
        restoreWindowProperty('ipc', ipc);
        restoreWindowProperty('msinsightUpdaterSupported', support);
    };
};

export const installMediaQuery = (): (() => void) => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: jest.fn(),
            removeListener: jest.fn(),
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            dispatchEvent: jest.fn(),
        }),
    });
    return () => { restoreWindowProperty('matchMedia', original); };
};

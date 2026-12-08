/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

import '@testing-library/jest-dom';

// jsdom has no media-query layout engine. Individual tests may override this boundary.
Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
    }),
});

// Reset before the next test so local teardown can still cancel its fake timers.
beforeEach(() => {
    jest.useRealTimers();
});

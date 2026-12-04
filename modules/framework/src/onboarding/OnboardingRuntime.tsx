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
// Runtime mount point for What's New.
//
// The release YAML and assets are compiled into the bundle for offline use.

import React, { useCallback, useEffect, useState } from 'react';
import catalog from './whatsNew/content/catalog.cjs';
import type { WhatsNewStorage } from './whatsNew/storage';
import { WhatsNewPage } from './whatsNew/WhatsNewPage';
import { ONBOARDING_OPEN_EVENT, WHATS_NEW_RESTORE_EVENT } from './events';

export interface OnboardingRuntimeProps {
    storage: WhatsNewStorage;
    onSwitchModule?: (moduleName: string) => boolean;
    onOpenAssistant?: () => void;
}

// Module scope: React 18 StrictMode runs mount effects twice in development.
let startupCheck: Promise<boolean> | undefined;
let startupHandled = false;

/** Reset the one-time startup check guard between unit tests. */
export function resetWhatsNewAutoCheckForTest(): void {
    startupCheck = undefined;
    startupHandled = false;
}

/** Manual entry used by the Help menu. */
export function openWhatsNew(): void {
    window.dispatchEvent(new Event(ONBOARDING_OPEN_EVENT));
}

export function OnboardingRuntime({ storage, onSwitchModule, onOpenAssistant }: OnboardingRuntimeProps): JSX.Element | null {
    const [content] = catalog;
    const [display, setDisplay] = useState<'startup' | 'manual' | null>(null);
    const recordDisplay = useCallback((): void => {
        if (content) void storage.markShown(content.version).catch(() => undefined);
    }, [content, storage]);

    useEffect(() => {
        let active = true;
        const onOpen = (): void => {
            startupHandled = true;
            window.dispatchEvent(new Event(WHATS_NEW_RESTORE_EVENT));
            setDisplay(current => current ?? 'manual');
        };
        window.addEventListener(ONBOARDING_OPEN_EVENT, onOpen);

        if (content && !startupHandled) {
            startupCheck ??= storage.shouldAutoShow(content.version).catch(() => true);
            void startupCheck.then(show => {
                if (!active || startupHandled) return;
                startupHandled = true;
                if (show) setDisplay(current => current ?? 'startup');
            });
        }

        return () => {
            active = false;
            window.removeEventListener(ONBOARDING_OPEN_EVENT, onOpen);
        };
    }, [content, storage]);

    if (display === null) { return null; }
    return <WhatsNewPage
        content={content ?? null}
        onClose={(): void => setDisplay(null)}
        onRendered={content ? recordDisplay : undefined}
        onSwitchModule={onSwitchModule}
        onOpenAssistant={onOpenAssistant}
    />;
}

export default OnboardingRuntime;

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
import React, { useState } from 'react';
import * as testingLibrary from '@testing-library/react';
import { ReleaseFigure, ReleaseMediaPreview, type MediaPreview } from './ReleaseMedia';

const { act, fireEvent, render, within } = testingLibrary;

jest.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

function VideoFigure({ controls = true }: { controls?: boolean }): JSX.Element {
    const [preview, setPreview] = useState<MediaPreview>();
    return <>
        <ReleaseFigure media={{ kind: 'video', block: { type: 'video', src: 'demo.mp4', muted: true, controls } }}
            label="Demo" onPreview={setPreview} />
        {preview && <ReleaseMediaPreview preview={preview} onClose={() => setPreview(undefined)} />}
    </>;
}

function getVideo(container: HTMLElement): HTMLVideoElement {
    const video = container.querySelector('video');
    if (!video) throw new Error('Missing video');
    return video;
}

beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function (): void { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (): void { this.removeAttribute('open'); };
});

beforeEach(() => {
    // JSDOM does not implement media playback.
    jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement): void {
        Object.defineProperty(this, 'paused', { configurable: true, value: true });
    });
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement): Promise<void> {
        Object.defineProperty(this, 'paused', { configurable: true, value: false });
    });
});

afterEach(() => { jest.restoreAllMocks(); });

it.each([
    { controls: false, muted: false },
    { controls: true, muted: false },
    { controls: false, muted: true },
    { controls: true, muted: true },
])('preserves live audio when opening preview: %j', ({ controls, muted }) => {
    const view = render(<VideoFigure controls={controls} />);
    const source = getVideo(view.container);
    act(() => {
        source.muted = muted;
        source.volume = 0.35;
    });
    source.currentTime = 6;
    Object.defineProperty(source, 'paused', { configurable: true, value: false });

    fireEvent.click(view.getByRole('button', { name: 'whatsNew.zoom: Demo' }));
    const dialog = view.getByRole('dialog', { name: 'Demo' });
    const preview = getVideo(dialog);
    expect(source.paused).toBe(true);
    expect(preview.muted).toBe(muted);
    expect(preview.volume).toBe(0.35);
    fireEvent.loadedMetadata(preview);
    expect(preview.currentTime).toBe(6);
    expect(preview.paused).toBe(false);
    if (!controls) expect(dialog.querySelector('.wn-video-controls')).toBeNull();
});

it.each(['button', 'escape'])('returns audio and playback changes when closing by %s', (close) => {
    const view = render(<VideoFigure />);
    const source = getVideo(view.container);
    fireEvent.click(view.getByRole('button', { name: 'whatsNew.zoom: Demo' }));
    const dialog = view.getByRole('dialog', { name: 'Demo' });
    const preview = getVideo(dialog);
    Object.defineProperty(preview, 'readyState', { configurable: true, value: 1 });
    fireEvent.loadedMetadata(preview);
    fireEvent.click(within(dialog).getByRole('button', { name: 'whatsNew.unmute' }));
    act(() => { preview.volume = 0.7; });
    preview.currentTime = 12;
    fireEvent.click(within(dialog).getByRole('button', { name: 'whatsNew.play' }));

    if (close === 'escape') fireEvent(dialog, new Event('cancel', { cancelable: true }));
    else fireEvent.click(view.getByRole('button', { name: 'whatsNew.closePreview' }));

    expect(view.queryByRole('dialog')).toBeNull();
    expect(source.muted).toBe(false);
    expect(source.volume).toBe(0.7);
    expect(source.currentTime).toBe(12);
    expect(source.paused).toBe(false);
});

it.each([true, false])('restores playing=%s when closing before preview metadata is ready', (playing) => {
    const view = render(<VideoFigure />);
    const source = getVideo(view.container);
    act(() => { source.muted = false; source.volume = 0.35; });
    source.currentTime = 6;
    Object.defineProperty(source, 'paused', { configurable: true, value: !playing });

    fireEvent.click(view.getByRole('button', { name: 'whatsNew.zoom: Demo' }));
    const dialog = view.getByRole('dialog', { name: 'Demo' });
    expect(getVideo(dialog).readyState).toBe(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'whatsNew.closePreview' }));

    expect([source.paused, source.currentTime, source.muted, source.volume]).toEqual([!playing, 6, false, 0.35]);
});

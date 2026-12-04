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
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReleaseIcon } from './ReleaseIcon';
import type { ContentBlock } from './content/types';

export type ReleaseMedia = { kind: 'image'; src: string; alt: string } |
{ kind: 'video'; block: Extract<ContentBlock, { type: 'video' }> };
export interface MediaPreview {
    media: ReleaseMedia;
    label: string;
    trigger: HTMLButtonElement;
    source?: HTMLVideoElement;
    playback?: { time: number; playing: boolean; muted: boolean; volume: number };
}

const zoomLevels = [1, 1.25, 1.5, 2, 2.5];
const timeLabel = (value: number): string => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;

function Video({ block, videoRef, playback }: {
    block: Extract<ContentBlock, { type: 'video' }>;
    videoRef: React.RefObject<HTMLVideoElement>;
    playback?: MediaPreview['playback'];
}): JSX.Element {
    const { t } = useTranslation('onboarding');
    const [state, setState] = useState({ time: 0, duration: 0, paused: true, muted: playback?.muted ?? block.muted ?? true });
    useLayoutEffect(() => {
        if (playback && videoRef.current) videoRef.current.volume = playback.volume;
    }, [playback, videoRef]);
    const sync = (video: HTMLVideoElement): void => {
        setState({
            time: video.currentTime,
            duration: Number.isFinite(video.duration) ? video.duration : 0,
            paused: video.paused,
            muted: video.muted,
        });
        if (video.videoHeight > 0) video.parentElement?.style.setProperty('--wn-aspect', String(video.videoWidth / video.videoHeight));
    };
    return <div className="wn-video">
        <video ref={videoRef} src={block.src} poster={block.poster} loop={block.loop} playsInline preload="metadata"
            autoPlay={playback ? false : block.autoPlay} muted={playback?.muted ?? block.muted ?? true}
            onPlay={(event) => sync(event.currentTarget)} onPause={(event) => sync(event.currentTarget)}
            onTimeUpdate={(event) => sync(event.currentTarget)} onVolumeChange={(event) => sync(event.currentTarget)}
            onLoadedMetadata={({ currentTarget: video }) => {
                if (playback) {
                    video.currentTime = playback.time;
                    if (playback.playing) void video.play().catch(() => undefined);
                }
                sync(video);
            }} />
        {block.controls !== false && <div className="wn-video-controls">
            <button type="button" aria-label={t(state.paused ? 'whatsNew.play' : 'whatsNew.pause')} onClick={() => {
                const video = videoRef.current;
                if (!video) return;
                if (video.paused) void video.play().catch(() => undefined);
                else video.pause();
            }}><ReleaseIcon name={state.paused ? 'play' : 'pause'} /></button>
            <input type="range" min={0} max={state.duration} step={0.01} disabled={!state.duration} value={state.time}
                aria-label={t('whatsNew.seek')} aria-valuetext={timeLabel(state.time)}
                onChange={(event) => { if (videoRef.current) videoRef.current.currentTime = event.currentTarget.valueAsNumber; }} />
            <span>{timeLabel(state.time)} / {timeLabel(state.duration)}</span>
            <button type="button" aria-label={t(state.muted ? 'whatsNew.unmute' : 'whatsNew.mute')} onClick={() => {
                if (videoRef.current) videoRef.current.muted = !videoRef.current.muted;
            }}><ReleaseIcon name={state.muted ? 'muted' : 'sound'} /></button>
        </div>}
    </div>;
}

function Shot({ media, videoRef, playback }: {
    media: ReleaseMedia; videoRef: React.RefObject<HTMLVideoElement>; playback?: MediaPreview['playback'];
}): JSX.Element {
    return media.kind === 'image'
        ? <img className="wn-shot" src={media.src} alt={media.alt} onLoad={({ currentTarget: image }) => {
            if (image.naturalHeight > 0) image.style.setProperty('--wn-aspect', String(image.naturalWidth / image.naturalHeight));
        }} />
        : <Video block={media.block} videoRef={videoRef} playback={playback} />;
}

export function ReleaseFigure({ media, label, caption, onPreview }: {
    media: ReleaseMedia; label: string; caption?: React.ReactNode; onPreview: (next: MediaPreview) => void;
}): JSX.Element {
    const { t } = useTranslation('onboarding');
    const video = useRef<HTMLVideoElement>(null);
    return <figure>
        <div className="wn-plate">
            <Shot media={media} videoRef={video} />
            <button type="button" className="wn-expand" aria-haspopup="dialog" title={t('whatsNew.zoom')}
                aria-label={`${t('whatsNew.zoom')}: ${label}`} onClick={({ currentTarget: trigger }) => {
                    const source = video.current ?? undefined;
                    const playback = source
                        ? { time: source.currentTime, playing: !source.paused, muted: source.muted, volume: source.volume }
                        : undefined;
                    source?.pause();
                    onPreview({ media, label, trigger, source, playback });
                }}><ReleaseIcon name="expand" /></button>
        </div>
        {caption && <figcaption>{caption}</figcaption>}
    </figure>;
}

export function ReleaseMediaPreview({ preview, onClose }: { preview: MediaPreview; onClose: () => void }): JSX.Element {
    const { t } = useTranslation('onboarding');
    const dialog = useRef<HTMLDialogElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    const [step, setStep] = useState(0);
    useLayoutEffect(() => {
        const host = dialog.current;
        host?.showModal();
        closeButton.current?.focus({ preventScroll: true });
        return () => { host?.close(); };
    }, [preview]);
    const close = (): void => {
        const current = video.current;
        const playback = current && current.readyState >= HTMLMediaElement.HAVE_METADATA
            ? { time: current.currentTime, playing: !current.paused, muted: current.muted, volume: current.volume }
            : preview.playback;
        current?.pause();
        if (preview.source && playback) {
            preview.source.currentTime = playback.time;
            preview.source.muted = playback.muted;
            preview.source.volume = playback.volume;
            if (playback.playing) void preview.source.play().catch(() => undefined);
        }
        onClose();
    };
    const zoom = (next: number): void => {
        const view = viewport.current;
        const media = view?.firstElementChild;
        if (!view || !media) return;
        const bounds = view.getBoundingClientRect();
        const x = bounds.left + view.clientWidth / 2;
        const y = bounds.top + view.clientHeight / 2;
        const before = media.getBoundingClientRect();
        view.style.setProperty('--wn-zoom', String(zoomLevels[next]));
        const after = media.getBoundingClientRect();
        view.scrollBy(after.left + (x - before.left) * after.width / before.width - x,
            after.top + (y - before.top) * after.height / before.height - y);
        setStep(next);
    };
    return <dialog ref={dialog} className="wn-media-dialog" aria-label={preview.label}
        onCancel={(event) => { event.preventDefault(); close(); }}>
        <div className="wn-zoom-content" ref={viewport} role="region" tabIndex={0} aria-label={t('whatsNew.previewViewport')}>
            <Shot media={preview.media} videoRef={video} playback={preview.playback} />
        </div>
        <button type="button" className="wn-preview-close" ref={closeButton} aria-label={t('whatsNew.closePreview')}
            title={t('whatsNew.closePreview')} onClick={close}>
            <ReleaseIcon name="close" />
        </button>
        <div className="wn-zoom-controls">
            <button type="button" disabled={step === zoomLevels.length - 1} onClick={() => zoom(step + 1)}
                aria-label={t('whatsNew.zoomIn')} title={t('whatsNew.zoomIn')}>
                <ReleaseIcon name="plus" />
            </button>
            <button type="button" disabled={step === 0} onClick={() => zoom(step - 1)}
                aria-label={t('whatsNew.zoomOut')} title={t('whatsNew.zoomOut')}>
                <ReleaseIcon name="minus" />
            </button>
        </div>
    </dialog>;
}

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
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '@emotion/react';
import { useTranslation } from 'react-i18next';
import { observeWorkspaceInputFrame } from '@insight/lib/WorkspaceInput';
import inlineMarkdown from './inlineMarkdown.cjs';
import type { WhatsNewLinkTarget } from './inlineMarkdown.cjs';
import { ReleaseIcon } from './ReleaseIcon';
import { ReleaseFigure, ReleaseMediaPreview, type MediaPreview } from './ReleaseMedia';
import { observeAssistantGuideAnchor, type GuideAnchor } from './assistantGuideAnchor';
import type { ContentBlock, I18nText, WhatsNewContent } from './content/types';
import { WHATS_NEW_RESTORE_EVENT } from '../events';
import './whatsNew.css';

const { classifyWhatsNewLink, tokenizeInlineMarkdown, guideTargetKey } = inlineMarkdown;

interface Props {
    content: WhatsNewContent | null;
    onClose: () => void;
    onRendered?: () => void;
    onSwitchModule?: (moduleName: string) => boolean;
    onOpenAssistant?: () => void;
    onOpenExternalUrl?: (url: string) => void;
}

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
type GuideDock = Extract<WhatsNewLinkTarget, { kind: 'module' | 'assistant' }> & { label: string };
type DockState = { kind: 'minimized' } | GuideDock;

export function WhatsNewPage({
    content, onClose, onRendered, onSwitchModule, onOpenAssistant, onOpenExternalUrl,
}: Props): JSX.Element {
    const { t, i18n } = useTranslation('onboarding');
    const { mode } = useTheme();
    const language = (i18n.resolvedLanguage ?? i18n.language).startsWith('zh') ? 'zh' : 'en';
    const local = (text?: I18nText): string => text?.[language] ?? '';
    const dialog = useRef<HTMLDialogElement>(null);
    const panel = useRef<HTMLElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const reader = useRef<HTMLDivElement>(null);
    const directory = useRef<HTMLElement>(null);
    const anchors = useRef(new Map<string, HTMLElement>());
    const motion = useRef<Animation[]>([]);
    const groups = content?.groups ?? [];
    const firstGroupId = groups[0]?.id ?? '';
    const [active, setActive] = useState(firstGroupId);
    const [preview, setPreview] = useState<MediaPreview>();
    const previewTrigger = useRef<HTMLButtonElement>();
    useLayoutEffect(() => {
        if (preview) {
            previewTrigger.current = preview.trigger;
        } else {
            // Restore only after the preview modal and the reader's hidden state are removed.
            previewTrigger.current?.focus({ preventScroll: true });
            previewTrigger.current = undefined;
        }
    }, [preview]);
    const [dock, setDock] = useState<DockState>();
    const [guide, setGuide] = useState<GuideAnchor>();
    const [guideDismissed, setGuideDismissed] = useState(false);
    const dismissGuide = useCallback((): void => {
        setGuideDismissed(true);
        setGuide(undefined);
    }, []);
    const [unavailableModule, setUnavailableModule] = useState<string>();
    const startMotion = useRef<{ box: DOMRect; transform: string }>();
    useEffect(() => { if (dialog.current?.open) onRendered?.(); }, [onRendered]);

    useLayoutEffect(() => {
        const host = dialog.current;
        const frame = surface.current;
        const windowPanel = panel.current;
        if (!host || !frame || !windowPanel) return;
        if (host.open) host.close();
        frame.toggleAttribute('inert', !!dock);
        if (dock) host.show();
        else host.showModal();
        const resize = (): void => {
            motion.current.forEach(animation => animation.cancel());
            if (!dock) return;
            // Crop the live reader rather than recreating it, so scroll and playback survive docking.
            frame.style.width = `${host.ownerDocument.documentElement.clientWidth}px`;
            frame.style.height = `${host.ownerDocument.documentElement.clientHeight}px`;
            const width = windowPanel.offsetWidth;
            const height = windowPanel.offsetHeight;
            if (!width || !height) return;
            const scale = Math.min(216 / width, 144 / height,
                (host.ownerDocument.documentElement.clientWidth - 24) / windowPanel.offsetWidth);
            host.style.width = `${Math.round(width * scale)}px`;
            host.style.height = `${Math.round(height * scale)}px`;
            frame.style.transform = `translate(${-windowPanel.offsetLeft * scale}px, ${-windowPanel.offsetTop * scale}px) scale(${scale})`;
        };
        host.style.width = '';
        host.style.height = '';
        frame.style.width = '';
        frame.style.height = '';
        frame.style.transform = '';
        resize();
        const previous = startMotion.current;
        startMotion.current = undefined;
        if (previous && !reducedMotion() && host.animate) {
            const keyframe = ({ left, top, width, height }: DOMRect): Keyframe => ({
                left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: 'auto', bottom: 'auto',
            });
            const timing = { duration: 320, easing: 'cubic-bezier(.22,.72,.22,1)' };
            motion.current = [host.animate([keyframe(previous.box), keyframe(host.getBoundingClientRect())], timing),
                frame.animate([{ transform: previous.transform }, { transform: getComputedStyle(frame).transform }], timing)];
        }
        if (!dock) reader.current?.focus({ preventScroll: true });
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
    }, [dock]);

    useEffect(() => {
        if (!dock || dock.kind === 'minimized' || guideDismissed) return;
        if (dock.kind === 'assistant') {
            const frame = document.getElementById('AcpSession');
            if (!(frame instanceof HTMLIFrameElement)) return;
            return observeAssistantGuideAnchor(frame, dock.control, (rect) => {
                setGuide(current => {
                    if (current && rect && current.left === rect.left && current.bottom === rect.bottom &&
                        current.width === rect.width) return current;
                    return rect;
                });
            });
        }
        const marker = Array.from(document.querySelectorAll<HTMLElement>('[data-whats-new-module]'))
            .find(element => element.dataset.whatsNewModule === dock.moduleName);
        const target = marker?.closest<HTMLElement>('[role="menuitem"]') ?? marker;
        const position = (): void => {
            const bounds = target?.getBoundingClientRect();
            setGuide(bounds?.width ? bounds : undefined);
        };
        target?.focus({ preventScroll: true });
        position();
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        const observer = typeof ResizeObserver !== 'undefined' && target ? new ResizeObserver(position) : undefined;
        if (target) observer?.observe(target);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', position);
            window.removeEventListener('scroll', position, true);
        };
    }, [dock, guideDismissed]);

    useEffect(() => {
        if (!dock || dock.kind === 'minimized' || guideDismissed) return;
        const events = ['pointerdown', 'click', 'wheel', 'keydown'];
        const onInput = (event: Event): void => {
            if (event.target instanceof Element && event.target.closest('.wn-guide')) return;
            dismissGuide();
        };
        for (const event of events) document.addEventListener(event, onInput, { capture: true, passive: true });
        // Observe activity without replacing the Agent's control binding or epoch.
        const frames = new Map<HTMLIFrameElement, () => void>();
        const syncFrames = (): void => {
            const containers = [
                document.getElementById('AcpSession'),
                dock.kind === 'module' ? document.getElementById(dock.moduleName) : null,
            ];
            const current = new Set(containers.flatMap(container => container instanceof HTMLIFrameElement
                ? [container]
                : Array.from(container?.querySelectorAll('iframe') ?? [])));
            for (const [frame, stop] of frames) {
                if (!current.has(frame)) { stop(); frames.delete(frame); }
            }
            for (const frame of current) {
                if (!frames.has(frame)) frames.set(frame, observeWorkspaceInputFrame(frame, dismissGuide));
            }
        };
        syncFrames();
        const observer = new MutationObserver(syncFrames);
        observer.observe(document.body, { childList: true, subtree: true });
        return () => {
            for (const event of events) document.removeEventListener(event, onInput, true);
            observer.disconnect();
            frames.forEach(stop => stop());
        };
    }, [dock, guideDismissed, dismissGuide]);

    const snapshot = (): void => {
        if (dialog.current && surface.current) {
            startMotion.current = {
                box: dialog.current.getBoundingClientRect(), transform: getComputedStyle(surface.current).transform,
            };
        }
    };
    const restore = (): void => { snapshot(); setDock(undefined); setGuide(undefined); setGuideDismissed(false); };
    useEffect(() => {
        if (!dock) return;
        window.addEventListener(WHATS_NEW_RESTORE_EVENT, restore);
        return () => window.removeEventListener(WHATS_NEW_RESTORE_EVENT, restore);
    }, [dock]);

    const setAnchor = (id: string, node: HTMLElement | null): void => {
        if (node) anchors.current.set(id, node);
        else anchors.current.delete(id);
    };
    const scrollTo = (id: string, focus = false): void => {
        const region = reader.current;
        const target = anchors.current.get(id);
        if (!region || !target) return;
        if (focus) target.focus({ preventScroll: true });
        region.scrollTo({
            top: region.scrollTop + target.getBoundingClientRect().top - region.getBoundingClientRect().top,
            behavior: reducedMotion() ? 'auto' : 'smooth',
        });
    };
    const syncDirectory = (): void => {
        if (!reader.current || !content) return;
        const edge = reader.current.getBoundingClientRect().top + 12;
        let current = firstGroupId;
        for (const group of groups) {
            for (const id of [group.id, ...group.sections.map(section => section.id)]) {
                const target = anchors.current.get(id);
                if (target && target.getBoundingClientRect().top <= edge) current = id;
            }
        }
        setActive(current);
    };
    useLayoutEffect(() => {
        const nav = directory.current;
        const button = nav?.querySelector('[aria-current="true"]');
        if (!nav || !button) return;
        const bounds = nav.getBoundingClientRect();
        const item = button.getBoundingClientRect();
        if (item.top < bounds.top) nav.scrollTop += item.top - bounds.top;
        else if (item.bottom > bounds.bottom) nav.scrollTop += item.bottom - bounds.bottom;
    }, [active]);

    const link = (href: string, label: React.ReactNode, key?: number): React.ReactNode => {
        const target = classifyWhatsNewLink(href);
        switch (target.kind) {
            case 'invalid': return <React.Fragment key={key}>{label}</React.Fragment>;
            case 'module': return <button key={key} type="button" className="wn-locate" onClick={(event) => {
                const label = event.currentTarget.textContent ?? target.moduleName;
                if (!onSwitchModule?.(target.moduleName)) {
                    setUnavailableModule(label);
                    return;
                }
                setUnavailableModule(undefined);
                snapshot();
                setDock({ ...target, label });
            }}><ReleaseIcon name="locate" />{label}</button>;
            case 'assistant': return <button key={key} type="button" className="wn-locate" onClick={(event) => {
                if (!onOpenAssistant) return;
                setUnavailableModule(undefined);
                snapshot();
                onOpenAssistant();
                setDock({ ...target, label: event.currentTarget.textContent ?? target.control });
            }}><ReleaseIcon name="locate" />{label}</button>;
            case 'section': return <a key={key} href={href} onClick={(event) => {
                event.preventDefault(); scrollTo(target.sectionId, true);
            }}>{label}</a>;
            case 'external': return <a key={key} className="wn-external" href={target.url} target="_blank" rel="noopener noreferrer" onClick={(event) => {
                if (onOpenExternalUrl) { event.preventDefault(); onOpenExternalUrl(target.url); } else if (typeof window.ipc?.postMessage === 'function') { event.preventDefault(); window.ipc.postMessage(`openUrl|${target.url}`); }
            }}>{label}<ReleaseIcon name="external" /></a>;
        }
    };
    const inline = (text: string): React.ReactNode => tokenizeInlineMarkdown(text).map((token, index) => {
        if (token.type === 'link') return link(token.href, token.bold ? <strong>{token.text}</strong> : token.text, index);
        if (token.type === 'bold') return <strong key={index}>{token.text}</strong>;
        if (token.type === 'code') return <code key={index}>{token.text}</code>;
        return token.text;
    });
    const renderBlock = (block: ContentBlock, label: string): React.ReactNode => {
        switch (block.type) {
            case 'paragraph': return <p>{inline(local(block.text))}</p>;
            case 'subheading': return <h4>{inline(local(block.text))}</h4>;
            case 'minorHeading': return <h5>{inline(local(block.text))}</h5>;
            case 'bullets': return <ul>{block.items.map((item, index) => <li key={index}>{inline(local(item))}</li>)}</ul>;
            case 'image': {
                const src = language === 'en' ? block.srcEn ?? block.src : block.src;
                return <ReleaseFigure media={{ kind: 'image', src, alt: local(block.alt) }}
                    label={label} caption={block.caption && inline(local(block.caption))} onPreview={setPreview} />;
            }
            case 'video': return <ReleaseFigure media={{ kind: 'video', block }} label={label}
                caption={block.caption && inline(local(block.caption))} onPreview={setPreview} />;
        }
    };
    const guideCenter = guide ? guide.left + guide.width / 2 : 0;
    const guideWidth = Math.min(228, Math.max(0, window.innerWidth - 16));
    const guideLeft = Math.max(8, Math.min(guideCenter - guideWidth / 2, window.innerWidth - guideWidth - 8));

    const guideDock = dock?.kind === 'minimized' ? undefined : dock;
    const targetKey = guideDock && guideTargetKey(guideDock);
    const guideCopy = targetKey ? content?.guides?.[targetKey] : undefined;
    const guideTitle = guideCopy?.title ? local(guideCopy.title) : guideDock?.label;
    const defaultGuideText = guideDock?.kind === 'assistant' ? t(`whatsNew.assistantGuide.${guideDock.control}`) : t('whatsNew.located');
    const guideText = guideCopy ? local(guideCopy.text) : defaultGuideText;
    return createPortal(<div className="wn-release" data-theme={mode === 'dark' ? 'dark' : 'light'}>
        <dialog className="wn-host" ref={dialog} data-docked={!!dock} aria-label={t('whatsNew.releaseTitle')}
            onCancel={(event) => { event.preventDefault(); if (!preview && !dock) onClose(); }}>
            <div className="wn-surface" ref={surface} onClick={(event) => {
                if (!dock && event.target === event.currentTarget) onClose();
            }}>
                <article className="wn-panel" ref={panel} data-previewing={!!preview} aria-labelledby="wn-title">
                    <header>
                        <h1 id="wn-title">{t('whatsNew.releaseTitle')}{content && <span>{content.version}</span>}</h1>
                        <div className="wn-window-controls">
                            <button type="button" onClick={() => { snapshot(); setDock({ kind: 'minimized' }); }}
                                aria-label={t('whatsNew.minimize')} title={t('whatsNew.minimize')}>
                                <ReleaseIcon name="minimize" />
                            </button>
                            <button type="button" className="wn-close" onClick={onClose} aria-label={t('whatsNew.close')}>
                                <ReleaseIcon name="windowClose" />
                            </button>
                        </div>
                        {unavailableModule && <p role="status" className="wn-module-unavailable">
                            {t('whatsNew.moduleUnavailable', { module: unavailableModule })}
                        </p>}
                    </header>
                    {content
                        ? <div className="wn-reading">
                            <nav className="wn-directory" aria-label={t('whatsNew.directory')} ref={directory}>
                                {groups.map(group => <React.Fragment key={group.id}>
                                    <button type="button" className="wn-group" aria-current={active === group.id || undefined} onClick={() => scrollTo(group.id)}>
                                        {local(group.navTitle ?? group.title)}
                                    </button>
                                    {group.sections.map(section => <button type="button" key={section.id} aria-current={active === section.id || undefined}
                                        onClick={() => scrollTo(section.id)}>{local(section.navTitle ?? section.title)}</button>)}
                                </React.Fragment>)}
                            </nav>
                            <div className="wn-reader" ref={reader} role="region" aria-label={t('whatsNew.details')} tabIndex={0} onScroll={syncDirectory}>
                                {groups.map(group => <React.Fragment key={group.id}>
                                    <h2 id={group.id} tabIndex={-1} ref={(node) => setAnchor(group.id, node)}>{local(group.title)}</h2>
                                    {group.intro && <p className="wn-copy wn-group-intro">{inline(local(group.intro))}</p>}
                                    {group.sections.map(section => <section className="wn-entry" key={section.id} id={section.id} tabIndex={-1}
                                        ref={(node) => setAnchor(section.id, node)}>
                                        <h3>{local(section.title)}</h3>
                                        <div className="wn-copy">{section.blocks.map((block, index) =>
                                            <React.Fragment key={index}>{renderBlock(block, local(section.title))}</React.Fragment>)}</div>
                                    </section>)}
                                </React.Fragment>)}
                            </div>
                        </div>
                        : <div className="wn-empty"><h2>{t('whatsNew.emptyTitle')}</h2><p>{t('whatsNew.empty')}</p></div>}
                </article>
            </div>
            {dock && <>
                <button type="button" className="wn-restore" onClick={restore} aria-label={t('whatsNew.restore')} />
                <button type="button" className="wn-dock-close" onClick={onClose}
                    title={t('whatsNew.close')} aria-label={t('whatsNew.close')}>
                    <ReleaseIcon name="dockClose" />
                </button>
            </>}
        </dialog>
        <div className="wn-guide-status" role="status" aria-atomic="true">
            {guideDock && !guideDismissed ? `${guideTitle}: ${guideText}` : ''}
        </div>
        {guideDock && !guideDismissed && guide && guide.bottom + 9 < window.innerHeight && <aside className="wn-guide" style={{ left: guideLeft, top: guide.bottom + 9 }}>
            <i style={{ left: guideCenter - guideLeft }} />
            <strong>{guideTitle}</strong>
            <p>{guideText}</p>
            <button type="button" aria-label={t('whatsNew.closeGuide')} onClick={dismissGuide}><ReleaseIcon name="close" /></button>
        </aside>}
        {preview && <ReleaseMediaPreview preview={preview} onClose={() => setPreview(undefined)} />}
    </div>, document.body);
}

/*
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@insight/lib/components';
import { requestHostOpenLink } from '../../connection';
import { showMessage } from '../feedback/showMessage';
import { copyToClipboard } from './copyToClipboard';

function CopyLinkButton({ url }: { url: string }): JSX.Element {
    const { t } = useTranslation('insightWebAgent');
    const [copied, setCopied] = useState(false);
    const timer = useRef<number>();
    useEffect(() => () => window.clearTimeout(timer.current), []);

    const copy = async (event: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
        const button = event.currentTarget;
        const success = await copyToClipboard(url);
        if (!success) showMessage('error', t('copyLinkFailed'));
        if (!button.isConnected) return;
        window.clearTimeout(timer.current);
        setCopied(success);
        if (success) timer.current = window.setTimeout(() => setCopied(false), 1500);
    };

    const label = t(copied ? 'codeCopied' : 'copyLink');
    return <Tooltip title={label} trigger={['hover', 'focus']} zIndex={1080}>
        <button type="button" className={`rag-citation-copy${copied ? ' is-copied' : ''}`} aria-label={label} onClick={copy} />
    </Tooltip>;
}

export function CitationBadgeView({ url, number, title, docName }: {
    url: string; number: number; title: string; docName: string;
}): JSX.Element {
    const anchor = useRef<HTMLSpanElement>(null);
    const badge = useRef<HTMLAnchorElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    const { t } = useTranslation('insightWebAgent');
    const timer = useRef<ReturnType<typeof setTimeout>>();
    const id = useId();
    const [point, setPoint] = useState<{ x: number; y: number }>();
    const cancelClose = (): void => { clearTimeout(timer.current); };
    const close = (): void => { cancelClose(); setPoint(undefined); };
    const scheduleClose = (): void => {
        cancelClose();
        timer.current = setTimeout(() => {
            // A mouse click can leave focus on the card or copy button after the pointer leaves.
            const focused = document.activeElement;
            if ((focused === badge.current || popup.current?.contains(focused)) && focused?.matches(':focus-visible')) return;
            close();
        }, 300);
    };
    const open = (x?: number, y?: number): void => {
        cancelClose();
        const rect = badge.current?.getBoundingClientRect();
        if (rect) setPoint({ x: x ?? rect.left, y: y ?? rect.bottom });
    };

    useLayoutEffect(() => {
        const element = anchor.current;
        if (!element) return undefined;
        let disposed = false;
        // text-top includes font leading; measure glyph ascent from the baseline instead.
        const measure = (): void => {
            if (disposed || !element.parentElement) return;
            const style = getComputedStyle(element.parentElement);
            const context = document.createElement('canvas').getContext('2d');
            if (context) {
                context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                const ascent = context.measureText('文字').actualBoundingBoxAscent;
                if (Number.isFinite(ascent) && ascent > 0) element.style.setProperty('--citation-ascent', `${ascent}px`);
            }
            element.style.width = `${badge.current?.getBoundingClientRect().width ?? 12}px`;
        };
        measure();
        void document.fonts?.ready.then(measure);
        document.fonts?.addEventListener('loadingdone', measure);
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        if (element.parentElement) observer?.observe(element.parentElement);
        window.addEventListener('resize', measure);
        return () => {
            disposed = true;
            observer?.disconnect();
            document.fonts?.removeEventListener('loadingdone', measure);
            window.removeEventListener('resize', measure);
        };
    }, [number]);

    useLayoutEffect(() => {
        if (!point || !popup.current) return;
        const element = popup.current;
        element.style.left = `${Math.max(12, Math.min(point.x - 12, window.innerWidth - element.offsetWidth - 12))}px`;
        element.style.top = `${Math.max(12, Math.min(point.y + 12, window.innerHeight - element.offsetHeight - 12))}px`;
    }, [point]);

    useEffect(() => {
        if (!point) return undefined;
        const dismiss = (): void => setPoint(undefined);
        const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') dismiss(); };
        const outside = (event: PointerEvent): void => {
            if (event.target instanceof Node && !anchor.current?.contains(event.target) && !popup.current?.contains(event.target)) dismiss();
        };
        window.addEventListener('scroll', dismiss, true);
        window.addEventListener('resize', dismiss);
        document.addEventListener('keydown', key);
        document.addEventListener('pointerdown', outside);
        return () => {
            window.removeEventListener('scroll', dismiss, true);
            window.removeEventListener('resize', dismiss);
            document.removeEventListener('keydown', key);
            document.removeEventListener('pointerdown', outside);
        };
    }, [point]);
    useEffect(() => () => clearTimeout(timer.current), []);

    const openSource = (event: React.MouseEvent<HTMLAnchorElement>): void => {
        const request = requestHostOpenLink(url, 'citation');
        if (!request) return;
        event.preventDefault();
        void request.then(accepted => {
            if (!accepted) showMessage('error', t('linkOpenFailed'));
        });
    };
    // React portal events bubble to this anchor, including context clicks on the copy button.
    return <span className="rag-citation-anchor" ref={anchor} onContextMenu={event => event.preventDefault()}>
        <a href={url} target="_blank" rel="noopener noreferrer" ref={badge} className={`rag-citation-badge${point ? ' is-open' : ''}`}
            aria-label={`${number}: ${docName}`} aria-controls={point ? id : undefined} aria-expanded={Boolean(point)}
            onMouseEnter={(event) => open(event.clientX, event.clientY)} onMouseLeave={scheduleClose}
            onFocus={() => open()} onBlur={scheduleClose}
            onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    popup.current?.querySelector('a')?.focus();
                }
            }}
            onClick={(event) => { event.preventDefault(); open(); }}>{number}</a>
        {point && createPortal(<div ref={popup} id={id} role="group" aria-label={docName} className="rag-citation-popup"
            onMouseEnter={cancelClose} onMouseLeave={scheduleClose} onFocus={cancelClose} onBlur={scheduleClose}>
            <a href={url} target="_blank" rel="noopener noreferrer" className="rag-citation-card" aria-label={title} onClick={openSource}>
                <span className="rag-citation-title" title={title}>{title}</span>
                <span className="rag-citation-url" title={url}>
                    <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
                        <circle cx="10" cy="10" r="8" /><ellipse cx="10" cy="10" rx="3.5" ry="8" />
                        <path d="M2 10h16M4 5.5h12M4 14.5h12" />
                    </svg><span>{url}</span>
                </span>
            </a>
            <CopyLinkButton key={url} url={url} />
        </div>, document.body)}
    </span>;
}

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
import styled from '@emotion/styled';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AriaAttributes, CSSProperties, FocusEventHandler, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { createImeCompositionTracker } from '../imeComposition';
import arrowDownIcon from '../icons/arrow-down.svg';
import checkIcon from '../icons/check.svg';
import deleteIcon from '../icons/delete.svg';

export interface AgentSelectOption {
    value: string;
    label: ReactNode;
    title?: string;
    detail?: string;
    group?: { id: string; label: string };
    icon?: ReactNode;
    disabled?: boolean;
    warning?: boolean;
    removal?: { label: string; disabledReason?: string };
}

interface AgentSelectProps {
    id?: string;
    'aria-label'?: string;
    'aria-invalid'?: AriaAttributes['aria-invalid'];
    'aria-describedby'?: string;
    onBlur?: FocusEventHandler<HTMLButtonElement>;
    dropdownZIndex?: number;
    value?: string;
    options: AgentSelectOption[];
    onChange: (value: string) => void;
    onRemove?: (value: string) => void;
    title?: ReactNode;
    footer?: ReactNode;
    placeholder?: ReactNode;
    className?: string;
    disabled?: boolean;
    compact?: boolean;
    triggerIcon?: ReactNode;
    showArrow?: boolean;
    dropdownWidth?: number;
    search?: { placeholder: string; noResultsText: string };
    topAction?: { label: string; onClick: () => void };
    placement?: 'top' | 'bottom';
}

interface DropdownPosition {
    top: number;
    left: number;
    maxOptionsHeight: number;
}

const DROPDOWN_GAP = 4;
const VIEWPORT_PADDING = 8;
const DEFAULT_OPTIONS_MAX_HEIGHT = 240;
const MIN_OPTIONS_HEIGHT = 56;

const Container = styled.div`
    position: relative;
    min-width: 0;

    .agent-select-trigger {
        width: 100%;
        height: 30px;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 4px;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        text-align: left;
        cursor: pointer;
    }

    .agent-select-trigger:hover,
    .agent-select-trigger.expanded {
        background: ${(props): string => props.theme.mode === 'dark'
            ? props.theme.agentWelcomeCardBackgroundColor
            : props.theme.bgColorLight};
    }

    .agent-select-trigger:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: 1px;
    }

    .agent-select-trigger:disabled {
        color: ${(props): string => props.theme.textColorDisabled};
        cursor: not-allowed;
    }

    .agent-select-trigger.compact {
        height: 28px;
        gap: 4px;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 2px 4px;
    }

    .agent-select-trigger-icon,
    .agent-select-option-icon {
        width: 20px;
        height: 20px;
        flex: 0 0 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .agent-select-option-icon {
        width: 16px;
        height: 16px;
        flex-basis: 16px;
    }

    .agent-select-trigger-icon img,
    .agent-select-trigger-icon [data-agent-icon],
    .agent-select-option-icon img,
    .agent-select-option-icon [data-agent-icon] {
        width: 100%;
        height: 100%;
        object-fit: contain;
    }

    .agent-select-label {
        min-width: 0;
        flex: 1 1 auto;
        overflow: hidden;
        color: inherit;
        font-size: 14px;
        line-height: 22px;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .agent-select-arrow {
        width: 16px;
        height: 16px;
        flex: 0 0 16px;
        opacity: 1;
        transform: rotate(0deg);
        transition: transform 0.15s ease;
        filter: ${(props): string => props.theme.mode === 'dark' ? 'invert(1)' : 'none'};
    }

    .agent-select-trigger.expanded .agent-select-arrow {
        transform: rotate(180deg);
    }

    .agent-select-dropdown {
        width: 240px;
        max-width: calc(100vw - 16px);
        box-sizing: border-box;
        position: fixed;
        z-index: 1000;
        display: grid;
        gap: 0;
        border: 0;
        border-radius: 12px;
        padding: 8px 4px 12px;
        background: ${(props): string => props.theme.mode === 'dark' ? props.theme.bgColorLight : props.theme.bgColor};
        box-shadow: ${(props): string => props.theme.mode === 'dark'
            ? props.theme.boxShadow
            : '0 12px 32px 4px rgba(0, 0, 0, 0.06), 0 8px 20px rgba(0, 0, 0, 0.12)'};
    }

    .agent-select-title {
        margin-bottom: 2px;
        padding: 4px 8px;
        border-radius: 4px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
        line-height: 20px;
    }

    .agent-select-top-action {
        margin: 0 4px 8px;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 8px;
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.primaryColor};
        font: inherit;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
    }

    .agent-select-top-action:hover {
        background: ${(props): string => props.theme.agentWelcomeCardBackgroundColor};
    }

    .agent-select-top-action:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: -2px;
    }

    .agent-select-search {
        min-width: 0;
        margin: 0 4px 8px;
        padding: 6px 8px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
        font: inherit;
        font-size: 13px;
    }

    .agent-select-search::placeholder {
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .agent-select-search:focus {
        outline: none;
        border-color: ${(props): string => props.theme.primaryColor};
    }

    .agent-select-empty {
        padding: 12px 8px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 13px;
    }

    .agent-select-options {
        display: grid;
        gap: 2px;
        max-height: min(240px, calc(100vh - 120px));
        overflow-x: hidden;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: ${(props): string => props.theme.scrollbarColor} transparent;
    }

    .agent-select-options::-webkit-scrollbar {
        width: 6px;
    }

    .agent-select-options::-webkit-scrollbar-thumb {
        border-radius: 3px;
        background: ${(props): string => props.theme.scrollbarColor};
    }

    .agent-select-options::-webkit-scrollbar-track {
        background: transparent;
    }

    .agent-select-option {
        width: 100%;
        height: 28px;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 4px;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 4px 8px;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        text-align: left;
        cursor: pointer;
    }

    .agent-select-group {
        min-width: 0;
    }

    .agent-select-group-heading {
        position: sticky;
        top: 0;
        z-index: 1;
        display: flex;
        gap: 8px;
        align-items: center;
        height: 28px;
        padding: 0 8px;
        background: ${(props): string => props.theme.mode === 'dark' ? props.theme.bgColorLight : props.theme.bgColor};
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
        font-weight: 600;
    }

    .agent-select-group-heading span {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    .agent-select-group-heading small {
        margin-left: auto;
        padding: 0 6px;
        border-radius: 8px;
        line-height: 16px;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        background: ${(props): string => props.theme.agentWelcomeCardBackgroundColor};
    }

    .agent-select-group + .agent-select-group {
        margin-top: 4px;
        border-top: 1px solid ${(props): string => props.theme.borderColorLight};
    }

    .agent-select-group .agent-select-option {
        padding-left: 16px;
    }

    .agent-select-detail {
        max-width: 50%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
    }

    .agent-select-option:hover,
    .agent-select-option.focused {
        background: ${(props): string => props.theme.agentWelcomeCardBackgroundColor};
    }

    .agent-select-option.selected {
        background: ${(props): string => props.theme.mode === 'dark'
            ? 'rgba(82, 145, 255, 0.16)'
            : 'rgba(46, 83, 250, 0.12)'};
    }

    .agent-select-trigger.warning,
    .agent-select-option.warning {
        color: ${(props): string => props.theme.colorPalette?.coral ?? '#ED6F21'};
    }

    .agent-select-option[aria-disabled='true'],
    .agent-select-option:disabled {
        color: ${(props): string => props.theme.textColorDisabled};
        cursor: not-allowed;
    }

    .agent-select-remove {
        width: 22px;
        height: 22px;
        flex: 0 0 22px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 4px;
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        cursor: pointer;
    }

    .agent-select-remove:hover:not(:disabled) {
        color: ${(props): string => props.theme.dangerColor};
        background: ${(props): string => props.theme.bgColorDark};
    }

    .agent-select-remove:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    .agent-select-remove:focus-visible,
    .agent-select-option:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: -2px;
    }

    .agent-select-remove-icon {
        width: 16px;
        height: 16px;
        background: currentColor;
        mask: url(${deleteIcon}) center / contain no-repeat;
    }

    .agent-select-option-check {
        width: 16px;
        height: 16px;
        flex: 0 0 16px;
        margin-left: auto;
        filter: ${(props): string => props.theme.mode === 'dark'
            ? 'invert(49%) sepia(98%) saturate(3390%) hue-rotate(199deg) brightness(103%) contrast(101%)'
            : 'invert(42%) sepia(96%) saturate(4111%) hue-rotate(213deg) brightness(101%) contrast(102%)'};
    }

    .agent-select-footer {
        margin-top: 8px;
        padding: 0 8px;
    }
`;

export const AgentSelect = ({
    id,
    'aria-label': ariaLabel,
    'aria-invalid': ariaInvalid,
    'aria-describedby': ariaDescribedBy,
    onBlur,
    dropdownZIndex,
    value,
    options,
    onChange,
    onRemove,
    title,
    footer,
    placeholder,
    className,
    disabled = false,
    compact = false,
    triggerIcon,
    showArrow = true,
    dropdownWidth = 240,
    search,
    topAction,
    placement = 'bottom',
}: AgentSelectProps): JSX.Element => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [focusedIndex, setFocusedIndex] = useState(-1);
    const [dropdownPosition, setDropdownPosition] = useState<DropdownPosition | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const optionsRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const ime = useRef(createImeCompositionTracker()).current;
    const listboxId = useId();
    const selectedOption = options.find((option) => option.value === value);
    const displayedIcon = triggerIcon ?? selectedOption?.icon;
    const selectedTitle = selectedOption?.title
        ?? (typeof selectedOption?.label === 'string' ? selectedOption.label : undefined);
    const searchable = Boolean(search);
    const positioned = Boolean(dropdownPosition);
    const sections = useMemo(() => {
        const keyword = searchable ? query.trim().toLowerCase() : '';
        const filtered = keyword
            ? options.filter((option) => [option.value, option.title, option.group?.label, typeof option.label === 'string' ? option.label : '']
                .some((text) => text?.toLowerCase().includes(keyword)))
            : options;
        const groups = new Map<string | undefined, AgentSelectOption[]>();
        for (const option of filtered) {
            const id = option.group?.id;
            const items = groups.get(id) ?? [];
            items.push(option);
            groups.set(id, items);
        }
        return Array.from(groups.values());
    }, [options, query, searchable]);
    // Focus indices follow rendered rows; headings never participate in keyboard selection.
    const visibleOptions = useMemo(() => sections.flat(), [sections]);

    useEffect(() => {
        if (!open) {
            setQuery('');
            ime.reset();
        }
    }, [open]);

    useEffect(() => {
        if (open && searchable && positioned) searchRef.current?.focus({ preventScroll: true });
    }, [open, searchable, positioned]);

    useEffect(() => {
        if (!open || !searchable) return;
        const selectedIndex = visibleOptions.findIndex((option) => option.value === value && !option.disabled);
        setFocusedIndex(selectedIndex >= 0 ? selectedIndex : visibleOptions.findIndex((option) => !option.disabled));
        if (optionsRef.current) optionsRef.current.scrollTop = 0;
    }, [open, options, query, searchable, visibleOptions, value]);

    useEffect(() => {
        if (!open) return;
        const handlePointerDown = (event: PointerEvent): void => {
            const target = event.target as Node;
            if (!containerRef.current?.contains(target) && !dropdownRef.current?.contains(target)) setOpen(false);
        };
        document.addEventListener('pointerdown', handlePointerDown);
        return () => document.removeEventListener('pointerdown', handlePointerDown);
    }, [open]);

    useLayoutEffect(() => {
        if (!open) return;
        let frameId = 0;
        const updatePosition = (): void => {
            cancelAnimationFrame(frameId);
            frameId = requestAnimationFrame(() => {
                const triggerElement = triggerRef.current;
                const dropdownElement = dropdownRef.current;
                const optionsElement = optionsRef.current;
                if (!triggerElement || !dropdownElement || !optionsElement) return;

                const triggerRect = triggerElement.getBoundingClientRect();
                const dropdownWidth = dropdownElement.offsetWidth;
                const chromeHeight = dropdownElement.offsetHeight - optionsElement.offsetHeight;
                const spaceAbove = triggerRect.top - DROPDOWN_GAP - VIEWPORT_PADDING;
                const spaceBelow = window.innerHeight - triggerRect.bottom - DROPDOWN_GAP - VIEWPORT_PADDING;
                const preferredSpace = placement === 'top' ? spaceAbove : spaceBelow;
                const alternateSpace = placement === 'top' ? spaceBelow : spaceAbove;
                const opensOnTop = preferredSpace >= MIN_OPTIONS_HEIGHT + chromeHeight || preferredSpace >= alternateSpace
                    ? placement === 'top'
                    : placement !== 'top';
                const availableHeight = opensOnTop ? spaceAbove : spaceBelow;
                const maxOptionsHeight = Math.max(
                    MIN_OPTIONS_HEIGHT,
                    Math.min(DEFAULT_OPTIONS_MAX_HEIGHT, availableHeight - chromeHeight),
                );
                const dropdownHeight = chromeHeight + Math.min(optionsElement.scrollHeight, maxOptionsHeight);
                const idealLeft = triggerRect.left;
                const left = Math.min(
                    Math.max(VIEWPORT_PADDING, idealLeft),
                    Math.max(VIEWPORT_PADDING, window.innerWidth - dropdownWidth - VIEWPORT_PADDING),
                );
                const top = opensOnTop
                    ? Math.max(VIEWPORT_PADDING, triggerRect.top - DROPDOWN_GAP - dropdownHeight)
                    : Math.min(window.innerHeight - VIEWPORT_PADDING - dropdownHeight, triggerRect.bottom + DROPDOWN_GAP);

                setDropdownPosition((current) => current
                    && current.top === top
                    && current.left === left
                    && current.maxOptionsHeight === maxOptionsHeight
                    ? current
                    : { top, left, maxOptionsHeight });
            });
        };

        updatePosition();
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        const resizeObserver = typeof ResizeObserver === 'undefined'
            ? undefined
            : new ResizeObserver(updatePosition);
        if (triggerRef.current) resizeObserver?.observe(triggerRef.current);
        if (dropdownRef.current) resizeObserver?.observe(dropdownRef.current);

        return () => {
            cancelAnimationFrame(frameId);
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
            resizeObserver?.disconnect();
        };
    }, [footer, open, visibleOptions.length, placement, title, dropdownWidth, searchable, topAction?.label]);

    useEffect(() => {
        if (!open || !dropdownPosition) return;
        const frameId = requestAnimationFrame(() => {
            const optionsElement = optionsRef.current;
            const selectedElement = optionsRef.current?.querySelector<HTMLElement>('.focused')
                ?? optionsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
            if (!optionsElement || !selectedElement) return;
            const optionTop = selectedElement.getBoundingClientRect().top - optionsElement.getBoundingClientRect().top + optionsElement.scrollTop;
            const optionBottom = optionTop + selectedElement.offsetHeight;
            const heading = selectedElement.closest('.agent-select-group')?.querySelector<HTMLElement>('.agent-select-group-heading');
            const visibleTop = optionTop - (heading?.offsetHeight ?? 0);
            if (visibleTop < optionsElement.scrollTop) optionsElement.scrollTop = visibleTop;
            if (optionBottom > optionsElement.scrollTop + optionsElement.clientHeight) {
                optionsElement.scrollTop = optionBottom - optionsElement.clientHeight;
            }
        });
        return () => cancelAnimationFrame(frameId);
    }, [dropdownPosition, focusedIndex, open, value, visibleOptions]);

    const closeAndSelect = (option: AgentSelectOption): void => {
        if (option.disabled) return;
        onChange(option.value);
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
    };

    const moveFocus = (offset: number): void => {
        if (!visibleOptions.length) return;
        let nextIndex = focusedIndex;
        for (let count = 0; count < visibleOptions.length; count += 1) {
            nextIndex = nextIndex < 0 ? (offset > 0 ? 0 : visibleOptions.length - 1)
                : (nextIndex + offset + visibleOptions.length) % visibleOptions.length;
            if (!visibleOptions[nextIndex].disabled) {
                setFocusedIndex(nextIndex);
                return;
            }
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
        if (ime.shouldIgnoreShortcut(event)) return;
        if (ime.consumeSuppressedEnter(event)) {
            event.preventDefault();
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
            return;
        }
        if (event.key === 'Tab' && event.target === searchRef.current && !onRemove && !topAction) {
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) setOpen(true);
            moveFocus(event.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (event.key === 'Enter' && open) {
            event.preventDefault();
            if (visibleOptions[focusedIndex]) closeAndSelect(visibleOptions[focusedIndex]);
        }
    };

    const dropdownStyle: CSSProperties = dropdownPosition
        ? { top: dropdownPosition.top, left: dropdownPosition.left }
        : { top: 0, left: 0, visibility: 'hidden' };

    const renderOption = (option: AgentSelectOption, index: number): JSX.Element => {
        const selected = option.value === value;
        // Only removal-enabled selects need a non-button option container.
        const Option = onRemove ? 'div' : 'button';
        return (
            <Option
                aria-selected={selected}
                aria-label={onRemove ? option.title ?? (typeof option.label === 'string' ? option.label : undefined) : undefined}
                aria-disabled={onRemove ? Boolean(option.disabled) : undefined}
                className={`agent-select-option ${selected ? 'selected' : ''} ${focusedIndex === index ? 'focused' : ''} ${option.warning ? 'warning' : ''}`}
                disabled={onRemove ? undefined : option.disabled}
                tabIndex={onRemove ? option.disabled ? -1 : 0 : undefined}
                id={`${listboxId}-${index}`}
                key={option.value}
                onClick={() => closeAndSelect(option)}
                onFocus={onRemove ? () => setFocusedIndex(index) : undefined}
                onMouseEnter={() => setFocusedIndex(index)}
                onMouseDown={searchable ? (event: MouseEvent<HTMLElement>) => event.preventDefault() : undefined}
                onKeyDown={onRemove
                    ? (event: KeyboardEvent<HTMLElement>) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === ' ' && !ime.shouldIgnoreShortcut(event)) {
                            event.preventDefault();
                            closeAndSelect(option);
                        } else handleKeyDown(event);
                    }
                    : undefined}
                role="option"
                title={option.title}
                type={onRemove ? undefined : 'button'}
            >
                {option.icon ? <span aria-hidden="true" className="agent-select-option-icon">{option.icon}</span> : null}
                <span
                    className="agent-select-label"
                    title={option.title ?? (typeof option.label === 'string' ? option.label : undefined)}
                >
                    {option.label}
                </span>
                {option.detail && <span className="agent-select-detail" title={option.detail}>{option.detail}</span>}
                {selected ? <img aria-hidden="true" className="agent-select-option-check" src={checkIcon} /> : null}
                {onRemove && option.removal && <button
                    aria-label={option.removal.label}
                    className="agent-select-remove"
                    disabled={disabled || Boolean(option.disabled) || Boolean(option.removal.disabledReason)}
                    title={option.removal.disabledReason ?? option.removal.label}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (disabled || Boolean(option.disabled) || option.removal?.disabledReason) return;
                        onRemove(option.value);
                        // Keep the list open and restore a stable focus after removing this button.
                        (searchRef.current ?? triggerRef.current)?.focus({ preventScroll: true });
                    }}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                        else handleKeyDown(event);
                    }}
                    type="button"
                >
                    <span aria-hidden="true" className="agent-select-remove-icon" />
                </button>}
            </Option>
        );
    };

    let rowIndex = 0;
    const dropdown = open ? createPortal(
        <Container>
            <div className="agent-select-dropdown" ref={dropdownRef} style={{ ...dropdownStyle, width: dropdownWidth, zIndex: dropdownZIndex }}>
                {title ? <div className="agent-select-title">{title}</div> : null}
                {topAction ? <button
                    className="agent-select-top-action"
                    onClick={() => {
                        setOpen(false);
                        topAction.onClick();
                    }}
                    type="button"
                ><span aria-hidden="true">+ </span>{topAction.label}</button> : null}
                {search ? <input
                    aria-label={search.placeholder}
                    aria-controls={listboxId}
                    aria-expanded="true"
                    aria-autocomplete="list"
                    aria-activedescendant={visibleOptions[focusedIndex] ? `${listboxId}-${focusedIndex}` : undefined}
                    className="agent-select-search"
                    onChange={(event) => setQuery(event.target.value)}
                    onCompositionEnd={ime.onCompositionEnd}
                    onCompositionStart={ime.onCompositionStart}
                    onCompositionUpdate={ime.onCompositionUpdate}
                    onKeyDown={handleKeyDown}
                    placeholder={search.placeholder}
                    ref={searchRef}
                    role="combobox"
                    value={query}
                /> : null}
                <div
                    aria-activedescendant={visibleOptions[focusedIndex] ? `${listboxId}-${focusedIndex}` : undefined}
                    className="agent-select-options"
                    id={listboxId}
                    ref={optionsRef}
                    role="listbox"
                    style={dropdownPosition ? { maxHeight: dropdownPosition.maxOptionsHeight } : undefined}
                >
                    {sections.map((items) => {
                        const group = items[0].group;
                        const rows = items.map((option) => renderOption(option, rowIndex++));
                        if (!group) return rows;
                        return (
                            <div className="agent-select-group" role="group" aria-label={group.label} key={group.id}>
                                <div className="agent-select-group-heading" aria-hidden="true" title={group.label}>
                                    <span>{group.label}</span><small>{items.length}</small>
                                </div>
                                {rows}
                            </div>
                        );
                    })}
                </div>
                {search && !visibleOptions.length ? <div className="agent-select-empty" role="status">{search.noResultsText}</div> : null}
                {footer ? <div className="agent-select-footer" onClick={() => setOpen(false)}>{footer}</div> : null}
            </div>
        </Container>,
        document.body,
    ) : null;

    return (
        <Container className={className} ref={containerRef}>
            <button
                id={id}
                aria-label={ariaLabel}
                aria-invalid={ariaInvalid}
                aria-describedby={ariaDescribedBy}
                onBlur={onBlur}
                aria-controls={open ? listboxId : undefined}
                aria-expanded={open}
                aria-haspopup="listbox"
                className={`agent-select-trigger ${compact ? 'compact' : ''} ${open ? 'expanded' : ''} ${selectedOption?.warning ? 'warning' : ''}`}
                disabled={disabled}
                onClick={() => {
                    setDropdownPosition(null);
                    setOpen((current) => !current);
                    setFocusedIndex(Math.max(0, options.findIndex((option) => option.value === value)));
                }}
                onKeyDown={handleKeyDown}
                ref={triggerRef}
                type="button"
            >
                {displayedIcon ? <span aria-hidden="true" className="agent-select-trigger-icon">{displayedIcon}</span> : null}
                <span className="agent-select-label" title={selectedTitle}>{selectedOption?.label ?? placeholder}</span>
                {showArrow ? <img aria-hidden="true" className="agent-select-arrow" src={arrowDownIcon} /> : null}
            </button>
            {dropdown}
        </Container>
    );
};

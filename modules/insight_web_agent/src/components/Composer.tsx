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
import type { KeyboardEvent } from 'react';
import { ArrowUpOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@insight/lib/components';
import { createImeCompositionTracker, isImeKeyEvent } from '../imeComposition';
import type { AvailableCommand, AvailableSkill, ConfigOption, ContextUsage } from '../types';
import { useChatState } from '../hooks/useChatState';
import arrowDownIcon from '../icons/arrow-down.svg';
import closeIcon from '../icons/close.svg';
import stopIcon from '../icons/stop.svg';
import agentIcon from '../icons/agent.svg';
import modelIcon from '../icons/model.svg';
import effortIcon from '../icons/effort.svg';
import { effortLabel, flattenConfigValues, getEffortConfig, getModeConfig, getModelConfig } from '../sessionOptions';
import { modelDisplayOptions, type ModelOption } from '../modelDisplayName';
import { CommandChip, CompletionIcon, findLeadingCompletion, getCompletionItems, type CompletionItem } from './CommandChip';
import { atomicRange } from '../selectionText';
import { SelectionOverlay } from './SelectionChips';
import { GuideLabel } from './GuideLabel';
import { AgentSelect } from './AgentSelect';

const Container = styled.div`
    display: grid;
    gap: 8px;
    padding: 0 16px 16px;
    background: ${(props): string => props.theme.bgColor};

    .composer-box {
        --composer-surface: ${(props): string => props.theme.bgColor};
        --composer-blue: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.colorPalette?.royalblue ?? props.theme.primaryColor
        : props.theme.primaryColor};
        --composer-purple: ${(props): string => props.theme.mode === 'dark' ? '#6A29AB' : '#6D47F5'};
        --border-saturation: ${(props): string => props.theme.mode === 'dark' ? '60%' : '100%'};
        --composer-border-width: 1px;
        position: relative;
        z-index: 1;
        min-height: 124px;
        display: grid;
        grid-template-rows: auto auto;
        gap: 10px;
        border: var(--composer-border-width) solid ${(props): string => props.theme.mode === 'dark'
        ? 'rgba(255, 255, 255, 0.12)'
        : props.theme.borderColorExtraLight};
        border-radius: 24px;
        padding: 12px 14px 12px;
        background: var(--composer-surface) padding-box;
        transition: box-shadow 100ms ease-out;
    }

    .composer-box[data-input-focused='true'] {
        border-color: transparent;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--composer-blue) 8%, transparent);
    }

    .composer-box[data-input-focused='true']::before {
        content: '';
        position: absolute;
        inset: calc(-1 * var(--composer-border-width));
        padding: 1.5px;
        border-radius: inherit;
        pointer-events: none;
        background: linear-gradient(90deg,
            color-mix(in srgb, var(--composer-blue) var(--border-saturation), var(--composer-surface)),
            color-mix(in srgb, var(--composer-purple) var(--border-saturation), var(--composer-surface)));
        mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
        mask-composite: exclude;
    }

    .composer-flow {
        position: absolute;
        top: calc(var(--composer-border-width) / -2);
        left: calc(var(--composer-border-width) / -2);
        width: calc(100% + var(--composer-border-width));
        height: calc(100% + var(--composer-border-width));
        overflow: visible;
        pointer-events: none;
        opacity: 0;
        transition: opacity 200ms cubic-bezier(0.4, 0, 0.2, 1);
    }

    .composer-box[data-input-focused='true'] .composer-flow {
        display: none;
    }

    .composer-flow rect {
        fill: none;
        stroke: white;
        stroke-linecap: round;
    }

    .composer-flow-halo {
        stroke-width: 5;
        stroke-dasharray: 22 28;
        opacity: 0.09;
    }

    .composer-flow-core {
        stroke-width: 1.6;
        stroke-dasharray: 10 40;
        opacity: 0.44;
    }

    .composer-box[data-flowing='true'] .composer-flow {
        opacity: ${(props): number => props.theme.mode === 'dark' ? 0.24 : 1};
    }

    .composer-box[data-flowing='true'] .composer-flow rect {
        animation: composer-border-flow 2.1s linear infinite;
    }

    .composer-box[data-flowing='true'] .composer-flow-core {
        animation-delay: -0.126s;
    }

    @keyframes composer-border-flow {
        from { stroke-dashoffset: 0; }
        to { stroke-dashoffset: -100; }
    }

    @media (prefers-reduced-motion: reduce) {
        .composer-flow { display: none; }
        .composer-box[data-flowing='true'] .composer-flow rect { animation: none; }
    }

    .composer-box.has-attachments {
        grid-template-rows: auto auto auto;
    }

    .attachments {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .attachment {
        position: relative;
        min-width: 0;
        display: grid;
        padding: 0;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 0;
        cursor: pointer;
    }

    .attachment:hover {
        border-color: ${(props): string => props.theme.primaryColor};
    }

    .attachment img {
        width: 44px;
        height: 44px;
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        object-fit: cover;
    }

    .attachment-remove {
        position: absolute;
        top: -6px;
        right: -6px;
        width: 16px;
        height: 16px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 12px;
        line-height: 1;
    }

    .queue-preview {
        display: grid;
        overflow: hidden;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: 16px;
        padding: 10px 12px;
        background: ${(props): string => props.theme.bgColor};
    }

    .queue-preview.collapsed {
        position: relative;
        z-index: 0;
        margin: 0 12px -18px;
        padding-top: 6px;
        padding-bottom: 14px;
        background: color-mix(in srgb, ${(props): string => props.theme.bgColorLight} 45%, ${(props): string => props.theme.bgColor} 55%);
    }

    .queue-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        min-height: 28px;
        gap: 12px;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
    }

    .queue-toggle {
        min-width: 0;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        border: 0;
        padding: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }

    .queue-chevron {
        width: 16px;
        height: 16px;
        flex: 0 0 16px;
        background: currentColor;
        -webkit-mask: url(${arrowDownIcon}) center / contain no-repeat;
        mask: url(${arrowDownIcon}) center / contain no-repeat;
        transition: transform 0.18s ease;
    }

    .queue-toggle[aria-expanded='false'] .queue-chevron {
        transform: rotate(-90deg);
    }

    .queue-title {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .queue-clear {
        flex: 0 0 auto;
        border: 0;
        padding: 4px;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 13px;
        cursor: pointer;
    }

    .queue-list {
        display: grid;
        gap: 2px;
        padding-top: 6px;
    }

    .queue-item {
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 34px;
        padding: 4px 6px;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
        transition: background 0.15s ease;
    }

    .queue-item:hover {
        background: ${(props): string => props.theme.primaryColorLight5};
    }

    .queue-index {
        width: 8px;
        height: 8px;
        flex: 0 0 8px;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: ${(props): string => props.theme.borderColorHover};
    }

    .queue-text {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .queue-remove {
        width: 24px;
        height: 24px;
        flex: 0 0 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        cursor: pointer;
    }

    .queue-remove-icon {
        width: 10px;
        height: 10px;
        background: currentColor;
        -webkit-mask: url(${closeIcon}) center / contain no-repeat;
        mask: url(${closeIcon}) center / contain no-repeat;
    }

    .queue-remove:hover,
    .queue-clear:hover {
        color: ${(props): string => props.theme.primaryColor};
    }

    /* Overlay and caret measurements must use the textarea's text metrics. */
    .draft-chip,
    .selection-overlay,
    .draft-line-probe,
    textarea {
        font: inherit;
        font-size: 14px;
        line-height: 20px;
        letter-spacing: normal;
        text-rendering: auto;
    }

    textarea {
        display: block;
        width: 100%;
        box-sizing: border-box;
        min-height: 60px;
        max-height: 160px;
        resize: none;
        border: 0;
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        outline: none;
    }

    textarea::placeholder {
        color: ${(props): string => props.theme.textColorPlaceholder};
    }

    .actions {
        display: flex;
        align-items: center;
        align-self: end;
        gap: 12px;
        min-width: 0;
    }

    .actions.with-effort {
        gap: clamp(3px, 1.4vw, 10px);
    }

    .effort-picker {
        flex: 0 0 auto;
        max-width: min(108px, 34vw);
    }

    .command-wrap {
        min-height: 0;
    }

    .draft-editor {
        position: relative;
        overflow: hidden;
        --chip-leading: 20px;
        --chip-trailing: 4px;
    }

    .selection-overlay {
        position: absolute;
        inset: 0 auto auto 0;
        width: 100%;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        pointer-events: none;
        color: ${props => props.theme.textColorPrimary};
    }

    .draft-editor.has-selections textarea {
        position: relative;
        color: transparent;
        caret-color: ${props => props.theme.textColorPrimary};
    }

    .draft-editor[data-chip-fits='true']:has(.draft-chip) :is(textarea, .draft-line-probe, .selection-overlay) {
        text-indent: calc(var(--chip-leading) + var(--chip-trailing));
    }

    .draft-line-probe {
        position: absolute;
        visibility: hidden;
        width: 100%;
        white-space: pre-wrap;
        overflow-wrap: break-word;
    }

    .draft-editor[data-chip-fits='true']:has(.draft-chip[data-selection='start']) textarea {
        caret-color: transparent;
    }

    .draft-chip {
        position: absolute;
        inset: 0 auto auto 0;
        background: var(--composer-surface);
        color: var(--composer-blue);
        white-space: pre;
        pointer-events: none;
    }

    /* The textarea's first character is indented under the label. Show its start caret at the label's edge. */
    .draft-chip[data-selection='start']::after {
        position: absolute;
        inset-block: 2px;
        inset-inline-start: 0;
        width: 1px;
        background: ${(props): string => props.theme.textColorPrimary};
        content: '';
    }

    .draft-chip[data-selection='selected'] .command-chip {
        color: HighlightText;
        background: Highlight;
    }

    .draft-editor[data-chip-fits='false'] .draft-chip {
        visibility: hidden;
    }

    .command-menu {
        position: absolute;
        inset-inline: -1px;
        bottom: calc(100% + 5px);
        z-index: 10;
        max-height: min(300px, 40vh);
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        padding: 4px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: 16px;
        background: ${(props): string => props.theme.bgColor};
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
    }

    .command-item {
        width: 100%;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        border: 0;
        border-radius: 12px;
        padding: 6px 10px;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        font: inherit;
        font-size: 14px;
        line-height: 20px;
        text-align: left;
        cursor: pointer;
    }

    .command-item.active {
        background: ${(props): string => props.theme.bgColorLight};
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .command-item .command-icon {
        flex: none;
        font-size: 16px;
    }

    .command-name,
    .command-description {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .command-name {
        flex: 0 0 auto;
        max-width: 65%;
        font-weight: 500;
    }

    .command-name:last-child {
        max-width: none;
        flex-shrink: 1;
    }

    .command-description {
        color: color-mix(in srgb, ${(props): string => props.theme.textColorSecondary} 82%, ${(props): string => props.theme.bgColor});
        font-size: 13px;
    }

    .model-picker {
        flex: 0 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 5px;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 13px;
    }

    .config-picker {
        width: fit-content;
        max-width: 38vw;
        flex: 0 1 auto;
    }

    .config-picker .agent-select-label {
        font-size: 13px;
        line-height: 20px;
    }

    .config-picker .agent-select-trigger-icon {
        width: 16px;
        height: 16px;
        flex-basis: 16px;
    }

    .config-picker-icon {
        width: 100%;
        height: 100%;
        background: currentColor;
        mask-size: contain;
        mask-repeat: no-repeat;
        mask-position: center;
    }

    .shortcut-hint {
        flex: 1 1 auto;
    }

    .context-usage {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 11px;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        cursor: default;
    }

    .context-usage-ring {
        width: 18px;
        height: 18px;
        flex: 0 0 18px;
        display: block;
    }

    .context-usage-ring-track {
        stroke: ${(props): string => props.theme.borderColorLight};
    }

    .context-usage-ring-value {
        stroke: ${(props): string => props.theme.primaryColor};
        transition: stroke-dashoffset 0.3s ease, stroke 0.3s ease;
    }

    .context-usage-ring-value.warning {
        stroke: ${(props): string => props.theme.warningColor};
    }

    .context-usage-ring-value.blocked {
        stroke: ${(props): string => props.theme.dangerColor};
    }

    .send-button {
        width: 30px;
        height: 30px;
        flex: 0 0 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 50%;
        cursor: pointer;
    }

    .send-button {
        background: ${(props): string => props.theme.primaryColor};
        color: #ffffff;
        font-size: 17px;
        transition: transform 0.18s ease, background 0.18s ease;
    }

    .send-button:hover {
        background: ${(props): string => props.theme.primaryColorHover};
        transform: translateY(-1px);
    }

    .send-button.executing {
        background: ${(props): string => props.theme.mode === 'dark' ? props.theme.bgColorLight : props.theme.bgColorDark};
        color: ${(props): string => props.theme.mode === 'dark' ? props.theme.textColorPrimary : '#191919'};
        transform: none;
    }

    .send-button.executing:hover {
        background: ${(props): string => props.theme.mode === 'dark' ? props.theme.bgColorLighter : props.theme.bgColorLight};
        transform: none;
    }

    .stop-icon {
        width: 18px;
        height: 18px;
        display: block;
        background: currentColor;
        -webkit-mask: url(${stopIcon}) center / contain no-repeat;
        mask: url(${stopIcon}) center / contain no-repeat;
    }

    .send-button:disabled {
        cursor: not-allowed;
        opacity: 0.55;
        transform: none;
    }

`;

export const Composer = (): JSX.Element => {
    const ime = useRef(createImeCompositionTracker()).current;
    const commandMenuRef = useRef<HTMLDivElement>(null);
    const activeCommandRef = useRef<HTMLButtonElement>(null);
    const commandMenuId = useId();
    const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
    const [insertedItem, setInsertedItem] = useState<CompletionItem>();
    const chipRef = useRef<HTMLSpanElement>(null);
    const [chipSelection, setChipSelection] = useState<'start' | 'selected'>();
    const [queueExpanded, setQueueExpanded] = useState(true);
    const { t } = useTranslation('insightWebAgent');
    const {
        composerChips = [], hasDraftChips, composition, undoSelectionEdit, redoSelectionEdit, canUndoSelection, canRedoSelection, recoverSelection, checkingAcceptance,
        sessionLoading, sessionLoadFailed, setEffort, updatingConfig, welcomeGuide, selectWelcomePrompt,
        activeAgentName, agentInfo, addImages, availableCommands, availableSkills, browsingInputHistory, moveInputHistory, cancelMessage, clearQueuedPrompts, composerRef, configOptions, configOptionsLoading, contextUsage, currentSessionId, images, input, pendingPrompt, queuedCount, queuedPrompts, removeImage, removeQueuedPrompt, sendMessage, setInput, setMode, setModel,
    } = useChatState();
    const [typedDuringReply, setTypedDuringReply] = useState(false);
    const [inputFocused, setInputFocused] = useState(false);
    const draftChip = insertedItem && findLeadingCompletion(input, [insertedItem]);
    const chip = browsingInputHistory && input.startsWith('/')
        ? findLeadingCompletion(input, getCompletionItems(availableCommands, availableSkills))
        : draftChip;
    const chipEnd = chip ? chip.name.length + 1 : 0;
    useEffect(() => {
        if (!browsingInputHistory && !draftChip) setInsertedItem(undefined);
    }, [draftChip, browsingInputHistory]);
    useEffect(() => {
        setTypedDuringReply(false);
    }, [currentSessionId, pendingPrompt]);
    useLayoutEffect(() => {
        const textarea = composerRef?.current;
        if (!textarea) return undefined;
        const resize = (): void => {
            const badge = chipRef.current;
            if (badge) {
                // Show native text when the command is too wide for a single-line badge.
                badge.parentElement?.setAttribute('data-chip-fits', String(badge.offsetWidth <= textarea.clientWidth));
                badge.style.transform = `translateY(${-textarea.scrollTop}px)`;
            }
            textarea.style.height = 'auto';
            const { minHeight, maxHeight } = getComputedStyle(textarea);
            const height = Math.max(parseFloat(minHeight), Math.min(textarea.scrollHeight, parseFloat(maxHeight)));
            textarea.style.height = `${height}px`;
            textarea.style.overflowY = textarea.scrollHeight > height ? 'auto' : 'hidden';
        };
        resize();
        if (typeof ResizeObserver === 'undefined') return undefined;
        let previousWidth = textarea.getBoundingClientRect().width;
        let frame: number | undefined;
        const observer = new ResizeObserver(entries => {
            const width = entries[entries.length - 1]?.contentRect.width ?? textarea.getBoundingClientRect().width;
            if (Math.abs(width - previousWidth) < 0.01) return;
            previousWidth = width;
            if (frame !== undefined) return;
            frame = requestAnimationFrame(() => {
                frame = undefined;
                resize();
            });
        });
        observer.observe(textarea);
        return () => {
            if (frame !== undefined) cancelAnimationFrame(frame);
            observer.disconnect();
        };
    }, [composerRef, input, chip]);
    const modelConfig = getModelConfig(configOptions);
    const modelOptions = useMemo(() => modelDisplayOptions(flattenConfigValues(modelConfig?.options ?? []),
        agentInfo?.name ?? activeAgentName), [modelConfig, agentInfo?.name, activeAgentName]);
    const modeConfig = getModeConfig(configOptions);
    const modeOptionTitles: Record<string, string> = activeAgentName === 'msinsight-native'
        ? {
            ask: t('permissionAskDescription'),
            'full-access': t('permissionFullAccessDescription'),
        }
        : {};
    const modeOptions = flattenConfigValues(modeConfig?.options ?? []).map((option) => ({
        ...option,
        title: modeOptionTitles[option.value],
    }));
    const sessionUnavailable = sessionLoading || sessionLoadFailed;
    const busy = configOptionsLoading || updatingConfig || sessionUnavailable;
    const modelPicker = createConfigPicker(modelConfig, modelOptions, pendingPrompt || busy, setModel, modelIcon, {
        placeholder: t('searchModels'), noResultsText: t('noMatchingModels'),
    });
    const modePicker = createConfigPicker(modeConfig, modeOptions, busy, setMode, agentIcon);
    const effort = getEffortConfig(configOptions);
    const levels = flattenConfigValues(effort?.options ?? []).map(({ value, name, description }) => {
        const label = effortLabel(value, name);
        return { value, label, title: description ?? `${t('thinkingEffort')}: ${label}` };
    });
    const currentLevel = levels.find(level => level.value === effort?.currentValue);
    const showEffort = currentLevel && levels.length > 1;
    const commandQuery = browsingInputHistory || draftChip ? undefined : getCommandQuery(input);
    const commandMatches = getCompletionMatches(availableCommands, availableSkills, commandQuery);
    const showCommandMenu = commandQuery !== undefined && commandMatches.length > 0;
    const commandMatchesKey = JSON.stringify(commandMatches.map((item) => [item.kind, item.name]));
    const activeCommandIndex = Math.min(selectedCommandIndex, Math.max(0, commandMatches.length - 1));
    useEffect(() => {
        setSelectedCommandIndex(0);
    }, [commandQuery, commandMatchesKey]);
    useEffect(() => {
        const menu = commandMenuRef.current;
        const item = activeCommandRef.current;
        if (!menu || !item) return;
        if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
        else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
            menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
        }
    }, [activeCommandIndex, commandMatchesKey]);
    const hasDraft = Boolean(welcomeGuide || input.trim() || images.length);
    const showStop = pendingPrompt && !hasDraft;
    const markDraftEdited = (): void => {
        if (pendingPrompt) setTypedDuringReply(true);
    };
    const insertCompletion = (item: CompletionItem): void => {
        markDraftEdited();
        setInsertedItem(item);
        setChipSelection(undefined);
        setInput(`/${item.name} `);
    };
    const submitOrCancel = (): void => {
        if (showStop) {
            cancelMessage();
            return;
        }
        if (ime.isComposing()) return;
        sendMessage();
        const textarea = composerRef?.current;
        if (textarea && document.activeElement !== textarea) {
            textarea.focus({ preventScroll: true });
        }
    };

    const replacedRange = useRef<[number, number]>();
    const handledComposition = useRef<Event>();
    const structuredHistory = hasDraftChips === true || composerChips.length > 0 || canUndoSelection === true || canRedoSelection === true;
    const commitInput = (text: string): void => {
        const range = replacedRange.current;
        replacedRange.current = undefined;
        if (range) setInput(text, range);
        else setInput(text);
    };
    const replaySelection = (redo: boolean): void => {
        ime.reset();
        replacedRange.current = undefined;
        const replay = redo ? redoSelectionEdit : undoSelectionEdit;
        if (replay?.()) markDraftEdited();
        else if (composerRef.current && composerRef.current.value !== input) composerRef.current.value = input;
    };

    const guardSelection = (textarea: HTMLTextAreaElement, key?: string): boolean => {
        if (!composerChips.length || ime.isComposing()) return false;
        const { selectionStart: start, selectionEnd: end } = textarea;
        const [from, to] = atomicRange(composerChips, start, end, key);
        if (from === start && to === end) return false;
        if (key === 'Backspace' || key === 'Delete') {
            markDraftEdited();
            textarea.setRangeText('', from, to, 'start');
            replacedRange.current = [from, to];
            commitInput(textarea.value);
            return true;
        }
        textarea.setSelectionRange(from, to, textarea.selectionDirection);
        return false;
    };

    const prepareEdit = (textarea: HTMLTextAreaElement, key?: string): boolean => {
        if (!composerChips.length || ime.isComposing()) return false;
        if (guardSelection(textarea, key)) return true;
        replacedRange.current = [textarea.selectionStart, textarea.selectionEnd];
        return false;
    };

    // A language or window switch can drop compositionend. Commit the last preview before the new edit.
    const recoverComposition = (event: Partial<InputEvent>): void => {
        if (event.isComposing === false && !event.inputType?.includes('Composition') && (ime.isComposing() || composition?.isActive())) {
            ime.reset();
            composition?.flush(true);
        }
    };

    // Settling an IME edit can re-render between history beforeinput and its fallback.
    const historyFallback = useRef<number>();
    useLayoutEffect(() => () => window.clearTimeout(historyFallback.current), [activeAgentName, currentSessionId, structuredHistory]);

    // execCommand can emit input alone. Let the browser advance its own Undo/Redo stack,
    // but only restore drafts from structured history, never from the textarea text.
    useLayoutEffect(() => {
        if (composition && ime.isComposing() && !composition.isActive()) ime.reset();
        const editor = composerRef.current;
        if (!editor || (!structuredHistory && !composition)) return;
        const onInput = (event: Event): void => {
            window.clearTimeout(historyFallback.current);
            // React may omit onChange when WebKit commits the same value as the last preview.
            if ((event as InputEvent).inputType === 'insertFromComposition' && composition?.update(editor.value, true)) handledComposition.current = event;
            if (structuredHistory && isHistoryInput(event) && !event.isComposing) replaySelection(event.inputType === 'historyRedo');
        };
        const beforeInput = (event: InputEvent): void => {
            window.clearTimeout(historyFallback.current);
            if (event.isComposing || event.defaultPrevented || event.inputType?.includes('Composition')) return;
            if (structuredHistory && isHistoryInput(event)) {
                // A microtask can run between trusted beforeinput and input events.
                historyFallback.current = window.setTimeout(() => {
                    if (!event.defaultPrevented) replaySelection(event.inputType === 'historyRedo');
                }, 0);
                return;
            }
            recoverComposition(event);
            composition?.flush();
            const key = event.inputType === 'deleteContentBackward'
                ? 'Backspace'
                : event.inputType === 'deleteContentForward' ? 'Delete' : undefined;
            if (prepareEdit(editor, key)) event.preventDefault();
        };
        editor.addEventListener('beforeinput', beforeInput);
        editor.addEventListener('input', onInput);
        return () => {
            editor.removeEventListener('beforeinput', beforeInput);
            editor.removeEventListener('input', onInput);
        };
    });

    const handleSelection = (textarea: HTMLTextAreaElement): void => {
        guardSelection(textarea);
        if (!chipEnd) return;
        const { selectionStart: start, selectionEnd: end, selectionDirection } = textarea;
        if (start === end && start > 0 && start < chipEnd) {
            const boundary = start * 2 < chipEnd ? 0 : chipEnd;
            textarea.setSelectionRange(boundary, boundary);
            setChipSelection(boundary === 0 ? 'start' : undefined);
        } else if (start < chipEnd && start !== end) {
            if (start !== 0 || end < chipEnd) textarea.setSelectionRange(0, Math.max(end, chipEnd), selectionDirection);
            setChipSelection('selected');
        } else {
            setChipSelection(start === 0 ? 'start' : undefined);
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        const isPlainEnter = event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey;
        const imeKey = ime.shouldIgnoreShortcut(event);
        if (!imeKey && !isPlainEnter) composition?.flush();
        if (welcomeGuide && !imeKey && event.key === 'Backspace' && event.currentTarget.selectionEnd === 0) {
            event.preventDefault();
            selectWelcomePrompt();
            return;
        }
        // Key code 229 alone does not mean a composition is in progress.
        if ((event.key === 'Backspace' || event.key === 'Delete') && prepareEdit(event.currentTarget, event.key)) {
            event.preventDefault();
            return;
        }
        if (structuredHistory && (event.ctrlKey || event.metaKey) && !event.altKey && !isImeKeyEvent(event)) {
            const key = event.key.toLowerCase();
            if (key === 'z' || key === 'y') {
                event.preventDefault();
                replaySelection(key === 'y' || event.shiftKey);
                return;
            }
        }
        if (imeKey) return;
        if (ime.consumeSuppressedEnter(event)) {
            event.preventDefault();
            return;
        }
        if (composerChips.length) {
            const editor = event.currentTarget;
            const { selectionStart: start, selectionEnd: end } = editor;
            if ((event.key.length === 1 || event.key === 'Enter') && !event.ctrlKey && !event.metaKey) prepareEdit(editor);
            if (start === end && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
                const token = composerChips.find(c => (event.key === 'ArrowLeft' && start === c.end) ||
                    (event.key === 'ArrowRight' && start === c.start));
                if (token) {
                    event.preventDefault();
                    const target = event.key === 'ArrowLeft' ? token.start : token.end;
                    editor.setSelectionRange(target, target);
                    return;
                }
            }
        }
        const isPlainArrow = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (showCommandMenu && isPlainArrow && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            setSelectedCommandIndex((activeCommandIndex + direction + commandMatches.length) % commandMatches.length);
            return;
        }
        if (isPlainArrow && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            const textarea = event.currentTarget;
            if (textarea.selectionStart !== textarea.selectionEnd) return;
            if (!browsingInputHistory && (event.key === 'ArrowDown' || !onFirstInputLine(textarea))) return;
            if (moveInputHistory(event.key === 'ArrowUp' ? -1 : 1)) {
                event.preventDefault();
                markDraftEdited();
                setChipSelection(undefined);
            }
            return;
        }
        if (chipEnd && !event.altKey && !event.ctrlKey && !event.metaKey) {
            const textarea = event.currentTarget;
            const { selectionStart: start, selectionEnd: end, selectionDirection } = textarea;
            const anchor = selectionDirection === 'backward' ? end : start;
            const focus = selectionDirection === 'backward' ? start : end;

            if (event.shiftKey || start === end) {
                const left = event.key === 'ArrowLeft' && focus > 0 && focus <= chipEnd;
                const right = event.key === 'ArrowRight' && focus < chipEnd;
                if (left || right) {
                    event.preventDefault();
                    const target = left ? 0 : chipEnd;
                    const fixed = event.shiftKey ? anchor : target;
                    textarea.setSelectionRange(Math.min(fixed, target), Math.max(fixed, target), target < fixed ? 'backward' : 'forward');
                    handleSelection(textarea);
                    return;
                }
            }

            // Let the textarea delete the selected range so input events and undo stay native.
            if (start === end && ((event.key === 'Backspace' && start === chipEnd) || (event.key === 'Delete' && start === 0))) {
                textarea.setSelectionRange(0, chipEnd);
                return;
            }
        }
        if (showCommandMenu && ((event.key === 'Tab' && !event.shiftKey) || isPlainEnter)) {
            event.preventDefault();
            insertCompletion(commandMatches[activeCommandIndex]);
            return;
        }
        if (event.key === 'Escape' && pendingPrompt) {
            event.preventDefault();
            cancelMessage();
            return;
        }
        if (isPlainEnter) {
            event.preventDefault();
            if (!sessionUnavailable) sendMessage();
        }
    }

    const handlePaste = async (event: any): Promise<void> => {
        const files = getPastedImageFiles(event.clipboardData);
        if (!files.length) {
            composition?.flush();
            prepareEdit(event.currentTarget);
        } else {
            event.preventDefault();
            markDraftEdited();
            addImages(await readImageFiles(files));
        }
    };

    return (
        <Container>
            {recoverSelection && <button type="button" className="queue-toggle" onClick={recoverSelection}>{t('selection.restore')}</button>}
            {checkingAcceptance && <div role="status">{t('selection.unknown')}</div>}
            {queuedPrompts.length ? (
                <div className={`queue-preview${queueExpanded ? '' : ' collapsed'}`}>
                    <div className="queue-header">
                        <button
                            aria-expanded={queueExpanded}
                            className="queue-toggle"
                            onClick={() => setQueueExpanded((current) => !current)}
                            type="button"
                        >
                            <span aria-hidden="true" className="queue-chevron" />
                            <span className="queue-title">{t('queuedMessage', { count: queuedCount })}</span>
                        </button>
                        <button className="queue-clear" onClick={clearQueuedPrompts} type="button">{t('clearAll')}</button>
                    </div>
                    {queueExpanded ? (
                        <div className="queue-list">
                            {queuedPrompts.map((prompt, index) => (
                                <div className="queue-item" key={`${index}-${prompt.text}-${prompt.images.length}`}>
                                    <span className="queue-index" />
                                    <span className="queue-text">{getQueuedPromptPreview(prompt, t)}</span>
                                    <button aria-label={t('remove')} className="queue-remove" onClick={() => removeQueuedPrompt(index)} title={t('remove')} type="button">
                                        <span aria-hidden="true" className="queue-remove-icon" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}
            <div
                className={`composer-box${images.length ? ' has-attachments' : ''}`}
                data-flowing={pendingPrompt && !typedDuringReply && !inputFocused}
                data-input-focused={inputFocused}
            >
                <svg aria-hidden="true" className="composer-flow" focusable="false">
                    <rect className="composer-flow-halo" width="100%" height="100%" rx="23.5" pathLength="100" />
                    <rect className="composer-flow-core" width="100%" height="100%" rx="23.5" pathLength="100" />
                </svg>
                <div className="command-wrap">
                    {showCommandMenu ? (
                        <div className="command-menu" id={commandMenuId} ref={commandMenuRef} role="listbox" aria-label={t('agentCommands')}>
                            {commandMatches.map((item, index) => (
                                <button
                                    className={`command-item${index === activeCommandIndex ? ' active' : ''}`}
                                    id={`${commandMenuId}-${index}`}
                                    key={`${item.kind}-${item.name}`}
                                    ref={index === activeCommandIndex ? activeCommandRef : undefined}
                                    role="option"
                                    aria-selected={index === activeCommandIndex}
                                    tabIndex={-1}
                                    onMouseMove={() => setSelectedCommandIndex(index)}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={() => insertCompletion(item)}
                                    type="button"
                                >
                                    <CompletionIcon kind={item.kind} />
                                    <span className="command-name" title={item.name}>{item.name}</span>
                                    {item.description ? <span className="command-description" title={item.description}>{item.kind === 'skill' ? t('skillDescription', { description: item.description }) : item.description}</span> : null}
                                </button>
                            ))}
                        </div>
                    ) : null}
                    {welcomeGuide && (
                        <GuideLabel id={welcomeGuide.id} prompt={welcomeGuide.prompt} onRemove={() => selectWelcomePrompt()} />
                    )}
                    <div className={composerChips.length ? 'draft-editor has-selections' : 'draft-editor'}>
                        {composerChips.length > 0 && <SelectionOverlay text={input} chips={composerChips} composer={composerRef} />}
                        <textarea
                            ref={composerRef}
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            aria-autocomplete={showCommandMenu ? 'list' : undefined}
                            aria-controls={showCommandMenu ? commandMenuId : undefined}
                            aria-activedescendant={showCommandMenu ? `${commandMenuId}-${activeCommandIndex}` : undefined}
                            onBlur={() => {
                                composition?.blur();
                                ime.reset();
                                replacedRange.current = undefined;
                                setInputFocused(false);
                                setChipSelection(undefined);
                            }}
                            onSelect={(event) => handleSelection(event.currentTarget)}
                            onScroll={(event) => {
                                if (chipRef.current) chipRef.current.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`;
                            }}
                            onChange={(event) => {
                                const native = event.nativeEvent as InputEvent;
                                if (structuredHistory && isHistoryInput(native)) return;
                                markDraftEdited();
                                if (browsingInputHistory) setInsertedItem(chip);
                                if (native === handledComposition.current) return;
                                recoverComposition(native);
                                if (composition && (composition.update(event.target.value) || native.isComposing)) return;
                                commitInput(event.target.value);
                            }}
                            onCompositionEnd={event => {
                                ime.onCompositionEnd();
                                replacedRange.current = undefined;
                                composition?.end(event.currentTarget.value);
                            }}
                            onBeforeInput={event => {
                                if (event.nativeEvent.type !== 'compositionend') prepareEdit(event.currentTarget);
                            }}
                            onDrop={event => {
                                if (!composerChips.length) return;
                                const text = event.dataTransfer.getData('text/plain');
                                if (!text) return;
                                composition?.flush();
                                prepareEdit(event.currentTarget);
                                event.preventDefault();
                                markDraftEdited();
                                const editor = event.currentTarget;
                                editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
                                commitInput(editor.value);
                            }}
                            onCompositionStart={event => {
                                const editor = event.currentTarget;
                                if (composition) {
                                    replacedRange.current = undefined;
                                    guardSelection(editor);
                                    composition.begin([editor.selectionStart, editor.selectionEnd]);
                                } else prepareEdit(editor);
                                ime.onCompositionStart();
                            }}
                            onCompositionUpdate={ime.onCompositionUpdate}
                            onFocus={() => setInputFocused(true)}
                            onKeyDown={handleKeyDown}
                            onPaste={handlePaste}
                            placeholder={t('newMessagePlaceholder')}
                            rows={3}
                            value={input}
                        />
                        {chip && (
                            <span aria-hidden="true" className="draft-chip" data-selection={chipSelection} ref={chipRef}>
                                <CommandChip item={chip} />
                            </span>
                        )}
                    </div>
                </div>
                {images.length ? (
                    <div className="attachments">
                        {images.map((image) => (
                            <button className="attachment" key={image.id} onClick={() => { markDraftEdited(); removeImage(image.id); }} type="button">
                                <img alt={image.name} src={`data:${image.mimeType};base64,${image.data}`} />
                                <span className="attachment-remove">×</span>
                            </button>
                        ))}
                    </div>
                ) : null}
                <div className={`actions${showEffort ? ' with-effort' : ''}`}>
                    {configOptionsLoading && !modePicker && !modelPicker ? (
                        <div className="model-picker" role="status" aria-live="polite">
                            <AgentSelect className="config-picker" compact disabled options={[]} onChange={() => {}} placeholder={t('loading')} placement="top" showArrow={false} />
                        </div>
                    ) : null}
                    {modePicker ? <div className="model-picker">{modePicker}</div> : null}
                    <div className="model-picker">
                        {modelPicker}
                    </div>
                    {showEffort && <div className="effort-picker">
                        <AgentSelect
                            aria-label={`${t('thinkingEffort')}: ${currentLevel.label}`}
                            className="config-picker"
                            compact
                            disabled={pendingPrompt || busy}
                            dropdownWidth={180}
                            onChange={value => { void setEffort(value); }}
                            options={levels}
                            placement="top"
                            showArrow={false}
                            title={t('thinkingEffort')}
                            triggerIcon={<span className="config-picker-icon" style={{ maskImage: `url(${effortIcon})`, WebkitMaskImage: `url(${effortIcon})` }} />}
                            value={currentLevel.value}
                        />
                    </div>}
                    {contextUsage ? (
                        <Tooltip title={contextUsageHint(contextUsage, t)}>
                            <span aria-label={contextUsageHint(contextUsage, t)} className="context-usage" role="status" tabIndex={0}>
                                <ContextRing usage={contextUsage} />
                            </span>
                        </Tooltip>
                    ) : null}
                    <span className="shortcut-hint" />
                    <button
                        aria-label={checkingAcceptance ? t('selection.check') : showStop ? t('cancel') : t('send')}
                        className={`send-button${showStop ? ' executing' : ''}`}
                        disabled={sessionUnavailable || (!showStop && (!hasDraft || updatingConfig))}
                        onMouseDown={event => { if (!showStop && ime.isComposing()) event.preventDefault(); }}
                        onClick={submitOrCancel}
                        title={checkingAcceptance ? t('selection.check') : showStop ? t('cancel') : t('send')}
                        type="button"
                    >
                        {showStop ? <span className="stop-icon" aria-hidden="true" /> : <ArrowUpOutlined />}
                    </button>
                </div>
            </div>
        </Container>
    );
};

const formatTokens = (tokens: number): string => tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);

const contextUsageHint = (usage: ContextUsage, t: TFunction): string => {
    const hint = `${usage.percent}% · ${formatTokens(usage.tokens)}`;
    return usage.blockedReason ? `${hint} ${t(`contextBlocked_${usage.blockedReason}`)}` : hint;
};

// 用 SVG 圆环代替整行文字，占用宽度固定在 18px，避免把输入框其他控件挤开。
const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ContextRing = ({ usage }: { usage: ContextUsage }): JSX.Element => {
    const state = usage.tokens / usage.budget * 100 >= (usage.thresholdPercent ?? 80)
        ? (usage.blockedReason ? 'blocked' : 'warning')
        : '';
    return (
        <svg aria-hidden="true" className="context-usage-ring" viewBox="0 0 18 18">
            <circle className="context-usage-ring-track" cx="9" cy="9" r={RING_RADIUS} fill="none" strokeWidth="2.5" />
            <circle
                className={`context-usage-ring-value ${state}`}
                cx="9" cy="9" r={RING_RADIUS} fill="none" strokeWidth="2.5"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - Math.min(100, Math.max(0, usage.percent)) / 100)}
                transform="rotate(-90 9 9)"
            />
        </svg>
    );
};

const getQueuedPromptPreview = (prompt: { text: string; images: unknown[] }, t: TFunction): string => {
    const text = prompt.text.trim().replace(/\s+/g, ' ');
    if (text && prompt.images.length) return `${text} (${t('imageAttachment', { count: prompt.images.length })})`;
    if (text) return text;
    return prompt.images.length === 1 ? t('image') : t('images', { count: prompt.images.length });
};

const isHistoryInput = (event: Event): event is InputEvent & { inputType: 'historyUndo' | 'historyRedo' } => {
    const { inputType } = event as InputEvent;
    return inputType === 'historyUndo' || inputType === 'historyRedo';
};

// Let the browser move up through wrapped lines before recalling an older prompt.
const onFirstInputLine = (textarea: HTMLTextAreaElement): boolean => {
    const { value, selectionStart } = textarea;
    if (!selectionStart) return true;
    const beforeCaret = value.slice(0, selectionStart);
    if (beforeCaret.includes('\n')) return false;
    // The rest of a word can push the whole word onto the next visual line.
    const probe = document.createElement('div');
    probe.className = 'draft-line-probe';
    if (textarea.offsetWidth !== textarea.clientWidth) probe.style.width = `${textarea.clientWidth}px`;
    const afterCaret = document.createElement('span');
    afterCaret.textContent = value.slice(selectionStart) || '\u200b';
    probe.append(beforeCaret, afterCaret);
    textarea.parentElement?.appendChild(probe);
    const firstLine = afterCaret.offsetTop < parseFloat(getComputedStyle(textarea).lineHeight);
    probe.remove();
    return firstLine;
};

const getCommandQuery = (input: string): string | undefined => {
    const match = input.match(/^\/(\S*)$/);
    return match ? match[1].toLowerCase() : undefined;
};

const getCompletionMatches = (commands: AvailableCommand[], skills: AvailableSkill[], query: string | undefined): CompletionItem[] => {
    if (query === undefined) return [];
    return getCompletionItems(commands, skills)
        .filter((item) => item.name.toLowerCase().includes(query))
        .slice(0, 8);
};

const readImageFiles = async (files: File[]): Promise<Array<{ id: string; name: string; mimeType: string; data: string }>> => {
    const images = files.filter((file) => file.type.startsWith('image/'));
    return Promise.all(images.map(readImageFile));
};

const getPastedImageFiles = (clipboardData: DataTransfer): File[] => {
    const itemFiles = Array.from(clipboardData.items)
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
    if (itemFiles.length) return itemFiles;
    return Array.from(clipboardData.files).filter((file) => file.type.startsWith('image/'));
};

const readImageFile = (file: File): Promise<{ id: string; name: string; mimeType: string; data: string }> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error ?? new Error('failed to read image'));
        reader.onload = () => {
            const result = String(reader.result ?? '');
            resolve({
                id: crypto.randomUUID(),
                name: file.name || 'image',
                mimeType: file.type || 'image/png',
                data: result.includes(',') ? result.slice(result.indexOf(',') + 1) : result,
            });
        };
        reader.readAsDataURL(file);
    });
};

const createConfigPicker = (
    config: ConfigOption | undefined,
    options: ModelOption[],
    disabled: boolean,
    onChange: (value: string) => Promise<void>,
    icon: string,
    search?: { placeholder: string; noResultsText: string },
): JSX.Element | null => {
    if (!config?.currentValue || !options.length) return null;
    return (
        <AgentSelect
            className="config-picker"
            compact
            disabled={disabled}
            onChange={(value) => {
                onChange(value);
            }}
            options={options.map((option) => ({
                value: option.value,
                label: option.name || option.value,
                title: option.title,
                detail: option.detail,
                group: search ? option.group : undefined,
                warning: config.category === 'mode' && option.value === 'full-access',
            }))}
            placement="top"
            triggerIcon={<span className="config-picker-icon" style={{ maskImage: `url(${icon})`, WebkitMaskImage: `url(${icon})` }} />}
            showArrow={false}
            dropdownWidth={search ? 320 : 180}
            search={search}
            value={config.currentValue}
        />
    );
};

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
import { QuestionCircleOutlined } from '@ant-design/icons';
import styled from '@emotion/styled';
import { Drawer, type InputProps, Modal } from 'antd';
import { isEqual } from 'lodash';
import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Alert, Button, Checkbox, Input, InputNumber, PasswordInput, Tooltip } from '@insight/lib/components';
import { copyToClipboard } from '@insight/lib/utils';
import { AgentCardGrid } from './AgentCardGrid';
import { AgentInstallHint } from './AgentInstallHint';
import { resolveAgentInstallGuide } from '../agentInstallGuide';
import { ConfirmDialog } from './feedback/ConfirmDialog';
import { AgentSelect } from './AgentSelect';
import { uniqueCopiedAgentName } from '../copiedAgentName';
import { apiErrorMessage } from '../apiErrorMessage';
import { ApiRequestError, fetchAgentConfig, fetchBuiltinAgentModels, isBackendUnavailableError, removeAgentServer, saveAgentServersConfig, saveAgentSessionConfig, saveBuiltinAgentConfig } from '../api';
import { useChatState } from '../hooks/useChatState';
import { showMessage } from './feedback/showMessage';
import { isSecretEnvKey, SECRET_PLACEHOLDER } from '../secretFields';
import { modelListEndpoint } from '../../shared/modelListEndpoint.mjs';
import type { AgentConfigSaveResult, AgentConfigSnapshot, BuiltinAgentConfig } from '../types';
import addIcon from '../icons/add.svg';
import arrowDownIcon from '../icons/arrow-down.svg';
import backIcon from '../icons/back.svg';
import deleteIcon from '../icons/delete.svg';
import copyIcon from '../icons/copy.svg';

const MIN_TIMEOUT_SECONDS = 1;
const MAX_TIMEOUT_SECONDS = 3600;

const TIMEOUT_FIELDS = [
    { field: 'requestTimeoutMs', id: 'request-timeout', label: 'requestTimeout', help: 'requestTimeoutHelp' },
    { field: 'promptRequestTimeoutMs', id: 'prompt-timeout', label: 'promptTimeout', help: 'promptTimeoutHelp' },
    { field: 'permissionRequestTimeoutMs', id: 'permission-timeout', label: 'permissionTimeout', help: 'permissionTimeoutHelp' },
] as const;

const parseTimeoutSeconds = (text: string): number => {
    const value = text.trim();
    return /^\d+$/.test(value) ? Number(value) : NaN;
};

const trimBuiltinConfig = (config: BuiltinAgentConfig): BuiltinAgentConfig => ({
    ...config,
    provider: config.provider.trim(),
    model: config.model.trim(),
    baseUrl: config.baseUrl.trim(),
    apiKey: config.apiKey.trim(),
});

const connectionUrl = (url: string): string => url.trim().replace(/\/+$/, '');

const sameModelEndpoint = (previous: BuiltinAgentConfig, provider: string, baseUrl: string): boolean => {
    try {
        return modelListEndpoint(previous.provider.trim(), previous.baseUrl).href === modelListEndpoint(provider.trim(), baseUrl).href;
    } catch {
        // A partially typed address cannot establish that a saved credential is safe to reuse.
        return false;
    }
};

type ConnectionFields = Partial<Record<'baseUrl' | 'provider' | 'apiKey', unknown>>;

const connectionReset = (previous: BuiltinAgentConfig, next: ConnectionFields): Partial<BuiltinAgentConfig> | undefined => {
    if (typeof next.baseUrl !== 'string' || typeof next.provider !== 'string' || typeof next.apiKey !== 'string') return;
    const serviceChanged = connectionUrl(next.baseUrl) !== connectionUrl(previous.baseUrl) || next.provider.trim() !== previous.provider.trim();
    if (!serviceChanged && next.apiKey.trim() === previous.apiKey.trim()) return;
    const clearKey = serviceChanged && next.apiKey.trim() === SECRET_PLACEHOLDER && !sameModelEndpoint(previous, next.provider, next.baseUrl);
    return {
        model: '',
        models: [],
        ...(clearKey ? { apiKey: '' } : {}),
    };
};

const JsonEditor = lazy(async () => {
    const module = await import('./JsonEditor');
    return { default: module.JsonEditor };
});

const Container = styled.div`
    display: inline-flex;
    align-items: center;

    .settings-trigger {
        display: inline-flex;
        align-items: center;
    }

    .settings-drawer .ant-drawer-content {
        background: ${(props): string => props.theme.bgColor};
    }

    .settings-confirm .ant-modal-content,
    .settings-confirm .ant-modal-header {
        background: ${(props): string => props.theme.bgColor};
    }

    .settings-confirm .ant-modal-title,
    .settings-confirm .ant-modal-body,
    .settings-confirm .ant-modal-close {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .settings-confirm .ant-modal-header,
    .settings-confirm .ant-modal-footer {
        border-color: ${(props): string => props.theme.borderColor};
    }

    .settings-drawer.ant-drawer-right {
        position: fixed;
        inset: 0;
    }

    .settings-drawer .ant-drawer-header {
        padding: 14px 16px;
        border-bottom: 0;
        background: ${(props): string => props.theme.bgColor};
        transition: box-shadow 0.15s ease;
    }

    .settings-drawer.content-scrolled .ant-drawer-header {
        z-index: 1;
        box-shadow: ${(props): string => props.theme.boxShadowLighter};
    }

    .settings-drawer .ant-drawer-title,
    .settings-drawer .ant-drawer-close {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .settings-header {
        display: flex;
        align-items: center;
        gap: 10px;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 16px;
        font-weight: 500;
        line-height: 32px;
    }

    .settings-back {
        width: 24px;
        height: 24px;
        flex: 0 0 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        padding: 0;
        background: ${(props): string => props.theme.bgColorDark};
        cursor: pointer;
    }

    .settings-back img {
        width: 16px;
        height: 16px;
        filter: ${(props): string => props.theme.mode === 'dark' ? 'invert(1)' : 'none'};
        opacity: 0.45;
    }

    .settings-back:enabled:hover {
        background: ${(props): string => props.theme.primaryColorLight4};
    }

    .settings-back:enabled:hover img {
        opacity: 1;
    }

    .settings-drawer .ant-drawer-body {
        padding: 0;
        background: ${(props): string => props.theme.bgColor};
        overflow: hidden;
    }

    .settings-drawer .ant-alert {
        padding: 10px 16px;
    }

    .settings-drawer .ant-alert-icon {
        align-self: flex-start;
        margin-top: 3px;
    }

    .settings-layout {
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        margin: 0;
        border: 0;
        padding: 0;
        display: grid;
        grid-template-rows: minmax(0, 1fr) auto;
    }

    .panel {
        min-height: 0;
        display: grid;
        align-content: start;
        gap: 14px;
        padding: 16px;
        overflow: auto;
    }

    .section {
        display: grid;
        gap: 10px;
        padding: 0;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusBase};
        background: ${(props): string => props.theme.bgColor};
    }

    .session-section {
        padding-top: 16px;
        border-top: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: 0;
    }

    .session-toggle {
        width: fit-content;
        display: inline-flex;
        align-items: center;
        gap: 10px;
        border: 0;
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
        font-weight: 400;
        line-height: 24px;
        cursor: pointer;
    }

    .session-chevron {
        width: 16px;
        height: 16px;
        filter: ${(props): string => props.theme.mode === 'dark' ? 'invert(1)' : 'none'};
        opacity: 0.85;
        transform: rotate(-90deg);
        transition: transform 0.15s ease;
    }

    .session-toggle[aria-expanded='true'] .session-chevron {
        transform: rotate(0deg);
    }

    .session-content {
        display: grid;
        gap: 10px;
        margin-left: 8px;
        border-left: 1px solid ${(props): string => props.theme.borderColor};
        padding-left: 18px;
    }

    .section-title {
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
    }

    .copy-agent-button {
        width: fit-content;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 0;
        padding: 2px 0;
        background: transparent;
        color: ${(props): string => props.theme.primaryColor};
        font-size: 14px;
        cursor: pointer;
    }

    .config-tabs {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        margin-top: 8px;
        padding: 2px;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: ${(props): string => props.theme.bgColorDark};
    }

    .config-tab {
        height: 28px;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 0 12px;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        font-weight: 400;
        cursor: pointer;
    }

    .config-tab.active {
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.primaryColor};
        font-weight: 500;
    }

    .script-config-panel {
        display: grid;
        gap: 8px;
    }

    .script-editor-shell {
        min-width: 0;
        overflow: hidden;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: ${(props): string => props.theme.bgColor};
    }

    .script-editor-shell:focus-within {
        border-color: ${(props): string => props.theme.primaryColor};
        box-shadow: 0 0 0 1px ${(props): string => props.theme.primaryColor};
    }

    .script-config-toolbar {
        min-height: 40px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        border-bottom: 1px solid ${(props): string => props.theme.borderColor};
        padding: 0 12px;
        background: ${(props): string => props.theme.bgColorLight};
    }

    .field-label-with-help {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .script-config-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
        font-weight: 400;
        line-height: 20px;
    }

    .settings-help-button {
        width: 20px;
        height: 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        padding: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
    }

    .settings-help-button:hover,
    .settings-help-button:focus-visible {
        color: ${(props): string => props.theme.primaryColor};
    }

    .script-config-actions {
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .script-format-button {
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusBase};
        padding: 5px 8px;
        background: transparent;
        color: ${(props): string => props.theme.primaryColor};
        font-size: 13px;
        cursor: pointer;
    }

    .script-format-button:hover,
    .script-copy-button:hover {
        background: ${(props): string => props.theme.bgColorDark};
    }

    .script-copy-button {
        width: 32px;
        height: 32px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusBase};
        padding: 0;
        background: transparent;
        cursor: pointer;
    }

    .script-copy-button img {
        width: 20px;
        height: 20px;
        filter: ${(props): string => props.theme.mode === 'dark' ? 'brightness(0) invert(1)' : 'none'};
        opacity: 0.85;
    }

    .script-error {
        color: ${(props): string => props.theme.dangerColor};
        font-size: 12px;
        line-height: 18px;
    }

    .row,
    .kv-row,
    .array-row {
        display: grid;
        gap: 8px;
    }

    .kv-row {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
        align-items: center;
    }

    .array-row {
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
    }

    label {
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        font-weight: 400;
    }

    .settings-input,
    .settings-password,
    .session-number {
        width: 100%;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        font-size: 14px;
    }

    .settings-static-value {
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 14px;
        font-variant-numeric: tabular-nums;
    }

    .settings-select .agent-select-trigger {
        height: 32px;
        box-sizing: border-box;
        border: 1px solid ${(props): string => props.theme.borderColorLighter};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 4px 11px;
        background: ${(props): string => props.theme.bgColor};
    }

    .settings-select .agent-select-trigger[aria-invalid='true'] {
        border-color: ${(props): string => props.theme.dangerColor};
    }

    .model-field-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .settings-input[readonly] {
        background: ${(props): string => props.theme.bgColorLight};
        color: ${(props): string => props.theme.textColorSecondary};
        cursor: default;
    }

    .number-field {
        width: 50%;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: 8px;
    }

    .number-unit {
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
        line-height: 32px;
    }

    .config-group-title {
        margin-top: 6px;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 14px;
        font-weight: 400;
        line-height: 22px;
    }

    .session-content .check-row {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .extra-path-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
    }

    .extra-path-section {
        margin-top: 8px;
    }

    .path-add {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
        border: 0;
        padding: 2px 0;
        background: transparent;
        color: ${(props): string => props.theme.primaryColor};
        font-size: 14px;
        cursor: pointer;
    }

    .path-add-icon {
        width: 16px;
        height: 16px;
        background: currentColor;
        mask: url(${addIcon}) center / contain no-repeat;
    }

    .path-row {
        min-width: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 28px;
        align-items: center;
        gap: 8px;
    }

    .path-row.readonly {
        grid-template-columns: minmax(0, 1fr);
    }

    .env-row {
        min-width: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 28px;
        align-items: center;
        gap: 4px 8px;
    }

    .env-row > .error {
        grid-column: 1 / -1;
    }

    .env-row.readonly {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }

    .path-remove {
        width: 28px;
        height: 28px;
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

    .path-remove:hover {
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.dangerColor};
    }

    .path-remove-icon {
        width: 16px;
        height: 16px;
        background: currentColor;
        mask: url(${deleteIcon}) center / contain no-repeat;
    }

    .path-empty {
        padding: 4px 0;
        color: ${(props): string => props.theme.textColorPlaceholder};
        font-size: 12px;
        line-height: 20px;
        text-align: center;
    }

    .inline-actions,
    .check-row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }

    .settings-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 12px 16px 16px;
        background: ${(props): string => props.theme.bgColor};
        transition: box-shadow 0.15s ease;
    }

    .settings-footer.has-content-below {
        z-index: 1;
        box-shadow: ${(props): string => props.theme.boxShadowLighter};
    }

    .agent-install-prompt.ant-btn,
    .settings-footer-actions .ant-btn {
        border-radius: ${(props): string => props.theme.borderRadiusBase};
    }

    .settings-footer-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 0 0 auto;
    }

    .hint,
    .warning,
    .error {
        font-size: 12px;
        line-height: 1.5;
    }

    .hint {
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .warning {
        color: ${(props): string => props.theme.warningColor ?? props.theme.primaryColor};
    }

    .error {
        color: ${(props): string => props.theme.dangerColor};
    }

    .field-control {
        min-width: 0;
        display: grid;
        gap: 4px;
    }

    .settings-input[aria-invalid='true'],
    .settings-input[aria-invalid='true']:hover,
    .settings-input[aria-invalid='true']:focus,
    .script-editor-shell[aria-invalid='true'] {
        border-color: ${(props): string => props.theme.dangerColor};
        box-shadow: none;
    }

    .settings-drawer input.settings-input[aria-invalid='true']:not([disabled]),
    .settings-drawer input.settings-input[aria-invalid='true']:not([disabled]):hover,
    .settings-drawer input.settings-input[aria-invalid='true']:not([disabled]):focus {
        background-color: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
        border-color: ${(props): string => props.theme.dangerColor};
        box-shadow: none;
    }

    .toggle-button {
        width: 26px;
        height: 26px;
        flex: 0 0 26px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        cursor: pointer;
    }

    .toggle-button:hover {
        background: ${(props): string => props.theme.bgColorDark};
    }
`;

interface AgentSettingsDialogProps {
    trigger?: React.ReactNode;
    open?: boolean;
    createOnOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
}

type EnvRow = [key: string, value: string];

interface DraftAgent {
    name: string;
    command: string;
    args: string[];
    env: EnvRow[];
    saveAndSwitch: boolean;
}

const EMPTY_DRAFT = (): DraftAgent => ({
    name: '',
    command: '',
    args: [],
    env: [],
    saveAndSwitch: false,
});

type SettingsNavigation = { type: 'select'; agentName: string } | { type: 'create' } | { type: 'copy' } | { type: 'close' };

// 预算只有两档，避免填出模型不支持的容量；压缩比例仍可调。
const DEFAULT_CONTEXT_BUDGET_TOKENS = 200000;
const LONG_CONTEXT_BUDGET_TOKENS = 1000000;

const formatContextBudget = (tokens: number | undefined): string =>
    `${Math.round((tokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS) / 1000)}K tokens`;

const validateCompactFields = (config: Record<string, unknown>, t: TFunction): { contextBudgetTokens: number; autoCompactThreshold: number } => {
    const budget = config.contextBudgetTokens === undefined ? DEFAULT_CONTEXT_BUDGET_TOKENS : Number(config.contextBudgetTokens);
    if (budget !== DEFAULT_CONTEXT_BUDGET_TOKENS && budget !== LONG_CONTEXT_BUDGET_TOKENS) throw new Error(t('contextBudgetInvalid'));
    const threshold = config.autoCompactThreshold === undefined ? 80 : Number(config.autoCompactThreshold);
    if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100) throw new Error(t('autoCompactThresholdInvalid'));
    return { contextBudgetTokens: budget, autoCompactThreshold: threshold };
};

const findExternalAgent = (source: AgentConfigSnapshot | null | undefined, agentName: string | null | undefined) => {
    if (!source || !agentName) return undefined;
    return source.catalogAgents?.find((agent) => agent.name === agentName)
        ?? source.agentServers.find((agent) => agent.name === agentName);
};

// Apply only edits made since the dialog opened. Lists such as args are edited as a unit.
const mergeEditedFields = <T extends object>(initial: T, local: T, saved: T): T => {
    if (isEqual(initial, local)) return saved;
    const merged = new Map(Object.entries(saved));
    const fields = new Set([...Object.keys(initial), ...Object.keys(local)] as Array<keyof T & string>);
    for (const key of fields) {
        if (isEqual(initial[key], local[key])) continue;
        if (Object.hasOwn(local, key)) merged.set(key, local[key]);
        else merged.delete(key);
    }
    return Object.fromEntries(merged) as T;
};

const mergeAfterRemoval = (initial: AgentConfigSnapshot, local: AgentConfigSnapshot, saved: AgentConfigSnapshot): AgentConfigSnapshot => {
    const initialAgents = new Map(initial.agentServers.map((agent) => [agent.name, agent]));
    const localAgents = new Map(local.agentServers.map((agent) => [agent.name, agent]));
    return {
        ...saved,
        builtinAgent: mergeEditedFields(initial.builtinAgent, local.builtinAgent, saved.builtinAgent),
        sessionConfig: {
            ...mergeEditedFields(initial.sessionConfig, local.sessionConfig, saved.sessionConfig),
            defaultAllowlist: mergeEditedFields(
                initial.sessionConfig.defaultAllowlist, local.sessionConfig.defaultAllowlist, saved.sessionConfig.defaultAllowlist,
            ),
        },
        agentServers: saved.agentServers.map((agent) => {
            const before = initialAgents.get(agent.name);
            const edited = localAgents.get(agent.name);
            if (!before || !edited || before === edited) return agent;
            return {
                ...mergeEditedFields(before, edited, agent),
                env: mergeEditedFields(before.env, edited.env, agent.env),
            };
        }),
    };
};

export const AgentSettingsDialog = ({ trigger, open: controlledOpen, createOnOpen = false, onOpenChange }: AgentSettingsDialogProps): JSX.Element => {
    const { t, i18n } = useTranslation('insightWebAgent');
    const { applyAgentConfigSnapshot, pendingPrompt } = useChatState();
    const [internalOpen, setInternalOpen] = useState(false);
    const open = controlledOpen ?? internalOpen;
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [fetchingModels, setFetchingModels] = useState(false);
    const [customModelOpen, setCustomModelOpen] = useState(false);
    const [customModelId, setCustomModelId] = useState('');
    const modelRequestRef = useRef(0);
    const savingRef = useRef(false);
    const [snapshot, setSnapshot] = useState<AgentConfigSnapshot | null>(null);
    const initialSnapshotRef = useRef<AgentConfigSnapshot | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const [selectedAgentName, setSelectedAgentName] = useState<string | null>(null);
    const [saveAndSwitchSelected, setSaveAndSwitchSelected] = useState(false);
    const [draftAgent, setDraftAgent] = useState<DraftAgent | null>(null);
    // Rows can temporarily share a key while typing, which an env object cannot represent.
    const [editedEnvRows, setEditedEnvRows] = useState<EnvRow[] | null>(null);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [configMode, setConfigMode] = useState<'form' | 'script'>('form');
    const [scriptValue, setScriptValue] = useState('');
    const [scriptError, setScriptError] = useState<string | null>(null);
    const [panelScrollState, setPanelScrollState] = useState({ hasContentAbove: false, hasContentBelow: false });
    const [error, setError] = useState<string | Error | null>(null);
    const displayedError = error instanceof ApiRequestError ? apiErrorMessage(error.body)
        : error instanceof Error ? error.message : error;
    const [pendingNavigation, setPendingNavigation] = useState<SettingsNavigation | null>(null);
    const [agentToRemove, setAgentToRemove] = useState<string | null>(null);
    const [validationAttempted, setValidationAttempted] = useState(false);
    const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});

    const setOpen = (nextOpen: boolean): void => {
        if (controlledOpen === undefined) setInternalOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    const updatePanelScrollState = (element: HTMLDivElement | null): void => {
        if (!element) return;
        setPanelScrollState({
            hasContentAbove: element.scrollTop > 0,
            hasContentBelow: element.scrollTop + element.clientHeight < element.scrollHeight - 1,
        });
    };

    useEffect(() => {
        setCustomModelOpen(false);
        setCustomModelId('');
        if (!open) return;
        modelRequestRef.current += 1;
        setFetchingModels(false);
        setLoading(true);
        setError(null);
        setPendingNavigation(null);
        setAgentToRemove(null);
        setValidationAttempted(false);
        setTouchedFields({});
        setScriptError(null);
        setSnapshot(null);
        initialSnapshotRef.current = null;
        setSaveAndSwitchSelected(false);
        setDraftAgent(createOnOpen ? EMPTY_DRAFT() : null);
        setEditedEnvRows(null);
        setShowAdvanced(false);
        setConfigMode('form');
        setPanelScrollState({ hasContentAbove: false, hasContentBelow: false });
        const loadSettings = async (): Promise<void> => {
            try {
                const nextSnapshot = await fetchAgentConfig();
                setSnapshot(nextSnapshot);
                initialSnapshotRef.current = nextSnapshot;
                const selectableActiveAgent = nextSnapshot.activeAgentName === 'msinsight-native'
                    || Boolean(findExternalAgent(nextSnapshot, nextSnapshot.activeAgentName));
                setSelectedAgentName(selectableActiveAgent ? nextSnapshot.activeAgentName : 'msinsight-native');
                if (createOnOpen) setDraftAgent(EMPTY_DRAFT());
            } catch (nextError) {
                setError(nextError instanceof Error ? nextError : String(nextError));
            } finally {
                setLoading(false);
            }
        };
        loadSettings();
    }, [createOnOpen, open]);

    useEffect(() => {
        if (!open) return;
        const frame = requestAnimationFrame(() => updatePanelScrollState(panelRef.current));
        return () => cancelAnimationFrame(frame);
    }, [configMode, draftAgent, editedEnvRows, loading, open, showAdvanced, snapshot]);

    const activeAgent = useMemo(() => findExternalAgent(snapshot, selectedAgentName ?? snapshot?.activeAgentName), [selectedAgentName, snapshot]);

    const isBuiltinSelected = !draftAgent && selectedAgentName === 'msinsight-native';
    const catalogAgent = snapshot?.catalogAgents?.find((agent) => agent.name === selectedAgentName);
    const isCatalogSelected = Boolean(catalogAgent) && !draftAgent;
    const isReadOnlyAgent = isCatalogSelected;
    const isCatalogAvailable = catalogAgent?.available === true;

    const envEntries = draftAgent?.env ?? editedEnvRows ?? Object.entries(activeAgent?.env ?? {});
    const editingAgent = draftAgent ?? activeAgent;
    const isCreatingAgent = Boolean(draftAgent);
    const draftChanged = Boolean(draftAgent && !isEqual(draftAgent, EMPTY_DRAFT()));
    const hasUnsavedChanges = Boolean(snapshot && initialSnapshotRef.current && (
        !isEqual(snapshot, initialSnapshotRef.current) ||
        editedEnvRows !== null ||
        draftChanged ||
        (saveAndSwitchSelected && selectedAgentName !== snapshot.activeAgentName) ||
        (configMode === 'script' && scriptError)
    ));

    const builtinModelOptions = useMemo(() => {
        const builtin = snapshot?.builtinAgent;
        const models = [...builtin?.models ?? []];
        // Older configs need a visible default even before a service catalog is fetched.
        if (builtin?.model && !models.some((item) => item.id === builtin.model)) {
            models.unshift({ id: builtin.model, name: builtin.model });
        }
        return models.map((item) => ({
            value: item.id,
            label: item.name?.trim() || item.id,
            removal: {
                label: t('deleteModel', { id: item.id }),
                disabledReason: item.id === builtin?.model ? t('defaultModelCannotDelete')
                    : models.length === 1 ? t('lastModelCannotDelete') : undefined,
            },
        }));
    }, [snapshot?.builtinAgent, t]);

    const selectBuiltinModel = (value: string): void => {
        const model = value.trim();
        if (!model) return;
        setSnapshot((current) => {
            if (!current) return current;
            const builtin = current.builtinAgent;
            const models = [...builtin.models ?? []];
            // Materialize the legacy default before replacing it with a custom ID.
            if (!builtin.models && builtin.model) {
                models.unshift({ id: builtin.model, name: builtin.model });
            }
            if (!models.some((item) => item.id === model)) models.push({ id: model, name: model });
            return { ...current, builtinAgent: { ...builtin, model, models } };
        });
    };

    /** 功能：自定义模型只在独立弹窗确认后加入草稿，不从搜索文本隐式创建。 */
    const confirmCustomModel = (): void => {
        if (!customModelId.trim() || saving) return;
        selectBuiltinModel(customModelId);
        setCustomModelOpen(false);
        setCustomModelId('');
    };

    const removeBuiltinModel = (id: string): void => {
        if (saving || pendingNavigation) return;
        setSnapshot((current) => {
            if (!current) return current;
            const builtin = current.builtinAgent;
            if (id === builtin.model || !builtin.models?.some((item) => item.id === id)) return current;
            const models = builtin.models.filter((item) => item.id !== id);
            // An invalid/empty default must not turn removal into implicit model selection.
            if (!models.length) return current;
            // This is a user-managed candidate catalog, not the service's model inventory.
            return { ...current, builtinAgent: { ...builtin, models } };
        });
    };

    const getBuiltinScriptConfig = (builtin = snapshot?.builtinAgent): Record<string, unknown> => {
        const { provider = '', model = '', models, baseUrl = '', apiKey = '', contextBudgetTokens = 200000, autoCompactThreshold = 80 } = builtin ?? {};
        return { provider, model, models: models ?? (model ? [{ id: model, name: model }] : []), baseUrl, apiKey, contextBudgetTokens, autoCompactThreshold };
    };

    const getExternalScriptConfig = (agent: { name?: string; command: string; args: string[]; env: Record<string, string> }, includeName: boolean): Record<string, unknown> => ({
        ...(includeName ? { name: agent.name ?? '' } : {}),
        command: agent.command,
        args: agent.args,
        env: agent.env,
    });

    const getScriptConfig = (): Record<string, unknown> => {
        if (isBuiltinSelected) return getBuiltinScriptConfig();
        if (!editingAgent) return {};
        return getExternalScriptConfig({ ...editingAgent, env: Object.fromEntries(envEntries) }, isCreatingAgent);
    };

    const updateBuiltinDraft = (next: BuiltinAgentConfig): void => {
        if (!snapshot) return;
        const reset = connectionReset(snapshot.builtinAgent, next);
        if (reset) {
            // A response from the previous connection must not repopulate the cleared draft.
            modelRequestRef.current += 1;
            setFetchingModels(false);
            setError(null);
        }
        setSnapshot((current) => current && { ...current, builtinAgent: { ...next, ...reset } });
    };

    const applyScriptValue = (value: string): void => {
        if (isReadOnlyAgent) return;
        setScriptValue(value);
        try {
            const parsed: unknown = JSON.parse(value);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('jsonObjectRequired'));
            const config = parsed as Record<string, unknown>;
            if (isBuiltinSelected) {
                if (['provider', 'model', 'baseUrl', 'apiKey'].some((key) => typeof config[key] !== 'string')) throw new Error(t('builtinJsonInvalid'));
                const compactFields = validateCompactFields(config, t);
                if (config.models !== undefined && (!Array.isArray(config.models) || !config.models.every((item) =>
                    item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim()
                    && (item.name === undefined || (typeof item.name === 'string' && item.name.trim()))))) throw new Error(t('builtinJsonInvalid'));
                const models = config.models as BuiltinAgentConfig['models'];
                if (!snapshot) return;
                updateBuiltinDraft(trimBuiltinConfig({
                    ...snapshot.builtinAgent,
                    provider: config.provider as string,
                    model: config.model as string,
                    models: models?.map(({ id, name }) => ({ id: id.trim(), ...(name && { name: name.trim() }) })),
                    baseUrl: config.baseUrl as string,
                    apiKey: config.apiKey as string,
                    ...compactFields,
                }));
            } else {
                const validEnv = config.env && typeof config.env === 'object' && !Array.isArray(config.env)
                    && Object.values(config.env).every((item) => typeof item === 'string');
                if (typeof config.command !== 'string' || !Array.isArray(config.args)
                    || !config.args.every((item) => typeof item === 'string') || !validEnv) throw new Error(t('agentJsonInvalid'));
                const env = config.env as Record<string, string>;
                if (draftAgent) {
                    if (typeof config.name !== 'string') throw new Error(t('agentJsonInvalid'));
                    setDraftAgent((current) => current ? ({
                        ...current,
                        name: config.name as string,
                        command: config.command as string,
                        args: config.args as string[],
                        env: Object.entries(env),
                    }) : current);
                } else {
                    setEditedEnvRows(null);
                    updateActiveAgent((agent) => ({
                        ...agent,
                        command: config.command as string,
                        args: config.args as string[],
                        env,
                    }));
                }
            }
            setScriptError(null);
        } catch (nextError) {
            setScriptError(nextError instanceof Error ? nextError.message : String(nextError));
        }
    };

    const switchConfigMode = (mode: 'form' | 'script'): void => {
        if (mode === configMode) return;
        if (mode === 'script' && invalidEnvFields.length) {
            setTouchedFields((current) => ({ ...current, ...Object.fromEntries(invalidEnvFields.map((field) => [field, true])) }));
            return;
        }
        if (mode === 'script') setScriptValue(JSON.stringify(getScriptConfig(), null, 2));
        if (mode === 'form' && scriptError) return;
        setConfigMode(mode);
    };

    const formatScriptValue = (): void => {
        try {
            applyScriptValue(JSON.stringify(JSON.parse(scriptValue), null, 2));
        } catch (nextError) {
            setScriptError(nextError instanceof Error ? nextError.message : String(nextError));
        }
    };

    const copyScriptValue = async (): Promise<void> => {
        await copyToClipboard(scriptValue);
    };

    const navigate = (destination: SettingsNavigation, source: AgentConfigSnapshot | null = snapshot): void => {
        modelRequestRef.current += 1;
        setEditedEnvRows(null);
        setFetchingModels(false);
        setPendingNavigation(null);
        setCustomModelOpen(false);
        setCustomModelId('');
        setError(null);
        setValidationAttempted(false);
        setTouchedFields({});
        setScriptError(null);
        setSaveAndSwitchSelected(false);
        if (destination.type === 'close') {
            setOpen(false);
            return;
        }
        if (destination.type === 'create') {
            const emptyDraft = EMPTY_DRAFT();
            setDraftAgent(emptyDraft);
            if (configMode === 'script') {
                setScriptValue(JSON.stringify(getExternalScriptConfig({ ...emptyDraft, env: {} }, true), null, 2));
            }
            return;
        }
        if (destination.type === 'copy') {
            const sourceAgent = findExternalAgent(source, selectedAgentName);
            if (!sourceAgent) return;
            const takenNames = [
                ...(source?.catalogAgents ?? []).map((agent) => agent.name),
                ...(source?.agentServers ?? []).map((agent) => agent.name),
            ];
            // A placeholder is bound to the source agent and cannot be reused under a new name.
            const copiedEnv = Object.entries(sourceAgent.env ?? {}).map(([key, value]): EnvRow => [key, isSecretEnvKey(key) ? '' : value]);
            const copiedDraft: DraftAgent = {
                name: uniqueCopiedAgentName(sourceAgent.name, takenNames),
                command: sourceAgent.command,
                args: [...sourceAgent.args],
                env: copiedEnv,
                saveAndSwitch: false,
            };
            setDraftAgent(copiedDraft);
            if (configMode === 'script') {
                setScriptValue(JSON.stringify(getExternalScriptConfig({
                    ...copiedDraft, env: Object.fromEntries(copiedEnv),
                }, true), null, 2));
            }
            return;
        }
        const { agentName } = destination;
        if (configMode === 'script') {
            const nextConfig = agentName === 'msinsight-native'
                ? getBuiltinScriptConfig(source?.builtinAgent)
                : getExternalScriptConfig(findExternalAgent(source, agentName) ?? { command: '', args: [], env: {} }, false);
            setScriptValue(JSON.stringify(nextConfig, null, 2));
        }
        setDraftAgent(null);
        setSelectedAgentName(agentName);
    };

    const requestNavigation = (destination: SettingsNavigation): void => {
        if (savingRef.current || pendingNavigation || agentToRemove) return;
        if (destination.type === 'select' && !draftAgent && destination.agentName === selectedAgentName) return;
        if (hasUnsavedChanges) setPendingNavigation(destination);
        else navigate(destination);
    };

    const discardAndNavigate = (): void => {
        if (!pendingNavigation || savingRef.current) return;
        const restored = initialSnapshotRef.current;
        setSnapshot(restored);
        navigate(pendingNavigation, restored);
    };

    const extraPaths = snapshot?.sessionConfig.defaultAllowlist.extraPaths ?? [];

    const updateActiveAgent = (updater: (agent: NonNullable<typeof activeAgent>) => NonNullable<typeof activeAgent>) => {
        setSnapshot((current) => {
            if (!current) return current;
            const currentAgent = current.agentServers.find((agent) => agent.name === (selectedAgentName ?? current.activeAgentName)) ?? current.agentServers[0];
            if (!currentAgent) return current;
            const nextAgent = updater(currentAgent);
            return {
                ...current,
                agentServers: current.agentServers.map((agent) => agent.name === currentAgent.name ? nextAgent : agent),
            };
        });
    };

    const updateEditingAgent = (updater: (agent: { command: string; args: string[] }) => { command: string; args: string[] }): void => {
        if (draftAgent) {
            setDraftAgent((current) => current ? { ...current, ...updater(current) } : current);
            return;
        }
        updateActiveAgent((agent) => ({ ...agent, ...updater(agent) }));
    };

    const updateEditingEnv = (nextEntries: EnvRow[]): void => {
        if (draftAgent) {
            setDraftAgent((current) => current ? { ...current, env: nextEntries } : current);
            return;
        }
        setEditedEnvRows(isEqual(nextEntries, Object.entries(activeAgent?.env ?? {})) ? null : nextEntries);
    };

    const fieldErrors: Record<string, string> = {};
    const builtin = snapshot && trimBuiltinConfig(snapshot.builtinAgent);
    const savedBuiltin = initialSnapshotRef.current?.builtinAgent;
    const endpointChanged = isBuiltinSelected && builtin && savedBuiltin && !sameModelEndpoint(savedBuiltin, builtin.provider, builtin.baseUrl);
    const showKeyHint = endpointChanged && savedBuiltin?.apiKey === SECRET_PLACEHOLDER && !builtin?.apiKey;
    const keyHint = showKeyHint ? <div className="hint" role="status">{apiErrorMessage({ code: 'secret_endpoint_changed' })}</div> : null;
    const saveDisabled = pendingPrompt || saving || fetchingModels || !hasUnsavedChanges || (isBuiltinSelected && !builtin?.model);
    const modelHint = !builtinModelOptions.length ? t('modelListEmptyHint') : t('modelListDraftHint');
    if (isBuiltinSelected && builtin) {
        if (!builtin.provider) fieldErrors['builtin-provider'] = t('providerRequired');
        if (!builtin.model) fieldErrors['builtin-model'] = t('modelRequired');
        else if (builtin.models && !builtin.models.some((item) => item.id === builtin.model)) {
            fieldErrors['builtin-model'] = t('defaultModelNotInCatalog');
        }
        if (!builtin.baseUrl) fieldErrors['builtin-base-url'] = t('baseUrlRequired');
        else if (/\s/.test(builtin.baseUrl)) fieldErrors['builtin-base-url'] = apiErrorMessage({ code: 'base_url_whitespace' });
        if (/\s/.test(builtin.apiKey)) fieldErrors['builtin-api-key'] = apiErrorMessage({ code: 'api_key_whitespace' });
        if (builtin.apiKey === SECRET_PLACEHOLDER && endpointChanged) {
            fieldErrors['builtin-api-key'] = apiErrorMessage({ code: 'secret_endpoint_changed' });
        }
        const threshold = Number(builtin.autoCompactThreshold ?? 80);
        if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100) fieldErrors['builtin-compact-threshold'] = t('autoCompactThresholdInvalid');
    } else if (editingAgent && !isReadOnlyAgent) {
        if (draftAgent) {
            if (!draftAgent.name.trim()) fieldErrors['new-agent-name'] = t('newAgentNameRequired');
            else if (
                snapshot?.agentServers.some((agent) => agent.name === draftAgent.name.trim()) === true
                || snapshot?.catalogAgents?.some((agent) => agent.name === draftAgent.name.trim()) === true
                || draftAgent.name.trim() === 'msinsight-native'
            ) {
                fieldErrors['new-agent-name'] = t('agentNameUnique');
            }
        }
        if (!editingAgent.command.trim()) fieldErrors['agent-command'] = t('commandRequired');
        editingAgent.args.forEach((arg, index) => {
            if (!arg.trim()) fieldErrors[`agent-arg-${index}`] = t('argsRequired');
        });
        const envKeys = new Map<string, string>();
        envEntries.forEach(([rawKey], index) => {
            const key = rawKey.trim();
            const field = `agent-env-${index}`;
            if (!key) fieldErrors[field] = t('envKeysRequired');
            else if (/\s/.test(key)) fieldErrors[field] = apiErrorMessage({ code: 'env_key_whitespace' });
            else {
                const previousField = envKeys.get(key);
                if (previousField) {
                    fieldErrors[field] = apiErrorMessage({ code: 'env_key_duplicate' });
                    fieldErrors[previousField] = fieldErrors[field];
                }
                envKeys.set(key, field);
            }
        });
    }

    const invalidEnvFields = Object.keys(fieldErrors).filter((field) => field.startsWith('agent-env-'));

    TIMEOUT_FIELDS.forEach(({ field, id }) => {
        const value = snapshot?.sessionConfig[field];
        if (value !== undefined && (!Number.isInteger(value / 1000) || value < MIN_TIMEOUT_SECONDS * 1000 || value > MAX_TIMEOUT_SECONDS * 1000)) {
            fieldErrors[id] = t('timeoutInvalid', { min: MIN_TIMEOUT_SECONDS, max: MAX_TIMEOUT_SECONDS });
        }
    });
    const hasTimeoutError = TIMEOUT_FIELDS.some(({ id }) => Boolean(fieldErrors[id]));

    const getFieldError = (field: string): string | undefined => (validationAttempted || touchedFields[field]) ? fieldErrors[field] : undefined;
    const fieldProps = (field: string): Pick<InputProps, 'aria-invalid' | 'aria-describedby' | 'status' | 'onBlur'> => ({
        'aria-invalid': Boolean(getFieldError(field)),
        'aria-describedby': getFieldError(field) ? `${field}-error` : undefined,
        status: getFieldError(field) ? 'error' as const : undefined,
        onBlur: () => setTouchedFields((current) => ({ ...current, [field]: true })),
    });
    const trimmedFieldProps = (field: string, update: (value: string) => void): ReturnType<typeof fieldProps> & Pick<InputProps, 'onChange'> => {
        const props = fieldProps(field);
        return {
            ...props,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => update(event.target.value),
            onBlur: (event: React.FocusEvent<HTMLInputElement>) => {
                props.onBlur?.(event);
                const { value, readOnly } = event.target;
                if (!readOnly && value !== value.trim()) update(value.trim());
            },
        };
    };
    const renderFieldLabel = (label: string, help: string, htmlFor?: string, placement: 'topLeft' | 'top' = 'topLeft'): JSX.Element => (
        <div className="field-label-with-help">
            <label htmlFor={htmlFor}>{label}</label>
            <Tooltip
                arrowPointAtCenter
                overlayInnerStyle={{ maxWidth: 'min(320px, 65vw)' }}
                placement={placement}
                title={help}
                trigger={['hover', 'focus']}
                zIndex={1200}
            >
                <button aria-label={t('fieldHelpLabel', { field: label })} className="settings-help-button" type="button">
                    <QuestionCircleOutlined />
                </button>
            </Tooltip>
        </div>
    );
    const renderFieldError = (field: string): React.ReactNode => {
        const fieldError = getFieldError(field);
        return fieldError ? <div className="error" id={`${field}-error`} role="alert">{fieldError}</div> : null;
    };
    const renderConnectionField = (field: 'baseUrl' | 'apiKey'): JSX.Element => {
        const isKey = field === 'apiKey';
        const id = isKey ? 'builtin-api-key' : 'builtin-base-url';
        const FieldInput = isKey ? PasswordInput : Input;
        const update = (value: string): void => {
            if (snapshot) updateBuiltinDraft({ ...snapshot.builtinAgent, [field]: value });
        };
        return (
            <div className="row">
                <label htmlFor={id}>{t(field)}</label>
                <div className="field-control">
                    <FieldInput
                        {...trimmedFieldProps(id, update)}
                        className={isKey ? 'settings-password' : 'settings-input'}
                        id={id}
                        value={snapshot?.builtinAgent[field]}
                    />
                    {renderFieldError(id)}
                    {isKey && keyHint}
                </div>
            </div>
        );
    };
    const scriptValidationErrors = [...new Set(Object.keys(fieldErrors).map(getFieldError).filter(Boolean))];
    const scriptHasError = Boolean(scriptError) || scriptValidationErrors.length > 0;
    const scriptConfigHelp = isBuiltinSelected
        ? t('builtinScriptConfigHelp')
        : isCreatingAgent
            ? t('newAgentScriptConfigHelp')
            : t('agentScriptConfigHelp');

    const buildSavePayload = (): AgentConfigSnapshot | null => {
        if (!snapshot || !builtin) return null;
        const env = invalidEnvFields.length ? undefined : Object.fromEntries(envEntries.map(([key, value]) => [key.trim(), value]));
        const agentServers = snapshot.agentServers.map((agent) => {
            if (isCreatingAgent || agent.name !== selectedAgentName) return agent;
            return {
                ...agent,
                command: agent.command.trim(),
                args: agent.args.map((arg) => arg.trim()),
                env: env ?? agent.env,
            };
        });
        let activeAgentName = saveAndSwitchSelected && selectedAgentName ? selectedAgentName : snapshot.activeAgentName;
        if (draftAgent) {
            const newAgent = {
                name: draftAgent.name.trim(),
                command: draftAgent.command.trim(),
                args: draftAgent.args.map((arg) => String(arg).trim()),
                env: env ?? {},
            };
            agentServers.push(newAgent);
            if (draftAgent.saveAndSwitch) activeAgentName = newAgent.name;
        }
        return {
            ...snapshot,
            activeAgentName,
            builtinAgent: builtin,
            agentServers,
            sessionConfig: {
                ...snapshot.sessionConfig,
                defaultAllowlist: {
                    ...snapshot.sessionConfig.defaultAllowlist,
                    extraPaths: snapshot.sessionConfig.defaultAllowlist.extraPaths.map((path) => String(path).trim()).filter(Boolean),
                },
            },
        };
    };

    const handleFetchModels = async (): Promise<void> => {
        if (!snapshot || !builtin || fetchingModels || saving || scriptError) return;
        // OpenAI and Anthropic can list models at their default endpoint before a URL is configured.
        const useDefaultUrl = !builtin.baseUrl && ['openai', 'anthropic'].includes(builtin.provider);
        if (fieldErrors['builtin-api-key'] || (!useDefaultUrl && fieldErrors['builtin-base-url']) || fieldErrors['builtin-provider']) {
            setTouchedFields((current) => ({ ...current, 'builtin-api-key': true, 'builtin-base-url': true, 'builtin-provider': true }));
            return;
        }
        const requested = builtin;
        const requestId = ++modelRequestRef.current;
        setFetchingModels(true);
        setError(null);
        try {
            const result = await fetchBuiltinAgentModels(requested);
            if (requestId !== modelRequestRef.current) return;
            const models = result.models;
            const model = models.some((item) => item.id === requested.model) ? requested.model : '';
            const builtinAgent = { ...requested, model, models };
            // Reject stale results if fields changed while the network request was pending.
            setSnapshot((current) => current && isEqual(current.builtinAgent, snapshot.builtinAgent)
                ? { ...current, builtinAgent } : current);
            if (configMode === 'script') setScriptValue(JSON.stringify(getBuiltinScriptConfig(builtinAgent), null, 2));
            if (result.truncated) showMessage('warning', t('modelListTruncated'));
        } catch (nextError) {
            if (requestId === modelRequestRef.current) {
                setError(nextError instanceof ApiRequestError ? nextError
                    : new ApiRequestError(502, '/api/agent-config/builtin/models', { code: 'model_list_failed' }));
            }
        } finally {
            if (requestId === modelRequestRef.current) setFetchingModels(false);
        }
    };

    const showConfigError = (nextError: unknown): void => {
        if (isBackendUnavailableError(nextError)) return;
        const errorMessage = nextError instanceof ApiRequestError ? apiErrorMessage(nextError.body)
            : nextError instanceof Error ? nextError.message : String(nextError);
        setError(nextError instanceof Error ? nextError : errorMessage);
        showMessage('error', errorMessage);
    };

    const handleRemoveAgent = async (): Promise<void> => {
        const initial = initialSnapshotRef.current;
        if (!agentToRemove || !snapshot || !initial || pendingPrompt || savingRef.current || fetchingModels) return;
        savingRef.current = true;
        setSaving(true);
        setError(null);
        let rollbackFailed = false;
        try {
            let saved: AgentConfigSnapshot;
            try {
                saved = await removeAgentServer(agentToRemove);
            } catch (removeError) {
                if (!(removeError instanceof ApiRequestError && removeError.body?.saved === true)) throw removeError;
                rollbackFailed = true;
                saved = await fetchAgentConfig();
            }
            // Merge valid local edits with server updates, keeping incomplete rows in the form.
            let local = snapshot;
            if (editedEnvRows && !invalidEnvFields.length) {
                const env = Object.fromEntries(editedEnvRows);
                local = {
                    ...snapshot,
                    agentServers: snapshot.agentServers.map((agent) => agent.name === selectedAgentName ? { ...agent, env } : agent),
                };
                setEditedEnvRows(null);
            }
            const next = mergeAfterRemoval(initial, local, saved);
            initialSnapshotRef.current = saved;
            setSnapshot(next);
            const selected = findExternalAgent(next, selectedAgentName);
            if (selectedAgentName === agentToRemove || (!isBuiltinSelected && !selected && !draftAgent)) {
                if (draftAgent) setSelectedAgentName(saved.activeAgentName);
                else navigate({ type: 'select', agentName: saved.activeAgentName }, next);
            } else if (configMode === 'script' && !draftAgent && !scriptError) {
                const config = isBuiltinSelected
                    ? getBuiltinScriptConfig(next.builtinAgent)
                    : selected && getExternalScriptConfig(selected, false);
                if (config && !isEqual(config, getScriptConfig())) setScriptValue(JSON.stringify(config, null, 2));
            }
            // A removal only needs the picker unless the runtime actually switched Agents.
            await applyAgentConfigSnapshot(saved, { refreshSessionOptions: false });
        } catch (nextError) {
            if (!rollbackFailed) showConfigError(nextError);
        } finally {
            if (rollbackFailed) showConfigError(t('removeAgentRollbackFailed'));
            setAgentToRemove(null);
            savingRef.current = false;
            setSaving(false);
        }
    };

    const handleSave = async (destination: SettingsNavigation = { type: 'close' }): Promise<void> => {
        if (savingRef.current || saveDisabled) return;
        setPendingNavigation(null);
        setError(null);
        setValidationAttempted(true);
        if (configMode === 'script' && scriptError) {
            return;
        }
        const payload = buildSavePayload();
        const initialSnapshot = initialSnapshotRef.current;
        if (!payload || !initialSnapshot) return;
        const agentDefinitionsChanged = !isEqual(payload.agentServers, initialSnapshot.agentServers);
        const agentServersChanged = agentDefinitionsChanged || payload.activeAgentName !== initialSnapshot.activeAgentName;
        const builtinAgentChanged = !isEqual(payload.builtinAgent, initialSnapshot.builtinAgent);
        const sessionConfigChanged = !isEqual(payload.sessionConfig, initialSnapshot.sessionConfig);
        const builtinValidationRequired = builtinAgentChanged
            || (payload.activeAgentName === 'msinsight-native' && payload.activeAgentName !== initialSnapshot.activeAgentName);
        const validationRequired = isBuiltinSelected
            ? builtinValidationRequired
            : agentDefinitionsChanged || editedEnvRows !== null || !isEqual(snapshot?.agentServers, initialSnapshot.agentServers);
        if (hasTimeoutError || (validationRequired && Object.keys(fieldErrors).length)) {
            if (hasTimeoutError) setShowAdvanced(true);
            requestAnimationFrame(() => {
                const invalidField = panelRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
                invalidField?.scrollIntoView?.({ block: 'nearest' });
                invalidField?.focus();
            });
            return;
        }
        savingRef.current = true;
        setSaving(true);
        setError(null);
        const acceptSavedSection = (section: 'builtinAgent' | 'sessionConfig' | 'agentServers', saved: AgentConfigSnapshot): void => {
            const changes = section === 'agentServers'
                ? { agentServers: saved.agentServers, activeAgentName: saved.activeAgentName }
                : { [section]: saved[section] };
            initialSnapshotRef.current = { ...(initialSnapshotRef.current ?? initialSnapshot), ...changes };
            setSnapshot((current) => current ? { ...current, ...changes } : current);
            if (section === 'agentServers') {
                setEditedEnvRows(null);
                if (draftAgent) {
                    setSelectedAgentName(draftAgent.name.trim());
                    setDraftAgent(null);
                }
                setSaveAndSwitchSelected(false);
            }
        };
        const saveSection = async (
            section: 'builtinAgent' | 'sessionConfig' | 'agentServers',
            save: () => Promise<AgentConfigSaveResult>,
        ): Promise<void> => {
            let result: AgentConfigSaveResult;
            try {
                result = await save();
            } catch (saveError) {
                if (saveError instanceof ApiRequestError && saveError.body?.saved === true) {
                    try {
                        const persisted = await fetchAgentConfig();
                        acceptSavedSection(section, persisted);
                        await applyAgentConfigSnapshot(persisted);
                    } catch (_syncError) {
                        // Keep the original save/reload error if reading or synchronizing settings fails.
                    }
                }
                throw saveError;
            }
            acceptSavedSection(section, result.snapshot ?? payload);
        };
        try {
            if (builtinAgentChanged) {
                await saveSection('builtinAgent', () => saveBuiltinAgentConfig(payload.builtinAgent));
            }
            if (sessionConfigChanged) {
                await saveSection('sessionConfig', () => saveAgentSessionConfig(payload.sessionConfig));
            }
            if (agentServersChanged) {
                await saveSection('agentServers', () => saveAgentServersConfig({
                    activeAgentName: payload.activeAgentName,
                    agentServers: payload.agentServers,
                }));
            }
            const savedSnapshot = initialSnapshotRef.current ?? initialSnapshot;
            setSnapshot(savedSnapshot);
            initialSnapshotRef.current = savedSnapshot;
            await applyAgentConfigSnapshot(savedSnapshot);
            setDraftAgent(null);
            navigate(destination, savedSnapshot);
            showMessage('success', t('settingsSaved'));
        } catch (nextError) {
            showConfigError(nextError);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    const renderAgentHint = (): JSX.Element | null => {
        if (isBuiltinSelected) return <Alert message={t('builtinAgentHint')} />;
        if (!catalogAgent || draftAgent) return null;
        const guide = isCatalogAvailable ? undefined : resolveAgentInstallGuide(catalogAgent.name, i18n.language);
        if (guide) return <AgentInstallHint guide={guide} />;
        return (
            <>
                <Alert message={isCatalogAvailable ? t('discoveredAgentHint') : t('discoveredAgentUnavailableHint')} />
                <button className="copy-agent-button" onClick={() => requestNavigation({ type: 'copy' })} type="button">
                    {t('copyAgentConfig')}
                </button>
            </>
        );
    };

    return (
        <Container>
            {trigger ? <span className="settings-trigger" onClick={() => setOpen(true)}>{trigger}</span> : null}
            {open && agentToRemove && <ConfirmDialog
                busy={saving}
                confirmDisabled={pendingPrompt}
                onCancel={() => setAgentToRemove(null)}
                onConfirm={() => { void handleRemoveAgent(); }}
                title={t('removeAgent')}
            >
                {t('removeAgentDescription', { name: agentToRemove })}
            </ConfirmDialog>}
            {open && customModelOpen && <Modal
                className="settings-confirm"
                footer={[
                    <Button key="cancel" onClick={() => setCustomModelOpen(false)} size="small">{t('cancel')}</Button>,
                    <Button disabled={!customModelId.trim() || saving} key="confirm" onClick={confirmCustomModel} size="small" type="primary">{t('confirmCustomModel')}</Button>,
                ]}
                getContainer={false}
                maskClosable={false}
                onCancel={() => setCustomModelOpen(false)}
                open
                title={t('configureCustomModel')}
                zIndex={1100}
            >
                <div className="row">
                    <label htmlFor="custom-model-id">{t('customModelId')}</label>
                    <Input
                        {...trimmedFieldProps('custom-model-id', setCustomModelId)}
                        aria-describedby="custom-model-id-hint"
                        autoFocus
                        className="settings-input"
                        id="custom-model-id"
                        value={customModelId}
                    />
                    <div className="hint" id="custom-model-id-hint">{t('customModelIdHint')}</div>
                </div>
            </Modal>}
            {pendingNavigation && <Modal
                className="settings-confirm"
                footer={[
                    <Button key="cancel" onClick={() => setPendingNavigation(null)} size="small">{t('cancel')}</Button>,
                    <Button key="discard" onClick={discardAndNavigate} size="small">{t('discardChanges')}</Button>,
                    <Button disabled={saveDisabled} key="save" onClick={() => { void handleSave(pendingNavigation); }} size="small" type="primary">{t('saveChanges')}</Button>,
                ]}
                getContainer={false}
                maskClosable={false}
                onCancel={() => setPendingNavigation(null)}
                open
                title={t('unsavedChangesTitle')}
                zIndex={1100}
            >
                <p>{t('unsavedChangesDescription', { name: draftAgent ? draftAgent.name.trim() || t('newAgent') : isBuiltinSelected ? t('builtinAgentCardName') : selectedAgentName })}</p>
                {snapshot && !isEqual(snapshot.sessionConfig, initialSnapshotRef.current?.sessionConfig) && <p>{t('unsavedSessionChanges')}</p>}
            </Modal>}
            <Drawer
                className={`settings-drawer${panelScrollState.hasContentAbove ? ' content-scrolled' : ''}`}
                closable={false}
                getContainer={false}
                keyboard={!saving && !pendingNavigation && !customModelOpen && !agentToRemove}
                mask
                maskClosable={!saving && !pendingNavigation && !customModelOpen && !agentToRemove}
                onClose={() => requestNavigation({ type: 'close' })}
                open={open}
                placement="right"
                title={(
                    <div className="settings-header">
                        <button aria-label={t('back')} className="settings-back" disabled={saving} onClick={() => requestNavigation({ type: 'close' })} type="button">
                            <img alt="" src={backIcon} />
                        </button>
                        <span>{t('agentRuntimeSettings')}</span>
                    </div>
                )}
                width="100%"
            >
                <fieldset className="settings-layout" disabled={saving || loading}>
                    <div className="panel" onScroll={(event) => updatePanelScrollState(event.currentTarget)} ref={panelRef}>
                    {loading ? <div className="hint">{t('loadingSettings')}</div> : null}
                    {pendingPrompt ? (
                        <div className="warning" role="status">
                            {t('agentBusy')}
                        </div>
                    ) : null}
                    {displayedError ? <div className="error">{displayedError}</div> : null}
                    {snapshot && (editingAgent || isBuiltinSelected) ? (
                        <>
                            <div className="section">
                                <AgentCardGrid
                                    catalogAgents={snapshot.catalogAgents}
                                    customAgents={snapshot.agentServers}
                                    draftName={draftAgent?.name}
                                    onAdd={() => requestNavigation({ type: 'create' })}
                                    onRemove={setAgentToRemove}
                                    onSelect={(agentName) => requestNavigation({ type: 'select', agentName })}
                                    removeDisabled={pendingPrompt || fetchingModels}
                                    selectedName={selectedAgentName}
                                />
                                {renderAgentHint()}
                                <div aria-label={t('configMode')} className="config-tabs" role="tablist">
                                    <button
                                        aria-selected={configMode === 'form'}
                                        className={`config-tab${configMode === 'form' ? ' active' : ''}`}
                                        onClick={() => switchConfigMode('form')}
                                        role="tab"
                                        type="button"
                                    >
                                        {t('formConfig')}
                                    </button>
                                    <button
                                        aria-selected={configMode === 'script'}
                                        className={`config-tab${configMode === 'script' ? ' active' : ''}`}
                                        onClick={() => switchConfigMode('script')}
                                        role="tab"
                                        type="button"
                                    >
                                        {t('scriptConfig')}
                                    </button>
                                </div>
                                {isBuiltinSelected && configMode === 'script' ? <div className="row">
                                    <Button disabled={fetchingModels || saving || Boolean(scriptError)} onClick={() => { void handleFetchModels(); }} size="small">
                                        {fetchingModels ? t('fetchingModels') : t('fetchModelsFromService')}
                                    </Button>
                                    {keyHint ?? <div className="hint">{modelHint}</div>}
                                </div> : null}
                                {configMode === 'form' ? <>
                                {isCreatingAgent ? (
                                    <div className="row">
                                        <label htmlFor="new-agent-name">{t('newAgentName')}</label>
                                        <div className="field-control">
                                            <Input {...trimmedFieldProps('new-agent-name', (name) => setDraftAgent((current) => current ? { ...current, name } : current))} className="settings-input" id="new-agent-name" type="text" value={draftAgent?.name ?? ''} />
                                            {renderFieldError('new-agent-name')}
                                        </div>
                                    </div>
                                ) : <div className="row">
                                    <label htmlFor="agent-name">{t('agentName')}</label>
                                    <Input className="settings-input" id="agent-name" readOnly type="text" value={isBuiltinSelected ? t('builtinAgentCardName') : activeAgent?.name ?? ''} />
                                </div>}
                                {isBuiltinSelected ? <>
                                {renderConnectionField('apiKey')}
                                {renderConnectionField('baseUrl')}
                                <div className="row">
                                    <label htmlFor="builtin-provider">{t('provider')}</label>
                                    <div className="field-control">
                                        <AgentSelect
                                            aria-invalid={Boolean(getFieldError('builtin-provider'))}
                                            aria-describedby={getFieldError('builtin-provider') ? 'builtin-provider-error' : undefined}
                                            className="settings-select" id="builtin-provider" dropdownZIndex={1050}
                                            disabled={saving || fetchingModels || Boolean(pendingNavigation)}
                                            onBlur={() => setTouchedFields((current) => ({ ...current, 'builtin-provider': true }))}
                                            options={[
                                                { value: 'openai', label: 'OpenAI' },
                                                { value: 'openai-compatible', label: 'OpenAI-compatible' },
                                                { value: 'anthropic', label: 'Anthropic' },
                                            ]}
                                            value={snapshot.builtinAgent.provider}
                                            onChange={(provider) => updateBuiltinDraft({ ...snapshot.builtinAgent, provider })}
                                        />
                                        {renderFieldError('builtin-provider')}
                                    </div>
                                </div>
                                <div className="row">
                                    <div className="model-field-header">
                                        <label htmlFor="builtin-model">{t('defaultModel')}</label>
                                        <Button disabled={fetchingModels || saving} onClick={() => { void handleFetchModels(); }} size="small">
                                            {fetchingModels ? t('fetchingModels') : t('fetchModelsFromService')}
                                        </Button>
                                    </div>
                                    <div className="field-control">
                                        <AgentSelect
                                            aria-invalid={Boolean(getFieldError('builtin-model'))}
                                            aria-describedby={getFieldError('builtin-model') ? 'builtin-model-error' : undefined}
                                            className="settings-select" id="builtin-model" dropdownZIndex={1050}
                                            disabled={saving || Boolean(pendingNavigation)}
                                            onBlur={() => setTouchedFields((current) => ({ ...current, 'builtin-model': true }))}
                                            options={builtinModelOptions} value={snapshot.builtinAgent.model}
                                            placeholder={t('selectDefaultModel')}
                                            search={{ placeholder: t('searchModels'), noResultsText: t('noMatchingModels') }}
                                            topAction={{ label: t('configureCustomModel'), onClick: () => {
                                                setCustomModelId('');
                                                setCustomModelOpen(true);
                                            } }}
                                            onChange={selectBuiltinModel}
                                            onRemove={removeBuiltinModel}
                                        />
                                        {renderFieldError('builtin-model')}
                                    </div>
                                    <div className="hint">{modelHint}</div>
                                </div>
                                <div className="row">
                                    <div className="model-field-header">
                                        <label htmlFor="builtin-context-budget">{t('contextBudgetLabel')}</label>
                                        <Checkbox
                                            checked={snapshot.builtinAgent.contextBudgetTokens === LONG_CONTEXT_BUDGET_TOKENS}
                                            onChange={(event) => setSnapshot((current) => current ? ({
                                                ...current,
                                                builtinAgent: {
                                                    ...current.builtinAgent,
                                                    contextBudgetTokens: event.target.checked
                                                        ? LONG_CONTEXT_BUDGET_TOKENS
                                                        : DEFAULT_CONTEXT_BUDGET_TOKENS,
                                                },
                                            }) : current)}
                                        >
                                            {t('useLongContextBudget')}
                                        </Checkbox>
                                    </div>
                                    <div className="field-control">
                                        <span className="settings-static-value" id="builtin-context-budget">
                                            {formatContextBudget(snapshot.builtinAgent.contextBudgetTokens)}
                                        </span>
                                    </div>
                                </div>
                                <div className="row">
                                    <label htmlFor="builtin-compact-threshold">{t('autoCompactThresholdLabel')}</label>
                                    <div className="field-control">
                                        <InputNumber
                                            className="session-number"
                                            id="builtin-compact-threshold"
                                            max={100}
                                            min={1}
                                            onChange={(value) => setSnapshot((current) => current ? ({
                                                ...current,
                                                builtinAgent: { ...current.builtinAgent, autoCompactThreshold: Number(value ?? 80) },
                                            }) : current)}
                                            step={5}
                                            value={snapshot.builtinAgent.autoCompactThreshold ?? 80}
                                        />
                                        {renderFieldError('builtin-compact-threshold')}
                                        <div className="hint">{t('autoCompactThresholdHint')}</div>
                                    </div>
                                </div>
                                </> : editingAgent ? <>
                                <div className="row">
                                    {renderFieldLabel(t('command'), t('commandHelp'), 'agent-command')}
                                    <div className="field-control"><Input {...trimmedFieldProps('agent-command', (command) => updateEditingAgent((agent) => ({ ...agent, command })))} className="settings-input" id="agent-command" readOnly={isReadOnlyAgent} type="text" value={editingAgent.command} />{renderFieldError('agent-command')}</div>
                                </div>
                                <div className="row">
                                    <div className="extra-path-header">
                                        {renderFieldLabel(t('args'), t('argsHelp'))}
                                        {isReadOnlyAgent ? null : <button className="path-add" onClick={() => updateEditingAgent((agent) => ({ ...agent, args: [...agent.args, ''] }))} type="button">
                                            <span aria-hidden="true" className="path-add-icon" />
                                            <span>{t('addArg')}</span>
                                        </button>}
                                    </div>
                                    {!editingAgent.args.length ? <div className="path-empty">{t('noArgs')}</div> : null}
                                    {editingAgent.args.map((arg, index) => (
                                        <div className={`path-row${isReadOnlyAgent ? ' readonly' : ''}`} key={`arg-${index}`}>
                                            <div className="field-control">
                                            <Input
                                                aria-label={t('argLabel', { index: index + 1 })}
                                                {...trimmedFieldProps(`agent-arg-${index}`, (value) => updateEditingAgent((agent) => ({
                                                    ...agent,
                                                    args: agent.args.map((item, itemIndex) => itemIndex === index ? value : item),
                                                })))}
                                                className="settings-input"
                                                readOnly={isReadOnlyAgent}
                                                type="text"
                                                value={arg}
                                            />
                                            {renderFieldError(`agent-arg-${index}`)}
                                            </div>
                                            {isReadOnlyAgent ? null : <button aria-label={t('removeArg', { index: index + 1 })} className="path-remove" onClick={() => updateEditingAgent((agent) => ({ ...agent, args: agent.args.filter((_, itemIndex) => itemIndex !== index) }))} title={t('removeArg', { index: index + 1 })} type="button">
                                                <span aria-hidden="true" className="path-remove-icon" />
                                            </button>}
                                        </div>
                                    ))}
                                </div>
                                <div className="row">
                                    <div className="extra-path-header">
                                        {renderFieldLabel(t('env'), t('envHelp'))}
                                        {isReadOnlyAgent ? null : <button className="path-add" onClick={() => updateEditingEnv([...envEntries, ['', '']])} type="button">
                                            <span aria-hidden="true" className="path-add-icon" />
                                            <span>{t('addEnvEntry')}</span>
                                        </button>}
                                    </div>
                                    {!envEntries.length ? <div className="path-empty">{t('noEnvEntries')}</div> : null}
                                    {envEntries.map(([key, value], index) => (
                                        <div className={`env-row${isReadOnlyAgent ? ' readonly' : ''}`} key={`env-${index}`}>
                                            <Input
                                                aria-label={t('envKeyLabel', { index: index + 1 })}
                                                {...trimmedFieldProps(`agent-env-${index}`, (nextKey) => updateEditingEnv(envEntries.map((entry, currentIndex) => currentIndex === index
                                                    ? [nextKey, entry[0].trim() !== nextKey.trim() && entry[1] === SECRET_PLACEHOLDER ? '' : entry[1]]
                                                    : entry)))}
                                                className="settings-input"
                                                placeholder={t('envKeyPlaceholder')}
                                                readOnly={isReadOnlyAgent}
                                                type="text"
                                                value={key}
                                            />
                                            <Input
                                                aria-label={t('envValueLabel', { index: index + 1 })}
                                                className="settings-input"
                                                onChange={(event) => updateEditingEnv(envEntries.map((entry, currentIndex) => currentIndex === index ? [entry[0], event.target.value] : entry))}
                                                placeholder={t('envValuePlaceholder')}
                                                readOnly={isReadOnlyAgent}
                                                type={isSecretEnvKey(key.trim()) ? 'password' : 'text'}
                                                value={value}
                                            />
                                            {isReadOnlyAgent ? null : <button aria-label={t('removeEnv', { index: index + 1 })} className="path-remove" onClick={() => updateEditingEnv(envEntries.filter((_, currentIndex) => currentIndex !== index))} title={t('removeEnv', { index: index + 1 })} type="button">
                                                <span aria-hidden="true" className="path-remove-icon" />
                                            </button>}
                                            {renderFieldError(`agent-env-${index}`)}
                                        </div>
                                    ))}
                                </div>
                                </> : null}
                                </> : <div className="script-config-panel" role="tabpanel">
                                    <div aria-describedby={scriptHasError ? 'agent-script-error' : undefined} aria-invalid={scriptHasError} className="script-editor-shell" tabIndex={-1}>
                                        <div className="script-config-toolbar">
                                            <span className="script-config-label">
                                                JSON
                                                <Tooltip placement="right" title={scriptConfigHelp} zIndex={1200}>
                                                    <button
                                                        aria-label={t('scriptConfigHelp')}
                                                        className="settings-help-button"
                                                        type="button"
                                                    >
                                                        <QuestionCircleOutlined />
                                                    </button>
                                                </Tooltip>
                                            </span>
                                            <div className="script-config-actions">
                                                <button className="script-format-button" disabled={isReadOnlyAgent} onClick={formatScriptValue} type="button">{t('formatJson')}</button>
                                                <button
                                                    aria-label={t('copyJson')}
                                                    className="script-copy-button"
                                                    onClick={() => {
                                                        copyScriptValue();
                                                    }}
                                                    title={t('copyJson')}
                                                    type="button"
                                                >
                                                    <img alt="" src={copyIcon} />
                                                </button>
                                            </div>
                                        </div>
                                        <Suspense fallback={<div className="hint">{t('loadingEditor')}</div>}>
                                            <JsonEditor
                                                ariaLabel={t('scriptConfig')}
                                                onChange={applyScriptValue}
                                                fieldResets={isBuiltinSelected ? (config) => connectionReset(snapshot.builtinAgent, config) : undefined}
                                                readOnly={saving || fetchingModels || isReadOnlyAgent}
                                                value={scriptValue}
                                            />
                                        </Suspense>
                                    </div>
                                    {scriptHasError && <div className="script-error" id="agent-script-error" role="alert">
                                        {scriptError ?? scriptValidationErrors.map((fieldError, index) => <div key={index}>{fieldError}</div>)}
                                    </div>}
                                </div>}
                            </div>
                            <div className="section session-section">
                                <button aria-expanded={showAdvanced} className="session-toggle" onClick={() => setShowAdvanced((current) => !current)} type="button">
                                    <img alt="" className="session-chevron" src={arrowDownIcon} />
                                    <span>{t('sessionConfig')}</span>
                                </button>
                                {showAdvanced ? <div className="session-content">
                                <div className="hint" id="timeout-range">{t('timeoutRange', { min: MIN_TIMEOUT_SECONDS, max: MAX_TIMEOUT_SECONDS })}</div>
                                {TIMEOUT_FIELDS.map(({ field, id, label, help }) => <div className="row" key={field}>
                                    {renderFieldLabel(t(label), t(help), id, 'top')}
                                    <div className="number-field">
                                        <InputNumber
                                            {...fieldProps(id)}
                                            aria-describedby={`${id}-unit timeout-range${getFieldError(id) ? ` ${id}-error` : ''}`}
                                            aria-valuemax={MAX_TIMEOUT_SECONDS}
                                            aria-valuemin={MIN_TIMEOUT_SECONDS}
                                            className="session-number"
                                            id={id}
                                            max={undefined}
                                            min={undefined}
                                            onChange={(value) => {
                                                setTouchedFields((current) => ({ ...current, [id]: true }));
                                                // Keep the snapshot/API in ms; NaN represents an empty, unsaveable draft.
                                                setSnapshot((current) => current ? ({
                                                    ...current,
                                                    sessionConfig: { ...current.sessionConfig, [field]: value === null ? NaN : Number(value) * 1000 },
                                                }) : current);
                                            }}
                                            onInput={(text) => {
                                                // InputNumber can otherwise retain/parse the last valid value for invalid text.
                                                if (Number.isFinite(parseTimeoutSeconds(text))) return;
                                                setTouchedFields((current) => ({ ...current, [id]: true }));
                                                setSnapshot((current) => current ? ({
                                                    ...current,
                                                    sessionConfig: { ...current.sessionConfig, [field]: NaN },
                                                }) : current);
                                            }}
                                            parser={(text) => text?.trim() ? parseTimeoutSeconds(text) : ''}
                                            step={1}
                                            value={Number.isFinite(snapshot.sessionConfig[field]) ? snapshot.sessionConfig[field] / 1000 : null}
                                        />
                                        <span className="number-unit" id={`${id}-unit`}>{t('timeoutUnit')}</span>
                                    </div>
                                    {renderFieldError(id)}
                                </div>)}
                                <div className="config-group-title">{t('rootContentConfig')}</div>
                                <label className="check-row">
                                    <input checked={snapshot.sessionConfig.defaultAllowlist.includeDocsRoot} onChange={(event) => setSnapshot((current) => current ? ({ ...current, sessionConfig: { ...current.sessionConfig, defaultAllowlist: { ...current.sessionConfig.defaultAllowlist, includeDocsRoot: event.target.checked } } }) : current)} type="checkbox" />
                                    <span>{t('includeDocsRoot')}</span>
                                </label>
                                <label className="check-row">
                                    <input checked={snapshot.sessionConfig.defaultAllowlist.includeAgentWorkspaceRoot} onChange={(event) => setSnapshot((current) => current ? ({ ...current, sessionConfig: { ...current.sessionConfig, defaultAllowlist: { ...current.sessionConfig.defaultAllowlist, includeAgentWorkspaceRoot: event.target.checked } } }) : current)} type="checkbox" />
                                    <span>{t('includeAgentWorkspaceRoot')}</span>
                                </label>
                                <label className="check-row">
                                    <input checked={snapshot.sessionConfig.defaultAllowlist.includeProjectRoot} onChange={(event) => setSnapshot((current) => current ? ({ ...current, sessionConfig: { ...current.sessionConfig, defaultAllowlist: { ...current.sessionConfig.defaultAllowlist, includeProjectRoot: event.target.checked } } }) : current)} type="checkbox" />
                                    <span>{t('includeProjectRoot')}</span>
                                </label>
                                <div className="row extra-path-section">
                                    <div className="extra-path-header">
                                        <label>{t('extraAllowlistPaths')}</label>
                                        <button className="path-add" onClick={() => setSnapshot((current) => current ? ({
                                            ...current,
                                            sessionConfig: {
                                                ...current.sessionConfig,
                                                defaultAllowlist: {
                                                    ...current.sessionConfig.defaultAllowlist,
                                                    extraPaths: [...extraPaths, ''],
                                                },
                                            },
                                        }) : current)} type="button">
                                            <span aria-hidden="true" className="path-add-icon" />
                                            <span>{t('addPath')}</span>
                                        </button>
                                    </div>
                                    {!extraPaths.length ? <div className="path-empty">{t('noExtraPaths')}</div> : null}
                                    {extraPaths.map((path, index) => (
                                        <div className="path-row" key={`extra-path-${index}`}>
                                            <Input
                                                aria-label={`${t('extraAllowlistPaths')} ${index + 1}`}
                                                className="settings-input"
                                                {...trimmedFieldProps(`extra-path-${index}`, (value) => setSnapshot((current) => current ? ({
                                                    ...current,
                                                    sessionConfig: {
                                                        ...current.sessionConfig,
                                                        defaultAllowlist: {
                                                            ...current.sessionConfig.defaultAllowlist,
                                                            extraPaths: extraPaths.map((item, itemIndex) => itemIndex === index ? value : item),
                                                        },
                                                    },
                                                }) : current))}
                                                type="text"
                                                value={path}
                                            />
                                            <button aria-label={t('removePath', { index: index + 1 })} className="path-remove" onClick={() => setSnapshot((current) => current ? ({
                                                ...current,
                                                sessionConfig: {
                                                    ...current.sessionConfig,
                                                    defaultAllowlist: {
                                                        ...current.sessionConfig.defaultAllowlist,
                                                        extraPaths: extraPaths.filter((_, itemIndex) => itemIndex !== index),
                                                    },
                                                },
                                            }) : current)} title={t('removePath', { index: index + 1 })} type="button">
                                                <span aria-hidden="true" className="path-remove-icon" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                                </div> : null}
                            </div>
                        </>
                    ) : null}
                    </div>
                    {snapshot && (editingAgent || isBuiltinSelected) ? <div className={`settings-footer${panelScrollState.hasContentBelow ? ' has-content-below' : ''}`}>
                        {isCreatingAgent ? <label className="check-row">
                            <input checked={draftAgent?.saveAndSwitch ?? false} onChange={(event) => setDraftAgent((current) => current ? { ...current, saveAndSwitch: event.target.checked } : current)} type="checkbox" />
                            <span>{t('saveAndSwitchThisAgent')}</span>
                        </label> : <label className="check-row">
                            <input
                                checked={saveAndSwitchSelected}
                                disabled={isCatalogSelected && !isCatalogAvailable}
                                onChange={(event) => setSaveAndSwitchSelected(event.target.checked)}
                                type="checkbox"
                            />
                            <span>{t('saveAndSwitchSelectedAgent')}</span>
                        </label>}
                        <div className="settings-footer-actions">
                            <Button disabled={saving} onClick={() => requestNavigation({ type: 'close' })} size="small" type="default">{t('cancel')}</Button>
                            <Button disabled={saveDisabled} onClick={() => { void handleSave(); }} size="small" type="primary">{saving ? t('saving') : t('save')}</Button>
                        </div>
                    </div> : null}
                </fieldset>
            </Drawer>
        </Container>
    );
};

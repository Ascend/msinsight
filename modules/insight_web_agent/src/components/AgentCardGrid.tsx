/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import styled from '@emotion/styled';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { resolveAgentKind } from '../agentBrand';
import { ReactComponent as RemoveAgentIcon } from '../icons/remove-agent.svg';
import type { AgentCatalogConfig, AgentConfigServer } from '../types';
import { AgentKindIcon } from './AgentKindIcon';

const Grid = styled.div`
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;

    .agent-card {
        position: relative;
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border: 1px solid ${(props): string => props.theme.borderColor};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 21px 6px 11px;
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .agent-card:hover,
    .custom-agent:hover > .agent-card {
        border-color: ${(props): string => props.theme.primaryColor};
    }

    .agent-card.selected {
        border-color: ${(props): string => props.theme.primaryColor};
    }

    .agent-card.selected::after {
        content: '';
        position: absolute;
        inset: -1px;
        z-index: 1;
        border: 2px solid ${(props): string => props.theme.primaryColor};
        border-radius: inherit;
        pointer-events: none;
    }

    .agent-card-badge {
        position: absolute;
        top: 0;
        right: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0 8px;
        border-radius: 0 calc(${(props): string => props.theme.borderRadiusLarge} - 1px) 0 8px;
        font-size: 12px;
        font-weight: 400;
        line-height: 20px;
        white-space: nowrap;
        pointer-events: none;
    }

    .agent-card-system-badge {
        background: linear-gradient(270deg, rgba(247, 191, 31, 1) 0%, rgba(247, 132, 31, 1) 100%);
        color: #fff;
    }

    .agent-card-status-badge {
        background: ${({ theme }) => theme.bgColorCommon};
        color: ${({ theme }) => theme.textColorSecondary};
    }

    .agent-card-icon {
        width: 26px;
        height: 26px;
        flex: 0 0 26px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: ${(props): string => props.theme.borderRadiusCircle};
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.primaryColor};
        font-size: 13px;
        font-weight: 600;
        text-transform: uppercase;
    }

    .agent-card-icon.logo {
        border-radius: 0;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .agent-card-icon img,
    .agent-card-icon [data-agent-icon] {
        width: 26px;
        height: 26px;
        object-fit: contain;
    }

    .agent-card-name {
        width: 100%;
        overflow: hidden;
        font-size: 14px;
        font-weight: 400;
        line-height: 20px;
        text-align: center;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    @media (max-width: 359px) {
        .agent-card,
        .agent-card-badge {
            padding-inline: 4px;
        }

        .agent-card-name {
            font-size: 13px;
        }
    }

    .agent-card.unavailable .agent-card-name {
        color: ${({ theme }) => theme.textColorSecondary};
    }

    .agent-card.unavailable .agent-card-icon {
        opacity: 0.72;
    }

    .agent-card.add-card {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .add-icon {
        position: relative;
        width: 26px;
        height: 26px;
    }

    .add-icon::before,
    .add-icon::after {
        position: absolute;
        top: 50%;
        left: 50%;
        content: '';
        background: ${(props): string => props.theme.textColorSecondary};
        transform: translate(-50%, -50%);
    }

    .add-icon::before {
        width: 22px;
        height: 1px;
    }

    .add-icon::after {
        width: 1px;
        height: 22px;
    }

    .custom-agent {
        position: relative;
        display: grid;
        min-width: 0;
    }

    .remove-agent {
        position: absolute;
        top: 4px;
        right: 4px;
        display: grid;
        place-items: center;
        width: 24px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: ${({ theme }) => theme.textColorSecondary};
        opacity: 0;
        pointer-events: none;
        cursor: pointer;
    }

    .custom-agent:hover .remove-agent,
    .remove-agent:focus-visible {
        opacity: 1;
        pointer-events: auto;
    }

    .remove-agent:enabled:hover, .remove-agent:focus-visible {
        color: ${({ theme }) => theme.primaryColor};
    }

    .remove-agent:disabled {
        color: ${({ theme }) => theme.textColorDisabled};
        cursor: not-allowed;
    }
`;

const AgentCardIcon = ({
    name,
}: {
    name?: string;
}): JSX.Element => {
    if (resolveAgentKind({ name })) {
        return <span aria-hidden="true" className="agent-card-icon logo"><AgentKindIcon name={name} /></span>;
    }
    return <span aria-hidden="true" className="agent-card-icon">{name?.trim()[0] ?? 'A'}</span>;
};

interface AgentCardGridProps {
    catalogAgents?: AgentCatalogConfig[];
    customAgents: AgentConfigServer[];
    draftName?: string;
    selectedName: string | null;
    removeDisabled: boolean;
    onSelect: (name: string) => void;
    onRemove: (name: string) => void;
    onAdd: () => void;
}

export const AgentCardGrid = ({
    catalogAgents = [], customAgents, draftName, selectedName, removeDisabled, onAdd, onSelect, onRemove,
}: AgentCardGridProps): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const selected = draftName === undefined ? selectedName : null;
    const renderCard = (name: string, unavailable = false): JSX.Element => {
        const builtin = name === 'msinsight-native';
        const label = builtin ? t('builtinAgentCardName') : name;
        return <button
            aria-pressed={selected === name}
            className={`agent-card${selected === name ? ' selected' : ''}${unavailable ? ' unavailable' : ''}`}
            key={name}
            onClick={() => onSelect(name)}
            title={unavailable ? t('agentNotDetectedHint') : label}
            type="button"
        >
            {builtin && <span aria-hidden="true" className="agent-card-badge agent-card-system-badge">{t('systemAgentBadge')}</span>}
            <AgentCardIcon name={name} />
            <span className="agent-card-name">{label}</span>
            {unavailable && <span className="agent-card-badge agent-card-status-badge">{t('agentNotDetected')}</span>}
        </button>;
    };
    return <Grid aria-label={t('agentToEdit')} className="agent-grid" role="group">
        {renderCard('msinsight-native')}
        {catalogAgents.map((agent) => renderCard(agent.name, !agent.available))}
        {customAgents.filter(({ name }) => name !== 'msinsight-native').map(({ name }) => <div className="custom-agent" key={name}>
            {renderCard(name)}
            <button
                aria-label={t('removeAgentLabel', { name })}
                className="remove-agent"
                disabled={removeDisabled}
                onClick={() => onRemove(name)}
                title={t('removeAgent')}
                type="button"
            >
                <RemoveAgentIcon height={18} width={18} />
            </button>
        </div>)}
        {draftName !== undefined && <button aria-pressed="true" className="agent-card selected" type="button">
            <AgentCardIcon name={draftName} />
            <span className="agent-card-name">{draftName.trim() || t('newAgent')}</span>
        </button>}
        <button className="agent-card add-card" onClick={onAdd} type="button">
            <span aria-hidden="true" className="add-icon" />
            <span className="agent-card-name">{t('addAgent')}</span>
        </button>
    </Grid>;
};

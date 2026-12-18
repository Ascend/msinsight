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
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
import { RightOutlined } from '@ant-design/icons';
import React from 'react';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import type { ActionItem } from '../types';
import { ConfirmationActions, ConfirmationCard } from './messageActions';

export interface ActionCommandDefinition {
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

const Card = styled(ConfirmationCard)`
    .action-approval-title {
        font-size: 16px;
        font-weight: 700;
    }

    .action-approval-section {
        display: grid;
        gap: 3px;
        margin-top: 8px;
    }

    .action-approval-details summary {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        list-style: none;
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
    }

    .action-approval-details summary::-webkit-details-marker {
        display: none;
    }

    .action-approval-details summary:hover {
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .action-approval-chevron {
        font-size: 10px;
    }

    .action-approval-details[open] .action-approval-chevron {
        transform: rotate(90deg);
    }

    .action-approval-label {
        color: ${(props): string => props.theme.textColorSecondary};
        font-size: 12px;
    }

    .action-approval-value {
        overflow-wrap: anywhere;
    }

    .action-approval-code {
        max-height: 160px;
        margin: 0;
        overflow: auto;
        border-radius: ${(props): string => props.theme.borderRadiusSmall};
        padding: 7px;
        background: ${(props): string => props.theme.bgColorDark};
        color: ${(props): string => props.theme.textColorPrimary};
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 11px;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
    }

    summary:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: 2px;
    }
`;

export const ActionApprovalCard = ({
    action,
    definition,
    executing,
    onApprove,
    onCancel,
}: {
    action: ActionItem;
    definition: ActionCommandDefinition;
    executing: boolean;
    onApprove: () => void;
    onCancel: () => void;
}): JSX.Element => {
    const { t, i18n } = useTranslation('insightWebAgent');
    return (
        <Card>
            <div className="action-approval-title">{t('actionApprovalTitle')}</div>
            <div className="action-approval-value">{i18n.language.startsWith('en') && action.descriptionEn ? action.descriptionEn : action.description}</div>
            <details className="action-approval-details">
                <summary>
                    {t('actionDetails')}
                    <RightOutlined aria-hidden className="action-approval-chevron" />
                </summary>
                <section className="action-approval-section">
                    <span className="action-approval-label">{t('actionTrustedCapability')}</span>
                    <strong className="action-approval-value">{definition.title}</strong>
                    <span className="action-approval-value">{definition.description}</span>
                </section>
                <section className="action-approval-section">
                    <span className="action-approval-label">{t('actionCommand')}</span>
                    <pre className="action-approval-code">{action.command}</pre>
                </section>
                <section className="action-approval-section">
                    <span className="action-approval-label">{t('actionArguments')}</span>
                    <pre className="action-approval-code">{JSON.stringify(action.args, null, 2)}</pre>
                </section>
            </details>
            <ConfirmationActions>
                <button disabled={executing} onClick={onCancel} type="button">{t('cancel')}</button>
                <button className="primary" disabled={executing} onClick={onApprove} type="button">
                    {executing ? t('actionExecuting') : t('actionApprove')}
                </button>
            </ConfirmationActions>
        </Card>
    );
};

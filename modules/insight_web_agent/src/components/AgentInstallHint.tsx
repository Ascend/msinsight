/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { CopyOutlined, ExportOutlined } from '@ant-design/icons';
import styled from '@emotion/styled';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '@insight/lib/components';
import { copyToClipboard } from '@insight/lib/utils';
import type { AgentInstallGuide } from '../agentInstallGuide';

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-top: 8px;

    .ant-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 0 12px;
        line-height: 1;
        text-align: center;
    }

    .ant-btn > .anticon + span {
        margin-left: 0;
    }

    a {
        color: ${(props): string => props.theme.primaryColor};
        &:hover, &:focus-visible {
            text-decoration: underline;
        }
    }
`;

export const AgentInstallHint = ({ guide }: { guide: AgentInstallGuide }): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const prompt = t(guide.requiresAdapter ? 'agentInstallAdapterPrompt' : 'agentInstallPrompt', {
        agentName: guide.name,
        url: guide.rawUrl,
    });
    return (
        <Alert message={(
            <>
                <div>{t('agentInstallDescription', { agentName: guide.name })}</div>
                <Actions>
                    <Button className="agent-install-prompt" onClick={() => { void copyToClipboard(prompt); }} size="small" type="primary">
                        <CopyOutlined aria-hidden="true" />{t('copyAgentInstallPrompt')}
                    </Button>
                    <a href={guide.guideUrl} rel="noopener noreferrer" target="_blank">
                        {t('viewAgentInstallGuide')} <ExportOutlined aria-hidden="true" />
                    </a>
                </Actions>
            </>
        )} />
    );
};

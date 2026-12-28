/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React from 'react';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import insightLogo from '../icons/logo-insight.svg';
import closeIcon from '../icons/close.svg';
import type { GuideId } from '../types';

const guideLabels = {
    'memory-tuning-assistant': 'memoryGuideTitle',
    'slow-card-analysis-assistant': 'slowGuideTitle',
    rag: 'ragGuideLabel',
} as const;

const Badge = styled.span`
    --accent: ${p => p.theme.mode === 'dark' ? '#b4ccff' : '#2957a8'};
    display: flex;
    align-items: center;
    gap: 5px;
    width: fit-content;
    max-width: 100%;
    box-sizing: border-box;
    margin-bottom: 5px;
    padding: 2px 8px 2px 6px;
    border-radius: 6px;
    background: linear-gradient(105deg, #008cff14, #7657ff12);
    box-shadow: inset 0 0 0 1px #578aff26;
    color: var(--accent);
    font-size: 13px;
    font-weight: 500;
    line-height: 20px;
    overflow-wrap: anywhere;
    .expert-logo { flex: none; }
    button {
        flex: none;
        width: 22px;
        height: 22px;
        display: grid;
        place-items: center;
        margin: -1px -6px -1px -2px;
        padding: 0;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: inherit;
        cursor: pointer;
    }
    button::before {
        content: '';
        width: 12px;
        height: 12px;
        background: currentColor;
        -webkit-mask: url(${closeIcon}) center / contain no-repeat;
        mask: url(${closeIcon}) center / contain no-repeat;
    }
    button:hover, button:focus-visible { background: color-mix(in srgb, var(--accent) 14%, transparent); }
`;

export function GuideLabel({ id, prompt, onRemove }: {
    id: GuideId;
    prompt?: string;
    onRemove?: () => void;
}): JSX.Element {
    const { t } = useTranslation('insightWebAgent');
    const title = t(guideLabels[id]);
    return <Badge className="guide-label" data-guide={id} title={prompt}>
        <img className="expert-logo" src={insightLogo} width="16" height="16" alt="" aria-hidden="true" />
        <span>{title}</span>
        {onRemove && <button type="button" aria-label={`${t('remove')} ${title}`} onClick={onRemove} />}
    </Badge>;
}

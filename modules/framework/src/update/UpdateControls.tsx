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
import React from 'react';
import type { ButtonProps } from 'antd/lib/button';
import styled from '@emotion/styled';
import { MIButton } from '@insight/lib/components/MIButton';

const StyledButton = styled(MIButton)`
    && {
        height: auto;
        min-height: 40px;
        padding: 4px 19px;
        border-radius: 9px;
        > span { font-size: 16px; }
    }
    &&.ant-btn-link { min-width: 0; padding-inline: 0; }
    &:focus-visible { outline: 2px solid ${(p): string => p.theme.primaryColor}; outline-offset: 2px; }
    @media (max-width: 680px) {
        && { min-height: 36px; padding-inline: 12px; > span { font-size: 14px; } }
    }
`;

export const UpdateButton = ({ className = '', ...props }: ButtonProps): JSX.Element =>
    <StyledButton {...props} size="large" className={`update-button ${className}`} />;

export const UpdateActions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 16px;
    @media (max-width: 440px) { .update-button { flex: 1; white-space: normal; height: auto; min-height: 32px; } }
`;

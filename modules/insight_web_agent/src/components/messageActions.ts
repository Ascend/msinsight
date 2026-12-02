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
import type { Theme } from '@emotion/react';
import styled from '@emotion/styled';

export const actionHoverBackground = (theme: Theme): string =>
    `color-mix(in srgb, ${theme.primaryColorLight5} 65%, ${theme.bgColor})`;

export const MessageActionButton = styled.button`
    width: 100%;
    min-width: 0;
    min-height: 40px;
    cursor: pointer;
    border: 1px solid ${(props): string => props.theme.mode === 'dark'
        ? props.theme.borderColorLighter
        : props.theme.borderColorExtraLight};
    border-radius: ${(props): string => props.theme.borderRadiusLarge};
    padding: 9px 14px;
    background: ${(props): string => props.theme.bgColor};
    color: ${(props): string => props.theme.textColorPrimary};
    font: inherit;
    font-size: 14px;
    line-height: 20px;
    overflow-wrap: anywhere;
    text-align: left;

    &:enabled:hover {
        border-color: ${(props): string => props.theme.primaryColorHover};
        background: ${(props): string => actionHoverBackground(props.theme)};
    }

    &:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: 2px;
    }

    &:disabled {
        cursor: default;
    }
`;

export const ConfirmationCard = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    border: 1px solid ${(props): string => props.theme.borderColorLighter};
    border-color: color-mix(in srgb, ${(props): string => props.theme.colorPalette?.royalPurple ?? '#6037DB'}
        ${(props): string => props.theme.mode === 'dark' ? '85%' : '48%'}, ${(props): string => props.theme.bgColor});
    border-radius: ${(props): string => props.theme.borderRadiusLarge};
    padding: 16px 20px;
    background: ${(props): string => props.theme.bgColor};
    color: ${(props): string => props.theme.textColorPrimary};
    font-size: 14px;
    line-height: 1.55;
`;

export const ConfirmationActions = styled.div`
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 2px;

    button {
        min-height: 30px;
        cursor: pointer;
        border: 1px solid ${(props): string => props.theme.borderColorLight};
        border-radius: ${(props): string => props.theme.borderRadiusLarge};
        padding: 4px 14px;
        background: transparent;
        color: ${(props): string => props.theme.textColorPrimary};
        font-size: 12px;
        line-height: 20px;
    }

    button:enabled:hover {
        border-color: ${(props): string => props.theme.primaryColorHover};
        background: ${(props): string => props.theme.primaryColorLight5};
    }

    button.primary {
        border-color: ${(props): string => props.theme.primaryColor};
        background: ${(props): string => props.theme.primaryColor};
        color: ${(props): string => props.theme.textColorFourth};
        font-weight: 600;
    }

    button.primary:enabled:hover {
        border-color: ${(props): string => props.theme.primaryColorHover};
        background: ${(props): string => props.theme.primaryColorHover};
    }

    button:focus-visible {
        outline: 2px solid ${(props): string => props.theme.primaryColor};
        outline-offset: 2px;
    }

    button:disabled {
        cursor: not-allowed;
        opacity: 0.6;
    }
`;

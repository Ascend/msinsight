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
import React from 'react';
import { CodeOutlined, ToolOutlined } from '@ant-design/icons';
import type { AvailableCommand, AvailableSkill } from '../types';

export interface CompletionItem {
    kind: 'command' | 'skill';
    name: string;
    description?: string;
}

export const CompletionIcon = ({ kind }: { kind: CompletionItem['kind'] }): JSX.Element => {
    const Icon = kind === 'skill' ? ToolOutlined : CodeOutlined;
    return <Icon aria-hidden="true" className="command-icon" />;
};

export const getCompletionItems = (commands: AvailableCommand[] = [], skills: AvailableSkill[] = []): CompletionItem[] => [
    ...skills.map((skill) => ({ kind: 'skill' as const, ...skill })),
    ...commands.map((command) => ({ kind: 'command' as const, ...command })),
];

export const findLeadingCompletion = (text: string, items?: CompletionItem[]): CompletionItem | undefined => {
    if (!text.startsWith('/')) return undefined;
    let match: CompletionItem | undefined;
    for (const item of items ?? []) {
        if (match && item.name.length <= match.name.length) continue;
        const end = item.name.length + 1;
        if (text.startsWith(`/${item.name}`) && (text.length === end || /\s/.test(text.charAt(end)))) {
            match = item;
        }
    }
    return match;
};

const Label = styled.span`
    --chip-color: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.colorPalette?.royalblue ?? props.theme.primaryColor
        : props.theme.primaryColor};
    display: inline-block;
    position: relative;
    box-sizing: border-box;
    max-width: 100%;
    padding-inline: var(--chip-leading, 20px) var(--chip-trailing, 4px);
    border-radius: 4px;
    color: var(--chip-color);
    background: color-mix(in srgb, var(--chip-color) ${(props): string => props.theme.mode === 'dark' ? '26%' : '12%'}, transparent);
    font-size: 14px;
    line-height: 20px;
    vertical-align: top;

    & .command-icon {
        position: absolute;
        left: 4px;
        top: 3px;
        font-size: 14px;
    }

    .command-slash {
        opacity: 0;
    }
`;

export const CommandChip = ({ item }: { item: CompletionItem }): JSX.Element => (
    <Label className="command-chip">
        <CompletionIcon kind={item.kind} /><span className="command-slash">/</span>{item.name}
    </Label>
);

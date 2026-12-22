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
const openCodeDefaultTitle = /^New session - (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/u;

const dateTimeOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
};
const chineseDateTime = new Intl.DateTimeFormat('zh-CN', dateTimeOptions);
const englishDateTime = new Intl.DateTimeFormat('en-US', dateTimeOptions);

export const formatSessionTitle = (title: string, language: string, newSessionLabel: string): string => {
    const timestamp = openCodeDefaultTitle.exec(title)?.[1];
    if (timestamp === undefined) return title;

    const createdAt = new Date(timestamp);
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== timestamp) return title;

    return datedSessionTitle(newSessionLabel, language, createdAt);
};

export const datedSessionTitle = (label: string, language: string, date: Date): string => {
    if (!Number.isFinite(date.getTime())) return label;
    const formatter = language === 'zhCN' ? chineseDateTime : englishDateTime;
    return `${label} · ${formatter.format(date)}`;
};

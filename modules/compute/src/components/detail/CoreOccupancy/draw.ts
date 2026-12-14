/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
import type { ICoreOccupancy } from './Index';
import { type ShowAs } from './Filter';
import type { Theme } from '@emotion/react';

interface DataConfig {
    data: ICoreOccupancy;
    showAs: ShowAs;
    maxSize: number;
    isCompared: boolean;
}

export interface CoreDrawData {
    name: string;
    children: SubCoreDrawData[];
}
interface SubCoreDrawData {
    name: string;
    value: string;
    level: string;
}

const CORE_NUM_910 = {
    // A2
    B1: 24,
    B2: 24,
    B3: 20,
    B4: 20,
    // A3
    _9362: 20,
    _9372: 20,
    _9381: 24,
    _9382: 24,
    _9391: 24,
    _9392: 24,
    // A5
    _950z: 8,
    _956d: 0,
    _9579: 28,
    _957b: 28,
    _957d: 28,
    _9581: 32,
    _9589: 32,
    _958a: 32,
    _958b: 32,
    _9599: 36,
};

// 画布、节点、图例等尺寸
export const sizeConfig = {
    core: {
        width: 130,
        height: 280,
        space: 15,
        title: {
            top: 20,
        },
        border: 1,
    },
    subCore: {
        width: 90,
        height: 33,
        heightSpace: 15,
        top: 35,
    },
    legend: {
        width: 70,
        height: 300,
        top: 10,
        left: 10,
        title: {
            height: 10,
        },
        block: {
            width: 30,
            height: 25,
        },
    },
};

export const COLOR: Record<string, string> = {
    0: '#FFF9C4',
    1: '#FFF176',
    2: '#FFD600',
    3: '#FBC02D',
    4: '#A7CE52',
    5: '#81BA06',
    6: '#679405',
    7: '#EF5353',
    8: '#EC2829',
    9: '#D32322',
    10: '#BC2021',
};

const MAX_TEXT_LENGTH = 50;

const isA6Soc = (soc: string): boolean => soc.startsWith('Ascend960');

export function getCoreHeight(soc: string): number {
    const removedRowHeight = (sizeConfig.subCore.height * 2) + sizeConfig.subCore.heightSpace;
    return isA6Soc(soc) ? sizeConfig.core.height - removedRowHeight : sizeConfig.core.height;
}

// 图例
export function getLegendData(theme: Theme): Array<{ level: number; color: string}> {
    const legendData = [];
    for (let i = 10; i >= 0; i--) {
        if (i === 0) {
            legendData.push({ level: i, color: theme.bgColorGrey });
            continue;
        }
        legendData.push({ level: i, color: COLOR[i] });
    }
    return legendData;
}

// 画图
export function getDrawData({ data, maxSize, showAs, isCompared }: DataConfig): CoreDrawData[] {
    const opDetails = (data?.opDetails ?? []).slice(0, maxSize);
    const subCoreNameList: string[] = isA6Soc(data.soc) ? ['Cube0', 'Vector0'] : ['Cube0', 'Vector0', 'Vector1'];
    const maxCoreNum = getCoreNum(data.soc);
    const drawData = opDetails.map(item => ({
        name: `Core${item.coreId}`.slice(0, MAX_TEXT_LENGTH),
        children: subCoreNameList.map(subCoreName => {
            const subCore = item.subCoreDetails.find(subCoreItem => (subCoreItem.subCoreName ?? '').toLowerCase() === subCoreName.toLowerCase())?.[showAs];
            let compareValue = String(getSubCoreValue(showAs, subCore?.value.compare)).slice(0, MAX_TEXT_LENGTH);
            if (isCompared) {
                const baselineValue = String(getSubCoreValue(showAs, subCore?.value.baseline)).slice(0, MAX_TEXT_LENGTH);
                compareValue = `${compareValue}(${baselineValue})`;
            }
            return {
                name: subCoreName,
                value: compareValue,
                level: String(subCore?.level ?? '').slice(0, MAX_TEXT_LENGTH),
            };
        }),
    }));
    // 界面上补全算子未运行的核，补全到芯片实际的核数
    for (let i = drawData.length; i < maxCoreNum; i++) {
        drawData.push(
            {
                name: `Core${i}`,
                children: subCoreNameList.map(subCoreName =>
                    ({
                        name: subCoreName,
                        value: '',
                        level: '',
                    }),
                ),
            },
        );
    }
    return drawData;
}

function getCoreNum(soc: string): number {
    return Object.entries(CORE_NUM_910).find(([key]) => soc.includes(`910${key}`))?.[1] ?? 0;
}

function getSubCoreValue(showAs: ShowAs, value?: number): string | number {
    if (value === undefined || value === null) {
        return '';
    }
    switch (showAs) {
        case 'throughput':
            return formatThroughput(value);
        case 'cacheHitRate':
            return Number(Number(value).toFixed(2));
        case 'cycles':
        case 'simtVfInstructions':
            return String(value);
        default:
            return '';
    }
}
const K = 1024;
const M = 1024 * 1024;
const G = 1024 * 1024 * 1024;
function formatThroughput(value?: number | string): string {
    const num = Number(value);
    if (num < K) {
        return `${num}Byte`;
    } else if (num < M) {
        return `${Number((num / K).toFixed(2))} KB`;
    } else if (num < G) {
        return `${Number((num / M).toFixed(2))} MB`;
    } else {
        return `${Number((num / G).toFixed(2))} GB`;
    }
}
// 颜色
export function getSubCoreColor(level: string, theme: Theme): string {
    COLOR[0] = theme.bgColorGrey;
    return COLOR[level] ?? COLOR[0];
}

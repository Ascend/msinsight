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

import type { EChartsOption, SeriesOption } from 'echarts';
import {
    communicationFields, timeFields,
    type CommunicationTime, type RankTime, type SummaryKind, type SummaryResponse, type SummaryResponses, type TimeField,
} from './api';

export type RankOrder = 'rank' | 'rankDesc' | 'total' | 'totalAsc';

export const bandwidthMetrics = [
    { value: 'bandwidth', label: 'Bandwidth' },
    { value: 'transitSize', label: 'Transit size' },
    { value: 'transitTime', label: 'Transit time' },
] as const;
export type BandwidthMetric = typeof bandwidthMetrics[number];

const TIME_COLORS = ['#0062DC', '#29B383', '#2A7BE4', '#BA43E8', '#FF5432'];
const COMMUNICATION_COLORS = ['#FF5432', '#0062DC', '#38B5FA', '#29B383', '#BA43E8'];
const LEGEND_ITEM_GAP = 22;
const VISIBLE_RANKS = { rankTime: 40, communicationTime: 10 };
const rankIds = new Intl.Collator(undefined, { numeric: true });
const formatValue = (value: unknown): string => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '-';
const formatPercent = (value: unknown): string => `${formatValue(value)}%`;

export function sortRanks<T extends { rankId: string; time: { total: number } }>(ranks: T[], order: RankOrder, top?: number): T[] {
    const byRank = (a: T, b: T): number => rankIds.compare(a.rankId, b.rankId);
    const byTotal = (a: T, b: T): number => b.time.total - a.time.total || byRank(a, b);
    // Top N is based on elapsed time, regardless of the display order.
    const selected = top !== undefined && top < ranks.length ? [...ranks].sort(byTotal).slice(0, top) : [...ranks];
    switch (order) {
        case 'rank': return selected.sort(byRank);
        case 'rankDesc': return selected.sort((a, b) => byRank(b, a));
        case 'totalAsc': return selected.sort((a, b) => a.time.total - b.time.total || byRank(a, b));
        case 'total': return selected.sort(byTotal);
    }
}

const TRANSPORT_ORDER = ['RDMA', 'SDMA', 'HCCS'];
const transportPriority = (type: string): number => {
    const index = TRANSPORT_ORDER.indexOf(type);
    return index < 0 ? TRANSPORT_ORDER.length : index;
};

export function chartOptions(
    kind: SummaryKind, response: SummaryResponse, label: (key: string) => string, order: RankOrder,
    selectedTimeField?: TimeField, top?: number, bandwidthMetric: BandwidthMetric = bandwidthMetrics[0],
): EChartsOption {
    const opacity = (field?: string): number => selectedTimeField === undefined || selectedTimeField === field ? 1 : 0.2;
    if (kind === 'clusterTime') {
        const data = response as SummaryResponses['clusterTime'];
        const total = timeFields.reduce((sum, key) => sum + data.time[key], 0);
        return {
            textStyle: { fontFamily: 'sans-serif' },
            color: TIME_COLORS,
            xAxis: { show: false },
            yAxis: { show: false },
            aria: { enabled: true },
            legend: { type: 'plain', left: 'center', top: 0, itemGap: LEGEND_ITEM_GAP },
            tooltip: { trigger: 'item', valueFormatter: value => `${formatValue(value)} ${data.units.time}` },
            title: {
                text: total.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
                subtext: `${label('Total')} (${data.units.time})`,
                left: 'center',
                top: '52%',
            },
            series: [{
                type: 'pie',
                top: 70,
                center: ['50%', '50%'],
                stillShowZeroSum: false,
                percentPrecision: 3,
                // Leave room for the full "100.000%" even as legend selection moves the label lines.
                label: { formatter: params => formatPercent(params.percent), width: 60, fontFamily: 'sans-serif', fontSize: 12, textBorderWidth: 0, color: '#8D98AA' },
                labelLine: { length: 8, length2: 4 },
                emphasis: { label: { textBorderWidth: 0 } },
                data: timeFields.map(key => ({
                    name: label(key),
                    value: data.time[key],
                    itemStyle: { opacity: opacity(key) },
                    emphasis: { itemStyle: { opacity: opacity(key) } },
                })),
            }],
            media: [
                {
                    query: { maxWidth: 460 },
                    option: {
                        title: { top: '57%' },
                        series: [{ type: 'pie', top: 110, radius: ['45%', '65%'], label: { alignTo: 'edge', edgeDistance: 4 } }],
                    },
                },
                { option: { title: { top: '52%' }, series: [{ type: 'pie', top: 70, radius: ['45%', '65%'], label: { alignTo: 'none' } }] } },
            ],
        };
    }

    const base: EChartsOption = {
        textStyle: { fontFamily: 'sans-serif' },
        color: ['#0062DC', '#38B5FA', '#29B383', '#BA43E8', '#FF5432', '#0077FF', '#FF4D8D'],
        aria: { enabled: true },
        legend: { type: 'scroll', top: 0, itemGap: LEGEND_ITEM_GAP },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: formatValue },
        grid: { left: 16, right: 32, top: 70, bottom: 52, containLabel: true },
        dataZoom: [],
    };
    if (kind === 'clusterBandwidth') {
        const data = response as SummaryResponses['clusterBandwidth'];
        const rows = [...data.transportTypes].sort((a, b) => transportPriority(a.transportType) - transportPriority(b.transportType));
        const field = bandwidthMetric.value;
        const name = label(bandwidthMetric.label);
        return {
            ...base,
            xAxis: { type: 'category', data: rows.map(row => row.transportType) },
            yAxis: {
                type: 'value',
                name: `${name} (${data.units[field]})`,
                nameTextStyle: { align: 'left' },
                axisLabel: { formatter: formatValue },
            },
            tooltip: {
                ...base.tooltip,
                renderMode: 'richText',
                confine: true,
                formatter: params => {
                    const point = Array.isArray(params) ? params[0] : params;
                    const row = rows[point?.dataIndex];
                    if (!row) return '';
                    return [
                        row.transportType,
                        ...bandwidthMetrics.map(metric => `${label(metric.label)}: ${formatValue(row[metric.value])} ${data.units[metric.value]}`),
                    ].join('\n');
                },
            },
            series: [{ type: 'bar', name, barMaxWidth: 48, data: rows.map(row => row[field]) }],
        };
    }
    const data = response as SummaryResponses['rankTime'] | SummaryResponses['communicationTime'];
    const ranks = sortRanks<RankTime | CommunicationTime>(data.ranks, order, top);
    const visibleRanks = VISIBLE_RANKS[kind];
    const zoomable = ranks.length > visibleRanks;
    const fields = kind === 'communicationTime' ? communicationFields : timeFields;
    const series: SeriesOption[] = fields.map(key => ({
        type: 'bar',
        name: label(key),
        barMaxWidth: 48,
        data: ranks.map(row => (row.time as Record<string, number>)[key]),
        ...(kind === 'rankTime'
            ? {
                stack: 'time',
                itemStyle: { opacity: opacity(key) },
                emphasis: { itemStyle: { opacity: opacity(key) } },
            }
            : { barGap: '10%', barCategoryGap: '25%' }),
    }));
    if (kind === 'rankTime') {
        (['compute', 'communication'] as const).forEach(key => {
            series.push({
                type: 'line',
                name: label(key),
                yAxisIndex: 1,
                data: ranks.map(row => 'ratio' in row ? row.ratio[key] : null),
                lineStyle: { opacity: opacity() },
                itemStyle: { opacity: opacity() },
                emphasis: { lineStyle: { opacity: opacity() }, itemStyle: { opacity: opacity() } },
                tooltip: { valueFormatter: formatPercent },
            });
        });
    }
    const timeAxis = {
        type: 'value' as const,
        name: `${label('Time')} (${data.units.time})`,
        nameTextStyle: { align: 'left' as const },
        axisLabel: { formatter: formatValue },
    };
    return {
        ...base,
        animation: false,
        color: kind === 'rankTime' ? [...TIME_COLORS, '#0077FF', '#FF4D8D'] : COMMUNICATION_COLORS,
        grid: { ...base.grid, bottom: zoomable ? 84 : 52 },
        dataZoom: zoomable
            ? [
                { type: 'slider', xAxisIndex: 0, startValue: 0, endValue: visibleRanks - 1, bottom: 8, height: 18 },
                { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false },
            ]
            : [],
        xAxis: {
            type: 'category',
            name: 'Rank',
            nameLocation: 'middle',
            nameGap: 32,
            axisLabel: { hideOverlap: true },
            data: ranks.map(row => row.rankId),
        },
        yAxis: kind === 'communicationTime'
            ? timeAxis
            : [
                timeAxis,
                {
                    type: 'value',
                    name: `${label('Ratio')} (%)`,
                    min: 0,
                    max: 100,
                    nameTextStyle: { align: 'right' },
                    axisLabel: { formatter: formatPercent },
                },
            ],
        series,
    };
}

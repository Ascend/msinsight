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
import type { CommunicationRequest } from '../api';
import { throwIfAborted } from '@insight/lib/connection';
import type { HostContext, SlowOperator } from '../domain/types';
import { TOTAL_OPERATOR } from '../domain/types';
export const context: Partial<HostContext> = {
    project: 'Development preview',
    clusterPath: '/fixture/cluster',
    language: 'zh',
    dark: false,
    unitCount: 8,
    clusters: [{ name: '训练集群01', path: '/fixture/cluster', parsed: true, durationParsed: true }],
};
const opTypes = ['allReduce', 'reduceScatter', 'allGather'];
const operators = [TOTAL_OPERATOR, ...Array.from({ length: 20 }, (_, i) => `${opTypes[i % opTypes.length]}_${i}`)];
const rankCount = 32;
// The thumbnail uses ns and the slow-rank table uses us for the same operators.
const rankOperators = (rankId: number): SlowOperator[] => operators.slice(1).map((name, i) => {
    const maxStartTime = 3065000 + i * 10000;
    const maxTime = 8000;
    const diffTime = [1, 5, 0].includes(rankId) ? 5000 - i * 100 : 0;
    return { name, maxStartTime, maxTime, diffTime, startTime: maxStartTime + rankId % 4 * 600, elapseTime: maxTime - diffTime };
});
const groupStrategies = Array.from({ length: 120 }, (_, id) => ['dp', 'tp', 'pp'][id % 3]);
const groupBars = (iterationId: unknown, metric: 'rangeRatio' | 'bandwidth'): object => ({
    items: groupStrategies.map((_, id) => ({
        groupName: `${iterationId}-${id}`,
        groupId: `group_name_${id}`,
        [metric]: id === groupStrategies.length - 1 ? null : metric === 'rangeRatio' ? 81 / (id + 1) : 7 / (id + 1),
    })),
});
const rankPage = (params: Record<string, unknown>): object => {
    const currentPage = Number(params.currentPage ?? 1); const pageSize = Number(params.pageSize ?? 20);
    const rows = Array.from({ length: rankCount }, (_, rankId) => ({
        rankId,
        bandwidths: [{ bandType: 'RDMA', bandwidth: 18.5 + rankId % 4 }, { bandType: 'SDMA', bandwidth: 21 }, { bandType: 'HCCS', bandwidth: 15 }, { bandType: 'SIO', bandwidth: 0 }],
    }));
    rows.sort((a, b) => {
        const direction = params.order === 'descend' ? -1 : 1;
        if (params.orderBy !== 'bandwidth') { return direction * (a.rankId - b.rankId); }
        const left = a.bandwidths.find(item => item.bandType === params.bandType)?.bandwidth;
        const right = b.bandwidths.find(item => item.bandType === params.bandType)?.bandwidth;
        if (left === undefined || right === undefined) { return left === right ? a.rankId - b.rankId : left === undefined ? 1 : -1; }
        return direction * (left - right) || a.rankId - b.rankId;
    });
    return { total: rows.length, currentPage, pageSize, items: rows.slice((currentPage - 1) * pageSize, currentPage * pageSize) };
};
/** Development-only deterministic wire fixtures. Unknown commands fail instead of fabricating success. */
export const request: CommunicationRequest = async (command, params, signal) => {
    await new Promise(resolve => setTimeout(resolve, 80)); throwIfAborted(signal);
    switch (command) {
        case 'communication/duration/iterations': return { iterationOrRankId: { compare: ['1', '2'], baseline: [] } };
        case 'communication/matrix/group':
            return {
                data: groupStrategies.map((parallelStrategy, index) => ({
                    group: `(${Array.from({ length: rankCount }, (_, n) => n).join(', ')})`,
                    parallelStrategy,
                    groupId: { compare: `group_name_${index}`, baseline: '' },
                    groupIdHash: { compare: `${params.iterationId}-${index}`, baseline: '' },
                })),
            };
        case 'communication/duration/operatorNames':
        case 'communication/matrix/sortOpNames': return { operatorName: operators };
        case 'communication/operatorLists': return {
            minTime: 3063000000,
            maxTime: 3265000000,
            data: Array.from({ length: rankCount }, (_, rankId) => {
                const visible = rankOperators(rankId).filter(op => params.operatorName === TOTAL_OPERATOR || op.name === params.operatorName);
                const target = visible.find(op => op.name === params.targetOperatorName);
                const offset = target ? target.maxStartTime + target.diffTime - target.startTime : 0;
                const compare = visible.map(op => ({
                    operatorName: op.name,
                    startTime: (op.startTime + offset) * 1000,
                    duration: op.elapseTime * 1000,
                }));
                return { rankId, dbPath: `/fixture/rank-${rankId}.db`, lists: { baseline: [], compare } };
            }),
        };
        case 'communication/matrix/bandwidthInfo': return { matrixList: Array.from({ length: rankCount * rankCount }, (_, i) => ({ srcRank: i % rankCount, dstRank: Math.floor(i / rankCount), matrixData: { compare: { opName: String(params.operatorName), bandwidth: 10 + i % 7, transitSize: 7, transitTime: 0.5, transportType: i % 2 ? 'HCCS' : 'RDMA' } } })) };
        case 'communication/duration/slow-rank/list': return {
            hasAdvice: true,
            fastRankId: '4',
            fastTotalElapseTime: 160000,
            data: [1, 5, 0].map(rankId => ({
                rankId,
                totalElapseTime: 79000,
                totalDiffTime: 81000,
                opList: rankOperators(rankId).slice(0, Number(params.slowRankOpLimit ?? 3)),
            })),
        };
        case 'communication/advisor': return { items: [] };
        case 'communication/bandwidth': return { items: ['SDMA', 'HCCS', 'SIO'].map(transportType => ({ transportType, transitSize: 4404.0859, transitTime: 39.4747, bandwidth: 111.5672, largePacketRatio: 0 })) };
        case 'communication/distribution': return { distributionData: ['HCCS', 'SIO'].includes(String(params.transportType)) ? JSON.stringify({ 0: [0, 0], 0.001: [34, 0.01], 0.0017: [8, 0.001], 0.0022: [3, 0.0003], 6.2915: [693, 39.4] }) : '' };
        case 'communication/group/rangeRatio': return groupBars(params.iterationId, 'rangeRatio');
        case 'communication/group/bandwidth': return groupBars(params.iterationId, 'bandwidth');
        case 'communication/operator/fluctuation': return { items: operators.slice(1).map((opName, id) => ({ opName, rangeTime: id })) };
        case 'communication/rank/statistics': return rankPage(params);
        case 'unit/kernelDetail': return { pid: '100', startTime: 3065000000, rankId: params.rankId, duration: 7000000 };
        default: throw new Error(`No development fixture: ${command}`);
    }
};

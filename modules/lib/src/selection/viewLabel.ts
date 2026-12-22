/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import i18n from 'i18next';

// Display names only. Protocol keys and the database mappings stay independent.
const labels: Record<string, [string, string]> = {
    timeline: ['时间线', 'Timeline'],
    'timeline.slice': ['时间线切片', 'Timeline slice'],
    'timeline.lane': ['泳道', 'Lane'],
    'timeline.counter': ['性能计数器', 'Performance counter'],
    'timeline.flow': ['关联连线', 'Flow'],
    'timeline.python': ['Python 调用', 'Python call'],
    'timeline.pythonStack': ['Python 调用栈', 'Python call stack'],
    'timeline.cann': ['CANN 调用', 'CANN call'],
    'timeline.mstx': ['MSTX 标注', 'MSTX marker'],
    'timeline.hostRuntime': ['主机运行时', 'Host runtime'],
    'timeline.deviceTask': ['设备任务', 'Device task'],
    'timeline.hccl': ['HCCL 通信', 'HCCL communication'],
    'timeline.hcclTask': ['HCCL 任务', 'HCCL task'],
    'timeline.step': ['迭代区间', 'Iteration'],
    'timeline.metadata': ['时间线标记与信息', 'Timeline information'],
    'timeline.sliceList': ['切片列表', 'Slice list'],
    'timeline.events': ['事件列表', 'Events'],
    'timeline.systemView.summary': ['系统视图汇总', 'System summary'],
    'timeline.systemView.trace': ['系统视图明细', 'System trace'],
    'timeline.systemView.overlap': ['重叠分析', 'Overlap analysis'],
    'timeline.freeAttribution': ['空闲时间归因', 'Free time attribution'],
    'timeline.overallMetrics': ['总体指标', 'Overall metrics'],
    'timeline.memcpyOverall': ['内存拷贝指标', 'Memory copy metrics'],
    'timeline.kernelSummary': ['内核统计', 'Kernel summary'],
    'timeline.kernelDetails': ['内核详情', 'Kernel details'],
    'timeline.kernelE2E': ['内核端到端耗时', 'End-to-end kernel time'],
    'timeline.kernelMfu': ['内核算力利用率', 'Kernel MFU'],
    'timeline.ftraceTaskSummary': ['Ftrace 任务汇总', 'Ftrace task summary'],
    'timeline.ieTables': ['自定义统计表', 'Custom statistics'],
    'timeline.expertSummary': ['专家建议', 'Expert advice'],
    ui: ['界面', 'UI'],
    'ui.term': ['界面术语', 'UI term'],
};

// Page names are not view keys or mappings.
const pages: Record<string, [string, string]> = {
    timeline: labels.timeline,
    operator: ['算子分析', 'Operator Analysis'],
    memory: ['内存分析', 'Memory Analysis'],
    communication: ['通信分析', 'Communication Analysis'],
    summary: ['集群概览', 'Cluster Overview'],
    statistic: ['统计分析', 'Statistical Analysis'],
    memscope: ['内存洞察', 'Memory Insights'],
    memsnapshot: ['内存快照', 'Memory Snapshot'],
    details: ['算子详情', 'Operator Details'],
    source: ['源码分析', 'Source Code Analysis'],
    cacheframe: ['缓存分析', 'Cache Analysis'],
    numa: ['NUMA 分析', 'NUMA Analysis'],
    rl: ['强化学习', 'Reinforcement Learning'],
    onchip: ['片上内存', 'On-Chip Memory'],
};

export function moduleLabel(sourceModule: string): string {
    if (!Object.prototype.hasOwnProperty.call(pages, sourceModule)) return '';
    return pages[sourceModule][i18n.language?.startsWith('zh') ? 0 : 1];
}

// Read old labels without rewriting message text, tokens or UTF-16 offsets.
export function displaySelectionTitle(title: string): string {
    return title.replace(/^(# )?([\w]+(?:\.[\w]+)+)(?= · |$)/, (match, prefix, key) =>
        labels[key] ? (prefix ?? '') + viewLabel(key) : match);
}

export function viewLabel(viewKey: string): string {
    const label = labels[viewKey] ?? labels[viewKey.split('.')[0]];
    const zh = i18n.language?.startsWith('zh');
    return label?.[zh ? 0 : 1] ?? (zh ? '选区' : 'Selection');
}

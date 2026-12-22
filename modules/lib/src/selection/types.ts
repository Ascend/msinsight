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
export type ScalarValue = string | number | boolean;

export type EvidenceState = 'live' | 'snapshot';
export type ParseState = 'pending' | 'ready' | 'failed' | 'unknown';
export type DataFormat = 'db' | 'text' | 'bin' | 'pkl' | 'mixed' | 'unknown';

export interface SelectionTarget {
    projectKey: string;
    generation: number;
    role: 'primary' | 'baseline' | 'comparison' | 'cluster' | 'aux';
    rankId?: string;
    deviceId?: string;
    sourceHint?: string; // 已知物理路径或候选来源，仅作发现提示
    fileKind?: string; // e.g. 'native_db' | 'text_db' | 'cluster_db' | 'bin' | 'memsnapshot'
    merged?: boolean; // 同 rank 多 DB 合并（如内存 Overlap）
    derived?: boolean; // 派生视图/缓存（如 msprof_ftrace）
    unverified?: boolean; // 仅候选文件名匹配或无法确认与页面唯一同源
}

export interface SelectionSource {
    scopeVersion?: number;
    dataFormat: DataFormat;
    parseState: ParseState;
    targets: SelectionTarget[];
    targetScope?: 'single' | 'multi' | 'all' | 'cluster' | 'compare';
    rankFilter?: string[];
    selectedClusterPath?: string;
}

export interface FilterClause {
    field: string;
    op: 'eq' | 'neq' | 'in' | 'contains' | 'between' | 'gt' | 'gte' | 'lt' | 'lte';
    value: ScalarValue | ScalarValue[];
}

export interface SelectionScope {
    mode: 'explicit' | 'all_filtered' | 'range' | 'point' | 'view_only';
    filterClauses?: FilterClause[];
    sort?: { field: string; order: 'asc' | 'desc' };
    clock?: 'host' | 'device' | 'relative' | 'mixed';
    timeRange?: {
        startNs: string;
        endNs: string;
        hostOffsetNs?: string;
        deviceOffsetNs?: string;
        unit?: string;
    };
    addressRanges?: Array<{ low: string; high: string }>; // 离散 PC 闭区间（十进制或 0x）
    params?: Record<string, ScalarValue | ScalarValue[]>;
    totalCount?: number;
    selectedCount?: number;
    retainedCount?: number;
    truncated?: boolean;
}

export interface SelectionRows {
    columns: Array<{ key: string; label?: string; unit?: string }>;
    values: Array<Array<ScalarValue | null>>;
    // 稀疏单元格状态：key 为 `${rowIndex}:${colIndex}`，区分 null / 缺失 / 未采集 / 0 / ""
    cellStates?: Record<string, 'missing' | 'uncollected' | 'na'>;
}

export interface SelectionLocator {
    targetIndex?: number;
    [key: string]: ScalarValue | undefined;
}

export interface SelectionEvidence {
    lanes?: Array<{
        targetIndex?: number;
        laneKey: string;
        pid?: string; // opaque string（兼容 "PLATFORM_METRICS" / "Ascend Hardware"）
        tid?: string; // opaque string（兼容 "HBM 0 read/Bandwidth"）
        metaType?: string;
        clock?: 'host' | 'device';
        threads?: Array<{ pid: string; tid: string; targetIndex?: number; clock?: 'host' | 'device' }>;
    }>;
    flow?: {
        from: SelectionLocator;
        to: SelectionLocator;
        flowId?: string;
        cat?: string;
    };
    freeAttribution?: {
        kind: 'summary' | 'detail';
        rangeMode: 'all' | 'range' | 'empty';
        status: 'matched' | 'unresolved' | 'incomplete' | 'ambiguous' | 'empty';
        groupId?: string;
        rawStartNs?: string;
        rawEndNs?: string;
        totalFreeNs?: string;
        candidates: Array<{
            targetIndex?: number;
            metaType?: string;
            id?: string;
            name?: string;
            startNs?: string;
            durationNs?: string;
            rankId?: string;
        }>;
    };
    selectedText?: {
        text: string;
        fileName?: string;
        startLine?: number;
        endLine?: number;
        selectedStartLine?: number;
        selectedEndLine?: number;
        contextTrimmed?: boolean;
    };
}

export interface UiSelection {
    id: string;
    module: string;
    viewKey: string;
    variant?: string;
    title: string;
    evidenceState: EvidenceState;
    source: SelectionSource;
    scope: SelectionScope;
    rows?: SelectionRows;
    locators?: SelectionLocator[];
    evidence?: SelectionEvidence;
    note?: string;
    locateHint?: Record<string, ScalarValue>;
}

export type SelectionHeader = Pick<UiSelection, 'module' | 'viewKey' | 'variant' | 'title' | 'source'>;

export interface AmbientContext {
    activeProjectKey?: string;
    activeProjectName?: string;
    activeTab?: string;
    compareEnabled?: boolean;
    baselineProjectKey?: string;
}

export interface SelectionAttachment {
    selectionId: string;
    token: string;
    start: number;
    end: number;
}

export interface SelectionPrompt {
    protocolVersion: 2;
    sendId: string;
    selections: UiSelection[];
    attachments: SelectionAttachment[];
    ambientContext?: AmbientContext;
}

export interface ScopeInfo {
    projectKey: string;
    projectName: string;
    generation: number;
    dataFormat: DataFormat;
    parseState: ParseState;
    selectedClusterPath?: string;
}

// Compare revision also changes when switching ranks inside the same pair of projects.
export interface SelectionContext {
    scopeVersion: number;
    projects: ScopeInfo[];
    ambient: AmbientContext;
    comparisonProjectKey?: string;
    compareRevision: number;
}

export interface ProjectScope {
    scopeVersion: number;
    activeProjectKey?: string;
    compareSet: { enabled: boolean; baselineProjectKey?: string; comparisonProjectKey?: string };
    projects: Array<ScopeInfo & {
        roots: string[];
        cardDbMap?: Record<string, Array<{ dbPath: string; unverified?: boolean }>>;
    }>;
}

export interface SelectionSession {
    generation: string;
    draftId: string;
    context: SelectionContext;
}

export type SelectionCapture = () => UiSelection | UiSelection[];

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

import type { InsightMetaData } from '../../../entity/data';
import type { InsightUnit } from '../../../entity/insight';
import type { Session } from '../../../entity/session';
import { actionShowHiddenUnits } from '../../../actions/actionHideUnits';
import { getUnitUniqueId, checkIsSameUnit } from '../../../utils';
import { hasGpuActivity, NSYS_ALL_STREAMS, NSYS_GPU, NSYS_GROUP } from '../../../utils/cardCapabilities';
import { findOperatorUnit } from '../../../utils/operatorUnit';
import { hideSiblingUnits, isInitiallyHidden, revealInitialUnit } from '../hiddenUnits';
import { clearParentMap, createCounterParam, createStatusParam, getHardwareSummaryDbPaths, mergeSummaryStatusData, reorderMultiSourceCardLanes, recursiveExpandUnit, updateDataSourceAndParentMetaDataMap } from '../unitFunc';

jest.mock('../PmuCounterUnit', () => ({
    PmuGroupUnit: class {
        name = 'Label';
        metadata: Record<string, unknown>;
        constructor(metadata: Record<string, unknown>) { this.metadata = metadata; }
    },
    PmuCounterUnit: class {
        name = 'Counter';
        chart = { type: 'pmuCounter' };
        metadata: Record<string, unknown>;
        constructor(metadata: Record<string, unknown>) { this.metadata = metadata; }
    },
}));

jest.mock('../AscendUnit', () => {
    class MockUnit {
        name: string;
        metadata: Record<string, unknown>;
        children?: MockUnit[];
        isUnitVisible = true;

        constructor(name: string, metadata: Record<string, unknown>) {
            this.name = name;
            this.metadata = metadata;
        }
    }

    return {
        CounterUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('Counter', metadata);
            }
        },
        LabelUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('Label', metadata);
            }
        },
        ProcessUnit: class extends MockUnit {
            chart = { type: 'status' };

            constructor(metadata: Record<string, unknown>) {
                super('Process', metadata);
            }
        },
        ThreadUnit: class extends MockUnit {
            chart = { config: {} };

            constructor(metadata: Record<string, unknown>) {
                super('Thread', metadata);
            }
        },
        ThreadingProcessUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('Process', metadata);
            }
        },
        ThreadingThreadUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('Thread', metadata);
            }
        },
        ThreadingLlcCacheUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('LLC Cache', metadata);
            }
        },
        ThreadingStateUnit: class extends MockUnit {
            constructor(metadata: Record<string, unknown>) {
                super('Thread State', metadata);
            }
        },
    };
});

const dataSource = { remote: 'local' } as unknown as DataSource;

const createCardUnit = (): InsightUnit => ({
    name: 'Card',
    metadata: {
        cardId: 'rank0',
        dbPath: 'rank0.db',
        dataSource,
    },
    children: [],
} as Partial<InsightUnit> as InsightUnit);

const nsysBase = { cardId: 'rank0', dbPath: 'rank0.db', dataSource };
const nsysGroup = (processId: string, metaType: string, children?: InsightMetaData<'process'>['children']): InsightMetaData<'process'> => ({
    type: 'process', metadata: { ...nsysBase, processId, processName: processId, metaType }, dataSource, children,
});
const nsysLane = (processId: string, threadId: string, threadName: string, nsysTrackKind?: string): InsightMetaData<'thread'> => ({
    type: 'thread',
    metadata: { ...nsysBase, processId, threadId, threadName, nsysTrackKind, metaType: 'TEXT', groupNameValue: '', rankList: [] },
    dataSource,
});
const nsysThread = (id: string, kind: string): InsightMetaData<'process'> => nsysGroup(id, NSYS_GROUP, [nsysLane('h:1', id, kind, kind)]);
const mountNsysBranch = (card: InsightUnit, branch: InsightMetaData<'process'>): InsightUnit => {
    const tree = nsysGroup('processes', NSYS_GROUP, [nsysGroup('owner', NSYS_GROUP, [branch])]);
    updateDataSourceAndParentMetaDataMap({ ...tree, children: [tree] }, dataSource);
    recursiveExpandUnit([tree], card);
    const [branchUnit] = card.children?.[0].children?.[0].children ?? [];
    return branchUnit;
};

it('opens one GPU branch and keeps API and stream navigation on the original tracks', () => {
    const card = createCardUnit();
    const host = nsysGroup('Threads', NSYS_GROUP, [nsysGroup('[161] python', NSYS_GROUP, [nsysLane('h:1', '10', 'CUDA API')])]);
    const gpu = nsysGroup('gpu:0', NSYS_GPU, [
        nsysLane('g:1:0:7', '11', 'Stream 7'),
    ]);
    const tree = nsysGroup('processes', NSYS_GROUP, [
        nsysGroup('other', NSYS_GROUP),
        nsysGroup('owner', NSYS_GROUP, [gpu, nsysGroup('gpu:1', NSYS_GPU, [nsysLane('g:1:1:9', '12', 'Stream 9')]), host]),
    ]);
    expect(hasGpuActivity(host)).toBe(false);
    expect(hasGpuActivity(tree)).toBe(true);
    updateDataSourceAndParentMetaDataMap({ ...tree, children: [tree] }, dataSource);
    recursiveExpandUnit([tree], card);
    const [root] = card.children ?? [];
    const [, owner] = root.children ?? [];
    const [hardware, otherGpu, threads] = owner.children ?? [];
    const [apiThread] = threads.children ?? [];
    for (const container of [root, owner, hardware, threads, apiThread]) {
        expect(container.isExpanded).toBe(true);
        expect(container.chart).toMatchObject({ type: 'status' });
    }
    expect(otherGpu.isExpanded).toBeFalsy();
    expect(otherGpu.chart).toMatchObject({ type: 'status' });
    const [stream] = hardware.children ?? [];
    const lanes = [stream, ...(apiThread.children ?? [])];
    expect(findOperatorUnit(lanes, { ...nsysBase, metaType: 'TEXT', pid: 'h:1', tid: '10' })).toBe(lanes[1]);
    expect(findOperatorUnit(lanes, { ...nsysBase, metaType: 'TEXT', pid: 'g:1:0:7', tid: '11' })).toBe(stream);
    hardware.isExpanded = false;
    recursiveExpandUnit([tree], card);
    expect(card.children).toHaveLength(1);
    expect(hardware.isExpanded).toBe(false);
    expect(hardware.children).toHaveLength(1);
});

it('opens traced threads and fills the first five places in relevance order without profiler threads', () => {
    const card = createCardUnit();
    const worker = nsysThread('312', 'os_runtime');
    worker.metadata.nsysTrackKind = 'profiler_thread';
    const host = nsysGroup('threads:1', NSYS_GROUP, [
        nsysThread('230', 'nvtx'), nsysThread('316', 'cuda_api'), nsysThread('314', 'os_runtime'), worker,
        nsysThread('315', 'os_runtime'), nsysThread('311', 'os_runtime'), nsysThread('246', 'os_runtime'),
        nsysThread('243', 'profiler_overhead'), nsysThread('244', 'profiler_overhead'),
    ]);
    const threads = mountNsysBranch(card, host);
    const rows = threads.children ?? [];
    const visible = rows.filter(row => row.name !== 'Empty' && row.isUnitVisible);
    expect(visible.map(row => row.metadata.processId)).toEqual(['230', '316', '314', '315', '311']);
    expect(visible.filter(row => row.isExpanded)).toEqual(visible.slice(0, 2));
    expect(rows.filter(isInitiallyHidden)).toHaveLength(4);
    expect(rows[9].metadata.count).toBe(4);
    visible[1].isExpanded = false;
    actionShowHiddenUnits.perform({ selectedUnits: [threads] } as unknown as Session);
    mountNsysBranch(card, host);
    expect(rows).toHaveLength(9);
    expect(rows.every(row => row.isUnitVisible)).toBe(true);
    expect(visible[1].isExpanded).toBe(false);
});

it('keeps one relevant thread open for a report containing only profiler overhead', () => {
    const host = nsysGroup('threads:1', NSYS_GROUP, [nsysThread('3', 'profiler_overhead'), nsysThread('2', 'profiler_overhead')]);
    const rows = mountNsysBranch(createCardUnit(), host).children ?? [];
    expect(rows[0]).toMatchObject({ isUnitVisible: true, isExpanded: true });
    expect(isInitiallyHidden(rows[1])).toBe(true);
});

it('keeps synchronization searchable without a placeholder or a duplicate stream row', () => {
    const card = createCardUnit();
    const overview = nsysLane('g:1:0:1', 'all-streams', '[All Streams]');
    overview.metadata.metaType = NSYS_ALL_STREAMS;
    overview.metadata.nsysSourceThreadId = '3';
    const gpu = nsysGroup('gpu:0', NSYS_GPU, [overview, nsysLane('g:1:0:1', '4', 'Synchronization', 'gpu_sync_source')]);
    const hardware = mountNsysBranch(card, gpu);
    const rows = hardware.children ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[0].metadata.nsysSourceThreadId).toBe('3');
    expect(rows[0].isUnitVisible).toBe(true);
    expect(isInitiallyHidden(rows[1])).toBe(true);
    hideSiblingUnits(rows, [rows[0]]);
    revealInitialUnit(rows, rows[1]);
    expect(rows[1].isUnitVisible).toBe(true);
    expect(rows[2].metadata.count).toBe(1);
    mountNsysBranch(card, gpu);
    expect(rows[1].isUnitVisible).toBe(true);
    const fresh = mountNsysBranch(createCardUnit(), gpu);
    const session = { selectedUnits: [fresh] } as unknown as Session;
    expect(actionShowHiddenUnits.visible(session)).toBe(true);
    actionShowHiddenUnits.perform(session);
    expect(fresh.children?.[1].isUnitVisible).toBe(true);
});

it('initially shows five ordered Nsight processes per report and preserves Show all on metadata refresh', () => {
    const createTree = (cardId: string, ids: number[], metaType = NSYS_GROUP): InsightMetaData<'process'> => {
        const group = (processId: string, type = metaType): InsightMetaData<'process'> => ({
            type: 'process', metadata: { cardId, dbPath: cardId, dataSource, processId, processName: processId, metaType: type }, dataSource,
        });
        return {
            ...group('processes'),
            children: ids.map((id, index) => ({
                ...group(`pid:${id}`),
                children: [index === 5 && metaType === NSYS_GROUP ? group(`gpu:${id}:0`, NSYS_GPU) : group(`threads:${id}`)],
            })),
        };
    };
    const expand = (card: InsightUnit, tree: InsightMetaData<'process'>): InsightUnit => {
        updateDataSourceAndParentMetaDataMap({ ...tree, children: [tree] }, dataSource);
        recursiveExpandUnit([tree], card);
        return (card.children ?? [])[0];
    };
    const ids = [14, 2, 86, 30, 5, 78, 11];
    const card = createCardUnit();
    const tree = createTree('nsys:a', ids);
    const root = expand(card, tree);
    const processes = root.children?.filter(lane => lane.name !== 'Empty') ?? [];
    expect(processes.map(lane => lane.metadata.processId)).toEqual(ids.map(id => `pid:${id}`));
    expect(processes.map(lane => lane.isUnitVisible)).toEqual([true, true, true, true, true, false, false]);
    expect(processes.filter(isInitiallyHidden)).toEqual(processes.slice(5));
    expect(processes[0].isExpanded).toBe(true);
    expect(processes[5].isExpanded).toBeFalsy();
    expect(processes[5].children?.[0].isUnitVisible).toBe(false);
    expand(card, tree);
    const placeholders = root.children?.filter(lane => lane.name === 'Empty') ?? [];
    expect(placeholders).toHaveLength(1);
    const [placeholder] = placeholders;
    expect(placeholder.metadata.count).toBe(2);
    // The production children getter links every lane to its parent.
    placeholder.parent = root;
    const session = { selectedUnits: [placeholder] } as unknown as Session;
    expect(actionShowHiddenUnits.visible(session)).toBe(true);
    actionShowHiddenUnits.perform(session);
    expand(card, tree);
    expect(root.children).toHaveLength(ids.length);
    expect(processes.every(lane => lane.isUnitVisible && lane.children?.[0].isUnitVisible)).toBe(true);
    expect(processes.some(isInitiallyHidden)).toBe(false);

    const second = expand(createCardUnit(), createTree('nsys:b', ids.slice(0, 6)));
    expect(second.children?.find(lane => lane.name === 'Empty')?.metadata.count).toBe(1);
    const small = expand(createCardUnit(), createTree('nsys:c', ids.slice(0, 5)));
    expect(small.children).toHaveLength(5);
    const profiling = expand(createCardUnit(), createTree('npu', ids, 'PROCESS'));
    expect(profiling.children).toHaveLength(ids.length);
    expect(profiling.children?.every(lane => lane.isUnitVisible)).toBe(true);
});

describe('PMU lane integration', () => {
    const createTree = (dbPath: string, source: DataSource = dataSource): InsightMetaData<'card'> => {
        const base = { cardId: 'rank0', dbPath, dataSource: source, metaType: 'PMU_COUNTER' };
        const pmu = { sourceKey: dbPath };
        return {
            type: 'card',
            dataSource: source,
            metadata: { ...base, dbPath: 'rank0.db' },
            children: [{
                type: 'label',
                dataSource: source,
                metadata: { ...base, metaType: 'CPU_METRICS', processId: '__cpu_metrics__', processName: 'CPU Metrics' },
                children: [{
                    type: 'label',
                    dataSource: source,
                    metadata: { ...base, processName: 'PMU', pmu: { ...pmu, kind: 'group', nodeKey: 'pmu' } },
                    children: [{
                        type: 'label',
                        dataSource: source,
                        metadata: { ...base, processName: 'CPU 7', pmu: { ...pmu, kind: 'cpu', nodeKey: 'cpu:7', cpu: 7 } },
                        children: [{
                            type: 'counter',
                            dataSource: source,
                            metadata: {
                                ...base,
                                threadName: 'cycles',
                                pmu: {
                                    ...pmu,
                                    kind: 'event',
                                    nodeKey: 'counter:0',
                                    cpu: 7,
                                    counterId: '0',
                                    eventId: '0',
                                    eventName: 'cycles',
                                    eventSource: 2,
                                    unit: 'count',
                                    intervalNs: '200000000',
                                    hasSamples: true,
                                },
                            },
                        }],
                    }],
                }],
            }],
        } as unknown as InsightMetaData<'card'>;
    };
    const expand = (card: InsightUnit, tree: InsightMetaData<'card'>): void => {
        updateDataSourceAndParentMetaDataMap(tree, tree.dataSource);
        recursiveExpandUnit(tree.children ?? [], card);
    };
    const child = (parent: InsightUnit, index = 0): InsightUnit => {
        const result = parent.children?.[index];
        if (result === undefined) { throw new Error('Expected PMU child lane'); }
        return result;
    };
    const leaf = (card: InsightUnit, index = 0): InsightUnit => child(child(child(child(card, index))));

    afterEach(clearParentMap);

    it('preserves the real DB and PMU metadata throughout the CPU Metrics hierarchy', () => {
        const card = createCardUnit();
        expand(card, createTree('actual-source.db'));
        const metrics = child(card);
        const group = child(metrics);
        const cpu = child(group);
        const event = leaf(card);
        expect([metrics.name, group.name, cpu.name, event.name]).toEqual(['Label', 'Label', 'Label', 'Counter']);
        for (const unit of [metrics, group, cpu, event]) {
            expect(unit.metadata.dbPath).toBe('actual-source.db');
            expect(unit.metadata.offsetSide).toBe('host');
        }
        expect(group.chart).toBeUndefined();
        expect(cpu.chart).toBeUndefined();
        expect(event.chart).toEqual({ type: 'pmuCounter' });
        expect(event.metadata.pmu).toMatchObject({ counterId: '0', cpu: 7, unit: 'count', intervalNs: '200000000' });
    });

    it('keeps repeated metadata idempotent and separates DB sources with identical counter numbers', () => {
        const card = createCardUnit();
        expand(card, createTree('source-a.db'));
        expand(card, createTree('source-a.db'));
        expect(card.children).toHaveLength(1);
        expect(child(card).children).toHaveLength(1);
        expect(child(child(child(card))).children).toHaveLength(1);
        expand(card, createTree('source-b.db'));
        expect(card.children).toHaveLength(2);
        expect(getUnitUniqueId(leaf(card, 0))).not.toBe(getUnitUniqueId(leaf(card, 1)));
        expect(checkIsSameUnit(leaf(card, 0).metadata as never, leaf(card, 1).metadata as never)).toBe(false);
        expect(checkIsSameUnit(leaf(card, 0).metadata as never, { ...leaf(card, 0).metadata } as never)).toBe(true);
    });

    it('isolates identical backend paths from different connections', () => {
        const card = createCardUnit();
        expand(card, createTree('source.db', { remote: 'server-a', port: 1 } as DataSource));
        expand(card, createTree('source.db', { remote: 'server-b', port: 1 } as DataSource));
        expect(card.children).toHaveLength(2);
        expect(getUnitUniqueId(leaf(card, 0))).not.toBe(getUnitUniqueId(leaf(card, 1)));
    });

    it('refreshes sample availability when the same source is parsed again', () => {
        const card = createCardUnit();
        const tree = createTree('source.db');
        expand(card, tree);
        const original = leaf(card);
        const metadata = tree.children?.[0].children?.[0].children?.[0].children?.[0].metadata;
        if (metadata?.pmu === undefined) { throw new Error('Expected PMU event metadata'); }
        metadata.pmu = { ...metadata.pmu, hasSamples: false };
        expand(card, tree);
        expect(leaf(card)).toBe(original);
        expect(leaf(card).metadata.pmu).toMatchObject({ hasSamples: false });
    });
});

const createNpuMetricsTree = (): InsightMetaData<'card'> => ({
    type: 'card',
    dataSource,
    metadata: {
        cardId: 'rank0',
        dbPath: 'rank0.db',
        dataSource,
    } as never,
    children: [{
        type: 'label',
        dataSource,
        metadata: {
            cardId: 'rank0',
            dbPath: 'rank0.db',
            dataSource,
            processId: '__npu_metrics__',
            processName: 'NPU Metrics',
            metaType: 'NPU_METRICS',
            label: '',
        },
        children: [{
            type: 'label',
            dataSource,
            metadata: {
                cardId: 'rank0',
                dbPath: 'rank0.db',
                dataSource,
                processId: '14083671101',
                processName: 'HBM',
                metaType: 'TEXT',
                label: 'NPU',
            },
            children: [{
                type: 'counter',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: '14083671101',
                    processName: 'HBM',
                    threadName: 'HBM 0/Read',
                    threadId: 'HBM 0/Read',
                    metaType: 'TEXT',
                    dataType: ['Read(MB/s)'],
                },
            }],
        }],
    }],
});

const createHostTree = (): InsightMetaData<'card'> => ({
    type: 'card',
    dataSource,
    metadata: {
        cardId: 'rank0',
        dbPath: 'rank0.db',
        dataSource,
    } as never,
    children: [{
        type: 'process',
        dataSource,
        metadata: {
            cardId: 'rank0',
            dbPath: 'rank0.db',
            dataSource,
            processId: 'process-100',
            processName: 'Process 100',
            metaType: 'PROCESS',
        },
        children: [{
            type: 'process',
            dataSource,
            metadata: {
                cardId: 'rank0',
                dbPath: 'rank0.db',
                dataSource,
                processId: 'global-tid-200',
                processName: 'Thread 200',
                threadId: '200',
                metaType: 'CANN_API',
            },
            children: [{
                type: 'thread',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: 'global-tid-200',
                    processName: '',
                    threadId: 'pytorch-api',
                    threadName: 'PyTorch',
                    metaType: 'PYTORCH_API',
                    groupNameValue: '',
                    rankList: [],
                },
            }, {
                type: 'label',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: 'global-tid-200',
                    processName: 'CANN',
                    metaType: 'CANN_API',
                    label: '',
                },
                children: [{
                    type: 'thread',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: 'rank0.db',
                        dataSource,
                        processId: 'global-tid-200',
                        processName: '',
                        threadId: 'acl',
                        threadName: 'acl',
                        metaType: 'CANN_API',
                        groupNameValue: '',
                        rankList: [],
                    },
                }],
            }, {
                type: 'process',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: 'global-tid-200',
                    processName: 'MSTX',
                    threadId: '200',
                    metaType: 'MSTX_EVENTS',
                },
                children: [{
                    type: 'thread',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: 'rank0.db',
                        dataSource,
                        processId: 'global-tid-200',
                        processName: '',
                        threadId: 'domain-0',
                        threadName: 'domain 0',
                        metaType: 'MSTX_EVENTS',
                        groupNameValue: '',
                        rankList: [],
                    },
                }],
            }, {
                type: 'label',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: 'global-tid-200',
                    processName: 'DPU',
                    metaType: 'DPU',
                    label: '',
                },
                children: [{
                    type: 'process',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: 'rank0.db',
                        dataSource,
                        processId: 'DPU_global-tid-200_0',
                        processName: 'DPU 0',
                        metaType: 'DPU',
                    },
                    children: [{
                        type: 'thread',
                        dataSource,
                        metadata: {
                            cardId: 'rank0',
                            dbPath: 'rank0.db',
                            dataSource,
                            processId: 'DPU_global-tid-200_0',
                            processName: '',
                            threadId: '0',
                            threadName: 'DPU Stream 0',
                            metaType: 'DPU',
                            groupNameValue: '',
                            rankList: [],
                        },
                    }],
                }],
            }],
        }],
    }],
});

const createThreadingTree = (): InsightMetaData<'card'> => ({
    type: 'card',
    dataSource,
    metadata: {
        cardId: 'Threading',
        dbPath: 'threading.db',
        dataSource,
    } as never,
    children: [{
        type: 'process',
        dataSource,
        metadata: {
            cardId: 'Threading',
            dbPath: 'threading.db',
            dataSource,
            processId: '1000',
            processName: 'Process_1000',
            metaType: 'THREADING_ANALYSIS',
        },
        children: ['10000', '10001'].map((threadId) => ({
            type: 'thread' as const,
            dataSource,
            metadata: {
                cardId: 'Threading',
                dbPath: 'threading.db',
                dataSource,
                processId: '1000',
                processName: 'Process_1000',
                threadId,
                threadName: `Thread_${threadId}`,
                metaType: 'THREADING_ANALYSIS',
            },
            children: [{
                type: 'counter' as const,
                dataSource,
                metadata: {
                    cardId: 'Threading',
                    dbPath: 'threading.db',
                    dataSource,
                    processId: '1000',
                    processName: 'Process_1000',
                    threadId,
                    threadName: 'LLC Cache',
                    dataType: ['LLC Hits', 'LLC Misses'],
                    metaType: 'THREADING_ANALYSIS',
                    metricGroup: 'llc_cache',
                    bucketWidthNs: 500_000_000,
                },
            }],
        })),
    }],
});

const createThreadStateTree = (): InsightMetaData<'card'> => ({
    type: 'card',
    dataSource,
    metadata: {
        cardId: 'Threading',
        dbPath: 'threading.db',
        dataSource,
    } as never,
    children: [{
        type: 'process',
        dataSource,
        metadata: {
            cardId: 'Threading',
            dbPath: 'threading.db',
            dataSource,
            processId: '1000',
            processName: 'Process_1000',
            metaType: 'THREADING_ANALYSIS',
        },
        children: [{
            type: 'thread',
            dataSource,
            metadata: {
                cardId: 'Threading',
                dbPath: 'threading.db',
                dataSource,
                processId: '1000',
                processName: 'Process_1000',
                threadId: '10001',
                threadName: 'Thread_10001',
                metaType: 'THREADING_ANALYSIS',
            },
            children: [{
                type: 'counter',
                dataSource,
                metadata: {
                    cardId: 'Threading',
                    dbPath: 'threading.db',
                    dataSource,
                    processId: '1000',
                    processName: 'Process_1000',
                    threadId: '10001',
                    threadName: 'Thread State',
                    dataType: ['Active', 'Sync Wait', 'Preemption', 'Unknown'],
                    metaType: 'THREADING_ANALYSIS',
                    metricGroup: 'thread_state',
                    bucketWidthNs: 500_000_000,
                },
            }],
        }],
    }],
});

describe('timeline unit metadata expansion', () => {
    afterEach(() => {
        clearParentMap();
    });

    it.each([
        { name: 'empty TEXT paths', metaType: 'TEXT', processPath: '', threadPath: '', expectedProcessPath: 'rank0.db', expectedThreadPath: 'rank0.db' },
        { name: 'empty DB paths', metaType: 'CANN_API', processPath: '', threadPath: '', expectedProcessPath: 'rank0.db', expectedThreadPath: 'rank0.db' },
        { name: 'undefined paths', metaType: 'TEXT', processPath: undefined, threadPath: undefined, expectedProcessPath: 'rank0.db', expectedThreadPath: 'rank0.db' },
        { name: 'empty thread path under another source', metaType: 'CANN_API', processPath: 'worker.db', threadPath: '', expectedProcessPath: 'worker.db', expectedThreadPath: 'worker.db' },
        { name: 'explicit thread source', metaType: 'CANN_API', processPath: 'worker.db', threadPath: 'thread.db', expectedProcessPath: 'worker.db', expectedThreadPath: 'thread.db' },
    ])('resolves database paths for $name', ({ metaType, processPath, threadPath, expectedProcessPath, expectedThreadPath }) => {
        const cardUnit = createCardUnit();
        const metadataTree = {
            type: 'card',
            dataSource,
            metadata: cardUnit.metadata,
            children: [{
                type: 'process',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: processPath,
                    processId: '100',
                    processName: 'Process 100',
                    metaType,
                },
                children: [{
                    type: 'thread',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: threadPath,
                        processId: '100',
                        processName: 'Process 100',
                        threadId: '101',
                        threadName: 'Thread 101',
                        metaType,
                    },
                }],
            }],
        } as unknown as InsightMetaData<'card'>;

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        const processUnit = cardUnit.children?.[0];
        expect(processUnit?.metadata.dbPath).toBe(expectedProcessPath);
        expect(processUnit?.children?.[0].metadata.dbPath).toBe(expectedThreadPath);
    });

    it('builds the NPU Metrics hierarchy during metadata expansion', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createNpuMetricsTree();

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect(cardUnit.children).toHaveLength(1);
        const npuMetrics = cardUnit.children?.[0];
        expect(npuMetrics?.name).toBe('Label');
        expect(npuMetrics?.metadata.offsetSide).toBe('device');
        expect(npuMetrics?.children).toHaveLength(1);
        const hbm = npuMetrics?.children?.[0];
        expect(hbm?.name).toBe('Label');
        expect(hbm?.metadata.offsetSide).toBe('device');
        expect(hbm?.children).toHaveLength(1);
        expect(hbm?.children?.[0].name).toBe('Counter');
        expect(hbm?.children?.[0].metadata.offsetSide).toBe('device');
    });

    it('keeps the CPU Metrics hierarchy on the host side', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createNpuMetricsTree();
        const cpuMetrics = metadataTree.children?.[0];
        if (cpuMetrics !== undefined) {
            cpuMetrics.metadata.processId = '__cpu_metrics__';
            cpuMetrics.metadata.processName = 'CPU Metrics';
            cpuMetrics.metadata.metaType = 'CPU_METRICS';
        }

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        const cpuMetricsUnit = cardUnit.children?.[0];
        expect(cpuMetricsUnit?.metadata.offsetSide).toBe('host');
        expect(cpuMetricsUnit?.children?.[0].metadata.offsetSide).toBe('host');
        expect(cpuMetricsUnit?.children?.[0].children?.[0].metadata.offsetSide).toBe('host');
    });

    it('keeps only the Python lane on the host side for Text metadata', () => {
        const cardUnit = createCardUnit();
        const metadataTree = {
            type: 'card',
            dataSource,
            metadata: cardUnit.metadata,
            children: [{
                type: 'process',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: '100',
                    processName: 'python',
                    metaType: '',
                },
                children: [{
                    type: 'thread',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: 'rank0.db',
                        dataSource,
                        processId: '100',
                        processName: 'python',
                        threadId: '101',
                        threadName: 'Main',
                        metaType: 'TEXT',
                    },
                    children: [{
                        type: 'thread',
                        dataSource,
                        metadata: {
                            cardId: 'rank0',
                            dbPath: 'rank0.db',
                            dataSource,
                            processId: '100',
                            processName: 'python',
                            threadId: 'python_stack:text:101',
                            threadName: 'Python Stack 101',
                            metaType: 'PYTORCH_API_PYTHON_STACK',
                        },
                    }],
                }],
            }],
        } as unknown as InsightMetaData<'card'>;
        metadataTree.children?.push({
            type: 'process',
            dataSource,
            metadata: {
                cardId: 'rank0',
                dbPath: 'rank0.db',
                dataSource,
                processId: '200',
                processName: 'other',
                metaType: '',
            },
            children: [{
                type: 'thread',
                dataSource,
                metadata: {
                    cardId: 'rank0',
                    dbPath: 'rank0.db',
                    dataSource,
                    processId: '200',
                    processName: 'other',
                    threadId: '201',
                    threadName: 'Worker',
                    metaType: 'TEXT',
                },
            }],
        });

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        const processUnit = cardUnit.children?.[0];
        const threadUnit = processUnit?.children?.[0];
        const pythonUnit = threadUnit?.children?.[0];
        expect(processUnit?.metadata.offsetSide).toBe('host');
        expect(threadUnit?.metadata.offsetSide).toBe('host');
        expect(pythonUnit?.metadata.offsetSide).toBe('host');
        expect(cardUnit.children?.[1].metadata.offsetSide).toBe('device');
        expect(cardUnit.children?.[1].children?.[0].metadata.offsetSide).toBe('device');
    });

    it('updates an existing Text lane to host when Python Stack metadata is merged later', () => {
        const cardUnit = createCardUnit();
        const createTextTree = (withPythonStack: boolean): InsightMetaData<'card'> => ({
            type: 'card',
            dataSource,
            metadata: cardUnit.metadata,
            children: [{
                type: 'process',
                dataSource,
                metadata: { cardId: 'rank0', dbPath: 'rank0.db', dataSource, processId: '100', processName: 'python', metaType: '' },
                children: [{
                    type: 'thread',
                    dataSource,
                    metadata: {
                        cardId: 'rank0',
                        dbPath: 'rank0.db',
                        dataSource,
                        processId: '100',
                        processName: 'python',
                        threadId: '101',
                        threadName: 'Main',
                        metaType: 'TEXT',
                    },
                    children: withPythonStack
                        ? [{
                            type: 'thread',
                            dataSource,
                            metadata: {
                                cardId: 'rank0',
                                dbPath: 'rank0.db',
                                dataSource,
                                processId: '100',
                                processName: 'python',
                                threadId: 'python_stack:text:101',
                                threadName: 'Python Stack 101',
                                metaType: 'PYTORCH_API_PYTHON_STACK',
                            },
                        }]
                        : [],
                }],
            }],
        } as unknown as InsightMetaData<'card'>);
        const initialTree = createTextTree(false);
        updateDataSourceAndParentMetaDataMap(initialTree, dataSource);
        recursiveExpandUnit(initialTree.children ?? [], cardUnit);
        expect(cardUnit.children?.[0].metadata.offsetSide).toBe('device');

        const processUnit = cardUnit.children?.[0];
        const pythonTree = createTextTree(true);
        updateDataSourceAndParentMetaDataMap(pythonTree, dataSource);
        recursiveExpandUnit(pythonTree.children?.[0].children ?? [], processUnit as InsightUnit);

        expect(processUnit?.children?.[0].metadata.offsetSide).toBe('host');
        expect(processUnit?.children?.[0].children?.[0].metadata.offsetSide).toBe('host');

        const refreshTree = createTextTree(false);
        updateDataSourceAndParentMetaDataMap(refreshTree, dataSource);
        recursiveExpandUnit(refreshTree.children?.[0].children ?? [], processUnit as InsightUnit);
        expect(processUnit?.children?.[0].metadata.offsetSide).toBe('host');
    });

    it('keeps host lanes with the same process id separated during metadata expansion', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createHostTree();

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect(cardUnit.children).toHaveLength(1);
        const threadUnit = cardUnit.children?.[0].children?.[0];
        expect(threadUnit?.children).toHaveLength(4);

        const pytorch = threadUnit?.children?.find(unit => unit.name === 'Thread' && unit.metadata.threadName === 'PyTorch');
        const cann = threadUnit?.children?.find(unit => unit.name === 'Label' && unit.metadata.processName === 'CANN');
        const mstx = threadUnit?.children?.find(unit => unit.name === 'Process' && unit.metadata.processName === 'MSTX');
        const dpu = threadUnit?.children?.find(unit => unit.name === 'Label' && unit.metadata.processName === 'DPU');

        expect(pytorch).toBeDefined();
        expect(pytorch?.metadata.offsetSide).toBeUndefined();
        expect(pytorch?.children).toBeUndefined();
        expect(cann?.children).toHaveLength(1);
        expect(cann?.children?.[0].metadata.offsetSide).toBeUndefined();
        expect(cann?.children?.[0].metadata.threadName).toBe('acl');
        expect(mstx?.children).toHaveLength(1);
        expect(mstx?.children?.[0].metadata.threadName).toBe('domain 0');
        expect(dpu?.children).toHaveLength(1);
        expect(dpu?.children?.[0].metadata.processName).toBe('DPU 0');
        expect(dpu?.children?.[0].children).toHaveLength(1);
        expect(dpu?.children?.[0].children?.[0].metadata.processId).toBe('DPU_global-tid-200_0');
        expect(dpu?.children?.[0].children?.[0].metadata.processName).toBe('DPU 0');
        expect(dpu?.children?.[0].children?.[0].metadata.metaType).toBe('DPU');
        expect(dpu?.children?.[0].children?.[0].metadata.threadId).toBe('0');
        expect(dpu?.children?.[0].children?.[0].metadata.threadName).toBe('DPU Stream 0');
    });

    it('preserves Python Stack identity and order before the sibling Thread group', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createHostTree();
        metadataTree.children?.[0].children?.unshift({
            type: 'thread',
            dataSource,
            metadata: {
                cardId: 'rank0',
                dbPath: 'rank0.db',
                dataSource,
                processId: 'global-tid-201',
                processName: 'Thread 201',
                threadId: 'python_stack:global-tid-201',
                threadName: 'Python Stack 201',
                metaType: 'PYTORCH_API_PYTHON_STACK',
                groupNameValue: '',
                rankList: [],
            },
        });

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        const processUnit = cardUnit.children?.[0];
        expect(processUnit?.children).toHaveLength(2);
        const pythonStack = processUnit?.children?.[0];
        expect(processUnit?.children?.[1].metadata.threadId).toBe('200');
        expect(pythonStack?.name).toBe('Thread');
        expect(pythonStack?.metadata.processId).toBe('global-tid-201');
        expect(pythonStack?.metadata.processName).toBe('Thread 201');
        expect(pythonStack?.metadata.threadId).toBe('python_stack:global-tid-201');
    });

    it('creates an LLC Cache lane under every Process and Thread group', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createThreadingTree();

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect(cardUnit.children).toHaveLength(1);
        const processUnit = cardUnit.children?.[0];
        expect(processUnit?.name).toBe('Process');
        expect(processUnit?.metadata.processId).toBe('1000');
        expect(processUnit?.children).toHaveLength(2);
        expect(processUnit?.children?.map((thread) => thread.name)).toEqual(['Thread', 'Thread']);
        expect(processUnit?.children?.map((thread) => thread.metadata.threadId)).toEqual(['10000', '10001']);
        processUnit?.children?.forEach((thread) => {
            expect(thread.children).toHaveLength(1);
            expect(thread.children?.[0].name).toBe('LLC Cache');
            expect(thread.children?.[0].metadata.threadId).toBe(thread.metadata.threadId);
            expect(thread.children?.[0].metadata.bucketWidthNs).toBe(500_000_000);
            expect(thread.children?.[0].metadata.metricGroup).toBe('llc_cache');
        });
    });

    it.each(['', 'future_metric'])('ignores unrecognized Threading metric group %s', (metricGroup) => {
        const cardUnit = createCardUnit();
        const metadataTree = createThreadStateTree();
        const counter = metadataTree.children?.[0].children?.[0].children?.[0];
        if (counter === undefined) { throw new Error('Missing fixture counter'); }
        counter.metadata.metricGroup = metricGroup;
        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);
        expect(cardUnit.children?.[0].children?.[0].children ?? []).toHaveLength(0);
    });

    it('creates a Thread State lane after an existing LLC child', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createThreadStateTree();
        const children = metadataTree.children?.[0].children?.[0].children;
        if (children === undefined) { throw new Error('Missing fixture children'); }
        children.unshift({
            ...children[0],
            metadata: {
                ...children[0].metadata, metricGroup: 'llc_cache', threadName: 'LLC Cache',
            },
        });

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect(cardUnit.children).toHaveLength(1);
        const processUnit = cardUnit.children?.[0];
        expect(processUnit?.children).toHaveLength(1);
        const threadUnit = processUnit?.children?.[0];
        expect(threadUnit?.metadata.threadId).toBe('10001');
        expect(threadUnit?.children).toHaveLength(2);
        expect(threadUnit?.children?.[0].name).toBe('LLC Cache');
        expect(threadUnit?.children?.[1].name).toBe('Thread State');
        expect(threadUnit?.children?.[1].metadata.metricGroup).toBe('thread_state');
    });
});

describe('counter request cache identity', () => {
    const baseParams = {
        rankId: '0',
        dbPath: 'threading.db',
        pid: '1000',
        threadName: 'LLC Cache',
        threadId: '10001',
        metricGroup: 'llc_cache',
        metaType: 'THREADING_ANALYSIS',
        startTime: 0,
        endTime: 100,
    };

    it('isolates the cache by real thread id and metric group', () => {
        const key = createCounterParam('unit/counter', baseParams);
        expect(createCounterParam('unit/counter', { ...baseParams, threadId: '10002' })).not.toBe(key);
        expect(createCounterParam('unit/counter', { ...baseParams, metricGroup: 'thread_state' })).not.toBe(key);
    });

    it('preserves the source database path from merged metadata', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createHostTree();
        const sourceProcess = metadataTree.children?.[0];
        if (sourceProcess !== undefined) {
            sourceProcess.metadata.dbPath = 'worker.db';
            sourceProcess.children?.forEach(child => {
                child.metadata.dbPath = 'worker.db';
            });
        }

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect(cardUnit.children?.[0].metadata.dbPath).toBe('worker.db');
        expect(cardUnit.children?.[0].children?.[0].metadata.dbPath).toBe('worker.db');
    });

    it('preserves the source label from merged hardware metadata', () => {
        const cardUnit = createCardUnit();
        const metadataTree = createHostTree();
        const sourceThread = metadataTree.children?.[0].children?.[0].children?.[0];
        if (sourceThread !== undefined) {
            (sourceThread.metadata as any).sourceLabel = 'Thread 2';
        }

        updateDataSourceAndParentMetaDataMap(metadataTree, dataSource);
        recursiveExpandUnit(metadataTree.children ?? [], cardUnit);

        expect((cardUnit.children?.[0].children?.[0].children?.[0].metadata as any).sourceLabel).toBe('Thread 2');
    });

    it('separates thread trace cache keys by physical thread and database', () => {
        const base = {
            cardId: 'rank0',
            dbPath: 'thread-1.db',
            processId: 'Ascend Hardware',
            metaType: 'Ascend Hardware',
            unitType: 'thread',
            threadId: '7',
            threadIdList: [],
            startTime: 0,
            endTime: 100,
        };

        expect(createStatusParam('unit/threadTraces', base)).not.toBe(createStatusParam('unit/threadTraces', {
            ...base,
            dbPath: 'thread-2.db',
        }));
        expect(createStatusParam('unit/threadTraces', base)).not.toBe(createStatusParam('unit/threadTraces', {
            ...base,
            threadId: '8',
        }));
    });

    it('moves top-level Process lanes first for multi-source hardware', () => {
        const process1 = { name: 'Process', metadata: { processName: 'Process 1', metaType: 'PROCESS' } } as unknown as InsightUnit;
        const hardware = {
            name: 'Process',
            metadata: { processName: 'Ascend Hardware', metaType: 'Ascend Hardware' },
            children: [
                { name: 'Thread', metadata: { dbPath: 'thread-1.db' } },
                { name: 'Thread', metadata: { dbPath: 'thread-2.db' } },
            ],
        } as unknown as InsightUnit;
        const overlap = { name: 'Process', metadata: { processName: 'Overlap Analysis', metaType: 'Overlap Analysis' } } as unknown as InsightUnit;
        const process2 = { name: 'Process', metadata: { processName: 'Process 2', metaType: 'PROCESS' } } as unknown as InsightUnit;
        const card = { name: 'Card', metadata: {}, children: [hardware, process1, overlap, process2] } as unknown as InsightUnit;

        reorderMultiSourceCardLanes(card);

        expect(card.children).toEqual([process1, process2, hardware, overlap]);
    });

    it('keeps the original top-level order for single-source hardware', () => {
        const process = { name: 'Process', metadata: { processName: 'Process 1', metaType: 'PROCESS' } } as unknown as InsightUnit;
        const hardware = {
            name: 'Process',
            metadata: { processName: 'Ascend Hardware', metaType: 'Ascend Hardware' },
            children: [{ name: 'Thread', metadata: { dbPath: 'thread-1.db' } }],
        } as unknown as InsightUnit;
        const card = { name: 'Card', metadata: {}, children: [hardware, process] } as unknown as InsightUnit;

        reorderMultiSourceCardLanes(card);

        expect(card.children).toEqual([hardware, process]);
    });

    it('collects stable unique database paths from hardware Stream children', () => {
        const unit = {
            children: [
                { metadata: { dbPath: 'thread-2.db' } },
                { metadata: { dbPath: 'thread-1.db' } },
                { metadata: { dbPath: 'thread-2.db' } },
                { metadata: { dbPath: '' } },
            ],
        } as unknown as InsightUnit;

        expect(getHardwareSummaryDbPaths(unit)).toEqual(['thread-2.db', 'thread-1.db']);
    });

    it('sorts and merges overlapping or adjacent summary intervals', () => {
        expect(mergeSummaryStatusData([
            { startTime: 30, duration: 10, name: '', type: '' },
            { startTime: 0, duration: 10, name: '', type: '' },
            { startTime: 8, duration: 12, name: '', type: '' },
            { startTime: 20, duration: 5, name: '', type: '' },
        ])).toEqual([
            { startTime: 0, duration: 25, name: '', type: '' },
            { startTime: 30, duration: 10, name: '', type: '' },
        ]);
    });
});

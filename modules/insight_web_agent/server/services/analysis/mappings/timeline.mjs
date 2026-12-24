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
const ns = { time: 'ns', duration: 'ns' };
const task = {
    tables: ['TASK', 'COMPUTE_TASK_INFO', 'STRING_IDS'], keys: ['deviceId', 'rowid', 'streamId', 'globalTaskId'], units: ns,
    sqlHint: 'SELECT t.rowid,t.deviceId,t.streamId,t.globalTaskId,t.connectionId,t.startNs,t.endNs,n.value' +
        ' FROM TASK t LEFT JOIN COMPUTE_TASK_INFO c ON c.globalTaskId=t.globalTaskId' +
        ' LEFT JOIN STRING_IDS n ON n.id=coalesce(c.name,t.taskType) ORDER BY t.startNs LIMIT 100',
};
const tracks = ' FROM slice s JOIN thread t ON t.track_id=s.track_id LEFT JOIN process p ON p.pid=t.pid';
const slice = {
    tables: ['slice', 'thread', 'process'], keys: ['id', 'track_id'], units: ns,
    sqlHint: 'SELECT s.id,s.name,s.timestamp,s.duration,s.depth,s.cat,s.track_id,t.pid,t.tid,p.process_name,t.thread_name' +
        tracks + ' ORDER BY s.timestamp LIMIT 100',
};
const trace = {
    tables: [], keys: ['pid', 'tid', 'ph', 'ts', 'name'], units: { ts: '按 trace 时间基准核实' },
    sqlHint: 'read_imported_file: trace_view.json 或 *.pt.trace.json，查数组或 traceEvents；先核对 M 元数据、时钟及实际 ts/dur 缩放。',
};
const bin = {
    tables: [], keys: ['blockIndex', 'pid', 'tid', 'ts'], units: { time: '按 TRACE 块与解析基准' },
    sqlHint: 'read_imported_file(mode="bin_tlv", binDataTypes=[2]): TRACE JSON 的 traceEvents，按 blockIndex 分核核对。',
};
const slices = { native_db: task, materialized_db: slice, raw_file: trace, bin_tlv: bin };
const lane = {
    native_db: {
        tables: ['TASK'], keys: ['deviceId', 'streamId'], units: ns,
        sqlHint: 'SELECT deviceId,streamId,min(startNs),max(endNs),count(*) FROM TASK GROUP BY deviceId,streamId',
    },
    materialized_db: {
        tables: ['process', 'thread'], keys: ['pid', 'tid', 'track_id'], units: {},
        sqlHint: 'SELECT p.pid,p.process_name,p.label,p.parentPid,t.tid,t.thread_name,t.track_id FROM process p LEFT JOIN thread t ON t.pid=p.pid',
    },
    raw_file: trace,
};
const counter = {
    native_db: {
        tables: ['HBM', 'LLC', 'DDR', 'AICORE_FREQ', 'QOS', 'ACC_PMU', 'NPU_MEM'], keys: ['deviceId', 'timestampNs', 'hbmId', 'type'],
        units: { timestampNs: 'ns', bandwidth: '保留源值，按类型核对', hitRate: '%' },
        sqlHint: 'SELECT deviceId,hbmId,type,timestampNs,bandwidth FROM HBM ORDER BY timestampNs LIMIT 100',
    },
    materialized_db: {
        tables: ['counter'], keys: ['id', 'pid', 'name', 'cat'], units: { timestamp: 'ns', args: '按系列' },
        sqlHint: 'SELECT id,pid,name,cat,timestamp,args FROM counter ORDER BY timestamp LIMIT 100',
    },
    raw_file: { ...trace, sqlHint: 'read_imported_file: 查 ph=C 的 pid/name/cat、ts 和 args 系列，不能假设存在 tid 或统一 value。' },
};
const flow = {
    native_db: {
        tables: ['PYTORCH_API', 'CONNECTION_IDS', 'CANN_API', 'TASK'],
        keys: ['connectionId', 'globalTid', 'rowid'], units: ns,
        sqlHint: 'SELECT a.rowid AS apiId,i.connectionId,c.startNs AS cannNs,t.rowid AS taskId,t.startNs,t.deviceId' +
            ' FROM PYTORCH_API a JOIN CONNECTION_IDS i ON i.id=a.connectionId' +
            ' LEFT JOIN CANN_API c ON c.connectionId=i.connectionId JOIN TASK t ON t.connectionId=i.connectionId LIMIT 100',
    },
    materialized_db: {
        tables: ['flow', 'thread', 'slice'], keys: ['cat', 'flow_id', 'id', 'type'], units: { timestamp: 'ns' },
        sqlHint: 'SELECT f.id,f.flow_id,f.name,f.cat,f.type,f.timestamp,f.track_id,t.pid,t.tid FROM flow f' +
            ' LEFT JOIN thread t USING(track_id) ORDER BY f.cat,f.flow_id,f.timestamp LIMIT 100',
    },
    raw_file: { ...trace, sqlHint: 'read_imported_file: 按 cat、id、ph=s/t/f、pid/tid、ts 复核起点、中继和终点。' },
};
const python = {
    native_db: {
        tables: ['PYTORCH_API', 'STRING_IDS'], keys: ['rowid', 'globalTid', 'connectionId'], units: ns,
        sqlHint: 'SELECT a.rowid,a.globalTid,a.connectionId,n.value,CAST(a.startNs AS INTEGER) AS beginNs,' +
            'CAST(a.endNs AS INTEGER) AS finishNs,a.sequenceNumber,a.fwdThreadId,a.callchainId' +
            ' FROM PYTORCH_API a JOIN STRING_IDS n ON n.id=a.name ORDER BY beginNs LIMIT 100',
    },
    materialized_db: slice,
};
const stack = {
    native_db: {
        tables: ['PYTORCH_API', 'PYTORCH_CALLCHAINS', 'STRING_IDS'], keys: ['callchainId', 'stackDepth'], units: {},
        sqlHint: 'SELECT a.rowid,c.id,c.stackDepth,c.stack FROM PYTORCH_API a JOIN PYTORCH_CALLCHAINS c ON c.id=a.callchainId ORDER BY a.rowid,c.stackDepth LIMIT 100',
    },
    materialized_db: slice,
};
const cann = {
    native_db: {
        tables: ['CANN_API', 'STRING_IDS', 'ENUM_API_TYPE'], keys: ['globalTid', 'connectionId'], units: ns,
        sqlHint: 'SELECT c.connectionId,c.globalTid,c.startNs,c.endNs,s.value,e.name FROM CANN_API c' +
            ' JOIN STRING_IDS s ON s.id=c.name LEFT JOIN ENUM_API_TYPE e ON e.id=c.type LIMIT 100',
    },
    materialized_db: slice,
};
const mstx = {
    native_db: {
        tables: ['MSTX_EVENTS', 'STRING_IDS'], keys: ['rowid', 'rangeId', 'domainId'], units: ns,
        sqlHint: 'SELECT m.rowid,m.globalTid,m.endGlobalTid,m.domainId,m.rangeId,m.startNs,m.endNs,m.connectionId,s.value' +
            ' FROM MSTX_EVENTS m LEFT JOIN STRING_IDS s ON s.id=m.message LIMIT 100',
    },
    materialized_db: slice,
};
const host = {
    native_db: {
        tables: ['OSRT_API', 'GC_RECORD'], keys: ['globalTid', 'rowid'], units: ns,
        sqlHint: 'SELECT rowid,globalTid,startNs,endNs FROM OSRT_API LIMIT 100',
    },
};
const devices = {
    native_db: {
        tables: ['CCU', 'DPU_TASK', 'STRING_IDS'], keys: ['rowid'], units: ns,
        sqlHint: 'SELECT rowid,deviceId,globalTaskId,startNs,endNs,name FROM CCU LIMIT 100',
    },
};
const hccl = {
    native_db: {
        tables: ['COMMUNICATION_OP', 'STRING_IDS'], keys: ['opId', 'groupName', 'connectionId'], units: ns,
        sqlHint: 'SELECT o.rowid,o.opId,o.groupName,o.connectionId,o.startNs,o.endNs,n.value FROM COMMUNICATION_OP o JOIN STRING_IDS n ON n.id=o.opName LIMIT 100',
    },
    materialized_db: slice,
};
const hcclTask = {
    native_db: {
        tables: ['COMMUNICATION_TASK_INFO', 'TASK'], keys: ['opId', 'globalTaskId', 'planeId'], units: { ...ns, size: 'bytes' },
        sqlHint: 'SELECT t.rowid,t.deviceId,t.streamId,t.startNs,t.endNs,c.opId,c.globalTaskId,c.planeId,c.srcRank,c.dstRank,c.size' +
            ' FROM COMMUNICATION_TASK_INFO c JOIN TASK t ON t.globalTaskId=c.globalTaskId LIMIT 100',
    },
    materialized_db: slice,
};
const overlap = {
    native_db: {
        tables: ['OVERLAP_ANALYSIS'], keys: ['deviceId', 'type', 'rowid'], units: ns,
        sqlHint: 'SELECT rowid,deviceId,type,startNs,endNs FROM OVERLAP_ANALYSIS WHERE endNs>startNs ORDER BY deviceId,startNs LIMIT 100',
    },
    materialized_db: {
        ...slice, sqlHint: 'SELECT s.id,p.pid,t.thread_name,s.timestamp,s.end_time,s.duration' + tracks +
            " WHERE p.process_name='Overlap Analysis' ORDER BY s.timestamp LIMIT 100",
    },
};
const free = {
    native_db: {
        ...overlap.native_db, tables: ['OVERLAP_ANALYSIS', 'TASK', 'COMPUTE_TASK_INFO', 'COMMUNICATION_OP',
            'CONNECTION_IDS', 'PYTORCH_API', 'STRING_IDS'],
        sqlHint: 'SELECT f.rowid,f.deviceId,f.startNs,f.endNs,b.rowid AS nextId,b.type FROM OVERLAP_ANALYSIS f' +
            ' LEFT JOIN OVERLAP_ANALYSIS b ON b.deviceId=f.deviceId AND b.startNs=f.endNs AND b.type IN (0,1)' +
            ' WHERE f.type=3 AND f.endNs>f.startNs LIMIT 100',
    },
    materialized_db: { ...overlap.materialized_db, tables: [...slice.tables, 'flow'] },
};
const steps = {
    native_db: {
        tables: ['STEP_TIME'], keys: ['id'], units: ns,
        sqlHint: 'SELECT id,startNs,endNs,endNs-startNs AS durationNs FROM STEP_TIME ORDER BY startNs',
    },
    materialized_db: slice,
};
const meta = {
    native_db: {
        tables: ['META_DATA', 'SESSION_TIME_INFO', 'RANK_DEVICE_MAP'], keys: ['name'], units: { startTimeNs: 'ns', endTimeNs: 'ns' },
        sqlHint: 'SELECT name,substr(value,1,256) AS preview FROM META_DATA LIMIT 50',
    },
    raw_file: trace,
};

const summary = {
    native_db: {
        ...task, sqlHint: 'SELECT t.deviceId,n.value,count(*),sum(t.endNs-t.startNs) AS totalNs FROM TASK t' +
            ' LEFT JOIN COMPUTE_TASK_INFO c USING(globalTaskId) LEFT JOIN STRING_IDS n ON n.id=coalesce(c.name,t.taskType)' +
            ' GROUP BY t.deviceId,n.value ORDER BY totalNs DESC',
    },
    materialized_db: {
        ...slice, sqlHint: 'SELECT p.process_name,s.name,count(*),sum(s.duration) AS totalNs' +
            tracks + ' GROUP BY p.process_name,s.name ORDER BY totalNs DESC',
    },
};
const kernel = {
    native_db: {
        ...task,
        sqlHint: 'SELECT t.rowid,t.deviceId,t.globalTaskId,t.streamId,t.startNs,t.endNs,n.value AS name,' +
            'o.value AS opType,a.value AS accCore FROM TASK t JOIN COMPUTE_TASK_INFO c USING(globalTaskId)' +
            ' JOIN STRING_IDS n ON n.id=c.name JOIN STRING_IDS o ON o.id=c.opType JOIN STRING_IDS a ON a.id=c.taskType LIMIT 100',
    },
    materialized_db: {
        tables: ['kernel_detail'], keys: ['deviceId', 'id'], units: { start_time: 'ns', duration: 'us', wait_time: 'us' },
        sqlHint: 'SELECT id,deviceId,name,op_type,accelerator_core,start_time,duration,wait_time FROM kernel_detail LIMIT 100',
    },
};
const memcpy = {
    native_db: {
        tables: ['TASK', 'MEMCPY_INFO', 'ENUM_MEMCPY_OPERATION'], keys: ['deviceId', 'globalTaskId', 'streamId'],
        units: { ...ns, size: 'bytes' },
        sqlHint: 'SELECT t.globalTaskId,t.deviceId,t.streamId,e.name,m.size,t.startNs,t.endNs FROM TASK t' +
            ' JOIN MEMCPY_INFO m USING(globalTaskId) LEFT JOIN ENUM_MEMCPY_OPERATION e ON e.id=m.memcpyOperation LIMIT 100',
    },
    materialized_db: {
        ...slice, sqlHint: "SELECT id,name,track_id,timestamp,duration,args FROM slice WHERE name LIKE '%memcpy%' LIMIT 100",
    },
};
const ftrace = {
    materialized_db: {
        tables: ['trace_task_summary', 'trace_irq_detail'], keys: ['cpu_id', 'pid', 'comm'],
        units: { running_ns: 'ns', sleeping_ns: 'ns', runnable_ns: 'ns', time_ns: 'ns' },
        sqlHint: 'SELECT cpu_id,pid,comm,running_ns,sleeping_ns,runnable_ns,cs_count,cs_involuntary_count,soft_irq_count,hard_irq_count FROM trace_task_summary LIMIT 100',
    },
};
const mfu = {
    native_db: {
        tables: ['OperatorMFU'], keys: ['rank_id', 'kernel_name', 'kernel_start(ns)'],
        units: { time: 'ns', actual_tflops: 'TFLOPS', mfu: '保留原值' },
        sqlHint: 'SELECT rank_id,op_name,kernel_name,"kernel_start(ns)","kernel_end(ns)","kernel_duration(ns)",mfu,actual_tflops,chip_peak_tflops,flops FROM OperatorMFU LIMIT 100',
    },
};
const ie = {
    native_db: {
        tables: ['sqlite_master'], keys: ['name'], units: {},
        sqlHint: "SELECT name,sql FROM sqlite_master WHERE type='view' ORDER BY name",
    },
};

export const mixedOffsetsHint = '当 scope.clock === "relative" 且 scope.params.mixedOffsets === true 时，' +
    'scope.params.cardOffsets 的每项均为 JSON 字符串，解析后为 { targetIndex, hostOffsetNs, deviceOffsetNs }。' +
    '查询物理表前，按 evidence.lanes[].clock（子线程用 threads[].clock）判断时钟侧，再按对应的 targetIndex 匹配 cardOffsets。' +
    'host 取 hostOffsetNs，device 取 deviceOffsetNs。将 displayStartNs/displayEndNs（或相对时间）分别加上该偏移，' +
    '再用 session.startTime 或物理基准换算。禁止将同一组 startNs/endNs 直接用于偏移不同的卡。';

export default [
    {
        viewKey: 'timeline.slice', module: 'timeline', title: '时间线切片、悬浮与详情',
        kind: 'raw_row', verification: 'real_db', variants: slices,
        links: ['timeline.lane', 'timeline.flow', 'timeline.systemView.trace'],
        limits: [
            '按 metaType 选表：TEXT 用 mindstudio_insight_data.db 的 slice.id，Ascend Hardware 用 TASK.rowid；其余见各层。任务名称可能来自调度或 MSTX，示例仅常规计算。',
            '恢复 host/device 偏移后比对；同 stem 候选库或合并来源不能精确核验。',
        ],
    },
    {
        viewKey: 'timeline.lane', module: 'timeline', title: '进程、线程、泳道与多层范围',
        kind: 'derived', verification: 'real_db', variants: lane,
        links: ['timeline.slice', 'timeline.counter', 'timeline.sliceList'],
        limits: [
            'scope.params.wholeLane=true 表示整个采集时段、所有层级。按来源和泳道分别查询后再比较，不按视口截取，不重复累加重叠时段。',
            'pid/tid、rankId、laneKey 均为不透明字符串，如 Ascend Hardware、PLATFORM_METRICS 和 HBM 0 read/Bandwidth。',
            mixedOffsetsHint,
            '按 evidence.lanes.threads 和 targetIndex 展开；设备流只覆盖硬件层，主机按 globalTid，折叠泳道不是单线程。',
        ],
    },
    {
        viewKey: 'timeline.counter', module: 'timeline', title: 'Counter、平台指标点与窗口',
        kind: 'raw_row', verification: 'real_db', variants: counter,
        links: ['timeline.lane'],
        limits: [
            '按图例切换 LLC(llcId,mode,hitRate,throughput)、DDR(read,write)、AICORE_FREQ(freq)、QOS(eventName,bandwidth)、ACC_PMU(accId,readBwLevel,writeBwLevel) 或 NPU_MEM(hbm,ddr)，先探表。',
            'scope.params.wholeLane=true 时按来源和指标系列查询整个采集时段的原始点，不以当前视口或显示峰值代替。',
            '区间抽样、降采样峰和原始点分开，TEXT 从 args 取系列。',
            mixedOffsetsHint,
        ],
    },
    {
        viewKey: 'timeline.flow', module: 'timeline', title: '有向 Flow 与跨线程端点',
        kind: 'derived', verification: 'real_db', variants: flow,
        links: ['timeline.slice', 'timeline.python', 'timeline.cann', 'timeline.mstx'],
        limits: [
            '保留 cat、原始 flowId 与 from/to；HostToDevice、Graph、async_npu、async_task_queue、fwdbwd、MsTx 路由不同。示例只示常规 API→Task，前反向另查 sequenceNumber/fwdThreadId。',
            'TEXT 用 track 和端点时刻查包含切片，精确起点、深度和起始顺序并列时保留候选。',
        ],
    },
    {
        viewKey: 'timeline.python', module: 'timeline', title: 'Python / PyTorch API',
        kind: 'raw_row', verification: 'real_db', variants: python,
        links: ['timeline.pythonStack', 'timeline.flow', 'timeline.freeAttribution'],
        limits: ['PYTORCH_API.startNs/endNs 可声明 TEXT，存 ns 整数串；比较前 CAST AS INTEGER，跨工具传十进制字符串。type、depth 随版本。'],
    },
    {
        viewKey: 'timeline.pythonStack', module: 'timeline', title: 'Python 调用栈泳道',
        kind: 'derived', verification: 'real_db', variants: stack,
        links: ['timeline.python'],
        limits: ['以 API 所在线程与时间窗定位，再按 stackDepth 查 stack 字典 ID；缺失调用链不等于空栈。只取明确选中的帧。'],
    },
    {
        viewKey: 'timeline.cann', module: 'timeline', title: 'CANN API 分层调用',
        kind: 'raw_row', verification: 'real_db', variants: cann,
        links: ['timeline.flow', 'timeline.python', 'timeline.kernelE2E'],
        limits: ['按类型、线程、连接和窗口定位；连接可扇出多任务。TEXT 需按 process_name 与线程筛选，不能假定存在原生连接列。'],
    },
    {
        viewKey: 'timeline.mstx', module: 'timeline', title: 'MSTX 标注与范围',
        kind: 'raw_row', verification: 'real_db', variants: mstx,
        links: ['timeline.flow'],
        limits: ['domain、事件类型和两端线程参与语义；message 是字符串 ID，跨线程区间不要简化为单 tid。'],
    },
    {
        viewKey: 'timeline.hostRuntime', module: 'timeline', title: 'OSRT 与 Python GC 切片',
        kind: 'raw_row', verification: 'cpp_source', variants: host,
        links: ['timeline.python', 'timeline.lane'],
        limits: ['OSRT_API.name 连接 STRING_IDS.id；GC 改查 GC_RECORD 的 rowid、globalTid、startNs、endNs。两表独立可选。'],
    },
    {
        viewKey: 'timeline.deviceTask', module: 'timeline', title: 'CCU / DPU 任务',
        kind: 'raw_row', verification: 'cpp_source', variants: devices,
        links: ['timeline.lane', 'timeline.hcclTask'],
        limits: ['CCU.name 解码；DPU 改查 DPU_TASK(globalTid,dpuDeviceId,opName,startNs,endNs)，按组合泳道查，不能套 TASK.rowid。'],
    },
    {
        viewKey: 'timeline.hccl', module: 'timeline', title: 'HCCL 通信组与算子切片',
        kind: 'raw_row', verification: 'real_db', variants: hccl,
        links: ['timeline.hcclTask'],
        limits: ['groupName 经 STRING_IDS 查组；deviceId、waitNs 非必有，不能直接按设备拼 WHERE。算子与展开任务是不同粒度。'],
    },
    {
        viewKey: 'timeline.hcclTask', module: 'timeline', title: 'HCCL 平面、流与通信任务',
        kind: 'raw_row', verification: 'real_db', variants: hcclTask,
        links: ['timeline.hccl'],
        limits: ['按 globalTaskId 关联，重复时 TASK 按 startNs,rowid 与明细 timestampNs,rowid 依序配对并校验闭区间；无 timestampNs 或未配上时页面可能回退首行。可选 bandwidth 除 1e9 转 GB/s。'],
    },
    {
        viewKey: 'timeline.step', module: 'timeline', title: 'Step 区间与迭代定位',
        kind: 'raw_row', verification: 'real_db', variants: steps,
        links: ['timeline.metadata'],
        limits: ['TEXT 按实际 step 标记筛选 slice；原生只取本卡真实区间。集群 step 名和编号不一定等于物理 id。'],
    },
    {
        viewKey: 'timeline.metadata', module: 'timeline', title: '卡、会话时间与元数据',
        kind: 'raw_row', verification: 'real_db', variants: meta,
        links: ['timeline.step'],
        limits: [mixedOffsetsHint, 'RANK_DEVICE_MAP(rankId,deviceId) 与 SESSION_TIME_INFO(startTimeNs,endTimeNs) 另查，baseTimeNs 可缺。不要把 rank、device 或相对起点互换。'],
    },
    {
        viewKey: 'timeline.sliceList', module: 'timeline', title: '底栏选区切片列表与同名统计',
        kind: 'aggregate', verification: 'real_db', variants: summary,
        links: ['timeline.slice', 'timeline.lane'],
        limits: ['按选中泳道、层级和时间范围过滤，必要时按交集裁剪时长。叠加时长非墙钟时间，同名不可跨层误并。'],
    },
    {
        viewKey: 'timeline.events', module: 'timeline', title: 'Events 事件列表与详情',
        kind: 'raw_row', verification: 'real_db', variants: slices,
        links: ['timeline.slice', 'timeline.systemView.trace'],
        limits: ['按目标、metaType、线程、时间窗和事件名缩小；主机事件切换对应 API 表，不以展示顺序作 id。'],
    },
    {
        viewKey: 'timeline.systemView.summary', module: 'timeline', title: 'System View 分层汇总',
        kind: 'aggregate', verification: 'real_db', variants: summary,
        links: ['timeline.systemView.trace', 'timeline.python', 'timeline.cann', 'timeline.hccl', 'timeline.systemView.overlap'],
        limits: ['示例为 Ascend Hardware。按 layer 换 Python、CANN、HCCL 源再按解码名聚合，保留筛选、调用数与时长口径。嵌套行总时长不是 self time。'],
    },
    {
        viewKey: 'timeline.systemView.trace', module: 'timeline', title: 'System View 分层明细',
        kind: 'raw_row', verification: 'real_db', variants: { native_db: task, materialized_db: slice },
        links: ['timeline.slice', 'timeline.python', 'timeline.cann', 'timeline.hccl', 'timeline.systemView.summary'],
        limits: ['按选择的层和父分组找明细；Python、CANN、HCCL 分别使用链接表。恢复时间偏移后定位，不能仅按名称。'],
    },
    {
        viewKey: 'timeline.systemView.overlap', module: 'timeline', title: 'Overlap Analysis 切片、汇总与明细',
        kind: 'derived', verification: 'real_db', variants: overlap,
        links: ['timeline.freeAttribution', 'timeline.overallMetrics'],
        limits: [
            'type 0=Computing，1=Communication，2=Communication(Not Overlapped)，3=Free。各类型可能重叠，不直接求和。',
            '同 rank 多 DB 的 RankOverlapStore 内存合并结果不是代表库内容，应标 merged。',
        ],
    },
    {
        viewKey: 'timeline.freeAttribution', module: 'timeline', title: 'Free 归因汇总与明细',
        kind: 'derived', verification: 'real_db', variants: free,
        links: ['timeline.systemView.overlap', 'timeline.flow', 'timeline.python'],
        limits: [
            '提示仅查候选。Free 末端须紧接同设备计算或通信，按起点→任务连接→CONNECTION_IDS→Python API，TEXT 反查 flow；保留并列、无解与范围状态。',
            'COMMUNICATION_OP.deviceId 缺失、连接复用、RankOverlapStore 内存合并或未证同源时禁止代表库精确归因。仅单 live 同事务核验可确认。',
        ],
    },
    {
        viewKey: 'timeline.overallMetrics', module: 'timeline', title: 'Overall Metrics 树与明细',
        kind: 'derived', verification: 'real_db', variants: overlap,
        links: ['timeline.systemView.summary', 'timeline.kernelDetails', 'timeline.hccl', 'timeline.memcpyOverall', 'timeline.freeAttribution'],
        limits: ['示例只查 Overlap 区间；计算和通信明细分别查 kernelDetails 和 hccl。限定父子路径、卡集合与时钟，重叠区间求并后再比较。页面树与百分比不是独立物理行。'],
    },
    {
        viewKey: 'timeline.memcpyOverall', module: 'timeline', title: 'Memcpy 指标与明细',
        kind: 'derived', verification: 'real_db', variants: memcpy,
        links: ['timeline.overallMetrics', 'timeline.slice'],
        limits: ['按操作方向、流与区间拆分；TEXT 名称匹配只找候选，还需核对 args 和线程。吞吐量要匹配有效时长，零时长不作分母。'],
    },
    {
        viewKey: 'timeline.kernelSummary', module: 'timeline', title: 'Kernel 类型与核统计',
        kind: 'aggregate', verification: 'real_db', variants: kernel,
        links: ['timeline.kernelDetails'],
        limits: ['示例用于找时间窗内任务；实际按 operator.type 的 opType 与核类型分组，不按名称代替。TEXT 统计查 kernel_detail。'],
    },
    {
        viewKey: 'timeline.kernelDetails', module: 'timeline', title: 'Kernel Details 表与展开行',
        kind: 'raw_row', verification: 'real_db', variants: kernel,
        links: ['timeline.slice', 'timeline.hccl'],
        limits: ['按设备和任务定位；TEXT 区间条件 start_time+duration*1000>=起点 且 start_time<=终点。示例为计算任务，非 computingOnly 时另核对 HCCL 分支。'],
    },
    {
        viewKey: 'timeline.kernelE2E', module: 'timeline', title: 'Kernel E2E 路径、时间表与关联切片',
        kind: 'derived', verification: 'real_db', variants: flow,
        links: ['timeline.flow', 'timeline.python', 'timeline.cann', 'timeline.kernelDetails'],
        limits: ['按路径类型、角色和端点重建 Python→CANN→TASK 或 TEXT slice/flow，保留分支、并行和缺段；不能用各段耗时之和代替端到端跨度。'],
    },
    {
        viewKey: 'timeline.kernelMfu', module: 'timeline', title: 'Kernel MFU 集群表',
        kind: 'raw_row', verification: 'cpp_source', variants: mfu,
        links: ['timeline.kernelDetails'],
        limits: ['查当前 clusterPath 对应集群库的可选表；核对带括号列名及输入形状。表缺失表示不可用，不从时长猜 MFU。'],
    },
    {
        viewKey: 'timeline.ftraceTaskSummary', module: 'timeline', title: 'Ftrace Task Summary 与中断',
        kind: 'aggregate', verification: 'real_db', variants: ftrace,
        links: ['timeline.lane', 'timeline.events'],
        limits: ['msprof_ftrace 派生缓存；按 cpu_id、pid、comm 关联 trace_irq_detail 的 irq_type、irq_name、count、time_ns。全局汇总不可硬套选择窗口。'],
    },
    {
        viewKey: 'timeline.ieTables', module: 'timeline', title: 'IE 底栏动态数据表',
        kind: 'raw_row', verification: 'cpp_source', variants: ie,
        links: [],
        limits: ['按实际 rank→dbPath 和视图定义查列，保留表格筛选与跳转行，不默认使用时间线窗口。'],
    },
    {
        viewKey: 'timeline.expertSummary', module: 'timeline', title: 'Advisor 专家建议与关联调用',
        kind: 'derived', verification: 'cpp_source', variants: { native_db: task, materialized_db: slice },
        links: ['timeline.python', 'timeline.cann'],
        limits: ['AffinityAPI、AffinityOptimizer、AICPUOperators、ACLNNOperators、OperatorsFusion、OperatorsDispatch 以建议行和类型为准；仅回溯相关 API 或任务，不从单条耗时重建建议。'],
    },
];

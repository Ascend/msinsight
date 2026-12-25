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

#ifndef PROFILER_SERVER_JSON_TRACE_DATABASE_H
#define PROFILER_SERVER_JSON_TRACE_DATABASE_H

#include <unordered_map>
#include "ClusterDef.h"
#include "VirtualTraceDatabase.h"
#include "NativeImportStatementCache.h"
#include <functional>
#include "SearchSliceCacheManager.h"
#include "SliceAnalyzer.h"
#include "FlowAnalyzer.h"
#include "TextSqlConstant.h"
#include "TimelineProtocolRequest.h"
#include "GlobalDefs.h"

namespace Dic::Module::Timeline {
/*
 * 解析原始的traceView.json文件以及其他csv文件情况下的数据库处理类
 */
class TextTraceDatabase : public VirtualTraceDatabase {
  public:
    explicit TextTraceDatabase(std::recursive_mutex &sqlMutex);
    ~TextTraceDatabase() override;

    bool OpenDb(const std::string &dbPath, bool clearAllTable) override;

    bool CreateTable();
    bool CreateIndex(bool allowMissingFlow = false);
    // 首次导入建索引期间临时调整缓存，结束后恢复，保留索引顺序和事务边界。
    bool CreateNativeImportIndexes();
    bool DeleteEmptyThread();
    bool DeleteEmptyFlow();
    bool DropTable();
    bool EnsureSliceGroupIdColumn();
    bool HasCompatibleTextSchema();
    bool InitStmt();
    void ReleaseStmt();
    bool InsertSlice(const Trace::Slice &event);
    bool AddSimulationThreadCache(Trace::ThreadEvent &&event);
    bool AddSimulationProcessCache(Trace::ProcessEvent &&event);
    bool InsertSimulationThreadList();
    bool InsertSimulationProcessList();
    bool UpdateProcessName(const Trace::MetaData &event);
    bool UpdateProcessLabel(const Trace::MetaData &event);
    bool UpdateProcessSortIndex(const Trace::MetaData &event);
    bool UpdateThreadName(const Trace::MetaData &event);
    bool UpdateThreadSortIndex(const Trace::MetaData &event);
    bool InsertFlow(const Trace::Flow &event);
    bool InsertCounter(const Trace::Counter &event);
    bool InsertSliceList(const std::vector<Trace::Slice> &eventList);
    bool InsertNativeSlices(const std::vector<std::reference_wrapper<const Trace::Slice>> &events);
    virtual bool ReplaceAllSlices(const std::vector<SliceDto> &slices);
    virtual bool InsertFlowList(const std::vector<Trace::Flow> &eventList);
    bool InsertCounterList(const std::vector<Trace::Counter> &eventList);
    bool CommitData();
    // 事务回滚后清除暂存的元数据，防止析构时再次写入。
    void DiscardPendingImportData();
    std::vector<uint64_t> QueryAllTrackIdsByPid(std::string pid);
    std::vector<std::pair<std::string, std::string>> QueryTableDataNameList();

    // search
    bool QueryThreadTracesSummary(const Protocol::UnitThreadTracesSummaryParams &requestParams,
        Protocol::UnitThreadTracesSummaryBody &responseBody, uint64_t minTimestamp) override;

    bool QueryThreads(const Protocol::UnitThreadsParams &requestParams, Protocol::UnitThreadsBody &responseBody,
        uint64_t minTimestamp, const std::vector<uint64_t> &trackIdList) override;
    std::map<std::string, std::string> QueryAllModelIdOfAscendHardwareThreads() override;
    bool QueryUnitsMetadata(
        const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) override;
    bool QueryExtremumTimestamp(uint64_t &min, uint64_t &max) override;
    bool QueryUnitFlows(const Protocol::UnitFlowsParams &requestParams, Protocol::UnitFlowsBody &responseBody,
        uint64_t minTimestamp, uint64_t trackId) override;
    bool SetCardAlias(
        const Protocol::SetCardAliasParams &requestParams, Protocol::SetCardAliasBody &responseBody) override;
    std::string QueryCardAlias() override;
    uint32_t SearchSliceNameCount(
        const Protocol::SearchCountParams &params, const std::vector<TrackQuery> &trackQuery) override;
    bool SearchSliceName(const Protocol::SearchSliceParams &params, int index, uint64_t minTimestamp,
        Protocol::SearchSliceBody &responseBody, const std::vector<TrackQuery> &trackQuery) override;
    bool QueryHostSlicesByName(
        const std::string &sliceName, const std::string &metaType, std::vector<Protocol::SimpleSlice> &result) override;
    bool QueryDeviceSlicesByName(const std::string &rankId, const std::string &sliceName, const std::string &metaType,
        std::vector<Protocol::SimpleSlice> &result) override;
    bool QueryTextSlicesByName(
        const std::string &sliceName, const std::string &metaType, std::vector<Protocol::SimpleSlice> &result) override;
    bool QueryFlowCategoryList(std::vector<std::string> &categories, const std::string &rankId) override;
    bool QueryUnitCounter(Protocol::UnitCounterParams &params, uint64_t minTimestamp,
        std::vector<Protocol::UnitCounterData> &dataList) override;

    bool QueryComputeStatisticsData(
        const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) override;
    bool QueryCommunicationStatisticsData(
        const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) override;
    bool QueryStepDuration(const std::string &stepId, uint64_t &min, uint64_t &max) override;
    bool QuerySystemViewData(const Protocol::SystemViewParams &requestParams, Protocol::SystemViewBody &responseBody,
        const uint64_t &minTimestamp) override;
    bool QuerySystemViewTraceData(const Protocol::SystemViewParams &requestParams,
        Protocol::SystemViewTraceBody &responseBody, const uint64_t &minTimestamp) override;
    bool QueryExpAnaAICoreFreqData(const Protocol::SystemViewAICoreFreqParams &requestParams,
        Protocol::ExpAnaAICoreFreqBody &responseBody, std::vector<std::pair<uint64_t, uint64_t>> &freqs,
        uint64_t &maxFreq, uint64_t &minFreq) override;
    LayerStatData QueryLayerData(const Protocol::SystemViewParams &requestParams, const std::string &name,
        const uint64_t &minTimestamp, const std::string &timeRangeConditionSql) override;
    std::vector<std::string> QueryCoreType() override;

    bool QueryKernelDetailData(const Protocol::KernelDetailsParams &requestParams,
        Protocol::KernelDetailsBody &responseBody, uint64_t minTimestamp) override;
    uint64_t QueryTotalKernel(const Protocol::KernelDetailsParams &requestParams, uint64_t minTimestamp) override;

    bool QueryKernelDepthAndThread(
        const Protocol::KernelParams &params, Protocol::OneKernelBody &responseBody, uint64_t minTimestamp) override;
    bool QueryCommunicationKernelInfo(
        const std::string &name, const std::string &rankId, Protocol::CommunicationKernelBody &body) override;
    OneKernelData QueryKernelTid(const uint64_t trackId) override;

    bool SearchAllSlicesDetails(const Protocol::SearchAllSliceParams &params, Protocol::SearchAllSlicesBody &body,
        uint64_t minTimestamp, const std::vector<TrackQuery> &trackQueryVec) override;

    // 【新增】加载 SoA 缓存
    bool LoadSliceCache(
        LightSliceCache &cache, const Protocol::SearchAllSliceParams &params, uint64_t minTimestamp) override;

    // 【新增】根据 TargetRow 查询明细数据
    bool FetchSliceDetails(const LightSliceCache &cache, const std::vector<TargetRow> &rows,
        const Protocol::SearchAllSliceParams &params, Protocol::SearchAllSlicesBody &body,
        uint64_t minTimestamp) override;

    bool QueryThreadSameOperatorsDetails(const Protocol::UnitThreadsOperatorsParams &requestParams,
        Protocol::UnitThreadsOperatorsBody &responseBody, uint64_t minTimestamp,
        const std::vector<uint64_t> &trackIdList) override;

    std::map<uint64_t, std::pair<std::string, std::string>> QueryAllThreadMap();
    uint64_t SameOperatorsCount(const std::string &name, const std::vector<uint64_t> &trackIdList, uint64_t &startTime,
        uint64_t &endTime, bool isPythonStack = false);
    void ExecuteQueryThreadSameOperatorsDetails(const std::unique_ptr<SqliteResultSet> &resultSet,
        uint64_t minTimestamp, const Protocol::UnitThreadsOperatorsParams &requestParams,
        Protocol::UnitThreadsOperatorsBody &responseBody);
    bool QueryAffinityOptimizer(const Protocol::KernelDetailsParams &params, const std::string &optimizers,
        std::vector<Protocol::ThreadTraces> &data, uint64_t minTimestamp) override;

    bool QueryAICpuOpCanBeOptimized(const Protocol::KernelDetailsParams &params,
        const std::vector<std::string> &replace, const std::map<std::string, Timeline::AICpuCheckDataType> &dataType,
        std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp) override;
    bool QueryAclnnOpCountExceedThreshold(const Protocol::KernelDetailsParams &params, uint64_t threshold,
        std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp) override;
    bool QueryAffinityAPIData(const Protocol::KernelDetailsParams &params, const std::set<std::string> &pattern,
        uint64_t minTimestamp, std::map<uint64_t, std::vector<Protocol::FlowLocation>> &data,
        std::map<uint64_t, std::vector<uint32_t>> &indexes) override;
    bool QueryFusibleOpData(const Protocol::KernelDetailsParams &params,
        const std::vector<Timeline::FuseableOpRule> &rule, Protocol::OperatorFusionResBody &resBody,
        uint64_t minTimestamp) override;
    bool QueryOperatorDispatchData(const Protocol::KernelDetailsParams &params,
        std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp, uint64_t threshold) override;
    bool UpdateParseStatus(const std::string &status);
    bool HasFinishedParseLastTime(const std::string &statuInfo);
    // 仅限单写线程，事务由调用方管理。
    bool RunWithNativeImportStatementCache(const std::function<bool()> &work,
        NativeStatementCacheStatistics &statistics, size_t budget = NativeImportStatementCache::DEFAULT_BUDGET);
    void ClearNativeImportStatementCache();

    bool QueryEventsViewData(
        const Protocol::EventsViewParams &params, Protocol::EventsViewBody &body, uint64_t minTimestamp) override;
    std::string QueryHostInfo() override;
    bool QueryFwdBwdDataByFlow(const std::string &rankId, uint64_t offset, const Protocol::ExtremumTimestamp &range,
        std::vector<Protocol::ThreadTraces> &fwdBwdData) override;
    bool QueryP2PCommunicationOpData(const std::string &rankId, uint64_t offset,
        const Protocol::ExtremumTimestamp &range, std::vector<Protocol::ThreadTraces> &p2pOpData) override;
    bool QueryByteAlignmentAnalyzerData(std::vector<CommunicationLargeOperatorInfo> &data) override;
    bool QueryByteAlignmentAnalyzerRawData(std::vector<std::pair<std::string, std::string>> &rawData);

    std::vector<Process> QueryAllProcess();
    static void ProcessByteAlignmentAnalyzerDataForText(
        std::vector<CommunicationLargeOperatorInfo> &result, std::vector<std::pair<std::string, std::string>> rawData);

    virtual bool QuerySliceDtoList(std::vector<SliceDto> &sliceDtoList);

    // 结构化新表（trace_task_summary / trace_irq_detail）建表与插入
    bool CreateTraceTaskSummaryTable();
    bool CreateTraceIrqDetailTable();
    bool InsertTraceTaskSummary(const TraceTaskSummaryData &data);
    bool InsertTraceIrqDetail(const TraceIrqDetailData &data);
    bool CommitTraceStatisticsChecked();
    bool UpdateTraceTaskSummaryCsCount(
        const std::string &comm, uint64_t pid, int32_t cpuId, uint64_t csCount, uint64_t csInvoluntaryCount);

    // 面向 Handler 的查询方法（支持排序、筛选、分页）
    std::vector<TraceTaskSummaryData> QueryTraceTaskSummary(
        const SystemViewFtraceStatParams &params, uint64_t offset, uint64_t limit, uint64_t &totalCount);

    // IRQ 详情查询（支持分页）
    TraceIrqDetailResult QueryTraceIrqDetail(
        uint64_t offset, uint64_t limit, const std::string &orderBy = "", bool desc = true);

    // IRQ 聚合方法（Parse 阶段调用，将 trace_irq_detail 聚合后 UPDATE 到 trace_task_summary）
    bool AggregateIrqToTaskSummary();

  private:
    static constexpr const char *CPU_METRICS_PROCESS_ID = "__cpu_metrics__";
    static constexpr const char *CPU_METRICS_PROCESS_NAME = "CPU Metrics";
    static constexpr const char *CPU_METRICS_META_TYPE = "CPU_METRICS";
    static constexpr const char *NPU_METRICS_PROCESS_ID = "__npu_metrics__";
    static constexpr const char *NPU_METRICS_PROCESS_NAME = "NPU Metrics";
    static constexpr const char *NPU_METRICS_META_TYPE = "NPU_METRICS";
    const std::string sliceTable = "slice";
    const std::string threadTable = "thread";
    const std::string processTable = "process";
    const std::string flowTable = "flow";
    const std::string counterTable = "counter";
    const std::string timelineParseStatus = "Timeline files parsing status";
    const uint32_t tolerance = 500; // 匹配算子时的范围为±500
    const std::string cardAliasName = "RANK_LABEL";
    bool initStmt = false;
    NativeImportStatementCache *nativeImportStatements = nullptr; // 借用调用方栈对象
    std::unique_ptr<SqlitePreparedStatement> insertSliceStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateProcessNameStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateProcessLabelStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateProcessSortIndexStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateThreadNameStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateThreadSortIndexStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> insertFlowStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> insertCounterStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> simulationInsertThreadNameStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> simulationInsertProcessNameStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> insertTraceTaskSummaryStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> insertTraceIrqDetailStmt = nullptr;
    std::unique_ptr<SqlitePreparedStatement> updateTraceTaskSummaryCsStmt = nullptr;

    std::vector<Trace::Slice> sliceCache;
    std::list<Protocol::SimpleSlice> sliceDepthHelper;
    std::vector<Trace::Flow> flowCache;
    std::vector<Trace::Counter> counterCache;
    std::set<Trace::ThreadEvent> simulationThreadInfoCache;
    std::set<Trace::ProcessEvent> simulationProcessInfoCache;
    std::vector<TraceTaskSummaryData> traceTaskSummaryCache;
    std::vector<TraceIrqDetailData> traceIrqDetailCache;
    std::unique_ptr<SliceAnalyzer> sliceAnalyzerPtr = nullptr;
    std::unique_ptr<FlowAnalyzer> flowAnalyzerPtr = nullptr;

    bool SetConfig() override;
    bool InitSliceFlowCounterStmt();
    bool InitProcessThreadStmt();
    std::unique_ptr<SqlitePreparedStatement> GetSliceStmt(uint64_t paramLen, bool emptyLabels = false);
    template <class T> bool InsertSliceRows(const std::vector<T> &eventList);
    template <class T> bool InsertSliceRange(const T *events, size_t count);
    bool InsertFlowRange(const Trace::Flow *events, size_t count);
    std::unique_ptr<SqlitePreparedStatement> GetFlowStmt(uint64_t paramLen);
    std::unique_ptr<SqlitePreparedStatement> GetCounterStmt(uint64_t paramLen);
    std::vector<std::string> GetCounterDataType(const std::string &args);
    std::unique_ptr<SqlitePreparedStatement> GetTraceTaskSummaryStmt(uint64_t paramLen);
    std::unique_ptr<SqlitePreparedStatement> GetTraceIrqDetailStmt(uint64_t paramLen);
    bool InsertTraceTaskSummaryList(const std::vector<TraceTaskSummaryData> &dataList);
    bool InsertTraceIrqDetailList(const std::vector<TraceIrqDetailData> &dataList);
    std::vector<Protocol::SimpleSlice> QuerySimpleSliceByFlagAndTrackId(const std::string &flagId, uint64_t trackId);

    std::vector<FlowDetailDto> QuerySingleFlowDetail(const std::string &flowId);

    bool QuerySliceDtoById(const std::string &sliceId, SliceDto &sliceDto);

    void QuerySimulationUintFlows(
        const Protocol::UnitFlowsParams &requestParams, Protocol::UnitFlowsBody &responseBody, uint64_t minTimestamp);

    std::map<std::string, std::vector<Thread>> QueryAllThreadInfo();

    std::map<std::pair<std::string, std::string>, std::string> QueryAllCounterInfo();

    void AddThreadTrack(const std::string &fileId, std::map<std::pair<std::string, std::string>, std::string> &counters,
        std::unique_ptr<Protocol::UnitTrack> &process, const Thread &tThread);
    static bool IsMetricsUnit(const std::string &processId, const std::string &metaType);
    static std::unique_ptr<Protocol::UnitTrack> GenerateMetricsUnitTrack(const std::string &fileId,
        const std::string &processId, const std::string &processName, const std::string &metaType);
    static std::unique_ptr<Protocol::UnitTrack> GenerateCpuMetricsUnitTrack(const std::string &fileId);
    static std::unique_ptr<Protocol::UnitTrack> GenerateNpuMetricsUnitTrack(const std::string &fileId);
    static bool IsCpuCounterUnit(const Protocol::UnitTrack &counterUnit, const Protocol::UnitTrack &parentUnit);
    static void AppendCounterGroup(Protocol::UnitTrack &metricsUnit, const Protocol::UnitTrack &parentUnit,
        std::vector<std::unique_ptr<Protocol::UnitTrack>> &counterChildren);
    static bool ExtractCounterMetadata(std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData,
        Protocol::UnitTrack &cpuMetrics, Protocol::UnitTrack &npuMetrics);
    static void GroupCounterMetadata(
        const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData);

    bool SearchSliceNameWithOutLock(const Protocol::SearchSliceParams &params, int index, uint64_t minTimestamp,
        Protocol::SearchSliceBody &responseBody);

    uint32_t SearchSliceNameCount(const Protocol::SearchCountParams &params);

    bool SearchAllSlicesDetails(
        const Protocol::SearchAllSliceParams &params, Protocol::SearchAllSlicesBody &body, uint64_t minTimestamp);

    std::string GetSearchAllSliceWithLockRangeSql(
        const Protocol::SearchAllSliceParams &params, const std::vector<TrackQuery> &trackQueryVec) const;

    void GetSearchAllSliceData(const Protocol::SearchAllSliceParams &params, Protocol::SearchAllSlicesBody &body,
        uint64_t minTimestamp, std::unique_ptr<SqliteResultSet> &resultSet) const;

    static void AssembleUnitFlowsBody(Protocol::UnitFlowsBody &responseBody, uint64_t minTimestamp,
        std::unordered_map<std::string, std::vector<FlowPoint>> &flowPointMap);
};
} // end of namespace Timeline
// end of namespace Module
// end of namespace Dic

#endif // PROFILER_SERVER_JSON_TRACE_DATABASE_H

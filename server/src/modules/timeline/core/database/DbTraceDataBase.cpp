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
#include "DbTraceDataBase.h"
#include "TrackInfoManager.h"
#include "pch.h"
#include "TraceTime.h"
#include "AICoreFreqRange.h"
#include "TableDefs.h"
#include "TraceDatabaseHelper.h"
#include "TraceDatabaseSqlConst.h"
#include "CommonDefs.h"
#include "DataBaseManager.h"
#include "CollectionTimeService.h"
#include "MetaDataParser.h"
#include "MetaDataCacheManager.h"
#include "CounterEventHelper.h"
#include "RepositoryFactory.h"
#include "ImportArtifactStore.h"
#include "OperatorDepthPersistenceService.h"

// clang-format off
namespace Dic::Module::FullDb {
using namespace Server;

DbTraceDataBase::DbTraceDataBase(std::recursive_mutex &sqlMutex) : VirtualTraceDatabase(sqlMutex) {
    if (sliceAnalyzerPtr == nullptr) {
        sliceAnalyzerPtr = std::make_unique<SliceAnalyzer>();
    }
    if (flowAnalyzerPtr == nullptr) {
        flowAnalyzerPtr = std::make_unique<FlowAnalyzer>();
    }
}

DbTraceDataBase::~DbTraceDataBase() {
    updateMstxDepthStmt = nullptr;
    updateCANNApiDepthStmt = nullptr;
    insertOverlapStmt = nullptr;
    updateApiDepthStmt = nullptr;
    updateTaskDepthStmt = nullptr;
    sliceAnalyzerPtr = nullptr;
    flowAnalyzerPtr = nullptr;
    try {
        Timeline::DbSidecar::BeforeClose(*this);
    } catch (const std::exception &) {
        ServerLog::Warn("Cannot finalize the optional Timeline cache.");
    }
}

bool DbTraceDataBase::IsThreadingAnalysisDatabase() {
    return GetThreadingAnalysisTables().IsValid();
}

DbTraceDataBase::ThreadingAnalysisTables DbTraceDataBase::GetThreadingAnalysisTables() {
    constexpr const char *hostProcessTable = "HOST_CORE_PROCESS";
    constexpr const char *hostThreadTable = "HOST_CORE_THREAD";
    constexpr const char *hostMetricTable = "HOST_CORE_METRIC";
    constexpr const char *hostMetricDescTable = "HOST_CORE_METIRC_DESC";
    constexpr const char *hostMetricDescTableStandardSpelling = "HOST_CORE_METRIC_DESC";
    std::vector<std::string> tableNames;
    if (!GetTableList(tableNames)) {
        return {};
    }
    const auto hasTable = [&tableNames](const char *name) {
        return std::find(tableNames.begin(), tableNames.end(), name) != tableNames.end();
    };
    if (hasTable(hostProcessTable) && hasTable(hostThreadTable) && hasTable(hostMetricTable)) {
        if (hasTable(hostMetricDescTable)) {
            return {hostProcessTable, hostThreadTable, hostMetricDescTable, hostMetricTable};
        }
        if (hasTable(hostMetricDescTableStandardSpelling)) {
            return {hostProcessTable, hostThreadTable, hostMetricDescTableStandardSpelling, hostMetricTable};
        }
    }
    return {};
}

bool DbTraceDataBase::HasStandardTimelineData() {
    return CheckTableExist(TABLE_TASK) || CheckTableExist(TABLE_CANN_API) || CheckTableExist(TABLE_API) ||
        CheckTableExist(TABLE_COMMUNICATION_OP) || CheckTableExist(TABLE_DPU_TASK);
}

bool DbTraceDataBase::QueryThreads(const Protocol::UnitThreadsParams &requestParams,
    Protocol::UnitThreadsBody &responseBody, uint64_t minTimestamp, const std::vector<uint64_t> &trackIdList) {
    uint64_t startTime = requestParams.startTime + minTimestamp;
    uint64_t endTime = requestParams.endTime + minTimestamp;
    // 遍历metadataList,这里不用union all,方便后续返回中拼接pid和tid等信息用于前端过滤
    std::vector<SimpleSlice> simpleSliceVec;
    std::map<std::string, uint64_t> selfTimeKeyValue;
    for (auto &&metadata : requestParams.metadataList) {
        std::vector<Protocol::SimpleSlice> completeSlice =
            QueryThreadByPid(metadata, startTime, endTime, requestParams.rankId, selfTimeKeyValue);
        simpleSliceVec.insert(simpleSliceVec.end(), completeSlice.begin(), completeSlice.end());
    }
    // process data
    if (simpleSliceVec.empty()) {
        responseBody.emptyFlag = true;
        return true;
    }

    std::vector<Protocol::SimpleSlice> nRows =
        TraceDatabaseHelper::ThreadsInfoFilter(requestParams, simpleSliceVec, startTime, endTime);
    TraceDatabaseHelper::ReduceThread(nRows, selfTimeKeyValue, responseBody);
    return true;
}

std::map<std::string, std::string> DbTraceDataBase::QueryAllModelIdOfAscendHardwareThreads() {
    std::map<std::string, std::string> res;
    // Device侧的非MSTX事件和MSTX事件分开显示，其中MSTX事件会分domainId展示，且摆放在非MSTX事件的上方
    // 非MSTX事件的threadId是其Stream编号，MSTX事件的threadId是{Stream编号}_{domain编号}
    // 非MSTX事件查询时必须使用connectionId NOT IN显式排除MSTX事件，否则会将MSTX事件同时查询
    // 因为TASK表没有字段表征该事件是否为MSTX事件，所以需要和MSTX_EVENTS表连接，和MSTX_EVENTS表中具有相同connectionId的事件才是Device侧的MSTX事件
    // 因为DbTraceDataBase在执行OpenDb()方法时当MSTX_EVENTS表不存在时，会创建临时表MSTX_EVENTS，所以可以默认MSTX_EVENTS表在操作数据库时存在
    const std::string sql = "select main.streamId as tid, main.modelId as modelId from " + TABLE_TASK +
        " main "
        " where main.connectionId not in (select connectionId from " +
        TABLE_MSTX_EVENTS +
        ")"
        " group by main.streamId;";
    std::unique_lock<std::recursive_mutex> lock(mutex);
    auto stmt = !isExistMstx && Timeline::ImportArtifactStore::HasTaskLanes(*this, true) ? CreatPreparedStatement(
        "SELECT streamId AS tid, modelId FROM " + Timeline::DbSidecar::Prefix(*this) +
        "INSIGHT_IMPORT_RESULT_TASK_LANES GROUP BY streamId") : nullptr;
    if (!stmt) { stmt = Timeline::ImportArtifactStore::Prepare(*this, "task_model_ids", sql); }
    if (stmt == nullptr) {
        ServerLog::Error("Query all model id of ascend hardware thread failed!.");
        return res;
    }
    const auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error(
            "Query all model id of ascend hardware thread failed to get result set.", stmt->GetErrorMessage());
        return res;
    }
    while (resultSet->Next()) {
        const auto tid = resultSet->GetString("tid");
        const auto modelId = resultSet->GetString("modelId");
        res[tid] = modelId;
    }
    return res;
}

bool DbTraceDataBase::QueryUnitsMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    const bool hasThreadingAnalysis = IsThreadingAnalysisDatabase();
    if (hasThreadingAnalysis && !HasStandardTimelineData()) {
        ProcessPmuCounterMetadata(fileId, metaData);
        return QueryThreadingAnalysisMetadata(fileId, metaData);
    }
    QueryHostMetadata(fileId, metaData);
    bool existOverlapAnalysis = false;
    if (CheckTableExist(TABLE_TASK)) {
        QueryAscendHardwareOperatorMetadata(fileId, metaData);
        existOverlapAnalysis = true;
    }
    // 通信大算子支持独立展示，不依赖COMMUNICATION_TASK_INFO表和TASK表
    if (CheckTableExist(TABLE_COMMUNICATION_OP)) {
        QueryHCCLOperatorMetadata(fileId, metaData);
        existOverlapAnalysis = true;
    }
    // 上游直接提供 OVERLAP_ANALYSIS 表时（无 TASK/COMMUNICATION_OP），也需要展示覆盖分析元数据
    if (CheckTableExist(TABLE_OVERLAP_ANALYSIS)) {
        existOverlapAnalysis = true;
    }
    if (CheckTableExist(TABLE_CCU)) {
        QueryCcuOperatorMetadata(fileId, metaData);
    }
    if (CheckTableExist(TABLE_DPU_TASK)) {
        QueryDpuOperatorMetadata(fileId, metaData);
    }
    // 只要TASK表或者COMMUNICATION_OP表存在，展示覆盖分析，TASK表反映计算信息，COMMUNICATION_OP表反映通信信息
    if (existOverlapAnalysis) {
        GenerateOverlapAnalysisMetadata(fileId, metaData);
    }
    ProcessHostCounterEventsMetadata(fileId, metaData);
    ProcessPmuCounterMetadata(fileId, metaData);
    QueryCounterMetadata(fileId, metaData);
    return hasThreadingAnalysis ? QueryThreadingAnalysisMetadata(fileId, metaData) : false;
}

DbTraceDataBase::ThreadingBucketWidths DbTraceDataBase::QueryThreadingAnalysisBucketWidths(
    uint64_t minTimestamp, const std::string &pid, const std::string &threadId) {
    const auto tables = GetThreadingAnalysisTables();
    if (!tables.IsValid()) {
        return {};
    }
    const std::string sql =
        "SELECT p.pid AS processId, t.tid AS threadId, MIN(m.ts) AS ts, SUM(m.value) AS duration, "
        "COUNT(DISTINCT LOWER(d.name)) = 4 AND COUNT(*) = COUNT(m.value) "
        "AND MIN(m.value) >= 0 AND SUM(m.value) > 0 AS complete "
        "FROM " + tables.metric + " m JOIN " + tables.thread + " t ON t.id = m.tid_id "
        "JOIN " + tables.metricDesc + " d ON d.id = m.desc_id "
        "JOIN " + tables.process + " p ON p.id = t.process_id "
        "WHERE (? = '' OR p.pid = CAST(? AS INTEGER)) AND (? = '' OR t.tid = CAST(? AS INTEGER)) "
        "AND LOWER(d.name) IN ('active time', 'wait time', 'preemption time', 'unknown time') "
        "GROUP BY p.pid, t.tid, CAST((m.ts - ?) / ? AS INTEGER) ORDER BY p.pid, t.tid, MIN(m.ts)";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        return {};
    }
    auto resultSet = stmt->ExecuteQuery(pid, pid, threadId, threadId, minTimestamp, THREADING_TIMESTAMP_TOLERANCE_NS);
    if (resultSet == nullptr) {
        return {};
    }
    struct SamplingInfo {
        std::vector<uint64_t> durations;
        uint64_t previous = 0;
        uint64_t minGap = UINT64_MAX;
        bool hasPrevious = false;
    };
    std::map<std::pair<std::string, std::string>, SamplingInfo> sampling;
    while (resultSet->Next()) {
        auto &info = sampling[{resultSet->GetString("processId"), resultSet->GetString("threadId")}];
        const uint64_t ts = resultSet->GetUint64("ts");
        if (info.hasPrevious && ts > info.previous) {
            info.minGap = std::min(info.minGap, ts - info.previous);
        }
        info.previous = ts;
        info.hasPrevious = true;
        const double duration = resultSet->GetDouble("duration");
        if (resultSet->GetUint64("complete") > 0 && duration >= 1 && duration < static_cast<double>(INT64_MAX)) {
            info.durations.push_back(static_cast<uint64_t>(duration));
        }
    }
    ThreadingBucketWidths widths;
    for (auto &[identity, info] : sampling) {
        if (info.durations.empty()) {
            continue;
        }
        // Use normalized same-thread intervals; a missing sample must not enlarge the bucket across a gap.
        auto median = info.durations.begin() + info.durations.size() / 2;
        std::nth_element(info.durations.begin(), median, info.durations.end());
        widths[identity] = std::min(info.minGap, *median);
    }
    return widths;
}

bool DbTraceDataBase::HasThreadingAnalysisLlcMetrics() {
    const auto tables = GetThreadingAnalysisTables();
    if (!tables.IsValid()) {
        return false;
    }
    const std::string sql =
        "SELECT 1 FROM " + tables.metricDesc + " d "
        "WHERE REPLACE(LOWER(TRIM(d.name)), '_', ' ') IN "
        "('llc hit', 'llc hits', 'llc cache hit', 'llc cache hits', "
        "'llc miss', 'llc misses', 'llc cache miss', 'llc cache misses') LIMIT 1";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    return resultSet != nullptr && resultSet->Next();
}

uint64_t DbTraceDataBase::QueryThreadingAnalysisLlcBucketWidth() {
    const auto tables = GetThreadingAnalysisTables();
    if (!tables.IsValid()) {
        return 0;
    }
    const std::string metricFilter =
        "REPLACE(LOWER(TRIM(d.name)), '_', ' ') IN "
        "('llc hit', 'llc hits', 'llc cache hit', 'llc cache hits', "
        "'llc miss', 'llc misses', 'llc cache miss', 'llc cache misses')";
    const std::string sql =
        "WITH llc_samples AS ("
        " SELECT DISTINCT m.tid_id, m.ts FROM " + tables.metric + " m "
        " JOIN " + tables.metricDesc + " d ON d.id = m.desc_id WHERE " + metricFilter +
        "), llc_gaps AS ("
        " SELECT ts - LAG(ts) OVER (PARTITION BY tid_id ORDER BY ts) AS gap FROM llc_samples"
        ") SELECT MIN(gap) AS bucketWidth FROM llc_gaps WHERE gap > 0";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        return 0;
    }
    auto resultSet = stmt->ExecuteQuery();
    return resultSet != nullptr && resultSet->Next() ? resultSet->GetUint64("bucketWidth") : 0;
}

bool DbTraceDataBase::QueryThreadingAnalysisMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    const auto tables = GetThreadingAnalysisTables();
    if (!tables.IsValid()) {
        return false;
    }
    const auto stateWidths = QueryThreadingAnalysisBucketWidths(TraceTime::Instance().GetStartTime());
    const bool hasLlcMetrics = HasThreadingAnalysisLlcMetrics();
    const uint64_t llcBucketWidthNs = hasLlcMetrics ? QueryThreadingAnalysisLlcBucketWidth() : 0;
    const bool hasGlobalTid = CheckColumnExist(tables.thread, "global_tid");
    const bool hasCamelCaseGlobalTid = !hasGlobalTid && CheckColumnExist(tables.thread, "globalTid");
    const std::string hostGlobalTidColumn = hasGlobalTid ? "CAST(t.global_tid AS TEXT)" :
        (hasCamelCaseGlobalTid ? "CAST(t.globalTid AS TEXT)" : "''");
    const std::string sql =
        "SELECT p.id AS processRowId, p.pid AS processId, p.name AS processName, "
        "t.tid AS threadId, t.name AS threadName, " + hostGlobalTidColumn + " AS hostGlobalTid, "
        "EXISTS(SELECT 1 FROM " + tables.metric + " lm JOIN " + tables.metricDesc + " ld ON ld.id = lm.desc_id "
        "WHERE lm.tid_id = t.id AND REPLACE(LOWER(TRIM(ld.name)), '_', ' ') IN "
        "('llc hit', 'llc hits', 'llc cache hit', 'llc cache hits', "
        "'llc miss', 'llc misses', 'llc cache miss', 'llc cache misses')) AS hasLlc "
        "FROM " + tables.process + " p JOIN " + tables.thread + " t ON t.process_id = p.id ORDER BY p.id, t.id";
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "threading_metadata", sql);
    if (stmt == nullptr) {
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        return false;
    }

    std::map<std::string, Protocol::UnitTrack *> hostThreadsByGlobalTid;
    const std::string hostProcessMetaType = ENUM_TO_STR(PROCESS_TYPE::PROCESS).value_or("");
    if (hasGlobalTid || hasCamelCaseGlobalTid) {
        for (auto &unit : metaData) {
            if (unit == nullptr || unit->metaData.metaType != hostProcessMetaType) {
                continue;
            }
            for (auto &thread : unit->children) {
                if (thread != nullptr && !thread->metaData.threadId.empty()) {
                    hostThreadsByGlobalTid.emplace(thread->metaData.processId, thread.get());
                }
            }
        }
    }

    uint64_t currentProcessRowId = UINT64_MAX;
    std::unique_ptr<Protocol::UnitTrack> process;
    while (resultSet->Next()) {
        const uint64_t processRowId = resultSet->GetUint64("processRowId");
        const std::string processId = resultSet->GetString("processId");
        std::string processName = resultSet->GetString("processName");
        if (processName.empty()) {
            processName = "Process " + processId;
        }
        if (process == nullptr || processRowId != currentProcessRowId) {
            if (process != nullptr && !process->children.empty()) {
                metaData.emplace_back(std::move(process));
            }
            process = GenerateBaseUnitTrack(
                "process", fileId, processId, processName, THREADING_ANALYSIS_META_TYPE);
            currentProcessRowId = processRowId;
        }

        const std::string threadId = resultSet->GetString("threadId");
        std::string threadName = resultSet->GetString("threadName");
        if (threadName.empty()) {
            threadName = "Thread " + threadId;
        }
        auto thread = GenerateBaseUnitTrack(
            "thread", fileId, processId, processName, THREADING_ANALYSIS_META_TYPE);
        thread->metaData.threadId = threadId;
        thread->metaData.threadName = threadName;

        const auto stateWidth = stateWidths.find({processId, threadId});
        const uint64_t bucketWidthNs = stateWidth == stateWidths.end() ? 0 : stateWidth->second;
        if (bucketWidthNs > 0) {
            auto threadState = GenerateBaseUnitTrack(
                "counter", fileId, processId, processName, THREADING_ANALYSIS_META_TYPE);
            threadState->metaData.threadId = threadId;
            threadState->metaData.threadName = "Thread State";
            threadState->metaData.metricGroup = THREADING_STATE_METRIC_GROUP;
            threadState->metaData.bucketWidthNs = bucketWidthNs;
            threadState->metaData.dataType = {"Active", "Sync Wait", "Preemption", "Unknown"};
            thread->children.emplace_back(std::move(threadState));
        }
        if (hasLlcMetrics && resultSet->GetUint64("hasLlc") > 0) {
            auto llcCache = GenerateBaseUnitTrack(
                "counter", fileId, processId, processName, THREADING_ANALYSIS_META_TYPE);
            llcCache->metaData.threadId = threadId;
            llcCache->metaData.threadName = "LLC Cache";
            llcCache->metaData.metricGroup = THREADING_LLC_METRIC_GROUP;
            llcCache->metaData.bucketWidthNs = llcBucketWidthNs == 0 ? bucketWidthNs : llcBucketWidthNs;
            llcCache->metaData.dataType = {"LLC Hits", "LLC Misses"};
            thread->children.emplace_back(std::move(llcCache));
        }
        if (!thread->children.empty()) {
            const std::string hostGlobalTid = resultSet->GetString("hostGlobalTid");
            auto hostThread = hostThreadsByGlobalTid.find(hostGlobalTid);
            if (!hostGlobalTid.empty() && hostThread != hostThreadsByGlobalTid.end()) {
                auto &hostChildren = hostThread->second->children;
                hostChildren.insert(hostChildren.end(),
                    std::make_move_iterator(thread->children.begin()),
                    std::make_move_iterator(thread->children.end()));
            } else {
                process->children.emplace_back(std::move(thread));
            }
        }
    }
    if (process != nullptr && !process->children.empty()) {
        metaData.emplace_back(std::move(process));
    }
    return true;
}

bool DbTraceDataBase::GenerateOverlapAnalysisMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    auto metaType = ENUM_TO_STR(PROCESS_TYPE::OVERLAP_ANALYSIS).value_or("");
    auto overlap_analysis = GenerateBaseUnitTrack("process", fileId, metaType, "Overlap Analysis", metaType);
    std::unique_lock cacheLock(stringsMutex);
    auto &cache = stringsCache[path];
    if (!cache) { cache = std::make_shared<StringCache>(); }
    for (size_t index = 0; index < OVERLAP_TYPES.size(); index++) {
        auto thread = GenerateBaseUnitTrack("thread", fileId, overlap_analysis->metaData.processId, "", metaType);
        thread->metaData.threadId = std::to_string(index);
        thread->metaData.threadName = OVERLAP_TYPES[index];
        thread->metaData.maxDepth = 1;
        overlap_analysis->children.emplace_back(std::move(thread));
        cache->values.emplace(metaType + std::to_string(index), OVERLAP_TYPES[index]);
    }
    metaData.emplace_back(std::move(overlap_analysis));
    return true;
}

bool DbTraceDataBase::QueryExtremumTimestamp(uint64_t &min, uint64_t &max) {
    if (!IsThreadingAnalysisDatabase() || HasStandardTimelineData()) {
        if (CheckTableExist("HOST_PMU_COUNTER_DATA")) {
            // PMU samples share the session epoch. Include their boundaries before choosing the global origin.
            uint64_t pmuMin = UINT64_MAX;
            uint64_t pmuMax = 0;
            ExtendPmuTimeRange(pmuMin, pmuMax);
            // Reject a bad session row before aggregation so valid rows still contribute their range.
            const std::string sql = CheckTableExist(TABLE_SESSION_TIME_INFO)
                ? "SELECT MIN(startTimeNs) AS minTs,MAX(endTimeNs) AS maxTs FROM " + TABLE_SESSION_TIME_INFO +
                    " WHERE startTimeNs>=0 AND endTimeNs>=0"
                : CheckTableExist(TABLE_API) ? "SELECT MIN(startNs) AS minTs,MAX(endNs) AS maxTs FROM " + TABLE_API : "";
            auto statement = sql.empty() ? nullptr : Timeline::ImportArtifactStore::Prepare(*this, "time_range", sql);
            auto result = statement == nullptr ? nullptr : statement->ExecuteQuery();
            if (result != nullptr && result->Next() && sqlite3_column_type(statement->stmt, 0) == SQLITE_INTEGER &&
                sqlite3_column_type(statement->stmt, 1) == SQLITE_INTEGER &&
                result->GetInt64("minTs") >= 0 && result->GetInt64("maxTs") >= result->GetInt64("minTs")) {
                pmuMin = std::min(pmuMin, result->GetUint64("minTs"));
                pmuMax = std::max(pmuMax, result->GetUint64("maxTs"));
            }
            if (pmuMin > pmuMax) {
                return false;
            }
            // Query outputs describe this database only; merging sources belongs to the caller.
            min = pmuMin;
            max = pmuMax;
        }
        return true;
    }
    const auto tables = GetThreadingAnalysisTables();
    if (!tables.IsValid()) {
        return false;
    }
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "threading_time_range",
        "SELECT MIN(start_ts) AS minTs, MAX(end_ts) AS maxTs FROM " + tables.process);
    if (stmt == nullptr) {
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr || !resultSet->Next()) {
        return false;
    }
    min = resultSet->GetUint64("minTs");
    max = resultSet->GetUint64("maxTs");
    if (CheckTableExist("HOST_PMU_COUNTER_DATA") &&
        (sqlite3_column_type(stmt->stmt, 0) != SQLITE_INTEGER ||
         sqlite3_column_type(stmt->stmt, 1) != SQLITE_INTEGER ||
         resultSet->GetInt64("minTs") < 0 || resultSet->GetInt64("maxTs") < resultSet->GetInt64("minTs"))) {
        min = UINT64_MAX;
        max = 0;
    }
    ExtendPmuTimeRange(min, max);
    return min <= max;
}

bool DbTraceDataBase::SetCardAlias(
    const Protocol::SetCardAliasParams &requestParams, Protocol::SetCardAliasBody &responseBody) {
    if (!CheckTableExist(metaDataTable)) {
        ServerLog::Error("Failed to set card alias because table is not exist.");
        return false;
    }
    return UpdateMetaDataTableWithNoPrimaryKey(cardAliasName, requestParams.cardAlias);
}

std::string DbTraceDataBase::QueryCardAlias() {
    if (IsThreadingAnalysisDatabase() && !HasStandardTimelineData()) {
        return "Threading Analysis";
    }
    std::string cardAlias = GetValueFromMetaDataTable(cardAliasName);
    if (cardAlias.empty()) {
        return "";
    }
    return cardAlias;
}

uint32_t DbTraceDataBase::SearchSliceNameCount(const Protocol::SearchCountParams &params) {
    uint32_t result = 0;
    SearchSliceSqlParams sqlParams;
    sqlParams.isMatchExact = params.isMatchExact;
    sqlParams.isMatchCase = params.isMatchCase;
    sqlParams.rankId = params.rankId;

    const std::string &sql = GetSearchSliceNameCountSql(sqlParams);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name count failed!.");
        return 0;
    }
    std::string deviceId = GetDeviceId(params.rankId);
    auto resultSet = TraceDatabaseHelper::IsDeviceIdUnique(params.rankId)
        ? stmt->ExecuteQuery(params.searchContent, deviceId, deviceId)
        : stmt->ExecuteQuery(params.searchContent, deviceId, deviceId, deviceId);
    if (resultSet == nullptr) {
        ServerLog::Error("Query_slice_name_count. Failed to get result set.", stmt->GetErrorMessage());
        return 0;
    }
    if (resultSet->Next()) {
        result = resultSet->GetUint32("count");
    }
    return result;
}

uint32_t DbTraceDataBase::SearchSliceNameCount(
    const Protocol::SearchCountParams &params, const std::vector<TrackQuery> &trackQuery) {
    if (trackQuery.empty() && !params.metadataList.empty()) {
        return 0;
    }
    if (trackQuery.empty()) {
        return SearchSliceNameCount(params);
    }
    std::string sql = GetSearchCountWithLockSql(params, trackQuery);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name count failed!.");
        return 0;
    }
    TraceDatabaseHelper::SearchCountWithLockRangeBindStmt(params, trackQuery, stmt, GetDeviceId(params.rankId));
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query slice name count. Failed to get result set.", stmt->GetErrorMessage());
        return 0;
    }
    uint32_t result = 0;
    while (resultSet->Next()) {
        const uint32_t count = resultSet->GetUint32("count");
        if (result > UINT32_MAX - count) {
            ServerLog::Warn("Sum of searching slice name count is overflow.");
            break;
        }
        result = result + count;
    }
    return result;
}

bool DbTraceDataBase::QueryFlowCategoryList(std::vector<std::string> &categories, const std::string &rankId) {
    auto stmt = CreatPreparedStatement("select cat from connectionCats group by cat");
    if (stmt == nullptr) {
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        return false;
    }
    while (resultSet->Next()) {
        categories.emplace_back(resultSet->GetString("cat"));
    }
    return true;
}

bool DbTraceDataBase::SearchSliceName(const Protocol::SearchSliceParams &params, int index, uint64_t minTimestamp,
    Protocol::SearchSliceBody &responseBody) {
    std::string sql = GetSearchSliceNameSql(params.isMatchExact, params.isMatchCase, responseBody.rankId, path);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }
    std::string deviceId = GetDeviceId(responseBody.rankId);
    auto resultSet = TraceDatabaseHelper::IsDeviceIdUnique(path)
        ? stmt->ExecuteQuery(params.searchContent, minTimestamp, deviceId, deviceId, index)
        : stmt->ExecuteQuery(params.searchContent, minTimestamp, deviceId, deviceId, deviceId, index);
    if (resultSet == nullptr || !resultSet->Next()) {
        ServerLog::Error("Query_slice_name. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    responseBody.pid = resultSet->GetString("pid");
    responseBody.tid = resultSet->GetString("tid");
    responseBody.startTime = resultSet->GetUint64("startTime");
    responseBody.duration = resultSet->GetUint64("duration");
    responseBody.id = resultSet->GetString("id");
    responseBody.metaType = resultSet->GetString("metaType");
    responseBody.depth = resultSet->GetUint32("depth");
    return true;
}

bool DbTraceDataBase::SearchSliceName(const Protocol::SearchSliceParams &params, int index, uint64_t minTimestamp,
    Protocol::SearchSliceBody &responseBody, const std::vector<TrackQuery> &trackQuery) {
    if (trackQuery.empty() && !params.metadataList.empty()) {
        return true;
    }
    if (trackQuery.empty()) {
        return SearchSliceName(params, index, minTimestamp, responseBody);
    }
    std::string sql = TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQuery, path);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }
    TraceDatabaseHelper::SearchSliceNameWithLockRangeBindStmt(
        params, trackQuery, stmt, path, GetDeviceId(params.rankId));
    auto resultSet = stmt->ExecuteQuery(index);
    if (resultSet == nullptr || !resultSet->Next()) {
        ServerLog::Error("Query_slice_name. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    responseBody.pid = resultSet->GetString("pid");
    responseBody.tid = resultSet->GetString("tid");
    responseBody.startTime = resultSet->GetUint64("timestamp");
    uint64_t endTime = resultSet->GetUint64("endTime");
    responseBody.duration = endTime >= responseBody.startTime ? endTime - responseBody.startTime : 0;
    responseBody.startTime -= minTimestamp; // 业务上 minTimestamp 是最小的时间，一定有 item.timestamp > minTimestamp
    responseBody.id = resultSet->GetString("id");
    responseBody.metaType = resultSet->GetString("metaType");
    responseBody.depth = resultSet->GetUint32("depth");
    return true;
}

bool DbTraceDataBase::QueryHostSlicesByName(const std::string &sliceName, const std::string &metaType,
    std::vector<Protocol::SimpleSlice> &result) {
    if (!CheckTableExist(TABLE_STRING_IDS)) {
        return true;
    }

    std::string sql;
    if (metaType == TABLE_CANN_API && CheckTableExist(TABLE_CANN_API)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, cann.globalTid as pid, 'CANN_API' as metaType, "
              "cann.startNs as startTime, cann.endNs - cann.startNs as duration, "
              "cann.ROWID as id from " +
            TABLE_CANN_API + " cann join ids on ids.id = cann.name";
    } else if (metaType == TABLE_API && CheckTableExist(TABLE_API)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, python.globalTid as pid, 'PYTORCH_API' as metaType, "
              "python.startNs as startTime, python.endNs - python.startNs as duration, "
              "python.ROWID as id from " +
            TABLE_API +
            " python join ids on ids.id = python.name where python.type IS NULL OR python.type != 50003";
    } else if (metaType == "PYTORCH_API_PYTHON_STACK" && CheckTableExist(TABLE_API)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, python.globalTid as pid, 'PYTORCH_API_PYTHON_STACK' as metaType, "
              "python.startNs as startTime, python.endNs - python.startNs as duration, "
              "python.ROWID as id from " +
            TABLE_API + " python join ids on ids.id = python.name where python.type = 50003";
    } else if (metaType == TABLE_MSTX_EVENTS && CheckTableExist(TABLE_MSTX_EVENTS)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, mstx.globalTid as pid, 'MSTX_EVENTS' as metaType, "
              "mstx.startNs as startTime, mstx.endNs - mstx.startNs as duration, "
              "mstx.ROWID as id from " +
            TABLE_MSTX_EVENTS + " mstx join ids on ids.id = mstx.message";
    } else if (metaType == TABLE_OSRT_API && CheckTableExist(TABLE_OSRT_API)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, osrt.globalTid as pid, 'OSRT_API' as metaType, "
              "osrt.startNs as startTime, osrt.endNs - osrt.startNs as duration, "
              "osrt.ROWID as id from " +
            TABLE_OSRT_API + " osrt join ids on ids.id = osrt.name";
    }
    if (!sql.empty()) {
        auto stmt = CreatPreparedStatement(sql);
        if (stmt == nullptr) {
            ServerLog::Error("Query host slices by name failed to prepare sql.");
            return false;
        }
        auto resultSet = stmt->ExecuteQuery(sliceName);
        if (resultSet == nullptr) {
            ServerLog::Error("Query host slices by name failed to get result set.", stmt->GetErrorMessage());
            return false;
        }
        while (resultSet->Next()) {
            Protocol::SimpleSlice slice;
            slice.name = resultSet->GetString("name");
            slice.pid = resultSet->GetString("pid");
            slice.metaType = resultSet->GetString("metaType");
            slice.timestamp = resultSet->GetUint64("startTime");
            slice.duration = resultSet->GetUint64("duration");
            slice.id = resultSet->GetUint64("id");
            result.emplace_back(slice);
        }
    }

    return true;
}

bool DbTraceDataBase::QueryDeviceSlicesByName(const std::string &rankId, const std::string &sliceName,
    const std::string &metaType, std::vector<Protocol::SimpleSlice> &result) {
    if (!CheckTableExist(TABLE_STRING_IDS)) {
        return true;
    }

    std::string sql;
    std::string deviceId = GetDeviceId(rankId);
    bool bindDeviceIdForSlice = false;
    if (metaType == "Ascend Hardware" && CheckTableExist(TABLE_TASK)) {
        bool hasCompute = CheckTableExist(TABLE_COMPUTE_TASK_INFO);
        bool hasSchedule = CheckTableExist(TABLE_COMMUNICATION_SCHEDULE_TASK);
        std::string taskNameExpr = "main.taskType";
        std::string taskJoinSql;
        if (hasCompute) {
            taskJoinSql += " left join COMPUTE_TASK_INFO compute on compute.globalTaskId = main.globalTaskId ";
            taskNameExpr = "coalesce(compute.name, " + taskNameExpr + ")";
        }
        if (hasSchedule) {
            taskJoinSql += " left join COMMUNICATION_SCHEDULE_TASK_INFO schedule "
                           "on main.globalTaskId = schedule.globalTaskId ";
            taskNameExpr = "coalesce(schedule.name, " + taskNameExpr + ")";
        }
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, 'Ascend Hardware' as pid, 'Ascend Hardware' as metaType, "
              "main.startNs as startTime, main.endNs - main.startNs as duration, "
              "main.ROWID as id from TASK main" +
            taskJoinSql + " join ids on ids.id = " + taskNameExpr + " where main.deviceId = ?";
        bindDeviceIdForSlice = true;
    } else if (metaType == "HCCL" && CheckTableExist(TABLE_COMMUNICATION_OP)) {
        std::string associationTaskSql;
        if (CheckTableExist(TABLE_TASK) && !TraceDatabaseHelper::IsDeviceIdUnique(path)) {
            associationTaskSql = " join TASK associatedTask on op.connectionId = associatedTask.connectionId "
                                 "and associatedTask.deviceId = ? ";
            bindDeviceIdForSlice = true;
        }
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, 'HCCL' as pid, 'HCCL' as metaType, "
              "op.startNs as startTime, op.endNs - op.startNs as duration, op.ROWID as id "
              "from COMMUNICATION_OP op" +
            associationTaskSql + " join ids on ids.id = op.opName group by op.opId";
    } else if (metaType == "CCU" && CheckTableExist(TABLE_CCU)) {
        sql = "with ids as (select id, value from STRING_IDS where value = ?) "
              "select ids.value as name, 'CCU' as pid, 'CCU' as metaType, "
              "ccu.startNs as startTime, ccu.endNs - ccu.startNs as duration, ccu.ROWID as id "
              "from " + TABLE_CCU + " ccu join ids on ids.id = ccu.name where ccu.deviceId = ?";
        bindDeviceIdForSlice = true;
    }
    if (!sql.empty()) {
        auto stmt = CreatPreparedStatement(sql);
        if (stmt == nullptr) {
            ServerLog::Error("Query device slices by name failed to prepare sql.");
            return false;
        }
        std::unique_ptr<SqliteResultSet> resultSet =
            bindDeviceIdForSlice ? stmt->ExecuteQuery(sliceName, deviceId) : stmt->ExecuteQuery(sliceName);
        if (resultSet == nullptr) {
            ServerLog::Error("Query device slices by name failed to get result set.", stmt->GetErrorMessage());
            return false;
        }
        while (resultSet->Next()) {
            Protocol::SimpleSlice slice;
            slice.name = resultSet->GetString("name");
            slice.pid = resultSet->GetString("pid");
            slice.metaType = resultSet->GetString("metaType");
            slice.timestamp = resultSet->GetUint64("startTime");
            slice.duration = resultSet->GetUint64("duration");
            slice.id = resultSet->GetUint64("id");
            result.emplace_back(slice);
        }
    }

    return true;
}

bool DbTraceDataBase::QueryTextSlicesByName(const std::string &sliceName, const std::string &metaType,
    std::vector<Protocol::SimpleSlice> &result) {
    (void)sliceName;
    (void)metaType;
    (void)result;
    return true;
}

bool DbTraceDataBase::QueryComputeStatisticsData(
    const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) {
    sqlite3_stmt *stmt = nullptr;
    std::string sql =
        "SELECT round(sum(endNs - startNs) / 1000.0, 2) as duration, TASKTYPE.value as acceleratorCore "
        "FROM COMPUTE_TASK_INFO JOIN TASK ON COMPUTE_TASK_INFO.globalTaskId = TASK.globalTaskId "
        "JOIN STRING_IDS AS TASKTYPE ON TASKTYPE.id = COMPUTE_TASK_INFO.taskType "
        "WHERE acceleratorCore in ('AI_CPU','AI_CORE', 'AI_VECTOR_CORE', 'MIX_AIC', 'MIX_AIV', 'FFTS_PLUS') "
        "GROUP BY acceleratorCore";
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error("Query compute statistics data failed!. ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    double totalDuration = 0;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        Protocol::SummaryStatisticsItem item;
        int col = resultStartIndex;
        item.duration = static_cast<double>(sqlite3_column_int64(stmt, col++));
        item.acceleratorCore = sqlite3_column_string(stmt, col++);
        totalDuration += item.duration;
        responseBody.summaryStatisticsItemList.push_back(item);
    }
    for (auto &item : responseBody.summaryStatisticsItemList) {
        item.utilization = totalDuration > 0 ? item.duration / totalDuration : 0;
    }
    sqlite3_finalize(stmt);
    return true;
}

bool DbTraceDataBase::QueryCommunicationStatisticsData(
    const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) {
    return false;
}

bool DbTraceDataBase::QueryStepDuration(const std::string &stepId, uint64_t &min, uint64_t &max) { return false; }

bool DbTraceDataBase::QuerySystemViewData(const Protocol::SystemViewParams &requestParams,
    Protocol::SystemViewBody &responseBody, const uint64_t &minTimestamp) {
    auto stmt = CreatPreparedStatement(); // 这里不需要判断空指针，TraceDatabaseHelper里面统一进行了判空操作
    std::unique_ptr<SqliteResultSet> resultSet;
    try {
        const std::string &timeCondSql =
            TraceDatabaseSqlConst::AppendDbTimeRangeConditionSql(requestParams.startTime, requestParams.endTime);
        resultSet = TraceDatabaseHelper::QuerySystemViewData(
            stmt, requestParams, GetDeviceId(requestParams.rankId), minTimestamp, timeCondSql);
    } catch (DatabaseException &e) {
        ServerLog::Error("Query system view data failed, ", e.What());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SystemViewDetail systemViewDetail;
        int col = resultStartIndex;
        systemViewDetail.name = resultSet->GetString(col++);
        systemViewDetail.time = resultSet->GetDouble(col++);
        systemViewDetail.totalTime = resultSet->GetDouble(col++);
        systemViewDetail.numberCalls = resultSet->GetUint64(col++);
        systemViewDetail.avg = resultSet->GetDouble(col++);
        systemViewDetail.min = resultSet->GetDouble(col++);
        systemViewDetail.max = resultSet->GetDouble(col++);
        if (responseBody.total == 0) {
            responseBody.total = resultSet->GetUint64(col++);
        }
        responseBody.systemViewDetail.emplace_back(systemViewDetail);
    }
    responseBody.pageSize = requestParams.pageSize;
    responseBody.currentPage = requestParams.current;
    return true;
}
//QuerySystemViewTraceData
bool DbTraceDataBase::QuerySystemViewTraceData(const Protocol::SystemViewParams &requestParams,
    Protocol::SystemViewTraceBody &responseBody, const uint64_t &minTimestamp)
{
    auto stmt = CreatPreparedStatement(); // 这里不需要判断空指针，TraceDatabaseHelper里面统一进行了判空操作
    std::unique_ptr<SqliteResultSet> resultSet;
    try {
        const std::string &timeCondSql = TraceDatabaseSqlConst::AppendDbTimeRangeConditionSql(requestParams.startTime, requestParams.endTime);
        resultSet = TraceDatabaseHelper::QuerySystemViewTraceData(stmt, requestParams,
            GetDeviceId(requestParams.rankId), minTimestamp, timeCondSql);
    } catch (DatabaseException &e) {
        ServerLog::Error("Query system view trace data failed, ", e.What());
        return false;
    }

    while (resultSet->Next()) {
        Protocol::SystemViewTraceDetail SystemViewTraceDetail;
        int col = resultStartIndex;
        SystemViewTraceDetail.name = resultSet->GetString(col++);
        uint64_t tempStartTime = resultSet->GetUint64(col++);
        if (tempStartTime < minTimestamp) {
            continue;
        }
        SystemViewTraceDetail.startTime = tempStartTime - minTimestamp;
        SystemViewTraceDetail.duration = resultSet->GetDouble(col++);
        responseBody.total = resultSet->GetUint64(col++);
        responseBody.systemViewDetail.emplace_back(SystemViewTraceDetail);
    }
    responseBody.pageSize = requestParams.pageSize;
    responseBody.currentPage = requestParams.current;
    return true;
}

bool DbTraceDataBase::QueryExpAnaAICoreFreqData(const Protocol::SystemViewAICoreFreqParams &requestParams,
    Protocol::ExpAnaAICoreFreqBody &responseBody, std::vector<std::pair<uint64_t, uint64_t>> &freqs, uint64_t &maxFreq,
    uint64_t &minFreq) {
    std::unique_ptr<SqliteResultSet> resultSet;
    const uint64_t minTimestamp = TraceTime::Instance().GetStartTime();
    const bool hasRange = requestParams.hasTimeRange || requestParams.startTime != 0 || requestParams.endTime != 0;
    std::string scope = "deviceId = ? ";
    bool bindLaneName = false;
    bool bindDie = false;
    int dieId = -1;
    if (!requestParams.laneName.empty()) {
        if (!CheckColumnExist("AICORE_FREQ", "dieId")) {
            scope += "AND 'AI Core Freq' = ? ";
            bindLaneName = true;
        } else if (requestParams.laneName == "AI Core Freq") {
            scope += "AND COALESCE(dieId, -1) = -1 ";
        } else {
            const std::string prefix = "AI Core Freq Die ";
            if (requestParams.laneName.find(prefix) != 0) { return false; }
            dieId = StringUtil::StringToInt(requestParams.laneName.substr(prefix.size()));
            if (prefix + std::to_string(dieId) != requestParams.laneName) { return false; }
            scope += "AND dieId = ? ";
            bindDie = true;
        }
    }
    const int deviceId = StringUtil::StringToInt(requestParams.deviceId);
    const bool hasCounterRange = requestParams.statisticsOnly && requestParams.hasCounterRange;
    if (hasCounterRange) { scope += "AND timestampNs BETWEEN ? AND ? "; }
    const auto bindScope = [&](auto &statement) {
        statement->BindParams(deviceId);
        if (bindLaneName) { statement->BindParams(requestParams.laneName); }
        if (bindDie) { statement->BindParams(dieId); }
        if (hasCounterRange) {
            statement->BindParams(requestParams.counterStartTime + minTimestamp, requestParams.counterEndTime + minTimestamp);
        }
    };
    uint64_t rangeStart = requestParams.startTime + minTimestamp;
    uint64_t rangeEnd = requestParams.endTime + minTimestamp;
    uint64_t previous = rangeStart, first = UINT64_MAX, last = 0;
    if (hasRange && requestParams.statisticsOnly) {
        auto bounds = CreatPreparedStatement("SELECT COALESCE((SELECT MAX(timestampNs) FROM AICORE_FREQ WHERE " +
            scope + "AND timestampNs <= ?), ?), (SELECT MAX(timestampNs) FROM AICORE_FREQ WHERE " + scope +
            "), (SELECT MIN(timestampNs) FROM AICORE_FREQ WHERE " + scope + ")");
        if (bounds == nullptr) { return false; }
        bindScope(bounds);
        bounds->BindParams(rangeStart, rangeStart);
        bindScope(bounds);
        bindScope(bounds);
        auto limits = bounds->ExecuteQuery();
        if (limits == nullptr || !limits->Next()) { return false; }
        previous = limits->GetUint64(resultStartIndex);
        last = limits->GetUint64(resultStartIndex + 1);
        first = limits->GetUint64(resultStartIndex + 2);
        if (!Timeline::ResolveAICoreFreqRange(requestParams, minTimestamp, previous, last, rangeStart, rangeEnd, first)) { return true; }
    }
    std::string sql = "SELECT timestampNs, freq FROM AICORE_FREQ WHERE " + scope;
    if (hasRange) { sql += "AND timestampNs BETWEEN ? AND ? "; }
    sql += "ORDER BY timestampNs ASC";
    sql += ";";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query system view AI core freq data failed!.");
        return false;
    }
    bindScope(stmt);
    if (hasRange) {
        stmt->BindParams(rangeStart, rangeEnd);
    }
    resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query AI core freq.", stmt->GetErrorMessage());
        return 0;
    }
    Timeline::AICoreFreqSamples samples(requestParams, minTimestamp, first, last,
        hasRange && requestParams.statisticsOnly);
    while (resultSet->Next()) {
        std::pair<uint64_t, uint64_t> detail;
        int col = resultStartIndex;
        detail.first = resultSet->GetUint64(col++);
        detail.second = resultSet->GetUint64(col++);
        responseBody.pid = "AI Core Freq";
        samples.Add(detail.first, detail.second);
        if (!requestParams.statisticsOnly) {
            freqs.emplace_back(detail);
        }
    }
    samples.Write(responseBody, maxFreq, minFreq, requestParams.statisticsOnly);
    return true;
}

bool DbTraceDataBase::QueryKernelDetailData(const Protocol::KernelDetailsParams &requestParams,
    Protocol::KernelDetailsBody &responseBody, uint64_t minTimestamp) {
    const std::string blockNumColumnName =
        (CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "blockNum") ? "blockNum" : "blockDim");
    std::string sql = GetKernelDetailSql(requestParams, blockNumColumnName);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        Server::ServerLog::Error("Fail to prepare sql to query kernel detail data.");
        return false;
    }
    if (!requestParams.computingOnly) {
        for (const auto &filter : requestParams.filters) {
            std::string bindFilter = "%" + filter.second + "%";
            stmt->BindParams(bindFilter);
        }
    }
    stmt->BindParams(StringUtil::StringToInt(requestParams.deviceId));
    for (const auto &filter : requestParams.filters) { // 第二次绑定filter
        std::string bindFilter = "%" + filter.second + "%";
        stmt->BindParams(bindFilter);
    }
    if (requestParams.startTime != requestParams.endTime) {
        stmt->BindParams(requestParams.startTime + minTimestamp, requestParams.endTime + minTimestamp);
    }
    if (!ExcecuteQueryKernelDetailData(stmt, requestParams, responseBody, minTimestamp, blockNumColumnName)) {
        return false;
    }
    responseBody.pageSize = requestParams.pageSize;
    responseBody.currentPage = requestParams.current;
    responseBody.acceleratorCoreList = QueryCoreType();
    return true;
}

bool DbTraceDataBase::ExcecuteQueryKernelDetailData(std::unique_ptr<SqlitePreparedStatement> &stmt,
    const Protocol::KernelDetailsParams &requestParams, Protocol::KernelDetailsBody &responseBody,
    uint64_t minTimestamp, const std::string &blockNumColumnName) {
    uint64_t offset = (requestParams.current - 1) > UINT64_MAX / requestParams.pageSize
        ? 0
        : (requestParams.current - 1) * requestParams.pageSize;
    auto resultSet = stmt->ExecuteQuery(requestParams.pageSize, offset);
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query kernel detail data.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::KernelDetail detail;
        detail.id = resultSet->GetString("id");
        detail.name = resultSet->GetString("name");
        detail.type = GetStringCacheValue(path, resultSet->GetString("type"));
        detail.acceleratorCore = GetStringCacheValue(path, resultSet->GetString("acceleratorCore"));
        uint64_t tempStartTime = resultSet->GetUint64("startTime");
        if (tempStartTime < minTimestamp) {
            continue;
        }
        detail.startTime = tempStartTime - minTimestamp;
        detail.duration = resultSet->GetDouble("duration");
        detail.waitTime = resultSet->GetDouble("waitTime");
        detail.blockNum = resultSet->GetUint64(blockNumColumnName);
        detail.inputShapes = GetStringCacheValue(path, resultSet->GetString("inputShapes"));
        detail.inputDataTypes = GetStringCacheValue(path, resultSet->GetString("inputDataTypes"));
        detail.inputFormats = GetStringCacheValue(path, resultSet->GetString("inputFormats"));
        detail.outputShapes = GetStringCacheValue(path, resultSet->GetString("outputShapes"));
        detail.outputDataTypes = GetStringCacheValue(path, resultSet->GetString("outputDataTypes"));
        detail.outputFormats = GetStringCacheValue(path, resultSet->GetString("outputFormats"));
        if (responseBody.count == 0) {
            responseBody.count = resultSet->GetUint64("num");
        }
        detail.taskId = std::to_string(resultSet->GetUint64("taskId"));
        responseBody.kernelDetails.emplace_back(detail);
    }
    return true;
}

uint64_t DbTraceDataBase::QueryTotalKernel(const Protocol::KernelDetailsParams &requestParams, uint64_t minTimestamp) {
    std::string sql = "SELECT count(1) as num FROM " + TABLE_COMPUTE_TASK_INFO;
    if (!requestParams.coreType.empty()) {
        sql += " AND accelerator_core = ? ";
    }
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        Server::ServerLog::Error("Fail to prepare sql to query total kernel.");
        return 0;
    }
    if (!requestParams.coreType.empty()) {
        stmt->BindParams(requestParams.coreType);
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query total kernel.", stmt->GetErrorMessage());
        return 0;
    }
    uint64_t total = 0;
    if (resultSet->Next()) {
        total = resultSet->GetUint64("num");
    }
    return total;
}

bool DbTraceDataBase::QueryCommunicationKernelInfo(
    const std::string &name, const std::string &rankId, CommunicationKernelBody &body) {
    std::string sql = "SELECT info.ROWID as id, info.groupName||'group' as tid, info.opName as name, 'HCCL' as pid, "
                      "info.startNs from COMMUNICATION_OP info ";
    auto getDeviceStmt = CreatPreparedStatement();
    bool isDeviceIdUnique = TraceDatabaseHelper::IsDeviceIdUnique(rankId);
    if (!isDeviceIdUnique) {
        sql += "LEFT JOIN COMMUNICATION_TASK_INFO taskInfo ON info.opId = taskInfo.opId "
               "LEFT JOIN TASK ON TASK.globalTaskId = taskInfo.globalTaskId "
               " where opName = (select id from STRING_IDS where value = ?) and TASK.deviceId = ?";
    } else {
        sql += "where opName = (select id from STRING_IDS where value = ?)";
    }
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql to query kernel depth and thread.");
        return false;
    }
    std::string deviceId = GetDeviceId(rankId);
    std::unique_ptr<SqliteResultSet> resultSet =
        isDeviceIdUnique ? stmt->ExecuteQuery(name) : stmt->ExecuteQuery(name, deviceId);
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query kernel depth and thread.", stmt->GetErrorMessage());
        return false;
    }
    if (resultSet->Next()) {
        // 通信大算子depth恒定是0
        body.id = resultSet->GetString("id");
        body.threadId = resultSet->GetString("tid");
        body.pid = resultSet->GetString("pid");
        body.rankId = QueryHostInfo() + rankId;
        body.startTime = resultSet->GetUint64("startNs");
        body.startTime = body.startTime > Timeline::TraceTime::Instance().GetStartTime()
            ? body.startTime - Timeline::TraceTime::Instance().GetStartTime()
            : body.startTime;
    }
    return true;
}

bool DbTraceDataBase::QueryKernelDepthAndThread(
    const Protocol::KernelParams &params, Protocol::OneKernelBody &responseBody, uint64_t minTimestamp) {
    std::string frameworkNameId;
    if (params.preferFrameworkName) {
        auto nameStmt = CreatPreparedStatement(
            "SELECT id FROM STRING_IDS WHERE value = ? AND id >= (1 << 28)");
        if (nameStmt == nullptr) {
            return false;
        }
        auto names = nameStmt->ExecuteQuery(params.name);
        if (names == nullptr) {
            return false;
        }
        if (names->Next()) {
            frameworkNameId = names->GetString("id");
        } else if (names->GetErrorCode() != SQLITE_DONE) {
            return false;
        }
    }
    // 精度缺失，设置500的浮动区间
    bool hasIdentityFilter = !params.processId.empty() || !params.threadId.empty() || !params.metaType.empty();
    std::string sql = QUERY_KERNEL_SQL;
    if (!frameworkNameId.empty()) {
        // 仅 DB 亲和优化器请求优先使用框架侧名称字典 ID。
        // 框架范围内没有对应名称时才回退公共查询，事件未命中时不回退。
        sql = "SELECT ROWID AS id, globalTid AS pid, depth, "
              "CASE WHEN type = 50003 THEN 'python_stack:' || globalTid ELSE 'pytorch' END AS tid, "
              "CASE WHEN type = 50003 THEN 'PYTORCH_API_PYTHON_STACK' ELSE 'PYTORCH_API' END AS metaType "
              "FROM PYTORCH_API WHERE name = ? AND abs(startNs - ?) <= 500";
    } else if (hasIdentityFilter) {
        sql = "SELECT * FROM (" + QUERY_KERNEL_SQL + ") kernel "
              "WHERE (? = '' OR CAST(pid AS TEXT) = ?) AND (? = '' OR CAST(tid AS TEXT) = ?) "
              "AND (? = '' OR metaType = ?)";
    }
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql to query kernel depth and thread.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    uint64_t timestamp = params.timestamp + minTimestamp;
    constexpr uint8_t QUERY_KERNEL_SQL_UNION_TABLE_NUM = 10; // 这个值需要等于 QUERY_KERNEL_SQL 联合的表数
    if (!frameworkNameId.empty()) {
        stmt->BindParams(frameworkNameId, timestamp);
    } else {
        for (uint8_t i = 0; i < QUERY_KERNEL_SQL_UNION_TABLE_NUM; ++i) {
            stmt->BindParams(params.name, timestamp);
        }
        if (hasIdentityFilter) {
            stmt->BindParams(params.processId, params.processId, params.threadId, params.threadId,
                params.metaType, params.metaType);
        }
    }
    resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query kernel depth and thread.", stmt->GetErrorMessage());
        return false;
    }
    if (resultSet->Next()) {
        responseBody.id = resultSet->GetString("id");
        responseBody.threadId = resultSet->GetString("tid");
        responseBody.pid = resultSet->GetString("pid");
        responseBody.rankId = params.rankId;
        responseBody.metaType = resultSet->GetString("metaType");
        responseBody.depth = resultSet->GetUint32("depth");
    } else if (!frameworkNameId.empty()) {
        return false;
    }
    return true;
}

LayerStatData DbTraceDataBase::QueryLayerData(const Protocol::SystemViewParams &requestParams, const std::string &name,
    const uint64_t &minTimestamp, const std::string &timeRangeConditionSql) {
    return LayerStatData();
}

std::vector<std::string> DbTraceDataBase::QueryCoreType() {
    std::vector<std::string> acceleratorCoreList;
    std::string sql = "SELECT DISTINCT TASKTYPE.value as accelerator_core FROM " + TABLE_COMPUTE_TASK_INFO +
        " JOIN STRING_IDS AS TASKTYPE ON TASKTYPE.id = COMPUTE_TASK_INFO.taskType ORDER BY accelerator_core";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql to query core type.");
        return acceleratorCoreList;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query core type.", stmt->GetErrorMessage());
        return acceleratorCoreList;
    }
    while (resultSet->Next()) {
        std::string res = resultSet->GetString("accelerator_core");
        acceleratorCoreList.emplace_back(res);
    }
    return acceleratorCoreList;
}

OneKernelData DbTraceDataBase::QueryKernelTid(uint64_t trackId) { return OneKernelData(); }

bool DbTraceDataBase::QueryThreadTracesSummary(const Protocol::UnitThreadTracesSummaryParams &requestParams,
    Protocol::UnitThreadTracesSummaryBody &responseBody, uint64_t minTimestamp) {
    if (IsMetricsUnit(requestParams.processId, requestParams.metaType)) {
        return true;
    }
    auto stmt = CreatPreparedStatement();
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql to query thread traces summary. ", sqlite3_errmsg(db));
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    try {
        resultSet = TraceDatabaseHelper::QueryThreadTracesSummary(
            GetDeviceId(requestParams.cardId), minTimestamp, stmt, requestParams);
    } catch (DatabaseException &e) {
        ServerLog::Error("Query thread traces summary failed, ", e.What());
        return false;
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set to query thread traces summary.", stmt->GetErrorMessage());
        return false;
    }
    const uint64_t maxDataCount = 30000;
    uint64_t unitTime = (requestParams.endTime - requestParams.startTime) / maxDataCount;
    unitTime = unitTime == 0 ? 1 : unitTime;
    TraceDatabaseHelper::ComputeSummarySlice(resultSet, unitTime, responseBody);
    return true;
}
void DbTraceDataBase::UpdateStartTime(const std::string &fileId) {
    if (IsThreadingAnalysisDatabase() && !HasStandardTimelineData()) {
        uint64_t startTime = UINT64_MAX;
        uint64_t endTime = 0;
        if (!QueryExtremumTimestamp(startTime, endTime) || startTime > endTime) {
            return;
        }
        TraceTime::Instance().UpdateTime(startTime, endTime);
        TraceTime::Instance().UpdateCardMinTimestamp(fileId, startTime);
        TraceTime::Instance().UpdateCardTimeDuration(fileId, startTime, endTime);
        if (CheckTableExist("HOST_PMU_COUNTER_DATA")) {
            TraceTime::Instance().UpdateCardTimeDuration(QueryHostInfo() + "Host", startTime, endTime);
        }
        return;
    }
    // Register PMU independently. A session table can contain disjoint intervals, which must
    // still be registered row by row instead of being replaced by one global envelope.
    uint64_t pmuStart = UINT64_MAX;
    uint64_t pmuEnd = 0;
    ExtendPmuTimeRange(pmuStart, pmuEnd);
    if (pmuStart <= pmuEnd) {
        TraceTime::Instance().UpdateTime(pmuStart, pmuEnd);
        TraceTime::Instance().UpdateCardMinTimestamp(fileId, pmuStart);
        TraceTime::Instance().UpdateCardTimeDuration(fileId, pmuStart, pmuEnd);
        TraceTime::Instance().UpdateCardTimeDuration(QueryHostInfo() + "Host", pmuStart, pmuEnd);
    }
    if (!CheckTableExist(TABLE_SESSION_TIME_INFO) && !CheckTableExist(TABLE_API)) {
        return;
    }
    std::string sql;
    if (CheckTableExist(TABLE_API) && !CheckTableExist(TABLE_SESSION_TIME_INFO)) {
        sql = "SELECT min(startNs) as startTimeNs, max(endNs) as endTimeNs FROM " + TABLE_API;
    } else {
        sql = "SELECT startTimeNs, endTimeNs FROM " + TABLE_SESSION_TIME_INFO;
    }
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "session_time", sql);
    auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    if (result == nullptr) {
        Server::ServerLog::Error("Failed to Update Start Time. Msg: ", sqlite3_errmsg(db));
        return;
    }
    while (result->Next()) {
        int col = resultStartIndex;
        int64_t startTime = result->GetInt64(col++);
        int64_t endTime = result->GetInt64(col++);
        if (startTime < 0 || endTime < 0) {
            continue;
        }
        TraceTime::Instance().UpdateTime(startTime, endTime);
        TraceTime::Instance().UpdateCardMinTimestamp(fileId, startTime);
        TraceTime::Instance().UpdateCardTimeDuration(fileId, startTime, endTime);
        TraceTime::Instance().UpdateCardTimeDuration(QueryHostInfo() + "Host", startTime, endTime);
    }
    Server::ServerLog::Info("Update start and end time. ");
}

std::vector<OVERLAP_INFO> DbTraceDataBase::BuildOverlapInfoList(
    const std::vector<OVERLAP_INFO> &timeInfoList, const std::string &deviceId) {
    std::vector<OVERLAP_INFO> overlapInfoList;

    // 客户要求Free的跨度从TASK表的最早开始时间到TASK表的最晚结束时间，这样TASK表开始和结束时非计算或通信的算子也显示为Free时间
    std::pair<int64_t, int64_t> taskEarliestTimeAndLatestTime;
    bool isQuerySuccess = QueryTaskEarliestAndLatestTimeExcludingCertainEvent(taskEarliestTimeAndLatestTime, deviceId);
    if (isQuerySuccess && taskEarliestTimeAndLatestTime.first < timeInfoList.begin()->startNs) {
        overlapInfoList.emplace_back(taskEarliestTimeAndLatestTime.first, timeInfoList.begin()->startNs, 3); // Free = 3
    }
    // 记录当前最大截结束时间对应的覆盖区块
    // 此处为了添加第一块数据
    OVERLAP_INFO curBlock = OVERLAP_INFO(timeInfoList.begin()->startNs, timeInfoList.begin()->startNs, -1);
    for (const auto &timeInfo : timeInfoList) {
        if (curBlock.type == 1) { // Communication = 1
            overlapInfoList.emplace_back(curBlock.startNs, // Communication(Not Overlapped) = 2
                timeInfo.startNs > curBlock.endNs ? curBlock.endNs : timeInfo.startNs, 2);
        }
        if (timeInfo.startNs > curBlock.endNs) {
            overlapInfoList.emplace_back(curBlock.endNs, timeInfo.startNs, 3); // Free = 3
            curBlock.endNs = timeInfo.endNs;
            curBlock.type = timeInfo.type;
            curBlock.startNs = timeInfo.startNs;
        } else {
            curBlock.type = timeInfo.endNs > curBlock.endNs ? timeInfo.type : curBlock.type;
            curBlock.startNs = timeInfo.endNs > curBlock.endNs ? curBlock.endNs : timeInfo.endNs;
            curBlock.endNs = timeInfo.endNs > curBlock.endNs ? timeInfo.endNs : curBlock.endNs;
        }
    }
    // 此处为了添加最后一块数据
    if (curBlock.type == 1) { // Communication = 1
        overlapInfoList.emplace_back(curBlock.startNs, // Communication(Not Overlapped) = 2
            curBlock.endNs, 2);
    }

    if (isQuerySuccess && curBlock.endNs < taskEarliestTimeAndLatestTime.second) {
        overlapInfoList.emplace_back(curBlock.endNs, taskEarliestTimeAndLatestTime.second, 3); // Free = 3
    }
    return overlapInfoList;
}

bool DbTraceDataBase::QueryTaskEarliestAndLatestTimeExcludingCertainEvent(
    std::pair<int64_t, int64_t> &time, const std::string &deviceId) {
    // 查询TASK表的最早开始时间和最晚结束时间会排除特定类型事件，text和db保持一致，text由profiling保证
    sqlite3_stmt *stmt = nullptr;
    std::string sql = "SELECT min(main.startNs), max(main.endNs) FROM " + TABLE_TASK + " AS main INNER JOIN " +
        TABLE_STRING_IDS +
        " AS si ON main.taskType = si.id "
        "WHERE si.value NOT IN ('PROFILING_ENABLE', 'PROFILING_DISABLE', "
        "'FFTS_PLUS', 'KERNEL_AICORE', 'KERNEL_AIVEC', 'KERNEL_MIX_AIC', 'KERNEL_MIX_AIV') AND main.deviceId = ?";
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error("Failed to query task earliest and latest time excluding certain event. Msg: ",
            sqlite3_errmsg(db), " ", result);
        sqlite3_finalize(stmt);
        return false;
    }
    int index = bindStartIndex;
    sqlite3_bind_text(stmt, index, deviceId.c_str(), deviceId.length(), SQLITE_TRANSIENT);
    int64_t earliestTime = 0;
    int64_t latestTime = 0;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        if (sqlite3_column_type(stmt, col) == SQLITE_NULL || sqlite3_column_type(stmt, col + 1) == SQLITE_NULL) {
            Server::ServerLog::Warn(
                "Failed to query task earliest and latest time excluding certain event, "
                "all tasks may have been filtered out.");
            sqlite3_finalize(stmt);
            return false;
        }
        earliestTime = sqlite3_column_int64(stmt, col++);
        latestTime = sqlite3_column_int64(stmt, col++);
        if (earliestTime <= 0 || latestTime <= 0) {
            Server::ServerLog::Error(
                "Failed to query task earliest and latest time excluding certain event due to invalid time.");
            sqlite3_finalize(stmt);
            return false;
        }
    }
    time.first = earliestTime;
    time.second = latestTime;
    sqlite3_finalize(stmt);
    return true;
}

bool DbTraceDataBase::GenerateOverlapAnalysis() {
    {
        std::unique_lock<std::recursive_mutex> lockGuard(mutex);
        ExecSql("delete from OVERLAP_ANALYSIS where 1 = 1");
    }
    QueryRankId();
    // 考虑到PyTorch多Device场景，这里需要遍历所有deviceId
    // NPU_INFO表除了纯Host数据没有，其它场景保证有，它的id列保存了所有的deviceId
    std::vector<uint64_t> deviceIdList = TraceDatabaseHelper::GetDeviceIdList(path);
    for (const auto deviceIdNum : deviceIdList) {
        std::string deviceId = std::to_string(deviceIdNum);
        std::vector<OVERLAP_INFO> timeInfoList; // 包含computing,Communication 覆盖数据
        QueryTaskTimeInfo(true, timeInfoList, deviceId);
        QueryTaskTimeInfo(false, timeInfoList, deviceId);
        if (timeInfoList.empty()) {
            continue;
        }
        std::sort(timeInfoList.begin(), timeInfoList.end(), std::less<OVERLAP_INFO>());
        const std::vector<OVERLAP_INFO> overlapInfoList = BuildOverlapInfoList(timeInfoList, deviceId);
        if (!InsertOverlapAnalysisInfo(timeInfoList, deviceId) ||
            !InsertOverlapAnalysisInfo(overlapInfoList, deviceId)) {
            Server::ServerLog::Error("Failed to generate overlap analysis.");
            return false;
        }
        Server::ServerLog::Info("Successfully generated overlap analysis for device: ", deviceId);
    }
    return true;
}

bool DbTraceDataBase::InsertOverlapAnalysisInfo(
    const std::vector<OVERLAP_INFO> &overlapInfoList, const std::string &rankId) {
    std::lock_guard<std::recursive_mutex> lockGuard(mutex);
    if (!insertOverlapStmt) {
        ServerLog::Error("Failed to InsertOverlap due to invalid pointer.");
        return false;
    }
    size_t size = overlapInfoList.size();
    size_t count = size / cacheSize;
    bool result = true;
    for (size_t index = 0; index <= count; ++index) {
        size_t start = index * cacheSize;
        size_t length = cacheSize;
        if (size - start < cacheSize) {
            length = size - start;
        }
        if (!StartTransaction()) {
            ServerLog::Error("Failed to start Transaction.");
            return false;
        }
        for (size_t tmpIndex = start; tmpIndex < start + length; tmpIndex++) {
            insertOverlapStmt->Reset();
            insertOverlapStmt->BindParams(rankId, overlapInfoList[tmpIndex].startNs, overlapInfoList[tmpIndex].endNs,
                overlapInfoList[tmpIndex].type);
            if (!insertOverlapStmt->Execute()) {
                ServerLog::Error("Failed to InsertOverlap");
                result = false;
                break;
            }
        }
        if (!EndTransaction()) {
            ServerLog::Error("Failed to end Transaction.");
            return false;
        }
    }
    return result;
}

bool DbTraceDataBase::QueryRankOverlapInput(const std::string &deviceId, RANK_OVERLAP_INPUT &input)
{
    std::lock_guard<std::recursive_mutex> lockGuard(mutex);
    input = {};
    if (!CheckTableExist(TABLE_TASK)) {
        return false;
    }

    auto queryIntervals = [this, &deviceId](const std::string &sql, bool bindDevice,
                              int64_t type, std::vector<OVERLAP_INFO> &result) {
        sqlite3_stmt *statement = nullptr;
        if (sqlite3_prepare_v2(db, sql.c_str(), -1, &statement, nullptr) != SQLITE_OK) {
            sqlite3_finalize(statement);
            return false;
        }
        if (bindDevice) {
            sqlite3_bind_text(statement, bindStartIndex, deviceId.c_str(), static_cast<int>(deviceId.size()),
                SQLITE_TRANSIENT);
        }
        while (sqlite3_step(statement) == SQLITE_ROW) {
            const int64_t startNs = sqlite3_column_int64(statement, 0);
            const int64_t endNs = sqlite3_column_int64(statement, 1);
            if (endNs > startNs) {
                result.emplace_back(startNs, endNs, type);
            }
        }
        sqlite3_finalize(statement);
        return true;
    };

    if (CheckTableExist(TABLE_COMPUTE_TASK_INFO)) {
        const std::string computeSql = "SELECT main.startNs, main.endNs FROM " + TABLE_TASK +
            " main INNER JOIN " + TABLE_COMPUTE_TASK_INFO +
            " info ON info.globalTaskId = main.globalTaskId WHERE main.deviceId = ?";
        if (!queryIntervals(computeSql, true, 0, input.computing)) {
            return false;
        }
    }
    if (CheckTableExist(TABLE_COMMUNICATION_OP)) {
        const bool hasDeviceId = CheckColumnExist(TABLE_COMMUNICATION_OP, "deviceId");
        std::string communicationSql = "SELECT startNs, endNs FROM " + TABLE_COMMUNICATION_OP;
        if (hasDeviceId) {
            communicationSql += " WHERE deviceId = ?";
        }
        if (!queryIntervals(communicationSql, hasDeviceId, 1, input.communication)) {
            return false;
        }
    }

    sqlite3_stmt *taskStatement = nullptr;
    const std::string taskSql = "SELECT MIN(startNs), MAX(endNs) FROM " + TABLE_TASK +
        " WHERE deviceId = ? AND endNs > startNs";
    if (sqlite3_prepare_v2(db, taskSql.c_str(), -1, &taskStatement, nullptr) != SQLITE_OK) {
        sqlite3_finalize(taskStatement);
        return false;
    }
    sqlite3_bind_text(taskStatement, bindStartIndex, deviceId.c_str(), static_cast<int>(deviceId.size()),
        SQLITE_TRANSIENT);
    if (sqlite3_step(taskStatement) == SQLITE_ROW && sqlite3_column_type(taskStatement, 0) != SQLITE_NULL &&
        sqlite3_column_type(taskStatement, 1) != SQLITE_NULL) {
        input.taskSpan = std::make_pair(sqlite3_column_int64(taskStatement, 0), sqlite3_column_int64(taskStatement, 1));
    }
    sqlite3_finalize(taskStatement);
    return input.taskSpan.has_value() && (!input.computing.empty() || !input.communication.empty());
}

bool DbTraceDataBase::ReplaceOverlapAnalysisForDevice(
    const std::string &deviceId, const std::vector<OVERLAP_INFO> &rows)
{
    std::lock_guard<std::recursive_mutex> lockGuard(mutex);
    if (!ExecSql("CREATE TABLE IF NOT EXISTS OVERLAP_ANALYSIS (id INTEGER PRIMARY KEY AUTOINCREMENT, "
                 "deviceId INTEGER, startNs INTEGER, endNs INTEGER, type INTEGER);")) {
        return false;
    }
    if (!StartTransaction()) {
        return false;
    }
    sqlite3_stmt *deleteStatement = nullptr;
    sqlite3_stmt *insertStatement = nullptr;
    bool success = sqlite3_prepare_v2(db, "DELETE FROM OVERLAP_ANALYSIS WHERE deviceId = ?", -1,
                       &deleteStatement, nullptr) == SQLITE_OK;
    if (success) {
        sqlite3_bind_text(deleteStatement, bindStartIndex, deviceId.c_str(), static_cast<int>(deviceId.size()),
            SQLITE_TRANSIENT);
        success = sqlite3_step(deleteStatement) == SQLITE_DONE;
    }
    sqlite3_finalize(deleteStatement);

    std::vector<OVERLAP_INFO> orderedRows = rows;
    std::sort(orderedRows.begin(), orderedRows.end(), [](const auto &left, const auto &right) {
        if (left.startNs != right.startNs) return left.startNs < right.startNs;
        if (left.endNs != right.endNs) return left.endNs < right.endNs;
        return left.type < right.type;
    });
    if (success) {
        success = sqlite3_prepare_v2(db,
            "INSERT INTO OVERLAP_ANALYSIS(deviceId,startNs,endNs,type) VALUES(?,?,?,?)", -1,
            &insertStatement, nullptr) == SQLITE_OK;
    }
    for (const auto &row : orderedRows) {
        if (!success) {
            break;
        }
        sqlite3_reset(insertStatement);
        sqlite3_clear_bindings(insertStatement);
        sqlite3_bind_text(insertStatement, 1, deviceId.c_str(), static_cast<int>(deviceId.size()), SQLITE_TRANSIENT);
        sqlite3_bind_int64(insertStatement, 2, row.startNs);
        sqlite3_bind_int64(insertStatement, 3, row.endNs);
        sqlite3_bind_int64(insertStatement, 4, row.type);
        success = sqlite3_step(insertStatement) == SQLITE_DONE;
    }
    sqlite3_finalize(insertStatement);
    if (!success) {
        RollbackTransaction();
        return false;
    }
    if (!EndTransaction()) {
        RollbackTransaction();
        return false;
    }
    return true;
}

void DbTraceDataBase::QueryTaskTimeInfo(
    bool isComputing, std::vector<OVERLAP_INFO> &timeInfoList, const std::string &deviceId) {
    std::string sql;
    bool isUniqueDevice = TraceDatabaseHelper::IsDeviceIdUnique(path);
    if (isComputing) {
        sql = "select startNs, endNs from TASK main join COMPUTE_TASK_INFO info "
              " on info.globalTaskId = main.globalTaskId where deviceId=? and startNs != endNs order by startNs, endNs";
    } else {
        sql = "select op.startNs, op.endNs from COMMUNICATION_OP op ";
        if (!isUniqueDevice) {
            sql += " where op.deviceId=? ";
        }
        sql += " group by opId  order by op.startNs, op.endNs";
    }
    auto stmt = CreatPreparedStatement();
    try {
        auto resultSet = (!isComputing && isUniqueDevice) ? TraceDatabaseHelper::ExecuteQuery(stmt, sql)
                                                          : TraceDatabaseHelper::ExecuteQuery(stmt, sql, deviceId);
        OVERLAP_INFO curInfo{};
        bool hasCurInfo = false;
        while (resultSet->Next()) { // Computing = 0, Communication = 1
            auto info = OVERLAP_INFO(resultSet->GetInt64("startNs"), resultSet->GetInt64("endNs"), isComputing ? 0 : 1);
            if (!hasCurInfo) {
                curInfo = info;
                hasCurInfo = true;
            } else if (info.startNs <= curInfo.endNs) {
                curInfo.endNs = std::max(info.endNs, curInfo.endNs);
            } else {
                timeInfoList.emplace_back(curInfo);
                curInfo = info;
            }
        }
        if (hasCurInfo) {
            timeInfoList.emplace_back(curInfo);
        }
    } catch (DatabaseException &e) {
        ServerLog::Error("Query task time info fail, ", e.What());
        return;
    }
}

bool DbTraceDataBase::UpdateWaitTime(std::function<bool()> cancelled) {
    if (cancelled && cancelled()) { return false; }
    // 排序游标使用独立读连接，避免批次间其他事务提交后，旧读快照无法升级为写事务。
    std::unique_lock<std::recursive_mutex> exclusive(mutex, std::defer_lock);
    std::unique_ptr<sqlite3, decltype(&sqlite3_close_v2)> reader(nullptr, sqlite3_close_v2);
    std::unique_ptr<SqlitePreparedStatement> stmt;
    const char *filename = sqlite3_db_filename(db, "main");
    if (filename != nullptr && *filename != '\0' && sqlite3_get_autocommit(db)) {
        auto journal = CreatPreparedStatement("PRAGMA main.journal_mode");
        auto mode = journal ? journal->ExecuteQuery() : nullptr;
        if (mode && mode->Next() && mode->GetString(static_cast<int>(0)) == "wal") {
            sqlite3 *handle = nullptr;
            int rc = sqlite3_open_v2(filename, &handle, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, nullptr);
            reader.reset(handle);
            if (rc == SQLITE_OK) {
                // 仅给独立读连接设置取消回调，避免覆盖池化连接的回调。
                if (cancelled) {
                    sqlite3_progress_handler(handle, 4096, [](void *context) -> int {
                        return (*static_cast<const std::function<bool()> *>(context))() ? 1 : 0;
                    }, &cancelled);
                }
                auto query = std::make_unique<SqlitePreparedStatement>(reader.get());
                if (query->Prepare(FULL_DB_UPDATE_TIME)) {
                    stmt = std::move(query);
                }
            }
        }
    }
    if (!stmt) {
        // 内存库和连接私有临时表仍需使用原连接。
        exclusive.lock();
        stmt = CreatPreparedStatement(FULL_DB_UPDATE_TIME);
    }
    auto updateComputeStmt = CreatPreparedStatement("UPDATE COMPUTE_TASK_INFO SET waitNs = ? WHERE ROWID = ?;");
    auto updateCommunicationStmt = CreatPreparedStatement("UPDATE COMMUNICATION_OP SET waitNs = ? WHERE ROWID = ?;");
    if (stmt == nullptr || updateComputeStmt == nullptr || updateCommunicationStmt == nullptr) {
        ServerLog::Error("Update wait time, fail to prepare sql.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Update wait time. failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    std::map<int64_t, int64_t> prevTime;
    std::vector<WAIT_TIME> batch;
    batch.reserve(cacheSize);
    auto flush = [&]() {
        return UpdateTaskInfoWaitTime(updateComputeStmt, updateCommunicationStmt, batch, cancelled);
    };
    while (resultSet->Next()) {
        // 两段查询的列顺序均为设备、开始时间、结束时间、类型和行号。
        const auto startNs = resultSet->GetInt64(1);
        auto &previous = prevTime.try_emplace(resultSet->GetInt32(0), startNs).first->second;
        const auto waitNs = startNs > previous ? startNs - previous : 0;
        previous = resultSet->GetInt64(2);
        batch.push_back({waitNs, resultSet->GetInt64(4), resultSet->GetString(3)});
        if (batch.size() == cacheSize) {
            if (!flush()) {
                return false;
            }
            batch.clear();
        }
    }
    return resultSet->GetErrorCode() == SQLITE_DONE && !(cancelled && cancelled()) && (batch.empty() || flush());
}

bool DbTraceDataBase::UpdateTaskInfoWaitTime(std::unique_ptr<SqlitePreparedStatement> &updateComputeStmt,
    std::unique_ptr<SqlitePreparedStatement> &updateCommunicationStmt, const std::vector<WAIT_TIME> &batch,
    const std::function<bool()> &cancelled) {
    std::lock_guard<std::recursive_mutex> lockGuard(mutex);
    if (!StartTransaction()) {
        ServerLog::Error("Failed to start Transaction.");
        return false;
    }
    for (const auto &item : batch) {
        if (cancelled && cancelled()) {
            RollbackTransaction();
            return false;
        }
        std::unique_ptr<SqlitePreparedStatement> &refStmt =
            item.type == "compute" ? updateComputeStmt : updateCommunicationStmt;
        refStmt->Reset();
        refStmt->BindParams(item.waitTime, item.id);
        if (!refStmt->Execute()) {
            ServerLog::Error("Failed to update task info wait time");
            RollbackTransaction();
            return false;
        }
    }
    if (cancelled && cancelled()) {
        RollbackTransaction();
        return false;
    }
    if (!EndTransaction()) {
        ServerLog::Error("Failed to end update task info wait time.");
        RollbackTransaction();
        return false;
    }
    return true;
}

std::unordered_map<std::string, std::string> DbTraceDataBase::QueryRankIdAndDeviceMap() {
    std::unordered_map<std::string, std::string> rankAndDeviceMap;
    sqlite3_stmt *stmt = nullptr;
    std::string sql;
    FileType type = DataBaseManager::Instance().GetFileType(path);
    if (type == FileType::MS_PROF || !CheckTableDataInvalid(TABLE_PYTORCH_INFO)) {
        return rankAndDeviceMap;
    } else if (type == FileType::PYTORCH) {
        sql = "SELECT DISTINCT deviceId, rankId FROM " + TABLE_PYTORCH_INFO;
    }
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error("Failed to query rank id device map. Msg: ", sqlite3_errmsg(db), " ", result);
        sqlite3_finalize(stmt);
        return rankAndDeviceMap;
    }

    // PyTorch多Device场景，map实际保存deviceId到自身的映射，其它场景保存rankId到deviceId的映射
    // NPU_INFO表除了纯Host数据没有，其它场景保证有，它的id列保存了所有的deviceId
    bool isMultiDevice = TraceDatabaseHelper::GetDeviceIdList(path).size() > 1;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        std::string deviceId = sqlite3_column_string(stmt, resultStartIndex);
        std::string rankId = sqlite3_column_string(stmt, resultStartIndex + 1);
        // rankId存在多个映射值时取较大值，为-1时丢弃
        if (deviceId == "-1") {
            continue;
        }
        if (isMultiDevice) {
            rankId = deviceId;
        }
        rankAndDeviceMap[rankId] = StringUtil::StrNumMax(deviceId, rankAndDeviceMap[rankId]);
    }
    sqlite3_finalize(stmt);
    return rankAndDeviceMap;
}

std::string DbTraceDataBase::GetDeviceId(const std::string &rankIdWithHost) {
    auto hostStr = QueryHostInfo();
    auto rankAndDeviceMap = QueryRankIdAndDeviceMap();
    std::string realRankId = rankIdWithHost;
    const std::string baselinePrefix = "Baseline_";
    if (StringUtil::StartWith(realRankId, baselinePrefix)) {
        realRankId = realRankId.substr(baselinePrefix.length());
    }
    if (!hostStr.empty() && StringUtil::StartWith(realRankId, hostStr)) {
        realRankId = realRankId.substr(hostStr.length());
    }
    if (rankAndDeviceMap.count(realRankId) > 0) {
        return rankAndDeviceMap[realRankId];
    }

    const std::string mappedDeviceId = Timeline::DataBaseManager::Instance()
        .FindDeviceIdByFileIdAndRankId(path, rankIdWithHost);
    if (!mappedDeviceId.empty()) {
        return mappedDeviceId;
    }

    return realRankId;
}

std::string DbTraceDataBase::QueryHostInfo() { return DbTraceDataBase::QueryHostInfoWithHostPath(hostPath); }

std::string DbTraceDataBase::QueryRawHostInfo() {
    if (!CheckTableDataInvalid(TABLE_HOST_INFO)) {
        return {};
    }
    const std::string sql =
        "SELECT DISTINCT hostName || hostUid || '' AS host FROM " + TABLE_HOST_INFO + " LIMIT 2";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare raw host info statement.");
        return {};
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr || !resultSet->Next()) {
        return {};
    }
    const std::string candidate = resultSet->GetString("host");
    if (candidate.empty() || resultSet->Next() || resultSet->GetErrorCode() != SQLITE_DONE) {
        return {};
    }
    return candidate;
}

std::string DbTraceDataBase::QueryHostInfoWithHostPath(const std::string &path) {
    if (!host.empty() || !CheckTableDataInvalid(TABLE_HOST_INFO)) {
        return host;
    }
    std::string sql = "select hostName||hostUid||'' as host from " + TABLE_HOST_INFO;
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        sqlite3_finalize(stmt);
        return host;
    }

    if (sqlite3_step(stmt) == SQLITE_ROW) {
        host = sqlite3_column_string(stmt, resultStartIndex);
    }
    sqlite3_finalize(stmt);

    sqlite3_stmt *timeStmt = nullptr;
    std::string timeSql = "SELECT startTimeNs, endTimeNs FROM " + TABLE_SESSION_TIME_INFO;
    int timeResult = sqlite3_prepare_v2(db, timeSql.c_str(), -1, &timeStmt, nullptr);
    if (timeResult != SQLITE_OK) {
        Server::ServerLog::Error(" Msg: ", sqlite3_errmsg(db), " ", result);
        sqlite3_finalize(timeStmt);
        host = host + " ";
        return host;
    }
    int64_t startTime = 0;
    int64_t endTime = 0;
    while (sqlite3_step(timeStmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        startTime = sqlite3_column_int64(timeStmt, col++);
        endTime = sqlite3_column_int64(timeStmt, col++);
    }
    sqlite3_finalize(timeStmt);
    host = CollectionTimeService::Instance().ComputeMarkHost(host, path, startTime, endTime);
    return host;
}

std::vector<std::string> DbTraceDataBase::QueryRankId() {
    if (!rankIds.empty()) {
        return rankIds;
    }
    if (IsThreadingAnalysisDatabase() && !HasStandardTimelineData()) {
        rankIds.emplace_back("Threading");
        return rankIds;
    }
    sqlite3_stmt *stmt = nullptr;
    std::string sql;
    FileType type = DataBaseManager::Instance().GetFileType(path);
    if (type == FileType::MS_PROF) {
        sql = "SELECT id FROM " + TABLE_NPU_INFO;
    } else if (type == FileType::PYTORCH) {
        if (CheckTableDataInvalid(TABLE_PYTORCH_INFO)) {
            sql = "SELECT DISTINCT rankId FROM " + TABLE_PYTORCH_INFO;
        } else {
            sql = "SELECT DISTINCT id FROM " + TABLE_NPU_INFO;
        }
    }
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error("Failed to get Statistic Num. Msg: ", sqlite3_errmsg(db), " ", result);
        sqlite3_finalize(stmt);
        rankIds.emplace_back(path);
        return rankIds;
    }

    while (sqlite3_step(stmt) == SQLITE_ROW) {
        std::string id = sqlite3_column_string(stmt, resultStartIndex);
        rankIds.emplace_back(id);
    }
    sqlite3_finalize(stmt);
    if (rankIds.empty()) {
        rankIds.emplace_back(path);
    }
    return rankIds;
}

bool DbTraceDataBase::CheckTableDataInvalid(std::string tableName) {
    if (!CheckTableExist(tableName)) {
        return false;
    }
    sqlite3_stmt *stmt = nullptr;
    std::string sql = "  SELECT COUNT(*) FROM " + tableName;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error("Failed to get Memory Data. Msg: ", sqlite3_errmsg(db), " ", result);
        sqlite3_finalize(stmt);
        return false;
    }
    int64_t count = 0;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        count = sqlite3_column_int64(stmt, resultStartIndex);
    }
    sqlite3_finalize(stmt);
    return count != 0;
}

bool DbTraceDataBase::OpenDb(const std::string &dbPath, bool clearAllTable) {
    this->hostPath = DbTraceDataBase::GetHostPath(dbPath);
    return Database::OpenDb(dbPath, clearAllTable) && QueryMetaVersion() && SetConfig();
}

bool DbTraceDataBase::AddCommunicationOpDeviceIdColumnIfNotExists() {
    if (!CheckTableExist(TABLE_COMMUNICATION_OP) || CheckColumnExist(TABLE_COMMUNICATION_OP, "deviceId")) {
        return true;
    }
    std::lock_guard<std::recursive_mutex> lock(mutex);
    if (!ExecSql("ALTER TABLE " + TABLE_COMMUNICATION_OP + " ADD COLUMN deviceId INTEGER;")) {
        ServerLog::Error("Failed to add deviceId column to table ", TABLE_COMMUNICATION_OP);
        return false;
    }
    const std::string sql =
        "UPDATE COMMUNICATION_OP AS op SET deviceId = ("
        "SELECT task.deviceId FROM COMMUNICATION_TASK_INFO info "
        "JOIN TASK task ON task.globalTaskId = info.globalTaskId "
        "WHERE info.opId = op.opId LIMIT 1) WHERE op.deviceId IS NULL;";
    if (!ExecSql(sql)) {
        ServerLog::Error("Failed to initialize deviceId column of table ", TABLE_COMMUNICATION_OP);
        return false;
    }
    return true;
}

std::string DbTraceDataBase::GetHostPath(const std::string &filePath) {
    if (std::empty(filePath)) {
        return "";
    }
    std::string leavePath = filePath;
    std::vector<std::string> pathList = FileUtil::SplitFilePath(leavePath);

    std::string result;
    // 查找第一个出现的以 "PROF_" 开头或以 "_ascend_pt" 或 "_ascend_ms" 结尾的部分
    for (const auto &fileStr : pathList) {
        if (StringUtil::StartWith(fileStr, "PROF_") || StringUtil::EndWith(fileStr, "_ascend_pt") ||
            StringUtil::EndWith(fileStr, "_ascend_ms")) {
            return result;
        }
        result += fileStr + FILE_SEPARATOR;
    }
    // 不存在以 "PROF_" 开头或以 "_ascend_pt" 或 "_ascend_ms" 结尾的部分，则认为没找到 hostPath，返回空字符串
    return "";
}

bool DbTraceDataBase::InitConnectionCats() {
    if (!Timeline::ImportArtifactStore::CreateConnectionCategories(*this)) {
        return false;
    }
    // 与其他类别一样在解析时生成；旧解析状态失效后只重建 Graph，不删除其他类别。
    if (!InitHostToDeviceGraphConnectionCats(true)) {
        ServerLog::Warn("Failed to initialize Graph connection categories; existing categories remain available.");
    }
    return true;
}

bool DbTraceDataBase::InitHostToDeviceGraphConnectionCats(bool refresh) {
    // 同一数据库的连接共用 mutex，避免并发补建；结果存数据库，不依赖某个连接对象的生命周期。
    std::lock_guard<std::recursive_mutex> lock(mutex);
    if (!CheckTableExist(TABLE_CONNECTION_CATS)) {
        return false;
    }
    if (!refresh && CheckValueFromStatusInfoTable(GRAPH_CONNECTION_CATEGORY, FINISH_STATUS)) {
        return true;
    }
    // 刷新失败后不能保留旧的完成标记，否则后续加载会错误跳过重试。
    if (!UpdateValueIntoStatusInfoTable(GRAPH_CONNECTION_CATEGORY, NOT_FINISH_STATUS) ||
        !ExecSql("SAVEPOINT graph_connection_categories")) {
        return false;
    }
    const std::string insertSql =
        "INSERT INTO connectionCats(connectionId, cat) SELECT DISTINCT task.connectionId, 'HostToDevice(Graph)'" +
        MODEL_EXECUTE_FLOW_FROM_SQL;
    // 替换 Graph 记录和完成标记必须同时提交。零条匹配也记完成，失败则保留原缓存并允许重试。
    const bool success = ExecSql("DELETE FROM connectionCats WHERE cat = 'HostToDevice(Graph)'") &&
        ExecSql(insertSql) && UpdateValueIntoStatusInfoTable(GRAPH_CONNECTION_CATEGORY, FINISH_STATUS);
    if (success && ExecSql("RELEASE SAVEPOINT graph_connection_categories")) {
        return true;
    }
    ExecSql("ROLLBACK TO SAVEPOINT graph_connection_categories");
    ExecSql("RELEASE SAVEPOINT graph_connection_categories");
    return false;
}

std::string DbTraceDataBase::GetStringCacheValue(const std::string &path, const std::string &key) {
    std::shared_lock lock(stringsMutex);
    const auto cache = stringsCache.find(path);
    if (cache == stringsCache.end()) { return key; }
    const auto &values = cache->second->values;
    const auto value = values.find(key);
    return value == values.end() ? key : value->second;
}

void DbTraceDataBase::ClearStringsCache() {
    std::unique_lock lock(stringsMutex);
    stringsCache.clear();
}

void DbTraceDataBase::InitStringsCache() {
    std::lock_guard<std::recursive_mutex> dbLock(mutex);
    std::shared_ptr<StringCache> cache;
    {
        std::unique_lock lock(stringsMutex);
        auto &entry = stringsCache[path];
        if (!entry) { entry = std::make_shared<StringCache>(); }
        if (entry->loaded) { return; }
        cache = entry;
    }
    auto sql = "select id, value from STRING_IDS";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Init strings cache. Failed to prepare sql.", sqlite3_errmsg(db));
        return;
    }
    auto result = stmt->ExecuteQuery();
    if (result == nullptr) {
        ServerLog::Error("Init strings cache. Failed to get result set.", stmt->GetErrorMessage());
        return;
    }
    // 读完再发布，避免其他卡等待扫描或读到不完整的字典。
    std::map<std::string, std::string> values;
    while (result->Next()) { values.emplace(result->GetString(0), result->GetString(1)); }
    if (result->GetErrorCode() != SQLITE_DONE) { return; }
    std::unique_lock lock(stringsMutex);
    const auto current = stringsCache.find(path);
    if (current == stringsCache.end() || current->second != cache || cache->loaded) { return; }
    values.merge(cache->values);
    cache->values.swap(values);
    cache->loaded = true;
}

void DbTraceDataBase::InitMetaDataInfo() {
    if (CheckTableExist(TABLE_META_DATA)) {
        std::string groupInfoStr = QueryValueFromMetaDataByName("parallel_group_info");
        auto groupInfoList = MetaDataParser::ParserParallelGroupInfoByText(groupInfoStr);
        MetaDataCacheManager::Instance().AddParallelGroupInfo(groupInfoList);
    }
}

void DbTraceDataBase::CreateTemporaryTable() {
    std::lock_guard<std::recursive_mutex> lock(mutex);
    // 初始化所有全量查询功能需要的表，空表不影响展示，方便sql扩展
    for (const auto &item : FULL_DB_TABLE_MAP) {
        if (!CheckTableExist(item.first)) {
            ExecSql(item.second);
        }
    }
}

void DbTraceDataBase::AddHelperColumnsAndSetStatus() {
    std::lock_guard<std::recursive_mutex> lock(mutex);
    const bool isVersionChange = IsDatabaseVersionChange();
    if (isVersionChange && isExistTask && isExistComputeTask && isExistCommOp && !isExistPytorch && !isExistCANN &&
        !isExistDpu && Timeline::ImportArtifactStore::CanReuseMonitorImport(*this) &&
        CheckColumnExist(TABLE_TASK, "depth") && (!isExistMstx || CheckColumnExist(TABLE_MSTX_EVENTS, "depth")) &&
        CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "gridDim") && CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "blockDim") &&
        CheckColumnExist(TABLE_COMMUNICATION_OP, "opConnectionId")) {
        return;
    }
    bool addedDepthColumn = false;
    auto ensureDepthColumn = [&](bool exists, const std::string &table, bool reset = true) {
        if (!exists) { return; }
        if (!CheckColumnExist(table, std::string(PytorchApiColumn::DEPTH))) {
            // 新增可空列默认读为 NULL，无需重写已有记录。
            addedDepthColumn = ExecSql("ALTER TABLE " + table + " ADD depth INTEGER") || addedDepthColumn;
        } else if (isVersionChange && reset) {
            // 重建覆盖两个 PyTorch 分区以及无 MSTX 时的全部 TASK。
            if ((table == TABLE_API || (table == TABLE_TASK && !isExistMstx)) &&
                Timeline::OperatorDepthPersistenceService::CanOverwriteDepth(*this, table)) { return; }
            ExecSql("UPDATE " + table + " SET depth = NULL");
        }
    };
    ensureDepthColumn(isExistTask, TABLE_TASK);
    ensureDepthColumn(isExistMstx, TABLE_MSTX_EVENTS);
    ensureDepthColumn(isExistPytorch, TABLE_API);
    ensureDepthColumn(isExistCANN, TABLE_CANN_API, false);
    ensureDepthColumn(isExistDpu, TABLE_DPU_TASK);
    if (!isVersionChange) {
        if (addedDepthColumn) {
            UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
        } else if (Timeline::DbSidecar::Applies(*this)) {
            // 先校验深度，避免 UpdateStartTime 用旧结果重建缓存。
            Timeline::ImportArtifactStore::InvalidateDepthIfChanged(*this);
        }
        return;
    }

    // FEAT: 上游数据库可能已提供 OVERLAP_ANALYSIS 表，需要检测数据来源以决定是否跳过本地生成
    // 检测逻辑分两阶段：
    // 1. 优先读取 OVERLAP_ANALYSIS_SOURCE 持久标记（版本变更后仍保留，因为不在 DB_STATUS_LIST 中）
    //    - "UPSTREAM": 上游提供，跳过建表和生成
    //    - "LOCAL": 本地生成，走原有逻辑
    // 2. 首次检测（SOURCE 为空时）：表存在且 OVERLAP_ANALYSIS_UNIT 也为空 → 上游提供
    //    不变式：本地创建表时必定同时写入 UNIT 记录，因此"有表且无 UNIT 记录"说明表不是我们创建的
    bool isUpstreamOverlapAnalysis = false;
    if (CheckTableExist(TABLE_OVERLAP_ANALYSIS)) {
        std::string source = GetValueFromStatusInfoTable(OVERLAP_ANALYSIS_SOURCE);
        if (source == OVERLAP_ANALYSIS_SOURCE_UPSTREAM) {
            // 阶段1: 持久标记为 UPSTREAM，版本变更后仍能正确识别，此时无需再检测 UNIT，之后的逻辑不会重新生成 OVERLAP_ANALYSIS 表
            isUpstreamOverlapAnalysis = true;
        } else if (source.empty()) {
            // 阶段2: 首次检测，SOURCE 为空说明是旧版本或新上游数据
            std::string status = GetValueFromStatusInfoTable(OVERLAP_ANALYSIS_UNIT);
            if (status.empty()) {
                // UNIT 为空：我们从未处理过此表 → 判断为上游提供的
                // （旧版本生成OVERLAP_ANALYSIS 表后再导入， UNIT 一定为 FINISH 非空，不会误判为新上游数据）
                isUpstreamOverlapAnalysis = true;
            }
        }
    }

    // 只要TASK表或者COMMUNICATION_OP表存在，展示覆盖分析，TASK表反映计算信息，COMMUNICATION_OP表反映通信信息
    // FEAT: 上游已提供 OVERLAP_ANALYSIS 表时跳过建表，避免重复创建
    if ((isExistTask || isExistCommOp) && !isUpstreamOverlapAnalysis) {
        ExecSql(" create table if not exists OVERLAP_ANALYSIS (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                " deviceId integer, startNs integer, endNs integer, type integer);");
    }
    AddColumns2Table(isExistPytorch, TABLE_API, "type", "integer");
    AddColumns2Table(isExistComputeTask, TABLE_COMPUTE_TASK_INFO, "waitNs", "INTEGER");
    AddColumns2Table(isExistComputeTask, TABLE_COMPUTE_TASK_INFO, "gridDim", "INTEGER");
    AddColumns2Table(isExistComputeTask, TABLE_COMPUTE_TASK_INFO, "blockDim", "INTEGER");
    AddColumns2Table(isExistCommOp, TABLE_COMMUNICATION_OP, "waitNs", "integer");
    AddColumns2Table(isExistCommOp, TABLE_COMMUNICATION_OP, "opConnectionId", "TEXT");
    for (const auto &status : DB_STATUS_LIST) {
        if (status == OVERLAP_ANALYSIS_UNIT) {
            if (isUpstreamOverlapAnalysis) {
                // 上游提供时直接标记为 FINISH，ParseUnit 幂等检查会跳过，不会执行 GenerateOverlapAnalysis()
                UpdateValueIntoStatusInfoTable(status, FINISH_STATUS);
                // 持久化数据来源标记，供版本变更后仍能正确识别来源
                // OVERLAP_ANALYSIS_SOURCE 不在 DB_STATUS_LIST 中
                UpdateValueIntoStatusInfoTable(OVERLAP_ANALYSIS_SOURCE, OVERLAP_ANALYSIS_SOURCE_UPSTREAM);
            } else if (isExistTask || isExistCommOp) {
                // 非上游提供，是旧数据，有数据可执行，需要我们执行 GenerateOverlapAnalysis()
                UpdateValueIntoStatusInfoTable(status, NOT_FINISH_STATUS);
                // 设为本地修改
                UpdateValueIntoStatusInfoTable(OVERLAP_ANALYSIS_SOURCE, OVERLAP_ANALYSIS_SOURCE_LOCAL);
            } else {
                // 非上游提供，是旧数据，无数据可执行，走原逻辑，设为 NOT_FINISH_STATUS
                UpdateValueIntoStatusInfoTable(status, NOT_FINISH_STATUS);
            }
            continue;
        }
        UpdateValueIntoStatusInfoTable(status, NOT_FINISH_STATUS);
    }
    UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
}

bool DbTraceDataBase::InitStmt() {
    if (initStmt) {
        return true;
    }
    std::string sql;
    if (CheckTableExist(TABLE_TASK)) {
        sql = "UPDATE " + TABLE_TASK + " set depth = ? where ROWID = ?";
        updateTaskDepthStmt = CreatPreparedStatement(sql);
        if (updateTaskDepthStmt == nullptr) {
            ServerLog::Error("Failed to prepare update task depth statement.");
            return false;
        }
    }
    // 只要TASK表或者COMMUNICATION_OP表存在，展示覆盖分析，TASK表反映计算信息，COMMUNICATION_OP表反映通信信息
    if (CheckTableExist(TABLE_TASK) || CheckTableExist(TABLE_COMMUNICATION_OP)) {
        sql = "INSERT INTO " + TABLE_OVERLAP_ANALYSIS + " (deviceId, startNs, endNs, type) VALUES (?,?,?,?)";
        insertOverlapStmt = CreatPreparedStatement(sql);
        if (insertOverlapStmt == nullptr) {
            ServerLog::Error("Failed to prepare insert overlap statement.");
            return false;
        }
    }
    if (CheckTableExist(TABLE_API)) {
        sql = "UPDATE " + TABLE_API + " set depth = ? where ROWID = ?";
        updateApiDepthStmt = CreatPreparedStatement(sql);
        if (updateApiDepthStmt == nullptr) {
            ServerLog::Error("Failed to prepare update api depth statement.");
            return false;
        }
    }
    if (CheckTableExist(TABLE_CANN_API)) {
        sql = "UPDATE " + TABLE_CANN_API + " set depth = ? where ROWID = ?";
        updateCANNApiDepthStmt = CreatPreparedStatement(sql);
        if (updateCANNApiDepthStmt == nullptr) {
            ServerLog::Error("Failed to prepare update cann api depth statement.");
            return false;
        }
    }
    if (CheckTableExist(TABLE_MSTX_EVENTS)) {
        sql = "UPDATE " + TABLE_MSTX_EVENTS + " set depth = ? where ROWID = ?";
        updateMstxDepthStmt = CreatPreparedStatement(sql);
        if (updateMstxDepthStmt == nullptr) {
            ServerLog::Error("Failed to prepare update MSTX depth statement.");
            return false;
        }
    }
    initStmt = true;
    return true;
}

bool DbTraceDataBase::SetConfig() {
    if (!Database::SetConfig()) {
        return false;
    }
    isExistPytorch = CheckTableExist(TABLE_API);
    isExistCANN = CheckTableExist(TABLE_CANN_API);
    isExistMstx = CheckTableExist(TABLE_MSTX_EVENTS);
    isExistCommOp = CheckTableExist(TABLE_COMMUNICATION_OP);
    isExistCcu = CheckTableExist(TABLE_CCU);
    isExistDpu = CheckTableExist(TABLE_DPU_TASK);
    isExistTask = CheckTableExist(TABLE_TASK);
    isExistComputeTask = CheckTableExist(TABLE_COMPUTE_TASK_INFO);
    // 临时表只在该数据库连接的生命周期内有效，连接断开后自动销毁
    CreateTemporaryTable();
    std::lock_guard<std::recursive_mutex> lock(mutex);
    return ExecSql("PRAGMA case_sensitive_like=1;");
}

void DbTraceDataBase::AddColumns2Table(
    const bool isExist, const std::string &tableName, const std::string &columnName, const std::string &columnType) {
    if (isExist && !CheckColumnExist(tableName, columnName)) {
        ExecSql("alter table " + tableName + " add column " + columnName + " " + columnType + ";");
    }
}

bool DbTraceDataBase::QueryHostMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    PROCESS_TYPE types[] = {PROCESS_TYPE::CANN_API, PROCESS_TYPE::API, PROCESS_TYPE::OSRT_API, PROCESS_TYPE::MS_TX,
        PROCESS_TYPE::PYTHON_GC};
    std::map<std::string, std::vector<MetaDataDto>> threadMap;
    const auto hostLanes = Timeline::DbSidecar::Prefix(*this) + "INSIGHT_IMPORT_RESULT_HOST_LANES";
    for (const auto &type : types) {
        auto typeName = ENUM_TO_STR(type).value_or("");
        std::unique_lock<std::recursive_mutex> lock(mutex);
        std::string sql, summary;
        switch (type) {
        case PROCESS_TYPE::CANN_API:
            summary = "SELECT e.name,a.globalTid,a.type,MAX(a.maxDepth) AS maxDepth "
                "FROM " + hostLanes + " a JOIN ENUM_API_TYPE e ON a.type=e.id WHERE a.kind=0 "
                "GROUP BY a.type,a.globalTid ORDER BY a.globalTid,a.type DESC";
            sql = QUERY_HOST_METADATA_CANN_SQL;
            break;
        case PROCESS_TYPE::API:
            summary = "SELECT 'PyTorch' AS name,globalTid,'pytorch' AS type,maxDepth "
                "FROM " + hostLanes + " WHERE kind=1 ORDER BY globalTid";
            sql = QUERY_HOST_METADATA_PYTORCH_SQL;
            break;
        case PROCESS_TYPE::OSRT_API:
            sql = QUERY_HOST_METADATA_OSRT_SQL;
            break;
        case PROCESS_TYPE::MS_TX:
            sql = QUERY_HOST_METADATA_MSTX_SQL;
            break;
        case PROCESS_TYPE::PYTHON_GC:
            sql = QUERY_HOST_METADATA_PYTHONGC_SQL;
            break;
        default:
            return false;
        }
        auto stmt = !summary.empty() && Timeline::ImportArtifactStore::HasHostLanes(*this) ?
            CreatPreparedStatement(summary) : nullptr;
        if (!stmt) {
            stmt = Timeline::ImportArtifactStore::Prepare(*this, typeName, sql);
        }
        try {
            auto resultSet = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
            if (resultSet == nullptr) {
                throw DatabaseException("Failed to load host metadata artifact.");
            }
            while (resultSet->Next()) {
                MetaDataDto metadata;
                metadata.pid = resultSet->GetString("globalTid");
                metadata.metaType = typeName;
                metadata.threadId = resultSet->GetString("type");
                metadata.threadName = resultSet->GetString("name");
                metadata.maxDepth = resultSet->GetInt32("maxDepth");
                threadMap[metadata.pid].emplace_back(metadata);
            }
        } catch (DatabaseException &e) {
            ServerLog::Error("Failed to query host metadata, MetaType: ", typeName, " reason: ", e.What());
        }
    }
    if (isExistPytorch || CheckTableExist(TABLE_API)) {
        std::unique_lock<std::recursive_mutex> lock(mutex);
        auto stmt = Timeline::ImportArtifactStore::HasHostLanes(*this) ?
            CreatPreparedStatement("SELECT globalTid FROM " + hostLanes + " WHERE kind=2") : nullptr;
        if (!stmt) {
            stmt = Timeline::ImportArtifactStore::Prepare(*this, "python_stack_threads",
                "SELECT DISTINCT globalTid FROM PYTORCH_API WHERE type = 50003");
        }
        auto resultSet = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        while (resultSet != nullptr && resultSet->Next()) {
            threadMap.try_emplace(resultSet->GetString("globalTid"));
        }
    }
    DealHostMetadata(fileId, metaData, threadMap);
    AddPythonStackMetadata(fileId, metaData);
    return true;
}

void DbTraceDataBase::AddPythonStackMetadata(const std::string &fileId,
    std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData)
{
    if (!isExistPytorch && !CheckTableExist(TABLE_API)) {
        return;
    }
    std::string sql = "SELECT globalTid, COALESCE(MAX(depth) + 1, 0) AS maxDepth FROM PYTORCH_API "
                      "WHERE type = 50003 GROUP BY globalTid";
    std::unique_lock<std::recursive_mutex> lock(mutex);
    auto stmt = Timeline::ImportArtifactStore::HasHostLanes(*this) ?
        CreatPreparedStatement("SELECT globalTid,maxDepth FROM " + Timeline::DbSidecar::Prefix(*this) +
            "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=2 ORDER BY globalTid")
        : nullptr;
    if (!stmt) { stmt = Timeline::ImportArtifactStore::Prepare(*this, "python_stack_depth", sql); }
    if (stmt == nullptr) {
        return;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        return;
    }
    std::map<std::string, uint32_t> pythonStackDepths;
    while (resultSet->Next()) {
        pythonStackDepths[resultSet->GetString("globalTid")] = resultSet->GetUint32("maxDepth");
    }
    if (pythonStackDepths.empty()) {
        return;
    }
    auto pythonStackMetaType = ENUM_TO_STR(PROCESS_TYPE::PYTHON_STACK).value_or("");
    auto pytorchMetaType = ENUM_TO_STR(PROCESS_TYPE::API).value_or("");
    auto cannMetaType = ENUM_TO_STR(PROCESS_TYPE::CANN_API).value_or("");
    auto isPytorchUnit = [&pytorchMetaType](const std::unique_ptr<Protocol::UnitTrack> &unit) {
        return unit != nullptr && unit->metaData.metaType == pytorchMetaType &&
            unit->metaData.threadId == Protocol::PYTHON_API_THREAD_ID;
    };
    auto isCannUnit = [&cannMetaType](const std::unique_ptr<Protocol::UnitTrack> &unit) {
        return unit != nullptr && unit->metaData.metaType == cannMetaType && unit->type == "label";
    };
    for (auto &process : metaData) {
        std::vector<std::unique_ptr<Protocol::UnitTrack>> processChildren;
        processChildren.reserve(process->children.size() + pythonStackDepths.size());
        for (auto &child : process->children) {
            std::unique_ptr<Protocol::UnitTrack> pythonStack;
            auto depthIt = pythonStackDepths.find(child->metaData.processId);
            if (depthIt != pythonStackDepths.end()) {
                pythonStack = GenerateBaseUnitTrack("thread", fileId, child->metaData.processId,
                    child->metaData.processName, pythonStackMetaType);
                pythonStack->metaData.threadId = Protocol::PYTHON_STACK_THREAD_ID_PREFIX + child->metaData.processId;
                pythonStack->metaData.threadName = "Python Stack " + child->metaData.threadId;
                pythonStack->metaData.maxDepth = depthIt->second;

                std::vector<std::unique_ptr<Protocol::UnitTrack>> beforePytorch;
                std::vector<std::unique_ptr<Protocol::UnitTrack>> afterPytorch;
                std::vector<std::unique_ptr<Protocol::UnitTrack>> cannUnits;
                std::unique_ptr<Protocol::UnitTrack> pytorchUnit;
                bool hasVisitedPytorch = false;
                for (auto &unit : child->children) {
                    if (isPytorchUnit(unit) && pytorchUnit == nullptr) {
                        pytorchUnit = std::move(unit);
                        hasVisitedPytorch = true;
                    } else if (isCannUnit(unit)) {
                        cannUnits.insert(cannUnits.end(), std::make_move_iterator(unit->children.begin()),
                            std::make_move_iterator(unit->children.end()));
                    } else if (!hasVisitedPytorch) {
                        beforePytorch.emplace_back(std::move(unit));
                    } else {
                        afterPytorch.emplace_back(std::move(unit));
                    }
                }

                child->children.clear();
                child->children.insert(child->children.end(), std::make_move_iterator(beforePytorch.begin()),
                    std::make_move_iterator(beforePytorch.end()));
                if (pytorchUnit != nullptr) {
                    child->children.emplace_back(std::move(pytorchUnit));
                }
                child->children.insert(child->children.end(), std::make_move_iterator(cannUnits.begin()),
                    std::make_move_iterator(cannUnits.end()));
                child->children.insert(child->children.end(), std::make_move_iterator(afterPytorch.begin()),
                    std::make_move_iterator(afterPytorch.end()));
            }
            if (pythonStack != nullptr) {
                processChildren.emplace_back(std::move(pythonStack));
            }
            processChildren.emplace_back(std::move(child));
        }
        process->children = std::move(processChildren);
    }
}

void DbTraceDataBase::DealHostMetadata(const std::string &fileId,
    std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData,
    std::map<std::string, std::vector<MetaDataDto>> &threadMap) {
    uint64_t curPid = 0;
    std::unique_ptr<UnitTrack> process;
    for (auto &thread : threadMap) {
        uint64_t globalTid = NumberUtil::StringToUnsignedLongLong(thread.first);
        auto pid = globalTid >> 32;
        auto tid = globalTid & 0XFFFFFFFF;
        if (curPid != pid) {
            if (process.operator bool()) {
                metaData.emplace_back(std::move(process));
            }
            process = GenerateBaseUnitTrack("process", fileId, thread.first, "Process " + std::to_string(pid),
                ENUM_TO_STR(PROCESS_TYPE::PROCESS).value());
            curPid = pid;
        }
        auto threadUnit = GenerateBaseUnitTrack("process", fileId, thread.first, "Thread " + std::to_string(tid),
            ENUM_TO_STR(PROCESS_TYPE::CANN_API).value());
        threadUnit->metaData.threadId = std::to_string(tid);
        auto cannApiUnit =
            GenerateBaseUnitTrack("label", fileId, thread.first, "CANN", ENUM_TO_STR(PROCESS_TYPE::CANN_API).value());
        auto mstxUnit =
            GenerateBaseUnitTrack("process", fileId, thread.first, "MSTX", ENUM_TO_STR(PROCESS_TYPE::MS_TX).value());
        mstxUnit->metaData.threadId = std::to_string(tid);
        for (const auto &item : thread.second) {
            auto level = GenerateBaseUnitTrack("thread", fileId, thread.first, "", item.metaType);
            level->metaData.threadId = item.threadId;
            level->metaData.threadName = item.threadName;
            level->metaData.maxDepth = item.maxDepth;
            if (item.metaType == ENUM_TO_STR(PROCESS_TYPE::MS_TX)) {
                mstxUnit->children.emplace_back(std::move(level));
            } else if (std::find(CANN_APIS.begin(), CANN_APIS.end(), item.threadName) != CANN_APIS.end()) {
                cannApiUnit->children.emplace_back(std::move(level));
            } else {
                threadUnit->children.emplace_back(std::move(level));
            }
        }
        if (!cannApiUnit->children.empty()) {
            threadUnit->children.emplace_back(std::move(cannApiUnit));
        }
        if (!mstxUnit->children.empty()) {
            threadUnit->children.emplace_back(std::move(mstxUnit));
        }
        if (process.operator bool()) {
            process->children.emplace_back(std::move(threadUnit));
        }
    }
    if (process.operator bool()) {
        metaData.emplace_back(std::move(process));
    }
}

std::unique_ptr<Protocol::UnitTrack> DbTraceDataBase::GenerateBaseUnitTrack(const std::string &type,
    const std::string &cardId, const std::string &processId, const std::string &processName,
    const std::string &metaType) {
    std::unique_ptr<Protocol::UnitTrack> unitTrack = std::make_unique<Protocol::UnitTrack>();
    unitTrack->type = type;
    unitTrack->metaData.cardId = cardId;
    unitTrack->metaData.processId = processId;
    unitTrack->metaData.processName = processName;
    unitTrack->metaData.metaType = metaType;
    return unitTrack;
}

bool DbTraceDataBase::IsMetricsUnit(const std::string &processId, const std::string &metaType)
{
    return processId == CPU_METRICS_PROCESS_ID || metaType == CPU_METRICS_META_TYPE ||
        processId == NPU_METRICS_PROCESS_ID || metaType == NPU_METRICS_META_TYPE;
}

std::unique_ptr<Protocol::UnitTrack> DbTraceDataBase::GenerateMetricsUnitTrack(const std::string &fileId,
    const std::string &processId, const std::string &processName, const std::string &metaType)
{
    return GenerateBaseUnitTrack("label", fileId, processId, processName, metaType);
}

std::unique_ptr<Protocol::UnitTrack> DbTraceDataBase::GenerateCpuMetricsUnitTrack(const std::string &fileId)
{
    return GenerateMetricsUnitTrack(fileId, CPU_METRICS_PROCESS_ID, CPU_METRICS_PROCESS_NAME, CPU_METRICS_META_TYPE);
}

std::unique_ptr<Protocol::UnitTrack> DbTraceDataBase::GenerateNpuMetricsUnitTrack(const std::string &fileId)
{
    return GenerateMetricsUnitTrack(fileId, NPU_METRICS_PROCESS_ID, NPU_METRICS_PROCESS_NAME, NPU_METRICS_META_TYPE);
}

Protocol::UnitTrack *DbTraceDataBase::GetOrCreateMetricsUnitTrack(const std::string &fileId,
    std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData, const std::string &processId,
    const std::string &processName, const std::string &metaType)
{
    for (const auto &unit : metaData) {
        if (unit != nullptr && (unit->metaData.processId == processId || unit->metaData.metaType == metaType)) {
            return unit.get();
        }
    }
    auto metrics = GenerateMetricsUnitTrack(fileId, processId, processName, metaType);
    Protocol::UnitTrack *metricsPtr = metrics.get();
    metaData.emplace_back(std::move(metrics));
    return metricsPtr;
}

Protocol::UnitTrack *DbTraceDataBase::GetOrCreateCpuMetricsUnitTrack(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData)
{
    return GetOrCreateMetricsUnitTrack(
        fileId, metaData, CPU_METRICS_PROCESS_ID, CPU_METRICS_PROCESS_NAME, CPU_METRICS_META_TYPE);
}

Protocol::UnitTrack *DbTraceDataBase::GetOrCreateNpuMetricsUnitTrack(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData)
{
    return GetOrCreateMetricsUnitTrack(
        fileId, metaData, NPU_METRICS_PROCESS_ID, NPU_METRICS_PROCESS_NAME, NPU_METRICS_META_TYPE);
}

std::string DbTraceDataBase::GetHcclOperatorMetaData(const std::string &fileId) {
    // 这里COMMUNICATION_TASK_INFO和COMMUNICATION_OP表关联后，按照planeId和groupName分组，
    // 理论上每一组都会有很多globalTaskId，但是我们只需要任意一个globalTaskId即可，就能够根据这个信息去Task表关联判断deviceId的信息
    // 这里仍然使用关联TASK表去判断deviceId是为了兼容老数据，后续可以完全使用COMMUNICATION_OP表进行判断
    // 届时可以去掉这里globalTaskId的逻辑
    std::string sql = "with main as (SELECT groupTemp.planeId, groupTemp.groupName ,sids.value AS groupNameValue FROM "
                      " (SELECT info.planeId, op.groupName FROM COMMUNICATION_TASK_INFO info "
                      " JOIN COMMUNICATION_OP op ON op.opId = info.opId WHERE op.deviceId = ? "
                      " GROUP BY info.planeId,op.groupName ) groupTemp "
                      " LEFT JOIN STRING_IDS sids ON groupTemp.groupName = sids.id) "
                      " select 'Plane ' || planeId as name, groupName || '_' || planeId as tid, 0 as maxDepth, "
                      " groupName, groupNameValue, planeId from main group by planeId, groupName union ";
    if (!TraceDatabaseHelper::IsDeviceIdUnique(fileId)) {
        // deviceId不唯一，走老逻辑
        sql += "select 'Group ' || ((row_number() over ()) -1) || ' Communication' as name, "
               " groupName || 'group' as tid, 0 as maxDepth, groupName, groupNameValue, -1 as planeId from main "
               " group by groupName order by groupName ASC, planeId ASC";
    } else {
        // deviceId唯一，走新逻辑
        sql += "SELECT 'Group ' || ( ( row_number() OVER () ) - 1 ) || ' Communication' AS name, "
               "groupName || 'group' AS tid, 0 AS maxDepth, groupName, sids.value as groupNameValue, - 1 AS planeId "
               "FROM " +
            TABLE_COMMUNICATION_OP +
            " op left join STRING_IDS sids on op.groupName = sids.id GROUP BY groupName "
            "order by groupName ASC, planeId ASC";
    }
    return sql;
}

bool DbTraceDataBase::QueryAscendHardwareOperatorMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    // 这个函数会将Device侧的非MSTX事件和MSTX事件分开显示，其中MSTX事件会分domainId展示，且摆放在非MSTX事件的上方
    // 因为TASK表没有字段表征该事件是否为MSTX事件，所以需要和MSTX_EVENTS表连接，和MSTX_EVENTS表中具有相同connectionId的事件才是Device侧的MSTX事件
    // 因为DbTraceDataBase在执行OpenDb()方法时当MSTX_EVENTS表不存在时，会创建临时表MSTX_EVENTS，所以可以默认MSTX_EVENTS表在操作数据库时存在
    // 因为Device侧存在非MSTX事件，所以和MSTX_EVENTS连接必须左连接
    // 和STRING_IDS表必须用左连接，不能内连接，因为只有新数据的domainId才会在STRING_IDS中有对应，老数据没有对应，如果内连接会导致SQL查不出老数据
    // 非MSTX事件的threadId是其Stream编号，MSTX事件的threadId是{Stream编号}_{domain编号}
    PROCESS_TYPE type = PROCESS_TYPE::ASCEND_HARDWARE;
    std::string sql = "SELECT table1.streamId AS tid, table2.domainId AS did, "
                      "table3.value AS dname, COALESCE(MAX(table1.depth) + 1, 0) AS maxDepth "
                      "FROM " +
        TABLE_TASK +
        " AS table1 "
        "LEFT JOIN " +
        TABLE_MSTX_EVENTS +
        " AS table2 "
        "ON table1.connectionId = table2.connectionId "
        "LEFT JOIN " +
        TABLE_STRING_IDS +
        " AS table3 "
        "ON table2.domainId = table3.id "
        "WHERE table1.deviceId = ? "
        "GROUP BY table1.streamId, table2.domainId, table3.value "
        "ORDER BY table1.streamId ASC, table2.domainId ASC NULLS LAST;";

    // 缺少 MSTX 时使用空临时表，两次左连接只能得到空域信息。
    std::unique_lock<std::recursive_mutex> lock(mutex);
    auto stmt = !isExistMstx && Timeline::ImportArtifactStore::HasTaskLanes(*this, false) ?
        CreatPreparedStatement("SELECT streamId AS tid, NULL AS did, NULL AS dname, maxDepth "
            "FROM " + Timeline::DbSidecar::Prefix(*this) +
            "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=? ORDER BY streamId") : nullptr;
    if (!stmt && !isExistMstx) {
        auto check = CreatPreparedStatement("SELECT NOT EXISTS(SELECT 1 FROM MSTX_EVENTS)");
        auto empty = check ? check->ExecuteQuery() : nullptr;
        if (empty && empty->Next() && empty->GetInt32(0) == 1) {
            sql = "SELECT streamId AS tid, NULL AS did, NULL AS dname, COALESCE(MAX(depth)+1,0) AS maxDepth "
                  "FROM TASK WHERE deviceId=? GROUP BY streamId ORDER BY streamId ASC";
        }
    }
    if (stmt) {
        stmt->BindParams(GetDeviceId(fileId));
    } else {
        stmt = Timeline::ImportArtifactStore::Prepare(*this, "task_metadata", sql, {GetDeviceId(fileId)});
    }
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql for query Ascend Hardware operator metadata.");
        return false;
    }
    std::string metaType = ENUM_TO_STR(type).value_or("");
    std::string processName = metaType;
    auto process = GenerateBaseUnitTrack("process", fileId, metaType, processName, metaType);
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to execute query Ascend Hardware operator metadata.");
        return false;
    }

    while (resultSet->Next()) {
        std::string threadId = resultSet->GetString("tid");
        auto thread = GenerateBaseUnitTrack("thread", fileId, process->metaData.processId, "", metaType);
        std::string domainId = resultSet->GetString("did");
        if (domainId.empty()) {
            thread->metaData.threadId = threadId;
            thread->metaData.threadName = "Stream " + threadId;
        } else {
            std::string domainName = resultSet->GetString("dname");
            if (domainName.empty()) {
                thread->metaData.threadId = threadId + "_" + domainId;
                thread->metaData.threadName = "Stream " + threadId + " MSTX";
            } else {
                thread->metaData.threadId = threadId + "_" + domainId;
                thread->metaData.threadName = "Stream " + threadId + " MSTX domain " + domainName;
            }
        }
        thread->metaData.maxDepth = resultSet->GetInt32("maxDepth");
        process->children.emplace_back(std::move(thread));
    }

    if (!process->children.empty()) {
        metaData.emplace_back(std::move(process));
    }
    return true;
}

bool DbTraceDataBase::QueryCcuOperatorMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "ccu_metadata",
        "SELECT COUNT(1) AS count FROM " + TABLE_CCU + " WHERE deviceId = ?", {GetDeviceId(fileId)});
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql for query CCU operator metadata.");
        return false;
    }
    std::string deviceId = GetDeviceId(fileId);
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to execute query CCU operator metadata.");
        return false;
    }
    if (!resultSet->Next() || resultSet->GetUint64("count") == 0) {
        return true;
    }

    auto metaType = ENUM_TO_STR(PROCESS_TYPE::CCU).value_or("");
    auto process = GenerateBaseUnitTrack("process", fileId, metaType, "CCU", metaType);
    auto thread = GenerateBaseUnitTrack("thread", fileId, process->metaData.processId, "", metaType);
    thread->metaData.threadId = deviceId;
    thread->metaData.threadName = "communication";
    thread->metaData.maxDepth = 1;
    process->children.emplace_back(std::move(thread));
    metaData.emplace_back(std::move(process));
    return true;
}

bool DbTraceDataBase::QueryDpuOperatorMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "dpu_metadata",
        "SELECT globalTid, dpuDeviceId, streamId, COALESCE(MAX(depth) + 1, 0) AS maxDepth FROM " + TABLE_DPU_TASK +
        " WHERE globalTid IS NOT NULL AND dpuDeviceId IS NOT NULL AND streamId IS NOT NULL"
        " GROUP BY globalTid, dpuDeviceId, streamId"
        " ORDER BY globalTid, dpuDeviceId, streamId");
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql for query DPU operator metadata.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to execute query DPU operator metadata.");
        return false;
    }

    const std::string metaType = ENUM_TO_STR(PROCESS_TYPE::DPU).value_or("");
    const std::string hostProcessMetaType = ENUM_TO_STR(PROCESS_TYPE::PROCESS).value_or("");
    const std::string hostThreadMetaType = ENUM_TO_STR(PROCESS_TYPE::CANN_API).value_or("");
    auto findOrCreateHostThread = [&](const std::string &globalTid) -> Protocol::UnitTrack * {
        for (auto &unit : metaData) {
            if (unit == nullptr || unit->metaData.metaType != hostProcessMetaType) {
                continue;
            }
            for (auto &thread : unit->children) {
                if (thread != nullptr && thread->metaData.processId == globalTid) {
                    return thread.get();
                }
            }
        }

        // DPU_TASK.globalTid follows the Host globalTid layout: high 32 bits are PID and low 32 bits are TID.
        const uint64_t globalTidValue = NumberUtil::StringToUnsignedLongLong(globalTid);
        const uint64_t pid = globalTidValue >> 32;
        const uint64_t tid = globalTidValue & 0XFFFFFFFF;
        Protocol::UnitTrack *hostProcess = nullptr;
        for (auto &unit : metaData) {
            if (unit != nullptr && unit->metaData.metaType == hostProcessMetaType &&
                (NumberUtil::StringToUnsignedLongLong(unit->metaData.processId) >> 32) == pid) {
                hostProcess = unit.get();
                break;
            }
        }
        if (hostProcess == nullptr) {
            auto process = GenerateBaseUnitTrack("process", fileId, globalTid, "Process " + std::to_string(pid),
                hostProcessMetaType);
            hostProcess = process.get();
            const auto processPosition = std::find_if(metaData.begin(), metaData.end(), [&](const auto &unit) {
                return unit == nullptr || unit->metaData.metaType != hostProcessMetaType;
            });
            metaData.insert(processPosition, std::move(process));
        }
        auto thread = GenerateBaseUnitTrack(
            "process", fileId, globalTid, "Thread " + std::to_string(tid), hostThreadMetaType);
        thread->metaData.threadId = std::to_string(tid);
        Protocol::UnitTrack *hostThread = thread.get();
        const auto threadPosition = std::find_if(hostProcess->children.begin(), hostProcess->children.end(),
            [&](const auto &item) {
                return item != nullptr &&
                    NumberUtil::StringToUnsignedLongLong(item->metaData.processId) > globalTidValue;
            });
        hostProcess->children.insert(threadPosition, std::move(thread));
        return hostThread;
    };

    std::string currentGlobalTid;
    std::string currentDeviceId;
    std::unique_ptr<Protocol::UnitTrack> dpuLabel;
    std::unique_ptr<Protocol::UnitTrack> device;
    auto appendDevice = [&]() {
        if (device != nullptr && dpuLabel != nullptr) {
            dpuLabel->children.emplace_back(std::move(device));
        }
    };
    auto appendDpuLabel = [&]() {
        appendDevice();
        if (dpuLabel == nullptr) {
            return;
        }
        findOrCreateHostThread(currentGlobalTid)->children.emplace_back(std::move(dpuLabel));
    };
    while (resultSet->Next()) {
        const std::string globalTid = resultSet->GetString("globalTid");
        const std::string dpuDeviceId = resultSet->GetString("dpuDeviceId");
        if (dpuLabel == nullptr || globalTid != currentGlobalTid) {
            appendDpuLabel();
            currentGlobalTid = globalTid;
            currentDeviceId.clear();
            dpuLabel = GenerateBaseUnitTrack("label", fileId, globalTid, "DPU", metaType);
        }
        if (device == nullptr || dpuDeviceId != currentDeviceId) {
            appendDevice();
            currentDeviceId = dpuDeviceId;
            const std::string processId = "DPU_" + globalTid + "_" + dpuDeviceId;
            device = GenerateBaseUnitTrack("process", fileId, processId, "DPU " + dpuDeviceId, metaType);
        }
        const std::string streamId = resultSet->GetString("streamId");
        auto thread = GenerateBaseUnitTrack("thread", fileId, device->metaData.processId, "", metaType);
        thread->metaData.threadId = streamId;
        thread->metaData.threadName = "DPU Stream " + streamId;
        thread->metaData.maxDepth = resultSet->GetUint32("maxDepth");
        device->children.emplace_back(std::move(thread));
    }
    appendDpuLabel();
    return true;
}

bool DbTraceDataBase::QueryHCCLOperatorMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    PROCESS_TYPE type = PROCESS_TYPE::HCCL;
    std::string sql = GetHcclOperatorMetaData(fileId);
    auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "hccl_metadata", sql, {GetDeviceId(fileId)});
    auto metaType = ENUM_TO_STR(type).value_or("");
    // 临时增加对 HCCL 的特殊处理，之后将 PROCESS_TYPE::HCCL 换成 Communication
    auto processName = "Communication";
    auto process = GenerateBaseUnitTrack("process", fileId, metaType, processName, metaType);
    try {
        auto resultSet = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        if (resultSet == nullptr) {
            throw DatabaseException("Failed to load communication metadata artifact.");
        }
        while (resultSet->Next()) {
            auto thread = GenerateBaseUnitTrack("thread", fileId, process->metaData.processId, "", metaType);
            std::string threadId = resultSet->GetString("tid");
            ProcessThreadUnit(process, resultSet, thread, threadId, type);
        }
    } catch (DatabaseException &e) {
        ServerLog::Error("Failed to query HCCL operator metadata, reason: ", e.What());
        return false;
    }
    UpdataCommucationThreadName(type, process);
    if (!process->children.empty()) {
        metaData.emplace_back(std::move(process));
    }
    return true;
}

// 这是一个补丁，后续需要修改掉
void DbTraceDataBase::UpdataCommucationThreadName(
    const PROCESS_TYPE &type, std::unique_ptr<Protocol::UnitTrack> &process) const {
    const std::string suffix = "group";
    if (!std::empty(metaVersion) && !StringUtil::StartWith(metaVersion, "1.0") && type == PROCESS_TYPE::HCCL) {
        for (auto &item : process->children) {
            if (StringUtil::StartWith(item->metaData.threadName, "Group") &&
                StringUtil::EndWith(item->metaData.threadName, "Communication")) {
                std::string threadId = item->metaData.threadId;
                // 此时 threadId 是 groupName + "group", 形如 "409group"
                std::string groupName = threadId.substr(0, threadId.size() - suffix.size());
                std::shared_lock lock(stringsMutex);
                const auto cache = stringsCache.find(path);
                if (cache == stringsCache.end()) { continue; }
                const auto &values = cache->second->values;
                const auto group = values.find(groupName);
                item->metaData.threadName = "Group " + (group == values.end() ? std::string{} : group->second) + " Communication";
            }
        }
    }
}

void DbTraceDataBase::ProcessThreadUnit(std::unique_ptr<Protocol::UnitTrack> &process,
    std::unique_ptr<SqliteResultSet> &resultSet, std::unique_ptr<Protocol::UnitTrack> &thread,
    const std::string &threadId, const PROCESS_TYPE &type) const {
    const static std::string WRONG_THREAD_ID = std::to_string(UINT32_MAX);
    // hccl的plane泳道约定一个异常数据不做展示
    if (threadId.find(WRONG_THREAD_ID) != std::string::npos) {
        return;
    }
    const std::string threadName = resultSet->GetString("name");
    // 在 metaVersion 版本高于 '1.0' 的情况下，type == PROCESS_TYPE::HCCL 时
    if (!std::empty(metaVersion) && !StringUtil::StartWith(metaVersion, "1.0") && type == PROCESS_TYPE::HCCL) {
        const std::string groupNameValue = resultSet->GetString("groupNameValue");
        if (!StringUtil::StartWith(threadName, "Plane") &&
            TraceDatabaseHelper::IsValidHCCLGroupNameValue(groupNameValue)) {
            thread->metaData.groupNameValue = groupNameValue;
        }
    }
    thread->metaData.threadId = threadId;
    thread->metaData.threadName = threadName;
    thread->metaData.maxDepth = resultSet->GetInt32("maxDepth") + 1;
    process->children.emplace_back(std::move(thread));
}

bool DbTraceDataBase::QueryCounterMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    PROCESS_TYPE types[] = {PROCESS_TYPE::HBM, PROCESS_TYPE::LLC, PROCESS_TYPE::SAMPLE_PMU, PROCESS_TYPE::QOS,
        PROCESS_TYPE::SIO,
        PROCESS_TYPE::UB,
        PROCESS_TYPE::NIC, PROCESS_TYPE::ROCE, PROCESS_TYPE::NETDEV_STATS, PROCESS_TYPE::PCIE, PROCESS_TYPE::HCCS, PROCESS_TYPE::AI_CORE, PROCESS_TYPE::ACC_PMU,
        PROCESS_TYPE::DDR, PROCESS_TYPE::STARS_SOC, PROCESS_TYPE::NPU_MEM};
    auto npuMetrics = GenerateNpuMetricsUnitTrack(fileId);
    auto appendNpuMetrics = [&metaData, &npuMetrics]() {
        if (npuMetrics != nullptr && !npuMetrics->children.empty()) {
            metaData.emplace_back(std::move(npuMetrics));
        }
    };
    for (const auto &type : types) {
        std::string processName;
        std::string metaType;
        std::string sql;
        if (!QueryCounterMetadataGenerateInfo(type, processName, metaType, sql)) {
            continue;
        }
        auto counter = GenerateBaseUnitTrack("label", fileId, processName, processName, metaType);
        const size_t parameterCount = static_cast<size_t>(std::count(sql.begin(), sql.end(), '?'));
        auto stmt = Timeline::ImportArtifactStore::Prepare(*this, "counter_" + metaType, sql,
            std::vector<std::string>(parameterCount, GetDeviceId(fileId)));
        if (stmt == nullptr) {
            ServerLog::Error("Query counter metadata failed!.");
            appendNpuMetrics();
            return false;
        }
        auto resultSet = stmt->ExecuteQuery();
        if (resultSet == nullptr) {
            ServerLog::Error("Query counter metadata. Failed to get result set.", stmt->GetErrorMessage());
            appendNpuMetrics();
            return false;
        }
        while (resultSet->Next()) {
            auto thread = GenerateBaseUnitTrack("counter", fileId, processName, "", metaType);
            thread->metaData.threadId = resultSet->GetString("name");
            thread->metaData.threadName = thread->metaData.threadId;
            thread->metaData.dataType = StringUtil::Split(resultSet->GetString("types"), ",");
            counter->children.emplace_back(std::move(thread));
        }
        if (!counter->children.empty()) {
            npuMetrics->children.emplace_back(std::move(counter));
        }
    }
    appendNpuMetrics();
    return true;
}

bool DbTraceDataBase::QueryCounterMetadataGenerateInfo(const Dic::Module::Timeline::PROCESS_TYPE &type,
    std::string &processName, std::string &metaType, std::string &sql) {
    std::string tableName;
    CounterEventHelper helper;
    helper.RegisterDeviceMap();

    metaType = ENUM_TO_STR(type).value_or("");
    processName = helper.GetDeviceProcessName(type);
    tableName = helper.GetDeviceTableName(type);
    if (metaType.empty() || processName.empty() || tableName.empty()) {
        ServerLog::Error("Counter event type % is not supported.", static_cast<int>(type));
        return false;
    }
    if (!CheckTableExist(tableName)) {
        ServerLog::Warn("Query counter metadata failed, table ", tableName, " Not Exist.");
        return false;
    }
    const bool hasDieId =
        (type == PROCESS_TYPE::AI_CORE || type == PROCESS_TYPE::QOS) && CheckColumnExist(tableName, "dieId");
    sql = helper.GenerateDeviceMetadataSQL(type, hasDieId);
    return true;
}

bool DbTraceDataBase::SearchAllSlicesDetails(
    const Protocol::SearchAllSliceParams &params, Protocol::SearchAllSlicesBody &body, uint64_t minTimestamp) {
    uint64_t count = 0;
    uint64_t offset = (params.current - 1) * params.pageSize;

    SearchSliceSqlParams sqlParams;
    sqlParams.isMatchExact = params.isMatchExact;
    sqlParams.isMatchCase = params.isMatchCase;
    sqlParams.order = params.order;
    sqlParams.orderByField = params.orderBy;
    sqlParams.rankId = params.rankId;
    sqlParams.nameFilter = params.nameFilter;

    std::string sql = GetSearchAllSlicesDetailsSql(sqlParams);

    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }

    std::unique_ptr<SqliteResultSet> resultSet;
    std::string deviceId = GetDeviceId(params.rankId);
    bool isDeviceIdUnique = TraceDatabaseHelper::IsDeviceIdUnique(params.rankId);
    if (!params.nameFilter.empty()) {
        resultSet = isDeviceIdUnique
            ? stmt->ExecuteQuery(params.searchContent, params.nameFilter, minTimestamp,
                  deviceId, deviceId, params.pageSize, offset)
            : stmt->ExecuteQuery(params.searchContent, params.nameFilter, minTimestamp,
                  deviceId, deviceId, deviceId, params.pageSize, offset);
    } else {
        resultSet = isDeviceIdUnique
            ? stmt->ExecuteQuery(params.searchContent, minTimestamp, deviceId, deviceId, params.pageSize, offset)
            : stmt->ExecuteQuery(params.searchContent, minTimestamp, deviceId, deviceId, deviceId,
                  params.pageSize, offset);
    }

    if (resultSet == nullptr) {
        ServerLog::Error("search All slices details. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SearchAllSlices searchAllSlice{};
        searchAllSlice.fileId = params.fileId;
        searchAllSlice.name = resultSet->GetString("value");
        searchAllSlice.timestamp = resultSet->GetUint64("startTime");
        searchAllSlice.duration = resultSet->GetUint64("duration");
        searchAllSlice.id = resultSet->GetString("id");
        searchAllSlice.tid = resultSet->GetString("tid");
        searchAllSlice.pid = resultSet->GetString("pid");
        searchAllSlice.depth = resultSet->GetUint64("depth");
        searchAllSlice.metaType = resultSet->GetString("metaType");
        auto deviceId = resultSet->GetString("deviceId");
        searchAllSlice.rankId = params.rankId;
        searchAllSlice.deviceId = deviceId.empty() ? params.rankId : QueryHostInfo() + deviceId;
        body.searchAllSlices.emplace_back(searchAllSlice);
    }
    body.currentPage = params.current;
    body.pageSize = params.pageSize;

    // 计算总数
    auto countStmt = CreatPreparedStatement(GetSearchSliceNameCountSql(sqlParams));
    if (countStmt != nullptr) {
        std::unique_ptr<SqliteResultSet> countResult;
        std::string countDeviceId = GetDeviceId(params.rankId);
        if (!params.nameFilter.empty()) {
            countResult = isDeviceIdUnique
                ? countStmt->ExecuteQuery(params.searchContent, params.nameFilter, countDeviceId, countDeviceId)
                : countStmt->ExecuteQuery(
                      params.searchContent, params.nameFilter, countDeviceId, countDeviceId, countDeviceId);
        } else {
            countResult = isDeviceIdUnique
                ? countStmt->ExecuteQuery(params.searchContent, countDeviceId, countDeviceId)
                : countStmt->ExecuteQuery(params.searchContent, countDeviceId, countDeviceId, countDeviceId);
        }
        if (countResult != nullptr && countResult->Next()) {
            count = countResult->GetUint64("count");
        }
    }
    body.count = count;
    return true;
}

bool DbTraceDataBase::SearchAllSlicesDetails(const Protocol::SearchAllSliceParams &params,
    Protocol::SearchAllSlicesBody &body, uint64_t minTimestamp, const std::vector<TrackQuery> &trackQueryVec) {
    if (trackQueryVec.empty() && !params.metadataList.empty()) {
        return true;
    }
    if (trackQueryVec.empty()) {
        return SearchAllSlicesDetails(params, body, minTimestamp);
    }
    auto stmt = CreatPreparedStatement(TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec));
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }
    TraceDatabaseHelper::SearchAllSliceWithLockRangeBindStmt(params, trackQueryVec, stmt, GetDeviceId(params.rankId));
    uint64_t count = 0;
    uint64_t offset = (params.current - 1) * params.pageSize;
    stmt->BindParams(params.pageSize, offset);
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("search All slices details. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SearchAllSlices searchAllSlice{};
        searchAllSlice.fileId = params.fileId;
        searchAllSlice.name = resultSet->GetString("value");
        searchAllSlice.timestamp = resultSet->GetUint64("timestamp");
        searchAllSlice.duration =
            resultSet->GetUint64("endTime") - searchAllSlice.timestamp; // 保证 endTime > timestamp
        searchAllSlice.timestamp -= minTimestamp; // 业务上 minTimestamp 是最小时间，保证 timestamp > minTimestamp
        searchAllSlice.id = resultSet->GetString("id");
        searchAllSlice.tid = resultSet->GetString("tid");
        searchAllSlice.pid = resultSet->GetString("pid");
        searchAllSlice.metaType = searchAllSlice.tid.rfind(Protocol::PYTHON_STACK_THREAD_ID_PREFIX, 0) == 0 ?
            ENUM_TO_STR(PROCESS_TYPE::PYTHON_STACK).value_or("") : "";
        if (StringUtil::StartWith(searchAllSlice.pid, "DPU_")) {
            searchAllSlice.metaType = ENUM_TO_STR(PROCESS_TYPE::DPU).value_or("");
        }
        searchAllSlice.depth = resultSet->GetUint64("depth");
        auto deviceId = resultSet->GetString("deviceId");
        searchAllSlice.rankId = params.rankId;
        searchAllSlice.deviceId = deviceId.empty() ? params.rankId : QueryHostInfo() + deviceId;
        body.searchAllSlices.emplace_back(searchAllSlice);
    }
    body.currentPage = params.current;
    body.pageSize = params.pageSize;
    Protocol::SearchCountParams searchCountParams;
    searchCountParams.searchContent = params.searchContent;
    searchCountParams.isMatchCase = params.isMatchCase;
    searchCountParams.isMatchExact = params.isMatchExact;
    searchCountParams.rankId = params.rankId;
    searchCountParams.nameFilter = params.nameFilter;
    count += SearchSliceNameCount(searchCountParams, trackQueryVec);
    body.count = count;
    return true;
}

// LCOV_EXCL_BR_STOP
bool DbTraceDataBase::QueryEventsViewData(
    const Protocol::EventsViewParams &params, Protocol::EventsViewBody &body, uint64_t minTimestamp) {
    auto stmt = CreatPreparedStatement();
    if (stmt == nullptr) {
        return false;
    }
    return TraceDatabaseHelper::QueryEventsViewData4Db(stmt, params, body, minTimestamp, GetDeviceId(params.rankId));
}
std::vector<Protocol::SimpleSlice> DbTraceDataBase::QueryThreadByPid(const Metadata &metaData, uint64_t startTime,
    uint64_t endTime, const std::string &rankId, std::map<std::string, uint64_t> &selfTimeKeyValue) {
    auto stmt = CreatPreparedStatement();
    if (stmt == nullptr) {
        ServerLog::Error("Query_threads. Failed to prepare sql.", sqlite3_errmsg(db));
        return {};
    }
    std::string deviceId = GetDeviceId(rankId);
    std::vector<Protocol::SimpleSlice> completeSlice;
    try {
        auto resultSet = TraceDatabaseHelper::QueryThreadsByPid(stmt, startTime, endTime, metaData, deviceId);
        while (resultSet->Next()) {
            int col = resultStartIndex;
            Protocol::SimpleSlice simpleSlice{};
            resultSet->GetUint64(col++);
            simpleSlice.timestamp = resultSet->GetUint64(col++);
            simpleSlice.duration = resultSet->GetUint64(col++);
            simpleSlice.endTime = resultSet->GetUint64(col++);
            simpleSlice.name = GetStringCacheValue(path, resultSet->GetString(col++));
            simpleSlice.depth = resultSet->GetUint32(col++);
            simpleSlice.tid = metaData.isPythonStack ? Protocol::PYTHON_STACK_THREAD_ID_PREFIX + metaData.pid
                                                     : metaData.tid;
            simpleSlice.pid = metaData.pid;
            simpleSlice.metaType = metaData.isPythonStack ?
                ENUM_TO_STR(PROCESS_TYPE::PYTHON_STACK).value_or("") : metaData.metaType;
            completeSlice.emplace_back(simpleSlice);
        }
    } catch (DatabaseException &e) {
        ServerLog::Error("Query threads failed, ", e.What());
        return {};
    }
    if (completeSlice.empty()) {
        return completeSlice;
    }
    TraceDatabaseHelper::CalculateSelfTime(completeSlice, selfTimeKeyValue, startTime, endTime);
    return completeSlice;
}

void DbTraceDataBase::Reset() { ClearStringsCache(); }

bool DbTraceDataBase::FillDictMap(LightSliceCache& cache, const Protocol::SearchAllSliceParams& params, std::unordered_set<int32_t>& matchedIds)
{
    std::string nameMatch;
    if (params.isMatchExact && params.isMatchCase) {
        nameMatch = "value like ?";
    } else if (params.isMatchExact) {
        nameMatch = "lower(value) like lower(?)";
    } else if (params.isMatchCase) {
        nameMatch = "value like '%'||?||'%'";
    } else {
        nameMatch = "lower(value) like lower('%'||?||'%')";
    }
    std::string dictSql = "SELECT id, value FROM STRING_IDS WHERE " + nameMatch;

    auto dictStmt = CreatPreparedStatement(dictSql);
    if (dictStmt == nullptr) {
        ServerLog::Error("LoadSliceCache: Failed to prepare dict sql.");
        return false;
    }

    auto dictResult = dictStmt->ExecuteQuery(params.searchContent);
    if (dictResult == nullptr) {
        ServerLog::Error("LoadSliceCache: Failed to execute dict query.");
        return false;
    }

    while (dictResult->Next()) {
        int32_t id = dictResult->GetInt32("id");
        std::string name = dictResult->GetString("value");
        matchedIds.insert(id);
        cache.dictMap[id] = name;
    }
    return !matchedIds.empty();
}

void DbTraceDataBase::LoadTableData(LightSliceCache& cache, const std::unordered_set<int32_t>& matchedIds,
    const SliceCacheTableLoadQuery& query)
{
    if (!query.isExist) return;
    auto stmt = CreatPreparedStatement(query.sql);
    if (stmt == nullptr) return;
    for (const auto& param : query.bindParams) {
        stmt->BindParams(param);
    }
    auto result = stmt->ExecuteQuery();
    if (result == nullptr) return;

    while (result->Next()) {
        int32_t stringId = result->GetInt32("nameId");
        if (matchedIds.count(stringId) == 0) continue;

        cache.tableTypes.push_back(static_cast<int8_t>(query.tableType));
        cache.rowIds.push_back(result->GetUint64("rowId"));
        cache.stringIds.push_back(stringId);
        cache.timestamps.push_back(result->GetUint64("startTime"));
        cache.durations.push_back(result->GetUint64("duration"));
    }
}

bool DbTraceDataBase::LoadSliceCache(LightSliceCache& cache,
    const Protocol::SearchAllSliceParams& params, uint64_t minTimestamp)
{
    cache.clear();
    cache.rankId = params.rankId;
    cache.primarySearchContent = params.searchContent;

    // Step 1: 查询 STRING_IDS 获取匹配的 id 和名称
    std::unordered_set<int32_t> matchedIds;
    if (!FillDictMap(cache, params, matchedIds)) {
        return true;  // 无匹配结果，缓存为空
    }

    // Step 2: 查询各业务表获取轻量数据
    // 注意：时间戳需要减去 minTimestamp 转换为相对时间
    std::string deviceId = GetDeviceId(params.rankId);

    // 2.1 加载 TASK 表数据
    SliceCacheTableLoadQuery taskQuery;
    taskQuery.isExist = isExistTask;
    taskQuery.sql = "SELECT main.ROWID as rowId, "
        "coalesce(compute.name, schedule.name, main.taskType) as nameId, "
        "main.startNs - " + std::to_string(minTimestamp) + " as startTime, "
        "main.endNs - main.startNs as duration "
        "FROM TASK main "
        "LEFT JOIN COMPUTE_TASK_INFO compute ON compute.globalTaskId = main.globalTaskId "
        "LEFT JOIN COMMUNICATION_SCHEDULE_TASK_INFO schedule ON main.globalTaskId = schedule.globalTaskId";
    taskQuery.tableType = SliceTableType::TASK;
    if (!deviceId.empty()) {
        taskQuery.sql += " WHERE main.deviceId = ?";
        taskQuery.bindParams.emplace_back(deviceId);
    }
    LoadTableData(cache, matchedIds, taskQuery);

    // 2.2 加载 CANN_API 表数据
    SliceCacheTableLoadQuery cannQuery;
    cannQuery.isExist = isExistCANN;
    cannQuery.sql = "SELECT ROWID as rowId, name as nameId, startNs - " + std::to_string(minTimestamp) +
                    " as startTime, endNs - startNs as duration FROM CANN_API";
    cannQuery.tableType = SliceTableType::CANN_API;
    LoadTableData(cache, matchedIds, cannQuery);

    // 2.3 加载 PYTORCH_API 表数据
    SliceCacheTableLoadQuery pytorchQuery;
    pytorchQuery.isExist = isExistPytorch;
    pytorchQuery.sql = "SELECT ROWID as rowId, name as nameId, startNs - " + std::to_string(minTimestamp) +
                       " as startTime, endNs - startNs as duration FROM PYTORCH_API";
    pytorchQuery.tableType = SliceTableType::PYTORCH_API;
    LoadTableData(cache, matchedIds, pytorchQuery);

    // 2.4 加载 COMMUNICATION_OP 表数据
    SliceCacheTableLoadQuery commQuery;
    commQuery.isExist = isExistCommOp;
    commQuery.sql = "SELECT ROWID as rowId, opName as nameId, startNs - " + std::to_string(minTimestamp) +
                    " as startTime, endNs - startNs as duration FROM COMMUNICATION_OP";
    commQuery.tableType = SliceTableType::COMMUNICATION_OP;
    LoadTableData(cache, matchedIds, commQuery);

    // 2.5 加载 MSTX_EVENTS 表数据
    SliceCacheTableLoadQuery mstxQuery;
    mstxQuery.isExist = isExistMstx;
    mstxQuery.sql = "SELECT ROWID as rowId, message as nameId, startNs - " + std::to_string(minTimestamp) +
                    " as startTime, endNs - startNs as duration FROM MSTX_EVENTS";
    mstxQuery.tableType = SliceTableType::MSTX;
    LoadTableData(cache, matchedIds, mstxQuery);

    // 2.6 加载 CCU 表数据
    SliceCacheTableLoadQuery ccuQuery;
    ccuQuery.isExist = isExistCcu;
    ccuQuery.sql = "SELECT ROWID as rowId, name as nameId, startNs - " + std::to_string(minTimestamp) +
                   " as startTime, endNs - startNs as duration FROM " + TABLE_CCU;
    ccuQuery.tableType = SliceTableType::CCU;
    if (!deviceId.empty()) {
        ccuQuery.sql += " WHERE deviceId = ?";
        ccuQuery.bindParams.emplace_back(deviceId);
    }
    LoadTableData(cache, matchedIds, ccuQuery);

    // DPU devices belong to Host threads; do not filter them by the NPU deviceId.
    SliceCacheTableLoadQuery dpuQuery;
    dpuQuery.isExist = CheckTableExist(TABLE_DPU_TASK);
    dpuQuery.sql = "SELECT ROWID as rowId, opName as nameId, startNs - " + std::to_string(minTimestamp) +
        " as startTime, endNs - startNs as duration FROM " + TABLE_DPU_TASK +
        " WHERE globalTid IS NOT NULL AND dpuDeviceId IS NOT NULL AND streamId IS NOT NULL";
    dpuQuery.tableType = SliceTableType::DPU_TASK;
    LoadTableData(cache, matchedIds, dpuQuery);

    // Step 3: 初始化排序索引
    SearchSliceCacheManager::InitializeSortedIndices(cache);

    return cache.size() > 0;
}

std::string DbTraceDataBase::BuildIdList(const std::vector<uint64_t>& ids)
{
    std::string result;
    for (size_t i = 0; i < ids.size(); ++i) {
        if (i > 0) result += ",";
        result += std::to_string(ids[i]);
    }
    return result;
}

std::string DbTraceDataBase::GetSliceDetailSql(SliceTableType type, uint64_t minTimestamp, const std::string& idList)
{
    std::string minTimeStr = std::to_string(minTimestamp);
    switch (type) {
        case SliceTableType::TASK:
            return "SELECT main.ROWID as rowId, coalesce(compute.name, schedule.name, main.taskType) as nameId, "
                   "main.startNs - " + minTimeStr + " as startTime, main.endNs - main.startNs as duration, "
                   "main.streamId as tid, 'Ascend Hardware' as pid, 'Ascend Hardware' as metaType, "
                   "main.depth, main.deviceId "
                   "FROM TASK main "
                   "LEFT JOIN COMPUTE_TASK_INFO compute ON compute.globalTaskId = main.globalTaskId "
                   "LEFT JOIN COMMUNICATION_SCHEDULE_TASK_INFO schedule ON main.globalTaskId = schedule.globalTaskId "
                   "WHERE main.ROWID IN (" + idList + ")";
        case SliceTableType::CANN_API:
            return "SELECT ROWID as rowId, name as nameId, startNs - " + minTimeStr + " as startTime, endNs - startNs as duration, "
                   "type as tid, globalTid as pid, 'CANN_API' as metaType, depth, '' as deviceId "
                   "FROM CANN_API WHERE ROWID IN (" + idList + ")";
        case SliceTableType::PYTORCH_API:
            return "SELECT ROWID as rowId, name as nameId, startNs - " + minTimeStr +
                   " as startTime, endNs - startNs as duration, "
                   "CASE WHEN type = 50003 THEN 'python_stack:' || globalTid ELSE 'pytorch' END as tid, "
                   "globalTid as pid, CASE WHEN type = 50003 THEN 'PYTORCH_API_PYTHON_STACK' "
                   "ELSE 'PYTORCH_API' END as metaType, depth, '' as deviceId "
                   "FROM PYTORCH_API WHERE ROWID IN (" + idList + ")";
        case SliceTableType::COMMUNICATION_OP:
            return "SELECT ROWID as rowId, opName as nameId, startNs - " + minTimeStr + " as startTime, endNs - startNs as duration, "
                   "groupName||'group' as tid, 'HCCL' as pid, 'HCCL' as metaType, 0 as depth, '' as deviceId "
                   "FROM COMMUNICATION_OP WHERE ROWID IN (" + idList + ")";
        case SliceTableType::MSTX:
            return "SELECT ROWID as rowId, message as nameId, startNs - " + minTimeStr + " as startTime, endNs - startNs as duration, "
                   "domainId as tid, globalTid as pid, 'MSTX_EVENTS' as metaType, depth, '' as deviceId "
                   "FROM MSTX_EVENTS WHERE ROWID IN (" + idList + ")";
        case SliceTableType::CCU:
            return "SELECT ROWID as rowId, name as nameId, startNs - " + minTimeStr +
                   " as startTime, endNs - startNs as duration, deviceId as tid, 'CCU' as pid, "
                   "'CCU' as metaType, 0 as depth, deviceId as deviceId FROM " + TABLE_CCU + " WHERE ROWID IN (" + idList + ")";
        case SliceTableType::DPU_TASK:
            return "SELECT ROWID as rowId, opName as nameId, startNs - " + minTimeStr +
                   " as startTime, endNs - startNs as duration, streamId as tid, "
                   "'DPU_' || globalTid || '_' || dpuDeviceId as pid, 'DPU' as metaType, "
                   "depth, '' as deviceId FROM " + TABLE_DPU_TASK + " WHERE ROWID IN (" + idList + ")";
        default:
            return "";
    }
}

void DbTraceDataBase::FillSearchAllSlices(const LightSliceCache& cache,
    const Protocol::SearchAllSliceParams& params, SliceTableType tableType,
    SqliteResultSet* result, SliceDetailMap& sliceDetails)
{
    while (result->Next()) {
        Protocol::SearchAllSlices slice{};
        slice.fileId = params.fileId;

        int32_t nameId = result->GetInt32("nameId");
        auto it = cache.dictMap.find(nameId);
        if (it != cache.dictMap.end()) {
            slice.name = it->second;
        }

        slice.timestamp = result->GetUint64("startTime");
        slice.duration = result->GetUint64("duration");
        uint64_t rowId = result->GetUint64("rowId");
        slice.id = std::to_string(rowId);
        slice.tid = result->GetString("tid");
        slice.pid = result->GetString("pid");
        slice.metaType = result->GetString("metaType");
        slice.depth = result->GetUint64("depth");
        slice.rankId = params.rankId;
        auto deviceId = result->GetString("deviceId");
        slice.deviceId = deviceId.empty() ? params.rankId : QueryHostInfo() + deviceId;
        sliceDetails[{tableType, rowId}] = std::move(slice);
    }
}

bool DbTraceDataBase::FetchSliceDetails(const LightSliceCache& cache,
    const std::vector<TargetRow>& rows,
    const Protocol::SearchAllSliceParams& params,
    Protocol::SearchAllSlicesBody& body, uint64_t minTimestamp)
{
    if (rows.empty()) return true;

    // 按表类型分组
    std::unordered_map<SliceTableType, std::vector<uint64_t>> groupedRows;
    for (const auto& row : rows) {
        groupedRows[row.tableType].push_back(row.rowId);
    }

    // 分别查询各表
    SliceDetailMap sliceDetails;
    for (const auto& [tableType, rowIds] : groupedRows) {
        std::string idList = BuildIdList(rowIds);
        std::string sql = GetSliceDetailSql(tableType, minTimestamp, idList);
        if (sql.empty()) continue;

        auto stmt = CreatPreparedStatement(sql);
        if (stmt == nullptr) continue;

        auto result = stmt->ExecuteQuery();
        if (result == nullptr) continue;

        FillSearchAllSlices(cache, params, tableType, result.get(), sliceDetails);
    }

    for (const auto& row : rows) {
        auto it = sliceDetails.find({row.tableType, row.rowId});
        if (it != sliceDetails.end()) {
            body.searchAllSlices.push_back(it->second);
        }
    }

    return true;
}

}
// clang-format on

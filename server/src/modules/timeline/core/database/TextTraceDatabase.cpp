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
#include "JsonUtil.h"
#include "ServerLog.h"
#include "pch.h"
#include "TableDefs.h"
#include "TraceDatabaseHelper.h"
#include "TraceDatabaseSqlConst.h"
#include "TraceTime.h"
#include "AICoreFreqRange.h"
#include "TrackInfoManager.h"
#include "FullDbEnumUtil.h"
#include "DataBaseManager.h"
#include "NsysQuery.h"
#include "TextTraceDatabase.h"
#include "FileUtil.h"
#include <type_traits>
#include "ImportArtifactStore.h"
#include "TextModelIdSummary.h"

// clang-format off
namespace {
// 按完整表结构判断兼容性，不依赖构建时间戳或单一表名。
bool MatchesTextTable(Dic::Module::Database &database, const std::string &table,
    const std::string &required, const std::string &optional = "") {
    auto statement = database.CreatPreparedStatement(
        "SELECT type FROM sqlite_master WHERE name=?");
    if (statement == nullptr) {
        return false;
    }
    statement->BindParams(table);
    auto rows = statement->ExecuteQuery();
    if (rows == nullptr || !rows->Next() || rows->GetString(0) != "table") {
        return false;
    }
    rows.reset();
    statement = database.CreatPreparedStatement("PRAGMA table_xinfo('" + table + "')");
    rows = statement == nullptr ? nullptr : statement->ExecuteQuery();
    if (rows == nullptr) {
        return false;
    }
    std::string actual;
    while (rows->Next()) {
        if (rows->GetInt32("notnull") != 0 || rows->GetInt32("hidden") != 0) {
            return false;
        }
        actual += rows->GetString("name") + ":" + rows->GetString("type") + ":" +
            std::to_string(rows->GetInt32("pk")) + ";";
    }
    return rows->GetErrorCode() == SQLITE_DONE &&
        (actual == required || (!optional.empty() && actual == required + optional));
}

    Trace::Slice ConvertSliceDtoToTraceSlice(const SliceDto& dto) {
        Trace::Slice slice;
        slice.ts = dto.timestamp;          // timestamp → ts
        slice.dur = dto.duration;          // duration → dur
        slice.name = dto.name;
        slice.trackId = dto.trackId;       // trackId → trackId
        slice.cat = dto.cat.empty() ? std::nullopt : std::optional(dto.cat); // 处理 optional
        slice.args = dto.args.empty() ? std::nullopt : std::optional(dto.args);
        slice.cname = "";                  // 根据实际需求填充（原 InsertSQL 有 cname）
        slice.end = dto.timestamp + dto.duration; // end_time = timestamp + duration
        slice.flagId = dto.flagId;
        slice.groupId = dto.groupId;
        // 注：pid/tid/cardId/metaType 等未在 InsertSQL 中使用，按需扩展
        return slice;
    }

const std::string TEXT_PYTHON_STACK_THREAD_ID_PREFIX = Dic::Protocol::PYTHON_STACK_THREAD_ID_PREFIX + "text:";
const std::string TEXT_PYTHON_FUNCTION_CAT = "python_function";

std::string GetTextPythonFunctionFilterSql(bool isPythonStack, const std::string &tableAlias = "") {
    std::string catColumn = tableAlias.empty() ? "cat" : tableAlias + ".cat";
    if (isPythonStack) {
        return " AND " + catColumn + " = '" + TEXT_PYTHON_FUNCTION_CAT + "' ";
    }
    return " AND (" + catColumn + " IS NULL OR " + catColumn + " != '" + TEXT_PYTHON_FUNCTION_CAT + "') ";
}

std::string GetTextSearchThreadId(const std::string &threadId, bool isPythonStack) {
    return isPythonStack ? TEXT_PYTHON_STACK_THREAD_ID_PREFIX + threadId : threadId;
}

std::string GetTextSearchMetaType(bool isPythonStack) {
    PROCESS_TYPE metaType = isPythonStack ? PROCESS_TYPE::PYTHON_STACK : PROCESS_TYPE::TEXT;
    return ENUM_TO_STR(metaType).value_or("");
}
}

namespace Dic::Module::Timeline {
using namespace Dic::Server;
using namespace Dic::Protocol;
TextTraceDatabase::TextTraceDatabase(std::recursive_mutex &sqlMutex) : VirtualTraceDatabase(sqlMutex) {
    if (sliceAnalyzerPtr == nullptr) {
        sliceAnalyzerPtr = std::make_unique<SliceAnalyzer>();
    }
    if (flowAnalyzerPtr == nullptr) {
        flowAnalyzerPtr = std::make_unique<FlowAnalyzer>();
    }
}

TextTraceDatabase::~TextTraceDatabase() {
    try {
        CommitData();
        ReleaseStmt();
        sliceAnalyzerPtr = nullptr;
        flowAnalyzerPtr = nullptr;
    } catch (const std::exception &) {
        // do nothing
    }
}

bool TextTraceDatabase::OpenDb(const std::string &dbPath, bool clearAllTable) {
    // 清空操作不可逆，即使显式重建也要先校验旧库结构。
    if (!Database::OpenDb(dbPath, false)) {
        return false;
    }
    const bool success = RunExclusive([&]() {
        auto statement = CreatPreparedStatement(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='view' AND "
            "name COLLATE NOCASE IN ('slice','thread','process','flow','counter','status_info')");
        auto rows = statement == nullptr ? nullptr : statement->ExecuteQuery();
        if (rows == nullptr || !rows->Next() || rows->GetInt32(0) != 0) {
            ServerLog::Error("Unsupported Text database view layout; existing data has not been cleared: ", dbPath);
            return false;
        }
        rows.reset();
        statement = CreatPreparedStatement(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'");
        rows = statement == nullptr ? nullptr : statement->ExecuteQuery();
        if (rows == nullptr || !rows->Next()) {
            return false;
        }
        const bool empty = rows->GetInt32(0) == 0;
        rows.reset();
        statement.reset();
        const bool versionChanged = IsDatabaseVersionChange();
        const auto name = FileUtil::GetFileName(dbPath);
        const bool service = !clearAllTable && (name == "ms_service_parsed.db" || name == "profiler.db");
        if (!empty && (versionChanged || clearAllTable) && !HasCompatibleTextSchema() &&
            !(service && CreatPreparedStatement("SELECT s.timestamp,s.end_time,s.cat,s.depth,t.tid,t.pid,c.timestamp "
                "FROM slice s JOIN thread t ON s.track_id=t.track_id CROSS JOIN counter c"))) {
            ServerLog::Error("Unsupported Text database schema; existing data and version have been preserved: ", dbPath);
            return false;
        }
        // 启用 WAL 前设置页面大小；已有文件即使没有表也可能已分配页面。
        if (empty) {
            auto pages = CreatPreparedStatement("PRAGMA main.page_count");
            auto count = pages ? pages->ExecuteQuery() : nullptr;
            if (!count || !count->Next()) { return false; }
            const bool fresh = count->GetInt64(0) == 0;
            count.reset();
            pages.reset();
            if (fresh && !ExecSql("PRAGMA main.page_size=16384")) { return false; }
        }
        if (!SetConfig()) {
            return false;
        }
        const bool missingGroup = CheckTableExist(sliceTable) && !CheckColumnExist(sliceTable, "group_id");
        const bool missingParent = CheckTableExist(processTable) && !CheckColumnExist(processTable, "parentPid");
        if (!clearAllTable && !versionChanged && !missingGroup && !missingParent) {
            return true;
        }
        // 仅在事务中迁移已识别的旧宽表，不按构建版本重置已有库。
        if (!ExecSql("PRAGMA synchronous=FULL") || !StartImmediateTransaction()) {
            return false;
        }
        bool migrated = (!clearAllTable || DropAllTable()) && EnsureSliceGroupIdColumn();
        if (migrated && CheckTableExist(processTable) && !CheckColumnExist(processTable, "parentPid")) {
            migrated = ExecSql("ALTER TABLE process ADD COLUMN parentPid TEXT DEFAULT '0';");
        }
        migrated = migrated && (!versionChanged || SetDataBaseVersion()) && EndTransaction();
        if (!migrated) {
            RollbackTransaction();
        }
        return ExecSql("PRAGMA synchronous=OFF") && migrated;
    });
    if (!success) {
        CloseDb();
    }
    return success;
}

bool TextTraceDatabase::HasCompatibleTextSchema() {
    if (CheckTableExist("status_info") &&
        !MatchesTextTable(*this, "status_info", "id:INTEGER:1;key:TEXT:0;value:TEXT:0;")) {
        return false;
    }
    if (!CheckTableExist("slice")) {
        // A stopped import may contain only status and independently imported CSV data.
        static const std::map<std::string, std::string> auxiliary = {
            {"kernel_detail", "step_id,task_id,accelerator_core,start_time,duration,output_formats"},
            {"operator", "name,allocationTime,releaseTime,streamPtr,deviceId"},
            {"record", "component,total_allocated,total_reserve,total_active,deviceId,timestamp"},
            {"memory_record", "component,total_allocated,total_reserve,total_active,deviceId,timestamp"},
            {"static_op", "opName,modelName,graphId,nodeIndexStart,nodeIndexEnd"},
            {"module", "component,timestamp,total_reserved,deviceId"}};
        auto stmt = CreatPreparedStatement("SELECT name,type FROM sqlite_master WHERE type IN ('table','view') "
            "AND name NOT GLOB 'sqlite_*'");
        auto tables = stmt ? stmt->ExecuteQuery() : nullptr;
        if (!tables || !tables->Next()) { return false; }
        do {
            if (tables->GetString(1) != "table") { return false; }
            const auto table = tables->GetString(0);
            if (table == "status_info") { continue; }
            auto it = auxiliary.find(table);
            if (it == auxiliary.end() || !CreatPreparedStatement("SELECT " + it->second + " FROM " + table)) {
                return false;
            }
        } while (tables->Next());
        return tables->GetErrorCode() == SQLITE_DONE;
    }
    return MatchesTextTable(*this, "slice", "id:INTEGER:1;timestamp:INTEGER:0;duration:INTEGER:0;name:TEXT:0;"
        "depth:INTEGER:0;track_id:INTEGER:0;cat:TEXT:0;args:TEXT:0;cname:TEXT:0;end_time:INTEGER:0;flag_id:TEXT:0;",
        "group_id:TEXT:0;") &&
        MatchesTextTable(*this, "thread", "track_id:INTEGER:1;tid:TEXT:0;pid:TEXT:0;thread_name:TEXT:0;"
            "thread_sort_index:INTEGER:0;") &&
        MatchesTextTable(*this, "process", "pid:TEXT:1;process_name:TEXT:0;label:TEXT:0;process_sort_index:INTEGER:0;",
            "parentPid:TEXT:0;") &&
        (!CheckTableExist("flow") || MatchesTextTable(*this, "flow", "id:INTEGER:1;flow_id:TEXT:0;name:TEXT:0;cat:TEXT:0;track_id:INTEGER:0;"
            "timestamp:INTEGER:0;type:TEXT:0;")) &&
        MatchesTextTable(*this, "counter", "id:INTEGER:1;name:TEXT:0;pid:TEXT:0;timestamp:INTEGER:0;cat:TEXT:0;args:TEXT:0;");
}

bool TextTraceDatabase::InitStmt() {
    if (initStmt) {
        return true;
    }
    initStmt = true;
    return InitSliceFlowCounterStmt() && InitProcessThreadStmt();
}

bool TextTraceDatabase::InitSliceFlowCounterStmt() {
    std::string sql = TextSqlConstant::GetInsertSliceSql();
    insertSliceStmt = CreatPreparedStatement(sql);
    sql = TextSqlConstant::GetInsertFlowSql();
    insertFlowStmt = CreatPreparedStatement(sql);
    sql = TextSqlConstant::GetInsertCounterSql();
    insertCounterStmt = CreatPreparedStatement(sql);
    if (insertSliceStmt == nullptr || insertFlowStmt == nullptr || insertCounterStmt == nullptr) {
        ServerLog::Error("Failed to prepare slice statement.");
        return false;
    }
    return true;
}

bool TextTraceDatabase::InitProcessThreadStmt() {
    std::string sql = UPDATE_PROCESS_NAME_SQL;
    updateProcessNameStmt = CreatPreparedStatement(sql);
    sql = UPDATE_PROCESS_LABLE_SQL;
    updateProcessLabelStmt = CreatPreparedStatement(sql);
    sql = UPDATE_PROCESS_SORTINDEX_SQL;
    updateProcessSortIndexStmt = CreatPreparedStatement(sql);
    sql = UPDATE_THREAD_NAME_SQL;
    updateThreadNameStmt = CreatPreparedStatement(sql);
    sql = UPDATE_THREAD_SORTINDEX_SQL;
    updateThreadSortIndexStmt = CreatPreparedStatement(sql);
    sql = SIMULATION_INSERT_THREAD_NAME_AND_SORT_INDEX_SQL;
    simulationInsertThreadNameStmt = CreatPreparedStatement(sql);
    sql = SIMULATION_INSERT_PROCESS_NAME_SQL;
    simulationInsertProcessNameStmt = CreatPreparedStatement(sql);
    if (updateProcessNameStmt == nullptr || updateProcessLabelStmt == nullptr ||
        updateProcessSortIndexStmt == nullptr || updateThreadNameStmt == nullptr ||
        updateThreadSortIndexStmt == nullptr || simulationInsertThreadNameStmt == nullptr ||
        simulationInsertProcessNameStmt == nullptr) {
        ServerLog::Error("Failed to prepare process and thread statement.");
        return false;
    }
    return true;
}

void TextTraceDatabase::ReleaseStmt() {
    ClearNativeImportStatementCache();
    if (!initStmt) {
        return;
    }
    initStmt = false;
    // stmt对象需要在关闭数据库之前释放
    insertSliceStmt = nullptr;
    updateProcessNameStmt = nullptr;
    updateProcessLabelStmt = nullptr;
    updateProcessSortIndexStmt = nullptr;
    updateThreadNameStmt = nullptr;
    updateThreadSortIndexStmt = nullptr;
    insertFlowStmt = nullptr;
    insertCounterStmt = nullptr;
    simulationInsertThreadNameStmt = nullptr;
    simulationInsertProcessNameStmt = nullptr;
}

bool TextTraceDatabase::RunWithNativeImportStatementCache(const std::function<bool()> &work,
    NativeStatementCacheStatistics &statistics, size_t budget) {
    return RunExclusive([&]() {
        if (nativeImportStatements != nullptr) { return false; }
        NativeImportStatementCache cache(budget);
        struct Scope {
            NativeImportStatementCache *&slot;
            NativeImportStatementCache &cache;
            NativeStatementCacheStatistics &statistics;
            ~Scope() { cache.Clear(); statistics = cache.Statistics(); slot = nullptr; }
        } scope{nativeImportStatements, cache, statistics};
        nativeImportStatements = &cache;
        return work();
    });
}

void TextTraceDatabase::ClearNativeImportStatementCache() {
    if (nativeImportStatements) { nativeImportStatements->Clear(); }
}

bool TextTraceDatabase::SetConfig() {
    // PRAGMA case_sensitive_like=1; 设置数据库大小写敏感。 不会写入数据库的配置，不会造成死锁
    return Database::SetConfig() && ExecSql("PRAGMA case_sensitive_like=1;");
}

bool TextTraceDatabase::CreateTable() {
    if (!isOpen) {
        ServerLog::Error("Failed to set config. Database is not open.");
        return false;
    }
    std::string sql = CREATE_TABLE_SQL;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    return ExecSql(sql);
}

bool TextTraceDatabase::DropTable() {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!UpdateParseStatus(NOT_FINISH_STATUS) || !ImportArtifactStore::Reset(*this) ||
        !DropSomeTables({sliceTable, threadTable, processTable, flowTable, counterTable,
            "trace_task_summary", "trace_irq_detail", "nsys_track_meta", "nsys_strings", "nsys_details"})) {
        return false;
    }
    for (const auto &unit : FTRACE_STATUS_LIST) {
        if (!UpdateValueIntoStatusInfoTable(unit, NOT_FINISH_STATUS)) { return false; }
    }
    return UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
}

bool TextTraceDatabase::EnsureSliceGroupIdColumn()
{
    if (!CheckTableExist(sliceTable) || CheckColumnExist(sliceTable, std::string(SliceColumn::GROUPID))) {
        return true;
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!ExecSql("ALTER TABLE " + sliceTable + " ADD COLUMN " + std::string(SliceColumn::GROUPID) + " TEXT;")) {
        ServerLog::Error("Failed to add group_id column to text slice table.");
        return false;
    }
    return true;
}

bool TextTraceDatabase::CreateIndex(bool allowMissingFlow)
{
    auto start = std::chrono::system_clock::now();
    if (!isOpen) {
        ServerLog::Error("Failed to creat index. Database is not open.");
        return false;
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const auto &sql = allowMissingFlow && !CheckTableExist(flowTable) ? CREATE_SLICE_INDEX_SQL : CREATE_INDEX_SQL;
    const bool success = ExecSql(sql);
    auto dur = std::chrono::duration<double, std::milli>(std::chrono::system_clock::now() - start);
    ServerLog::Info("Creating index end. time:", dur.count());
    return success;
}

bool TextTraceDatabase::CreateNativeImportIndexes() {
    return RunExclusive([&]() {
        auto policy = CreatPreparedStatement("PRAGMA cache_size");
        auto rows = policy ? policy->ExecuteQuery() : nullptr;
        if (!rows || !rows->Next()) { return false; }
        const int64_t previous = rows->GetInt64(0);
        rows.reset(); policy.reset();
        constexpr int64_t budgetKiB = 64 * 1024;
        // 不缩小调用方已有的缓存预算。
        bool enlarge = previous <= 0 && previous > -budgetKiB;
        if (previous > 0) {
            auto page = CreatPreparedStatement("PRAGMA page_size");
            auto size = page ? page->ExecuteQuery() : nullptr;
            if (!size || !size->Next()) { return false; }
            const int64_t pageSize = size->GetInt64(0);
            if (pageSize <= 0) { return false; }
            enlarge = previous < budgetKiB * 1024 / pageSize;
        }
        if (!enlarge) { return CreateIndex(); }
        // 仅在已验证的 64 MiB 预算下启用，避免放大排序内存。
        // 模型选择依赖单线程排序，需先恢复原配置。
        struct SorterWorkers {
            sqlite3 *connection;
            int previous;
            ~SorterWorkers() {
                if (previous == 0) { sqlite3_limit(connection, SQLITE_LIMIT_WORKER_THREADS, previous); }
            }
        } workers{db, sqlite3_limit(db, SQLITE_LIMIT_WORKER_THREADS, -1)};
        if (workers.previous == 0) { sqlite3_limit(db, SQLITE_LIMIT_WORKER_THREADS, 2); }
        const auto restoreSql = "PRAGMA cache_size=" + std::to_string(previous);
        if (!ExecSql("PRAGMA cache_size=-65536")) { return false; }
        bool indexed = false;
        try {
            indexed = CreateIndex();
        } catch (...) {
            // 事务回滚不会恢复 PRAGMA 设置，需单独还原。
            ExecSql(restoreSql);
            throw;
        }
        const bool restored = ExecSql(restoreSql);
        ServerLog::Info("Native JSON index cache scope. previous:", previous,
            ", during:-65536, restored:", restored, ", indexed:", indexed);
        return indexed && restored;
    });
}

bool TextTraceDatabase::InsertSlice(const Trace::Slice &event) {
    sliceCache.emplace_back(event);
    if (sliceCache.size() == CACHE_SIZE) {
        if (!InsertSliceList(sliceCache)) {
            return false;
        }
        sliceCache.clear();
    }
    return true;
}

bool TextTraceDatabase::InsertSliceList(const std::vector<Trace::Slice> &eventList) {
    return InsertSliceRows(eventList);
}

bool TextTraceDatabase::InsertNativeSlices(const std::vector<std::reference_wrapper<const Trace::Slice>> &events) {
    return InsertSliceRows(events);
}

template<class T, class Insert>
static bool InsertFactRanges(const std::vector<T> &events, bool split, Insert insert) {
    if (events.empty()) { return true; }
    if (!split || events.size() == CACHE_SIZE) { return insert(events.data(), events.size()); }
    // 复用有限的 SQL 规格，避免为每种尾批长度编译语句。
    // 借用原始事件，保持行序和批次边界。
    for (size_t offset = 0; offset < events.size();) {
        const size_t remaining = events.size() - offset;
        size_t count = 1;
        while (count < 512 && count * 2 <= remaining) { count *= 2; }
        if (!insert(events.data() + offset, count)) { return false; }
        offset += count;
    }
    return true;
}

template<class T> bool TextTraceDatabase::InsertSliceRows(const std::vector<T> &eventList) {
    return InsertFactRanges(eventList, nativeImportStatements != nullptr, [&](const T *events, size_t count) {
        return InsertSliceRange(events, count);
    });
}

template<class Prepare>
static bool PrepareFactStatement(std::unique_ptr<SqlitePreparedStatement> &statement, Prepare prepare) {
    if (statement) {
        statement->Reset();
    } else {
        statement = prepare();
    }
    return statement != nullptr;
}

static bool ExecuteFactStatement(std::unique_ptr<SqlitePreparedStatement> &statement, bool bound = true) {
    const bool written = bound && statement->Execute();
    const bool released = sqlite3_clear_bindings(statement->stmt) == SQLITE_OK;
    // 清空绑定失败时直接释放，避免持有借用的字符串。
    if (!released) { statement.reset(); }
    return written && released;
}

template<class T> bool TextTraceDatabase::InsertSliceRange(const T *events, size_t count) {
    // 紧凑语句仅用于借用路径，同样行数的混合批次也要隔离绑定。
    const bool emptyLabels = nativeImportStatements && std::is_same_v<T, std::reference_wrapper<const Trace::Slice>> &&
        std::all_of(events, events + count, [](const Trace::Slice &s) {
            return s.cname.empty() && s.flagId.empty() && s.groupId.empty();
        });
    const auto kind = emptyLabels ? NativeInsertKind::SliceEmptyLabels : NativeInsertKind::Slice;
    const bool fixed = count == CACHE_SIZE && !emptyLabels;
    std::unique_ptr<SqlitePreparedStatement> stmt = nullptr;
    NativeStatementMemoryTicket memoryTicket;
    if (nativeImportStatements && !fixed) {
        stmt = nativeImportStatements->Take(kind, count, &memoryTicket);
    }
    std::unique_ptr<SqlitePreparedStatement> &refStmt = fixed ? insertSliceStmt : stmt;
    if (!PrepareFactStatement(refStmt, [&]() { return GetSliceStmt(count, emptyLabels); })) {
        ServerLog::Error("Failed to get slice stmt.");
        return false;
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const bool bound = [&]() {
        auto *statement = refStmt->stmt;
        int index = 1;
        auto number = [&](int64_t value) { return sqlite3_bind_int64(statement, index++, value) == SQLITE_OK; };
        // 新语句和清空后的语句均以 NULL 为初值。
        auto skipNull = [&]() { ++index; return true; };
        auto text = [&](const std::string &value) {
            return sqlite3_bind_text64(statement, index++, value.c_str(), value.size(), SQLITE_STATIC, SQLITE_UTF8) == SQLITE_OK;
        };
        for (size_t i = 0; i < count; ++i) {
            const Trace::Slice &event = events[i];
            if (!number(event.ts) || !number(event.dur) || !text(event.name) ||
                !number(static_cast<int64_t>(event.trackId)) || !(event.cat ? text(*event.cat) : skipNull()) ||
                !(event.args ? text(*event.args) : skipNull()) || (!emptyLabels && !text(event.cname)) ||
                !number(event.end) || (!emptyLabels && (!text(event.flagId) || !text(event.groupId))) ||
                !(event.depth ? number(*event.depth) : skipNull())) {
                return false;
            }
        }
        return true;
    }();
    if (!ExecuteFactStatement(refStmt, bound)) {
        ServerLog::Error("Insert slice data fail. ", sqlite3_errmsg(db));
        return false;
    }
    if (nativeImportStatements && !fixed) {
        nativeImportStatements->Put(kind, count, std::move(stmt), memoryTicket);
    }
    return true;
}

bool TextTraceDatabase::ReplaceAllSlices(const std::vector<SliceDto> &slices) {
    // ===== 1. 预转换（锁外执行，减少锁持有时间）=====
    std::vector<Trace::Slice> traceSlices;
    traceSlices.reserve(slices.size());
    for (const auto &dto : slices) {
        traceSlices.emplace_back(ConvertSliceDtoToTraceSlice(dto)); // 见下方转换函数
    }

    // ===== 2. 全程加锁 + 事务 =====
    std::unique_lock<std::recursive_mutex> lock(mutex); // 与 InsertSliceList 递归锁兼容
    if (!UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS) ||
        !ExecSql("DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_DEPTH; DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_TIME")) {
        return false;
    }

    if (sqlite3_exec(db, "BEGIN", nullptr, nullptr, nullptr) != SQLITE_OK) {
        ServerLog::Error("Begin transaction failed: ", sqlite3_errmsg(db));
        return false;
    }

    // ===== 3. 清空（单文件场景：安全无 WHERE）=====
    if (sqlite3_exec(db, "DELETE FROM slice", nullptr, nullptr, nullptr) != SQLITE_OK) {
        sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr);
        ServerLog::Error("Delete slices failed: ", sqlite3_errmsg(db));
        return false;
    }

    // ===== 4. 分批次复用 InsertSliceList（无缝对接现有逻辑）=====
    bool allSuccess = true;
    const size_t total = traceSlices.size();
    for (size_t i = 0; i < total && allSuccess; i += CACHE_SIZE) {
        size_t batchEnd = std::min(i + CACHE_SIZE, total);
        std::vector<Trace::Slice> batch(traceSlices.begin() + i, traceSlices.begin() + batchEnd);
        if (!InsertSliceList(batch)) { // 直接复用现有高性能插入
            allSuccess = false;
        }
    }

    // ===== 5. 提交/回滚 =====
    if (allSuccess && sqlite3_exec(db, "COMMIT", nullptr, nullptr, nullptr) == SQLITE_OK) {
        ServerLog::Debug("Replaced ", total, " slices atomically");
        return true;
    }

    sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr);
    ServerLog::Error("Slice replacement failed, rolled back");
    return false;
}

std::unique_ptr<SqlitePreparedStatement> TextTraceDatabase::GetSliceStmt(uint64_t paramLen, bool emptyLabels) {
    const char *tuple = emptyLabels ? "(?,?,?,?,?,?,'',?,'','',?)" : "(?,?,?,?,?,?,?,?,?,?,?)";
    std::string sql = "INSERT INTO " + sliceTable +
        " (timestamp, duration, name, track_id, cat, args, cname, end_time, flag_id, group_id, depth) "
        "VALUES ";
    for (uint64_t i = 0; i < paramLen; ++i) {
        if (i) { sql += ','; }
        sql += tuple;
    }
    return CreatPreparedStatement(sql);
}

bool TextTraceDatabase::UpdateProcessName(const Trace::MetaData &event) {
    if (updateProcessNameStmt == nullptr) {
        ServerLog::Error("Update process name fail. ");
        return false;
    }
    updateProcessNameStmt->Reset();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!updateProcessNameStmt->Execute(event.pid, event.args.name)) {
        ServerLog::Error("Update process name fail. ", updateProcessNameStmt->GetErrorMessage());
        return false;
    }
    return true;
}

bool TextTraceDatabase::UpdateProcessLabel(const Trace::MetaData &event) {
    if (updateProcessLabelStmt == nullptr) {
        ServerLog::Error("Update process label fail. ");
        return false;
    }
    updateProcessLabelStmt->Reset();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!updateProcessLabelStmt->Execute(event.pid, event.args.labels)) {
        ServerLog::Error("Update process label fail. ", updateProcessLabelStmt->GetErrorMessage());
        return false;
    }
    return true;
}

bool TextTraceDatabase::UpdateProcessSortIndex(const Trace::MetaData &event) {
    if (updateProcessSortIndexStmt == nullptr) {
        ServerLog::Error("Update process sort index fail. ");
        return false;
    }
    updateProcessSortIndexStmt->Reset();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!updateProcessSortIndexStmt->Execute(event.pid, event.args.sortIndex)) {
        ServerLog::Error("Update process sort index fail. ", updateProcessSortIndexStmt->GetErrorMessage());
        return false;
    }
    return true;
}

bool TextTraceDatabase::AddSimulationThreadCache(Trace::ThreadEvent &&event) {
    simulationThreadInfoCache.insert(std::move(event));
    return true;
}

bool TextTraceDatabase::AddSimulationProcessCache(Trace::ProcessEvent &&event) {
    simulationProcessInfoCache.insert(std::move(event));
    return true;
}

bool TextTraceDatabase::InsertSimulationThreadList() {
    if (simulationInsertThreadNameStmt == nullptr) {
        ServerLog::Error("Insert thread info fail. ");
        return false;
    }
    for (const auto &item : simulationThreadInfoCache) {
        simulationInsertThreadNameStmt->Reset();
        std::unique_lock<std::recursive_mutex> lock(mutex);
        if (!simulationInsertThreadNameStmt->Execute(
                item.trackId, item.tid, item.pid, item.threadName, item.threadSortIndex)) {
            ServerLog::Error("Insert thread info fail. ", simulationInsertThreadNameStmt->GetErrorMessage());
            return false;
        }
    }
    return true;
}

bool TextTraceDatabase::InsertSimulationProcessList() {
    if (simulationInsertProcessNameStmt == nullptr) {
        ServerLog::Error("Update process info fail. ");
        return false;
    }
    for (const auto &item : simulationProcessInfoCache) {
        simulationInsertProcessNameStmt->Reset();
        std::unique_lock<std::recursive_mutex> lock(mutex);
        if (!simulationInsertProcessNameStmt->Execute(item.pid, item.processName)) {
            ServerLog::Error("Update process info fail. ", simulationInsertProcessNameStmt->GetErrorMessage());
            return false;
        }
    }
    return true;
}

bool TextTraceDatabase::UpdateThreadName(const Trace::MetaData &event) {
    if (updateThreadNameStmt == nullptr) {
        ServerLog::Error("Update thread name fail. ");
        return false;
    }
    updateThreadNameStmt->Reset();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!updateThreadNameStmt->Execute(event.trackId, event.tid, event.pid, event.args.name)) {
        ServerLog::Error("Update thread name fail. ", updateThreadNameStmt->GetErrorMessage());
        return false;
    }
    return true;
}

bool TextTraceDatabase::UpdateThreadSortIndex(const Trace::MetaData &event) {
    if (updateThreadSortIndexStmt == nullptr) {
        ServerLog::Error("Update thread sort index fail. ");
        return false;
    }
    updateThreadSortIndexStmt->Reset();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!updateThreadSortIndexStmt->Execute(event.trackId, event.args.sortIndex)) {
        ServerLog::Error("Update thread sort index fail. ", updateThreadSortIndexStmt->GetErrorMessage());
        return false;
    }
    return true;
}

bool TextTraceDatabase::InsertFlow(const Trace::Flow &event) {
    flowCache.emplace_back(event);
    if (flowCache.size() == CACHE_SIZE) {
        if (!InsertFlowList(flowCache)) {
            return false;
        }
        flowCache.clear();
    }
    return true;
}

bool TextTraceDatabase::InsertFlowList(const std::vector<Trace::Flow> &eventList) {
    // 仅在事务内拆分，确保尾批失败时能整体回滚。
    // 小批次直接复用语句，避免额外执行开销。
    constexpr size_t directRows = 16;
    const bool split = nativeImportStatements && eventList.size() > directRows && eventList.size() != CACHE_SIZE &&
        sqlite3_get_autocommit(db) == 0;
    return InsertFactRanges(eventList, split, [&](const Trace::Flow *events, size_t count) {
        return InsertFlowRange(events, count);
    });
}

static bool BindFlowRows(sqlite3_stmt *stmt, const Trace::Flow *events, size_t count) {
    int index = 1;
    // 执行完成前由调用方持有字符串，部分绑定失败时也要清空。
    auto text = [&](const std::string &value) {
        return sqlite3_bind_text64(stmt, index++, value.c_str(), value.size(), SQLITE_STATIC, SQLITE_UTF8) == SQLITE_OK;
    };
    for (size_t i = 0; i < count; ++i) {
        const auto &event = events[i];
        const auto track = static_cast<int64_t>(std::min<uint64_t>(event.trackId, INT64_MAX));
        if (!text(event.flowId) || !text(event.name) || sqlite3_bind_int64(stmt, index++, track) != SQLITE_OK ||
            sqlite3_bind_int64(stmt, index++, event.ts) != SQLITE_OK ||
            !(event.cat ? text(*event.cat) : sqlite3_bind_null(stmt, index++) == SQLITE_OK) || !text(event.type)) {
            return false;
        }
    }
    return true;
}

bool TextTraceDatabase::InsertFlowRange(const Trace::Flow *events, size_t count) {
    std::unique_ptr<SqlitePreparedStatement> stmt;
    NativeStatementMemoryTicket memoryTicket;
    if (nativeImportStatements && count != CACHE_SIZE) {
        stmt = nativeImportStatements->Take(NativeInsertKind::Flow, count, &memoryTicket);
    }
    auto &refStmt = count == CACHE_SIZE ? insertFlowStmt : stmt;
    if (!PrepareFactStatement(refStmt, [&]() { return GetFlowStmt(count); })) {
        ServerLog::Error("Failed to get flow stmt.");
        return false;
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!ExecuteFactStatement(refStmt, BindFlowRows(refStmt->stmt, events, count))) {
        ServerLog::Error("Insert flow fail. ", sqlite3_errmsg(db));
        return false;
    }
    if (nativeImportStatements && count != CACHE_SIZE) {
        nativeImportStatements->Put(NativeInsertKind::Flow, count, std::move(stmt), memoryTicket);
    }
    return true;
}

std::unique_ptr<SqlitePreparedStatement> TextTraceDatabase::GetFlowStmt(uint64_t paramLen) {
    std::string sql =
        "INSERT INTO " + flowTable + " (flow_id, name, track_id, timestamp, cat, type)" + " VALUES (?,?,?,?,?,?)";
    for (uint64_t i = 0; i < paramLen - 1; ++i) {
        sql.append(",(?,?,?,?,?,?)");
    }
    return CreatPreparedStatement(sql);
}

bool TextTraceDatabase::InsertCounter(const Trace::Counter &event) {
    counterCache.emplace_back(event);
    if (counterCache.size() == CACHE_SIZE) {
        if (!InsertCounterList(counterCache)) {
            return false;
        }
        counterCache.clear();
    }
    return true;
}

bool TextTraceDatabase::InsertCounterList(const std::vector<Trace::Counter> &eventList) {
    std::unique_ptr<SqlitePreparedStatement> stmt;
    NativeStatementMemoryTicket memoryTicket;
    if (nativeImportStatements && eventList.size() != CACHE_SIZE) {
        stmt = nativeImportStatements->Take(NativeInsertKind::Counter, eventList.size(), &memoryTicket);
    }
    std::unique_ptr<SqlitePreparedStatement> &refStmt = (eventList.size() == CACHE_SIZE) ? insertCounterStmt : stmt;
    if (!PrepareFactStatement(refStmt, [&]() { return GetCounterStmt(eventList.size()); })) {
        ServerLog::Error("Failed to get counter stmt.");
        return false;
    }
    for (const auto &event : eventList) {
        refStmt->BindParams(event.name, event.pid, event.ts, event.cat, event.args);
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!ExecuteFactStatement(refStmt)) {
        ServerLog::Error("Insert counter data fail. ", sqlite3_errmsg(db));
        return false;
    }
    if (nativeImportStatements && eventList.size() != CACHE_SIZE) {
        nativeImportStatements->Put(NativeInsertKind::Counter, eventList.size(), std::move(stmt), memoryTicket);
    }
    return true;
}

std::unique_ptr<SqlitePreparedStatement> TextTraceDatabase::GetCounterStmt(uint64_t paramLen) {
    std::string sql = "INSERT INTO " + counterTable + " (name, pid, timestamp, cat, args)" + " VALUES (?,?,?,?,?)";
    for (uint64_t i = 0; i < paramLen - 1; ++i) {
        sql.append(",(?,?,?,?,?)");
    }
    return CreatPreparedStatement(sql);
}

bool TextTraceDatabase::QueryThreadTracesSummary(const Protocol::UnitThreadTracesSummaryParams &requestParams,
    Protocol::UnitThreadTracesSummaryBody &responseBody, uint64_t minTimestamp) {
    if (requestParams.metaType == "NSYS_GROUP" || requestParams.metaType == "NSYS_GPU") {
        return QueryNsysGroupSummary(*this, requestParams, minTimestamp, responseBody);
    }
    if (IsMetricsUnit(requestParams.processId, requestParams.metaType)) {
        return true;
    }
    const int64_t maxDataCount = 30000;
    uint64_t unitTime =
        (requestParams.endTime - requestParams.startTime) / maxDataCount; // 校验过保证 endTime > startTime
    unitTime = unitTime == 0 ? 1 : unitTime;
    std::vector<uint64_t> trackIds = QueryAllTrackIdsByPid(requestParams.processId);
    std::string sql = TextSqlConstant::GetSummarySliceSql(trackIds.size());
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query thread traces summary failed to prepare sql.", GetLastError());
        return false;
    }
    for (const auto &item : trackIds) {
        stmt->BindParams(item);
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query thread traces summary failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    TraceDatabaseHelper::QueryAllSliceInRangeByTrackIdHelper(resultSet, unitTime, minTimestamp, responseBody);
    return true;
}

bool TextTraceDatabase::QueryThreads(const Protocol::UnitThreadsParams &requestParams,
    Protocol::UnitThreadsBody &responseBody, uint64_t minTimestamp, const std::vector<uint64_t> &trackIdList) {
    if (HasNsysSelection(requestParams.metadataList) && DataBaseManager::Instance().IsNsysReport(requestParams.rankId)) {
        return QueryNsysSelectedThreads(*this, requestParams, minTimestamp, responseBody);
    }
    std::vector<CompeteSliceDomain> competeSliceVec;
    std::map<std::string, uint64_t> selfTimeKeyValue;
    SliceQuery sliceQuery;
    sliceQuery.rankId = requestParams.rankId;
    sliceQuery.minTimestamp = minTimestamp;
    sliceQuery.startTime = requestParams.startTime;
    sliceQuery.endTime = requestParams.endTime;
    sliceQuery.startDepth = requestParams.startDepth;
    sliceQuery.endDepth = requestParams.endDepth;
    sliceQuery.metaType = PROCESS_TYPE::TEXT;
    /*
     遍历metaDataList,这里不在一个sql里查询出来是为了以后预留pid.tid删选
    */
    for (size_t i = 0; i < requestParams.metadataList.size(); i++) {
        const Dic::Protocol::Metadata &metadata = requestParams.metadataList.at(i);
        sliceQuery.tid = metadata.tid;
        sliceQuery.pid = metadata.pid;
        sliceQuery.trackId = trackIdList[i];
        std::string error;
        if (!sliceQuery.QueryThreadsCheck(error)) {
            ServerLog::Error(error);
            continue;
        }
        size_t sliceStartIndex = competeSliceVec.size();
        sliceAnalyzerPtr->ComputeSliceDomainVecAndSelfTimeByTimeRange(sliceQuery, competeSliceVec, selfTimeKeyValue,
                                                                      metadata.isPythonStack);
        if (metadata.isPythonStack) {
            std::string pythonStackMetaType = ENUM_TO_STR(PROCESS_TYPE::PYTHON_STACK).value_or("");
            for (size_t index = sliceStartIndex; index < competeSliceVec.size(); ++index) {
                competeSliceVec[index].metaType = pythonStackMetaType;
                competeSliceVec[index].tid = GetTextSearchThreadId(competeSliceVec[index].tid, true);
            }
        }
    }

    if (competeSliceVec.empty()) {
        responseBody.emptyFlag = true;
        return true;
    }
    TraceDatabaseHelper::ReduceThread(competeSliceVec, selfTimeKeyValue, responseBody);
    return true;
}

std::vector<FlowDetailDto> TextTraceDatabase::QuerySingleFlowDetail(const std::string &flowId) {
    std::vector<FlowDetailDto> flowDetailVec;
    auto stmt = CreatPreparedStatement(QUERY_FLOW_BY_FLOWID_SQL);
    if (stmt == nullptr) {
        ServerLog::Error("Query single flow detail failed to prepare sql.");
        return flowDetailVec;
    }
    auto resultSet = stmt->ExecuteQuery(flowId);
    if (resultSet == nullptr) {
        ServerLog::Error("Query single flow detail failed to get result set.", stmt->GetErrorMessage());
        return flowDetailVec;
    }
    while (resultSet->Next()) {
        FlowDetailDto flowDetailDto{};
        flowDetailDto.name = resultSet->GetString("name");
        flowDetailDto.cat = resultSet->GetString("cat");
        flowDetailDto.flowId = resultSet->GetString("flowId");
        flowDetailDto.flowTimestamp = resultSet->GetUint64("timestamp");
        flowDetailDto.type = resultSet->GetString("type");
        flowDetailDto.trackId = resultSet->GetUint64("trackId");
        flowDetailVec.emplace_back(flowDetailDto);
    }
    return flowDetailVec;
}

std::map<uint64_t, std::pair<std::string, std::string>> TextTraceDatabase::QueryAllThreadMap() {
    auto threadStmt = CreatPreparedStatement(QUERY_ALL_THREAD_SQL);
    std::map<uint64_t, std::pair<std::string, std::string>> threadMap;
    if (threadStmt == nullptr) {
        ServerLog::Error("Query all thread failed to prepare sql.");
        return threadMap;
    }
    auto threadSet = threadStmt->ExecuteQuery();
    if (threadSet == nullptr) {
        ServerLog::Error("Query all thread failed to get result set.", threadStmt->GetErrorMessage());
        return threadMap;
    }

    while (threadSet->Next()) {
        uint64_t trackId = threadSet->GetUint64("trackId");
        std::string tid = threadSet->GetString("tid");
        std::string pid = threadSet->GetString("pid");
        threadMap[trackId] = std::make_pair(tid, pid);
    }
    return threadMap;
}

bool TextTraceDatabase::QueryUnitFlows(const Protocol::UnitFlowsParams &requestParams,
    Protocol::UnitFlowsBody &responseBody, uint64_t minTimestamp, uint64_t trackId) {
    if (DataBaseManager::Instance().IsNsysReport(requestParams.rankId)) {
        return QueryNsysSliceFlows(*this, requestParams, minTimestamp, responseBody);
    }
    if (requestParams.isSimulation) {
        QuerySimulationUintFlows(requestParams, responseBody, minTimestamp);
        return true;
    }
    FlowQuery flowQuery;
    flowQuery.startTime = requestParams.startTime;
    flowQuery.minTimestamp = minTimestamp;
    flowQuery.trackId = trackId;
    flowQuery.endTime = requestParams.endTime;
    flowQuery.fileId = requestParams.rankId;
    flowQuery.isPythonStack = requestParams.isPythonStack;

    SliceQuery selectedSliceQuery;
    selectedSliceQuery.rankId = requestParams.rankId;
    selectedSliceQuery.trackId = trackId;
    selectedSliceQuery.metaType = PROCESS_TYPE::TEXT;
    selectedSliceQuery.startTime = requestParams.startTime;
    selectedSliceQuery.endTime = requestParams.endTime;
    std::vector<SliceDomain> selectedSliceVec;
    sliceAnalyzerPtr->ComputeSliceDomainVecByTrackId(selectedSliceQuery, selectedSliceVec);
    std::vector<SliceDomain> selectedPythonSlices;
    sliceAnalyzerPtr->ComputePythonFunctionSliceVecByTimeRange(selectedSliceQuery, selectedPythonSlices);

    std::vector<FlowPoint> flowPointVec = flowAnalyzerPtr->ComputeAllFlowPointBySliceId(flowQuery, requestParams.id);
    ServerLog::Info("Text unit flow points queried. rankId: ", requestParams.rankId,
        ", selectedSliceId: ", requestParams.id, ", flowPointCount: ", flowPointVec.size());
    std::unordered_map<std::string, std::vector<FlowPoint>> flowPointMap;
    ThreadQuery threadQuery;
    threadQuery.fileId = requestParams.rankId;
    std::unordered_map<uint64_t, std::pair<std::string, std::string>> threadInfo;
    sliceAnalyzerPtr->ComputeAllThreadInfo(threadQuery, threadInfo);
    std::unordered_map<uint64_t, std::vector<SliceDomain>> trackSliceCache;
    std::unordered_map<uint64_t, std::unordered_set<uint64_t>> trackPythonStackIds;
    for (const auto &slice : selectedPythonSlices) {
        trackPythonStackIds[trackId].emplace(slice.id);
    }
    selectedSliceVec.insert(selectedSliceVec.end(), selectedPythonSlices.begin(), selectedPythonSlices.end());
    std::sort(selectedSliceVec.begin(), selectedSliceVec.end(), SliceDomain::CompareTimestampASC);
    trackSliceCache[trackId] = std::move(selectedSliceVec);
    for (auto &item : flowPointVec) {
        if (trackSliceCache.count(item.trackId) == 0) {
            SliceQuery sliceQuery;
            sliceQuery.rankId = requestParams.rankId;
            sliceQuery.trackId = item.trackId;
            sliceQuery.metaType = PROCESS_TYPE::TEXT;
            sliceAnalyzerPtr->ComputeSliceDomainVecByTrackId(sliceQuery, trackSliceCache[item.trackId]);
            std::vector<SliceDomain> pythonSlices;
            sliceAnalyzerPtr->ComputePythonFunctionSliceVecByTimeRange(sliceQuery, pythonSlices);
            for (const auto &slice : pythonSlices) {
                trackPythonStackIds[item.trackId].emplace(slice.id);
            }
            auto &cachedSlices = trackSliceCache[item.trackId];
            cachedSlices.insert(cachedSlices.end(), pythonSlices.begin(), pythonSlices.end());
            std::sort(cachedSlices.begin(), cachedSlices.end(), SliceDomain::CompareTimestampASC);
        }
        auto &sliceVec = trackSliceCache[item.trackId];
        auto it = flowAnalyzerPtr->ComputeSliceByFlowPoint(item, sliceVec);
        if (it != sliceVec.end()) {
            const bool isPythonStack = trackPythonStackIds[item.trackId].count(it->id) > 0;
            item.depth = it->depth;
            item.id = it->id;
            item.duration = it->endTime - it->timestamp;
            item.tid = GetTextSearchThreadId(threadInfo[item.trackId].second, isPythonStack);
            item.metaType = GetTextSearchMetaType(isPythonStack);
            ServerLog::Info("Text unit flow endpoint resolved. rankId: ", requestParams.rankId,
                ", flowId: ", item.flowId, ", trackId: ", item.trackId, ", sliceId: ", item.id,
                ", isPythonStack: ", isPythonStack, ", depth: ", item.depth, ", tid: ", item.tid);
        }
        item.pid = threadInfo[item.trackId].first;
        if (item.tid.empty()) {
            item.tid = threadInfo[item.trackId].second;
            item.metaType = GetTextSearchMetaType(false);
        }
        item.rankId = requestParams.rankId;
        flowPointMap[item.flowId].emplace_back(item);
    }
    AssembleUnitFlowsBody(responseBody, minTimestamp, flowPointMap);
    ServerLog::Info("Text unit flows assembled. rankId: ", requestParams.rankId,
        ", selectedSliceId: ", requestParams.id, ", categoryCount: ", responseBody.unitAllFlows.size());
    return true;
}

bool TextTraceDatabase::SetCardAlias(
    const Protocol::SetCardAliasParams &requestParams, Protocol::SetCardAliasBody &responseBody) {
    if (!CreateMetaDataTableForText()) {
        ServerLog::Error("Failed to create meta data table for text.");
        return false;
    }
    return UpdateMetaDataTable(cardAliasName, requestParams.cardAlias);
}

std::string TextTraceDatabase::QueryCardAlias() {
    std::string cardAlias = GetValueFromMetaDataTable(cardAliasName);
    if (cardAlias.empty()) {
        return "";
    }
    return cardAlias;
}

void TextTraceDatabase::QuerySimulationUintFlows(
    const UnitFlowsParams &requestParams, UnitFlowsBody &responseBody, uint64_t minTimestamp) {
    SliceDto sliceDto;
    std::set<std::string> flowIdSet;
    QuerySliceDtoById(requestParams.id, sliceDto);
    flowIdSet.emplace(sliceDto.flagId);
    std::map<std::string, std::vector<UnitSingleFlow>> flowMap;
    std::vector<UnitCatFlows> unitAllFlow;
    for (const auto &flowId : flowIdSet) {
        std::vector<FlowDetailDto> flowDetailVec = QuerySingleFlowDetail(flowId);
        std::map<uint64_t, std::pair<std::string, std::string>> threadMap = QueryAllThreadMap();
        for (auto &item : flowDetailVec) {
            std::vector<SimpleSlice> simpliceVec = QuerySimpleSliceByFlagAndTrackId(item.flowId, item.trackId);
            if (std::empty(simpliceVec)) {
                continue;
            }
            item.tid = threadMap[item.trackId].first;
            item.pid = threadMap[item.trackId].second;
            item.depth = simpliceVec.front().depth;
            item.timestamp = item.flowTimestamp;
        }
        flowAnalyzerPtr->ComputeCategoryAndFlowMap(flowDetailVec, flowMap, minTimestamp);
    }
    for (const auto &item : flowMap) {
        UnitCatFlows unitCatFlows;
        unitCatFlows.cat = item.first;
        unitCatFlows.flows = item.second;
        unitAllFlow.emplace_back(unitCatFlows);
    }
    responseBody.unitAllFlows = unitAllFlow;
}

bool TextTraceDatabase::QuerySliceDtoById(const std::string &sliceId, SliceDto &sliceDto) {
    std::string sliceSql = QUERY_SLICE_BY_ID_SQL;
    auto sliceStmt = CreatPreparedStatement(sliceSql);
    if (sliceStmt == nullptr) {
        ServerLog::Error("Query slice by id failed to prepare sql.");
        return false;
    }
    auto sliceSet = sliceStmt->ExecuteQuery(sliceId);
    if (sliceSet == nullptr) {
        ServerLog::Error("Query slice by id failed to get result set.", sliceStmt->GetErrorMessage());
        return false;
    }
    while (sliceSet->Next()) {
        int col = resultStartIndex;
        sliceDto.trackId = sliceSet->GetUint64(col++);
        sliceDto.flagId = sliceSet->GetString(col++);
    }
    return true;
}

bool TextTraceDatabase::QuerySliceDtoList(std::vector<SliceDto> &sliceDtoList) {
    const std::string sliceSql = "select id, timestamp, duration, depth, track_id,"
                                 "name, args, cat, flag_id, group_id from slice";
    const auto sliceStmt = CreatPreparedStatement(sliceSql);
    if (sliceStmt == nullptr) {
        ServerLog::Error("Query slice list failed to prepare sql.");
        return false;
    }
    const auto sliceSet = sliceStmt->ExecuteQuery();
    if (sliceSet == nullptr) {
        ServerLog::Error("Query slice list failed to get result set.", sliceStmt->GetErrorMessage());
        return false;
    }
    while (sliceSet->Next()) {
        int col = resultStartIndex;
        sliceDtoList.push_back(SliceDto{
            .id = sliceSet->GetUint64(col++),
            .timestamp = sliceSet->GetUint64(col++),
            .duration = sliceSet->GetUint64(col++),
            .depth = sliceSet->GetUint32(col++),
            .trackId = sliceSet->GetUint64(col++),
            .name = sliceSet->GetString(col++),
            .args = sliceSet->GetString(col++),
            .cat = sliceSet->GetString(col++),
            .flagId = sliceSet->GetString(col++),
            .groupId = sliceSet->GetString(col++),
        });
    }
    return true;
}

std::vector<SimpleSlice> TextTraceDatabase::QuerySimpleSliceByFlagAndTrackId(
    const std::string &flagId, uint64_t trackId) {
    std::string sliceSql = QUERY_SLICE_BY_FLAG_ID_SQL;
    auto sliceStmt = CreatPreparedStatement(sliceSql);
    std::vector<SimpleSlice> simpleSliceVec;
    if (sliceStmt == nullptr) {
        ServerLog::Error("Query simple slice by flag and trackId failed to prepare sql.");
        return simpleSliceVec;
    }
    auto sliceSet = sliceStmt->ExecuteQuery(flagId, trackId);
    if (sliceSet == nullptr) {
        ServerLog::Error(
            "Query simple slice by flag and trackId failed to get result set.", sliceStmt->GetErrorMessage());
        return simpleSliceVec;
    }
    while (sliceSet->Next()) {
        SimpleSlice simpleSlice;
        uint64_t id = sliceSet->GetUint64("id");
        simpleSlice.id = id;
        simpleSlice.depth = sliceSet->GetUint32("depth");
        simpleSliceVec.emplace_back(simpleSlice);
    }
    ServerLog::Info("simple slice array size is: ", simpleSliceVec.size());
    return simpleSliceVec;
}

bool TextTraceDatabase::QueryUnitsMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    if (CheckTableExist("nsys_track_meta")) {
        return QueryNsysTrackTree(*this, fileId, metaData);
    }
    std::map<uint64_t, uint32_t> ordinaryDepths;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const auto depthQuery = [&](const std::string &name, const std::string &summary, const std::string &source) {
        if (CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH") && ImportArtifactStore::IsCurrent(*this)) {
            if (auto stmt = CreatPreparedStatement(summary)) { return stmt; }
        }
        return ImportArtifactStore::Prepare(*this, name, source);
    };
    auto ordinaryStmt = depthQuery("text_track_depth", "SELECT track_id,maxDepth FROM INSIGHT_IMPORT_TEXT_DEPTH WHERE kind=0",
        "SELECT track_id, COALESCE(MAX(depth) + 1, 0) AS maxDepth FROM slice "
        "WHERE cat IS NULL OR cat != 'python_function' GROUP BY track_id");
    if (ordinaryStmt != nullptr) {
        auto ordinaryRs = ordinaryStmt->ExecuteQuery();
        while (ordinaryRs != nullptr && ordinaryRs->Next()) {
            ordinaryDepths[ordinaryRs->GetUint64("track_id")] = ordinaryRs->GetUint32("maxDepth");
        }
    }

    std::map<std::pair<std::string, std::string>, uint32_t> pythonThreadDepths;
    auto pythonStmt = depthQuery("text_python_depth",
        "SELECT t.pid,t.tid,MAX(s.maxDepth) AS maxDepth FROM INSIGHT_IMPORT_TEXT_DEPTH s "
        "JOIN thread t ON s.track_id=t.track_id WHERE s.kind=1 GROUP BY t.pid,t.tid",
        "SELECT t.pid, t.tid, COALESCE(MAX(s.depth) + 1, 0) AS maxDepth "
        "FROM slice s JOIN thread t ON s.track_id = t.track_id WHERE s.cat = 'python_function' GROUP BY t.pid, t.tid");
    if (pythonStmt != nullptr) {
        auto pythonRs = pythonStmt->ExecuteQuery();
        while (pythonRs != nullptr && pythonRs->Next()) {
            pythonThreadDepths[{pythonRs->GetString("pid"), pythonRs->GetString("tid")}] =
                pythonRs->GetUint32("maxDepth");
        }
    }
    lock.unlock();
    std::string pythonStackMetaType = ENUM_TO_STR(PROCESS_TYPE::PYTHON_STACK).value_or("");

    std::vector<Process> processes = QueryAllProcess();
    std::map<std::string, std::vector<Thread>> threads = QueryAllThreadInfo();
    std::map<std::pair<std::string, std::string>, std::string> counters = QueryAllCounterInfo();
    std::vector<std::unique_ptr<Protocol::UnitTrack>> tempMetaData;
    for (const auto &item : processes) {
        std::unique_ptr<Protocol::UnitTrack> process = std::make_unique<Protocol::UnitTrack>();
        process->type = "process";
        process->metaData.processName = item.name;
        process->metaData.label = item.label;
        process->metaData.cardId = fileId;
        process->metaData.processId = item.pid;
        process->metaData.parentProcessId = item.parentPid;
        std::vector<Thread> pthreads = threads[item.pid];
        for (const auto &tThread : pthreads) {
            AddThreadTrack(fileId, counters, process, tThread);
            if (!process->children.empty() && process->children.back()->type == "thread") {
                process->children.back()->metaData.maxDepth = ordinaryDepths[tThread.trackId];
            }
        }
        std::vector<std::unique_ptr<Protocol::UnitTrack>> processChildren;
        processChildren.reserve(process->children.size() + pythonThreadDepths.size());
        for (auto &child : process->children) {
            std::unique_ptr<UnitTrack> pythonStack;
            auto pythonDepthIt = pythonThreadDepths.find({item.pid, child->metaData.threadId});
            if (child->type == "thread" && pythonDepthIt != pythonThreadDepths.end()) {
                pythonStack = std::make_unique<UnitTrack>();
                pythonStack->type = "thread";
                pythonStack->metaData.metaType = pythonStackMetaType;
                pythonStack->metaData.cardId = fileId;
                pythonStack->metaData.processId = item.pid;
                pythonStack->metaData.processName = item.name;
                pythonStack->metaData.threadId = TEXT_PYTHON_STACK_THREAD_ID_PREFIX + child->metaData.threadId;
                pythonStack->metaData.threadName = "Python Stack " + child->metaData.threadId;
                pythonStack->metaData.maxDepth = pythonDepthIt->second;
            }
            if (pythonStack != nullptr) {
                processChildren.emplace_back(std::move(pythonStack));
            }
            processChildren.emplace_back(std::move(child));
        }
        process->children = std::move(processChildren);
        tempMetaData.emplace_back(std::move(process));
    }
    TraceDatabaseHelper::ComputeTree(metaData, processes, tempMetaData);
    GroupCounterMetadata(fileId, metaData);
    return true;
}

bool TextTraceDatabase::IsMetricsUnit(const std::string &processId, const std::string &metaType) {
    return processId == CPU_METRICS_PROCESS_ID || metaType == CPU_METRICS_META_TYPE ||
        processId == NPU_METRICS_PROCESS_ID || metaType == NPU_METRICS_META_TYPE;
}

std::unique_ptr<Protocol::UnitTrack> TextTraceDatabase::GenerateMetricsUnitTrack(const std::string &fileId,
    const std::string &processId, const std::string &processName, const std::string &metaType) {
    std::unique_ptr<UnitTrack> metrics = std::make_unique<UnitTrack>();
    metrics->type = "label";
    metrics->metaData.cardId = fileId;
    metrics->metaData.processId = processId;
    metrics->metaData.processName = processName;
    metrics->metaData.metaType = metaType;
    return metrics;
}

std::unique_ptr<Protocol::UnitTrack> TextTraceDatabase::GenerateCpuMetricsUnitTrack(const std::string &fileId) {
    return GenerateMetricsUnitTrack(fileId, CPU_METRICS_PROCESS_ID, CPU_METRICS_PROCESS_NAME, CPU_METRICS_META_TYPE);
}

std::unique_ptr<Protocol::UnitTrack> TextTraceDatabase::GenerateNpuMetricsUnitTrack(const std::string &fileId) {
    return GenerateMetricsUnitTrack(fileId, NPU_METRICS_PROCESS_ID, NPU_METRICS_PROCESS_NAME, NPU_METRICS_META_TYPE);
}

bool TextTraceDatabase::IsCpuCounterUnit(
    const Protocol::UnitTrack &counterUnit, const Protocol::UnitTrack &parentUnit) {
    std::string parentLabel = StringUtil::ToLower(parentUnit.metaData.label);
    if (parentLabel == "cpu" || parentLabel == "host") {
        return true;
    }
    if (parentLabel == "npu") {
        return false;
    }

    std::string counterName = StringUtil::ToLower(counterUnit.metaData.threadName);
    if (counterName.empty()) {
        counterName = StringUtil::ToLower(counterUnit.metaData.processName);
    }
    if (StringUtil::Contains(counterName, "npu") || StringUtil::Contains(counterName, "hbm") ||
        StringUtil::Contains(counterName, "llc") || StringUtil::Contains(counterName, "ai core") ||
        StringUtil::Contains(counterName, "acc_pmu") || StringUtil::Contains(counterName, "stars") ||
        StringUtil::Contains(counterName, "qos") || StringUtil::Contains(counterName, "ddr") ||
        StringUtil::Contains(counterName, "pcie") || StringUtil::Contains(counterName, "nic") ||
        StringUtil::Contains(counterName, "hccs") || StringUtil::Contains(counterName, "sample_pmu")) {
        return false;
    }
    return (StringUtil::StartWith(counterName, "cpu") && StringUtil::Contains(counterName, "usage")) ||
        StringUtil::Contains(counterName, "disk usage") || StringUtil::Contains(counterName, "memory usage") ||
        StringUtil::Contains(counterName, "mem usage") || StringUtil::Contains(counterName, "network usage");
}

void TextTraceDatabase::AppendCounterGroup(Protocol::UnitTrack &metricsUnit, const Protocol::UnitTrack &parentUnit,
    std::vector<std::unique_ptr<Protocol::UnitTrack>> &counterChildren) {
    if (counterChildren.empty()) {
        return;
    }
    std::unique_ptr<UnitTrack> counterGroup = std::make_unique<UnitTrack>();
    counterGroup->type = "label";
    counterGroup->metaData = parentUnit.metaData;
    counterGroup->children = std::move(counterChildren);
    metricsUnit.children.emplace_back(std::move(counterGroup));
}

bool TextTraceDatabase::ExtractCounterMetadata(std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData,
    Protocol::UnitTrack &cpuMetrics, Protocol::UnitTrack &npuMetrics) {
    bool hasCounter = false;
    for (auto unitIt = metaData.begin(); unitIt != metaData.end();) {
        if (*unitIt == nullptr) {
            unitIt = metaData.erase(unitIt);
            continue;
        }

        bool hasChildCounter = ExtractCounterMetadata((*unitIt)->children, cpuMetrics, npuMetrics);
        std::vector<std::unique_ptr<UnitTrack>> cpuCounterChildren;
        std::vector<std::unique_ptr<UnitTrack>> npuCounterChildren;
        for (auto childIt = (*unitIt)->children.begin(); childIt != (*unitIt)->children.end();) {
            if (*childIt != nullptr && (*childIt)->type == "counter") {
                if (IsCpuCounterUnit(**childIt, **unitIt)) {
                    cpuCounterChildren.emplace_back(std::move(*childIt));
                } else {
                    npuCounterChildren.emplace_back(std::move(*childIt));
                }
                childIt = (*unitIt)->children.erase(childIt);
            } else {
                ++childIt;
            }
        }

        bool hasDirectCounter = !cpuCounterChildren.empty() || !npuCounterChildren.empty();
        AppendCounterGroup(cpuMetrics, **unitIt, cpuCounterChildren);
        AppendCounterGroup(npuMetrics, **unitIt, npuCounterChildren);

        bool hasCounterInUnit = hasChildCounter || hasDirectCounter;
        hasCounter = hasCounter || hasCounterInUnit;
        if (hasCounterInUnit && (*unitIt)->children.empty()) {
            unitIt = metaData.erase(unitIt);
            continue;
        }
        ++unitIt;
    }
    return hasCounter;
}

void TextTraceDatabase::GroupCounterMetadata(
    const std::string &fileId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &metaData) {
    auto cpuMetrics = GenerateCpuMetricsUnitTrack(fileId);
    auto npuMetrics = GenerateNpuMetricsUnitTrack(fileId);
    ExtractCounterMetadata(metaData, *cpuMetrics, *npuMetrics);
    if (!cpuMetrics->children.empty()) {
        metaData.emplace_back(std::move(cpuMetrics));
    }
    if (!npuMetrics->children.empty()) {
        metaData.emplace_back(std::move(npuMetrics));
    }
}

void TextTraceDatabase::AddThreadTrack(const std::string &fileId,
    std::map<std::pair<std::string, std::string>, std::string> &counters, std::unique_ptr<Protocol::UnitTrack> &process,
    const Thread &tThread) {
    std::unique_ptr<UnitTrack> thread = std::make_unique<UnitTrack>();
    thread->metaData.metaType = "TEXT";
    const std::string threadName = tThread.threadName;
    auto it = counters.find({tThread.pid, threadName});
    if (it == counters.end()) { // thread
        thread->type = "thread";
        thread->metaData.cardId = fileId;
        thread->metaData.processId = tThread.pid;
        thread->metaData.threadId = tThread.tid;
        thread->metaData.threadName = threadName;
        // 解开 threadName = "Group {groupNameValue} Communication" 的形式，获取 {groupNameValue}
        if (StringUtil::StartWith(threadName, "Group") &&
            StringUtil::EndWith(threadName, "Communication")) {
            const std::string groupNameValue = ExtractGroupNameValue(threadName);
            if (TraceDatabaseHelper::IsValidHCCLGroupNameValue(groupNameValue)) {
                thread->metaData.groupNameValue = groupNameValue;
            }
        }
    } else { // counter
        thread->type = "counter";
        thread->metaData.cardId = fileId;
        thread->metaData.processId = tThread.pid;
        thread->metaData.threadName = threadName;
        thread->metaData.dataType = GetCounterDataType(it->second);
    }
    process->children.emplace_back(std::move(thread));
}

std::vector<Process> TextTraceDatabase::QueryAllProcess() {
    std::vector<Process> res;
    const bool verbatim = TraceTime::Instance().GetIsSimulation() ||
        (CheckTableExist("status_info") && CheckValueFromStatusInfoTable("process_title_verbatim", "1"));
    std::string sql = "SELECT pid, process_name, label, process_sort_index, parentPid FROM process ORDER BY "
                      "process_sort_index ASC, process_name ASC";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query all process failed!.");
        return res;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query all process failed to get result set.", stmt->GetErrorMessage());
        return res;
    }
    while (resultSet->Next()) {
        Process process;
        process.pid = resultSet->GetString("pid");
        process.name = resultSet->GetString("process_name");
        if (!verbatim && process.name != process.pid) {
            process.name += " (" + process.pid + ")";
        }
        process.label = resultSet->GetString("label");
        process.sortIndex = resultSet->GetUint32("process_sort_index");
        process.parentPid = resultSet->GetString("parentPid");
        res.emplace_back(process);
    }
    return res;
}

std::map<std::string, std::vector<Thread>> TextTraceDatabase::QueryAllThreadInfo() {
    std::map<std::string, std::vector<Thread>> res;
    std::string sql = "select track_id,tid, pid, thread_name, thread_sort_index FROM thread where pid is not null "
                      "ORDER BY pid ASC, thread_sort_index ASC, thread_name ASC";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query all thread failed!.");
        return res;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query all thread failed to get result set.", stmt->GetErrorMessage());
        return res;
    }
    while (resultSet->Next()) {
        Thread thread;
        thread.trackId = resultSet->GetUint64("track_id");
        thread.tid = resultSet->GetString("tid");
        thread.pid = resultSet->GetString("pid");
        thread.threadName = resultSet->GetString("thread_name");
        thread.sortIndex = resultSet->GetUint32("thread_sort_index");
        res[thread.pid].emplace_back(thread);
    }
    return res;
}

std::map<std::string, std::string> TextTraceDatabase::QueryAllModelIdOfAscendHardwareThreads() {
    std::map<std::string, std::string> res;
    // INSTR: 比 like 语句更快的子字符串搜索方法
    if (ImportArtifactStore::ReadTextModelIds(*this, GetValueFromStatusInfoTable(timelineParseStatus), res)) {
        return res;
    }
    const auto stmt = ImportArtifactStore::Prepare(*this, "text_model_ids", TEXT_MODEL_ID_SQL);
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
        auto args = resultSet->GetString("args");
        std::string error;
        auto json = JsonUtil::TryParse(args, error);
        if (!json.has_value() || !error.empty()) {
            continue;
        }
        std::string modelId;
        if (JsonUtil::IsJsonKeyValid(json.value(), "Model Id")) {
            modelId = JsonUtil::GetString(json.value(), "Model Id");
        }
        if (JsonUtil::IsJsonKeyValid(json.value(), "model id")) {
            modelId = JsonUtil::GetString(json.value(), "model id");
        }
        res[tid] = modelId;
    }
    return res;
}

std::map<std::pair<std::string, std::string>, std::string> TextTraceDatabase::QueryAllCounterInfo() {
    std::map<std::pair<std::string, std::string>, std::string> res;
    std::string sql = "SELECT pid,name, args FROM counter group by pid, name";
    auto stmt = ImportArtifactStore::Prepare(*this, "text_counter_metadata", sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query all counter info failed!.");
        return res;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query all counter info failed to get result set.", stmt->GetErrorMessage());
        return res;
    }
    while (resultSet->Next()) {
        std::string pid = resultSet->GetString("pid");
        std::string name = resultSet->GetString("name");
        std::string args = resultSet->GetString("args");
        res[{pid, name}] = args;
    }
    return res;
}

std::vector<std::string> TextTraceDatabase::GetCounterDataType(const std::string &args) {
    std::vector<std::string> type{};
    if (args.empty()) {
        return type;
    }
    rapidjson::Document document;
    document.Parse(args.c_str(), args.length()); // 解析，Parse() 不会抛异常
    if (document.HasParseError()) { // 通过HasParseError()来判断解析是否成功
        ServerLog::Error("Get counter data type. Parse failed: ", document.GetParseError(), " at offset ",
            document.GetErrorOffset());
        return type;
    }
    if (!document.IsObject()) {
        ServerLog::Error("Get counter data type. Parse json is not object: %", args);
        return type;
    }
    for (auto it = document.MemberBegin(); it != document.MemberEnd(); ++it) {
        if (it->name.IsString()) {
            type.emplace_back(it->name.GetString());
        } else {
            ServerLog::Warn("Counter data type is not string. args:", args, ". nameType: ", it->name.GetType());
        }
    }
    std::sort(type.begin(), type.end()); // 与metadata数据顺序一致，可能是因为使用json开源软件不一致
    return type;
}

bool TextTraceDatabase::QueryExtremumTimestamp(uint64_t &min, uint64_t &max) {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    auto stmt = CheckTableExist("INSIGHT_IMPORT_TEXT_TIME") && ImportArtifactStore::IsCurrent(*this)
        ? CreatPreparedStatement("SELECT totalMinTimestamp,totalMaxTimestamp FROM INSIGHT_IMPORT_TEXT_TIME") : nullptr;
    if (!stmt) { stmt = ImportArtifactStore::Prepare(*this, "text_time_range", QUERY_EXETREME_TIME_SQL); }
    if (stmt == nullptr) {
        ServerLog::Error("Query extremum timestamp failed!.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query extremum timestamp failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        min = resultSet->GetUint64("totalMinTimestamp");
        max = resultSet->GetUint64("totalMaxTimestamp");
    }
    return true;
}

void TextTraceDatabase::DiscardPendingImportData() {
    sliceCache.clear();
    flowCache.clear();
    counterCache.clear();
    simulationThreadInfoCache.clear();
    simulationProcessInfoCache.clear();
    ReleaseStmt();
}

bool TextTraceDatabase::CommitData() {
    if (!sliceCache.empty()) {
        if (!InsertSliceList(sliceCache)) {
            return false;
        }
        sliceCache.clear();
    }
    if (!flowCache.empty()) {
        if (!InsertFlowList(flowCache)) {
            return false;
        }
        flowCache.clear();
    }
    if (!counterCache.empty()) {
        if (!InsertCounterList(counterCache)) {
            return false;
        }
        counterCache.clear();
    }
    if (!simulationThreadInfoCache.empty()) {
        if (!InsertSimulationThreadList()) {
            return false;
        }
        simulationThreadInfoCache.clear();
    }
    if (!simulationProcessInfoCache.empty()) {
        if (!InsertSimulationProcessList()) {
            return false;
        }
        simulationProcessInfoCache.clear();
    }
    if (!traceTaskSummaryCache.empty()) {
        if (!InsertTraceTaskSummaryList(traceTaskSummaryCache)) {
            return false;
        }
        traceTaskSummaryCache.clear();
    }
    if (!traceIrqDetailCache.empty()) {
        if (!InsertTraceIrqDetailList(traceIrqDetailCache)) {
            return false;
        }
        traceIrqDetailCache.clear();
    }
    return true;
}

uint32_t TextTraceDatabase::SearchSliceNameCount(const Protocol::SearchCountParams &params) {
    uint32_t result = 0;
    std::string sql = TextSqlConstant::GetSearchSliceNameCountSql(params.isMatchExact, params.isMatchCase);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name count failed!.");
        return 0;
    }
    auto resultSet = stmt->ExecuteQuery(params.searchContent);
    if (resultSet == nullptr) {
        ServerLog::Error("Query slice name count. Failed to get result set.", stmt->GetErrorMessage());
        return 0;
    }
    if (resultSet->Next()) {
        result = resultSet->GetUint32("count");
    }
    return result;
}

uint32_t TextTraceDatabase::SearchSliceNameCount(
    const Protocol::SearchCountParams &params, const std::vector<TrackQuery> &trackQuery) {
    if (HasNsysSearchSelection(params.rankId, trackQuery)) {
        return CountNsysSearchSlices(*this, params, trackQuery);
    }
    uint32_t result = 0;
    if (trackQuery.empty() && !params.metadataList.empty()) {
        return result;
    }
    if (trackQuery.empty()) {
        return SearchSliceNameCount(params);
    }
    std::string sql;
    // 根据是否有二级筛选，生成不同的SQL
    if (!params.nameFilter.empty()) {
        sql = TextSqlConstant::GetSearchSliceCountWithLockRangeAndFilterSql(params.isMatchExact, params.isMatchCase);
    } else {
        sql = TextSqlConstant::GetSearchSliceNameCountSql(params.isMatchExact, params.isMatchCase);
        sql += " AND track_id = ? AND timestamp >= ? AND end_time <= ? ";
    }
    std::vector<std::string> sqls;
    for (const auto &item : trackQuery) {
        sqls.emplace_back(sql + GetTextPythonFunctionFilterSql(item.isPythonStack, params.nameFilter.empty() ? "" : "s"));
    }
    sql = StringUtil::join(sqls, " UNION ALL ");
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name count failed!.");
        return 0;
    }
    // 根据是否有二级筛选，绑定不同的参数
    if (!params.nameFilter.empty()) {
        for (const auto &item : trackQuery) {
            stmt->BindParams(params.searchContent, params.nameFilter, item.trackId, item.startTime, item.endTime);
        }
    } else {
        for (const auto &item : trackQuery) {
            stmt->BindParams(params.searchContent, item.trackId, item.startTime, item.endTime);
        }
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query slice name count. Failed to get result set.", stmt->GetErrorMessage());
        return 0;
    }
    while (resultSet->Next()) {
        const uint32_t count = resultSet->GetUint32("count");
        if (result > UINT32_MAX - count) {
            ServerLog::Warn("Sum of searching slice name count is overflow.");
            break;
        }
        result += count;
    }
    return result;
}

bool TextTraceDatabase::SearchSliceNameWithOutLock(const Protocol::SearchSliceParams &params, int index,
    uint64_t minTimestamp, Protocol::SearchSliceBody &responseBody) {
    std::string sql = TextSqlConstant::GetSearchSliceNameSql(params.isMatchExact, params.isMatchCase);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery(minTimestamp, params.searchContent, index);
    if (resultSet == nullptr) {
        ServerLog::Error("Query slice name. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    if (!resultSet->Next()) {
        return false;
    }
    uint64_t id = resultSet->GetUint64("id");
    bool isPythonStack = resultSet->GetString("cat") == TEXT_PYTHON_FUNCTION_CAT;
    responseBody.id = std::to_string(id);
    responseBody.pid = resultSet->GetString("pid");
    responseBody.tid = GetTextSearchThreadId(resultSet->GetString("tid"), isPythonStack);
    responseBody.metaType = GetTextSearchMetaType(isPythonStack);
    responseBody.startTime = resultSet->GetUint64("startTime");
    responseBody.duration = resultSet->GetUint64("duration");
    responseBody.depth = resultSet->GetUint32("depth");
    return true;
}

bool TextTraceDatabase::SearchSliceName(const Protocol::SearchSliceParams &params, int index, uint64_t minTimestamp,
    Protocol::SearchSliceBody &responseBody, const std::vector<TrackQuery> &trackQuery) {
    if (HasNsysSearchSelection(params.rankId, trackQuery)) {
        return FindNsysSearchSlice(*this, params, trackQuery, index, minTimestamp, responseBody);
    }
    if (std::empty(trackQuery)) {
        return SearchSliceNameWithOutLock(params, index, minTimestamp, responseBody);
    }
    std::string nameMatch = TextSqlConstant::GetSearchNameSqlSuffix(params.isMatchExact, params.isMatchCase);
    nameMatch += " AND track_id = ? AND timestamp >= ? AND end_time <= ?";
    std::string baseSql = "SELECT id, pid, tid, timestamp - ? as startTime, duration, track_id AS trackId, cat, depth"
                          " FROM " +
        SLICE_TABLE + " JOIN " + THREAD_TABLE + " USING (track_id) WHERE " + nameMatch;
    std::vector<std::string> sqls;
    for (const auto &item : trackQuery) {
        sqls.emplace_back(baseSql + GetTextPythonFunctionFilterSql(item.isPythonStack));
    }
    std::string sql;
    sql = StringUtil::join(sqls, " UNION ALL ");
    sql += " ORDER BY startTime ASC, track_id ASC, id ASC LIMIT 1 OFFSET ?";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query slice name failed!.");
        return false;
    }
    for (const auto &item : trackQuery) {
        stmt->BindParams(minTimestamp, params.searchContent, item.trackId, item.startTime, item.endTime);
    }
    stmt->BindParams(index);
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query slice name. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    if (!resultSet->Next()) {
        return false;
    }
    uint64_t id = resultSet->GetUint64("id");
    bool isPythonStack = resultSet->GetString("cat") == TEXT_PYTHON_FUNCTION_CAT;
    responseBody.id = std::to_string(id);
    responseBody.pid = resultSet->GetString("pid");
    responseBody.tid = GetTextSearchThreadId(resultSet->GetString("tid"), isPythonStack);
    responseBody.metaType = GetTextSearchMetaType(isPythonStack);
    responseBody.startTime = resultSet->GetUint64("startTime");
    responseBody.duration = resultSet->GetUint64("duration");
    responseBody.depth = resultSet->GetUint32("depth");
    return true;
}

bool TextTraceDatabase::QueryHostSlicesByName(const std::string &sliceName, const std::string &metaType,
    std::vector<Protocol::SimpleSlice> &result) {
    if (metaType != "PYTORCH_API_PYTHON_STACK") {
        return true;
    }

    std::string sql = "SELECT slice.id, thread.pid, slice.timestamp, slice.duration FROM " + sliceTable +
        " slice JOIN " + threadTable + " thread ON slice.track_id = thread.track_id WHERE slice.name = ?" +
        GetTextPythonFunctionFilterSql(true, "slice");
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query text python stack slices by name failed to prepare sql.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery(sliceName);
    if (resultSet == nullptr) {
        ServerLog::Error("Query text python stack slices by name failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SimpleSlice slice;
        slice.name = sliceName;
        slice.pid = resultSet->GetString("pid");
        slice.metaType = metaType;
        slice.timestamp = resultSet->GetUint64("timestamp");
        slice.duration = resultSet->GetUint64("duration");
        slice.id = resultSet->GetUint64("id");
        result.emplace_back(slice);
    }
    return true;
}

bool TextTraceDatabase::QueryDeviceSlicesByName(const std::string &rankId, const std::string &sliceName,
    const std::string &metaType, std::vector<Protocol::SimpleSlice> &result) {
    (void)rankId;
    (void)sliceName;
    (void)metaType;
    (void)result;
    return true;
}

bool TextTraceDatabase::QueryTextSlicesByName(const std::string &sliceName, const std::string &metaType,
    std::vector<Protocol::SimpleSlice> &result) {
    if (metaType != "TEXT") {
        return true;
    }

    std::string sql = "SELECT slice.id, thread.pid, slice.timestamp, slice.duration FROM " + sliceTable +
        " slice JOIN " + threadTable + " thread ON slice.track_id = thread.track_id WHERE slice.name = ?" +
        GetTextPythonFunctionFilterSql(false, "slice");
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query text slices by name failed to prepare sql.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery(sliceName);
    if (resultSet == nullptr) {
        ServerLog::Error("Query text slices by name failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SimpleSlice slice;
        slice.name = sliceName;
        slice.pid = resultSet->GetString("pid");
        slice.metaType = metaType;
        slice.timestamp = resultSet->GetUint64("timestamp");
        slice.duration = resultSet->GetUint64("duration");
        slice.id = resultSet->GetUint64("id");
        result.emplace_back(slice);
    }
    return true;
}

bool TextTraceDatabase::QueryFlowCategoryList(std::vector<std::string> &categories, const std::string &rankId) {
    // A report has only async_gpu edges, or no edges at all.
    std::string sql = DataBaseManager::Instance().IsNsysReport(rankId) ? "SELECT cat FROM flow LIMIT 1"
                                                                       : "SELECT cat FROM flow GROUP BY cat";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query flow category list failed!.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query flow category list. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        categories.emplace_back(resultSet->GetString(resultStartIndex));
    }
    return true;
}

std::vector<uint64_t> TextTraceDatabase::QueryAllTrackIdsByPid(std::string pid) {
    std::vector<uint64_t> trackIds;
    std::string sql = "Select track_id AS trackId from " + threadTable + " where pid = ? ;";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query all track ids by pid failed!.");
        return trackIds;
    }
    auto resultSet = stmt->ExecuteQuery(pid);
    if (resultSet == nullptr) {
        ServerLog::Error("Query all track ids by pid. Failed to get result set.", stmt->GetErrorMessage());
        return trackIds;
    }
    while (resultSet->Next()) {
        int col = resultStartIndex;
        uint64_t trackId = resultSet->GetUint64(col++);
        trackIds.emplace_back(trackId);
    }
    return trackIds;
}

bool TextTraceDatabase::QueryUnitCounter(
    Protocol::UnitCounterParams &params, uint64_t minTimestamp, std::vector<Protocol::UnitCounterData> &dataList) {
    std::string sql = QUERY_UNIT_COUNTER_SQL;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query unit counter failed!.");
        return false;
    }
    auto resultSet = stmt->ExecuteQuery(minTimestamp, params.pid, params.threadName, params.startTime, params.endTime);
    if (resultSet == nullptr) {
        ServerLog::Error("Query unit counter. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    std::string curArgs;
    UnitCounterData unitCounterData;
    while (resultSet->Next()) {
        unitCounterData.timestamp = resultSet->GetUint64("startTime");
        unitCounterData.valueJsonStr = resultSet->GetString("args");
        if (unitCounterData.valueJsonStr != curArgs) {
            dataList.emplace_back(unitCounterData);
            curArgs = unitCounterData.valueJsonStr;
        }
    }
    if (!dataList.empty()) {
        dataList = DownSampleUnitCounterData(dataList, counterSampleSize);
        dataList.emplace_back(unitCounterData);
    }
    return true;
}

bool TextTraceDatabase::QueryComputeStatisticsData(
    const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) {
    std::string sql = TextSqlConstant::GetComputeStatisticsSQL(requestParams.stepId);
    sqlite3_stmt *stmt = nullptr;
    int index = bindStartIndex;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        ServerLog::Error("Query compute statistics data failed!. ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    if (!requestParams.stepId.empty() && requestParams.stepId != "ALL" && requestParams.stepId.length() <= INT_MAX) {
        sqlite3_bind_text(stmt, index, requestParams.stepId.c_str(), requestParams.stepId.length(), SQLITE_TRANSIENT);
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

bool TextTraceDatabase::QueryCommunicationStatisticsData(
    const Protocol::SummaryStatisticParams &requestParams, Protocol::SummaryStatisticsBody &responseBody) {
    sqlite3_stmt *stmt = nullptr;
    int index = bindStartIndex;
    uint64_t min;
    uint64_t max;
    if (!requestParams.stepId.empty()) {
        QueryStepDuration(requestParams.stepId, min, max);
    }
    std::string sql = TextSqlConstant::GetCommunicationStatisticsSql(requestParams.stepId);
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        ServerLog::Error("Query communication statistics data failed!. ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    if (!requestParams.stepId.empty()) {
        sqlite3_bind_int64(stmt, index++, NumberUtil::CeilingClamp(min, (uint64_t)INT64_MAX));
        sqlite3_bind_int64(stmt, index, NumberUtil::CeilingClamp(max, (uint64_t)INT64_MAX));
    }
    double communicationTime = 0;
    double notOverlapTime = 0;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        auto duration = static_cast<double>(sqlite3_column_int64(stmt, col++));
        std::string overType = sqlite3_column_string(stmt, col++);
        std::strcmp(overType.c_str(), "Communication") == 0 ? communicationTime = duration : notOverlapTime = duration;
    }
    Protocol::SummaryStatisticsItem overlapItem;
    overlapItem.duration = communicationTime - notOverlapTime;
    overlapItem.overlapType = "Communication(Overlapped)";
    responseBody.summaryStatisticsItemList.push_back(overlapItem);
    Protocol::SummaryStatisticsItem notOverlapItem;
    notOverlapItem.duration = notOverlapTime;
    notOverlapItem.overlapType = "Communication(Not Overlapped)";
    responseBody.summaryStatisticsItemList.push_back(notOverlapItem);
    sqlite3_finalize(stmt);
    return true;
}

bool TextTraceDatabase::QueryStepDuration(const std::string &stepId, uint64_t &min, uint64_t &max) {
    std::string profileName = "ProfilerStep#" + stepId;
    std::string sql = "select timestamp, duration from " + sliceTable + " where name=?";
    sqlite3_stmt *stmt = nullptr;
    int index = bindStartIndex;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        ServerLog::Error("Query step duration failed!. ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    sqlite3_bind_text(stmt, index++, profileName.c_str(), -1, SQLITE_STATIC);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        int64_t tempMin = sqlite3_column_int64(stmt, col++);
        int64_t tempDur = sqlite3_column_int64(stmt, col++);
        if (tempMin >= 0 && tempDur >= 0) {
            min = static_cast<uint64_t>(tempMin);
            max = static_cast<uint64_t>(min) + static_cast<uint64_t>(tempDur);
        }
    }
    sqlite3_finalize(stmt);
    return true;
}

bool TextTraceDatabase::QueryEventsViewData(
    const EventsViewParams &params, EventsViewBody &body, uint64_t minTimestamp) {
    auto stmt = CreatPreparedStatement();
    if (stmt == nullptr) {
        return false;
    }
    return TraceDatabaseHelper::QueryEventsViewData4Text(stmt, params, body, minTimestamp);
}

bool TextTraceDatabase::QuerySystemViewData(const Protocol::SystemViewParams &requestParams,
    Protocol::SystemViewBody &responseBody, const uint64_t &minTimestamp) {
    std::string searchName = "%" + requestParams.searchName + "%";
    const std::string &timeCondSql =
        TextSqlConstant::AppendTextTimeRangeConditionSql(requestParams.startTime, requestParams.endTime);
    const LayerStatData &data = QueryLayerData(requestParams, searchName, minTimestamp, timeCondSql);
    double layerOperatorTime = data.allOperatorTime;
    if (!StringUtil::CheckSqlValid(requestParams.orderBy)) {
        ServerLog::Error("Query system view data an SQL injection attack.");
        return false;
    }
    const std::vector<std::string> layers = (requestParams.layer == "HCCL" || requestParams.layer == "COMMUNICATION")
        ? std::vector<std::string>{"hccl", "communication"}
        : std::vector{StringUtil::ToLower(requestParams.layer)};
    std::string sql =
        TextSqlConstant::GetQueryPythonViewDataSql(requestParams.order, requestParams.orderBy, layers, timeCondSql);
    uint64_t offset = (requestParams.current - 1) * requestParams.pageSize;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query system view data, fail to prepare sql.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    if (std::find(layers.begin(), layers.end(), "python") == layers.end() &&
        std::find(layers.begin(), layers.end(), "cann") == layers.end()) {
        int deviceId = StringUtil::StringToInt(requestParams.deviceId);
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(layerOperatorTime, searchName, deviceId, requestParams.pageSize, offset);
        } else {
            resultSet =
                stmt->ExecuteQuery(layerOperatorTime, searchName, deviceId, requestParams.startTime + minTimestamp,
                    requestParams.endTime + minTimestamp, requestParams.pageSize, offset);
        }
    } else {
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(layerOperatorTime, searchName, requestParams.pageSize, offset);
        } else {
            resultSet = stmt->ExecuteQuery(layerOperatorTime, searchName, requestParams.startTime + minTimestamp,
                requestParams.endTime + minTimestamp, requestParams.pageSize, offset);
        }
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Query system view data. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    TraceDatabaseHelper::SetSystemViewHelpler(std::move(resultSet), data, requestParams, responseBody);
    return true;
}

bool TextTraceDatabase::QueryExpAnaAICoreFreqData(const Protocol::SystemViewAICoreFreqParams &requestParams,
    Protocol::ExpAnaAICoreFreqBody &responseBody, std::vector<std::pair<uint64_t, uint64_t>> &freqs, uint64_t &maxFreq,
    uint64_t &minFreq) {
    const uint64_t minTimestamp = TraceTime::Instance().GetStartTime();
    const bool hasRange = requestParams.hasTimeRange || requestParams.startTime != 0 || requestParams.endTime != 0;
    const bool hasLane = requestParams.statisticsOnly && !requestParams.laneName.empty();
    const bool hasCounterRange = requestParams.statisticsOnly && requestParams.hasCounterRange;
    const int deviceId = StringUtil::StringToInt(requestParams.deviceId);
    uint64_t rangeStart = requestParams.startTime + minTimestamp;
    uint64_t rangeEnd = requestParams.endTime + minTimestamp;
    uint64_t previous = rangeStart, first = UINT64_MAX, last = 0;
    if (hasRange && requestParams.statisticsOnly) {
        const std::string scope = std::string(hasLane ? "name = ? AND pid = ? " :
            "(pid & 0x1f) = ? AND name LIKE '%AI Core Freq%' ") +
            std::string(hasCounterRange ? "AND timestamp BETWEEN ? AND ? " : "");
        auto bounds = CreatPreparedStatement("SELECT COALESCE((SELECT MAX(timestamp) FROM counter WHERE " + scope +
            "AND timestamp <= ?), ?), (SELECT MAX(timestamp) FROM counter WHERE " + scope +
            "), (SELECT MIN(timestamp) FROM counter WHERE " + scope + ")");
        if (bounds == nullptr) { return false; }
        const auto bindScope = [&]() {
            if (hasLane) { bounds->BindParams(requestParams.laneName, requestParams.lanePid); }
            else { bounds->BindParams(deviceId); }
            if (hasCounterRange) {
                bounds->BindParams(requestParams.counterStartTime + minTimestamp, requestParams.counterEndTime + minTimestamp);
            }
        };
        bindScope();
        bounds->BindParams(rangeStart, rangeStart);
        bindScope();
        bindScope();
        auto limits = bounds->ExecuteQuery();
        if (limits == nullptr || !limits->Next()) { return false; }
        previous = limits->GetUint64(resultStartIndex);
        last = limits->GetUint64(resultStartIndex + 1);
        first = limits->GetUint64(resultStartIndex + 2);
        if (!ResolveAICoreFreqRange(requestParams, minTimestamp, previous, last, rangeStart, rangeEnd, first)) { return true; }
    }
    std::string sql = TextSqlConstant::GetAICoreViewDataSql(hasRange, requestParams.statisticsOnly, hasLane, hasCounterRange);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query system view AI core freq data, fail to prepare sql.");
        return false;
    }
    if (!hasLane) {
        stmt->BindParams(deviceId);
    }
    if (hasCounterRange) {
        stmt->BindParams(requestParams.counterStartTime + minTimestamp, requestParams.counterEndTime + minTimestamp);
    }
    if (hasRange) {
        stmt->BindParams(rangeStart, rangeEnd);
    }
    if (hasLane) {
        stmt->BindParams(requestParams.laneName, requestParams.lanePid);
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query system view AI core freq data. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    AICoreFreqSamples samples(requestParams, minTimestamp, first, last, hasRange && requestParams.statisticsOnly);
    while (resultSet->Next()) {
        std::pair<uint64_t, uint64_t> detail;
        int col = resultStartIndex;
        detail.first = resultSet->GetUint64(col++);
        rapidjson::Document jsonArgs;
        if (jsonArgs.Parse(resultSet->GetString(col++).c_str()).HasParseError()) {
            ServerLog::Error("Parse AI core freq data Failed.");
            if (requestParams.statisticsOnly) {
                return false;
            }
            break;
        }
        // 确保 "MHz" 键存在且类型正确
        if (jsonArgs.HasMember("MHz") && jsonArgs["MHz"].IsString()) {
            int temp = NumberUtil::StringToInt(jsonArgs["MHz"].GetString());
            detail.second = temp < 0 ? 0 : temp;
        } else {
            ServerLog::Error("Invalid AI core freq data structure detected.");
            if (requestParams.statisticsOnly) {
                return false;
            }
            break;
        }
        responseBody.pid = resultSet->GetString(col++);
        responseBody.tid = resultSet->GetString(col++);
        samples.Add(detail.first, detail.second);
        if (!requestParams.statisticsOnly) {
            freqs.emplace_back(detail);
        }
    }
    samples.Write(responseBody, maxFreq, minFreq, requestParams.statisticsOnly);
    return true;
}

LayerStatData TextTraceDatabase::QueryLayerData(const Protocol::SystemViewParams &requestParams,
    const std::string &name, const uint64_t &minTimestamp, const std::string &timeCondSql) {
    LayerStatData layerStatData;
    std::vector<std::string> layerList = (requestParams.layer == "HCCL" || requestParams.layer == "COMMUNICATION")
        ? std::vector<std::string>{"hccl", "communication"}
        : std::vector<std::string>{StringUtil::ToLower(requestParams.layer)};
    std::string sql = TextSqlConstant::GetQueryLayerDataSql(layerList, timeCondSql);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query layer operator time, fail to prepare sql.");
        return layerStatData;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    if (std::find(layerList.begin(), layerList.end(), "python") == layerList.end() &&
        std::find(layerList.begin(), layerList.end(), "cann") == layerList.end()) {
        int deviceId = StringUtil::StringToInt(requestParams.deviceId);
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(name, deviceId);
        } else {
            resultSet = stmt->ExecuteQuery(
                name, deviceId, requestParams.startTime + minTimestamp, requestParams.endTime + minTimestamp);
        }
    } else {
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(name);
        } else {
            resultSet =
                stmt->ExecuteQuery(name, requestParams.startTime + minTimestamp, requestParams.endTime + minTimestamp);
        }
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Query layer operator time. Failed to get result set.", stmt->GetErrorMessage());
        return layerStatData;
    }
    if (resultSet->Next()) {
        layerStatData.allOperatorTime = resultSet->GetDouble("totalTime");
        layerStatData.total = resultSet->GetUint64("operatorCount");
    }
    return layerStatData;
}

std::vector<std::string> TextTraceDatabase::QueryCoreType() {
    std::vector<std::string> acceleratorCoreList;
    std::string sql = QUERY_QUERY_TYPE_SQL;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query core type, fail to prepare sql.");
        return acceleratorCoreList;
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query core type. Failed to get result set.", stmt->GetErrorMessage());
        return acceleratorCoreList;
    }
    while (resultSet->Next()) {
        std::string res = resultSet->GetString("accelerator_core");
        acceleratorCoreList.emplace_back(res);
    }
    return acceleratorCoreList;
}

uint64_t TextTraceDatabase::QueryTotalKernel(
    const Protocol::KernelDetailsParams &requestParams, uint64_t minTimestamp) {
    uint64_t total = 0;
    std::string sql =
        "SELECT count(*) FROM ("
        "    SELECT name, op_type AS type, accelerator_core AS acceleratorCore, "
        "    input_shapes AS inputShapes, input_data_types AS inputDataTypes, input_formats AS inputFormats, "
        "    output_shapes AS outputShapes, output_data_types AS outputDataTypes, "
        "    output_formats AS outputFormats FROM kernel_detail WHERE deviceId = ? ";
    if (requestParams.computingOnly) {
        sql += " AND lower(accelerator_core) NOT IN ('hccl', 'communication') ";
    }
    if (requestParams.startTime != requestParams.endTime) {
        sql += " AND (start_time + duration*1000) >= ? AND start_time <= ? ";
    }
    sql += ") subquery WHERE 1=1 ";
    for (const auto &filter : requestParams.filters) {
        if (!StringUtil::CheckSqlValid(filter.first)) {
            Server::ServerLog::Error("There is an SQL injection attack on this parameter. param: filter");
            return total;
        }
        sql += " AND lower(" + filter.first + ") LIKE lower(?) ";
    }
    if (!requestParams.coreType.empty()) {
        sql += " AND acceleratorCore = ? ";
    }
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query total kernel, fail to prepare sql.");
        return total;
    }
    stmt->BindParams(requestParams.deviceId);
    if (requestParams.startTime != requestParams.endTime) {
        stmt->BindParams(requestParams.startTime + minTimestamp, requestParams.endTime + minTimestamp);
    }
    for (const auto &filter : requestParams.filters) {
        std::string bindFilter = "%" + filter.second + "%";
        stmt->BindParams(bindFilter);
    }
    if (!requestParams.coreType.empty()) {
        stmt->BindParams(requestParams.coreType);
    }
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Query total kernel. Failed to get result set.", stmt->GetErrorMessage());
        return total;
    }
    if (resultSet->Next()) {
        total = resultSet->GetUint64("count(*)");
    }
    return total;
}

bool TextTraceDatabase::QueryKernelDetailData(const Protocol::KernelDetailsParams &requestParams,
    Protocol::KernelDetailsBody &responseBody, uint64_t minTimestamp) {
    if (!CheckTableExist(TABLE_KERNEL)) {
        responseBody.pageSize = requestParams.pageSize;
        responseBody.currentPage = requestParams.current;
        return true;
    }
    if (!StringUtil::CheckSqlValid(requestParams.orderBy)) {
        ServerLog::Error("Query kernel detail data is an SQL injection attack");
        return false;
    }
    std::string sql = TextSqlConstant::GetKernelDetailSql(requestParams);
    uint64_t offset = (requestParams.current - 1) * requestParams.pageSize;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query kernel detail data, fail to prepare sql.");
        return false;
    }
    stmt->BindParams(requestParams.deviceId);
    if (requestParams.startTime != requestParams.endTime) {
        stmt->BindParams(requestParams.startTime + minTimestamp, requestParams.endTime + minTimestamp);
    }
    for (const auto &filter : requestParams.filters) {
        std::string bindFilter = "%" + filter.second + "%";
        stmt->BindParams(bindFilter);
    }
    if (!requestParams.coreType.empty()) {
        stmt->BindParams(requestParams.coreType);
    }
    auto resultSet = stmt->ExecuteQuery(requestParams.pageSize, offset);
    if (resultSet == nullptr) {
        ServerLog::Error("Query kernel detail data. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    TraceDatabaseHelper::SetKernelDetailHelpler(std::move(resultSet), minTimestamp, responseBody);
    responseBody.pageSize = requestParams.pageSize;
    responseBody.currentPage = requestParams.current;
    const std::vector<std::string> cores = QueryCoreType();
    responseBody.acceleratorCoreList = cores;
    responseBody.count = QueryTotalKernel(requestParams, minTimestamp);
    return true;
}

bool TextTraceDatabase::QuerySystemViewTraceData(const Protocol::SystemViewParams &requestParams,
    Protocol::SystemViewTraceBody &responseBody, const uint64_t &minTimestamp)
{
    std::string searchName = "%" + requestParams.searchName + "%";
    std::string timeCondSql = TextSqlConstant::AppendTextTimeRangeConditionSql(requestParams.startTime, requestParams.endTime);
    if (timeCondSql.empty()) {
        timeCondSql = " AND 1=1 ";
    }
    if (!StringUtil::CheckSqlValid(requestParams.orderBy)) {
        ServerLog::Error("Query system view trace data an SQL injection attack.");
        return false;
    }
    std::vector<std::string> layers;
    if (requestParams.layer == "HCCL" || requestParams.layer == "COMMUNICATION") {
        layers = {"hccl", "communication"};
    } else {
        layers = {StringUtil::ToLower(requestParams.layer)};
    }
    std::string sql = TextSqlConstant::GetQueryPythonViewTraceDataSql(requestParams.order, requestParams.orderBy, layers, timeCondSql);
    uint64_t offset = (requestParams.current - 1) * requestParams.pageSize;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query system view trace data, fail to prepare sql.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    if (std::find(layers.begin(), layers.end(), "python") == layers.end()
        && std::find(layers.begin(), layers.end(), "cann") == layers.end()) {
        int deviceId = StringUtil::StringToInt(requestParams.deviceId);
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(minTimestamp, searchName, deviceId, requestParams.pageSize, offset);
        } else {
            resultSet = stmt->ExecuteQuery(minTimestamp, searchName, deviceId, requestParams.startTime + minTimestamp,
                                           requestParams.endTime + minTimestamp, requestParams.pageSize, offset);
        }
    } else {
        if (requestParams.startTime == requestParams.endTime) {
            resultSet = stmt->ExecuteQuery(minTimestamp, searchName, requestParams.pageSize, offset);
        } else {
            resultSet = stmt->ExecuteQuery(minTimestamp, searchName, requestParams.startTime + minTimestamp,
                                           requestParams.endTime + minTimestamp, requestParams.pageSize, offset);
        }
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Query system view trace data. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::SystemViewTraceDetail detail;
        int col = resultStartIndex;
        detail.name = resultSet->GetString(col++);
        detail.startTime = resultSet->GetDouble(col++);
        detail.duration = resultSet->GetDouble(col++);
        if (responseBody.total == 0) {
            responseBody.total = resultSet->GetUint64(col++);
        }
        responseBody.systemViewDetail.emplace_back(detail);
    }
    responseBody.pageSize = requestParams.pageSize;
    responseBody.currentPage = requestParams.current;
    return true;
}

bool TextTraceDatabase::QueryCommunicationKernelInfo(
    const std::string &name, const std::string &rankId, CommunicationKernelBody &body) {
    std::string sql = "SELECT id, track_id, timestamp FROM " + sliceTable + " WHERE name = ?";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to query communication kernel info, prepare sql fail.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    resultSet = stmt->ExecuteQuery(name);
    if (resultSet == nullptr) {
        ServerLog::Error("Fail to query communication kernel info, get result set fail.", stmt->GetErrorMessage());
        return false;
    }
    uint64_t trackId = 0;
    if (resultSet->Next()) {
        uint64_t id = resultSet->GetUint64("id");
        trackId = resultSet->GetUint64("track_id");
        uint64_t startTime = resultSet->GetUint64("timestamp");
        body.id = std::to_string(id);
        const auto origin = TraceTime::Instance().GetStartTime(rankId);
        body.startTime = startTime >= origin ? startTime - origin : startTime;
    }
    const OneKernelData &data = QueryKernelTid(trackId);
    body.threadId = data.threadId;
    body.pid = data.pid;
    body.rankId = rankId;
    return true;
}

bool TextTraceDatabase::QueryKernelDepthAndThread(
    const Protocol::KernelParams &params, Protocol::OneKernelBody &responseBody, uint64_t minTimestamp) {
    std::string sql = "SELECT id, duration, track_id, cat, depth FROM " + sliceTable +
        " WHERE name = ? AND timestamp > ? AND timestamp < ?";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query kernel depth and thread, fail to prepare sql.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    uint64_t timestamp = params.timestamp + minTimestamp;
    if (timestamp <= tolerance) {
        resultSet = stmt->ExecuteQuery(params.name, 0, timestamp);
    } else if (UINT64_MAX - timestamp > tolerance) {
        resultSet = stmt->ExecuteQuery(params.name, timestamp - tolerance, timestamp + tolerance);
    } else {
        ServerLog::Error("Query kernel depth and thread, The minTimestamp is out of the valid range.");
        return false;
    }

    if (resultSet == nullptr) {
        ServerLog::Error("Query kernel depth and thread. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    uint64_t trackId = 0;
    bool isPythonStack = false;
    if (resultSet->Next()) {
        uint64_t id = resultSet->GetUint64("id");
        trackId = resultSet->GetUint64("track_id");
        isPythonStack = resultSet->GetString("cat") == TEXT_PYTHON_FUNCTION_CAT;
        responseBody.id = std::to_string(id);
        responseBody.depth = resultSet->GetUint32("depth");
        responseBody.duration = resultSet->GetUint64("duration");
    }
    const OneKernelData &data = QueryKernelTid(trackId);
    responseBody.threadId = isPythonStack && !data.threadId.empty()
        ? TEXT_PYTHON_STACK_THREAD_ID_PREFIX + data.threadId
        : data.threadId;
    responseBody.pid = data.pid;
    responseBody.rankId = params.rankId;
    return true;
}

OneKernelData TextTraceDatabase::QueryKernelTid(const uint64_t trackId) {
    std::string sql = "SELECT tid, pid FROM " + threadTable + " WHERE track_id = ? ";
    auto stmt = CreatPreparedStatement(sql);
    OneKernelData oneKernel;
    if (stmt == nullptr) {
        ServerLog::Error("Query kernel tid, fail to prepare sql.");
        return oneKernel;
    }
    auto resultSet = stmt->ExecuteQuery(trackId);
    if (resultSet == nullptr) {
        ServerLog::Error("Query kernel tid. Failed to get result set.", stmt->GetErrorMessage());
        return oneKernel;
    }
    if (resultSet->Next()) {
        oneKernel.threadId = resultSet->GetString("tid");
        oneKernel.pid = resultSet->GetString("pid");
    }
    return oneKernel;
}

bool TextTraceDatabase::QueryThreadSameOperatorsDetails(const Protocol::UnitThreadsOperatorsParams &requestParams,
    Protocol::UnitThreadsOperatorsBody &responseBody, uint64_t minTimestamp, const std::vector<uint64_t> &trackIdList) {
    if (HasNsysSelection(requestParams.selectionMetadataList) &&
        DataBaseManager::Instance().IsNsysReport(requestParams.rankId)) {
        return QueryNsysSelectedOperators(*this, requestParams, minTimestamp, responseBody);
    }
    uint64_t startTime = requestParams.startTime + minTimestamp;
    uint64_t endTime = requestParams.endTime + minTimestamp;
    std::string pythonFunctionFilterSql = GetTextPythonFunctionFilterSql(requestParams.isPythonStack);
    std::string sql = TextSqlConstant::GetThreadSameOperatorsDetailsSql(
        requestParams.order, requestParams.orderBy, trackIdList, pythonFunctionFilterSql);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Query thread same operators details. Failed to prepare sql.", sqlite3_errmsg(db));
        return false;
    }
    auto resultSet = stmt->ExecuteQuery(requestParams.name, endTime, startTime);
    if (resultSet == nullptr) {
        ServerLog::Error("Query thread same operators details. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    ExecuteQueryThreadSameOperatorsDetails(resultSet, minTimestamp, requestParams, responseBody);
    responseBody.currentPage = requestParams.current;
    responseBody.pageSize = requestParams.pageSize;
    responseBody.count = SameOperatorsCount(requestParams.name, trackIdList, startTime, endTime,
        requestParams.isPythonStack);
    return true;
}

void TextTraceDatabase::ExecuteQueryThreadSameOperatorsDetails(const std::unique_ptr<SqliteResultSet> &resultSet,
    uint64_t minTimestamp, const Protocol::UnitThreadsOperatorsParams &requestParams,
    Protocol::UnitThreadsOperatorsBody &responseBody) {
    uint64_t offset = (requestParams.current - 1) > UINT64_MAX / requestParams.pageSize
        ? 0
        : (requestParams.current - 1) * requestParams.pageSize;
    uint64_t count = 0;
    while (resultSet->Next()) {
        int col = resultStartIndex;
        Protocol::SameOperatorsDetails sameOperatorsDetail{};
        uint64_t tempStartTime = resultSet->GetUint64(col++);
        if (tempStartTime < minTimestamp) {
            continue;
        }
        sameOperatorsDetail.timestamp = tempStartTime - minTimestamp;
        sameOperatorsDetail.duration = resultSet->GetUint64(col++);
        sameOperatorsDetail.id = resultSet->GetString(col++);
        sameOperatorsDetail.depth = resultSet->GetUint32(col++);
        uint64_t trackId = resultSet->GetUint64("track_id");
        TrackInfo trackInfo;
        TrackInfoManager::Instance().GetTrackInfo(trackId, trackInfo, requestParams.rankId);
        sameOperatorsDetail.tid = GetTextSearchThreadId(trackInfo.threadId, requestParams.isPythonStack);
        sameOperatorsDetail.pid = trackInfo.processId;
        if (!requestParams.startDepth.empty() && !requestParams.endDepth.empty() &&
            !(sameOperatorsDetail.depth >= NumberUtil::StringToUint32(requestParams.startDepth) &&
                sameOperatorsDetail.depth <= NumberUtil::StringToUint32(requestParams.endDepth))) {
            continue;
        }
        if (++count <= offset) {
            continue;
        }
        if (count > offset + requestParams.pageSize) {
            break;
        }
        responseBody.sameOperatorsDetails.emplace_back(sameOperatorsDetail);
    }
}

uint64_t TextTraceDatabase::SameOperatorsCount(const std::string &name, const std::vector<uint64_t> &trackIdList,
    uint64_t &startTime, uint64_t &endTime, bool isPythonStack) {
    uint64_t total = 0;
    std::string trackIdPlaceholders = StringUtil::join(trackIdList, ", ");
    std::string pythonFunctionFilterSql = GetTextPythonFunctionFilterSql(isPythonStack);
    std::string sql = "SELECT count(*) FROM " + sliceTable +
        " WHERE name = ? AND "
        " track_id in (" +
        trackIdPlaceholders + ") AND timestamp <= ? AND timestamp + duration >= ?" + pythonFunctionFilterSql + ";";
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql for same operators count.", sqlite3_errmsg(db));
        return total;
    }
    auto resultSet = stmt->ExecuteQuery(name, endTime, startTime);
    if (resultSet == nullptr) {
        ServerLog::Error("same operators count. Failed to get result set.", stmt->GetErrorMessage());
        return total;
    }
    if (resultSet->Next()) {
        total = resultSet->GetUint64("count(*)");
    }
    return total;
}

bool TextTraceDatabase::QueryAICpuOpCanBeOptimized(const Protocol::KernelDetailsParams &params,
    const std::vector<std::string> &replace, const std::map<std::string, Timeline::AICpuCheckDataType> &dataType,
    std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp) {
    if (!CheckTableExist(sliceTable) || !CheckTableExist(TABLE_KERNEL)) {
        return false;
    }
    std::string sql = TextSqlConstant::GenerateAICpuQueryTextSql(replace, params, dataType);
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql for AI cpu op exceed threshold.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    if (params.startTime == params.endTime) {
        resultSet = stmt->ExecuteQuery(minTimestamp, params.deviceId, AICPU_OP_DURATION_THRESHOLD / THOUSAND);
    } else {
        resultSet = stmt->ExecuteQuery(minTimestamp, params.deviceId, params.startTime + minTimestamp,
            params.endTime + minTimestamp, AICPU_OP_DURATION_THRESHOLD / THOUSAND);
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set for AI cpu op exceed threshold.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::KernelBaseInfo one{};
        one.id = resultSet->GetString("id");
        one.name = resultSet->GetString("name");
        one.type = resultSet->GetString("type");
        one.startTime = resultSet->GetUint64("startTime");
        one.duration = resultSet->GetUint64("duration");
        one.pid = resultSet->GetString("pid");
        one.tid = resultSet->GetString("tid");
        one.inputType = resultSet->GetString("input");
        one.outputType = resultSet->GetString("output");
        data.emplace_back(one);
    }
    return true;
}

bool TextTraceDatabase::UpdateParseStatus(const std::string &status) {
    if (status == NOT_FINISH_STATUS) {
        return UpdateValueIntoStatusInfoTable(timelineParseStatus, status);
    }
    return RunExclusive([&]() {
        auto stmt = CreatPreparedStatement("PRAGMA synchronous");
        auto rows = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        if (rows == nullptr || !rows->Next()) {
            return false;
        }
        const int policy = rows->GetInt32(0);
        rows.reset();
        stmt.reset();
        if (!ExecSql("PRAGMA synchronous=FULL")) {
            return false;
        }
        bool success = StartImmediateTransaction();
        if (success) {
            success = UpdateValueIntoStatusInfoTable(timelineParseStatus, status) && EndTransaction();
            if (!success) {
                RollbackTransaction();
            }
        }
        const bool restored = ExecSql("PRAGMA synchronous=" + std::to_string(policy));
        return success && restored;
    });
}

bool TextTraceDatabase::HasFinishedParseLastTime(const std::string &statuInfo) {
    return CheckValueFromStatusInfoTable(timelineParseStatus, statuInfo);
}

bool TextTraceDatabase::SearchAllSlicesDetails(const Protocol::SearchAllSliceParams &params,
    Protocol::SearchAllSlicesBody &body, uint64_t minTimestamp, const std::vector<TrackQuery> &trackQueryVec) {
    if (HasNsysSearchSelection(params.rankId, trackQueryVec)) {
        return ListNsysSearchSlices(*this, params, trackQueryVec, minTimestamp, body);
    }
    if (!params.metadataList.empty() && trackQueryVec.empty()) {
        body.currentPage = params.current;
        body.pageSize = params.pageSize;
        Protocol::SearchCountParams searchCountParams;
        searchCountParams.searchContent = params.searchContent;
        searchCountParams.isMatchCase = params.isMatchCase;
        searchCountParams.isMatchExact = params.isMatchExact;
        searchCountParams.rankId = params.rankId;
        body.count = 0;
        return true;
    }
    if (trackQueryVec.empty()) {
        return SearchAllSlicesDetails(params, body, minTimestamp);
    }
    std::string sql = GetSearchAllSliceWithLockRangeSql(params, trackQueryVec);
    uint64_t offset = (params.current - 1) * params.pageSize;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Search all slices details failed!.");
        return false;
    }
    // 根据是否有二级筛选，绑定不同的参数
    if (!params.nameFilter.empty()) {
        for (const auto &item: trackQueryVec) {
            stmt->BindParams(params.searchContent, params.nameFilter, item.trackId, item.startTime, item.endTime);
        }
    } else {
        for (const auto &item: trackQueryVec) {
            stmt->BindParams(params.searchContent, item.trackId, item.startTime, item.endTime);
        }
    }
    stmt->BindParams(params.pageSize, offset);
    auto resultSet = stmt->ExecuteQuery();
    if (resultSet == nullptr) {
        ServerLog::Error("Search all slices details. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    GetSearchAllSliceData(params, body, minTimestamp, resultSet);
    body.currentPage = params.current;
    body.pageSize = params.pageSize;
    Protocol::SearchCountParams searchCountParams;
    searchCountParams.searchContent = params.searchContent;
    searchCountParams.isMatchCase = params.isMatchCase;
    searchCountParams.isMatchExact = params.isMatchExact;
    searchCountParams.rankId = params.rankId;
    searchCountParams.nameFilter = params.nameFilter;
    body.count = SearchSliceNameCount(searchCountParams, trackQueryVec);
    return true;
}

void TextTraceDatabase::GetSearchAllSliceData(const SearchAllSliceParams &params, SearchAllSlicesBody &body,
    uint64_t minTimestamp, std::unique_ptr<SqliteResultSet> &resultSet) const {
    while (resultSet->Next()) {
        int col = resultStartIndex;
        SearchAllSlices searchAllSlice{};
        searchAllSlice.name = resultSet->GetString(col++);
        uint64_t tempStartTime = resultSet->GetUint64(col++);
        if (tempStartTime < minTimestamp) {
            continue;
        }
        searchAllSlice.timestamp = tempStartTime - minTimestamp;
        searchAllSlice.duration = resultSet->GetUint64(col++);
        searchAllSlice.id = resultSet->GetString(col++);
        searchAllSlice.tid = resultSet->GetString(col++);
        searchAllSlice.pid = resultSet->GetString(col++);
        searchAllSlice.depth = resultSet->GetUint32(col++);
        searchAllSlice.rankId = params.rankId;
        searchAllSlice.deviceId = params.rankId;
        searchAllSlice.fileId = params.fileId;
        body.searchAllSlices.emplace_back(searchAllSlice);
    }
}

std::string TextTraceDatabase::GetSearchAllSliceWithLockRangeSql(
    const SearchAllSliceParams &params, const std::vector<TrackQuery> &trackQueryVec) const {
    std::string orderBy;
    if (params.order == "descend") {
        orderBy = " ORDER BY " + params.orderBy + " DESC";
    } else {
        orderBy = " ORDER BY " + params.orderBy + " ASC";
    }
    // 生成带别名s.的name匹配条件
    std::string nameMatch;
    if (params.isMatchExact && params.isMatchCase) {
        nameMatch = "s.name like ?";
    } else if (params.isMatchExact) {
        nameMatch = "lower(s.name) like lower(?)";
    } else if (params.isMatchCase) {
        nameMatch = "s.name like '%'||?||'%'";
    } else {
        nameMatch = "lower(s.name) like lower('%'||?||'%')";
    }
    std::string sql;
    // 根据是否有二级筛选，生成不同的SQL
    if (!params.nameFilter.empty()) {
        std::string nameFilterMatch = "lower(s.name) LIKE lower('%'||?||'%')";
        sql = "SELECT s.name as name, s.timestamp as timestamp, s.duration as duration,"
            " s.id as id, t.tid as tid, t.pid as pid, s.depth as depth"
            " FROM " + SLICE_TABLE + " s JOIN " + THREAD_TABLE +
            " t on s.track_id = t.track_id "
            "WHERE " + nameMatch + " AND " + nameFilterMatch + " AND s.track_id = ? AND s.timestamp >= ? AND s.end_time <= ?";
    } else {
        sql = "SELECT s.name as name, s.timestamp as timestamp, s.duration as duration,"
            " s.id as id, t.tid as tid, t.pid as pid, s.depth as depth"
            " FROM " + SLICE_TABLE + " s JOIN " + THREAD_TABLE +
            " t on s.track_id = t.track_id "
            "WHERE " + nameMatch + " AND s.track_id = ? AND s.timestamp >= ? AND s.end_time <= ?";
    }
    std::vector<std::string> sqls(trackQueryVec.size(), sql);
    sql = StringUtil::join(sqls, " UNION ALL ");
    sql += orderBy + " limit ? offset ?";
    return sql;
}

bool TextTraceDatabase::SearchAllSlicesDetails(const Protocol::SearchAllSliceParams &params,
    Protocol::SearchAllSlicesBody &body, uint64_t minTimestamp)
{
    std::string sql;
    if (!params.nameFilter.empty()) {
        sql = TextSqlConstant::GetSearchSliceDetailWithFilterSql(params.isMatchExact, params.isMatchCase,
            params.order, params.orderBy);
    } else {
        sql = TextSqlConstant::GetSearchSliceDetailSql(params.isMatchExact, params.isMatchCase, params.order, params.orderBy);
    }

    uint64_t offset = (params.current - 1) * params.pageSize;
    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("Search all slices details failed!.");
        return false;
    }

    std::unique_ptr<SqliteResultSet> resultSet;
    if (!params.nameFilter.empty()) {
        resultSet = stmt->ExecuteQuery(params.searchContent, params.nameFilter, params.pageSize, offset);
    } else {
        resultSet = stmt->ExecuteQuery(params.searchContent, params.pageSize, offset);
    }

    if (resultSet == nullptr) {
        ServerLog::Error("Search all slices details. Failed to get result set.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        int col = resultStartIndex;
        Protocol::SearchAllSlices searchAllSlice{};
        searchAllSlice.name = resultSet->GetString(col++);
        uint64_t tempStartTime = resultSet->GetUint64(col++);
        if (tempStartTime < minTimestamp) {
            continue;
        }
        searchAllSlice.timestamp = tempStartTime - minTimestamp;
        searchAllSlice.duration = resultSet->GetUint64(col++);
        searchAllSlice.id = resultSet->GetString(col++);
        searchAllSlice.tid = resultSet->GetString(col++);
        searchAllSlice.pid = resultSet->GetString(col++);
        searchAllSlice.depth = resultSet->GetUint32(col++);
        searchAllSlice.rankId = params.rankId;
        searchAllSlice.deviceId = params.rankId;
        searchAllSlice.fileId = params.fileId;
        body.searchAllSlices.emplace_back(searchAllSlice);
    }
    body.currentPage = params.current;
    body.pageSize = params.pageSize;

    // 计算总数
    if (!params.nameFilter.empty()) {
        auto countStmt = CreatPreparedStatement(
            TextSqlConstant::GetSearchSliceCountWithFilterSql(params.isMatchExact, params.isMatchCase));
        if (countStmt != nullptr) {
            auto countResult = countStmt->ExecuteQuery(params.searchContent, params.nameFilter);
            if (countResult != nullptr && countResult->Next()) {
                body.count = countResult->GetUint64("count");
            }
        }
    } else {
        Protocol::SearchCountParams searchCountParams;
        searchCountParams.searchContent = params.searchContent;
        searchCountParams.isMatchCase = params.isMatchCase;
        searchCountParams.isMatchExact = params.isMatchExact;
        searchCountParams.rankId = params.rankId;
        body.count = SearchSliceNameCount(searchCountParams, {});
    }
    return true;
}

bool TextTraceDatabase::QueryAclnnOpCountExceedThreshold(const KernelDetailsParams &params, uint64_t threshold,
    std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp) {
    auto stmt = CreatPreparedStatement(TextSqlConstant::GenerateAclnnQueryTextSql(params));
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql for Aclnn Op Exceed Threshold.");
        return false;
    }
    int deviceId = StringUtil::StringToInt(params.deviceId);
    std::unique_ptr<SqliteResultSet> resultSet;
    if (params.startTime == params.endTime) {
        resultSet = stmt->ExecuteQuery(minTimestamp, deviceId, threshold);
    } else {
        resultSet = stmt->ExecuteQuery(
            minTimestamp, deviceId, params.startTime + minTimestamp, params.endTime + minTimestamp, threshold);
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set for Aclnn Op Exceed Threshold.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::KernelBaseInfo one{};
        one.id = resultSet->GetString("id");
        one.name = resultSet->GetString("name");
        one.startTime = resultSet->GetUint64("startTime");
        one.duration = resultSet->GetUint64("duration");
        one.pid = resultSet->GetString("pid");
        one.tid = resultSet->GetString("tid");
        data.emplace_back(one);
    }
    return true;
}

bool TextTraceDatabase::QueryOperatorDispatchData(const Protocol::KernelDetailsParams &params,
    std::vector<Protocol::KernelBaseInfo> &data, uint64_t minTimestamp, uint64_t threshold) {
    auto stmt = CreatPreparedStatement(TextSqlConstant::GenerateOperatorDispatchQueryTextSql(params));
    if (stmt == nullptr) {
        ServerLog::Error("Fail to prepare sql for Operator Dispatch data.");
        return false;
    }
    std::unique_ptr<SqliteResultSet> resultSet;
    if (params.startTime == params.endTime) {
        resultSet = stmt->ExecuteQuery(minTimestamp);
    } else {
        resultSet = stmt->ExecuteQuery(minTimestamp, params.startTime + minTimestamp, params.endTime + minTimestamp);
    }
    if (resultSet == nullptr) {
        ServerLog::Error("Failed to get result set for Operator Dispatch data.", stmt->GetErrorMessage());
        return false;
    }
    while (resultSet->Next()) {
        Protocol::KernelBaseInfo one{};
        one.id = resultSet->GetString("id");
        one.name = resultSet->GetString("name");
        one.startTime = resultSet->GetUint64("startTime");
        one.duration = resultSet->GetUint64("duration");
        one.pid = resultSet->GetString("pid");
        one.tid = resultSet->GetString("tid");
        data.emplace_back(one);
    }
    if (data.size() > 0 && data.size() < threshold) {
        ServerLog::Error(
            "Failed to get Operator Dispatch data because the total count should greater than or equal to " +
            std::to_string(threshold) + " .");
        data.clear();
    }
    return true;
}

std::string TextTraceDatabase::QueryHostInfo() {
    std::string host;
    return host;
}

bool TextTraceDatabase::QueryFwdBwdDataByFlow(const std::string &rankId, uint64_t offset,
    const Protocol::ExtremumTimestamp &range, std::vector<Protocol::ThreadTraces> &fwdBwdData) {
    std::vector<std::string> tableList = {SLICE_TABLE, FLOW_TABLE};
    if (!CheckTablesExist(tableList)) {
        ServerLog::Error("Failed to check dependent table for query fwdbwd data in the TEXT scenario.");
        return false;
    }
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!ExecSql(CREATE_TEMP_FWDBWD_FLOW_TABLE_TEXT_SQL)) {
        ServerLog::Error("Failed to create temp fwdbwd table in the TEXT scenario.");
        return false;
    }
    auto stmt = CreatPreparedStatement(QUERY_FWDBWD_FLOW_DATA_SQL);
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql for query fwd/bwd data by flow in the TEXT scenario.");
        return false;
    }
    return TraceDatabaseHelper::ExecuteQueryFwdBwdDataByFlow(std::move(stmt), rankId, offset, range, fwdBwdData);
}

bool TextTraceDatabase::QueryP2PCommunicationOpData(const std::string &rankId, uint64_t offset,
    const ExtremumTimestamp &range, std::vector<Protocol::ThreadTraces> &p2pOpData) {
    auto stmt = CreatPreparedStatement(QUERY_P2P_COMMUNICATION_OP_TEXT_SQL);
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare sql for query p2p communication op data in the TEXT scenario.");
        return false;
    }
    return TraceDatabaseHelper::ExecuteQueryP2POpData(std::move(stmt), rankId, offset, range, p2pOpData);
}

bool TextTraceDatabase::QueryByteAlignmentAnalyzerData(std::vector<CommunicationLargeOperatorInfo> &data) {
    std::vector<std::pair<std::string, std::string>> rawData;
    if (!QueryByteAlignmentAnalyzerRawData(rawData)) {
        return false;
    }
    ProcessByteAlignmentAnalyzerDataForText(data, rawData);
    return true;
}

bool TextTraceDatabase::QueryByteAlignmentAnalyzerRawData(std::vector<std::pair<std::string, std::string>> &rawData) {
    std::string sql = QUERY_BYTE_ALIGNMENT_ANALYZER_DATA_SQL;
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        ServerLog::Error("Failed to prepare sql for query byte alignment analyzer data. Error: ", sqlite3_errmsg(db));
        return false;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        std::pair<std::string, std::string> item;
        item.first = sqlite3_column_string(stmt, col++);
        item.second = sqlite3_column_string(stmt, col++);
        rawData.emplace_back(item);
    }
    sqlite3_finalize(stmt);
    return true;
}

bool TextTraceDatabase::DeleteEmptyThread() {
    if (!isOpen) {
        ServerLog::Error("Failed to delete empty thread. Database is not open.");
        return false;
    }
    std::string sql = "DELETE FROM thread "
                      " WHERE NOT EXISTS ("
                      "    SELECT 1 FROM slice WHERE slice.track_id = thread.track_id"
                      ") AND NOT EXISTS (SELECT 1 FROM counter WHERE counter.name = thread.tid);";
    std::unique_lock<std::recursive_mutex> lock(mutex);
    return ExecSql(sql);
}

bool TextTraceDatabase::DeleteEmptyFlow() {
    if (!isOpen) {
        ServerLog::Error("Failed to delete empty flow. Database is not open.");
        return false;
    }
    std::string sql = "DELETE FROM flow "
                      " WHERE NOT EXISTS ("
                      "    SELECT 1 FROM slice WHERE slice.track_id = flow.track_id"
                      ");";
    std::unique_lock<std::recursive_mutex> lock(mutex);
    return ExecSql(sql);
}

std::vector<std::pair<std::string, std::string>> TextTraceDatabase::QueryTableDataNameList() {
    std::string sql = "Select name, view_name from data_table Order BY id;";
    auto stmt = CreatPreparedStatement(sql);
    if (!TryOpt(stmt, "Query table data name failed!")) {
        return {};
    }
    auto resultSet = stmt->ExecuteQuery();
    if (!TryOpt(resultSet, "Query table data name failed to get result!")) {
        return {};
    }
    std::vector<std::pair<std::string, std::string>> res;
    while (resultSet->Next()) {
        std::string name = resultSet->GetString("name");
        std::string viewName = resultSet->GetString("view_name");
        std::pair<std::string, std::string> pair = std::make_pair(viewName, name);
        res.emplace_back(pair);
    }
    return res;
}

bool TextTraceDatabase::LoadSliceCache(LightSliceCache& cache,
    const Protocol::SearchAllSliceParams& params, uint64_t minTimestamp)
{
    cache.clear();
    cache.rankId = params.rankId;
    cache.primarySearchContent = params.searchContent;

    // TextTraceDatabase 的 slice 表直接存储名称，字段是 timestamp 和 duration
    // 时间戳需要减去 minTimestamp 转换为相对时间
    std::string nameMatch = TextSqlConstant::GetSearchNameSqlSuffix(params.isMatchExact, params.isMatchCase);
    std::string sql = "SELECT ROWID as rowId, name, timestamp - " + std::to_string(minTimestamp) +
                      " as startTime, duration FROM " + sliceTable + " WHERE " + nameMatch;

    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) {
        ServerLog::Error("LoadSliceCache: Failed to prepare sql.");
        return false;
    }

    auto result = stmt->ExecuteQuery(params.searchContent);
    if (result == nullptr) {
        ServerLog::Error("LoadSliceCache: Failed to execute query.");
        return false;
    }

    int32_t stringIdCounter = 0;
    while (result->Next()) {
        std::string name = result->GetString("name");
        int32_t stringId = stringIdCounter++;

        cache.dictMap[stringId] = name;
        cache.tableTypes.push_back(static_cast<int8_t>(SliceTableType::TASK));
        cache.rowIds.push_back(result->GetUint64("rowId"));
        cache.stringIds.push_back(stringId);
        cache.timestamps.push_back(result->GetUint64("startTime"));
        cache.durations.push_back(result->GetUint64("duration"));
    }

    SearchSliceCacheManager::InitializeSortedIndices(cache);
    return cache.size() > 0;
}

bool TextTraceDatabase::FetchSliceDetails(const LightSliceCache& cache,
    const std::vector<TargetRow>& rows,
    const Protocol::SearchAllSliceParams& params,
    Protocol::SearchAllSlicesBody& body, uint64_t minTimestamp)
{
    if (rows.empty()) return true;

    // 构建查询 SQL
    // 时间戳需要减去 minTimestamp 转换为相对时间
    std::string idList;
    for (size_t i = 0; i < rows.size(); ++i) {
        if (i > 0) idList += ",";
        idList += std::to_string(rows[i].rowId);
    }

    std::string sql = "SELECT s.ROWID as rowId, s.name, s.timestamp - " + std::to_string(minTimestamp) +
                      " as startTime, s.duration, s.depth, t.tid, t.pid FROM " + sliceTable + " s" +
                      " JOIN " + threadTable + " t ON s.track_id = t.track_id" +
                      " WHERE s.ROWID IN (" + idList + ")";

    auto stmt = CreatPreparedStatement(sql);
    if (stmt == nullptr) return false;

    auto result = stmt->ExecuteQuery();
    if (result == nullptr) return false;

    while (result->Next()) {
        Protocol::SearchAllSlices slice{};
        slice.fileId = params.fileId;
        slice.name = result->GetString("name");
        slice.timestamp = result->GetUint64("startTime");
        slice.duration = result->GetUint64("duration");
        slice.id = std::to_string(result->GetUint64("rowId"));
        slice.tid = result->GetString("tid");
        slice.pid = result->GetString("pid");
        slice.depth = result->GetUint32("depth");
        slice.rankId = params.rankId;
        slice.deviceId = params.rankId;

        body.searchAllSlices.push_back(slice);
    }

    return true;
}

} // end of namespace Dic::Module::Timeline
// clang-format on

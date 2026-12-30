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

#include "OperatorDepthPersistenceService.h"

#include <algorithm>
#include <exception>
#include <future>
#include <map>
#include <string>
#include <unordered_map>
#include <vector>

#include "ConstantDefs.h"
#include "Database.h"
#include "DbTraceDataBase.h"
#include "OperatorDepthCalculator.h"
#include "ImportArtifactStore.h"
#include "ImportMemoryBudget.h"
#include "LaneBlocks.h"
#include "ParserStatusManager.h"
#include "ServerLog.h"
#include "TextTraceDatabase.h"

namespace Dic::Module::Timeline {
using Dic::Server::ServerLog;

namespace {
const std::string TEXT_SLICE_TABLE = "slice";
using TaskLanes = std::vector<ImportArtifactStore::TaskLane>;
struct HostLanes {
    std::vector<ImportArtifactStore::HostLane> rows;
    bool valid = true;
};

// 指针仅在当前语句绑定期间有效，不随连接复用。
void DepthByRow(sqlite3_context *context, int, sqlite3_value **args) {
    auto *depths = static_cast<const std::vector<uint8_t> *>(sqlite3_value_pointer(args[0], "msinsight.depth"));
    const auto id = static_cast<uint64_t>(sqlite3_value_int64(args[1]));
    if (!depths || id >= depths->size() || (*depths)[id] == UINT8_MAX) {
        sqlite3_result_error(context, "Missing computed depth", -1);
        return;
    }
    sqlite3_result_int(context, (*depths)[id]);
}

bool FlushDepths(Database &database, const std::string &table, std::vector<uint8_t> &depths,
    SqlitePreparedStatement &single, bool complete) {
    if (depths.empty()) {
        return true;
    }
    auto *db = sqlite3_db_handle(single.stmt);
    if (complete) {
        const int rc = sqlite3_create_function_v2(
            db, "msinsight_depth", 2, SQLITE_UTF8 | SQLITE_DIRECTONLY, nullptr, DepthByRow, nullptr, nullptr, nullptr);
        if (rc != SQLITE_OK) {
            ServerLog::Warn("[ImportDiag] db.depth registration failed, table:", table, ", rc:", rc);
        }
        complete = rc == SQLITE_OK;
    }
    if (complete) {
        const std::string filter = table == TABLE_API ? " WHERE type IS NULL OR type != 50003" : "";
        auto update =
            database.CreatPreparedStatement("UPDATE " + table + " SET depth=msinsight_depth(?,ROWID)" + filter);
        if (update && sqlite3_bind_pointer(update->stmt, 1, &depths, "msinsight.depth", nullptr) == SQLITE_OK) {
            return update->Execute();
        }
    }
    for (size_t id = 0; id < depths.size(); ++id) {
        if (depths[id] == UINT8_MAX) {
            continue;
        }
        single.Reset();
        if (!single.Execute(static_cast<uint32_t>(depths[id]), static_cast<uint64_t>(id))) {
            return false;
        }
    }
    return true;
}

size_t DepthSlots(Database &database, const std::string &table) {
    if (!OperatorDepthPersistenceService::CanOverwriteDepth(database, table)) {
        return 0;
    }
    auto stmt = database.CreatPreparedStatement("SELECT MAX(ROWID) FROM " + table);
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    const auto last = rows && rows->Next() ? rows->GetInt64(0) : 0;
    // 每个行号只需一个字节，排序预算不足时仍可批量回填。
    const auto limit = ImportMemoryBudget::Headroom() / 64;
    return last > 0 && static_cast<uint64_t>(last) < std::min<uint64_t>(limit, UINT32_MAX)
        ? static_cast<size_t>(last) + 1
        : 0;
}

struct LaneBucket {
    std::deque<LaneInterval> events;
    int64_t model = 0;
    bool resolved = true;
    bool decimal = false;
};
using LaneBuckets = std::map<std::pair<int64_t, int64_t>, LaneBucket>;

// 先校验再发布。等宽十进制时间戳按字典序和数值排序结果一致。
bool ReadLaneBuckets(sqlite3 *db, size_t slots, LaneBuckets &buckets, const std::string &table,
    std::vector<uint64_t> *connections = nullptr) {
    SqlitePreparedStatement stmt(db);
    const bool task = table == TABLE_TASK;
    std::string sql = "SELECT deviceId,streamId,ROWID,startNs,endNs,modelId FROM main.TASK";
    if (table == TABLE_API) {
        sql = "SELECT globalTid,0,ROWID,startNs,endNs FROM main.PYTORCH_API WHERE type IS NULL OR type!=50003";
    } else if (table == TABLE_CANN_API) {
        sql = connections ? "SELECT globalTid,type,ROWID,startNs,endNs,connectionId FROM main.CANN_API"
                          : "SELECT globalTid,type,ROWID,startNs,endNs FROM main.CANN_API";
    }
    if (!stmt.Prepare(sql)) {
        return false;
    }
    auto result = stmt.ExecuteQuery();
    if (!result) {
        return false;
    }
    while (result->Next()) {
        for (int col : {0, 1}) {
            if (sqlite3_column_type(stmt.stmt, col) != SQLITE_INTEGER) {
                return false;
            }
        }
        const auto id = static_cast<uint64_t>(result->GetInt64(2));
        const int storage = sqlite3_column_type(stmt.stmt, 3);
        if (storage != sqlite3_column_type(stmt.stmt, 4)) {
            return false;
        }
        int64_t start = 0, end = 0;
        if (storage == SQLITE_INTEGER) {
            start = result->GetInt64(3);
            end = result->GetInt64(4);
        } else if (storage != SQLITE_TEXT || !LaneBlocks::ParseDecimalTime(stmt.stmt, 3, start) ||
            !LaneBlocks::ParseDecimalTime(stmt.stmt, 4, end)) {
            return false;
        }
        if (id >= slots || start < 0 || end < start) {
            return false;
        }
        auto &bucket = buckets[{result->GetInt64(0), result->GetInt64(1)}];
        // 限制泳道数量，控制 libc++ 双端队列每页 4 KiB 带来的额外开销。
        if (buckets.size() > 8192) {
            return false;
        }
        if (bucket.events.empty()) {
            bucket.decimal = storage == SQLITE_TEXT;
        }
        if (bucket.decimal != (storage == SQLITE_TEXT)) {
            return false;
        }
        if (task) {
            const bool integer = sqlite3_column_type(stmt.stmt, 5) == SQLITE_INTEGER;
            const auto model = result->GetInt64(5);
            if (bucket.events.empty()) {
                bucket.model = model;
            }
            bucket.resolved = bucket.resolved && integer && bucket.model == model;
        } else if (connections) {
            (*connections)[id] = result->GetUint64(5);
        }
        bucket.events.push_back(
            {static_cast<uint64_t>(start), static_cast<uint64_t>(end), static_cast<uint32_t>(id), 0});
    }
    return result->GetErrorCode() == SQLITE_DONE;
}

struct LaneScan {
    std::unique_ptr<ImportMemoryBudget> memory;
    LaneBuckets buckets;
    bool Reserve(size_t slots, bool connections = false) {
        const auto available = ImportMemoryBudget::Headroom();
        if (!slots || available < 4096 * ImportMemoryBudget::MIB) {
            return false;
        }
        // 预算包括分块索引和 CANN 连接标识。
        const auto bytes = slots * (sizeof(LaneInterval) + 8 + (connections ? 3 * sizeof(uint64_t) : 0)) +
            std::min<uint64_t>(slots, 8192) * 6144;
        memory = std::make_unique<ImportMemoryBudget>(available, bytes);
        return memory->numericBytes == bytes;
    }
};

struct TaskScan : LaneScan {
    TaskLanes &lanes;
    bool summarize = false;
    std::unique_ptr<ImportMemoryBudget> writeback;
    std::future<bool> reader;
    explicit TaskScan(TaskLanes &output) : lanes(output) {}
    void Start(Database &database) {
        // 写事务排除了其他写入者；存在可能改写 TASK 的触发器时禁用预读。
        if (!database.CheckTableExist(TABLE_TASK) || database.CheckTableExist(TABLE_MSTX_EVENTS) ||
            !OperatorDepthPersistenceService::CanOverwriteDepth(database, TABLE_TASK) ||
            !database.CheckColumnExist(TABLE_TASK, "modelId")) {
            return;
        }
        auto check = database.CreatPreparedStatement(
            "SELECT journal_mode FROM pragma_journal_mode "
            "WHERE EXISTS(SELECT 1 FROM pragma_table_info('TASK') WHERE name='deviceId' AND upper(type)='INTEGER') "
            "AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name NOT GLOB "
            "'insight_import_watch_*')");
        auto rows = check ? check->ExecuteQuery() : nullptr;
        summarize = rows && rows->Next();
        if (!summarize || rows->GetString(0) != "wal") {
            return;
        }
        auto *db = sqlite3_db_handle(check->stmt);
        const auto *file = sqlite3_db_filename(db, "main");
        if (!file || !*file || sqlite3_txn_state(db, "main") != SQLITE_TXN_WRITE) {
            return;
        }
        const auto slots = DepthSlots(database, TABLE_TASK);
        if (slots < 65536) {
            return;
        }
        writeback = std::make_unique<ImportMemoryBudget>(ImportMemoryBudget::Headroom(), slots);
        if (!writeback->numericBytes || !Reserve(slots)) {
            return;
        }
        try {
            reader = std::async(std::launch::async, [this, path = std::string(file), slots]() {
                sqlite3 *handle = nullptr;
                const auto rc =
                    sqlite3_open_v2(path.c_str(), &handle, SQLITE_OPEN_READONLY | SQLITE_OPEN_PRIVATECACHE, nullptr);
                std::unique_ptr<sqlite3, decltype(&sqlite3_close_v2)> owner(handle, sqlite3_close_v2);
                return rc == SQLITE_OK && ReadLaneBuckets(handle, slots, buckets, TABLE_TASK);
            });
        } catch (const std::system_error &) {
            memory.reset();
        }
    }
};

bool PersistPartitionedDepths(Database &database, const std::string &tableName, const std::string &querySql,
    size_t laneColumnCount, std::string prefix = {}, TaskScan *scan = nullptr, bool compact = false,
    HostLanes *host = nullptr) {
    auto *tasks = scan ? &scan->lanes : nullptr;
    uint64_t rows = 0;
    auto queryStmt = database.CreatPreparedStatement(querySql);
    auto updateStmt = database.CreatPreparedStatement("UPDATE " + tableName + " SET depth = ? WHERE ROWID = ?");
    if (queryStmt == nullptr || updateStmt == nullptr) {
        ServerLog::Error("Failed to prepare Full DB operator depth statements. table: ", tableName);
        return false;
    }
    auto result = queryStmt->ExecuteQuery();
    if (result == nullptr) {
        ServerLog::Error("Failed to query Full DB operator depth input. table: ", tableName,
            ", error: ", queryStmt->GetErrorMessage());
        return false;
    }

    std::vector<std::string> currentLane;
    std::vector<std::string> lane(laneColumnCount);
    std::vector<int64_t> lastKeys(laneColumnCount);
    bool haveIntegerKeys = false;
    bool exact = true;
    bool decimalTimes = true;
    std::vector<uint64_t> connectionIds;
    std::vector<SliceDomain> slices;
    ImportArtifactStore::TaskLane task{};
    // 交错泳道共用数据页，读取结束后统一回填。
    const auto available = compact ? ImportMemoryBudget::Headroom() : 0;
    const auto reservedSlots = scan && scan->writeback ? scan->writeback->numericBytes : 0;
    const auto requested =
        !reservedSlots && available >= 1024 * ImportMemoryBudget::MIB ? DepthSlots(database, tableName) : 0;
    ImportMemoryBudget budget(available, requested);
    const auto rowSlots = reservedSlots ? reservedSlots : budget.numericBytes;
    std::vector<uint8_t> byRow;
    try {
        byRow.resize(rowSlots, UINT8_MAX);
    } catch (const std::bad_alloc &) {
        ServerLog::Warn("Compact depth buffer unavailable, using direct updates.");
    }
    bool complete = !byRow.empty();
    auto persistLane = [&](auto &events) {
        const auto maxDepth = OperatorDepthCalculator::AssignDepths(events);
        rows += events.size();
        if (tasks) {
            task.maxDepth = maxDepth;
            tasks->push_back(task);
        }
        if (host && host->valid) {
            const int kind = tableName == TABLE_CANN_API ? 0 : (compact ? 1 : 2);
            const auto type = kind == 0 ? std::stoll(currentLane[1]) : 0;
            host->rows.push_back({kind, std::stoll(currentLane[0]), type, maxDepth});
            if (host->rows.size() >= 65536) {
                host->valid = false;
            }
        }
        for (const auto &slice : events) {
            if (slice.id < byRow.size() && slice.depth < UINT8_MAX) {
                byRow[slice.id] = static_cast<uint8_t>(slice.depth);
                continue;
            }
            complete = false;
            updateStmt->Reset();
            if (!updateStmt->Execute(slice.depth, static_cast<uint64_t>(slice.id))) {
                ServerLog::Error("Failed to update Full DB operator depth. table: ", tableName,
                    ", error: ", updateStmt->GetErrorMessage());
                return false;
            }
        }
        if (!prefix.empty() && (exact || decimalTimes)) {
            std::string key = decimalTimes ? "s" + prefix : prefix;
            for (const auto &part : currentLane) {
                key += ":" + part;
            }
            if (!LaneBlocks::Write(database, key, events, prefix == "C" ? &connectionIds : nullptr)) {
                if (sqlite3_get_autocommit(sqlite3_db_handle(queryStmt->stmt)) ||
                    !database.UpdateValueIntoStatusInfoTable(LaneBlocks::status, NOT_FINISH_STATUS)) {
                    return false;
                }
                prefix.clear();
            }
        }
        exact = true;
        decimalTimes = true;
        events.clear();
        connectionIds.clear();
        return true;
    };

    bool bucketed = false;
    const bool readerStarted = scan && scan->reader.valid();
    if (rowSlots && (scan || (host && compact))) {
        LaneScan local;
        LaneScan &input = scan ? static_cast<LaneScan &>(*scan) : local;
        auto &buckets = input.buckets;
        std::vector<uint64_t> connections;
        if (readerStarted || input.Reserve(rowSlots, prefix == "C")) {
            try {
                if (prefix == "C") {
                    connections.resize(rowSlots);
                }
                bucketed = readerStarted ? scan->reader.get()
                                         : ReadLaneBuckets(sqlite3_db_handle(queryStmt->stmt), rowSlots, buckets,
                                               tableName, connections.empty() ? nullptr : &connections);
            } catch (const std::bad_alloc &) {
                bucketed = false;
            }
        }
        if (bucketed) {
            for (auto &[key, bucket] : buckets) {
                auto &events = bucket.events;
                if (!std::is_sorted(events.begin(), events.end())) {
                    std::sort(events.begin(), events.end());
                }
                currentLane = {std::to_string(key.first)};
                if (laneColumnCount == 2) {
                    currentLane.push_back(std::to_string(key.second));
                }
                task = {key.first, key.second, 0, bucket.model, bucket.resolved};
                decimalTimes = bucket.decimal;
                exact = !decimalTimes;
                if (!connections.empty()) {
                    connectionIds.reserve(events.size());
                    for (size_t i = 0; i < events.size(); ++i) {
                        if (i && events[i - 1].id >= events[i].id) {
                            exact = decimalTimes = false;
                        }
                        connectionIds.push_back(connections[events[i].id]);
                    }
                }
                if (!persistLane(events)) {
                    return false;
                }
            }
        }
        buckets.clear();
        input.memory.reset();
    }
    while (!bucketed && result->Next()) {
        bool integers = !prefix.empty() || tasks || host;
        const int timeCol = static_cast<int>(laneColumnCount + 1);
        for (int i = 0; integers && i < timeCol; ++i) {
            integers = sqlite3_column_type(queryStmt->stmt, i) == SQLITE_INTEGER;
        }
        const bool integerKeys = integers;
        if (host && !integerKeys) {
            host->valid = false;
        }
        const bool decimalCandidate = integers && sqlite3_column_type(queryStmt->stmt, timeCol) == SQLITE_TEXT &&
            sqlite3_column_type(queryStmt->stmt, timeCol + 1) == SQLITE_TEXT;
        integers = integers && sqlite3_column_type(queryStmt->stmt, timeCol) == SQLITE_INTEGER &&
            sqlite3_column_type(queryStmt->stmt, timeCol + 1) == SQLITE_INTEGER;
        // 整数键只在切换泳道时转字符串，混合类型沿用 SQLite 的文本语义。
        bool sameLane = integerKeys && haveIntegerKeys;
        for (size_t i = 0; integerKeys && i < laneColumnCount; ++i) {
            const auto key = result->GetInt64(static_cast<int>(i));
            sameLane = sameLane && lastKeys[i] == key;
            lastKeys[i] = key;
        }
        haveIntegerKeys = integerKeys;
        if (!sameLane) {
            for (size_t i = 0; i < laneColumnCount; ++i) {
                lane[i] = result->GetString(static_cast<int>(i));
            }
            if (lane != currentLane) {
                if (!slices.empty() && !persistLane(slices)) {
                    return false;
                }
                currentLane = lane;
            }
        }
        SliceDomain slice;
        const auto id = result->GetInt64(static_cast<int>(laneColumnCount));
        if (id < 0) {
            complete = false;
        }
        if (tasks) {
            // 超过摘要容量时整体回退，避免发布不完整结果。
            constexpr size_t maxLanes = 65536;
            if (!integerKeys || id < 0 || tasks->size() >= maxLanes) {
                tasks->clear();
                tasks = nullptr;
            } else {
                const bool integerModel = sqlite3_column_type(queryStmt->stmt, 5) == SQLITE_INTEGER;
                const auto model = result->GetInt64(5);
                if (slices.empty()) {
                    task = {lastKeys[0], lastKeys[1], 0, model, true};
                }
                task.uniform = task.uniform && integerModel && model == task.model;
            }
        }
        const auto start = result->GetInt64(static_cast<int>(laneColumnCount + 1));
        const auto end = result->GetInt64(static_cast<int>(laneColumnCount + 2));
        if (decimalTimes) {
            // 等宽十进制时间戳的字典序与数值顺序一致。
            decimalTimes = decimalCandidate && id >= 0 && LaneBlocks::IsDecimalTime(queryStmt->stmt, timeCol, start) &&
                LaneBlocks::IsDecimalTime(queryStmt->stmt, timeCol + 1, end);
        }
        exact = exact && integers && id >= 0 && start >= 0;
        if (prefix == "C") {
            connectionIds.push_back(result->GetUint64(timeCol + 2));
        }
        if (end < start ||
            ((prefix == "C" || prefix == "D") && !slices.empty() && slices.back().id >= static_cast<uint64_t>(id))) {
            exact = decimalTimes = false;
        }
        slice.id = id < 0 ? 0 : id;
        slice.timestamp = start < 0 ? 0 : start;
        slice.endTime = end < 0 ? 0 : end;
        slices.emplace_back(std::move(slice));
    }
    if (!bucketed && result->GetErrorCode() != SQLITE_DONE) {
        ServerLog::Error("Failed while reading Full DB operator depth input. table: ", tableName,
            ", error: ", result->GetErrorMessage());
        return false;
    }
    if (!slices.empty() && !persistLane(slices)) {
        return false;
    }
    return !rows || FlushDepths(database, tableName, byRow, *updateStmt, complete);
}

bool ValidateTaskMstxDomainOwnership(FullDb::DbTraceDataBase &database) {
    if (!database.CheckTableExist(TABLE_TASK) || !database.CheckTableExist(TABLE_MSTX_EVENTS)) {
        return true;
    }
    const std::string querySql = "SELECT main.ROWID FROM " + TABLE_TASK + " AS main INNER JOIN " + TABLE_MSTX_EVENTS +
        " AS mstx ON main.connectionId = mstx.connectionId "
        "GROUP BY main.ROWID HAVING COUNT(DISTINCT mstx.domainId) > 1 LIMIT 1";
    auto stmt = database.CreatPreparedStatement(querySql);
    if (stmt == nullptr) {
        ServerLog::Error("Failed to prepare TASK MSTX domain ownership validation.");
        return false;
    }
    auto result = stmt->ExecuteQuery();
    if (result == nullptr) {
        ServerLog::Error("Failed to validate TASK MSTX domain ownership: ", stmt->GetErrorMessage());
        return false;
    }
    if (result->Next()) {
        ServerLog::Error(
            "A TASK row is linked to multiple MSTX domains. rowId: ", result->GetUint64(static_cast<int>(0)));
        return false;
    }
    return result->GetErrorCode() == SQLITE_DONE;
}

bool PersistTaskDepths(FullDb::DbTraceDataBase &database, bool blocks, TaskScan &tasks) {
    if (!database.CheckTableExist(TABLE_TASK)) {
        return true;
    }
    const bool mstx = database.CheckTableExist(TABLE_MSTX_EVENTS);
    std::string ordinaryQuery = "SELECT deviceId, streamId, ROWID, startNs, endNs";
    if (tasks.summarize) {
        ordinaryQuery += ",modelId";
    }
    ordinaryQuery += " FROM " + TABLE_TASK;
    if (mstx) {
        ordinaryQuery += " WHERE connectionId NOT IN (SELECT connectionId FROM " + TABLE_MSTX_EVENTS + ")";
    }
    ordinaryQuery += " ORDER BY deviceId, streamId, startNs, ROWID";
    if (!PersistPartitionedDepths(
            database, TABLE_TASK, ordinaryQuery, 2, blocks ? "T" : "", tasks.summarize ? &tasks : nullptr, !mstx)) {
        return false;
    }
    if (!mstx) {
        return true;
    }
    if (!ValidateTaskMstxDomainOwnership(database)) {
        return false;
    }
    const std::string mstxQuery = "SELECT DISTINCT main.deviceId, main.streamId, mstx.domainId, main.ROWID, "
                                  "main.startNs, main.endNs FROM " +
        TABLE_TASK + " AS main INNER JOIN " + TABLE_MSTX_EVENTS +
        " AS mstx ON main.connectionId = mstx.connectionId "
        "ORDER BY main.deviceId, main.streamId, mstx.domainId, main.startNs, main.ROWID";
    return PersistPartitionedDepths(database, TABLE_TASK, mstxQuery, 3);
}

// 其他表的触发器可能改写已计算的 Host 事件。发布前先释放结构查询的游标。
bool CanPublishHostLanes(Database &database, const HostLanes &host) {
    if (!host.valid || host.rows.empty()) {
        return false;
    }
    auto stmt = database.CreatPreparedStatement("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema "
                                                "WHERE type='trigger' AND name NOT GLOB 'insight_import_watch_*')");
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    return rows && rows->Next() && rows->GetInt32(0);
}

bool PersistDbDepths(FullDb::DbTraceDataBase &database, bool blocks, TaskLanes &tasks, HostLanes &host) {
    TaskScan scan(tasks);
    scan.Start(database);
    if (database.CheckTableExist(TABLE_CANN_API)) {
        const bool cann = blocks && database.CheckColumnExist(TABLE_CANN_API, "connectionId");
        const std::string querySql = std::string("SELECT globalTid, type, ROWID, startNs, endNs") +
            (cann ? ", connectionId" : "") + " FROM " + TABLE_CANN_API + " ORDER BY globalTid, type, startNs, ROWID";
        host.valid = OperatorDepthPersistenceService::CanOverwriteDepth(database, TABLE_CANN_API);
        if (!PersistPartitionedDepths(database, TABLE_CANN_API, querySql, 2, cann ? "C" : "", nullptr, true, &host)) {
            return false;
        }
    }
    if (database.CheckTableExist(TABLE_API)) {
        const std::string ordinaryQuery = "SELECT globalTid, ROWID, startNs, endNs FROM " + TABLE_API +
            " WHERE type IS NULL OR type != 50003 ORDER BY globalTid, startNs, ROWID";
        const std::string pythonStackQuery = "SELECT globalTid, ROWID, startNs, endNs FROM " + TABLE_API +
            " WHERE type = 50003 ORDER BY globalTid, startNs, ROWID";
        host.valid = host.valid && OperatorDepthPersistenceService::CanOverwriteDepth(database, TABLE_API);
        if (!PersistPartitionedDepths(database, TABLE_API, ordinaryQuery, 1, blocks ? "P" : "", nullptr, true, &host) ||
            !PersistPartitionedDepths(
                database, TABLE_API, pythonStackQuery, 1, blocks ? "K" : "", nullptr, false, &host)) {
            return false;
        }
    }
    if (database.CheckTableExist(TABLE_MSTX_EVENTS)) {
        const std::string querySql = "SELECT globalTid, domainId, ROWID, startNs, endNs FROM " + TABLE_MSTX_EVENTS +
            " ORDER BY globalTid, domainId, startNs, ROWID";
        if (!PersistPartitionedDepths(database, TABLE_MSTX_EVENTS, querySql, 2, blocks ? "M" : "")) {
            return false;
        }
    }
    if (database.CheckTableExist(TABLE_DPU_TASK)) {
        const std::string querySql = "SELECT globalTid, dpuDeviceId, streamId, ROWID, startNs, endNs FROM " +
            TABLE_DPU_TASK +
            " WHERE globalTid IS NOT NULL AND dpuDeviceId IS NOT NULL AND streamId IS NOT NULL"
            " ORDER BY globalTid, dpuDeviceId, streamId, startNs, ROWID";
        if (!PersistPartitionedDepths(database, TABLE_DPU_TASK, querySql, 3, blocks ? "D" : "")) {
            return false;
        }
    }
    if (!PersistTaskDepths(database, blocks, scan)) {
        return false;
    }
    return true;
}

bool PersistTextLaneDepths(TextTraceDatabase &database, bool isPythonStack) {
    const std::string catFilter =
        isPythonStack ? "cat = 'python_function'" : "(cat IS NULL OR cat != 'python_function')";
    const std::string querySql = "SELECT track_id, id, timestamp, end_time, COALESCE(group_id, '') "
                                 "FROM slice WHERE " +
        catFilter + " ORDER BY track_id, timestamp, id";
    auto queryStmt = database.CreatPreparedStatement(querySql);
    auto updateStmt = database.CreatPreparedStatement("UPDATE slice SET depth = ? WHERE id = ?");
    if (queryStmt == nullptr || updateStmt == nullptr) {
        ServerLog::Error("Failed to prepare Text operator depth statements.");
        return false;
    }
    auto result = queryStmt->ExecuteQuery();
    if (result == nullptr) {
        ServerLog::Error("Failed to query Text operator depth input: ", queryStmt->GetErrorMessage());
        return false;
    }

    uint64_t currentTrackId = 0;
    bool hasCurrentTrack = false;
    std::vector<SliceDomain> slices;
    auto persistTrack = [&]() {
        OperatorDepthCalculator::AssignDepths(slices);
        for (const auto &slice : slices) {
            updateStmt->Reset();
            if (!updateStmt->Execute(slice.depth, slice.id)) {
                ServerLog::Error("Failed to update Text operator depth: ", updateStmt->GetErrorMessage());
                return false;
            }
        }
        slices.clear();
        return true;
    };

    while (result->Next()) {
        const uint64_t trackId = result->GetUint64(static_cast<int>(0));
        if (hasCurrentTrack && trackId != currentTrackId && !persistTrack()) {
            return false;
        }
        currentTrackId = trackId;
        hasCurrentTrack = true;
        SliceDomain slice;
        slice.id = result->GetUint64(1);
        slice.timestamp = result->GetUint64(2);
        slice.endTime = result->GetUint64(3);
        slice.groupId = result->GetString(4);
        slices.emplace_back(std::move(slice));
    }
    if (result->GetErrorCode() != SQLITE_DONE) {
        ServerLog::Error("Failed while reading Text operator depth input: ", result->GetErrorMessage());
        return false;
    }
    return !hasCurrentTrack || persistTrack();
}

bool PersistStreamingDepths(TextTraceDatabase &database, const std::string &rankId, bool hasPython) {
    // New slice tables default to 0. Normalize older tables and retries in a sequential scan.
    auto cancelled = [&rankId]() {
        return ParserStatusManager::Instance().GetParserStatus(rankId) == ParserStatus::TERMINATE;
    };
    if (cancelled() || !database.ExecSql("UPDATE slice SET depth = 0 WHERE depth IS NOT 0")) {
        return false;
    }
    // The existing (timestamp, end_time, track_id) index also contains id (rowid); SQLite
    // reads this narrow covering index and only sorts timestamp ties, avoiding the args column.
    std::string sql = "SELECT track_id, id, timestamp, end_time";
    if (hasPython) {
        sql += ", cat = 'python_function'";
    }
    auto query = database.CreatPreparedStatement(sql + " FROM slice ORDER BY timestamp, id");
    auto update = database.CreatPreparedStatement("UPDATE slice SET depth = ? WHERE id = ?");
    if (!query || !update) {
        return false;
    }
    auto rows = query->ExecuteQuery();
    if (!rows) {
        return false;
    }
    std::unordered_map<uint64_t, LaneDepthAllocator> ordinaryTracks, pythonTracks;
    uint64_t processed = 0;
    while (rows->Next()) {
        if (processed++ % 4096 == 0 && cancelled()) {
            return false;
        }
        auto &tracks = hasPython && rows->GetUint64(4) != 0 ? pythonTracks : ordinaryTracks;
        const int trackColumn = 0;
        auto depth = tracks[rows->GetUint64(trackColumn)].Place(rows->GetUint64(2), rows->GetUint64(3));
        if (depth != 0) {
            update->Reset();
            if (!update->Execute(depth, rows->GetUint64(1))) {
                return false;
            }
        }
    }
    return rows->GetErrorCode() == SQLITE_DONE && !cancelled();
}

bool PersistTextDepths(TextTraceDatabase &database, const std::string &rankId, TextDepthLayout layout) {
    if (!database.ExecSql(
            "DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_DEPTH; DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_TIME")) {
        return false;
    }
    if (!database.CheckTableExist(TEXT_SLICE_TABLE)) {
        return true;
    }
    if (layout == TextDepthLayout::Plain) {
        return PersistStreamingDepths(database, rankId, false);
    }
    auto probe = database.CreatPreparedStatement("SELECT EXISTS(SELECT 1 FROM slice WHERE group_id != ''), "
                                                 "EXISTS(SELECT 1 FROM slice WHERE cat = 'python_function')");
    auto rows = probe ? probe->ExecuteQuery() : nullptr;
    if (!rows || !rows->Next()) {
        return false;
    }
    const bool grouped = rows->GetUint64(static_cast<int>(0)) != 0;
    const bool hasPython = rows->GetUint64(1) != 0;
    rows.reset();
    if (grouped) {
        return PersistTextLaneDepths(database, false) && (!hasPython || PersistTextLaneDepths(database, true));
    }
    return PersistStreamingDepths(database, rankId, hasPython);
}
}

bool OperatorDepthPersistenceService::CanOverwriteDepth(Database &database, const std::string &table) {
    if (table != TABLE_TASK && table != TABLE_API && table != TABLE_CANN_API) {
        return false;
    }
    auto stmt =
        database.CreatPreparedStatement("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' "
                                        "AND tbl_name=? COLLATE NOCASE AND name NOT GLOB 'insight_import_watch_*') "
                                        "AND NOT EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='trigger') "
                                        "AND NOT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE lower(name)='rowid') "
                                        "AND NOT EXISTS(SELECT 1 FROM " +
            table + " WHERE ROWID<0 LIMIT 1)");
    auto rows = stmt ? stmt->ExecuteQuery(table, table) : nullptr;
    return rows && rows->Next() && rows->GetInt32(0) == 1;
}

bool OperatorDepthPersistenceService::RunWithStatusAndTransaction(
    Database &database, const PersistenceWork &work, const PersistenceWork &publish) {
    // 在读取前预留写权限，避免其他连接提交写入后，当前 WAL 读快照无法升级为写事务。
    return database.RunExclusive([&database, &work, &publish]() {
        if (!ImportArtifactStore::InvalidateDepthIfChanged(database)) {
            return false;
        }
        // 有效结果重开时不重复写入。
        if (ImportArtifactStore::IsCurrent(database)) {
            return true;
        }
        if (database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS)) {
            return ImportArtifactStore::AcknowledgeDepth(database);
        }
        if (!database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS)) {
            ServerLog::Error("Failed to mark operator depth as not finished.");
            return false;
        }
        if (!database.StartImmediateTransaction()) {
            ServerLog::Error("Failed to start operator depth transaction.");
            return false;
        }

        const bool sidecar = DbSidecar::Applies(database);
        bool success = false;
        try {
            const bool persisted = work();
            success = persisted && ImportArtifactStore::AcknowledgeDepth(database) &&
                (sidecar || !publish || publish()) &&
                database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS);
        } catch (const std::exception &error) {
            ServerLog::Error("Failed to persist operator depth: ", error.what());
        } catch (...) {
            ServerLog::Error("Failed to persist operator depth due to an unknown error.");
        }

        if (!success) {
            if (!database.RollbackTransaction()) {
                ServerLog::Error("Failed to roll back operator depth transaction.");
            }
            return false;
        }
        if (!database.EndTransaction()) {
            ServerLog::Error("Failed to commit operator depth transaction.");
            if (!database.RollbackTransaction()) {
                ServerLog::Error("Failed to roll back operator depth transaction after commit failure.");
            }
            return false;
        }
        if (sidecar && publish) {
            publish();
        }
        return true;
    });
}

bool OperatorDepthPersistenceService::CalculateAndPersistTextDepth(
    TextTraceDatabase &database, const std::string &rankId, TextDepthLayout layout) {
    if (!database.EnsureSliceGroupIdColumn()) {
        ServerLog::Error("Failed to prepare Text slice schema for operator depth. rankId: ", rankId);
        return false;
    }
    return RunWithStatusAndTransaction(database, [&database, &rankId, layout]() {
        if (!PersistTextDepths(database, rankId, layout)) {
            ServerLog::Error("Failed to persist Text operator depth. rankId: ", rankId);
            return false;
        }
        return true;
    });
}

bool OperatorDepthPersistenceService::CalculateAndPersistDbDepth(
    FullDb::DbTraceDataBase &database, const std::string &dbId) {
    TaskLanes tasks;
    HostLanes host;
    return RunWithStatusAndTransaction(
        database,
        [&database, &dbId, &tasks, &host]() {
            // 建表失败可能回滚外层事务，释放保存点失败时不能继续写入深度。
            if (!database.ExecSql("SAVEPOINT lane_init")) {
                return false;
            }
            const bool blocks = LaneBlocks::Prepare(database);
            if (!database.ExecSql("RELEASE lane_init") ||
                !database.UpdateValueIntoStatusInfoTable(
                    LaneBlocks::status, blocks ? FINISH_STATUS : NOT_FINISH_STATUS) ||
                !PersistDbDepths(database, blocks, tasks, host)) {
                ServerLog::Error("Failed to persist Full DB operator depth. dbId: ", dbId);
                return false;
            }
            return true;
        },
        [&]() {
            const bool publishHost = CanPublishHostLanes(database, host);
            if (tasks.empty() && !publishHost) {
                return true;
            }
            const auto publish = [&]() {
                return ImportArtifactStore::PublishTaskLanes(database, tasks) &&
                    (!publishHost || ImportArtifactStore::PublishHostLanes(database, host.rows));
            };
            if (DbSidecar::Applies(database)) {
                // 源库深度已提交，独立缓存写入失败时回退到源查询。
                if (!DbSidecar::Publish(database, publish)) {
                    ServerLog::Warn("Lane cache unavailable; using source queries.");
                }
                return true;
            }
            if (!database.ExecSql("SAVEPOINT task_lanes")) {
                return false;
            }
            if (!publish()) {
                if (!database.ExecSql("ROLLBACK TO task_lanes")) {
                    return false;
                }
                ServerLog::Warn("Lane summary unavailable; using source queries.");
            }
            return database.ExecSql("RELEASE task_lanes");
        });
}
}

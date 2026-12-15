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

#include "MemSnapshotDatabase.h"
#include "DataBaseManager.h"
#include "MemSnapshotAllocationDataProcessor.h"
#include "ServerLog.h"

namespace Dic::Module::FullDb {
namespace {
std::shared_ptr<std::mutex> GetAllocationCacheBuildMutex(const std::string &dbPath) {
    static std::mutex registryMutex;
    static std::vector<std::pair<fs::path, std::weak_ptr<std::mutex>>> buildMutexes;
    const std::lock_guard<std::mutex> registryLock(registryMutex);
    const auto path = fs::u8path(dbPath);
    for (auto it = buildMutexes.begin(); it != buildMutexes.end();) {
        auto existing = it->second.lock();
        if (!existing) {
            it = buildMutexes.erase(it);
            continue;
        }
        std::error_code error;
        if (fs::equivalent(path, it->first, error)) {
            return existing;
        }
        ++it;
    }
    auto result = std::make_shared<std::mutex>();
    buildMutexes.emplace_back(path, result);
    return result;
}
} // namespace

bool MemSnapshotDatabase::CheckAllTableExist() {
    blockTableNames = QueryTableNamesByPrefix(blockTablePrefix);
    if (blockTableNames.empty()) {
        Server::ServerLog::Error(LOG_TAG + "Check table exist: The snapshot database does not have block table.");
        return false;
    }
    traceEntryTableNames = QueryTableNamesByPrefix(traceEntryTablePrefix);
    if (traceEntryTableNames.empty()) {
        Server::ServerLog::Error(LOG_TAG + "Check table exist: The snapshot database does not have trace entry table.");
        return false;
    }
    // 解析时block表与trace_entry表根据deviceId配对生成，因此数量必须一致
    if (blockTableNames.size() != traceEntryTableNames.size()) {
        Server::ServerLog::Error(LOG_TAG +
            "Check table exist: The snapshot database block table number "
            "is not equal to trace entry table number.");
        return false;
    }
    return Database::CheckTableExist({dictionaryTable});
}

bool MemSnapshotDatabase::OpenDbReadOnly(const std::string &dbPath) {
    // 打开连接、建立兼容视图和初始化上下文必须作为一个单元完成。
    const std::lock_guard<std::recursive_mutex> initializationLock(mutex);
    if (isOpen) {
        return true;
    }
    allocationCacheAttached = false;
    blockTableNames.clear();
    traceEntryTableNames.clear();
    deviceMaxEntryIdMap.clear();
    tableDictionaryMap.clear();
    blockIdRangeMap.clear();
    if (!Database::OpenDb(dbPath, false)) {
        Server::ServerLog::Error(LOG_TAG + "Failed to open snapshot db with path: %.", dbPath);
        return false;
    }
    // 检查必要表
    if (!CheckAllTableExist()) {
        Server::ServerLog::Error(LOG_TAG + "Failed to check all table exists.");
        CloseDb();
        return false;
    }
    // 初始化db实例上下文
    if (!InitContext()) {
        Server::ServerLog::Error(LOG_TAG + "Failed to initialize snapshot database context.");
        CloseDb();
        return false;
    }
    return true;
}

std::string MemSnapshotDatabase::GetRealValueInTableDictionaryMap(
    const std::string &tableName, const std::string &colName, int intVal) {
    std::string colTag = GetTableColumnTag(tableName, colName);
    if (tableDictionaryMap.find(colTag) == tableDictionaryMap.end()) {
        return std::to_string(intVal);
    }
    if (tableDictionaryMap[colTag].find(intVal) == tableDictionaryMap[colTag].end()) {
        return std::to_string(intVal);
    }
    return tableDictionaryMap[colTag][intVal];
}

int MemSnapshotDatabase::GetKeyInTableDictionaryMap(
    const std::string &tableName, const std::string &colName, const std::string &realVal) {
    std::string colTag = GetTableColumnTag(tableName, colName);
    if (tableDictionaryMap.find(colTag) == tableDictionaryMap.end()) {
        Server::ServerLog::Warn(LOG_TAG + "Failed to get key in table dictionary map, table: %s, col: %s",
            tableName.c_str(), colName.c_str());
        return -1;
    }
    for (auto &[key, val] : tableDictionaryMap[colTag]) {
        if (val == realVal) {
            return key;
        }
    }
    Server::ServerLog::Warn(LOG_TAG + "Failed to get key in table dictionary map, table: %s, col: %s, val: %s",
        tableName.c_str(), colName.c_str(), realVal.c_str());
    return -1;
}

bool MemSnapshotDatabase::IsDeviceIdValid(const std::string &deviceId) {
    return deviceMaxEntryIdMap.find(deviceId) != deviceMaxEntryIdMap.end();
}

std::vector<std::string> MemSnapshotDatabase::GetDeviceIds() {
    std::vector<std::string> deviceIds;
    deviceIds.reserve(deviceMaxEntryIdMap.size());
    for (auto &[deviceId, maxEntryId] : deviceMaxEntryIdMap) {
        deviceIds.push_back(deviceId);
    }
    return deviceIds;
}

std::string MemSnapshotDatabase::GetBlockTableNameByDeviceId(const std::string &deviceId) {
    return blockTablePrefix + deviceId;
}

std::string MemSnapshotDatabase::GetTraceEntryTableNameByDeviceId(const std::string &deviceId) {
    return traceEntryTablePrefix + deviceId;
}

template <typename T> bool MemSnapshotDatabase::QueryAllBlocks(std::vector<T> &blocks, const std::string &deviceId) {
    std::string querySql = "SELECT * FROM {} ORDER BY {}";
    querySql =
        StringUtil::FormatString(querySql, GetBlockTableNameByDeviceId(deviceId), BlockTableColumn::ALLOC_EVENT_ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepared query block sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        blocks.push_back(QueryBlockByStep<T>(stmt));
    };
    sqlite3_finalize(stmt);
    return true;
}

/**
 * 该方法用于内存块生命周期图分片请求场景，先 COUNT 取总行数，再按 allocEventId 升序分页取数
 * @param paginationParam 分片参数（pageSize/currentPage 必须 > 0，由协议层宽松校验保证）
 * @param deviceId 设备id
 * @param blocks 本页block列表（append 语义）
 * @return 总行数；SQL 失败返回 -1
 */
template <typename T>
int64_t MemSnapshotDatabase::QueryBlocksByPage(
    const PaginationParam &paginationParam, const std::string &deviceId, std::vector<T> &blocks) {
    if (!IsDeviceIdValid(deviceId)) {
        ServerLog::Error(LOG_TAG + "Failed to query blocks by pagination: invalid device.");
        return -1;
    }
    // 事件id不连续（存在负值），不能用 max(id)+1 估算总数，必须 COUNT
    std::string countSql = "SELECT COUNT(*) FROM {};";
    countSql = StringUtil::FormatString(countSql, GetBlockTableNameByDeviceId(deviceId));
    sqlite3_stmt *countStmt = nullptr;
    int result = sqlite3_prepare_v2(db, countSql.c_str(), -1, &countStmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepare count block sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(countStmt);
        return -1;
    }
    int64_t total = -1;
    if (sqlite3_step(countStmt) == SQLITE_ROW) {
        total = sqlite3_column_int64(countStmt, 0);
    }
    sqlite3_finalize(countStmt);
    if (total < 0) {
        Server::ServerLog::Error(LOG_TAG + "Failed to count blocks, device: ", deviceId);
        return -1;
    }
    // 第二排序键 id（主键）：保证 allocEventId 相同的行跨页顺序稳定、不重不漏（分页正确性必需；
    // QueryAllBlocks 保持原单键排序不动，全量语义不受影响）
    std::string querySql = "SELECT * FROM {} ORDER BY {}, {} LIMIT ? OFFSET ?;";
    querySql = StringUtil::FormatString(
        querySql, GetBlockTableNameByDeviceId(deviceId), BlockTableColumn::ALLOC_EVENT_ID, BlockTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepared query block sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return -1;
    }
    int bindIdx = bindStartIndex;
    CommonBindPaginationParams(paginationParam.pageSize, paginationParam.currentPage, stmt, bindIdx);
    const size_t initialBlockCount = blocks.size();
    int stepResult = SQLITE_OK;
    while ((stepResult = sqlite3_step(stmt)) == SQLITE_ROW) {
        blocks.push_back(QueryBlockByStep<T>(stmt));
    };
    if (stepResult != SQLITE_DONE) {
        Server::ServerLog::Error(LOG_TAG + "Failed to step query block sql, error: ", sqlite3_errmsg(db));
        blocks.resize(initialBlockCount);
        sqlite3_finalize(stmt);
        return -1;
    }
    sqlite3_finalize(stmt);
    return total;
}

/**
 * 该方法用于分片请求全量事件场景，该场景只要查询成功则固定返回全量事件数量
 * @param paginationParam 分片参数
 * @param deviceId 设备id
 * @param entries 事件列表
 * @return 事件数量
 */
int64_t MemSnapshotDatabase::QueryTraceEntriesList(
    const PaginationParam &paginationParam, const std::string &deviceId, std::vector<TraceEntryListItemDTO> &entries) {
    if (!IsDeviceIdValid(deviceId)) {
        ServerLog::Error(LOG_TAG + "Failed to query trace entries list by pagination: invalid device.");
        return -1;
    }
    std::string querySql = "SELECT {}, {}, {}, {}, {} FROM {} WHERE {} >= 0 LIMIT ? OFFSET ?;";
    querySql = StringUtil::FormatString(querySql, TraceEntryTableColumn::ID, TraceEntryTableColumn::ACTION,
        TraceEntryTableColumn::ADDRESS, TraceEntryTableColumn::SIZE, TraceEntryTableColumn::STREAM,
        GetTraceEntryTableNameByDeviceId(deviceId), TraceEntryTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepared query trace entry sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return -1;
    }
    int bindIdx = bindStartIndex;
    CommonBindPaginationParams(paginationParam.pageSize, paginationParam.currentPage, stmt, bindIdx);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        TraceEntryListItemDTO entry;
        int col = resultStartIndex;
        entry.id = sqlite3_column_int64(stmt, col++);
        entry.action = GetRealValueInTableDictionaryMap(
            traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), sqlite3_column_int(stmt, col++));
        entry.address = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        entry.size = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        entry.stream = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        entries.emplace_back(entry);
    };
    sqlite3_finalize(stmt);
    // 解析事件id是根据事件发生顺序编制而成(从0开始)。因此使用最大id+1作为事件总数
    return GetDeviceMaxEntryId(deviceId) + 1;
}

std::optional<Block> MemSnapshotDatabase::QueryBlockById(const int64_t blockId, const std::string &deviceId) {
    std::string querySql = "SELECT * FROM {} WHERE {} = ?;";
    querySql = StringUtil::FormatString(querySql, GetBlockTableNameByDeviceId(deviceId), BlockTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed prepared query block sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return std::nullopt;
    }
    sqlite3_bind_int64(stmt, bindStartIndex, blockId);
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        Block block = QueryBlockByStep(stmt);
        sqlite3_finalize(stmt);
        return std::make_optional(block);
    }
    sqlite3_finalize(stmt);
    return std::nullopt;
}

int64_t MemSnapshotDatabase::GetDeviceMaxEntryId(const std::string &deviceId) const {
    if (deviceMaxEntryIdMap.find(deviceId) != deviceMaxEntryIdMap.end()) {
        return deviceMaxEntryIdMap.at(deviceId);
    }
    Server::ServerLog::Warn(LOG_TAG + "Cannot get max entry id for device: %", deviceId);
    return -1;
}

void MemSnapshotDatabase::QueryBlockIdRangeByDeviceIdLazy(
    const std::string &deviceId, int64_t &minBlockId, int64_t &maxBlockId) {
    // 如果缓存中找到了则直接返回
    if (blockIdRangeMap.find(deviceId) != blockIdRangeMap.end()) {
        minBlockId = blockIdRangeMap.at(deviceId).first;
        maxBlockId = blockIdRangeMap.at(deviceId).second;
        return;
    }
    // 未找到则需要重新初始化
    const auto querySql = StringUtil::FormatString("SELECT MIN({}), MAX({}) FROM {};", BlockTableColumn::ID,
        BlockTableColumn::ID, GetBlockTableNameByDeviceId(deviceId));
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed prepared query block id range sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return;
    }
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        minBlockId = sqlite3_column_int64(stmt, resultStartIndex);
        maxBlockId = sqlite3_column_int64(stmt, resultStartIndex + 1);
        blockIdRangeMap[deviceId] = std::make_pair(minBlockId, maxBlockId);
    }
    sqlite3_finalize(stmt);
}

void MemSnapshotDatabase::Reset() {
    Server::ServerLog::Info(LOG_TAG + "MemSnapshot db reset.");
    Timeline::DataBaseManager::Instance().Clear(Timeline::DatabaseType::MEM_SNAPSHOT);
}

bool MemSnapshotDatabase::InitTableDictionaryMap() {
    if (!isOpen) {
        Server::ServerLog::Error(LOG_TAG +
            "Failed to initialize table dictionary map; "
            "database connection has not been established.");
        return false;
    }
    const std::string queryDictionaryTableSql = "SELECT * FROM dictionary;";
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, queryDictionaryTableSql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG +
                "Failed to initialize table dictionary map; "
                "failed to prepare sql. Error: ",
            sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        std::string table = sqlite3_column_string(stmt, col++);
        // 在支持多device特性中，不同device后缀的表会使用相同的dictionary，因此使用同一套tableColumnTag即可
        if (StringUtil::StartWith(table, blockTablePrefix)) {
            table = blockTablePrefix;
        } else if (StringUtil::StartWith(table, traceEntryTablePrefix)) {
            table = traceEntryTablePrefix;
        }
        std::string column = sqlite3_column_string(stmt, col++);
        int colKey = sqlite3_column_int(stmt, col++);
        std::string colValue = sqlite3_column_string(stmt, col++);
        tableDictionaryMap[GetTableColumnTag(table, column)][colKey] = colValue;
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::InitDeviceIdsAndMaxEntryIdMap() {
    for (const auto &tableName : traceEntryTableNames) {
        if (!StringUtil::StartWith(tableName, traceEntryTablePrefix)) {
            Server::ServerLog::Error(LOG_TAG +
                    "Failed initialize device max entry id map, "
                    "trace entry table name is not valid: %",
                tableName);
            return false;
        }
        const std::string deviceId = tableName.substr(traceEntryTablePrefix.size());
        const std::string querySql =
            StringUtil::FormatString("SELECT MAX({}) FROM {};", TraceEntryTableColumn::ID, tableName);
        sqlite3_stmt *stmt = nullptr;
        int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
        if (result != SQLITE_OK) {
            Server::ServerLog::Error(LOG_TAG + "Failed prepared query max entry id sql, error: ", sqlite3_errmsg(db));
            sqlite3_finalize(stmt);
            return false;
        }
        int64_t maxId = 0;
        if (sqlite3_step(stmt) == SQLITE_ROW) {
            maxId = sqlite3_column_int64(stmt, 0);
        }
        sqlite3_finalize(stmt);
        deviceMaxEntryIdMap[deviceId] = maxId;
    }
    return true;
}

bool MemSnapshotDatabase::InitContext() {
    if (!PrepareCallstackViews()) {
        return false;
    }
    // 初始化dictionary
    if (!InitTableDictionaryMap()) {
        Server::ServerLog::Error(LOG_TAG +
            "Failed to initialize mem snapshot database context; "
            "failed to initialize table dictionary map.");
        return false;
    }
    // 初始化maxEntryId及device
    if (!InitDeviceIdsAndMaxEntryIdMap()) {
        Server::ServerLog::Error(LOG_TAG + "Failed to initialize device ids and max entry id map.");
        return false;
    }
    return true;
}

bool MemSnapshotDatabase::PrepareCallstackViews() {
    for (const auto &table : traceEntryTableNames) {
        if (!CheckColumnExist(table, "callstackId")) {
            continue; // 旧内联格式直接读取，不迁移、不改写用户数据库。
        }
        if (CheckColumnExist(table, "callstack") || !CheckColumnExist("callstack", "callstack") ||
            !CheckColumnExist("callstack", "id") || table.size() <= traceEntryTablePrefix.size() ||
            !std::all_of(table.begin() + traceEntryTablePrefix.size(), table.end(),
                [](unsigned char c) { return std::isdigit(c); })) {
            return false;
        }
        // 连接私有视图保持既有查询/过滤/分页语义；不展开或复制任何基础行。
        // 显式 main 防止视图递归引用，LEFT JOIN 不会因缺失字典项吞掉事件。
        const auto sql =
            StringUtil::FormatString("CREATE TEMP VIEW \"{}\" AS SELECT t.id,t.action,t.address,t.size,t.stream,"
                                     "t.allocated,t.active,t.reserved,c.callstack FROM main.\"{}\" t "
                                     "LEFT JOIN main.callstack c ON c.id=t.callstackId",
                table, table);
        if (!ExecSql(sql)) {
            return false;
        }
    }
    return true;
}

template <typename T> T MemSnapshotDatabase::QueryBlockByStep(sqlite3_stmt *stmt, int startIdx) {
    int col = startIdx;
    T block;
    block.id = sqlite3_column_int64(stmt, col++);
    block.address = static_cast<uint64_t>(sqlite3_column_int64(stmt, col++));
    block.size = static_cast<uint64_t>(sqlite3_column_int64(stmt, col++));
    block.requestedSize = static_cast<uint64_t>(sqlite3_column_int64(stmt, col++));
    block.state = GetRealValueInTableDictionaryMap(
        blockTablePrefix, std::string(BlockTableColumn::STATE), sqlite3_column_int(stmt, col++));
    block.allocEventId = sqlite3_column_int64(stmt, col++);
    block.freeEventId = sqlite3_column_int64(stmt, col++);
    return block;
}

BlockTableItemDTO MemSnapshotDatabase::QueryBlockTableItemByStep(sqlite3_stmt *stmt) {
    BlockTableItemDTO block;
    int col = resultStartIndex;
    block.id = sqlite3_column_int64(stmt, col++);
    block.address = static_cast<uint64_t>(sqlite3_column_int64(stmt, col++));
    block.size = sqlite3_column_double(stmt, col++);
    block.requestedSize = sqlite3_column_double(stmt, col++);
    block.state = GetRealValueInTableDictionaryMap(
        blockTablePrefix, std::string(BlockTableColumn::STATE), sqlite3_column_int(stmt, col++));
    block.allocEventId = sqlite3_column_int64(stmt, col++);
    block.freeEventId = sqlite3_column_int64(stmt, col++);
    return block;
}

TraceEntry MemSnapshotDatabase::QueryTraceEntryByStep(sqlite3_stmt *stmt, const int startIdx) {
    int col = startIdx;
    TraceEntry entry;
    entry.id = sqlite3_column_int64(stmt, col++);
    entry.action = GetRealValueInTableDictionaryMap(
        traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), sqlite3_column_int(stmt, col++));
    entry.address = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.size = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.stream = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.allocated = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.active = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.reserved = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.callstack = sqlite3_column_string(stmt, col++);
    return entry;
}

TraceEntryTableItemDTO MemSnapshotDatabase::QueryTraceEntryTableItemByStep(sqlite3_stmt *stmt) {
    TraceEntryTableItemDTO entry;
    int col = resultStartIndex;
    entry.id = sqlite3_column_int64(stmt, col++);
    entry.action = GetRealValueInTableDictionaryMap(
        traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), sqlite3_column_int(stmt, col++));
    entry.address = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.size = sqlite3_column_double(stmt, col++);
    entry.stream = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
    entry.allocated = sqlite3_column_double(stmt, col++);
    entry.active = sqlite3_column_double(stmt, col++);
    entry.reserved = sqlite3_column_double(stmt, col++);
    entry.callstack = sqlite3_column_string(stmt, col++);
    return entry;
}

std::string MemSnapshotDatabase::GetTableColumnTag(const std::string &tableName, const std::string &colName) {
    return StringUtil::FormatString("{}.{}", tableName, colName);
}

/**
 * 用于为MemSnapshot数据库中的表进行查询时，根据查询参数构建WHERE子句的SQL语句
 * 由于MemSnapshot表中存在类enum结构（即部分列的真实值是通过dictionary表中的映射关系获取的），因此Database基类中的公共方法此处并不完全适用，需要自定义实现
 * @param queryParams 查询参数, 注意：此参数会被修改, 删除非常规filter, 便于后续bind
 * @param tableName 表名
 * @return 构建好的WHERE子句SQL语句
 */
std::string MemSnapshotDatabase::BuildMemSnapshotFiltersParamSql(
    FiltersParam &queryParams, const std::string &tableName) {
    SearchMap normalFilters; // 普通字段过滤设置，可使用Database中的公用方法
    std::string filtersSql;
    for (const auto &[colKey, targetStr] : queryParams.filters) {
        std::string colTag = GetTableColumnTag(tableName, colKey);
        // 不在字典映射表缓存中，则认为是普通字段
        if (tableDictionaryMap.find(colTag) == tableDictionaryMap.end()) {
            normalFilters[colKey] = targetStr;
            continue;
        }
        // 需要额外处理的场景，此处替换为"{colKey} in ({containTargetKeys})"的形式
        const auto &valueMap = tableDictionaryMap[colTag];
        std::vector<int> containTargetKeys;
        for (const auto &[key, value] : valueMap) {
            if (StringUtil::ContainsIgnoreCase(value, targetStr)) {
                containTargetKeys.push_back(key);
            }
        }
        // 由于containTargetKeys均为int类型且为内部定义，不存在sql注入问题，此处不使用参数化查询而直接拼入sql中
        const std::string rangeInSql = StringUtil::join(containTargetKeys, ",");
        filtersSql = StringUtil::StrJoin(filtersSql, StringUtil::FormatString(" AND {} IN ({}) ", colKey, rangeInSql));
    }
    filtersSql = StringUtil::StrJoin(filtersSql, Database::BuildQueryFiltersConditionSql(normalFilters));
    queryParams.filters = normalFilters;
    return filtersSql;
}

/**
 * 用于为MemSnapshot数据库中的表进行基于字段的范围查询时，根据查询参数构建WHERE子句的SQL语句
 * 由于部分列查询时是计算列，因此不能直接使用Database中的BuildQueryRangeFiltersConditionSql方法，需要根据计算列进行范围查询，如各类size
 * @param queryParams 范围查询参数，注意！！！此处原列会被替换为计算列，需要使用copy
 * @return 构建好的WHERE子句SQL语句
 */
std::string MemSnapshotDatabase::BuildMemSnapshotRangeFiltersParamSql(RangeFiltersParam &queryParams) {
    RangeMap withCalculatedColRangeFilters;
    std::string sql;
    for (const auto &[colKey, bounds] : queryParams.rangeFilters) {
        // 不在计算列定义中
        if (CALCULATED_COLUMN_MAP.find(colKey) == CALCULATED_COLUMN_MAP.end()) {
            withCalculatedColRangeFilters[colKey] = bounds;
            continue;
        }
        // 需要替换key为计算列
        auto calculatedCol = StringUtil::FormatString(CALCULATED_COLUMN_MAP[colKey], colKey);
        withCalculatedColRangeFilters[calculatedCol] = bounds;
    }
    queryParams.rangeFilters = withCalculatedColRangeFilters;
    return BuildQueryRangeFiltersConditionSql(queryParams.rangeFilters);
}

int64_t MemSnapshotDatabase::QueryBlocksTable(
    const MemSnapshotBlockParams &queryParams, std::vector<BlockTableItemDTO> &blocks) {
    const int64_t count = QueryBlocksTableCount(queryParams);
    if (count <= 0) {
        return count;
    }
    const std::string queryColumns = GetSelectBlocksTableFullColumns();
    sqlite3_stmt *stmt = BuildQueryBlocksTableByQueryParamsAndBindParam(queryColumns, queryParams);
    if (stmt == nullptr) {
        Server::ServerLog::Error(LOG_TAG + "Failed to query blocks table: failed to prepare sql.");
        return -1;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        blocks.push_back(QueryBlockTableItemByStep(stmt));
    }
    sqlite3_finalize(stmt);
    return count;
}

int64_t MemSnapshotDatabase::QueryBlocksTableCount(const MemSnapshotBlockParams &queryParams) {
    int64_t count = 0;
    const std::string queryColumns = " COUNT(*) ";
    sqlite3_stmt *stmt = BuildQueryBlocksTableByQueryParamsAndBindParam(queryColumns, queryParams, false);
    if (stmt == nullptr) {
        Server::ServerLog::Error(LOG_TAG + "Failed to count blocks table with params: failed to prepare sql.");
        return -1;
    }
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        count = sqlite3_column_int64(stmt, resultStartIndex);
    }
    sqlite3_finalize(stmt);
    return count;
}

std::string MemSnapshotDatabase::GetSelectBlocksTableFullColumns() {
    std::string columns;
    for (auto &columnObj : BlockTableColumn::FIELD_FULL_COLUMNS) {
        if (!columns.empty()) {
            columns.append(", ");
        }
        auto col = std::string(columnObj.key);
        if (CALCULATED_COLUMN_MAP.find(columnObj.key) != CALCULATED_COLUMN_MAP.end()) {
            col = StringUtil::FormatString(CALCULATED_COLUMN_MAP[col], col);
        }
        columns.append(col);
    }
    return columns;
}

std::string MemSnapshotDatabase::BuildQueryBlocksTableConditionSqlByParams(
    MemSnapshotBlockParams &params, bool &eventIdxRangeCondition, bool &filtersCondition) {
    std::string conditionSql = " where 1=1 ";
    // 构造Size参数
    if (params.maxSize > 0) {
        conditionSql.append(StringUtil::FormatString(" AND ({} BETWEEN {} AND {}) ", BlockTableColumn::SIZE,
            std::to_string(params.minSize), std::to_string(params.maxSize)));
    }
    // 构造事件索引范围参数
    if (params.onlyUnreleasedInRange) {
        eventIdxRangeCondition = true;
        // 与生命周期图一致：包含跨窗/负 ID 申请、且在窗口结束时仍未释放的块。
        conditionSql.append(StringUtil::FormatString(" AND ({} < 0 OR {} <= ?) AND ({} < 0 OR {} > ?) ",
            BlockTableColumn::ALLOC_EVENT_ID, BlockTableColumn::ALLOC_EVENT_ID, BlockTableColumn::FREE_EVENT_ID,
            BlockTableColumn::FREE_EVENT_ID));
    } else if (params.endEventIdx >= params.startEventIdx && params.endEventIdx > 0) {
        eventIdxRangeCondition = true;
        // allocEventId < 0 时视为无限小，freeEventId < 0 时视为无限大
        conditionSql.append(StringUtil::FormatString(" AND (({} < 0 OR {} >= ?) AND ({} < 0 OR {} <= ?)) ",
            BlockTableColumn::FREE_EVENT_ID, BlockTableColumn::FREE_EVENT_ID, BlockTableColumn::ALLOC_EVENT_ID,
            BlockTableColumn::ALLOC_EVENT_ID));
    }
    // 构造过滤参数
    if (!params.filters.empty() || !params.rangeFilters.empty()) {
        filtersCondition = true;
        // 此处可能会修改`params.filters`中对于dictionary字段过滤列
        conditionSql.append(BuildMemSnapshotFiltersParamSql(params, blockTablePrefix));
        // 此处可能会修改`params.rangeFilters`中的计算值范围过滤列，将其替换为计算列
        conditionSql.append(BuildMemSnapshotRangeFiltersParamSql(params));
    }
    return conditionSql;
}

sqlite3_stmt *MemSnapshotDatabase::BuildQueryBlocksTableByQueryParamsAndBindParam(
    const std::string &selectColumns, const MemSnapshotBlockParams &queryParams, const bool withPagination) {
    bool eventIdxRangeCondition = false;
    bool filtersCondition = false;
    auto paramsCopy = queryParams;
    std::string conditionSql =
        BuildQueryBlocksTableConditionSqlByParams(paramsCopy, eventIdxRangeCondition, filtersCondition);
    std::string sql = StringUtil::FormatString(
        "select {} from {} {} ", selectColumns, GetBlockTableNameByDeviceId(queryParams.deviceId), conditionSql);
    // 构造排序参数
    if (!paramsCopy.orderBy.empty()) {
        sql.append(Database::BuildQueryOrderSql(paramsCopy.orderBy, paramsCopy.desc));
    }
    if (withPagination) {
        sql.append(" LIMIT ? OFFSET ? ");
    }
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepare query blocks: failed to prepare sql.");
        return nullptr;
    }
    int bindIdx = bindStartIndex;
    // 绑定事件索引范围参数
    if (eventIdxRangeCondition) {
        if (paramsCopy.onlyUnreleasedInRange) {
            sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.endEventIdx);
            sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.endEventIdx);
        } else {
            sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.startEventIdx);
            sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.endEventIdx);
        }
    }
    // 绑定filters参数
    if (filtersCondition) {
        Database::CommonBindFiltersParams(paramsCopy.filters, stmt, bindIdx);
        Database::CommonBindRangeFiltersParams(paramsCopy.rangeFilters, stmt, bindIdx);
    }
    if (withPagination) {
        // 绑定分页参数
        Database::CommonBindPaginationParams(paramsCopy.pageSize, paramsCopy.currentPage, stmt, bindIdx);
    }
    return stmt;
}

bool MemSnapshotDatabase::QueryPotentialLeakStats(
    const MemSnapshotLeakStatsParams &queryParams, MemSnapshotLeakStatsDTO &stats) {
    std::string querySql = "SELECT COALESCE(SUM(ROUND({} / 1024.0, 3)), 0), "
                           "COALESCE(ROUND(MAX({}) / 1024.0, 3), 0), "
                           "COALESCE(ROUND(MIN({}) / 1024.0, 3), 0) FROM {} "
                           "WHERE ({} < 0 OR {} <= ?) AND ({} < 0 OR {} > ?)";
    querySql = StringUtil::FormatString(querySql, BlockTableColumn::SIZE, BlockTableColumn::SIZE,
        BlockTableColumn::SIZE, GetBlockTableNameByDeviceId(queryParams.deviceId), BlockTableColumn::ALLOC_EVENT_ID,
        BlockTableColumn::ALLOC_EVENT_ID, BlockTableColumn::FREE_EVENT_ID, BlockTableColumn::FREE_EVENT_ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(
            LOG_TAG + "Failed to prepare query potential leak stats sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    int bindIdx = bindStartIndex;
    sqlite3_bind_int64(stmt, bindIdx++, queryParams.endEventIdx);
    sqlite3_bind_int64(stmt, bindIdx++, queryParams.endEventIdx);
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        stats.totalSize = sqlite3_column_double(stmt, col++);
        stats.maxSize = sqlite3_column_double(stmt, col++);
        stats.minSize = sqlite3_column_double(stmt, col++);
    }
    sqlite3_finalize(stmt);
    return true;
}

void MemSnapshotDatabase::QueryMemoryRecords(
    const MemSnapshotAllocationParams &queryParams, std::vector<MemoryRecord> &records) {
    std::string querySql = "SELECT {}, {}, {}, {} FROM {} WHERE {} >= 0 ORDER BY {} ASC";
    querySql = StringUtil::FormatString(querySql, TraceEntryTableColumn::ID, TraceEntryTableColumn::ALLOCATED,
        TraceEntryTableColumn::RESERVED, TraceEntryTableColumn::ACTIVE,
        GetTraceEntryTableNameByDeviceId(queryParams.deviceId), TraceEntryTableColumn::ID, TraceEntryTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepared query memory records sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        MemoryRecord record;
        record.id = sqlite3_column_int64(stmt, col++);
        record.allocated = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        record.reserved = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        record.active = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        records.push_back(record);
    }
    sqlite3_finalize(stmt);
}

void MemSnapshotDatabase::QueryMemoryAllocations(const std::string &deviceId, std::vector<AllocationRecord> &records) {
    std::string querySql = "SELECT {}, {}, {} FROM {} WHERE {} >= 0 ORDER BY {} ASC";
    querySql = StringUtil::FormatString(querySql, TraceEntryTableColumn::ID, TraceEntryTableColumn::ALLOCATED,
        TraceEntryTableColumn::RESERVED, GetTraceEntryTableNameByDeviceId(deviceId), TraceEntryTableColumn::ID,
        TraceEntryTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepared query memory records sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        int col = resultStartIndex;
        const int64_t timestamp = sqlite3_column_int64(stmt, col++);
        const uint64_t allocated = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        const uint64_t reserved = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, col++));
        records.emplace_back(timestamp, allocated, reserved);
    }
    sqlite3_finalize(stmt);
}

std::string MemSnapshotDatabase::GetMemoryAllocationCacheTableName(const std::string &deviceId) {
    return "allocation_cache." + memoryAllocationCacheTablePrefix + deviceId;
}

bool MemSnapshotDatabase::AttachAllocationCache(bool create) {
    const std::lock_guard<std::recursive_mutex> lock(mutex);
    if (allocationCacheAttached) {
        return true;
    }
    // 派生数据不写入源分窗，避免改变封存校验及 frame-tree 所依赖的文件指纹。
    const auto path = GetDbPath() + ".allocations";
    std::error_code pathError;
    if (fs::is_symlink(fs::symlink_status(path, pathError))) {
        return false;
    }
    if ((!create && !FileUtil::IsFilePathExist(path)) ||
        (FileUtil::IsFilePathExist(path) && !FileUtil::CheckPathSecurity(path, CHECK_FILE_READ))) {
        return false;
    }
    if (create && !FileUtil::IsFilePathExist(path)) {
        // 源连接以 READWRITE（不含 CREATE）打开，先用公共建库流程创建派生文件。
        Database cacheFile(mutex);
        if (!cacheFile.OpenDb(path, false)) {
            return false;
        }
    }
    // Database::OpenDb 已设置连接级 busy_timeout，附加库沿用同样的等待策略。
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, "ATTACH DATABASE ? AS allocation_cache", -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
#ifdef _WIN32
    const auto attachPath = FileUtil::ConvertToLongPath(path);
#else
    const auto &attachPath = path;
#endif
    sqlite3_bind_text(stmt, 1, attachPath.c_str(), -1, SQLITE_TRANSIENT);
    allocationCacheAttached = sqlite3_step(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
    return allocationCacheAttached;
}

bool MemSnapshotDatabase::QueryMemoryAllocationCache(const std::string &deviceId,
    std::vector<AllocationRecordDTO> &allocations, std::vector<ReservedRecordDTO> &reservedLine) {
    if (!AttachAllocationCache()) {
        return false;
    }
    const auto tableName = GetMemoryAllocationCacheTableName(deviceId);
    const auto querySql =
        StringUtil::FormatString("SELECT lineType, timestamp, size FROM {} ORDER BY lineType, timestamp", tableName);
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to query memory allocation cache, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        const int lineType = sqlite3_column_int(stmt, 0);
        const int64_t timestamp = sqlite3_column_int64(stmt, 1);
        const uint64_t size = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, 2));
        if (lineType == ALLOCATION_LINE_TYPE) {
            allocations.emplace_back(timestamp, size);
        } else if (lineType == RESERVED_LINE_TYPE) {
            reservedLine.emplace_back(timestamp, size);
        }
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::QueryMemoryAllocationOverviewCache(
    const std::string &deviceId, std::vector<AllocationRecordDTO> &allocations) {
    if (!AttachAllocationCache()) {
        return false;
    }
    const auto querySql =
        StringUtil::FormatString("SELECT timestamp, size FROM {} WHERE lineType = ? ORDER BY timestamp",
            GetMemoryAllocationCacheTableName(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        Server::ServerLog::Error(
            LOG_TAG + "Failed to query memory allocation overview cache, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    sqlite3_bind_int(stmt, 1, ALLOCATION_LINE_TYPE);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        allocations.emplace_back(
            sqlite3_column_int64(stmt, 0), NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, 1)));
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::QueryMemoryAllocationLineCache(
    const std::string &deviceId, std::vector<ReservedRecordDTO> &reservedLine) {
    if (!AttachAllocationCache()) {
        return false;
    }
    const auto querySql =
        StringUtil::FormatString("SELECT timestamp, size FROM {} WHERE lineType = ? ORDER BY timestamp",
            GetMemoryAllocationCacheTableName(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to query memory allocation line cache, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    sqlite3_bind_int(stmt, 1, RESERVED_LINE_TYPE);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        reservedLine.emplace_back(
            sqlite3_column_int64(stmt, 0), NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, 1)));
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::QueryMemoryAllocationCacheMaxSize(const std::string &deviceId, uint64_t &maxSize) {
    if (!AttachAllocationCache()) {
        return false;
    }
    const auto querySql =
        StringUtil::FormatString("SELECT MAX(size) FROM {}", GetMemoryAllocationCacheTableName(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        Server::ServerLog::Error(
            LOG_TAG + "Failed to query memory allocation cache max size, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        maxSize = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, 0));
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::HasCompleteMemoryAllocationCache(const std::string &deviceId) {
    const std::lock_guard<std::recursive_mutex> lock(mutex);
    if (!AttachAllocationCache()) {
        return false;
    }
    const auto sql = StringUtil::FormatString("SELECT EXISTS(SELECT 1 FROM {} WHERE lineType=0 LIMIT 1),"
                                              "EXISTS(SELECT 1 FROM {} WHERE lineType=1 LIMIT 1)",
        GetMemoryAllocationCacheTableName(deviceId), GetMemoryAllocationCacheTableName(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        sqlite3_finalize(stmt);
        return false;
    }
    const bool complete =
        sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 0) != 0 && sqlite3_column_int(stmt, 1) != 0;
    sqlite3_finalize(stmt);
    return complete;
}

bool MemSnapshotDatabase::HasMemoryAllocationCache(const std::string &dbPath, const std::string &deviceId) {
    std::recursive_mutex sqlMutex;
    MemSnapshotDatabase database(sqlMutex);
    if (!database.OpenDb(dbPath, false)) {
        return false;
    }
    return database.HasCompleteMemoryAllocationCache(deviceId);
}

bool MemSnapshotDatabase::BuildMemoryAllocationCache(const std::string &dbPath, const std::string &deviceId) {
    // 同一源库（含路径别名）串行建表，不阻塞其它分窗；弱引用随构建结束回收锁。
    auto lockPath = FileUtil::GetRealPath(dbPath);
    if (lockPath.empty()) {
        return false;
    }
#ifdef _WIN32
    lockPath = FileUtil::ConvertToLongPath(lockPath);
#endif
    const auto buildMutex = GetAllocationCacheBuildMutex(lockPath);
    const std::lock_guard<std::mutex> buildLock(*buildMutex);
    std::recursive_mutex sqlMutex;
    MemSnapshotDatabase database(sqlMutex);
    if (!database.OpenDb(dbPath, false)) {
        return false;
    }
    const auto tableName = GetMemoryAllocationCacheTableName(deviceId);
    if (database.HasCompleteMemoryAllocationCache(deviceId)) {
        return true;
    }
    if (!database.AttachAllocationCache(true)) {
        return false;
    }

    std::vector<AllocationRecord> records;
    database.QueryMemoryAllocations(deviceId, records);
    if (records.empty()) {
        Server::ServerLog::Error(LOG_TAG + "Cannot build memory allocation cache from empty records.");
        return false;
    }
    const auto allocations = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);
    const auto reservedLine = MemSnapshotAllocationDataProcessor::CompressReservedLine(records);
    if (allocations.empty() || reservedLine.empty()) {
        Server::ServerLog::Error(
            LOG_TAG + "Cannot build memory allocation cache without allocation and reserved lines.");
        return false;
    }
    if (!database.StartTransaction()) {
        return false;
    }
    if (!database.ExecSql(StringUtil::FormatString("DROP TABLE IF EXISTS {}", tableName))) {
        database.RollbackTransaction();
        return false;
    }
    const auto createSql = StringUtil::FormatString(
        "CREATE TABLE {} (lineType INTEGER NOT NULL, timestamp INTEGER NOT NULL, size INTEGER NOT NULL, "
        "PRIMARY KEY (lineType, timestamp)) WITHOUT ROWID",
        tableName);
    if (!database.ExecSql(createSql)) {
        database.RollbackTransaction();
        return false;
    }
    const auto insertSql =
        StringUtil::FormatString("INSERT INTO {} (lineType, timestamp, size) VALUES (?, ?, ?)", tableName);
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(database.db, insertSql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        Server::ServerLog::Error(
            LOG_TAG + "Failed to prepare memory allocation cache insert, error: ", sqlite3_errmsg(database.db));
        sqlite3_finalize(stmt);
        database.RollbackTransaction();
        return false;
    }
    const auto insertRecord = [&database, stmt](const int lineType, const int64_t timestamp, const uint64_t size) {
        sqlite3_reset(stmt);
        sqlite3_clear_bindings(stmt);
        sqlite3_bind_int(stmt, 1, lineType);
        sqlite3_bind_int64(stmt, 2, timestamp);
        sqlite3_bind_int64(stmt, 3, static_cast<int64_t>(size));
        if (sqlite3_step(stmt) != SQLITE_DONE) {
            Server::ServerLog::Error(
                LOG_TAG + "Failed to insert memory allocation cache, error: ", sqlite3_errmsg(database.db));
            return false;
        }
        return true;
    };
    bool success = true;
    for (const auto &record : allocations) {
        success = insertRecord(ALLOCATION_LINE_TYPE, record.timestamp, record.totalSize);
        if (!success) {
            break;
        }
    }
    if (success) {
        for (const auto &record : reservedLine) {
            success = insertRecord(RESERVED_LINE_TYPE, record.timestamp, record.reservedSize);
            if (!success) {
                break;
            }
        }
    }
    sqlite3_finalize(stmt);
    if (!success) {
        database.RollbackTransaction();
        return false;
    }
    return database.EndTransaction();
}

int64_t MemSnapshotDatabase::QueryTraceEntriesTable(
    const MemSnapshotEventParams &queryParams, std::vector<TraceEntryTableItemDTO> &entries) {
    const int64_t count = QueryTraceEntriesTableCount(queryParams);
    if (count <= 0) {
        return count;
    }
    const std::string queryColumns = GetSelectTraceEntriesTableFullColumns();
    sqlite3_stmt *stmt = BuildQueryTraceEntriesTableByQueryParamsAndBindParam(queryColumns, queryParams);
    if (stmt == nullptr) {
        Server::ServerLog::Error(LOG_TAG + "Failed to query trace entries table: failed to prepare sql.");
        return -1;
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        entries.push_back(QueryTraceEntryTableItemByStep(stmt));
    }
    sqlite3_finalize(stmt);
    return count;
}

int64_t MemSnapshotDatabase::QueryTraceEntriesTableCount(const MemSnapshotEventParams &queryParams) {
    int64_t count = 0;
    std::string queryColumns = "COUNT(*)";
    sqlite3_stmt *stmt = BuildQueryTraceEntriesTableByQueryParamsAndBindParam(queryColumns, queryParams, false);
    if (stmt == nullptr) {
        Server::ServerLog::Error(LOG_TAG + "Failed to query trace entries table: failed to prepare sql.");
        return -1;
    }
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        count = sqlite3_column_int64(stmt, resultStartIndex);
    }
    sqlite3_finalize(stmt);
    return count;
}

std::string MemSnapshotDatabase::GetSelectTraceEntriesTableFullColumns() {
    std::string columns;
    for (auto &columnObj : TraceEntryTableColumn::FIELD_FULL_COLUMNS) {
        if (!columns.empty()) {
            columns.append(", ");
        }
        auto col = std::string(columnObj.key);
        if (CALCULATED_COLUMN_MAP.find(columnObj.key) != CALCULATED_COLUMN_MAP.end()) {
            col = StringUtil::FormatString(CALCULATED_COLUMN_MAP[col], col);
        }
        columns.append(col);
    }
    return columns;
}

std::string MemSnapshotDatabase::BuildQueryTraceEntriesTableConditionSqlByParams(
    MemSnapshotEventParams &queryParams, bool &eventIdxRangeCondition, bool &filtersCondition, bool &needsCallstack) {
    std::string conditionSql = StringUtil::FormatString(" WHERE  {} >= 0 ", TraceEntryTableColumn::ID);
    // 构造事件索引范围参数
    if (queryParams.endEventIdx >= queryParams.startEventIdx && queryParams.endEventIdx > 0) {
        eventIdxRangeCondition = true;
        conditionSql.append(StringUtil::FormatString(" AND ({} BETWEEN ? AND ?) ", TraceEntryTableColumn::ID));
    }
    // 构造过滤参数
    if (!queryParams.filters.empty() || !queryParams.rangeFilters.empty()) {
        filtersCondition = true;
        // 涉及到使用dictionary表进行映射，使用prefix即可
        conditionSql.append(BuildMemSnapshotFiltersParamSql(queryParams, traceEntryTablePrefix));
        // 此处可能会修改`params.rangeFilters`中的计算值范围过滤列，将其替换为计算列
        conditionSql.append(BuildMemSnapshotRangeFiltersParamSql(queryParams));
    }
    // 依赖由实际生成的条件决定，避免 COUNT 快路径与过滤构造分别维护字段白名单。
    needsCallstack = conditionSql.find(TraceEntryTableColumn::CALLSTACK) != std::string::npos;
    return conditionSql;
}

sqlite3_stmt *MemSnapshotDatabase::BuildQueryTraceEntriesTableByQueryParamsAndBindParam(
    const std::string &selectColumns, const MemSnapshotEventParams &queryParams, const bool withPagination) {
    bool eventIdxRangeCondition = false;
    bool filtersCondition = false;
    bool needsCallstack = false;
    auto paramsCopy = queryParams;
    std::string conditionSql = BuildQueryTraceEntriesTableConditionSqlByParams(
        paramsCopy, eventIdxRangeCondition, filtersCondition, needsCallstack);
    auto tableName = GetTraceEntryTableNameByDeviceId(queryParams.deviceId);
    if (!withPagination && selectColumns == "COUNT(*)" && !needsCallstack) {
        // 计数只依赖基础字段时绕开兼容视图，避免逐行访问调用栈字典。
        tableName = "main." + tableName;
    }
    std::string sql = StringUtil::FormatString("select {} from {} {} ", selectColumns, tableName, conditionSql);
    // 构造排序参数
    if (withPagination && !paramsCopy.orderBy.empty()) {
        sql.append(Database::BuildQueryOrderSql(paramsCopy.orderBy, paramsCopy.desc));
    }
    if (withPagination) {
        sql.append(" LIMIT ? OFFSET ? ");
    }
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepare query trace entries: failed to prepare sql.");
        return nullptr;
    }
    int bindIdx = bindStartIndex;
    // 绑定事件索引范围参数
    if (eventIdxRangeCondition) {
        sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.startEventIdx);
        sqlite3_bind_int64(stmt, bindIdx++, paramsCopy.endEventIdx);
    }
    // 绑定filters参数
    if (filtersCondition) {
        Database::CommonBindFiltersParams(paramsCopy.filters, stmt, bindIdx);
        Database::CommonBindRangeFiltersParams(paramsCopy.rangeFilters, stmt, bindIdx);
    }
    if (withPagination) {
        // 绑定分页参数
        Database::CommonBindPaginationParams(paramsCopy.pageSize, paramsCopy.currentPage, stmt, bindIdx);
    }
    return stmt;
}

std::optional<TraceEntry> MemSnapshotDatabase::QueryTraceEntryById(const int64_t eventId, const std::string &deviceId) {
    std::string querySql = "SELECT * FROM {} WHERE {} = ?;";
    querySql =
        StringUtil::FormatString(querySql, GetTraceEntryTableNameByDeviceId(deviceId), TraceEntryTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed prepared query trace entry sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return std::nullopt;
    }
    sqlite3_bind_int64(stmt, bindStartIndex, eventId);
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        TraceEntry entry = QueryTraceEntryByStep(stmt);
        sqlite3_finalize(stmt);
        return std::make_optional(entry);
    }
    sqlite3_finalize(stmt);
    return std::nullopt;
}

std::optional<TraceEntry> MemSnapshotDatabase::QueryAllocatedPeak(
    int64_t startEventId, int64_t endEventId, const std::string &deviceId) {
    const auto sql = StringUtil::FormatString("SELECT id, allocated FROM {} WHERE id BETWEEN ? AND ? "
                                              "ORDER BY allocated DESC, id ASC LIMIT 1",
        GetTraceEntryTableNameByDeviceId(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        sqlite3_finalize(stmt);
        return std::nullopt;
    }
    sqlite3_bind_int64(stmt, bindStartIndex, startEventId);
    sqlite3_bind_int64(stmt, bindStartIndex + 1, endEventId);
    std::optional<TraceEntry> result;
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        result.emplace();
        result->id = sqlite3_column_int64(stmt, resultStartIndex);
        result->allocated = NumberUtil::Int64ToUint64(sqlite3_column_int64(stmt, resultStartIndex + 1));
    }
    sqlite3_finalize(stmt);
    return result;
}

bool MemSnapshotDatabase::QueryAllocationStacks(
    const std::string &deviceId, const std::vector<int64_t> &ids, std::map<int64_t, std::string> &stacks) {
    constexpr size_t BATCH_SIZE = 512;
    const auto table = GetTraceEntryTableNameByDeviceId(deviceId);
    const int action = GetKeyInTableDictionaryMap(
        traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), TRACE_ENTRY_ACTION_ALLOC);
    for (size_t start = 0; start < ids.size(); start += BATCH_SIZE) {
        const size_t end = std::min(start + BATCH_SIZE, ids.size());
        std::string placeholders = "?";
        for (size_t index = start + 1; index < end; ++index) {
            placeholders += ",?";
        }
        const auto sql =
            StringUtil::FormatString("SELECT id, callstack FROM {} WHERE action=? AND id IN ({})", table, placeholders);
        sqlite3_stmt *stmt = nullptr;
        if (sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
            sqlite3_finalize(stmt);
            return false;
        }
        int bindIndex = bindStartIndex;
        sqlite3_bind_int(stmt, bindIndex++, action);
        for (size_t index = start; index < end; ++index) {
            sqlite3_bind_int64(stmt, bindIndex++, ids[index]);
        }
        int status;
        while ((status = sqlite3_step(stmt)) == SQLITE_ROW) {
            const auto *stack = sqlite3_column_text(stmt, resultStartIndex + 1);
            if (stack != nullptr && *stack != '\0') {
                stacks.emplace(sqlite3_column_int64(stmt, resultStartIndex), reinterpret_cast<const char *>(stack));
            }
        }
        sqlite3_finalize(stmt);
        if (status != SQLITE_DONE) {
            return false;
        }
    }
    return true;
}

bool MemSnapshotDatabase::QueryFreeRequestedEventsUntil(
    const std::string &deviceId, int64_t eventId, std::map<uint64_t, int64_t> &latestByAddress) {
    const auto sql = StringUtil::FormatString("SELECT address, MAX(id) FROM {} WHERE action=? AND id BETWEEN 0 AND ? "
                                              "GROUP BY address",
        GetTraceEntryTableNameByDeviceId(deviceId));
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
        sqlite3_finalize(stmt);
        return false;
    }
    const int action = GetKeyInTableDictionaryMap(
        traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), TRACE_ENTRY_ACTION_FREE_REQUESTED);
    sqlite3_bind_int(stmt, bindStartIndex, action);
    sqlite3_bind_int64(stmt, bindStartIndex + 1, eventId);
    int status;
    while ((status = sqlite3_step(stmt)) == SQLITE_ROW) {
        const auto address = static_cast<uint64_t>(sqlite3_column_int64(stmt, resultStartIndex));
        const int64_t id = sqlite3_column_int64(stmt, resultStartIndex + 1);
        auto [it, inserted] = latestByAddress.emplace(address, id);
        if (!inserted) {
            it->second = std::max(it->second, id);
        }
    }
    sqlite3_finalize(stmt);
    return status == SQLITE_DONE;
}

std::optional<TraceEntry> MemSnapshotDatabase::QueryFreeRequestedTraceEntryByBlock(
    const Block &block, const std::string &deviceId) {
    const bool hasUpperBound = block.freeEventId > block.allocEventId;
    const auto tableName = GetTraceEntryTableNameByDeviceId(deviceId);
    std::string querySql = hasUpperBound
        ? StringUtil::FormatString("SELECT * FROM {} WHERE {} > ? AND {} < ? AND {} = ? AND {} = ? "
                                   "ORDER BY {} ASC LIMIT 1;",
              tableName, TraceEntryTableColumn::ID, TraceEntryTableColumn::ID, TraceEntryTableColumn::ADDRESS,
              TraceEntryTableColumn::ACTION, TraceEntryTableColumn::ID)
        : StringUtil::FormatString("SELECT * FROM {} WHERE {} > ? AND {} = ? AND {} = ? ORDER BY {} ASC LIMIT 1;",
              tableName, TraceEntryTableColumn::ID, TraceEntryTableColumn::ADDRESS, TraceEntryTableColumn::ACTION,
              TraceEntryTableColumn::ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed prepared query trace entry sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return std::nullopt;
    }
    int bindIdx = bindStartIndex;
    sqlite3_bind_int64(stmt, bindIdx++, block.allocEventId);
    if (hasUpperBound) {
        sqlite3_bind_int64(stmt, bindIdx++, block.freeEventId);
    }
    sqlite3_bind_int64(stmt, bindIdx++, block.address);
    // 涉及到使用dictionary，则使用prefix
    int freeRequestedActionKey = GetKeyInTableDictionaryMap(
        traceEntryTablePrefix, std::string(TraceEntryTableColumn::ACTION), TRACE_ENTRY_ACTION_FREE_REQUESTED);
    if (freeRequestedActionKey < 0) {
        Server::ServerLog::Error(LOG_TAG + "Failed to get free requested action key.");
        sqlite3_finalize(stmt);
        return std::nullopt;
    }
    sqlite3_bind_int64(stmt, bindIdx++, freeRequestedActionKey);
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        TraceEntry entry = QueryTraceEntryByStep(stmt);
        sqlite3_finalize(stmt);
        return std::make_optional(entry);
    }
    sqlite3_finalize(stmt);
    return std::nullopt;
}

bool MemSnapshotDatabase::QuerySegmentEventsUntil(
    const int64_t eventId, const std::string &deviceId, std::vector<TraceEntry> &events) {
    std::string querySql = "SELECT * FROM {} WHERE {} <= ? AND {} BETWEEN 0 AND 3;";
    querySql = StringUtil::FormatString(
        querySql, GetTraceEntryTableNameByDeviceId(deviceId), TraceEntryTableColumn::ID, TraceEntryTableColumn::ACTION);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(LOG_TAG + "Failed to prepare query segment events sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    sqlite3_bind_int64(stmt, bindStartIndex, eventId);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        events.push_back(QueryTraceEntryByStep(stmt));
    }
    sqlite3_finalize(stmt);
    return true;
}

bool MemSnapshotDatabase::QueryActiveBlocksByEventId(
    const int64_t eventId, const std::string &deviceId, std::vector<Block> &blocks) {
    std::string querySql = "SELECT * FROM {} WHERE {} <= ? AND ({} > ? OR {} < 0);";
    querySql = StringUtil::FormatString(querySql, GetBlockTableNameByDeviceId(deviceId), BlockTableColumn::ID,
        BlockTableColumn::FREE_EVENT_ID, BlockTableColumn::FREE_EVENT_ID);
    sqlite3_stmt *stmt = nullptr;
    int result = sqlite3_prepare_v2(db, querySql.c_str(), -1, &stmt, nullptr);
    if (result != SQLITE_OK) {
        Server::ServerLog::Error(
            LOG_TAG + "Failed to prepare query blocks by event id sql, error: ", sqlite3_errmsg(db));
        sqlite3_finalize(stmt);
        return false;
    }
    int bindIdx = bindStartIndex;
    sqlite3_bind_int64(stmt, bindIdx++, eventId);
    sqlite3_bind_int64(stmt, bindIdx++, eventId);
    int status;
    while ((status = sqlite3_step(stmt)) == SQLITE_ROW) {
        blocks.push_back(QueryBlockByStep(stmt));
    }
    sqlite3_finalize(stmt);
    return status == SQLITE_DONE;
}

template bool MemSnapshotDatabase::QueryAllBlocks<Block>(std::vector<Block> &, const std::string &);
template bool MemSnapshotDatabase::QueryAllBlocks<BlockViewItemDTO>(
    std::vector<BlockViewItemDTO> &, const std::string &);
template int64_t MemSnapshotDatabase::QueryBlocksByPage<Block>(
    const PaginationParam &, const std::string &, std::vector<Block> &);
template int64_t MemSnapshotDatabase::QueryBlocksByPage<BlockViewItemDTO>(
    const PaginationParam &, const std::string &, std::vector<BlockViewItemDTO> &);
} // namespace Dic::Module::FullDb

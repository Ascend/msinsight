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

#include "ImportArtifactStore.h"

#include <iomanip>
#include <sstream>
#include <set>
#include <algorithm>
#include <cctype>
#include <filesystem>
#include "ConstantDefs.h"
#include "CommonDefs.h"
#include "FileUtil.h"
#include "LaneBlocks.h"
#include "TableDefs.h"
#include "StringUtil.h"
#include "DbSqlDefs.h"
#include "DbTraceDataBase.h"
#include "ImportSourceFingerprint.h"

namespace Dic::Module::Timeline {
namespace {
constexpr const char *MANIFEST = "INSIGHT_IMPORT_MANIFEST";
constexpr const char *HOST_METADATA = "INSIGHT_IMPORT_RESULT_HOST_METADATA";
// 元数据算法或格式变化时升级版本，缓存键还包含 SQL 和绑定参数。
constexpr int ARTIFACT_VERSION = 1;
constexpr int DEPTH_VERSION = 1;
constexpr const char *MODEL_TABLE = "INSIGHT_IMPORT_RESULT_TEXT_MODELS";
std::string ModelSignature(const std::string &fingerprint) {
    return "text-model-ids-v1:" + std::string(sqlite3_sourceid()) + ":" + fingerprint;
}

bool IsDepthInput(std::string table) {
    std::transform(table.begin(), table.end(), table.begin(), [](unsigned char c) { return std::tolower(c); });
    static const std::set<std::string> inputs = {"slice", "task", "cann_api", "pytorch_api", "mstx_events", "dpu_task"};
    return inputs.count(table) != 0;
}

std::string DepthSchema(Database &database) {
    auto stmt = database.CreatPreparedStatement("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name");
    auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    if (result == nullptr) {
        return {};
    }
    std::string schema = "depth-schema-v1:";
    while (result->Next()) {
        if (IsDepthInput(result->GetString(0))) {
            const auto sql = result->GetString(1);
            schema += std::to_string(sql.size()) + ":" + sql;
        }
    }
    return result->GetErrorCode() == SQLITE_DONE ? schema : std::string();
}

std::string QuoteIdentifier(const std::string &name) {
    std::string quoted = "\"";
    for (char c : name) {
        quoted += c == '"' ? "\"\"" : std::string(1, c);
    }
    return quoted + "\"";
}

int Scalar(Database &database, const std::string &sql) {
    auto stmt = database.CreatPreparedStatement(sql);
    auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    return result != nullptr && result->Next() ? result->GetInt32(0) : -1;
}

std::string Signature(const std::string &sql, const std::vector<std::string> &parameters) {
    std::string signature = std::to_string(ARTIFACT_VERSION) + ":" + sql;
    for (const auto &parameter : parameters) {
        signature += ":" + std::to_string(parameter.size()) + ":" + parameter;
    }
    return signature;
}

std::string LegacyResultTable(const std::string &signature) {
    uint64_t hash = 14695981039346656037ULL;
    for (unsigned char c : signature) {
        hash = (hash ^ c) * 1099511628211ULL;
    }
    std::ostringstream name;
    name << "insight_import_result_" << std::hex << hash;
    return name.str();
}

std::string ResultTable(const std::string &name, const std::vector<std::string> &parameters) {
    std::string table = "INSIGHT_IMPORT_RESULT_" + name;
    for (auto &c : table) {
        if (c >= 'a' && c <= 'z') {
            c = static_cast<char>(c - 'a' + 'A');
        } else if (!(c >= 'A' && c <= 'Z') && !(c >= '0' && c <= '9')) {
            c = '_';
        }
    }
    if (parameters.empty()) {
        return table;
    }
    // UNION 的各分支必须绑定同一设备。
    const auto &device = parameters.front();
    if (device.empty() || device.find_first_not_of("0123456789") != std::string::npos ||
        !std::all_of(parameters.begin(), parameters.end(), [&](const auto &value) { return value == device; })) {
        return {};
    }
    return table + "_DEVICE_" + device;
}

std::string HostKind(const std::string &key) {
    static const std::set<std::string> kinds = {"MSTX_EVENTS", "OSRT_API", "GC_RECORD", "PYTORCH_API", "CANN_API"};
    return kinds.count(key) ? key : "";
}

std::string EntrySignature(Database &database, const std::string &table) {
    auto stmt = database.CreatPreparedStatement("SELECT signature FROM INSIGHT_IMPORT_ENTRIES WHERE name=?");
    auto result = stmt ? stmt->ExecuteQuery(table) : nullptr;
    return result && result->Next() ? result->GetString(0) : "";
}

std::unique_ptr<SqlitePreparedStatement> PrepareBound(
    Database &database, const std::string &sql, const std::vector<std::string> &parameters) {
    auto stmt = database.CreatPreparedStatement(sql);
    if (stmt) {
        for (const auto &parameter : parameters) {
            stmt->BindParams(parameter);
        }
    }
    return stmt;
}

bool Materialize(Database &database, const std::string &table, const std::string &kind, const std::string &signature,
    const std::string &sql, const std::vector<std::string> &parameters) {
    // 仅替换缓存登记过的表，避免误删同名业务表。
    if (kind.empty() && database.CheckTableExist(table) &&
        (EntrySignature(database, table).empty() || !database.ExecSql("DROP TABLE " + QuoteIdentifier(table)))) {
        return false;
    }
    const auto legacy = LegacyResultTable(signature);
    const bool migrate = EntrySignature(database, legacy) == signature && database.CheckTableExist(legacy);
    const auto target = QuoteIdentifier(table);
    if (migrate) {
        auto remove = database.CreatPreparedStatement("DELETE FROM INSIGHT_IMPORT_ENTRIES WHERE name=?");
        if (!remove || !remove->Execute(legacy)) {
            return false;
        }
    }
    if (!kind.empty()) {
        // Host 查询共用表结构，分别校验签名并保留行序。
        if (!database.CheckTableExist(table)) {
            if (!database.ExecSql("CREATE TABLE " + target +
                    "(kind TEXT NOT NULL,name TEXT,globalTid INTEGER,type TEXT,maxDepth INTEGER NOT NULL)") ||
                !database.ExecSql("INSERT OR REPLACE INTO INSIGHT_IMPORT_ENTRIES "
                                  "VALUES('INSIGHT_IMPORT_RESULT_HOST_METADATA','host-metadata-v1')")) {
                return false;
            }
        } else if (EntrySignature(database, table) != "host-metadata-v1" ||
            !database.ExecSql("DELETE FROM " + target + " WHERE kind='" + kind + "'")) {
            return false;
        }
        const auto source =
            migrate ? "SELECT name,globalTid,type,maxDepth FROM " + QuoteIdentifier(legacy) + " ORDER BY rowid" : sql;
        return database.ExecSql("INSERT INTO " + target + " SELECT '" + kind + "',s.* FROM (" + source + ") s") &&
            (!migrate || database.ExecSql("DROP TABLE " + QuoteIdentifier(legacy)));
    }
    if (migrate) {
        return database.ExecSql("ALTER TABLE " + QuoteIdentifier(legacy) + " RENAME TO " + target);
    }
    auto build = PrepareBound(database, "CREATE TABLE " + target + " AS " + sql, parameters);
    return build && build->Execute();
}

bool RememberSchema(Database &database) {
    const int schema = Scalar(database, "PRAGMA schema_version");
    return schema >= 0 &&
        database.ExecSql("UPDATE INSIGHT_IMPORT_MANIFEST SET schema_version=" + std::to_string(schema) + " WHERE id=1");
}

// 按实际表结构生成触发器列清单，兼容可选字段。
bool ColumnsExcept(Database &database, const std::string &table, const char *excluded, std::string &columns) {
    auto stmt = database.CreatPreparedStatement("PRAGMA main.table_info(" + QuoteIdentifier(table) + ")");
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    if (!rows) {
        return false;
    }
    while (rows->Next()) {
        const auto name = rows->GetString(1);
        if (sqlite3_stricmp(name.c_str(), excluded) == 0) {
            continue;
        }
        if (!columns.empty()) {
            columns += ',';
        }
        columns += QuoteIdentifier(name);
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}

bool HasManifest(Database &database) {
    return database.CheckTableExist(MANIFEST) || database.CheckTableExist("insight_import_manifest");
}

bool IsChanged(Database &database) {
    if (!HasManifest(database)) {
        return true;
    }
    auto stmt = database.CreatPreparedStatement(
        "SELECT dirty, schema_version, depth_version FROM INSIGHT_IMPORT_MANIFEST WHERE id=1");
    auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    if (result == nullptr || !result->Next()) {
        return true;
    }
    const int dirty = result->GetInt32(0);
    const int schema = result->GetInt32(1);
    const int depthVersion = result->GetInt32(2);
    result.reset();
    stmt.reset();
    return dirty != 0 || schema != Scalar(database, "PRAGMA schema_version") || depthVersion != DEPTH_VERSION;
}

bool IsDepthChanged(Database &database) {
    if (!HasManifest(database)) {
        return false;
    }
    auto stmt = database.CreatPreparedStatement(
        "SELECT depth_dirty,depth_version,depth_schema FROM INSIGHT_IMPORT_MANIFEST WHERE id=1");
    auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    return result == nullptr || !result->Next() || result->GetInt32(0) != 0 || result->GetInt32(1) != DEPTH_VERSION ||
        result->GetString(2) != DepthSchema(database);
}

// 缓存字段或算法变更时升级版本，不依赖编译时间。
constexpr int CACHE_VERSION = 1;
constexpr int CACHE_APPLICATION = 0x4D534943; // MSIC
constexpr const char *CACHE_SCHEMA = "insight_cache";

sqlite3 *SourceHandle(Database &database) {
    auto probe = database.CreatPreparedStatement("SELECT 1");
    return probe ? sqlite3_db_handle(probe->stmt) : nullptr;
}

std::string SourceStamp(Database &database, bool includeWal = true) {
    auto *handle = SourceHandle(database);
    const auto *file = handle ? sqlite3_db_filename(handle, "main") : nullptr;
    if (!file || !*file) {
        return {};
    }
    const auto source = std::filesystem::u8path(file);
    std::error_code error;
    const auto size = std::filesystem::file_size(source, error);
    if (error || size < 100) {
        return {};
    }
    const auto modified = std::filesystem::last_write_time(source, error);
    if (error) {
        return {};
    }
    // 复用 SQLite 文件句柄，避免关闭额外句柄时释放 POSIX 文件锁。
    sqlite3_file *mainFile = nullptr;
    unsigned char header[100];
    if (sqlite3_file_control(handle, "main", SQLITE_FCNTL_FILE_POINTER, &mainFile) != SQLITE_OK || !mainFile ||
        mainFile->pMethods->xRead(mainFile, header, sizeof(header), 0) != SQLITE_OK) {
        return {};
    }
    std::ostringstream stamp;
    stamp << file << ':' << size << ':' << static_cast<int64_t>(modified.time_since_epoch().count()) << ':';
    for (auto byte : header) {
        stamp << std::hex << std::setw(2) << std::setfill('0') << static_cast<int>(byte);
    }
    const std::string wal = std::string(file) + "-wal";
    const auto walPath = std::filesystem::u8path(wal);
    if (includeWal && std::filesystem::exists(walPath, error) && std::filesystem::file_size(walPath, error) > 0) {
        const auto fingerprint = ComputeImportSourceFingerprint({wal});
        if (fingerprint.empty()) {
            return {};
        }
        // WAL 复用时，其他连接写入的解析版本可能不在采样范围内。
        const int version = Scalar(database, "PRAGMA main.user_version");
        if (version < 0) {
            return {};
        }
        stamp << ':' << fingerprint << ':' << version;
    }
    return error ? std::string() : stamp.str();
}

bool AttachSidecar(Database &database, bool create) {
    auto *handle = SourceHandle(database);
    const char *file = handle ? sqlite3_db_filename(handle, "main") : nullptr;
    if (!file || !*file || !sqlite3_get_autocommit(handle) || sqlite3_txn_state(handle, "main") == SQLITE_TXN_WRITE ||
        sqlite3_db_readonly(handle, "main") != 0) {
        return false;
    }
    if (sqlite3_db_filename(handle, CACHE_SCHEMA)) {
        return Scalar(database, "PRAGMA insight_cache.application_id") == CACHE_APPLICATION;
    }
    std::string path(file);
    const auto lower = StringUtil::ToLower(path);
    if (!StringUtil::EndWith(lower, ".db") || StringUtil::EndWith(lower, DbSidecar::SUFFIX)) {
        return false;
    }
    path.replace(path.size() - 3, 3, DbSidecar::SUFFIX);
    const auto native = std::filesystem::u8path(path);
    std::error_code ec;
    const bool exists = std::filesystem::exists(native, ec);
    if (ec || (!exists && !create) || (exists && FileUtil::IsSoftLink(path)) ||
        (exists && (!FileUtil::IsRegularFile(path) || std::filesystem::hard_link_count(native, ec) != 1 || ec))) {
        return false;
    }
    // 挂载前校验，防止损坏或同名的非缓存文件参与源库事务。
    sqlite3 *raw = nullptr;
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW | (create ? SQLITE_OPEN_CREATE : 0);
    const int rc = sqlite3_open_v2(path.c_str(), &raw, flags, nullptr);
    std::unique_ptr<sqlite3, decltype(&sqlite3_close_v2)> owner(raw, sqlite3_close_v2);
    if (rc != SQLITE_OK || sqlite3_db_readonly(raw, "main") != 0) {
        return false;
    }
    if (!exists) {
        const auto init = "BEGIN IMMEDIATE; CREATE TABLE CACHE_SOURCE(id INTEGER PRIMARY KEY CHECK(id=1),"
                          "version INTEGER NOT NULL,fingerprint TEXT NOT NULL); PRAGMA application_id=" +
            std::to_string(CACHE_APPLICATION) + "; COMMIT";
        if (sqlite3_exec(raw, init.c_str(), nullptr, nullptr, nullptr) != SQLITE_OK) {
            return false;
        }
    }
    SqlitePreparedStatement check(raw);
    if (!check.Prepare("PRAGMA application_id") || sqlite3_step(check.stmt) != SQLITE_ROW ||
        sqlite3_column_int(check.stmt, 0) != CACHE_APPLICATION || !check.Prepare("PRAGMA quick_check(1)") ||
        sqlite3_step(check.stmt) != SQLITE_ROW || sqlite3_column_type(check.stmt, 0) != SQLITE_TEXT ||
        std::string(reinterpret_cast<const char *>(sqlite3_column_text(check.stmt, 0))) != "ok" ||
        !check.Prepare("SELECT 1 FROM sqlite_schema WHERE type!='table' OR "
                       "(name!='CACHE_SOURCE' AND name NOT GLOB 'INSIGHT_IMPORT_RESULT_*') LIMIT 1") ||
        sqlite3_step(check.stmt) != SQLITE_DONE) {
        return false;
    }
    auto attach = database.CreatPreparedStatement("ATTACH DATABASE ? AS insight_cache");
    if (!attach || !attach->Execute(path)) {
        return false;
    }
    attach.reset();
    if (Scalar(database, "PRAGMA insight_cache.application_id") != CACHE_APPLICATION ||
        sqlite3_db_readonly(handle, CACHE_SCHEMA) != 0 || !database.ExecSql("PRAGMA insight_cache.synchronous=FULL")) {
        database.ExecSql("DETACH DATABASE insight_cache");
        return false;
    }
    return true;
}

// Windows 可能延迟更新 WAL 时间戳。pager 计数还可识别本连接的提交。
struct SourceGeneration {
    std::string stamp;
    unsigned int pager = 0;
};

bool CheckGeneration(Database &database, const std::string &stamp, bool published) {
    auto *db = SourceHandle(database);
    unsigned int pager = 0;
    if (!db || sqlite3_file_control(db, "main", SQLITE_FCNTL_DATA_VERSION, &pager) != SQLITE_OK) {
        return false;
    }
    auto *state = static_cast<SourceGeneration *>(sqlite3_get_clientdata(db, CACHE_SCHEMA));
    if (!state) {
        state = new SourceGeneration;
        if (sqlite3_set_clientdata(db, CACHE_SCHEMA, state,
                [](void *value) { delete static_cast<SourceGeneration *>(value); }) != SQLITE_OK) {
            return false;
        }
    }
    if (!published && state->stamp == stamp && state->pager != pager) {
        return false;
    }
    state->stamp = stamp;
    state->pager = pager;
    return true;
}

bool SameSource(Database &database, const std::string &stamp) {
    if (stamp.empty()) {
        return false;
    }
    auto stmt = database.CreatPreparedStatement(
        "SELECT 1 FROM insight_cache.CACHE_SOURCE WHERE id=1 AND version=? AND fingerprint=?");
    auto row = stmt ? stmt->ExecuteQuery(CACHE_VERSION, stamp) : nullptr;
    return row && row->Next() && CheckGeneration(database, stamp, false);
}

bool ResetSidecar(Database &database, const std::string &stamp) {
    auto stmt = database.CreatPreparedStatement(
        "SELECT name FROM insight_cache.sqlite_schema WHERE type='table' AND name GLOB 'INSIGHT_IMPORT_RESULT_*'");
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    if (!rows) {
        return false;
    }
    std::vector<std::string> tables;
    while (rows->Next()) {
        tables.emplace_back(rows->GetString(0));
    }
    if (rows->GetErrorCode() != SQLITE_DONE) {
        return false;
    }
    rows.reset();
    stmt.reset();
    for (const auto &table : tables) {
        if (!database.ExecSql("DROP TABLE insight_cache." + QuoteIdentifier(table))) {
            return false;
        }
    }
    auto update = database.CreatPreparedStatement("INSERT OR REPLACE INTO insight_cache.CACHE_SOURCE VALUES(1,?,?)");
    return update && update->Execute(CACHE_VERSION, stamp);
}
}

bool DbSidecar::Applies(Database &database) {
    return dynamic_cast<FullDb::DbTraceDataBase *>(&database) != nullptr && database.GetDbPath() != ":memory:";
}

std::string DbSidecar::Prefix(Database &database) { return Applies(database) ? "insight_cache." : ""; }

bool DbSidecar::HasTable(Database &database, const std::string &table) {
    auto stmt =
        database.CreatPreparedStatement("SELECT 1 FROM insight_cache.sqlite_schema WHERE type='table' AND name=?");
    auto rows = stmt ? stmt->ExecuteQuery(table) : nullptr;
    return rows && rows->Next();
}

bool DbSidecar::Current(Database &database) {
    return AttachSidecar(database, false) && SameSource(database, SourceStamp(database));
}

// 派生数据写入期间若其他连接提交了变更，不更新缓存指纹。
static void AdvanceStamp(Database &database, const std::string &before, int generation, bool includeWal) {
    const auto after = SourceStamp(database, includeWal);
    if (after.empty() || generation < 0 || generation != Scalar(database, "PRAGMA main.data_version")) {
        return;
    }
    auto update = database.CreatPreparedStatement(
        "UPDATE insight_cache.CACHE_SOURCE SET fingerprint=? WHERE id=1 AND version=? AND fingerprint=?");
    if (update && update->Execute(after, CACHE_VERSION, before)) {
        CheckGeneration(database, after, true);
    }
}

bool DbSidecar::DerivedWrite(Database &database, const std::function<bool()> &work) {
    if (!Applies(database) || !AttachSidecar(database, false)) {
        return work();
    }
    const int generation = Scalar(database, "PRAGMA main.data_version");
    const auto before = SourceStamp(database);
    const bool current = SameSource(database, before);
    const bool ok = work();
    if (ok && current) {
        AdvanceStamp(database, before, generation, true);
    }
    return ok;
}

void DbSidecar::BeforeClose(Database &database) {
    if (!database.IsOpen() || !Applies(database)) {
        return;
    }
    auto *db = SourceHandle(database);
    if (!db || !sqlite3_db_filename(db, CACHE_SCHEMA) || !sqlite3_get_autocommit(db)) {
        return;
    }
    const int generation = Scalar(database, "PRAGMA main.data_version");
    const auto before = SourceStamp(database);
    if (before.find(":trace-source-v1:") == std::string::npos || !SameSource(database, before)) {
        return;
    }
    // 最后一个连接关闭时 WAL 可能被删除，仅在全部回写后改用主库指纹。
    int frames = 0;
    int copied = 0;
    if (sqlite3_wal_checkpoint_v2(db, "main", SQLITE_CHECKPOINT_PASSIVE, &frames, &copied) == SQLITE_OK &&
        frames >= 0 && frames == copied) {
        AdvanceStamp(database, before, generation, false);
    }
}

bool DbSidecar::Publish(Database &database, const std::function<bool()> &write) {
    if (!AttachSidecar(database, true)) {
        return false;
    }
    auto *handle = SourceHandle(database);
    if (!handle || !sqlite3_get_autocommit(handle) || !database.ExecSql("BEGIN")) {
        return false;
    }
    try {
        const auto stamp = SourceStamp(database);
        if (!stamp.empty() && (SameSource(database, stamp) || ResetSidecar(database, stamp)) && write() &&
            stamp == SourceStamp(database) && database.EndTransaction()) {
            CheckGeneration(database, stamp, true);
            return true;
        }
    } catch (...) {
        database.RollbackTransaction();
        throw;
    }
    database.RollbackTransaction();
    return false;
}

std::unique_ptr<SqlitePreparedStatement> DbSidecar::Prepare(
    Database &database, const std::string &table, const std::string &sql, const std::vector<std::string> &parameters) {
    std::unique_ptr<SqlitePreparedStatement> result;
    database.RunExclusive([&]() {
        if (!database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS)) {
            return false;
        }
        const auto target = "insight_cache." + QuoteIdentifier(table);
        const auto build = [&]() {
            if (HasTable(database, table)) {
                return true;
            }
            auto stmt = PrepareBound(database, "CREATE TABLE " + target + " AS " + sql, parameters);
            return stmt && stmt->Execute();
        };
        const bool hit = Current(database) && HasTable(database, table);
        if (!hit && (!database.CreatPreparedStatement(sql) || !Publish(database, build))) {
            return false;
        }
        result = database.CreatPreparedStatement("SELECT * FROM " + target + " ORDER BY rowid");
        return result != nullptr;
    });
    return result;
}

bool ImportArtifactStore::InvalidateDepthIfChanged(Database &database) {
    if (DbSidecar::Applies(database)) {
        // 缓存不可用时仍以源库的深度状态为准。
        if (!database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS) || !AttachSidecar(database, false)) {
            return true;
        }
        const auto stamp = SourceStamp(database);
        if (!stamp.empty() && !SameSource(database, stamp) &&
            Scalar(database, "SELECT EXISTS(SELECT 1 FROM insight_cache.CACHE_SOURCE WHERE id=1)") == 1) {
            return database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
        }
        return true;
    }
    return database.RunExclusive([&]() {
        return !IsDepthChanged(database) || database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
    });
}

bool ImportArtifactStore::IsCurrent(Database &database) {
    if (DbSidecar::Applies(database)) {
        return database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS) && DbSidecar::Current(database);
    }
    return !IsChanged(database) && !IsDepthChanged(database) &&
        database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS);
}

static bool IsMonitorFile(Database &database) {
    static const std::regex monitor(npumonitorDBReg);
    return std::regex_match(FileUtil::GetFileName(database.GetDbPath()), monitor);
}

bool ImportArtifactStore::CanReuseMonitorImport(Database &database) {
    // 仅编译时间变化时可复用已完成的监控数据。
    return IsMonitorFile(database) && IsCurrent(database) && LaneBlocks::Available(database) &&
        database.CheckValueFromStatusInfoTable(LaneBlocks::status, FINISH_STATUS) &&
        database.CheckValueFromStatusInfoTable(GRAPH_CONNECTION_CATEGORY, FINISH_STATUS) &&
        database.CheckValueFromStatusInfoTable(OVERLAP_ANALYSIS_SOURCE, OVERLAP_ANALYSIS_SOURCE_LOCAL) &&
        std::all_of(DB_STATUS_LIST.begin(), DB_STATUS_LIST.end(),
            [&](const auto &unit) { return database.CheckValueFromStatusInfoTable(unit, FINISH_STATUS); }) &&
        database.CheckTableExist(TABLE_CONNECTION_CATS) && database.CheckTableExist(TABLE_OVERLAP_ANALYSIS) &&
        database.CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "waitNs") &&
        database.CheckColumnExist(TABLE_COMMUNICATION_OP, "waitNs");
}

void ImportArtifactStore::EnsureMonitorTaskIndex(Database &database) {
    if (DbSidecar::Applies(database) || !IsMonitorFile(database)) {
        return;
    }
    database.RunExclusive([&]() {
        // 优先复用以 globalTaskId 开头的现有索引。
        if (Scalar(database,
                "SELECT EXISTS(SELECT 1 FROM pragma_index_list('COMPUTE_TASK_INFO') i "
                "JOIN pragma_index_info(i.name) c WHERE i.partial=0 AND c.seqno=0 "
                "AND c.name='globalTaskId' COLLATE NOCASE)") != 0 ||
            Scalar(database, "SELECT EXISTS(SELECT 1 FROM COMPUTE_TASK_INFO WHERE rowid >= 65536)") != 1 ||
            !database.ExecSql("SAVEPOINT monitor_index")) {
            return false;
        }
        if (IsCurrent(database) &&
            database.ExecSql("CREATE INDEX MSI_COMPUTE_GLOBAL_TASK_ID ON COMPUTE_TASK_INFO(globalTaskId)") &&
            RememberSchema(database) && database.ExecSql("RELEASE monitor_index")) {
            return true;
        }
        database.ExecSql("ROLLBACK TO monitor_index");
        database.ExecSql("RELEASE monitor_index");
        return false;
    });
}

bool ImportArtifactStore::CreateConnectionCategories(Database &database) {
    return database.RunExclusive([&]() {
        const auto sql = DbSqlDefs::GetConnectionCatSql();
        if (DbSidecar::Applies(database) || database.CheckTableExist(TABLE_CONNECTION_CATS) || !HasManifest(database)) {
            return database.ExecSql(sql);
        }
        // 连接分类只增加派生表，不能覆盖先前的结构变更或清除脏标记。
        if (!database.ExecSql("SAVEPOINT import_connection_categories")) {
            return false;
        }
        const bool clean = !IsChanged(database);
        if (database.ExecSql(sql) && (!clean || RememberSchema(database)) &&
            database.ExecSql("RELEASE import_connection_categories")) {
            return true;
        }
        database.ExecSql("ROLLBACK TO import_connection_categories");
        database.ExecSql("RELEASE import_connection_categories");
        return false;
    });
}

bool ImportArtifactStore::PublishHostLanes(Database &database, const std::vector<HostLane> &lanes) {
    const auto table = DbSidecar::Prefix(database) + "INSIGHT_IMPORT_RESULT_HOST_LANES";
    if (!database.ExecSql("CREATE TABLE " + table +
            "(kind INTEGER,globalTid INTEGER,"
            "type INTEGER,maxDepth INTEGER,PRIMARY KEY(kind,globalTid,type)) WITHOUT ROWID")) {
        return false;
    }
    auto insert = database.CreatPreparedStatement("INSERT INTO " + table + " VALUES(?,?,?,?)");
    if (!insert) {
        return false;
    }
    for (const auto &lane : lanes) {
        insert->Reset();
        if (!insert->Execute(lane.kind, lane.tid, lane.type, lane.maxDepth)) {
            return false;
        }
    }
    if (DbSidecar::Applies(database)) {
        return true;
    }
    return database.ExecSql("INSERT INTO INSIGHT_IMPORT_ENTRIES(name,signature) "
                            "VALUES('INSIGHT_IMPORT_RESULT_HOST_LANES','host-lanes-v1')") &&
        RememberSchema(database);
}

bool ImportArtifactStore::HasHostLanes(Database &database) {
    if (DbSidecar::Applies(database)) {
        return IsCurrent(database) && DbSidecar::HasTable(database, "INSIGHT_IMPORT_RESULT_HOST_LANES");
    }
    if (!IsCurrent(database) || !database.CheckTableExist("INSIGHT_IMPORT_RESULT_HOST_LANES")) {
        return false;
    }
    return EntrySignature(database, "INSIGHT_IMPORT_RESULT_HOST_LANES") == "host-lanes-v1";
}

bool ImportArtifactStore::PublishTaskLanes(Database &database, const std::vector<TaskLane> &lanes) {
    const bool sidecar = DbSidecar::Applies(database);
    if (lanes.empty() || (!sidecar && database.CheckTableExist("INSIGHT_IMPORT_RESULT_TASK_LANES"))) {
        return true;
    }
    const auto table = DbSidecar::Prefix(database) + "INSIGHT_IMPORT_RESULT_TASK_LANES";
    if (!database.ExecSql("CREATE TABLE " + table +
            "(deviceId INTEGER,streamId INTEGER,"
            "maxDepth INTEGER,modelId INTEGER,uniform INTEGER,PRIMARY KEY(deviceId,streamId)) WITHOUT ROWID")) {
        return false;
    }
    auto insert = database.CreatPreparedStatement("INSERT INTO " + table + " VALUES(?,?,?,?,?)");
    if (!insert) {
        return false;
    }
    for (const auto &lane : lanes) {
        insert->Reset();
        if (!insert->Execute(lane.device, lane.stream, lane.maxDepth, lane.model, static_cast<int>(lane.uniform))) {
            return false;
        }
    }
    if (sidecar) {
        return true;
    }
    return database.ExecSql("INSERT INTO INSIGHT_IMPORT_ENTRIES(name,signature) "
                            "VALUES('INSIGHT_IMPORT_RESULT_TASK_LANES','task-lanes-v2')") &&
        RememberSchema(database);
}

bool ImportArtifactStore::HasTaskLanes(Database &database, bool requireModels) {
    const bool sidecar = DbSidecar::Applies(database);
    constexpr const char *table = "INSIGHT_IMPORT_RESULT_TASK_LANES";
    if (!IsCurrent(database) || !(sidecar ? DbSidecar::HasTable(database, table) : database.CheckTableExist(table))) {
        return false;
    }
    // 同一流可能跨设备，模型不确定时沿用原查询。
    std::string sql = sidecar
        ? "SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM MSTX_EVENTS)"
        : "SELECT 1 FROM INSIGHT_IMPORT_ENTRIES WHERE name='INSIGHT_IMPORT_RESULT_TASK_LANES' "
          "AND signature IN ('task-lanes-v1','task-lanes-v2') AND NOT EXISTS(SELECT 1 FROM MSTX_EVENTS)";
    if (requireModels) {
        // 旧版异步模型摘要可能错误标记 uniform；深度可复用，模型必须回退源查询。
        if (!sidecar) {
            sql += " AND signature='task-lanes-v2'";
        }
        sql += " AND NOT EXISTS(SELECT 1 FROM " + DbSidecar::Prefix(database) + table +
            " GROUP BY streamId HAVING MIN(uniform)=0 OR MIN(modelId)<>MAX(modelId))";
    }
    auto stmt = database.CreatPreparedStatement(sql);
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    return rows && rows->Next();
}

bool ImportArtifactStore::PublishTextModelIds(
    Database &database, const std::string &fingerprint, const std::map<std::string, std::string> &models) {
    // 在首次导入事务中同时发布摘要和结构版本，避免把摘要建表误判为外部修改。
    if (fingerprint.empty() || !IsCurrent(database) ||
        !database.ExecSql(
            std::string("CREATE TABLE ") + MODEL_TABLE + "(tid TEXT PRIMARY KEY,model_id TEXT NOT NULL)")) {
        return false;
    }
    auto insert = database.CreatPreparedStatement(std::string("INSERT INTO ") + MODEL_TABLE + " VALUES(?,?)");
    if (insert == nullptr) {
        return false;
    }
    for (const auto &[tid, model] : models) {
        insert->Reset();
        if (!insert->Execute(tid, model)) {
            return false;
        }
    }
    auto entry = database.CreatPreparedStatement("INSERT INTO INSIGHT_IMPORT_ENTRIES(name,signature) VALUES(?,?)");
    return entry != nullptr && entry->Execute(std::string(MODEL_TABLE), ModelSignature(fingerprint)) &&
        RememberSchema(database);
}

bool ImportArtifactStore::ReadTextModelIds(
    Database &database, const std::string &fingerprint, std::map<std::string, std::string> &models) {
    return database.RunExclusive([&]() {
        if (fingerprint.empty() || fingerprint == NOT_FINISH_STATUS ||
            !database.CheckValueFromStatusInfoTable("Timeline files parsing status", fingerprint) ||
            !IsCurrent(database) || !database.CheckTableExist(MODEL_TABLE)) {
            return false;
        }
        if (EntrySignature(database, MODEL_TABLE) != ModelSignature(fingerprint)) {
            return false;
        }
        auto stmt = database.CreatPreparedStatement(std::string("SELECT tid,model_id FROM ") + MODEL_TABLE);
        auto rows = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        if (rows == nullptr) {
            return false;
        }
        std::map<std::string, std::string> result;
        while (rows->Next()) {
            result[rows->GetString(0)] = rows->GetString(1);
        }
        if (rows->GetErrorCode() != SQLITE_DONE) {
            return false;
        }
        models = std::move(result);
        return true;
    });
}

bool ImportArtifactStore::Reset(Database &database) {
    return database.RunExclusive([&]() {
        auto stmt =
            database.CreatPreparedStatement("SELECT type,name FROM sqlite_master WHERE type IN ('trigger','table')");
        auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        if (result == nullptr) {
            return false;
        }
        std::vector<std::pair<std::string, std::string>> objects;
        while (result->Next()) {
            const std::string name = result->GetString(1);
            if (StringUtil::ToLower(name).rfind("insight_import_", 0) == 0) {
                objects.emplace_back(result->GetString(0), name);
            }
        }
        if (result->GetErrorCode() != SQLITE_DONE) {
            return false;
        }
        result.reset();
        stmt.reset();
        // 先删除监听器，包括挂在其他模块表上的监听器。
        for (const auto &object : objects) {
            if (object.first == "trigger" && !database.ExecSql("DROP TRIGGER " + QuoteIdentifier(object.second))) {
                return false;
            }
        }
        for (const auto &object : objects) {
            if (object.first == "table" && !database.ExecSql("DROP TABLE " + QuoteIdentifier(object.second))) {
                return false;
            }
        }
        return true;
    });
}

bool ImportArtifactStore::AcknowledgeDepth(Database &database) {
    if (DbSidecar::Applies(database)) {
        return true;
    }
    if (!database.ExecSql("SAVEPOINT insight_import_depth")) {
        return false;
    }
    bool success = Ensure(database);
    auto stmt = success
        ? database.CreatPreparedStatement(
              "UPDATE INSIGHT_IMPORT_MANIFEST SET depth_dirty=0,depth_version=?,depth_schema=? WHERE id=1")
        : nullptr;
    success = stmt != nullptr && stmt->Execute(DEPTH_VERSION, DepthSchema(database));
    if (success && database.ExecSql("RELEASE SAVEPOINT insight_import_depth")) {
        return true;
    }
    database.ExecSql("ROLLBACK TO SAVEPOINT insight_import_depth");
    database.ExecSql("RELEASE SAVEPOINT insight_import_depth");
    return false;
}

// SQLite 仅修改表名大小写时需要中间名。只为已校验的缓存更新结构版本。
static bool UpgradeLegacyTables(Database &database) {
    const bool clean = !IsChanged(database);
    for (const std::string name :
        {MANIFEST, "INSIGHT_IMPORT_ENTRIES", "INSIGHT_IMPORT_TEXT_DEPTH", "INSIGHT_IMPORT_TEXT_TIME"}) {
        const auto old = StringUtil::ToLower(name);
        if (database.CheckTableExist(old) &&
            !database.ExecSql("ALTER TABLE " + old +
                " RENAME TO INSIGHT_IMPORT_UPGRADE;"
                "ALTER TABLE INSIGHT_IMPORT_UPGRADE RENAME TO " +
                name)) {
            return false;
        }
    }
    for (const auto &[old, name] :
        std::map<std::string, std::string>{{"insight_import_result_host_v1", "INSIGHT_IMPORT_RESULT_HOST_LANES"},
            {"insight_import_result_task_v1", "INSIGHT_IMPORT_RESULT_TASK_LANES"},
            {"insight_import_result_text_model_ids_v1", MODEL_TABLE}}) {
        if (!database.CheckTableExist(old) || EntrySignature(database, old).empty()) {
            continue;
        }
        if (!database.ExecSql("ALTER TABLE " + old + " RENAME TO " + name) ||
            !database.ExecSql("UPDATE INSIGHT_IMPORT_ENTRIES SET name='" + name + "' WHERE name='" + old + "'")) {
            return false;
        }
    }
    return !clean || RememberSchema(database);
}

bool ImportArtifactStore::Ensure(Database &database) {
    if (database.CheckTableExist("insight_import_manifest") && !UpgradeLegacyTables(database)) {
        return false;
    }
    const bool existed = database.CheckTableExist(MANIFEST);
    if (existed && !IsChanged(database)) {
        return true;
    }
    if (!database.ExecSql(
            "CREATE TABLE IF NOT EXISTS INSIGHT_IMPORT_MANIFEST("
            "id INTEGER PRIMARY KEY CHECK(id=1), dirty INTEGER NOT NULL, schema_version INTEGER NOT NULL, "
            "depth_version INTEGER NOT NULL, depth_dirty INTEGER NOT NULL, depth_schema TEXT NOT NULL);"
            "INSERT OR IGNORE INTO INSIGHT_IMPORT_MANIFEST VALUES(1,1,0,1,0,'');"
            "CREATE TABLE IF NOT EXISTS INSIGHT_IMPORT_ENTRIES("
            "name TEXT PRIMARY KEY, signature TEXT NOT NULL);")) {
        return false;
    }
    if (IsChanged(database)) {
        std::vector<std::string> resultTables;
        auto stmt = database.CreatPreparedStatement("SELECT name FROM INSIGHT_IMPORT_ENTRIES");
        auto result = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        if (result == nullptr) {
            return false;
        }
        while (result->Next()) {
            resultTables.emplace_back(result->GetString(0));
        }
        if (result->GetErrorCode() != SQLITE_DONE) {
            return false;
        }
        result.reset();
        stmt.reset();
        for (const auto &name : resultTables) {
            if (name.rfind("HOST_METADATA:", 0) == 0) {
                continue;
            }
            if (StringUtil::ToLower(name).rfind("insight_import_result_", 0) != 0 ||
                !database.ExecSql("DROP TABLE IF EXISTS " + QuoteIdentifier(name))) {
                return false;
            }
        }
        if (!database.ExecSql("DELETE FROM INSIGHT_IMPORT_ENTRIES") ||
            (existed &&
                !database.ExecSql(
                    "DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_DEPTH; DROP TABLE IF EXISTS INSIGHT_IMPORT_TEXT_TIME"))) {
            return false;
        }
    }
    // 深度处理完成后再安装触发器，源数据变更和摘要失效在同一事务中完成。
    std::vector<std::string> tables;
    if (!database.GetTableList(tables)) {
        return false;
    }
    for (const auto &table : tables) {
        if (StringUtil::ToLower(table).rfind("insight_import_", 0) == 0 || table.rfind("sqlite_", 0) == 0 ||
            table == "status_info") {
            continue;
        }
        // 后台分析结果不参与泳道和模型摘要。
        const bool derived = table == TABLE_OVERLAP_ANALYSIS || table == TABLE_CONNECTION_CATS;
        std::string updateColumns;
        if ((table == TABLE_COMPUTE_TASK_INFO || table == TABLE_COMMUNICATION_OP) &&
            !ColumnsExcept(database, table, "waitNs", updateColumns)) {
            return false;
        }
        for (const auto &operation : {"INSERT", "UPDATE", "DELETE"}) {
            const auto trigger = QuoteIdentifier("insight_import_watch_" + table + "_" + operation);
            if (!database.ExecSql("DROP TRIGGER IF EXISTS " + trigger)) {
                return false;
            }
            if (derived) {
                continue;
            }
            const bool update = std::string_view(operation) == "UPDATE";
            const bool changesDepthInput = IsDepthInput(table) && !update;
            const std::string depthDirty = changesDepthInput ? ",depth_dirty=1" : "";
            const auto event = update && !updateColumns.empty() ? "UPDATE OF " + updateColumns : std::string(operation);
            if (!database.ExecSql("CREATE TRIGGER " + trigger + " AFTER " + event + " ON " + QuoteIdentifier(table) +
                    " WHEN (SELECT dirty" + std::string(changesDepthInput ? " * depth_dirty" : "") +
                    " FROM INSIGHT_IMPORT_MANIFEST WHERE id=1)=0 BEGIN "
                    "UPDATE INSIGHT_IMPORT_MANIFEST SET dirty=1" +
                    depthDirty + " WHERE id=1; END")) {
                return false;
            }
        }
        if (IsDepthInput(table)) {
            std::string inputs;
            if (!ColumnsExcept(database, table, "depth", inputs)) {
                return false;
            }
            const auto trigger = QuoteIdentifier("insight_import_watch_" + table + "_UPDATE_INPUT");
            if (!database.ExecSql("DROP TRIGGER IF EXISTS " + trigger) ||
                (!inputs.empty() &&
                    !database.ExecSql("CREATE TRIGGER " + trigger + " AFTER UPDATE OF " + inputs + " ON " +
                        QuoteIdentifier(table) +
                        " WHEN (SELECT depth_dirty FROM INSIGHT_IMPORT_MANIFEST WHERE id=1)=0 BEGIN "
                        "UPDATE INSIGHT_IMPORT_MANIFEST SET dirty=1,depth_dirty=1 WHERE id=1; END"))) {
                return false;
            }
        }
    }
    if (!existed) {
        auto stmt = database.CreatPreparedStatement("UPDATE INSIGHT_IMPORT_MANIFEST SET depth_schema=? WHERE id=1");
        if (stmt == nullptr || !stmt->Execute(DepthSchema(database))) {
            return false;
        }
    }
    return database.ExecSql("UPDATE INSIGHT_IMPORT_MANIFEST SET dirty=0 WHERE id=1") && RememberSchema(database);
}

std::unique_ptr<SqlitePreparedStatement> ImportArtifactStore::Prepare(
    Database &database, const std::string &name, const std::string &sql, const std::vector<std::string> &parameters) {
    const auto fallback = [&]() { return PrepareBound(database, sql, parameters); };
    // 后台派生值实时读取，不写入元数据缓存。
    if (sqlite3_strlike("%waitNs%", sql.c_str(), 0) == 0 || sqlite3_strlike("%connectionCats%", sql.c_str(), 0) == 0 ||
        sqlite3_strlike("%OVERLAP_ANALYSIS%", sql.c_str(), 0) == 0) {
        return fallback();
    }
    const auto key = ResultTable(name, parameters);
    if (key.empty()) {
        return fallback();
    }
    if (DbSidecar::Applies(database)) {
        auto cached = DbSidecar::Prepare(database, key, sql, parameters);
        return cached ? std::move(cached) : fallback();
    }
    const auto kind = parameters.empty() ? HostKind(name) : "";
    const std::string table = kind.empty() ? key : HOST_METADATA;
    const auto entryName = kind.empty() ? key : "HOST_METADATA:" + kind;
    const std::string signature = Signature(sql, parameters);
    std::unique_ptr<SqlitePreparedStatement> cached;
    const auto select = [&]() {
        cached = database.CreatPreparedStatement(kind.empty()
                ? "SELECT * FROM " + QuoteIdentifier(table) + " ORDER BY rowid"
                : "SELECT name,globalTid,type,maxDepth FROM INSIGHT_IMPORT_RESULT_HOST_METADATA WHERE kind='" + kind +
                    "' ORDER BY rowid");
        return cached != nullptr;
    };
    database.RunExclusive([&]() {
        if (!database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS)) {
            return false;
        }
        if (IsDepthChanged(database)) {
            database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS);
            return false;
        }
        if (!IsChanged(database) && EntrySignature(database, entryName) == signature &&
            database.CheckTableExist(table)) {
            return select();
        }
        // 可选源表缺失时不启动写事务。
        if (!database.CreatPreparedStatement(sql)) {
            return false;
        }
        // 以 FULL 模式提交摘要及先前的 WAL 写入，随后恢复原同步策略。
        const int synchronous = Scalar(database, "PRAGMA synchronous");
        if (synchronous < 0 || !database.ExecSql("PRAGMA synchronous=FULL")) {
            return false;
        }
        bool success = database.StartImmediateTransaction();
        if (success) {
            success = !IsDepthChanged(database) && Ensure(database) &&
                Materialize(database, table, kind, signature, sql, parameters);
            auto entry = success ? database.CreatPreparedStatement(
                                       "INSERT OR REPLACE INTO INSIGHT_IMPORT_ENTRIES(name,signature) VALUES(?,?)")
                                 : nullptr;
            success = entry != nullptr && entry->Execute(entryName, signature) && RememberSchema(database);
            if (success) {
                success = database.EndTransaction();
            }
            if (!success) {
                database.RollbackTransaction();
            }
        }
        const bool restored = database.ExecSql("PRAGMA synchronous=" + std::to_string(synchronous));
        return success && restored && select();
    });
    return cached ? std::move(cached) : fallback();
}
}

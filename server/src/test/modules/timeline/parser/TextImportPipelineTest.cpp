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

#include <gtest/gtest.h>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <cstdlib>
#include "ConstantDefs.h"
#include "FileUtil.h"
#include "FtraceTimeStatisticsParseUnit.h"
#include "ImportSourceFingerprint.h"
#include "TextTraceDatabase.h"
#include "OperatorDepthPersistenceService.h"
#include "ImportArtifactStore.h"
#include "DbTraceDataBase.h"
#include "ParserStatusManager.h"
#include "TrackInfoManager.h"
#include "TraceFileParser.h"
#include "ProjectParserJson.h"
#include "DataBaseManager.h"

using namespace Dic;
using namespace Dic::Module;
using namespace Dic::Module::Timeline;

namespace {
class PipelineDatabase : public TextTraceDatabase {
  public:
    explicit PipelineDatabase(std::recursive_mutex &mutex) : TextTraceDatabase(mutex) {}
    sqlite3 *Handle() { return db; }
};

class TextImportPipelineTest : public testing::Test {
  protected:
    std::recursive_mutex mutex;
    std::filesystem::path directory;
    void SetUp() override {
        directory = std::filesystem::temp_directory_path() /
            ("insight-import-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        ASSERT_TRUE(std::filesystem::create_directory(directory));
    }
    void TearDown() override {
        std::error_code error;
        std::filesystem::remove_all(directory, error);
    }
    std::string Path(const std::string &name = "test.db") { return (directory / name).u8string(); }
};

int DenyRawEvents(void *, int action, const char *table, const char *, const char *, const char *) {
    return action == SQLITE_READ && table != nullptr &&
            (std::string(table) == "slice" || std::string(table) == "counter")
        ? SQLITE_DENY
        : SQLITE_OK;
}
int DenyVersionWrite(void *, int action, const char *name, const char *value, const char *, const char *) {
    return action == SQLITE_PRAGMA && name != nullptr && std::string(name) == "user_version" && value != nullptr
        ? SQLITE_DENY
        : SQLITE_OK;
}
int InstallVersionWriteGuard(sqlite3 *handle, char **, const sqlite3_api_routines *) {
    return sqlite3_set_authorizer(handle, DenyVersionWrite, nullptr);
}
struct VersionWriteGuardCleanup {
    ~VersionWriteGuardCleanup() {
        sqlite3_cancel_auto_extension(reinterpret_cast<void (*)(void)>(InstallVersionWriteGuard));
    }
};
}

TEST_F(TextImportPipelineTest, FreshTextPageLayoutSurvivesReopenAndPreservesExistingPageSize) {
    for (const int size : {4096, 16384}) {
        const auto path = Path(std::to_string(size) + ".db");
        if (size == 4096) {
            PipelineDatabase existing(mutex);
            ASSERT_TRUE(existing.Database::OpenDb(path, false));
            ASSERT_TRUE(existing.ExecSql("PRAGMA page_size=4096; PRAGMA user_version=1"));
        }
        for (int attempt = 0; attempt < 2; ++attempt) {
            PipelineDatabase file(mutex);
            ASSERT_TRUE(file.OpenDb(path, false));
            if (attempt == 0) {
                ASSERT_TRUE(file.CreateTable());
                ASSERT_TRUE(file.ExecSql("INSERT INTO slice(timestamp,name) VALUES(17,'retained')"));
            }
            auto stmt =
                file.CreatPreparedStatement("SELECT page_size,name FROM pragma_page_size, slice WHERE timestamp=17");
            ASSERT_NE(stmt, nullptr);
            auto row = stmt->ExecuteQuery();
            ASSERT_TRUE(row && row->Next());
            EXPECT_EQ(row->GetInt32(0), size);
            EXPECT_EQ(row->GetString(1), "retained");
        }
    }
}

TEST_F(TextImportPipelineTest, LegacyFlatSchemaSurvivesBuildVersionChange) {
    PipelineDatabase legacy(mutex);
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    ASSERT_TRUE(legacy.CreateTable());
    ASSERT_TRUE(
        legacy.ExecSql("INSERT INTO slice VALUES(41,10,20,'retained',3,7,NULL,'{}','blue',30,'flag','group');"
                       "INSERT INTO thread VALUES(7,'tid','pid','thread',2);"
                       "INSERT INTO process VALUES('pid','process','NPU 1',4,'0');"
                       "INSERT INTO flow VALUES(5,'flow','name',NULL,7,11,'s');"
                       "INSERT INTO counter VALUES(6,'counter','pid',12,NULL,'{}');"
                       "CREATE TABLE trace_task_summary(comm TEXT);INSERT INTO trace_task_summary VALUES('keep');"
                       "PRAGMA user_version=2026092218;"));
    ASSERT_TRUE(legacy.UpdateParseStatus("old-source.json"));
    ASSERT_TRUE(legacy.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    legacy.CloseDb();
    ASSERT_TRUE(legacy.OpenDb(Path(), false));
    ASSERT_TRUE(legacy.CheckTableExist("slice"));
    auto statement = legacy.CreatPreparedStatement("SELECT id,name,depth,flag_id,group_id FROM slice");
    ASSERT_NE(statement, nullptr);
    auto rows = statement->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetInt32(0), 41);
    EXPECT_EQ(rows->GetString(1), "retained");
    EXPECT_EQ(rows->GetInt32(2), 3);
    EXPECT_EQ(rows->GetString(3), "flag");
    EXPECT_EQ(rows->GetString(4), "group");
    EXPECT_FALSE(rows->Next());
    EXPECT_TRUE(legacy.HasFinishedParseLastTime("old-source.json"));
    EXPECT_TRUE(legacy.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    for (const auto &table : {"thread", "process", "flow", "counter", "trace_task_summary"}) {
        auto query = legacy.CreatPreparedStatement(std::string("SELECT COUNT(*) FROM ") + table);
        auto result = query->ExecuteQuery();
        ASSERT_TRUE(result->Next());
        EXPECT_EQ(result->GetInt32(0), 1) << table;
    }
    EXPECT_FALSE(legacy.IsDatabaseVersionChange());
}

TEST_F(TextImportPipelineTest, UnknownSliceViewIsRejectedBeforeAnyClearing) {
    for (bool clear : {false, true}) {
        const auto path = Path(clear ? "clear-view.db" : "view.db");
        PipelineDatabase legacy(mutex);
        ASSERT_TRUE(legacy.Database::OpenDb(path, false));
        ASSERT_TRUE(legacy.ExecSql("CREATE TABLE event_core(id INTEGER);INSERT INTO event_core VALUES(47);"
                                   "CREATE VIEW slice AS SELECT id FROM event_core;PRAGMA user_version=2026092218;"));
        ASSERT_TRUE(legacy.UpdateParseStatus("retained-completion"));
        legacy.CloseDb();
        EXPECT_FALSE(legacy.OpenDb(path, clear));
        legacy.CloseDb();
        ASSERT_TRUE(legacy.Database::OpenDb(path, false));
        EXPECT_EQ(legacy.QueryDatabaseVersion(), "2026092218");
        EXPECT_TRUE(legacy.HasFinishedParseLastTime("retained-completion"));
        auto statement = legacy.CreatPreparedStatement("SELECT id FROM slice");
        ASSERT_NE(statement, nullptr);
        auto rows = statement->ExecuteQuery();
        ASSERT_NE(rows, nullptr);
        ASSERT_TRUE(rows->Next());
        EXPECT_EQ(rows->GetInt32(0), 47);
    }
}

TEST_F(TextImportPipelineTest, SupportedLegacyColumnsAreAddedWithoutLosingRows) {
    PipelineDatabase legacy(mutex);
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    ASSERT_TRUE(legacy.CreateTable());
    ASSERT_TRUE(legacy.ExecSql("ALTER TABLE slice DROP COLUMN group_id;ALTER TABLE process DROP COLUMN parentPid;"
                               "INSERT INTO slice(id,name,depth) VALUES(53,'keep',2);"
                               "INSERT INTO process(pid) VALUES('1');PRAGMA user_version=2026092218;"));
    legacy.CloseDb();
    ASSERT_TRUE(legacy.OpenDb(Path(), false));
    EXPECT_TRUE(legacy.CheckColumnExist("slice", "group_id"));
    EXPECT_TRUE(legacy.CheckColumnExist("process", "parentPid"));
    auto query = legacy.CreatPreparedStatement("SELECT name,depth,group_id FROM slice WHERE id=53");
    ASSERT_NE(query, nullptr);
    auto rows = query->ExecuteQuery();
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetString("name"), "keep");
    EXPECT_EQ(rows->GetInt32("depth"), 2);
    EXPECT_EQ(sqlite3_column_type(query->stmt, 2), SQLITE_NULL);
}

TEST_F(TextImportPipelineTest, UnknownFlatSchemaIsNotRelabeledOrErased) {
    PipelineDatabase legacy(mutex);
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    ASSERT_TRUE(legacy.CreateTable());
    ASSERT_TRUE(legacy.ExecSql("ALTER TABLE slice RENAME COLUMN duration TO unknown_duration;"
                               "INSERT INTO slice(id,name) VALUES(51,'keep');PRAGMA user_version=2026092218;"));
    legacy.CloseDb();
    EXPECT_FALSE(legacy.OpenDb(Path(), false));
    legacy.CloseDb();
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    EXPECT_EQ(legacy.QueryDatabaseVersion(), "2026092218");
    EXPECT_TRUE(legacy.CheckColumnExist("slice", "unknown_duration"));
    auto query = legacy.CreatPreparedStatement("SELECT name FROM slice WHERE id=51");
    ASSERT_NE(query, nullptr);
    auto rows = query->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetString(0), "keep");
}

TEST_F(TextImportPipelineTest, FailedLegacyMigrationRollsBackColumnsAndVersion) {
    PipelineDatabase legacy(mutex);
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    ASSERT_TRUE(legacy.CreateTable());
    ASSERT_TRUE(legacy.ExecSql("ALTER TABLE slice DROP COLUMN group_id;ALTER TABLE process DROP COLUMN parentPid;"
                               "INSERT INTO slice(id,name,depth) VALUES(53,'keep',2);PRAGMA user_version=2026092218;"));
    legacy.CloseDb();
    VersionWriteGuardCleanup cleanup;
    ASSERT_EQ(sqlite3_auto_extension(reinterpret_cast<void (*)(void)>(InstallVersionWriteGuard)), SQLITE_OK);
    EXPECT_FALSE(legacy.OpenDb(Path(), false));
    ASSERT_TRUE(legacy.Database::OpenDb(Path(), false));
    EXPECT_EQ(legacy.QueryDatabaseVersion(), "2026092218");
    EXPECT_FALSE(legacy.CheckColumnExist("slice", "group_id"));
    EXPECT_FALSE(legacy.CheckColumnExist("process", "parentPid"));
    auto query = legacy.CreatPreparedStatement("SELECT name,depth FROM slice WHERE id=53");
    ASSERT_NE(query, nullptr);
    auto rows = query->ExecuteQuery();
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetString("name"), "keep");
    EXPECT_EQ(rows->GetInt32("depth"), 2);
}

TEST_F(TextImportPipelineTest, SourceFingerprintIsBoundedOrderIndependentAndDetectsOrdinaryChanges) {
    const auto source = Path("trace.json");
    const auto other = Path("other.json");
    {
        auto file = FileUtil::OpenWrite(source, std::ios::binary);
        file << "[{\"name\":\"first\"}]";
    }
    {
        auto file = FileUtil::OpenWrite(other, std::ios::binary);
        file << "[]";
    }
    const auto fingerprint = ComputeImportSourceFingerprint({source, other});
    ASSERT_FALSE(fingerprint.empty());
    EXPECT_EQ(fingerprint, ComputeImportSourceFingerprint({other, source}));
    {
        auto file = FileUtil::OpenWrite(source, std::ios::binary);
        file << "[{\"name\":\"changed\"}]";
    }
    EXPECT_NE(fingerprint, ComputeImportSourceFingerprint({source, other}));
    EXPECT_TRUE(ComputeImportSourceFingerprint({Path("missing.json")}).empty());
}

#ifdef _WIN32
TEST_F(TextImportPipelineTest, ExtendedUnicodePathPreservesLegacyFingerprintTime) {
    const auto source = Path("trace.json");
    {
        auto file = FileUtil::OpenWrite(source, std::ios::binary);
        ASSERT_TRUE(file << "[]");
    }
    // Read the old v1 clock value on a short path without the extended prefix rejected by some CRTs.
    std::error_code error;
    const auto legacyTime = std::filesystem::last_write_time(std::filesystem::u8path(source), error);
    ASSERT_FALSE(error);
    const auto suffix = ":2:" + std::to_string(legacyTime.time_since_epoch().count()) + ":8233854892847246373;";
    EXPECT_EQ(ComputeImportSourceFingerprint({source}),
        "trace-source-v1:" + std::to_string(source.size()) + ":" + source + suffix);

    const auto target = (directory / std::filesystem::u8path(std::string(235, 'x') + u8"采集.json")).u8string();
    const auto extended = FileUtil::ConvertToLongPathW(target);
    ASSERT_GT(extended.size(), MAX_PATH);
    ASSERT_TRUE(MoveFileW(FileUtil::ConvertToLongPathW(source).c_str(), extended.c_str()));
    EXPECT_EQ(ComputeImportSourceFingerprint({target}),
        "trace-source-v1:" + std::to_string(target.size()) + ":" + target + suffix);
    EXPECT_TRUE(DeleteFileW(extended.c_str()));
}
#endif

namespace {
class ObservedTraceParser : public TraceFileParser {
  public:
    explicit ObservedTraceParser(const std::shared_ptr<Dic::ThreadPool> &pool) : TraceFileParser(pool) {}
    using TraceFileParser::InitParser;
    std::string notifiedRank, notifiedFile;
    bool metadataReady = false;
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metadata;

  protected:
    void NotifyParseCompletionUnits(
        std::shared_ptr<TextTraceDatabase> database, const std::string &rank, const std::string &file) override {
        notifiedRank = rank;
        notifiedFile = file;
        metadataReady = database->QueryUnitsMetadata(file, metadata);
    }
};

int InstallRawReadGuard(sqlite3 *database, char **, const sqlite3_api_routines *) {
    return sqlite3_set_authorizer(database, DenyRawEvents, nullptr);
}
struct ProcessStateCleanup {
    ~ProcessStateCleanup() {
        sqlite3_cancel_auto_extension(reinterpret_cast<void (*)(void)>(InstallRawReadGuard));
        DataBaseManager::Instance().Clear();
        ParserStatusManager::Instance().ClearAllParserStatus();
        TrackInfoManager::Instance().Reset();
    }
};
}

TEST_F(TextImportPipelineTest, LegacyPathAndChangedFingerprintRebuildSlicesAndFtrace) {
    ProcessStateCleanup cleanup;
    const auto path = Path(), source = Path("legacy.json");
    const std::string rank = "legacy";
    ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(path, rank, path));
    auto db = std::dynamic_pointer_cast<TextTraceDatabase>(DataBaseManager::Instance().GetTraceDatabaseByFileId(path));
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->CreateTable());
    ASSERT_TRUE(db->ExecSql("CREATE TABLE msprof_ftrace_cache(marker TEXT);INSERT INTO slice(name) VALUES('old')"));
    ASSERT_TRUE(db->UpdateParseStatus(source));
    auto pool = std::make_shared<Dic::ThreadPool>(1);
    ObservedTraceParser parser(pool);
    ParserStatusManager::Instance().NotifyStartParse();
    for (int duration : {10, 20}) {
        FileUtil::OpenWrite(source)
            << R"([{"ph":"M","pid":1,"tid":2,"name":"process_name","args":{"name":"Process Scheduling"}},)"
            << R"({"ph":"X","pid":1,"tid":2,"ts":1,"dur":)" << duration
            << R"(,"name":"Running","args":{"source":"msprof_ftrace","cpu":0,"tid":42}}])";
        ASSERT_TRUE(parser.Parse({source}, rank, "", path));
        pool->WaitForAllTasks();
        ASSERT_TRUE(db->HasFinishedParseLastTime(ComputeImportSourceFingerprint({source})));
        for (const auto &unit : FTRACE_STATUS_LIST) {
            EXPECT_FALSE(db->CheckValueFromStatusInfoTable(unit, FINISH_STATUS));
        }
        ASSERT_TRUE(FullDb::FtraceTimeStatisticsParseUnit().Handle({rank, false}));
        auto query = db->CreatPreparedStatement("SELECT duration,running_ns,(SELECT COUNT(*) FROM trace_irq_detail) "
                                                "FROM slice CROSS JOIN trace_task_summary");
        ASSERT_NE(query, nullptr);
        auto rows = query->ExecuteQuery();
        ASSERT_TRUE(rows && rows->Next());
        EXPECT_EQ(rows->GetInt64(0), duration * 1000);
        EXPECT_EQ(rows->GetInt64(1), duration * 1000);
        EXPECT_EQ(rows->GetInt64(2), 0);
        EXPECT_FALSE(rows->Next());
        ASSERT_TRUE(db->ExecSql("INSERT INTO trace_irq_detail VALUES('old',42,0,'irq','old',1,10)"));
        for (const auto &unit : FTRACE_STATUS_LIST) {
            ASSERT_TRUE(db->UpdateValueIntoStatusInfoTable(unit, FINISH_STATUS));
        }
    }
    pool->ShutDown();
}

TEST_F(TextImportPipelineTest, ExternalDatabaseWithoutFlowReopensButJsonStillRequiresFlow) {
    ProcessStateCleanup cleanup;
    const auto path = Path("ms_service_parsed.db");
    PipelineDatabase db(mutex);
    ASSERT_TRUE(db.Database::OpenDb(path, false));
    ASSERT_TRUE(db.CreateTable());
    ASSERT_TRUE(db.ExecSql("DROP TABLE flow; DROP TABLE process; PRAGMA user_version=1"));
    db.CloseDb();
    ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(path, "ie", path));
    auto pool = std::make_shared<Dic::ThreadPool>(1);
    ObservedTraceParser parser(pool);
    ParserStatusManager::Instance().NotifyStartParse();
    ASSERT_TRUE(parser.Parse({path}, "ie", "", path));
    pool->WaitForAllTasks();
    EXPECT_EQ(parser.notifiedRank, "ie");
    pool->ShutDown();
    ASSERT_TRUE(db.OpenDb(path, false));
    EXPECT_FALSE(db.CreateIndex());
}

TEST_F(TextImportPipelineTest, LegacyKernelStatusIsInvalidatedOnlyWithSourceAndWithoutResettingSlices) {
    struct Parser : ProjectParserJson {
        using ProjectParserJson::PrepareKernelReuse;
    };
    PipelineDatabase db(mutex);
    const auto file = Path("mindstudio_insight_data.db");
    const std::string key = "Kernel files parsing status";
    ASSERT_TRUE(db.OpenDb(file, false));
    ASSERT_TRUE(db.CreateTable());
    ASSERT_TRUE(db.ExecSql("CREATE TABLE kernel_detail(rank_id TEXT,block_dim INTEGER);"
                           "INSERT INTO slice(name) VALUES('keep')"));
    ASSERT_TRUE(db.UpdateValueIntoStatusInfoTable(key, FINISH_STATUS));
    ASSERT_TRUE(db.UpdateParseStatus("trace-source-v1:test"));
    db.CloseDb();
    ASSERT_TRUE(db.OpenDb(file, false));
    Parser::PrepareKernelReuse(db, directory.string());
    EXPECT_TRUE(db.CheckValueFromStatusInfoTable(key, FINISH_STATUS));
    FileUtil::OpenWrite(Path("kernel_details.csv")) << "invalid\n";
    Parser::PrepareKernelReuse(db, directory.string());
    EXPECT_TRUE(db.CheckValueFromStatusInfoTable(key, FINISH_STATUS));
    FileUtil::OpenWrite(Path("kernel_details.csv"))
        << "Accelerator Core,Block Dim,Duration(us),Name,Start Time(us),Type,Wait Time(us)\n"
        << "AI_CORE,1,2,MatMul,100,MatMul,0\n";
    Parser::PrepareKernelReuse(db, directory.string());
    EXPECT_TRUE(db.CheckValueFromStatusInfoTable(key, NOT_FINISH_STATUS));
    EXPECT_TRUE(db.HasFinishedParseLastTime("trace-source-v1:test"));
    auto stmt = db.CreatPreparedStatement("SELECT name FROM slice");
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetString(0), "keep");
}

TEST_F(TextImportPipelineTest, InterruptedAndCsvOnlyImportsSurviveVersionChanges) {
    PipelineDatabase db(mutex);
    ASSERT_TRUE(db.Database::OpenDb(Path(), false));
    ASSERT_TRUE(db.UpdateParseStatus(NOT_FINISH_STATUS));
    db.CloseDb();
    ASSERT_TRUE(db.OpenDb(Path(), false));
    ASSERT_TRUE(db.ExecSql("CREATE TABLE record(component TEXT,total_allocated INTEGER,total_reserve INTEGER,"
                           "total_active INTEGER,deviceId TEXT,timestamp INTEGER);PRAGMA user_version=1"));
    db.CloseDb();
    ASSERT_TRUE(db.OpenDb(Path(), false));
    EXPECT_TRUE(db.CheckTableExist("record"));
    ASSERT_TRUE(db.ExecSql("CREATE TABLE unrelated(id INTEGER)"));
    db.CloseDb();
    EXPECT_FALSE(db.OpenDb(Path(), true));
}

TEST_F(TextImportPipelineTest, CancellationDuringPostParseReleasesRankWithoutPublishing) {
    struct CancelParser : ObservedTraceParser {
        using ObservedTraceParser::ObservedTraceParser;
        bool PostParse(std::shared_ptr<TextTraceDatabase>, const std::string &rank) override {
            ParserStatusManager::Instance().SetTerminateStatus(rank);
            return true;
        }
    };
    ProcessStateCleanup cleanup;
    auto pool = std::make_shared<Dic::ThreadPool>(1);
    CancelParser parser(pool);
    const auto source = Path("cancel.json");
    FileUtil::OpenWrite(source) << R"([{"ph":"X","pid":1,"tid":2,"ts":1,"dur":2,"name":"cancel"}])";
    ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(Path(), "cancel", Path()));
    ParserStatusManager::Instance().NotifyStartParse();
    ASSERT_TRUE(parser.Parse({source}, "cancel", "", Path()));
    pool->WaitForAllTasks();
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus("cancel"), ParserStatus::FINISH);
    EXPECT_TRUE(parser.notifiedRank.empty());
    pool->ShutDown();
}

TEST_F(TextImportPipelineTest, ClearingQueuedImportReturnsConnectionBeforePoolStop) {
    ProcessStateCleanup cleanup;
    const auto file = Path("pending.db"), source = Path("pending.json");
    const std::string rank = "pending-rank";
    FileUtil::OpenWrite(source) << "[]";
    auto &manager = DataBaseManager::Instance();
    ASSERT_TRUE(manager.PublishDerivedTextTraceConnectionPool(file, rank, file));
    auto *original = manager.GetTraceDatabaseByFileId(file).get();
    ASSERT_NE(original, nullptr);
    // 不启动工作线程，确保重置时分片和收尾任务都还在队列中。
    auto pool = std::make_shared<Dic::ThreadPool>(0);
    ObservedTraceParser parser(pool);
    ParserStatusManager::Instance().SetParserStatus(rank, ParserStatus::INIT);
    ASSERT_TRUE(parser.InitParser({source}, rank, file));
    ParserStatusManager::Instance().SetAllTerminateStatus();
    pool->Reset();
    EXPECT_EQ(manager.GetTraceDatabaseByFileId(file).get(), original);
}

TEST_F(TextImportPipelineTest, ParserInitializationFailureTerminatesRankAndKeepsCallbackFileId) {
    ProcessStateCleanup cleanup;
    auto pool = std::make_shared<Dic::ThreadPool>(1);
    ObservedTraceParser parser(pool);
    int callbacks = 0;
    const std::string rank = "failed-rank", file = "missing-file";
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&](const std::string &currentRank, const std::string &currentFile, bool success, const std::string &message) {
            ++callbacks;
            EXPECT_EQ(currentRank, rank);
            EXPECT_EQ(currentFile, file);
            EXPECT_FALSE(success);
            EXPECT_EQ(message.find("delete"), std::string::npos);
        };
    parser.SetParseEndCallBack(callback);
    ParserStatusManager::Instance().NotifyStartParse();
    ASSERT_TRUE(parser.Parse({Path("missing.json")}, rank, "", file));
    pool->WaitForAllTasks();
    EXPECT_EQ(callbacks, 1);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rank), ParserStatus::TERMINATE);
    std::string unfinished;
    EXPECT_TRUE(ParserStatusManager::Instance().IsAllFinished(unfinished));
    pool->ShutDown();
}

TEST_F(TextImportPipelineTest, OrdinaryNativeRouteRejectsSimulationEventsWithoutPublishingCompletion) {
    for (const auto *phase : {"SX", "SB", "SE", "Ss", "St"}) {
        SCOPED_TRACE(phase);
        ProcessStateCleanup cleanup;
        const auto source = Path(std::string(phase) + ".json"), file = Path(std::string(phase) + ".db");
        FileUtil::OpenWrite(source) << R"([{"ph":"X","pid":1,"tid":2,"ts":1,"dur":2,"name":"ordinary"},{"ph":")"
                                    << phase
                                    << R"(","pid":"process","tid":"thread","ts":2,"dur":1,"name":"SET_FLAG","id":1}])";
        const std::string rank = "native-simulation-guard";
        ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(file, rank, file));
        auto pool = std::make_shared<Dic::ThreadPool>(2);
        ObservedTraceParser parser(pool);
        int callbacks = 0;
        bool successful = true;
        std::string error;
        std::function<void(const std::string, const std::string, bool, const std::string)> callback =
            [&](const std::string &, const std::string &, bool result, const std::string &message) {
                ++callbacks;
                successful = result;
                error = message;
            };
        parser.SetParseEndCallBack(callback);
        ParserStatusManager::Instance().NotifyStartParse();
        std::vector<std::string> sources{source};
        for (int i = 0; i < 5; ++i) {
            sources.push_back(Path("z" + std::to_string(i) + ".json"));
            FileUtil::OpenWrite(sources.back()) << R"([{"ph":"X","pid":1,"tid":2,"ts":1,"dur":2,"name":"later"}])";
        }
        ASSERT_TRUE(parser.Parse(sources, rank, "", file));
        pool->WaitForAllTasks();
        EXPECT_EQ(callbacks, 1);
        EXPECT_FALSE(successful);
        EXPECT_NE(error.find("Simulation events"), std::string::npos);
        EXPECT_TRUE(parser.notifiedRank.empty());
        auto database =
            std::dynamic_pointer_cast<TextTraceDatabase>(DataBaseManager::Instance().GetTraceDatabaseByFileId(file));
        ASSERT_NE(database, nullptr);
        EXPECT_FALSE(database->HasFinishedParseLastTime(ComputeImportSourceFingerprint(sources)));
        auto query = database->CreatPreparedStatement("SELECT COUNT(*) FROM slice");
        auto rows = query->ExecuteQuery();
        ASSERT_TRUE(rows->Next());
        EXPECT_EQ(rows->GetInt32(0), 0);
        pool->ShutDown();
    }
}

TEST(ImportArtifactProcessTest, OrchestratedTextBuildAndReopen) {
    const char *phaseValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PHASE");
    const char *pathValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PATH");
    if (phaseValue == nullptr || pathValue == nullptr) {
        GTEST_SKIP() << "Requires the subprocess validation runner.";
    }
    const std::string phase(phaseValue), path(pathValue), source = path + ".json";
    ASSERT_TRUE(phase == "build" || phase == "reopen");
    ProcessStateCleanup cleanup;
    const std::string rank = phase == "build" ? "old-rank" : "new-rank";
    const std::string fileId = phase == "build" ? "old-file" : "new-file";
    if (phase == "build") {
        auto file = FileUtil::OpenWrite(source);
        file << R"([{"ph":"X","pid":1,"tid":2,"ts":"0.010","dur":"0.090","name":"outer"},)"
             << R"({"ph":"X","pid":1,"tid":2,"ts":"0.020","dur":"0.010","name":"inner"},)"
             << R"({"ph":"X","pid":1,"tid":2,"ts":"0.015","dur":"0.035","name":"python","cat":"python_function"}])";
        ASSERT_TRUE(file.good());
    } else {
        ASSERT_EQ(sqlite3_auto_extension(reinterpret_cast<void (*)(void)>(InstallRawReadGuard)), SQLITE_OK);
    }
    ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(fileId, rank, path));
    auto pool = std::make_shared<Dic::ThreadPool>(1);
    ObservedTraceParser parser(pool);
    unsigned callbacks = 0;
    bool success = false;
    std::string callbackRank, error;
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&](const std::string &currentRank, const std::string &, bool result, const std::string &message) {
            ++callbacks;
            callbackRank = currentRank;
            success = result;
            error = message;
        };
    parser.SetParseEndCallBack(callback);
    EXPECT_TRUE(parser.Parse({source}, rank, "", fileId));
    pool->WaitForAllTasks();
    EXPECT_EQ(callbacks, 1);
    EXPECT_TRUE(success) << error;
    EXPECT_EQ(callbackRank, rank);
    EXPECT_EQ(parser.notifiedRank, rank);
    EXPECT_EQ(parser.notifiedFile, fileId);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rank), ParserStatus::FINISH);
    ASSERT_TRUE(parser.metadataReady);
    ASSERT_EQ(parser.metadata.size(), 1);
    EXPECT_EQ(parser.metadata[0]->metaData.cardId, fileId);
    ASSERT_EQ(parser.metadata[0]->children.size(), 2);
    for (const auto &lane : parser.metadata[0]->children) {
        EXPECT_EQ(lane->metaData.cardId, fileId);
    }
    EXPECT_EQ(parser.metadata[0]->children[0]->metaData.maxDepth, 1);
    EXPECT_EQ(parser.metadata[0]->children[1]->metaData.maxDepth, 2);
    if (phase == "reopen") {
        auto database =
            std::dynamic_pointer_cast<TextTraceDatabase>(DataBaseManager::Instance().GetTraceDatabaseByFileId(fileId));
        ASSERT_NE(database, nullptr);
        auto threads = database->QueryAllThreadMap();
        ASSERT_EQ(threads.size(), 1);
        EXPECT_EQ(TrackInfoManager::Instance().GetTrackId(rank, "1", "2"), threads.begin()->first);
    }
    pool->ShutDown();
}

namespace {
class ProcessDbDatabase : public Dic::Module::FullDb::DbTraceDataBase {
  public:
    explicit ProcessDbDatabase(std::recursive_mutex &mutex) : DbTraceDataBase(mutex) {}
    void OpenMemory() {
        ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
        isOpen = true;
        path = ":memory:";
    }
    bool Open(const std::string &file) { return DbTraceDataBase::OpenDb(file, false); }
    sqlite3 *Handle() { return db; }
};
int DenyDbEvents(void *, int action, const char *table, const char *, const char *, const char *) {
    return action == SQLITE_READ && table != nullptr && std::string(table) == "PYTORCH_API" ? SQLITE_DENY : SQLITE_OK;
}
}

TEST_F(TextImportPipelineTest, NativeSidecarSeparatesResultsAndInvalidatesOnWalChanges) {
    ProcessDbDatabase db(mutex);
    const auto source = Path("profile.0.db");
    ASSERT_TRUE(db.Database::OpenDb(source, false));
    ASSERT_TRUE(db.ExecSql("PRAGMA journal_mode=WAL; CREATE TABLE events(timestamp INTEGER);"
                           "INSERT INTO events VALUES(12),(27)"));
    ASSERT_TRUE(db.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    const auto maximum = [&]() {
        auto stmt = ImportArtifactStore::Prepare(db, "event_time", "SELECT MAX(timestamp) FROM events");
        auto row = stmt ? stmt->ExecuteQuery() : nullptr;
        return row && row->Next() ? row->GetInt32(0) : -1;
    };
    EXPECT_EQ(maximum(), 27);
    ASSERT_TRUE(std::filesystem::exists(directory / "profile.0_mindstudio_insight_cache.db"));
    ASSERT_TRUE(DbSidecar::HasTable(db, "INSIGHT_IMPORT_RESULT_EVENT_TIME"));
    EXPECT_FALSE(DbSidecar::HasTable(db, "INSIGHT_IMPORT_ENTRIES"));
    auto schema = db.CreatPreparedStatement("SELECT COUNT(*) FROM main.sqlite_schema "
                                            "WHERE upper(name) GLOB 'INSIGHT_IMPORT_*' OR type='trigger'");
    auto rows = schema->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt32(0), 0);
    rows.reset();
    schema.reset();
    ProcessDbDatabase writer(mutex);
    ASSERT_TRUE(writer.Database::OpenDb(source, false));
    ASSERT_TRUE(writer.ExecSql("UPDATE events SET timestamp=92 WHERE timestamp=27"));
    EXPECT_EQ(maximum(), 92);
    ASSERT_TRUE(db.ExecSql("BEGIN; UPDATE events SET timestamp=44"));
    EXPECT_EQ(maximum(), 44);
    ASSERT_TRUE(db.ExecSql("ROLLBACK"));
    EXPECT_EQ(maximum(), 92);
}

TEST_F(TextImportPipelineTest, PooledVersionWritePreservesPublishedLanesInReusedWal) {
    const auto path = Path("pooled.db");
    ProcessDbDatabase depth(mutex);
    ProcessDbDatabase version(mutex);
    ASSERT_TRUE(depth.Database::OpenDb(path, false));
    ASSERT_TRUE(depth.ExecSql("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;"
                              "CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,"
                              "endNs INTEGER,depth INTEGER);INSERT INTO PYTORCH_API VALUES(7,0,10,100,NULL);"
                              "CREATE TABLE padding(data);INSERT INTO padding VALUES(zeroblob(1048576));"
                              "PRAGMA wal_checkpoint(RESTART)"));
    ASSERT_TRUE(version.Database::OpenDb(path, false));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(depth, "pooled"));
    ASSERT_TRUE(ImportArtifactStore::HasHostLanes(depth));
    ASSERT_TRUE(DbSidecar::DerivedWrite(version, [&]() { return version.SetDataBaseVersion("42"); }));
    EXPECT_TRUE(ImportArtifactStore::HasHostLanes(version));
    EXPECT_TRUE(ImportArtifactStore::HasHostLanes(depth));
    ASSERT_TRUE(version.ExecSql("UPDATE PYTORCH_API SET endNs=50"));
    EXPECT_FALSE(ImportArtifactStore::HasHostLanes(depth));
}

TEST_F(TextImportPipelineTest, DamagedOrUnrelatedSidecarFallsBackWithoutOverwritingIt) {
    for (const std::string name : {"damaged", "foreign", "blocked"}) {
        const auto cache = Path(name + DbSidecar::SUFFIX);
        if (name == "damaged") {
            std::ofstream(cache) << "not a sqlite file";
        } else if (name == "foreign") {
            ProcessDbDatabase other(mutex);
            ASSERT_TRUE(other.Database::OpenDb(cache, false));
            ASSERT_TRUE(other.ExecSql("CREATE TABLE original(value); INSERT INTO original VALUES('keep')"));
        } else {
            ASSERT_TRUE(std::filesystem::create_directory(cache));
        }
        ProcessDbDatabase db(mutex);
        ASSERT_TRUE(db.Database::OpenDb(Path(name + ".db"), false));
        ASSERT_TRUE(db.ExecSql("CREATE TABLE events(timestamp INTEGER);INSERT INTO events VALUES(31)"));
        ASSERT_TRUE(db.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
        auto query = ImportArtifactStore::Prepare(db, "event_time", "SELECT MAX(timestamp) FROM events");
        auto result = query ? query->ExecuteQuery() : nullptr;
        ASSERT_TRUE(result && result->Next());
        EXPECT_EQ(result->GetInt32(0), 31);
        EXPECT_FALSE(db.CheckTableExist("INSIGHT_IMPORT_RESULT_EVENT_TIME"));
        if (name == "foreign") {
            ProcessDbDatabase other(mutex);
            ASSERT_TRUE(other.Database::OpenDb(cache, false));
            EXPECT_TRUE(other.CheckTableExist("original"));
            EXPECT_FALSE(other.CheckTableExist("CACHE_SOURCE"));
        } else if (name == "damaged") {
            std::string content;
            std::getline(std::ifstream(cache), content);
            EXPECT_EQ(content, "not a sqlite file");
        }
    }
}

TEST_F(TextImportPipelineTest, NativeReopenRecalculatesDepthAfterOfflineEdit) {
    const auto source = Path("ascend_pytorch_profiler_0.db");
    {
        ProcessDbDatabase db(mutex);
        ASSERT_TRUE(db.Database::OpenDb(source, false));
        ASSERT_TRUE(
            db.ExecSql("CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,"
                       "endNs INTEGER,depth INTEGER);INSERT INTO PYTORCH_API VALUES(4294967303,0,10,100,NULL)"));
        ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(db, "first"));
        ASSERT_TRUE(ImportArtifactStore::HasHostLanes(db));
        EXPECT_FALSE(db.CheckTableExist("INSIGHT_IMPORT_RESULT_HOST_LANES"));
        EXPECT_FALSE(db.CheckTableExist("INSIGHT_IMPORT_MANIFEST"));
        EXPECT_FALSE(db.CheckTableExist("INSIGHT_IMPORT_ENTRIES"));
    }
    {
        ProcessDbDatabase writer(mutex);
        ASSERT_TRUE(writer.Database::OpenDb(source, false));
        ASSERT_TRUE(writer.ExecSql("INSERT INTO PYTORCH_API VALUES(4294967303,0,20,30,NULL)"));
    }
    ProcessDbDatabase reopened(mutex);
    ASSERT_TRUE(reopened.Database::OpenDb(source, false));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(reopened, "again"));
    auto stmt = reopened.CreatPreparedStatement("SELECT depth FROM PYTORCH_API WHERE startNs=20");
    ASSERT_TRUE(stmt);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt32(0), 1);
    ASSERT_TRUE(ImportArtifactStore::HasHostLanes(reopened));
}

namespace {
class DbImportReuseTest : public testing::Test {
  protected:
    std::recursive_mutex mutex;
    ProcessDbDatabase database{mutex};

    void SetUp() override { database.OpenMemory(); }
};

TEST_F(DbImportReuseTest, ReuseDoesNotRewriteDepthOrIgnoreChangedInput) {
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,"
                         "endNs INTEGER,depth INTEGER);INSERT INTO PYTORCH_API VALUES(4294967303,0,10,100,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "first"));
    const auto changes = sqlite3_total_changes(database.Handle());
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "again"));
    EXPECT_EQ(sqlite3_total_changes(database.Handle()), changes);
    ASSERT_TRUE(database.ExecSql("INSERT INTO PYTORCH_API VALUES(4294967303,0,20,30,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "changed"));
    auto stmt = database.CreatPreparedStatement("SELECT depth FROM PYTORCH_API WHERE startNs=20");
    ASSERT_NE(stmt, nullptr);
    auto result = stmt->ExecuteQuery();
    ASSERT_TRUE(result && result->Next());
    EXPECT_EQ(result->GetInt64(0), 1);
}

TEST_F(DbImportReuseTest, FirstImportSkipsRewritingNewDepthButResetsExistingDepth) {
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,endNs INTEGER);"
        "INSERT INTO PYTORCH_API VALUES(1,0,1,2);CREATE TABLE DPU_TASK(depth INTEGER);INSERT INTO DPU_TASK VALUES(7);"
        "CREATE TABLE touched(n INTEGER);CREATE TRIGGER watch AFTER UPDATE ON PYTORCH_API "
        "BEGIN INSERT INTO touched VALUES(1); END;"));
    ASSERT_TRUE(database.SetConfigForTesting());
    ASSERT_TRUE(database.IsDatabaseVersionChange());
    database.AddHelperColumnsAndSetStatus();
    auto stmt =
        database.CreatPreparedStatement("SELECT (SELECT COUNT(*) FROM touched),"
                                        "(SELECT depth IS NULL FROM PYTORCH_API),(SELECT depth IS NULL FROM DPU_TASK)");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt32(0), 0);
    EXPECT_EQ(rows->GetInt32(1), 1);
    EXPECT_EQ(rows->GetInt32(2), 1);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
}

TEST_F(DbImportReuseTest, ExistingFullyCoveredDepthIsReplacedWithoutIntermediateNullWrite) {
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,"
        "endNs INTEGER,depth INTEGER);INSERT INTO PYTORCH_API VALUES(1,NULL,1,9,99),(1,0,2,4,99),(1,50003,3,5,99)"));
    ASSERT_TRUE(database.SetConfigForTesting());
    ASSERT_TRUE(database.IsDatabaseVersionChange());
    database.AddHelperColumnsAndSetStatus();
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    auto count = [&]() {
        auto stmt = database.CreatPreparedStatement("SELECT COUNT(*) FROM PYTORCH_API WHERE depth=99");
        auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
        return rows && rows->Next() ? rows->GetInt32(0) : -1;
    };
    EXPECT_EQ(count(), 3);
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "first"));
    EXPECT_EQ(count(), 0);
}

TEST_F(DbImportReuseTest, StringDictionaryPreservesFirstValueAndIsRebuiltAfterReset) {
    database.ClearStringsCache();
    ASSERT_TRUE(database.ExecSql("CREATE TABLE STRING_IDS(id INTEGER,value TEXT);"
                                 "INSERT INTO STRING_IDS VALUES(2,'op-b'),(10,'op-a'),(2,'duplicate')"));
    database.InitStringsCache();
    EXPECT_EQ(database.GetStringCacheValue(database.GetDbPath(), "2"), "op-b");
    EXPECT_EQ(database.GetStringCacheValue(database.GetDbPath(), "99"), "99");
    EXPECT_EQ(database.GetIdListByFuzzNameFromCache(database.GetDbPath(), "op-", true),
        (std::vector<std::string>{"10", "2"}));
    ASSERT_TRUE(database.ExecSql("UPDATE STRING_IDS SET value='replacement' WHERE id=2"));
    database.ClearStringsCache();
    database.InitStringsCache();
    EXPECT_EQ(database.GetStringCacheValue(database.GetDbPath(), "2"), "replacement");
    database.ClearStringsCache();
}

} // namespace

TEST(ImportArtifactProcessTest, DbBuildAndReopen) {
    const char *phaseValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PHASE");
    const char *pathValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PATH");
    if (phaseValue == nullptr || pathValue == nullptr) {
        GTEST_SKIP() << "Requires the subprocess validation runner.";
    }
    const std::string phase(phaseValue);
    ASSERT_TRUE(phase == "build" || phase == "reopen");
    if (phase == "build") {
        sqlite3 *fixture = nullptr;
        ASSERT_EQ(sqlite3_open(pathValue, &fixture), SQLITE_OK);
        const int created = sqlite3_exec(fixture,
            "CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,endNs INTEGER,depth INTEGER);"
            "INSERT INTO PYTORCH_API VALUES(4294967303,0,10,100,NULL),(4294967303,0,20,30,NULL),"
            "(4294967303,50003,15,50,NULL)",
            nullptr, nullptr, nullptr);
        const int closed = sqlite3_close(fixture);
        ASSERT_EQ(created, SQLITE_OK);
        ASSERT_EQ(closed, SQLITE_OK);
    }
    std::recursive_mutex mutex;
    ProcessDbDatabase database(mutex);
    ASSERT_TRUE(database.Open(pathValue));
    if (phase == "reopen") {
        ASSERT_EQ(phase, "reopen");
        sqlite3_set_authorizer(database.Handle(), DenyDbEvents, nullptr);
    }
    const int initialChanges = sqlite3_total_changes(database.Handle());
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "current-file"));
    if (phase == "reopen") {
        EXPECT_EQ(sqlite3_total_changes(database.Handle()), initialChanges);
    }
    auto stmt = ImportArtifactStore::Prepare(database, "pytorch_summary",
        "SELECT type,MAX(depth)+1 AS maxDepth,MIN(startNs),MAX(endNs) FROM PYTORCH_API GROUP BY type ORDER BY type");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint32(1), 2);
    EXPECT_EQ(rows->GetUint64(2), 10);
    EXPECT_EQ(rows->GetUint64(3), 100);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint32(1), 1);
    EXPECT_EQ(rows->GetUint64(2), 15);
    EXPECT_EQ(rows->GetUint64(3), 50);
    EXPECT_FALSE(rows->Next());
    rows.reset();
    stmt.reset();
    const std::string currentFile = phase == "build" ? "old-db-session" : "new-db-session";
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metadata;
    ASSERT_TRUE(database.QueryHostMetadata(currentFile, metadata));
    ASSERT_EQ(metadata.size(), 1);
    EXPECT_EQ(metadata[0]->metaData.cardId, currentFile);
    ASSERT_EQ(metadata[0]->children.size(), 2);
    const auto &python = metadata[0]->children[0];
    EXPECT_EQ(python->metaData.cardId, currentFile);
    EXPECT_EQ(python->metaData.threadId, "python_stack:4294967303");
    EXPECT_EQ(python->metaData.maxDepth, 1);
    const auto &thread = metadata[0]->children[1];
    EXPECT_EQ(thread->metaData.cardId, currentFile);
    EXPECT_EQ(thread->metaData.threadId, "7");
    ASSERT_EQ(thread->children.size(), 1);
    EXPECT_EQ(thread->children[0]->metaData.cardId, currentFile);
    EXPECT_EQ(thread->children[0]->metaData.threadId, "pytorch");
    EXPECT_EQ(thread->children[0]->metaData.maxDepth, 2);
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
    ASSERT_TRUE(DbSidecar::DerivedWrite(database, [&]() { return database.SetDataBaseVersion(); }));
}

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
#include <cstdlib>
#include "ConstantDefs.h"
#include "ImportArtifactStore.h"
#include "LaneBlocks.h"

using namespace Dic;
using namespace Dic::Module;
using namespace Dic::Module::Timeline;

namespace {
class ArtifactDatabase : public Database {
  public:
    explicit ArtifactDatabase(std::recursive_mutex &mutex) : Database(mutex) {}
    void Open(const std::string &file = ":memory:") {
        ASSERT_EQ(sqlite3_open(file.c_str(), &db), SQLITE_OK);
        isOpen = true;
        path = file;
    }
    sqlite3 *Handle() { return db; }
};

int DenySourceRead(void *, int action, const char *table, const char *, const char *, const char *) {
    return action == SQLITE_READ && table != nullptr &&
            (std::string(table) == "events" || std::string(table) == "slice")
        ? SQLITE_DENY
        : SQLITE_OK;
}

constexpr const char *MAX_TIMESTAMP_SQL = "SELECT MAX(timestamp) AS maximum FROM events";

int64_t Maximum(Database &database, const std::string &sql = MAX_TIMESTAMP_SQL) {
    auto stmt = ImportArtifactStore::Prepare(database, "event_summary", sql);
    EXPECT_NE(stmt, nullptr);
    if (stmt == nullptr) {
        return -1;
    }
    auto result = stmt->ExecuteQuery();
    EXPECT_NE(result, nullptr);
    if (result == nullptr || !result->Next()) {
        return -1;
    }
    return result->GetInt64(0);
}

void ExpectCachedMaximum(ArtifactDatabase &database, int64_t expected, const std::string &sql = MAX_TIMESTAMP_SQL) {
    ASSERT_EQ(sqlite3_set_authorizer(database.Handle(), DenySourceRead, nullptr), SQLITE_OK);
    EXPECT_EQ(Maximum(database, sql), expected);
    ASSERT_EQ(sqlite3_set_authorizer(database.Handle(), nullptr, nullptr), SQLITE_OK);
}

class ImportArtifactStoreTest : public testing::Test {
  protected:
    std::recursive_mutex mutex;
    ArtifactDatabase database{mutex};

    void SetUp() override { database.Open(); }
    void PrepareCategoryTables();
};

TEST_F(ImportArtifactStoreTest, CompletedResultDoesNotReadSourceAgain) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12),(27)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database), 27);
    ExpectCachedMaximum(database, 27);
}

TEST_F(ImportArtifactStoreTest, AnalyzedDatabaseDoesNotInstallWatchersOnSqliteStatistics) {
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12),(27); ANALYZE"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database), 27);
    ExpectCachedMaximum(database, 27);
}

void ImportArtifactStoreTest::PrepareCategoryTables() {
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE events(timestamp INTEGER);INSERT INTO events VALUES(42);"
        "CREATE TABLE TASK(connectionId INTEGER,globalTaskId INTEGER);"
        "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER,waitNs INTEGER);"
        "CREATE TABLE COMMUNICATION_OP(connectionId INTEGER,waitNs INTEGER);"
        "CREATE TABLE CANN_API(connectionId INTEGER);CREATE TABLE CONNECTION_IDS(id INTEGER,connectionId INTEGER);"
        "CREATE TABLE PYTORCH_API(connectionId INTEGER,name INTEGER);CREATE TABLE STRING_IDS(id INTEGER,value "
        "TEXT);"
        "CREATE TABLE MSTX_EVENTS(connectionId INTEGER);INSERT INTO CANN_API VALUES(7);"
        "INSERT INTO COMMUNICATION_OP VALUES(7,NULL)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    ASSERT_EQ(Maximum(database), 42);
}

TEST_F(ImportArtifactStoreTest, ConnectionCategoryCreationOnlyAcknowledgesItsOwnSchemaChange) {
    ASSERT_NO_FATAL_FAILURE(PrepareCategoryTables());
    ASSERT_TRUE(ImportArtifactStore::CreateConnectionCategories(database));
    EXPECT_TRUE(ImportArtifactStore::IsCurrent(database));
    EXPECT_EQ(Maximum(database, "SELECT MAX(connectionId) FROM connectionCats"), 7);
    ExpectCachedMaximum(database, 42);
}

TEST_F(ImportArtifactStoreTest, ConnectionCategoryCreationPreservesUnrelatedSchemaChanges) {
    ASSERT_NO_FATAL_FAILURE(PrepareCategoryTables());
    ASSERT_TRUE(database.ExecSql("CREATE INDEX time_idx ON events(timestamp)"));
    ASSERT_TRUE(ImportArtifactStore::CreateConnectionCategories(database));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(database));
    EXPECT_EQ(Maximum(database, "SELECT MAX(connectionId) FROM connectionCats"), 7);
}

TEST_F(ImportArtifactStoreTest, MonitorReusesCompletedLanesAndIndexesOnlyTheOpenedCard) {
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE TASK(globalTaskId INTEGER,depth INTEGER); INSERT INTO TASK VALUES(7,2);"
                         "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER,waitNs INTEGER);"
                         "INSERT INTO COMPUTE_TASK_INFO(rowid,globalTaskId,waitNs) VALUES(65536,7,42);"
                         "CREATE TABLE COMMUNICATION_OP(waitNs INTEGER);CREATE TABLE connectionCats(id INTEGER);"
                         "CREATE TABLE OVERLAP_ANALYSIS(id INTEGER)"));
    ASSERT_TRUE(LaneBlocks::Prepare(database));
    for (const auto &unit : DB_STATUS_LIST) {
        ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(unit, FINISH_STATUS));
    }
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(LaneBlocks::status, FINISH_STATUS));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(GRAPH_CONNECTION_CATEGORY, FINISH_STATUS));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OVERLAP_ANALYSIS_SOURCE, OVERLAP_ANALYSIS_SOURCE_LOCAL));
    ASSERT_TRUE(ImportArtifactStore::AcknowledgeDepth(database));
    const auto indexSql =
        "SELECT waitNs FROM COMPUTE_TASK_INFO INDEXED BY MSI_COMPUTE_GLOBAL_TASK_ID WHERE globalTaskId=7";
    ImportArtifactStore::EnsureMonitorTaskIndex(database);
    EXPECT_FALSE(database.CreatPreparedStatement(indexSql));
    database.SetDbPath("msmonitor_123_20261219153857689_0.db");
    ASSERT_TRUE(ImportArtifactStore::CanReuseMonitorImport(database));
    ImportArtifactStore::EnsureMonitorTaskIndex(database);
    EXPECT_TRUE(ImportArtifactStore::CanReuseMonitorImport(database));
    auto stmt = database.CreatPreparedStatement(indexSql);
    ASSERT_TRUE(stmt);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt64(0), 42);
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(WAIT_TIME_UNIT, NOT_FINISH_STATUS));
    EXPECT_FALSE(ImportArtifactStore::CanReuseMonitorImport(database));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(WAIT_TIME_UNIT, FINISH_STATUS));
    ASSERT_TRUE(database.ExecSql("INSERT INTO TASK VALUES(8,NULL)"));
    EXPECT_FALSE(ImportArtifactStore::CanReuseMonitorImport(database));
}

TEST_F(ImportArtifactStoreTest, BackgroundOutputsPreserveMetadataButSourceEditsInvalidateIt) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(42);"
                                 "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER,waitNs INTEGER);"
                                 "INSERT INTO COMPUTE_TASK_INFO VALUES(1,NULL);"
                                 "CREATE TABLE COMMUNICATION_OP(groupName TEXT,waitNs INTEGER);"
                                 "INSERT INTO COMMUNICATION_OP VALUES('first',NULL);"
                                 "CREATE TABLE OVERLAP_ANALYSIS(id INTEGER);CREATE TABLE connectionCats(cat TEXT)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    ASSERT_EQ(Maximum(database), 42);
    ASSERT_TRUE(
        database.ExecSql("UPDATE COMPUTE_TASK_INFO SET waitNs=9;UPDATE COMMUNICATION_OP SET waitNs=5;"
                         "INSERT INTO OVERLAP_ANALYSIS VALUES(1);INSERT INTO connectionCats VALUES('HostToDevice')"));
    ExpectCachedMaximum(database, 42);
    EXPECT_EQ(Maximum(database, "SELECT MAX(waitNs) FROM COMMUNICATION_OP"), 5);
    ASSERT_TRUE(database.ExecSql("UPDATE COMMUNICATION_OP SET waitNs=10"));
    EXPECT_EQ(Maximum(database, "SELECT MAX(waitNs) FROM COMMUNICATION_OP"), 10);
    EXPECT_TRUE(ImportArtifactStore::IsCurrent(database));
    ASSERT_TRUE(database.ExecSql("UPDATE COMMUNICATION_OP SET groupName='next',waitNs=11"));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(database));
    EXPECT_EQ(Maximum(database), 42);
    ASSERT_TRUE(database.ExecSql("UPDATE COMPUTE_TASK_INFO SET globalTaskId=2"));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(database));
}

TEST_F(ImportArtifactStoreTest, MutationInvalidatesDepthAndDependentMetadata) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE slice(timestamp INTEGER); INSERT INTO slice VALUES(12)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    const std::string sql = "SELECT MAX(timestamp) FROM slice";
    EXPECT_EQ(Maximum(database, sql), 12);
    ASSERT_TRUE(database.ExecSql("INSERT INTO slice VALUES(90)"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    ASSERT_TRUE(ImportArtifactStore::AcknowledgeDepth(database));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database, sql), 90);
    ExpectCachedMaximum(database, 90, sql);
}

TEST_F(ImportArtifactStoreTest, RolledBackMutationKeepsOriginalArtifact) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database), 12);
    ASSERT_TRUE(database.ExecSql("BEGIN; INSERT INTO events VALUES(90); ROLLBACK"));
    EXPECT_TRUE(ImportArtifactStore::IsCurrent(database));
    ExpectCachedMaximum(database, 12);
}

TEST_F(ImportArtifactStoreTest, MetadataMutationAndIndexCreationDoNotInvalidateDepth) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE slice(timestamp INTEGER); INSERT INTO slice VALUES(12);"
                                 "CREATE TABLE thread(name TEXT); INSERT INTO thread VALUES('old')"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database, "SELECT MAX(timestamp) FROM slice"), 12);
    ASSERT_TRUE(database.ExecSql("UPDATE thread SET name='new'; CREATE INDEX slice_ts ON slice(timestamp)"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    auto stmt = ImportArtifactStore::Prepare(database, "event_summary", "SELECT name FROM thread");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetString(0), "new");
}

TEST_F(ImportArtifactStoreTest, DepthAlgorithmAndSourceSchemaChangesInvalidateDepth) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE slice(timestamp INTEGER); INSERT INTO slice VALUES(12)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database, "SELECT MAX(timestamp) FROM slice"), 12);
    ASSERT_TRUE(database.ExecSql("UPDATE INSIGHT_IMPORT_MANIFEST SET depth_version=0"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    ASSERT_TRUE(ImportArtifactStore::AcknowledgeDepth(database));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    ASSERT_TRUE(database.ExecSql("ALTER TABLE slice ADD COLUMN group_id TEXT"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
}

TEST_F(ImportArtifactStoreTest, DerivedDepthUpdatesOnlyInvalidateMetadataButInputUpdatesInvalidateDepth) {
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE slice(timestamp INTEGER,depth INTEGER); INSERT INTO slice VALUES(12,0)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database, "SELECT MAX(depth) FROM slice"), 0);
    ASSERT_TRUE(database.ExecSql("UPDATE slice SET depth=42"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database, "SELECT MAX(depth) FROM slice"), 42);
    ASSERT_TRUE(database.ExecSql("UPDATE slice SET timestamp=13"));
    ASSERT_TRUE(ImportArtifactStore::InvalidateDepthIfChanged(database));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
}

TEST_F(ImportArtifactStoreTest, ReopensLegacyMstxMetadataUnderReadableName) {
    // The legacy table name depends on the exact SQL, including whitespace.
    const std::string sql = "select coalesce(b.value, 'MSTX') as name, a.globalTid, a.domainId as type, "
                            "COALESCE(MAX(a.depth) + 1, 0) as maxDepth "
                            "from MSTX_EVENTS a left join STRING_IDS b on a.domainId = b.id "
                            "group by a.globalTid, a.domainId order by a.globalTid, a.domainId";
    ASSERT_TRUE(database.ExecSql("CREATE TABLE MSTX_EVENTS(globalTid INTEGER,domainId INTEGER,depth INTEGER);"
                                 "CREATE TABLE STRING_IDS(id INTEGER,value TEXT);"
                                 "INSERT INTO MSTX_EVENTS VALUES(42,7,2),(42,7,4);"
                                 "INSERT INTO STRING_IDS VALUES(7,'training')"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    ASSERT_TRUE(ImportArtifactStore::AcknowledgeDepth(database));
    ASSERT_TRUE(database.ExecSql("ALTER TABLE INSIGHT_IMPORT_MANIFEST RENAME TO tmp_manifest;"
                                 "ALTER TABLE tmp_manifest RENAME TO insight_import_manifest;"
                                 "ALTER TABLE INSIGHT_IMPORT_ENTRIES RENAME TO tmp_entries;"
                                 "ALTER TABLE tmp_entries RENAME TO insight_import_entries;"
                                 "CREATE TABLE insight_import_result_3e4e4aa675ed119 AS " +
        sql));
    auto entry = database.CreatPreparedStatement(
        "INSERT INTO INSIGHT_IMPORT_ENTRIES VALUES('insight_import_result_3e4e4aa675ed119',?)");
    ASSERT_TRUE(entry && entry->Execute("1:" + sql));
    ASSERT_TRUE(database.ExecSql(
        "UPDATE INSIGHT_IMPORT_MANIFEST SET schema_version=(SELECT schema_version FROM pragma_schema_version)"));
    auto stmt = ImportArtifactStore::Prepare(database, "MSTX_EVENTS", sql);
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetString("name"), "training");
    EXPECT_EQ(rows->GetInt64("globalTid"), 42);
    EXPECT_EQ(rows->GetInt64("type"), 7);
    EXPECT_EQ(rows->GetInt64("maxDepth"), 5);
    EXPECT_FALSE(rows->Next());
    EXPECT_TRUE(database.CheckTableExist("INSIGHT_IMPORT_MANIFEST"));
    EXPECT_TRUE(database.CheckTableExist("INSIGHT_IMPORT_ENTRIES"));
    EXPECT_TRUE(database.CheckTableExist("INSIGHT_IMPORT_RESULT_HOST_METADATA"));
    EXPECT_FALSE(database.CheckTableExist("insight_import_result_3e4e4aa675ed119"));
    auto schema = database.CreatPreparedStatement("PRAGMA table_info(INSIGHT_IMPORT_RESULT_HOST_METADATA)");
    ASSERT_NE(schema, nullptr);
    auto columns = schema->ExecuteQuery();
    for (const auto *type : {"TEXT", "TEXT", "INTEGER", "TEXT", "INTEGER"}) {
        ASSERT_TRUE(columns && columns->Next());
        EXPECT_EQ(columns->GetString("type"), type);
    }
    EXPECT_FALSE(columns->Next());
    columns.reset();
    schema.reset();
    auto other = ImportArtifactStore::Prepare(database, "OSRT_API", "SELECT 'OS Runtime API',42,'OSRT_API',1");
    ASSERT_NE(other, nullptr);
    auto osrt = other->ExecuteQuery();
    ASSERT_TRUE(osrt && osrt->Next());
    EXPECT_EQ(osrt->GetString(0), "OS Runtime API");
    EXPECT_FALSE(osrt->Next());
    stmt = ImportArtifactStore::Prepare(database, "MSTX_EVENTS", sql);
    ASSERT_TRUE(stmt);
    rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetString(0), "training");
    EXPECT_FALSE(rows->Next());
    EXPECT_TRUE(ImportArtifactStore::IsCurrent(database));
    ASSERT_TRUE(database.ExecSql("INSERT INTO MSTX_EVENTS VALUES(42,7,8)"));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(database));
    ASSERT_TRUE(ImportArtifactStore::AcknowledgeDepth(database));
    EXPECT_FALSE(database.CheckTableExist("INSIGHT_IMPORT_RESULT_HOST_METADATA"));
}

TEST_F(ImportArtifactStoreTest, ExistingInputTableIsNotReplacedByNamedSummary) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12);"
                                 "CREATE TABLE INSIGHT_IMPORT_RESULT_EVENT_SUMMARY(original TEXT);"
                                 "INSERT INTO INSIGHT_IMPORT_RESULT_EVENT_SUMMARY VALUES('keep')"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database), 12);
    auto stmt = database.CreatPreparedStatement("SELECT original FROM INSIGHT_IMPORT_RESULT_EVENT_SUMMARY");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetString(0), "keep");
}

TEST_F(ImportArtifactStoreTest, ParametersAndQueryAlgorithmsAreNotInterchanged) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12),(27),(90)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    const std::string sql = "SELECT MAX(timestamp) AS maximum FROM events WHERE timestamp < ?";
    for (const auto &bound : {"20", "40", "100"}) {
        auto stmt = ImportArtifactStore::Prepare(database, "event_summary", sql, {bound});
        ASSERT_NE(stmt, nullptr);
        auto result = stmt->ExecuteQuery();
        ASSERT_NE(result, nullptr);
        ASSERT_TRUE(result->Next());
        EXPECT_EQ(result->GetInt64(0), std::string(bound) == "20" ? 12 : std::string(bound) == "40" ? 27 : 90);
    }
    EXPECT_EQ(Maximum(database, "SELECT MIN(timestamp) AS minimum FROM events"), 12);
    EXPECT_EQ(Maximum(database), 90);
    sqlite3_set_authorizer(database.Handle(), DenySourceRead, nullptr);
    auto cached = ImportArtifactStore::Prepare(database, "event_summary", sql, {"40"});
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
    ASSERT_NE(cached, nullptr);
    auto rows = cached->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt64(0), 27);
    EXPECT_TRUE(database.CheckTableExist("INSIGHT_IMPORT_RESULT_EVENT_SUMMARY_DEVICE_40"));
}

TEST_F(ImportArtifactStoreTest, EmptyResultIsCompleteAndReusable) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    const std::string sql = "SELECT timestamp FROM events WHERE timestamp > 0";
    {
        auto stmt = ImportArtifactStore::Prepare(database, "event_summary", sql);
        ASSERT_NE(stmt, nullptr);
        auto result = stmt->ExecuteQuery();
        ASSERT_NE(result, nullptr);
        EXPECT_FALSE(result->Next());
        EXPECT_EQ(result->GetErrorCode(), SQLITE_DONE);
    }
    sqlite3_set_authorizer(database.Handle(), DenySourceRead, nullptr);
    auto stmt = ImportArtifactStore::Prepare(database, "event_summary", sql);
    ASSERT_NE(stmt, nullptr);
    auto result = stmt->ExecuteQuery();
    ASSERT_NE(result, nullptr);
    EXPECT_FALSE(result->Next());
    EXPECT_EQ(result->GetErrorCode(), SQLITE_DONE);
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
}

TEST_F(ImportArtifactStoreTest, FailedMaterializationDoesNotPublishPartialEntry) {
    ASSERT_TRUE(database.ExecSql("CREATE TABLE events(timestamp INTEGER); INSERT INTO events VALUES(12)"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(Maximum(database), 12);
    int writes = 0;
    sqlite3_set_authorizer(
        database.Handle(),
        [](void *count, int action, const char *name, const char *value, const char *, const char *) {
            if (action == SQLITE_TRANSACTION ||
                (action == SQLITE_PRAGMA && value && std::string(name) == "synchronous")) {
                ++*static_cast<int *>(count);
            }
            return SQLITE_OK;
        },
        &writes);
    ASSERT_EQ(ImportArtifactStore::Prepare(database, "event_summary", "SELECT nonexistent FROM events"), nullptr);
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
    EXPECT_EQ(writes, 0);
    EXPECT_EQ(Maximum(database), 12);
    ASSERT_TRUE(database.ExecSql("UPDATE INSIGHT_IMPORT_MANIFEST SET depth_dirty=1,dirty=0"));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(database));
    EXPECT_TRUE(database.ExecSql("BEGIN; ROLLBACK"));
}

int ExitBeforePublicationCommit(void *, int action, const char *table, const char *, const char *, const char *) {
    if (action == SQLITE_INSERT && table != nullptr && std::string(table) == "INSIGHT_IMPORT_ENTRIES") {
        std::_Exit(0);
    }
    return SQLITE_OK;
}
}

TEST(ImportArtifactStoreProcessTest, SeparateProcessReopenAndInterruptedPublication) {
    const char *phaseValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PHASE");
    const char *pathValue = std::getenv("MSINSIGHT_ARTIFACT_TEST_PATH");
    if (phaseValue == nullptr || pathValue == nullptr) {
        GTEST_SKIP() << "Opt-in subprocess fixture.";
    }
    const std::string phase(phaseValue);
    std::recursive_mutex mutex;
    ArtifactDatabase database(mutex);
    database.Open(pathValue);
    ASSERT_TRUE(database.ExecSql("PRAGMA journal_mode=WAL"));
    if (phase == "build") {
        ASSERT_TRUE(database.ExecSql("CREATE TABLE slice(timestamp INTEGER); INSERT INTO slice VALUES(12),(27)"));
        ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
        EXPECT_EQ(Maximum(database, "SELECT MAX(timestamp) FROM slice"), 27);
    } else if (phase == "interrupt") {
        sqlite3_set_authorizer(database.Handle(), ExitBeforePublicationCommit, nullptr);
        Maximum(database, "SELECT MIN(timestamp) FROM slice");
        FAIL() << "Expected hard process exit during publication.";
    } else {
        ASSERT_EQ(phase, "reopen");
        ASSERT_TRUE(ImportArtifactStore::IsCurrent(database));
        {
            auto stmt = database.CreatPreparedStatement("SELECT COUNT(*) FROM INSIGHT_IMPORT_ENTRIES");
            auto rows = stmt->ExecuteQuery();
            ASSERT_TRUE(rows->Next());
            EXPECT_EQ(rows->GetInt32(0), 1); // 中断后未留下结果表或缓存条目。
        }
        ExpectCachedMaximum(database, 27, "SELECT MAX(timestamp) FROM slice");
        EXPECT_EQ(Maximum(database, "SELECT MIN(timestamp) FROM slice"), 12);
    }
}

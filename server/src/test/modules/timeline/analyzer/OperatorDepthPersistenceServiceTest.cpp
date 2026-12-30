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

#include <functional>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <optional>
#include <string_view>

#include <gtest/gtest.h>

#include "ConstantDefs.h"
#include "DbTraceDataBase.h"
#include "ImportArtifactStore.h"
#include "ImportMemoryBudget.h"
#include "OperatorDepthPersistenceService.h"
#include "LaneBlocks.h"
#include "ParserStatusManager.h"
#include "TraceDatabaseHelper.h"
#include "TextTraceDatabase.h"

using namespace Dic;
using namespace Dic::Module;
using namespace Dic::Module::Timeline;

namespace {
class TestTextDatabase : public TextTraceDatabase {
  public:
    explicit TestTextDatabase(std::recursive_mutex &sqlMutex) : TextTraceDatabase(sqlMutex) {}

    void SetDbPtr(sqlite3 *dbPtr) {
        isOpen = true;
        db = dbPtr;
        path = ":memory:";
    }

    bool StartImmediateTransaction() override {
        startedImmediateTransaction = true;
        return TextTraceDatabase::StartImmediateTransaction();
    }

    bool HasStartedImmediateTransaction() const { return startedImmediateTransaction; }

  private:
    bool startedImmediateTransaction = false;
};

class TestDbTraceDatabase : public FullDb::DbTraceDataBase {
  public:
    explicit TestDbTraceDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}

    void SetDbPtr(sqlite3 *dbPtr) {
        isOpen = true;
        db = dbPtr;
        path = ":memory:";
    }
    sqlite3 *Handle() { return db; }
};

class OperatorDepthPersistenceServiceAccessor : public OperatorDepthPersistenceService {
  public:
    static bool Run(Database &database, const PersistenceWork &work, const PersistenceWork &publish = {}) {
        return RunWithStatusAndTransaction(database, work, publish);
    }
};

sqlite3 *OpenInMemoryDatabase() {
    sqlite3 *db = nullptr;
    EXPECT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    return db;
}

uint64_t QueryRowCount(sqlite3 *db, const std::string &tableName) {
    sqlite3_stmt *stmt = nullptr;
    const std::string sql = "SELECT COUNT(*) FROM " + tableName;
    EXPECT_EQ(sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr), SQLITE_OK);
    EXPECT_EQ(sqlite3_step(stmt), SQLITE_ROW);
    uint64_t count = static_cast<uint64_t>(sqlite3_column_int64(stmt, 0));
    sqlite3_finalize(stmt);
    return count;
}

void CreateTextSliceTable(TestTextDatabase &database) {
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE slice(id INTEGER PRIMARY KEY, timestamp INTEGER, end_time INTEGER, depth INTEGER, "
        "track_id INTEGER, cat TEXT, group_id TEXT);"));
}

void InsertTextSlice(TestTextDatabase &database, uint64_t id, uint64_t timestamp, uint64_t endTime, uint64_t trackId,
    const std::string &cat = "", const std::string &groupId = "") {
    auto stmt = database.CreatPreparedStatement(
        "INSERT INTO slice(id, timestamp, end_time, depth, track_id, cat, group_id) VALUES (?, ?, ?, 99, ?, ?, ?);");
    ASSERT_NE(stmt, nullptr);
    ASSERT_TRUE(stmt->Execute(id, timestamp, endTime, trackId,
        cat.empty() ? std::optional<std::string>{} : std::optional<std::string>{cat}, groupId));
}

uint32_t QueryTextDepth(sqlite3 *db, uint64_t id) {
    sqlite3_stmt *stmt = nullptr;
    EXPECT_EQ(sqlite3_prepare_v2(db, "SELECT depth FROM slice WHERE id = ?", -1, &stmt, nullptr), SQLITE_OK);
    EXPECT_EQ(sqlite3_bind_int64(stmt, 1, static_cast<sqlite3_int64>(id)), SQLITE_OK);
    EXPECT_EQ(sqlite3_step(stmt), SQLITE_ROW);
    uint32_t depth = static_cast<uint32_t>(sqlite3_column_int64(stmt, 0));
    sqlite3_finalize(stmt);
    return depth;
}

void CreateDbDepthTables(TestDbTraceDatabase &database) {
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE TASK(startNs INTEGER, endNs INTEGER, deviceId INTEGER, streamId INTEGER, "
        "connectionId INTEGER, depth INTEGER);"
        "CREATE TABLE CANN_API(startNs INTEGER, endNs INTEGER, globalTid INTEGER, type INTEGER, depth INTEGER);"
        "CREATE TABLE PYTORCH_API(startNs INTEGER, endNs INTEGER, globalTid INTEGER, type INTEGER, depth INTEGER);"
        "CREATE TABLE MSTX_EVENTS(startNs INTEGER, endNs INTEGER, globalTid INTEGER, domainId INTEGER, "
        "connectionId INTEGER, depth INTEGER);"
        "CREATE TABLE DPU_TASK(startNs INTEGER, endNs INTEGER, globalTid INTEGER, dpuDeviceId INTEGER, "
        "streamId INTEGER, depth INTEGER);"));
}

uint32_t QueryDbDepth(sqlite3 *db, const std::string &tableName, uint64_t rowId) {
    sqlite3_stmt *stmt = nullptr;
    const std::string sql = "SELECT depth FROM " + tableName + " WHERE ROWID = ?";
    EXPECT_EQ(sqlite3_prepare_v2(db, sql.c_str(), -1, &stmt, nullptr), SQLITE_OK);
    EXPECT_EQ(sqlite3_bind_int64(stmt, 1, static_cast<sqlite3_int64>(rowId)), SQLITE_OK);
    EXPECT_EQ(sqlite3_step(stmt), SQLITE_ROW);
    uint32_t depth = static_cast<uint32_t>(sqlite3_column_int64(stmt, 0));
    sqlite3_finalize(stmt);
    return depth;
}
}

TEST(WaitTimePersistenceTest, ResetDuringWriteRollsBackAndAllowsRetry) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE TASK(deviceId,startNs,endNs,globalTaskId,connectionId);"
                                 "INSERT INTO TASK VALUES(0,1,3,1,1),(0,8,9,2,2);"
                                 "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId,waitNs);"
                                 "INSERT INTO COMPUTE_TASK_INFO VALUES(1,NULL),(2,NULL);"
                                 "CREATE TABLE COMMUNICATION_OP(connectionId,startNs,endNs,waitNs)"));
    const auto before = sqlite3_total_changes(db);
    EXPECT_FALSE(database.UpdateWaitTime([&] { return sqlite3_total_changes(db) > before; }));
    EXPECT_GT(sqlite3_total_changes(db), before);
    EXPECT_TRUE(sqlite3_get_autocommit(db));
    EXPECT_EQ(QueryRowCount(db, "COMPUTE_TASK_INFO WHERE waitNs IS NULL"), 2U);
    ASSERT_TRUE(database.UpdateWaitTime());
    EXPECT_EQ(QueryRowCount(db, "COMPUTE_TASK_INFO WHERE globalTaskId=2 AND waitNs=5"), 1U);
}

TEST(WaitTimePersistenceTest, KeepsDeviceHistoryAcrossBatchesAndRollsBackFailedBatch) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE TASK(deviceId INTEGER, startNs INTEGER, endNs INTEGER, globalTaskId INTEGER, connectionId "
        "INTEGER);"
        "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER, waitNs INTEGER);"
        "CREATE TABLE COMMUNICATION_OP(connectionId INTEGER, startNs INTEGER, endNs INTEGER, waitNs INTEGER);"
        "WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<5001) "
        "INSERT INTO TASK SELECT 0,i*10,i*10+3,i,i FROM seq;"
        "INSERT INTO COMPUTE_TASK_INFO SELECT globalTaskId,-1 FROM TASK;"
        "INSERT INTO TASK VALUES (1,0,0,6000,6000);"
        "INSERT INTO COMMUNICATION_OP VALUES(6000,50012,50014,-1),(5001,50016,50018,-1);"
        "CREATE TRIGGER abort_write BEFORE UPDATE ON COMPUTE_TASK_INFO WHEN NEW.globalTaskId=3 "
        "BEGIN SELECT RAISE(ABORT,'failed batch'); END;"));
    EXPECT_FALSE(database.UpdateWaitTime());
    EXPECT_EQ(QueryRowCount(db, "COMPUTE_TASK_INFO WHERE waitNs=-1"), 5001U);
    ASSERT_TRUE(database.ExecSql("DROP TRIGGER abort_write"));
    ASSERT_TRUE(database.UpdateWaitTime());
    EXPECT_EQ(QueryRowCount(db, "COMPUTE_TASK_INFO WHERE globalTaskId=1 AND waitNs=0"), 1U);
    EXPECT_EQ(QueryRowCount(db, "COMPUTE_TASK_INFO WHERE globalTaskId>1 AND waitNs=7"), 5000U);
    EXPECT_EQ(QueryRowCount(db, "COMMUNICATION_OP WHERE connectionId=6000 AND waitNs=0"), 1U);
    EXPECT_EQ(QueryRowCount(db, "COMMUNICATION_OP WHERE connectionId=5001 AND waitNs=3"), 1U);
}

TEST(OperatorDepthPersistenceServiceTest, LaneBlocksPreserveClosedBoundariesAndRejectIncompletePages) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<10000) "
                                 "INSERT INTO TASK SELECT i,i+2,0,7,i,99 FROM seq;"
                                 "INSERT INTO TASK VALUES (1,2,0,7,10001,99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (1,2,1,3,10001,99);"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    std::vector<SliceDomain> page;
    for (auto point : {3U, 8193U}) {
        page.clear();
        ASSERT_TRUE(LaneBlocks::Read(database, "T:0:7", 0, 0, point, page));
        ASSERT_EQ(page.size(), 3U);
        for (size_t i = 0; i < page.size(); ++i) {
            EXPECT_EQ(page[i].id, point + i - 2);
            EXPECT_EQ(page[i].timestamp, point + i - 2);
            EXPECT_EQ(page[i].endTime, point + i);
            EXPECT_EQ(page[i].depth, QueryDbDepth(db, "TASK", point + i - 2));
        }
    }
    EXPECT_EQ(QueryRowCount(db,
                  "MSI_LANE_BLOCK WHERE seq=0 AND baseTimeNs=1 AND maxEndNs=8194 "
                  "AND instr(events,'deltaNs,durationNs,id,depth\n0,2,1,0\n1,2,2,1\n')=1"),
        1U);
    ASSERT_TRUE(database.ExecSql("UPDATE MSI_LANE_BLOCK SET events=events || '0' WHERE seq=1"));
    EXPECT_FALSE(LaneBlocks::Read(database, "T:0:7", 0, 10000, 0, page));
    ASSERT_EQ(page.size(), 3U);
    EXPECT_EQ(page.front().id, 8191U);
    ASSERT_TRUE(database.ExecSql("DELETE FROM MSI_LANE_BLOCK WHERE seq=1"));
    EXPECT_FALSE(LaneBlocks::Read(database, "T:0:7", 0, 10000, 0, page));
    EXPECT_EQ(page.size(), 3U);
}

TEST(OperatorDepthPersistenceServiceTest, DecimalHostLanesKeepTimestampPrecisionAndRowIdTies) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE PYTORCH_API(startNs TEXT,endNs TEXT,globalTid INTEGER,type INTEGER,depth INTEGER);"
        "INSERT INTO PYTORCH_API VALUES('1778685813276009602','1778685813276009605',7,0,NULL),"
        "('1778685813276009601','1778685813276009603',7,NULL,NULL),"
        "('1778685813276009602','1778685813276009604',7,0,NULL),"
        "('1778685813276009602','1778685813276009604',7,50003,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    std::vector<SliceDomain> rows;
    ASSERT_TRUE(LaneBlocks::Read(database, "P:7", 0, 5, 1778685813276009600ULL, rows));
    ASSERT_EQ(rows.size(), 3U);
    EXPECT_EQ(rows[0].id, 2U);
    EXPECT_EQ(rows[1].id, 1U);
    EXPECT_EQ(rows[2].id, 3U);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 3), 2U);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 4), 0U);
}

TEST(OperatorDepthPersistenceServiceTest, DecimalPythonBlocksPreserveOrderAndRejectMixedWidthBounds) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    database.SetDbPtr(OpenInMemoryDatabase());
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE PYTORCH_API(startNs TEXT,endNs TEXT,globalTid INTEGER,type INTEGER,depth INTEGER);"
        "INSERT INTO PYTORCH_API VALUES('1000000000000000002','1000000000000000007',7,42,0),"
        "('1000000000000000001','1000000000000000003',7,NULL,0),"
        "('1000000000000000002','1000000000000000003',7,50003,0),"
        "('1000000000000000002','1000000000000000009',7,42,0),('1','2',8,42,0);"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    std::vector<SliceDomain> rows;
    EXPECT_FALSE(LaneBlocks::Read(database, "P:8", 0, 9, 0, rows));
    EXPECT_FALSE(LaneBlocks::Read(database, "P:7", 0, 9, 0, rows));
    ASSERT_TRUE(LaneBlocks::Read(database, "P:7", 3, 3, LaneBlocks::minDecimal, rows));
    ASSERT_EQ(rows.size(), 3U);
    EXPECT_EQ(rows[0].id, 2U);
    EXPECT_EQ(rows[1].id, 1U);
    EXPECT_EQ(rows[2].id, 4U);
    EXPECT_EQ(rows[2].endTime, 1000000000000000009ULL);
    rows.clear();
    EXPECT_FALSE(LaneBlocks::Read(database, "K:7", 3, 3, LaneBlocks::minDecimal, rows));
    ASSERT_TRUE(database.ExecSql("CREATE TABLE ENUM_API_TYPE(id INTEGER,name TEXT);"
                                 "INSERT INTO ENUM_API_TYPE VALUES(50003,'trace');"));
    ASSERT_TRUE(LaneBlocks::Read(database, "K:7", 3, 3, LaneBlocks::minDecimal, rows));
    ASSERT_EQ(rows.size(), 1U);
    EXPECT_EQ(rows.front().id, 3U);
    ASSERT_TRUE(database.ExecSql("INSERT INTO ENUM_API_TYPE VALUES(42,'trace')"));
    EXPECT_FALSE(LaneBlocks::Read(database, "K:7", 3, 3, LaneBlocks::minDecimal, rows));
}

TEST(OperatorDepthPersistenceServiceTest, LaneBlocksSeparateSourcesAndKeepCannConnectionIds) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    database.SetDbPtr(OpenInMemoryDatabase());
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("ALTER TABLE CANN_API ADD COLUMN connectionId INTEGER;"
                                 "INSERT INTO CANN_API VALUES(1,8,7,2,0,9876543210),(2,3,7,2,0,45);"
                                 "INSERT INTO MSTX_EVENTS VALUES(2,5,7,2,91,0);"
                                 "INSERT INTO DPU_TASK VALUES(3,9,7,0,2,0),(8,9,8,0,2,0),(1,3,8,0,2,0);"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    std::vector<SliceDomain> rows;
    ASSERT_TRUE(LaneBlocks::Read(database, "C:7:2", 0, 10, 0, rows));
    ASSERT_TRUE(LaneBlocks::Read(database, "M:7:2", 0, 10, 0, rows));
    ASSERT_TRUE(LaneBlocks::Read(database, "D:7:0:2", 0, 10, 0, rows));
    ASSERT_EQ(rows.size(), 4U);
    EXPECT_EQ(rows[0].id, 9876543210ULL);
    EXPECT_EQ(rows[1].id, 45U);
    EXPECT_EQ(rows[1].depth, 1U);
    EXPECT_EQ(rows[2].endTime, 5U);
    EXPECT_EQ(rows[3].endTime, 9U);
    EXPECT_FALSE(LaneBlocks::Read(database, "D:8:0:2", 0, 10, 0, rows));
    ASSERT_TRUE(database.ExecSql("CREATE INDEX cann_tid ON CANN_API(globalTid)"));
    EXPECT_FALSE(LaneBlocks::Read(database, "C:7:2", 0, 10, 0, rows));
    for (const std::string op : {"DELETE", "INSERT"}) {
        ASSERT_TRUE(database.ExecSql("CREATE TRIGGER deny BEFORE " + op +
            " ON MSI_LANE_BLOCK "
            "BEGIN SELECT RAISE(ABORT,'blocked'); END; UPDATE MSTX_EVENTS SET depth=99;"));
        ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
        ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
        EXPECT_TRUE(database.CheckValueFromStatusInfoTable(LaneBlocks::status, NOT_FINISH_STATUS));
        EXPECT_FALSE(LaneBlocks::Read(database, "M:7:2", 0, 10, 0, rows));
        ASSERT_TRUE(database.ExecSql("DROP TRIGGER deny"));
    }
}

TEST(OperatorDepthPersistenceServiceTest, FinishStatusSkipsRecalculation) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    database.SetDbPtr(OpenInMemoryDatabase());
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    bool called = false;

    EXPECT_TRUE(OperatorDepthPersistenceServiceAccessor::Run(database, [&called]() {
        called = true;
        return true;
    }));
    EXPECT_FALSE(called);
}

TEST(OperatorDepthPersistenceServiceTest, MissingStatusRunsCalculation) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    database.SetDbPtr(OpenInMemoryDatabase());
    bool called = false;

    EXPECT_TRUE(OperatorDepthPersistenceServiceAccessor::Run(database, [&database, &called]() {
        called = true;
        EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
        return true;
    }));
    EXPECT_TRUE(called);
    EXPECT_TRUE(database.HasStartedImmediateTransaction());
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, FailureRollsBackDepthAndKeepsNotFinish) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE depth_updates(id INTEGER PRIMARY KEY, depth INTEGER);"));

    EXPECT_FALSE(OperatorDepthPersistenceServiceAccessor::Run(database, [&database]() {
        EXPECT_TRUE(database.ExecSql("INSERT INTO depth_updates VALUES (1, 3);"));
        return false;
    }));
    EXPECT_EQ(QueryRowCount(db, "depth_updates"), 0);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    EXPECT_FALSE(OperatorDepthPersistenceServiceAccessor::Run(
        database, [&] { return database.ExecSql("INSERT INTO depth_updates VALUES (1, 3)"); },
        []() -> bool { throw std::bad_alloc(); }));
    EXPECT_EQ(QueryRowCount(db, "depth_updates"), 0);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, NotFinishStatusRetriesAllWorkAfterRollback) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE depth_updates(id INTEGER PRIMARY KEY, depth INTEGER);"));
    uint32_t attempts = 0;

    EXPECT_FALSE(OperatorDepthPersistenceServiceAccessor::Run(database, [&database, &attempts]() {
        ++attempts;
        EXPECT_TRUE(database.ExecSql("INSERT INTO depth_updates VALUES (1, 3);"));
        return false;
    }));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    EXPECT_TRUE(OperatorDepthPersistenceServiceAccessor::Run(database, [&database, &attempts]() {
        ++attempts;
        return database.ExecSql("INSERT INTO depth_updates VALUES (1, 7);");
    }));

    EXPECT_EQ(attempts, 2);
    EXPECT_EQ(QueryRowCount(db, "depth_updates"), 1);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, SuccessfulTransactionMarksFinishAfterCommit) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE depth_updates(id INTEGER PRIMARY KEY, depth INTEGER);"));

    EXPECT_TRUE(OperatorDepthPersistenceServiceAccessor::Run(database, [&database]() {
        EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
        return database.ExecSql("INSERT INTO depth_updates VALUES (1, 3);");
    }));
    EXPECT_EQ(QueryRowCount(db, "depth_updates"), 1);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, TextEmptyOrMissingOptionalTablesComplete) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    database.SetDbPtr(OpenInMemoryDatabase());

    EXPECT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, DbEmptyOrMissingOptionalTablesComplete) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    database.SetDbPtr(OpenInMemoryDatabase());

    EXPECT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, TextOrdinaryAndPythonStackUseIndependentDepthSpaces) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    InsertTextSlice(database, 1, 0, 10, 7);
    InsertTextSlice(database, 2, 1, 9, 7);
    InsertTextSlice(database, 3, 2, 8, 7, "python_function");
    InsertTextSlice(database, 4, 3, 7, 7, "python_function");

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));

    EXPECT_EQ(QueryTextDepth(db, 1), 0);
    EXPECT_EQ(QueryTextDepth(db, 2), 1);
    EXPECT_EQ(QueryTextDepth(db, 3), 0);
    EXPECT_EQ(QueryTextDepth(db, 4), 1);
}

TEST(OperatorDepthPersistenceServiceTest, TextGroupRowsShareDepth) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    InsertTextSlice(database, 1, 0, 4, 1, "", "group-a");
    InsertTextSlice(database, 2, 8, 12, 1, "", "group-a");
    InsertTextSlice(database, 3, 5, 7, 1);

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));

    EXPECT_EQ(QueryTextDepth(db, 1), 0);
    EXPECT_EQ(QueryTextDepth(db, 2), 0);
    EXPECT_EQ(QueryTextDepth(db, 3), 1);
}

TEST(OperatorDepthPersistenceServiceTest, TextTracksDoNotShareOccupiedDepths) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    InsertTextSlice(database, 1, 0, 10, 1);
    InsertTextSlice(database, 2, 1, 9, 1);
    InsertTextSlice(database, 3, 2, 8, 2);

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));

    EXPECT_EQ(QueryTextDepth(db, 1), 0);
    EXPECT_EQ(QueryTextDepth(db, 2), 1);
    EXPECT_EQ(QueryTextDepth(db, 3), 0);
}

TEST(OperatorDepthPersistenceServiceTest, TextSecondRunSkipsFinishedDepth) {
    std::recursive_mutex sqlMutex;
    TestTextDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    InsertTextSlice(database, 1, 0, 10, 1);
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));
    ASSERT_TRUE(database.ExecSql("UPDATE slice SET depth = 42 WHERE id = 1;"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));

    EXPECT_EQ(QueryTextDepth(db, 1), 42);
}

TEST(OperatorDepthPersistenceServiceTest, NsysStreamingMatchesTextDepthForTiesAndInterleavedTracks) {
    std::recursive_mutex mutex;
    TestTextDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO slice(id,track_id,timestamp,end_time,depth) VALUES "
                                 "(1,3,0,8,0),(2,3,0,2,NULL),(3,4,0,2,0),(4,3,1,1,0),(5,3,2,6,0),"
                                 "(6,4,2,6,NULL),(7,3,6,12,8),(8,3,8,8,0),(9,3,8,9,0),(10,3,12,11,0);"
                                 "UPDATE slice SET group_id = 'one' WHERE id = 3;"
                                 "CREATE INDEX depth_test_time ON slice(timestamp,end_time,track_id);"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "0"));
    ASSERT_TRUE(database.ExecSql("CREATE TEMP TABLE expected AS SELECT id,depth FROM slice;"
                                 "UPDATE slice SET group_id = NULL WHERE id = 3;"));
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    ASSERT_TRUE(
        database.ExecSql("UPDATE slice SET depth=CASE WHEN id IN (2,6) THEN NULL WHEN id=7 THEN 8 ELSE 0 END;"
                         "CREATE TRIGGER forbid_noop BEFORE UPDATE OF depth ON slice WHEN OLD.depth=0 AND NEW.depth=0 "
                         "BEGIN SELECT RAISE(ABORT,'redundant depth write'); END;"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, "nsys:stream-ut"));
    EXPECT_EQ(QueryRowCount(db, "slice JOIN expected USING(id) WHERE slice.depth IS NOT expected.depth"), 0U);
}

TEST(OperatorDepthPersistenceServiceTest, NsysCancellationRollsBackDepthAndAllowsRetry) {
    std::recursive_mutex mutex;
    TestTextDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateTextSliceTable(database);
    InsertTextSlice(database, 1, 1, 5, 1);
    const std::string rank = "nsys:cancel-depth-ut";
    auto &status = ParserStatusManager::Instance();
    status.SetParserStatus(rank, ParserStatus::TERMINATE);
    EXPECT_FALSE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, rank));
    EXPECT_EQ(QueryTextDepth(db, 1), 99U);
    status.ClearParserStatus(rank);
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistTextDepth(database, rank));
    EXPECT_EQ(QueryTextDepth(db, 1), 0U);
}

TEST(OperatorDepthPersistenceServiceTest, TaskSummaryReusesDepthAndFallsBackForAmbiguousModels) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TEMP TABLE MSTX_EVENTS(connectionId INTEGER);"
                                 "CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                                 "connectionId INTEGER,modelId INTEGER,depth INTEGER);"
                                 "INSERT INTO TASK VALUES(0,7,3,4,1,4294967295,NULL),(0,7,0,5,2,4294967295,NULL),"
                                 "(1,7,1,2,3,4294967295,NULL),(0,8,2,3,4,5,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    ASSERT_TRUE(ImportArtifactStore::HasTaskLanes(database, true));
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=0 AND streamId=7 AND maxDepth=2"), 1U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=1 AND maxDepth=1"), 1U);
    sqlite3_set_authorizer(
        db,
        [](void *, int action, const char *name, const char *, const char *, const char *) {
            return action == SQLITE_READ && name && std::string(name) == "TASK" ? SQLITE_DENY : SQLITE_OK;
        },
        nullptr);
    auto models = database.QueryAllModelIdOfAscendHardwareThreads();
    sqlite3_set_authorizer(db, nullptr, nullptr);
    EXPECT_EQ(models["7"], "4294967295");
    EXPECT_EQ(models["8"], "5");
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET modelId=6 WHERE deviceId=1"));
    EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, false));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_TRUE(ImportArtifactStore::HasTaskLanes(database, false));
    EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, true));
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET modelId=6 WHERE connectionId=1"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, true));
    models = database.QueryAllModelIdOfAscendHardwareThreads();
    EXPECT_EQ(models["7"], "6");
    EXPECT_EQ(models["8"], "5");
    ASSERT_TRUE(database.ExecSql("INSERT INTO MSTX_EVENTS VALUES(1)"));
    EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, false));
}

namespace {
std::atomic<int> taskModelQueries{0};
std::atomic<int> taskReaders{0};
int TraceTaskModelQueries(sqlite3 *db, char **, const sqlite3_api_routines *) {
    ++taskReaders;
    return sqlite3_trace_v2(
        db, SQLITE_TRACE_STMT,
        [](unsigned, void *, void *, void *sql) {
            if (std::string_view(static_cast<const char *>(sql)).find("FROM main.TASK GROUP BY") !=
                std::string_view::npos) {
                ++taskModelQueries;
            }
            return 0;
        },
        nullptr);
}

class WalTaskSummaryTest : public testing::Test {
  protected:
    std::recursive_mutex mutex;
    TestDbTraceDatabase database{mutex};
    std::filesystem::path file;
    void SetUp() override {
        file = std::filesystem::temp_directory_path() /
            ("wal-task-models-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + ".db");
        ASSERT_TRUE(database.Database::OpenDb(file.u8string(), false));
        ASSERT_TRUE(
            database.ExecSql("PRAGMA journal_mode=WAL; CREATE TEMP TABLE MSTX_EVENTS(connectionId INTEGER);"
                             "CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                             "connectionId INTEGER,modelId,depth INTEGER);"
                             "WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<65536) "
                             "INSERT INTO TASK SELECT i%2,7+i%3,i*2,i*2+1,i,9,NULL FROM s"));
        taskModelQueries = 0;
        taskReaders = 0;
        ASSERT_EQ(sqlite3_auto_extension(reinterpret_cast<void (*)(void)>(TraceTaskModelQueries)), SQLITE_OK);
    }
    void TearDown() override {
        sqlite3_cancel_auto_extension(reinterpret_cast<void (*)(void)>(TraceTaskModelQueries));
        EXPECT_EQ(taskModelQueries.load(), 0);
        database.CloseDb();
        std::error_code error;
        std::filesystem::remove(file.parent_path() / (file.stem().u8string() + DbSidecar::SUFFIX), error);
        for (const auto &suffix : {"", "-wal", "-shm"}) {
            std::filesystem::remove(file.u8string() + suffix, error);
        }
    }
    void ExpectSourceModelFallback() {
        EXPECT_TRUE(ImportArtifactStore::HasTaskLanes(database, false));
        EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, true));
        std::map<std::string, std::string> expected;
        auto query = database.CreatPreparedStatement("SELECT streamId,modelId FROM TASK GROUP BY streamId");
        auto rows = query->ExecuteQuery();
        while (rows->Next()) {
            expected[rows->GetString(0)] = rows->GetString(1);
        }
        int sourceReads = 0;
        sqlite3_set_authorizer(
            database.Handle(),
            [](void *count, int action, const char *table, const char *, const char *, const char *) {
                if (action == SQLITE_READ && table && std::string(table) == "TASK") {
                    ++*static_cast<int *>(count);
                }
                return SQLITE_OK;
            },
            &sourceReads);
        const auto actual = database.QueryAllModelIdOfAscendHardwareThreads();
        sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
        EXPECT_EQ(actual, expected);
        EXPECT_GT(sourceReads, 0);
    }
};
}

TEST_F(WalTaskSummaryTest, EmptyTaskDoesNotOpenBackgroundReader) {
    ASSERT_TRUE(database.ExecSql("DELETE FROM TASK"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
    EXPECT_EQ(taskReaders.load(), 0);
}

TEST_F(WalTaskSummaryTest, MixedModelsWithinLaneDoNotBecomeUniform) {
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET modelId=10 WHERE ROWID=6"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
    EXPECT_EQ(QueryRowCount(
                  database.Handle(), "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=0 AND streamId=7 AND uniform=0"),
        1u);
    EXPECT_EQ(QueryRowCount(database.Handle(), "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE uniform=1 AND modelId=9"), 5u);
    ExpectSourceModelFallback();
}

TEST_F(WalTaskSummaryTest, SameStreamAcrossDevicesKeepsDistinctModels) {
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET modelId=10 WHERE deviceId=1"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
    EXPECT_EQ(QueryRowCount(
                  database.Handle(), "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=0 AND uniform=1 AND modelId=9"),
        3u);
    EXPECT_EQ(QueryRowCount(
                  database.Handle(), "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=1 AND uniform=1 AND modelId=10"),
        3u);
    ExpectSourceModelFallback();
}

TEST_F(WalTaskSummaryTest, NonIntegerModelDoesNotBecomeUniform) {
    for (const auto *value : {"'9'", "NULL", "9.5", "X'09'"}) {
        SCOPED_TRACE(value);
        ASSERT_TRUE(database.ExecSql(std::string("UPDATE TASK SET modelId=") + value + " WHERE ROWID=6"));
        ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
        EXPECT_EQ(QueryRowCount(database.Handle(),
                      "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE deviceId=0 AND streamId=7 AND uniform=0"),
            1u);
        ExpectSourceModelFallback();
    }
}

TEST_F(WalTaskSummaryTest, AllAmbiguousLanesKeepModelFallback) {
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET modelId=ROWID%5"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
    EXPECT_EQ(QueryRowCount(database.Handle(), "INSIGHT_IMPORT_RESULT_TASK_LANES WHERE uniform=0"), 6u);
    ExpectSourceModelFallback();
}

TEST_F(WalTaskSummaryTest, UniformIntegerModelsRemainReusableWithoutSourceReads) {
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "wal-models"));
    ASSERT_TRUE(ImportArtifactStore::HasTaskLanes(database, true));
    sqlite3_set_authorizer(
        database.Handle(),
        [](void *, int action, const char *table, const char *, const char *, const char *) {
            return action == SQLITE_READ && table && std::string(table) == "TASK" ? SQLITE_DENY : SQLITE_OK;
        },
        nullptr);
    const auto models = database.QueryAllModelIdOfAscendHardwareThreads();
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
    EXPECT_EQ(models, (std::map<std::string, std::string>{{"7", "9"}, {"8", "9"}, {"9", "9"}}));
}

TEST(OperatorDepthPersistenceServiceTest, OldTaskModelSummaryIsNotReusedAfterValidationChange) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TEMP TABLE MSTX_EVENTS(connectionId INTEGER);"
                                 "CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs "
                                 "INTEGER,connectionId INTEGER,modelId INTEGER,depth INTEGER);"
                                 "INSERT INTO TASK VALUES(0,7,1,2,1,9,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    ASSERT_TRUE(database.ExecSql(
        "UPDATE INSIGHT_IMPORT_RESULT_TASK_LANES SET modelId=99,uniform=1;"
        "UPDATE INSIGHT_IMPORT_ENTRIES SET signature='task-lanes-v1' WHERE name='INSIGHT_IMPORT_RESULT_TASK_LANES'"));
    EXPECT_TRUE(ImportArtifactStore::HasTaskLanes(database, false));
    EXPECT_FALSE(ImportArtifactStore::HasTaskLanes(database, true));
    EXPECT_EQ(database.QueryAllModelIdOfAscendHardwareThreads().at("7"), "9");
}

TEST(OperatorDepthPersistenceServiceTest, InterleavedTaskLanesKeepTimestampAndRowIdOrder) {
    for (bool mixed : {false, true}) {
        std::recursive_mutex mutex;
        TestDbTraceDatabase database(mutex);
        auto *db = OpenInMemoryDatabase();
        database.SetDbPtr(db);
        ASSERT_TRUE(
            database.ExecSql("CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                             "connectionId INTEGER,modelId INTEGER,depth INTEGER);"
                             "INSERT INTO TASK VALUES(0,7,4,6,1,8,NULL),(1,7,1,5,2,8,NULL),(0,7,1,7,3,8,NULL),"
                             "(0,7,1,3,4,8,NULL),(0,8,1,7,5,9,NULL),(0,7,6,8,6,8,NULL)"));
        if (mixed) {
            // 部分记录不符合条件时，整表回到 SQLite 排序。
            ASSERT_TRUE(database.ExecSql("INSERT INTO TASK VALUES(0,8,2.5,4,7,9,NULL)"));
        }
        ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
        EXPECT_EQ(QueryRowCount(db, "TASK WHERE depth=0 AND connectionId IN (2,3,5)"), 3U);
        EXPECT_EQ(QueryRowCount(db, "TASK WHERE depth=1 AND connectionId IN (1,4,6,7)"), mixed ? 4U : 3U);
        EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_TASK_LANES"), 3U);
    }
}

TEST(OperatorDepthPersistenceServiceTest, FailedCompactWriteRollsBackAndRetryPublishesExactDepth) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                                 "connectionId INTEGER,modelId INTEGER,depth INTEGER CHECK(depth<>1 OR endNs=4));"
                                 "INSERT INTO TASK VALUES(0,1,0,8,1,0,99),(0,1,1,3,2,0,99)"));
    EXPECT_FALSE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_FALSE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(QueryRowCount(db, "TASK WHERE depth=99"), 2U);
    ASSERT_TRUE(database.ExecSql("UPDATE TASK SET endNs=4 WHERE connectionId=2"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 0U);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 2), 1U);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, HostDepthThenTaskUsesOneTaskUpdate) {
    if (ImportMemoryBudget::Headroom() < 1024 * ImportMemoryBudget::MIB) {
        GTEST_SKIP() << "Compact writeback requires 1 GiB headroom";
    }
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE CANN_API(globalTid INTEGER,type INTEGER,startNs INTEGER,endNs INTEGER,depth INTEGER);"
        "INSERT INTO CANN_API VALUES(1,2,0,10,NULL);"
        "CREATE TABLE PYTORCH_API(globalTid INTEGER,type INTEGER,startNs INTEGER,endNs INTEGER,depth INTEGER);"
        "INSERT INTO PYTORCH_API VALUES(1,0,0,10,NULL);"
        "CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
        "connectionId INTEGER,modelId INTEGER,depth INTEGER);"
        "INSERT INTO TASK VALUES(0,7,0,10,1,9,NULL),(0,7,2,5,2,9,NULL),(0,7,5,8,3,9,NULL)"));
    int updates = 0;
    ASSERT_EQ(sqlite3_trace_v2(
                  db, SQLITE_TRACE_STMT,
                  [](unsigned, void *count, void *, void *sql) {
                      if (std::string_view(static_cast<const char *>(sql)).find("UPDATE TASK SET depth") == 0) {
                          ++*static_cast<int *>(count);
                      }
                      return 0;
                  },
                  &updates),
        SQLITE_OK);
    const bool success = OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db");
    sqlite3_trace_v2(db, 0, nullptr, nullptr);
    ASSERT_TRUE(success);
    EXPECT_EQ(updates, 1);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 0U);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 2), 1U);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 3), 1U);
}

TEST(OperatorDepthPersistenceServiceTest, TaskDepthAcrossOldRowIdLimitPreservesIdsAndOrder) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                         "connectionId INTEGER,modelId INTEGER,depth INTEGER);"
                         "INSERT INTO TASK(ROWID,deviceId,streamId,startNs,endNs,connectionId,modelId,depth) VALUES"
                         "(19099786,0,1,10,30,1,7,NULL),(16777216,0,1,10,20,2,7,NULL),(1,0,1,0,40,3,7,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 0U);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 16777216), 1U);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 19099786), 2U);
    std::vector<SliceDomain> rows;
    ASSERT_TRUE(LaneBlocks::Read(database, "T:0:1", 0, 40, 0, rows));
    ASSERT_EQ(rows.size(), 3U);
    EXPECT_EQ(rows[2].id, 19099786U);
    EXPECT_EQ(rows[2].depth, 2U);
}

TEST(OperatorDepthPersistenceServiceTest, TaskWritebackHandlesRowIdHolesAndDeepNesting) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql("CREATE TABLE TASK(deviceId INTEGER,streamId INTEGER,startNs INTEGER,endNs INTEGER,"
                                 "connectionId INTEGER,modelId INTEGER,depth INTEGER);"
                                 "WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<520) "
                                 "INSERT INTO TASK(ROWID,deviceId,streamId,startNs,endNs,connectionId,modelId,depth) "
                                 "SELECT 2*i,0,i%2,520-i,600,i,1,NULL FROM s"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_EQ(QueryRowCount(db, "TASK WHERE depth=(520-connectionId)/2"), 520U);
}

TEST(OperatorDepthPersistenceServiceTest, DbTaskOrdinaryStreamsUseIndependentDepthSpaces) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO TASK VALUES (0, 10, 0, 7, 1, 99);"
                                 "INSERT INTO TASK VALUES (1, 9, 0, 7, 2, 99);"
                                 "INSERT INTO TASK VALUES (2, 8, 1, 7, 3, 99);"
                                 "INSERT INTO TASK VALUES (3, 7, 0, 8, 4, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 3), 0);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 4), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbTaskMstxPartitionsByDeviceStreamAndDomain) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO TASK VALUES (0, 10, 0, 7, 100, 99);"
                                 "INSERT INTO TASK VALUES (1, 9, 0, 7, 101, 99);"
                                 "INSERT INTO TASK VALUES (2, 8, 0, 7, 102, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (0, 1, 11, 3, 100, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (0, 1, 11, 3, 101, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (0, 1, 11, 4, 102, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 3), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbTaskLinkedToMultipleMstxDomainsRollsBackAllDepths) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO CANN_API VALUES (0, 10, 1, 2, 99);"
                                 "INSERT INTO TASK VALUES (0, 10, 0, 7, 100, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (0, 1, 11, 3, 100, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (0, 1, 11, 4, 100, 99);"));

    EXPECT_FALSE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 1), 99);
    EXPECT_EQ(QueryDbDepth(db, "TASK", 1), 99);
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
}

TEST(OperatorDepthPersistenceServiceTest, HostSummarySeparatesApiTypesAndInvalidatesWithInput) {
    std::recursive_mutex mutex;
    TestDbTraceDatabase database(mutex);
    auto *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO CANN_API VALUES(0,10,4294967297,2,NULL),(1,9,4294967297,2,NULL),"
                                 "(2,8,4294967297,3,NULL); INSERT INTO PYTORCH_API VALUES(0,10,4294967297,NULL,NULL),"
                                 "(1,9,4294967297,50003,NULL),(2,8,4294967297,50003,NULL)"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    ASSERT_TRUE(ImportArtifactStore::HasHostLanes(database));
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE globalTid=4294967297"), 4U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=0 AND type=2 AND maxDepth=2"), 1U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=0 AND type=3 AND maxDepth=1"), 1U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=1 AND maxDepth=1"), 1U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=2 AND maxDepth=2"), 1U);
    ASSERT_TRUE(database.ExecSql("UPDATE PYTORCH_API SET type=0 WHERE type=50003"));
    EXPECT_FALSE(ImportArtifactStore::HasHostLanes(database));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=2"), 0U);
    EXPECT_EQ(QueryRowCount(db, "INSIGHT_IMPORT_RESULT_HOST_LANES WHERE kind=1 AND maxDepth=3"), 1U);
    ASSERT_TRUE(database.ExecSql("UPDATE CANN_API SET globalTid=NULL"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    EXPECT_FALSE(ImportArtifactStore::HasHostLanes(database));
}

TEST(OperatorDepthPersistenceServiceTest, DbCannPartitionsByGlobalTidAndType) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO CANN_API VALUES (0, 10, 1, 2, 99);"
                                 "INSERT INTO CANN_API VALUES (1, 9, 1, 2, 99);"
                                 "INSERT INTO CANN_API VALUES (2, 8, 1, 3, 99);"
                                 "INSERT INTO CANN_API VALUES (3, 7, 2, 2, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 3), 0);
    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 4), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbPytorchOrdinaryAndPythonStackUseIndependentDepthSpaces) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO PYTORCH_API VALUES (0, 10, 1, 1, 99);"
                                 "INSERT INTO PYTORCH_API VALUES (1, 9, 1, 2, 99);"
                                 "INSERT INTO PYTORCH_API VALUES (2, 8, 1, 50003, 99);"
                                 "INSERT INTO PYTORCH_API VALUES (3, 7, 1, 50003, 99);"
                                 "INSERT INTO PYTORCH_API VALUES (4, 6, 2, 1, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 3), 0);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 4), 1);
    EXPECT_EQ(QueryDbDepth(db, "PYTORCH_API", 5), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbMstxPartitionsByGlobalTidAndDomain) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO MSTX_EVENTS VALUES (0, 10, 1, 3, 100, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (1, 9, 1, 3, 101, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (2, 8, 1, 4, 102, 99);"
                                 "INSERT INTO MSTX_EVENTS VALUES (3, 7, 2, 3, 103, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "MSTX_EVENTS", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "MSTX_EVENTS", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "MSTX_EVENTS", 3), 0);
    EXPECT_EQ(QueryDbDepth(db, "MSTX_EVENTS", 4), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbDpuPartitionsByGlobalTidDeviceAndStream) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO DPU_TASK VALUES (0, 10, 100, 0, 7, 99);"
                                 "INSERT INTO DPU_TASK VALUES (1, 9, 100, 0, 7, 99);"
                                 "INSERT INTO DPU_TASK VALUES (2, 8, 100, 1, 7, 99);"
                                 "INSERT INTO DPU_TASK VALUES (3, 7, 100, 0, 8, 99);"
                                 "INSERT INTO DPU_TASK VALUES (4, 6, 101, 0, 7, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "DPU_TASK", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "DPU_TASK", 2), 1);
    EXPECT_EQ(QueryDbDepth(db, "DPU_TASK", 3), 0);
    EXPECT_EQ(QueryDbDepth(db, "DPU_TASK", 4), 0);
    EXPECT_EQ(QueryDbDepth(db, "DPU_TASK", 5), 0);
}

TEST(OperatorDepthPersistenceServiceTest, DbMissingOptionalTableDoesNotBlockOtherTables) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE CANN_API(startNs INTEGER, endNs INTEGER, globalTid INTEGER, type INTEGER, depth INTEGER);"
        "INSERT INTO CANN_API VALUES (0, 10, 1, 2, 99);"
        "INSERT INTO CANN_API VALUES (1, 9, 1, 2, 99);"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 1), 0);
    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 2), 1);
}

TEST(OperatorDepthPersistenceServiceTest, DbSecondRunSkipsFinishedDepth) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    sqlite3 *db = OpenInMemoryDatabase();
    database.SetDbPtr(db);
    CreateDbDepthTables(database);
    ASSERT_TRUE(database.ExecSql("INSERT INTO CANN_API VALUES (0, 10, 1, 2, 99);"));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));
    ASSERT_TRUE(database.ExecSql("UPDATE CANN_API SET depth = 42 WHERE ROWID = 1;"));

    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "db"));

    EXPECT_EQ(QueryDbDepth(db, "CANN_API", 1), 42);
}

TEST(OperatorDepthPersistenceServiceTest, DbHelperColumnsResetOperatorDepthStatusOnVersionChange) {
    std::recursive_mutex sqlMutex;
    TestDbTraceDatabase database(sqlMutex);
    database.SetDbPtr(OpenInMemoryDatabase());
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE TASK(startNs INTEGER, endNs INTEGER, deviceId INTEGER, streamId INTEGER, connectionId INTEGER);"
        "CREATE TABLE CANN_API(startNs INTEGER, endNs INTEGER, globalTid INTEGER, type INTEGER);"
        "CREATE TABLE PYTORCH_API(startNs INTEGER, endNs INTEGER, globalTid INTEGER);"
        "CREATE TABLE MSTX_EVENTS(startNs INTEGER, endNs INTEGER, globalTid INTEGER, domainId INTEGER, "
        "connectionId INTEGER);"
        "CREATE TABLE DPU_TASK(startNs INTEGER, endNs INTEGER, globalTid INTEGER, dpuDeviceId INTEGER, "
        "streamId INTEGER);"));
    ASSERT_TRUE(database.SetConfigForTesting());
    ASSERT_TRUE(database.UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));

    database.AddHelperColumnsAndSetStatus();

    EXPECT_TRUE(database.CheckColumnExist("TASK", "depth"));
    EXPECT_TRUE(database.CheckColumnExist("CANN_API", "depth"));
    EXPECT_TRUE(database.CheckColumnExist("PYTORCH_API", "depth"));
    EXPECT_TRUE(database.CheckColumnExist("PYTORCH_API", "type"));
    EXPECT_TRUE(database.CheckColumnExist("MSTX_EVENTS", "depth"));
    EXPECT_TRUE(database.CheckColumnExist("DPU_TASK", "depth"));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    EXPECT_TRUE(database.InitStmt());
}

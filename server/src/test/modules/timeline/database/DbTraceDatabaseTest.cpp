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
#include <algorithm>
#include <array>
#include <gtest/gtest.h>
#include <initializer_list>
#include "DbTraceDataBase.h"
#include "DataBaseManager.h"
#include "DbSqlDefs.h"
#include "OperatorDepthPersistenceService.h"
#include "NpuInfoRepoMock.h"
#include "SliceCacheManager.h"
#include "TraceDatabaseHelper.h"
#include "TrackInfoManager.h"
#include "TraceTime.h"
#include "FileUtil.h"
#include "../../../DatabaseTestCaseMockUtil.h"
// clang-format off
using namespace Dic::Global::PROFILER::MockUtil;
using namespace Dic::Module::Timeline;
class DbTraceDatabaseTest : public ::testing::Test {
  protected:
    class MockDatabase2 : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase2(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            ClearStringsCache();
            InitStringsCache();
        }
    };

    std::string taskIncludingMSTXInsert1 =
        "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, "
        "globalPid, taskType, contextId, streamId, taskId, modelId, depth) "
        "VALUES (1742699319641107170, 1742699319641107190, 0, 4294967295, 7480, 1984976, 1, 4294967295, 2, 12658, "
        "4294967295, 0),"
        "(1729733883833924932, 1729733883833924952, 0, 4000000002, 82550, 511284, 221, 4294967295, 2, 40, 4294967295, "
        "0),"
        "(1729733883833924952, 1729733883833924992, 0, 4000000001, 82550, 511284, 221, 4294967295, 2, 40, 4294967295, "
        "0);";
    std::string mstxTableInsert1 =
        "INSERT INTO MSTX_EVENTS (startNs, endNs, eventType, rangeId, category, message, globalTid, endGlobalTid, "
        "domainId, connectionId, depth) VALUES "
        "(1729733883833924932, 1729733883833924952, 2, 4294967295, 4294967295, 447, "
        "4754301164515056, 4754301164515056, 239, 4000000001, 0),"
        "(1729733883833924932, 1729733883833924952, 2, 4294967295, 4294967295, 448, "
        "4754301164515056, 4754301164515056, 240, 4000000002, 0);";
    std::string stringIdsTableInsert1 =
        "INSERT INTO STRING_IDS(id, value) VALUES (239, 'compute'), (240, 'communication'), "
        "(447, 'start'), (448, 'hcom_allReduce')";

    // QueryUnitFlows使用的插入数据SQL
    // 同connectionId，只连接第一个
    std::string taskDataInsertForQueryUnitFlows =
        "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, "
        "globalPid, taskType, contextId, streamId, taskId, modelId, depth) VALUES "
        "(80, 100, 0, 19, 183022, 20366, 7166, 4294967295, 0, 39, 4294967295, 0),"
        "(90, 110, 0, 19, 183022, 20366, 7166, 4294967295, 0, 39, 4294967295, 0);";
    // 同connectionId，只连接第一个
    std::string communicationOpDataInsertForQueryUnitFlows =
        "INSERT INTO COMMUNICATION_OP (opName, startNs, endNs, connectionId, "
        "groupName, opId, relay, retry, dataType, algType, count, opType, waitNs, deviceId) "
        "VALUES (6, 110, 130, 19, 8, 1, 0, 0, 4, 9, 1, 10, 726280, 0), (8, 150, 170, 19, 8, 2, 0, 0, 4, 9, 1, 10, 2985, 0);";
    std::string rankDeviceMapDataInsertForQueryUnitFlows =
        "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (0, 0);";
    std::string pytorchDataInsertForQueryUnitFlows =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
        "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);";

    const std::map<TableName, std::string> FLOW_INSERT_DATA_SQL_MAP = {
        {TableName::DB_PYTORCH_API,
            "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
            "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
            "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);"},
        {TableName::DB_CANN_API,
            "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
            "name, depth) VALUES (50, 70, 10000, 87471303975183, 19, 7052, 0);"},
        {TableName::DB_MSTX_EVENTS,
            "INSERT INTO MSTX_EVENTS (startNs, endNs, eventType, rangeId, category, "
            "message, globalTid, endGlobalTid, domainId, connectionId, depth) VALUES (1741595906437848910, "
            "1741595906438879500, 2, 4294967295, 4294967295, 342, 497262723712066, 497262723712066, 343, 19, 0);"},
        {TableName::DB_TASK,
            "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, "
            "globalPid, taskType, contextId, streamId, taskId, modelId, depth) VALUES "
            "(80, 100, 1, 19, 183022, 20366, 7166, 4294967295, 0, 39, 4294967295, 0);"},
        {TableName::DB_COMMUNICATION_OP,
            "INSERT INTO COMMUNICATION_OP (opName, startNs, endNs, connectionId, "
            "groupName, opId, relay, retry, dataType, algType, count, opType, waitNs, deviceId) VALUES (393, "
            "1723537649878647930, 1723537649878710990, 19, 395, 1, 0, 0, 5, 396, 5, 338, 1097840, 1);"},
    };
};
namespace Dic::Protocol {
using namespace Dic::Module::Timeline;
}

const Dic::Protocol::UnitTrack *FindUnitTrack(const std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> &tracks,
    const std::function<bool(const Dic::Protocol::UnitTrack &)> &predicate)
{
    for (const auto &track : tracks) {
        if (predicate(*track)) {
            return track.get();
        }
        const auto *child = FindUnitTrack(track->children, predicate);
        if (child != nullptr) {
            return child;
        }
    }
    return nullptr;
}

TEST_F(DbTraceDatabaseTest, FetchSliceDetailsSetsMetaTypeForCcuCachePath)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "CREATE TABLE CCU(deviceId INTEGER, globalTaskId INTEGER, name INTEGER, "
                               "startNs INTEGER, endNs INTEGER, args INTEGER);", nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO CCU(deviceId, globalTaskId, name, startNs, endNs, args) "
                               "VALUES (0, 1, 1, 110, 150, 0);", nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);

    LightSliceCache cache;
    cache.dictMap.emplace(1, "ccu_kernel");
    std::vector<TargetRow> rows = {{SliceTableType::CCU, 1}};
    Dic::Protocol::SearchAllSliceParams params;
    params.fileId = "0";
    params.rankId = "0";
    Dic::Protocol::SearchAllSlicesBody body;

    ASSERT_TRUE(database.FetchSliceDetails(cache, rows, params, body, 100));

    ASSERT_EQ(body.searchAllSlices.size(), 1);
    EXPECT_EQ(body.searchAllSlices[0].name, "ccu_kernel");
    EXPECT_EQ(body.searchAllSlices[0].metaType, "CCU");
    EXPECT_EQ(body.searchAllSlices[0].pid, "CCU");
    EXPECT_EQ(body.searchAllSlices[0].tid, "0");
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, FetchSliceDetailsUsesPersistedDpuDepth)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE DPU_TASK(dpuDeviceId INTEGER, globalTid INTEGER, startNs INTEGER, endNs INTEGER, "
        "globalTaskId INTEGER, streamId INTEGER, taskId INTEGER, opName INTEGER, args INTEGER, depth INTEGER);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "INSERT INTO DPU_TASK(ROWID, dpuDeviceId, globalTid, startNs, endNs, streamId, opName, depth) "
        "VALUES (1, 2, 429496730600, 110, 150, 7, 1, 4);",
        nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);

    LightSliceCache cache;
    cache.dictMap.emplace(1, "dpu_kernel");
    std::vector<TargetRow> rows = {{SliceTableType::DPU_TASK, 1}};
    Dic::Protocol::SearchAllSliceParams params;
    params.fileId = "0";
    params.rankId = "0";
    Dic::Protocol::SearchAllSlicesBody body;

    ASSERT_TRUE(database.FetchSliceDetails(cache, rows, params, body, 100));

    ASSERT_EQ(body.searchAllSlices.size(), 1);
    EXPECT_EQ(body.searchAllSlices[0].name, "dpu_kernel");
    EXPECT_EQ(body.searchAllSlices[0].metaType, "DPU");
    EXPECT_EQ(body.searchAllSlices[0].pid, "DPU_429496730600_2");
    EXPECT_EQ(body.searchAllSlices[0].tid, "7");
    EXPECT_EQ(body.searchAllSlices[0].depth, 4);
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, FetchSliceDetailsPreservesTargetRowOrderAcrossTables)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE CANN_API(startNs INTEGER, endNs INTEGER, type INTEGER, globalTid INTEGER, "
        "connectionId INTEGER, name INTEGER, depth INTEGER);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE PYTORCH_API(startNs TEXT, endNs TEXT, globalTid INTEGER, connectionId INTEGER, "
        "name INTEGER, sequenceNumber INTEGER, fwdThreadId INTEGER, inputDtypes TEXT, inputShapes TEXT, "
        "callchainId INTEGER, type INTEGER, depth INTEGER);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "INSERT INTO CANN_API(startNs, endNs, type, globalTid, connectionId, name, depth) VALUES "
        "(100, 102, 1, 10, 0, 1, 0), (300, 400, 1, 10, 0, 1, 0);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "INSERT INTO PYTORCH_API(startNs, endNs, globalTid, connectionId, name, type, depth) VALUES "
        "('200', '210', 20, 0, 1, 50003, 0), ('220', '240', 20, 0, 1, 1, 0);",
        nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);

    LightSliceCache cache;
    cache.dictMap.emplace(1, "mixed_slice");
    std::vector<TargetRow> rows = {
        {SliceTableType::CANN_API, 1},
        {SliceTableType::PYTORCH_API, 1},
        {SliceTableType::CANN_API, 2},
        {SliceTableType::PYTORCH_API, 2}
    };
    Dic::Protocol::SearchAllSliceParams params;
    params.fileId = "0";
    params.rankId = "0";
    Dic::Protocol::SearchAllSlicesBody body;

    ASSERT_TRUE(database.FetchSliceDetails(cache, rows, params, body, 0));

    ASSERT_EQ(body.searchAllSlices.size(), 4);
    EXPECT_EQ(body.searchAllSlices[0].metaType, "CANN_API");
    EXPECT_EQ(body.searchAllSlices[0].duration, 2);
    EXPECT_EQ(body.searchAllSlices[1].tid, "python_stack:20");
    EXPECT_EQ(body.searchAllSlices[1].metaType, "PYTORCH_API_PYTHON_STACK");
    EXPECT_EQ(body.searchAllSlices[1].duration, 10);
    EXPECT_EQ(body.searchAllSlices[2].metaType, "CANN_API");
    EXPECT_EQ(body.searchAllSlices[2].duration, 100);
    EXPECT_EQ(body.searchAllSlices[3].tid, "pytorch");
    EXPECT_EQ(body.searchAllSlices[3].metaType, "PYTORCH_API");
    EXPECT_EQ(body.searchAllSlices[3].duration, 20);
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, SearchAllSlicesSqlMapsPythonStackIdentity)
{
    SearchSliceSqlParams params;
    params.orderByField = "timestamp";
    params.order = "ascend";

    std::string sql = DbTraceDataBase::GetSearchAllSlicesDetailsSql(params);

    EXPECT_NE(sql.find("CASE WHEN type = 50003 THEN 'python_stack:' || globalTid ELSE 'pytorch' END as tid"),
        std::string::npos);
    EXPECT_NE(sql.find("CASE WHEN type = 50003 THEN 'PYTORCH_API_PYTHON_STACK' ELSE 'PYTORCH_API' END as metaType"),
        std::string::npos);
}

TEST_F(DbTraceDatabaseTest, QueryKernelDepthAndThreadUsesStrictPythonStackIdentity)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    const std::vector<std::string> createSqlList = {
        "CREATE TABLE STRING_IDS(id INTEGER PRIMARY KEY, value TEXT);",
        "CREATE TABLE COMMUNICATION_OP(groupName INTEGER, opName INTEGER, startNs INTEGER);",
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER, taskType INTEGER, groupName INTEGER, planeId INTEGER);",
        "CREATE TABLE TASK(globalTaskId INTEGER, streamId INTEGER, depth INTEGER, startNs INTEGER, taskType INTEGER);",
        "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER, name INTEGER);",
        "CREATE TABLE COMMUNICATION_SCHEDULE_TASK_INFO(globalTaskId INTEGER, name INTEGER);",
        "CREATE TABLE MEMCPY_INFO(globalTaskId INTEGER, name INTEGER);",
        "CREATE TABLE MSTX_EVENTS(message INTEGER, globalTid INTEGER, domainId INTEGER, depth INTEGER, startNs INTEGER);",
        "CREATE TABLE CANN_API(name INTEGER, type INTEGER, globalTid INTEGER, depth INTEGER, startNs INTEGER);",
        "CREATE TABLE PYTORCH_API(name INTEGER, type INTEGER, globalTid INTEGER, depth INTEGER, startNs TEXT, endNs TEXT);",
        "CREATE TABLE OSRT_API(name INTEGER, globalTid INTEGER, startNs INTEGER);",
        "CREATE TABLE CCU(name INTEGER, deviceId INTEGER, startNs INTEGER);"
    };
    for (const auto& sql : createSqlList) {
        ASSERT_EQ(sqlite3_exec(db, sql.c_str(), nullptr, nullptr, nullptr), SQLITE_OK);
    }
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO STRING_IDS(id, value) VALUES (1, 'same_op');", nullptr, nullptr, nullptr),
        SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "INSERT INTO PYTORCH_API(name, type, globalTid, depth, startNs, endNs) VALUES "
        "(1, 1, 4294967297, 0, '100', '110'), (1, 50003, 4294967297, 1, '100', '110');",
        nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);

    Dic::Protocol::KernelParams params;
    params.rankId = "0";
    params.name = "same_op";
    params.timestamp = 100;
    params.duration = 10;
    params.processId = "4294967297";
    params.threadId = "python_stack:4294967297";
    params.metaType = "PYTORCH_API_PYTHON_STACK";
    Dic::Protocol::OneKernelBody body;

    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 0));
    EXPECT_EQ(body.id, "2");
    EXPECT_EQ(body.threadId, "python_stack:4294967297");
    EXPECT_EQ(body.pid, "4294967297");
    EXPECT_EQ(body.metaType, "PYTORCH_API_PYTHON_STACK");
    EXPECT_EQ(body.depth, 1);

    params.metaType = "PYTORCH_API";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 0));
    EXPECT_TRUE(body.id.empty());
    EXPECT_TRUE(body.threadId.empty());
    EXPECT_TRUE(body.pid.empty());
    EXPECT_TRUE(body.metaType.empty());

    params.processId.clear();
    params.threadId.clear();
    params.metaType.clear();
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 0));
    EXPECT_FALSE(body.id.empty());
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, QueryKernelPrefersFrameworkNamesOnlyForOptedInRequests) {
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    const std::string sql =
        "CREATE TABLE STRING_IDS(id INTEGER PRIMARY KEY, value TEXT);"
        "CREATE TABLE PYTORCH_API(name INTEGER, type INTEGER, globalTid INTEGER, depth INTEGER, "
        "startNs INTEGER, endNs INTEGER);"
        "CREATE TABLE MSTX_EVENTS(message INTEGER, globalTid INTEGER, domainId INTEGER, depth INTEGER, startNs INTEGER);"
        "CREATE TABLE COMMUNICATION_OP(groupName INTEGER, opName INTEGER, startNs INTEGER);"
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER, taskType INTEGER, groupName INTEGER, planeId INTEGER);"
        "CREATE TABLE TASK(globalTaskId INTEGER, streamId INTEGER, depth INTEGER, startNs INTEGER, taskType INTEGER);"
        "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER, name INTEGER);"
        "CREATE TABLE COMMUNICATION_SCHEDULE_TASK_INFO(globalTaskId INTEGER, name INTEGER);"
        "CREATE TABLE MEMCPY_INFO(globalTaskId INTEGER, name INTEGER);"
        "CREATE TABLE CANN_API(name INTEGER, type INTEGER, globalTid INTEGER, depth INTEGER, startNs INTEGER);"
        "CREATE TABLE OSRT_API(name INTEGER, globalTid INTEGER, startNs INTEGER);"
        "CREATE TABLE CCU(name INTEGER, deviceId INTEGER, startNs INTEGER);"
        "INSERT INTO STRING_IDS VALUES (27, 'Optimizer.step#AdamW.step'), "
        "(268435748, 'Optimizer.step#AdamW.step'), (268435456, 'boundary_optimizer'), "
        "(28, 'legacy_optimizer'), (29, 'missing_optimizer'), (268435749, 'missing_optimizer'), "
        "(268435750, 'stack_optimizer');"
        "INSERT INTO MSTX_EVENTS(ROWID, message, globalTid, domainId, depth, startNs) "
        "VALUES (102, 27, 7, 8, 9, 3878700100), (106, 29, 7, 8, 9, 3878700100);"
        "INSERT INTO PYTORCH_API(ROWID, name, type, globalTid, depth, startNs, endNs) VALUES "
        "(101, 268435748, 1, 11, 1, 3877700100, 3884413100), "
        "(102, 268435748, 1, 42, 2, 3878700100, 3884413100), "
        "(103, 268435750, 50003, 42, 3, 3878700100, 3884413100), "
        "(104, 28, 1, 43, 4, 3878700100, 3884413100), "
        "(105, 268435456, 1, 44, 5, 3878700100, 3884413100);";
    ASSERT_EQ(sqlite3_exec(db, sql.c_str(), nullptr, nullptr, nullptr), SQLITE_OK);
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);
    Dic::Protocol::KernelParams params;
    params.rankId = "0";
    params.dbPath = "rank0.db";
    params.name = "Optimizer.step#AdamW.step";
    params.timestamp = 3878700000;
    params.preferFrameworkName = true;
    Dic::Protocol::OneKernelBody body;

    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.id, "102");
    EXPECT_EQ(body.rankId, "0");
    EXPECT_EQ(body.pid, "42");
    EXPECT_EQ(body.threadId, "pytorch");
    EXPECT_EQ(body.depth, 2);
    EXPECT_EQ(body.metaType, "PYTORCH_API");

    params.name = "stack_optimizer";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.id, "103");
    EXPECT_EQ(body.threadId, "python_stack:42");
    EXPECT_EQ(body.metaType, "PYTORCH_API_PYTHON_STACK");
    EXPECT_EQ(body.depth, 3);

    // 包含框架 ID 起点；仅有低范围 ID 的旧数据仍走原查询。
    params.name = "boundary_optimizer";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.id, "105");
    EXPECT_EQ(body.pid, "44");
    params.name = "legacy_optimizer";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.id, "104");
    EXPECT_EQ(body.pid, "43");
    EXPECT_EQ(body.metaType, "PYTORCH_API");

    // 框架范围内存在对应名称但未找到事件时，不得回退匹配 MSTX。
    params.name = "missing_optimizer";
    body = {};
    EXPECT_FALSE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_TRUE(body.id.empty());
    params.name = "Optimizer.step#AdamW.step";
    params.timestamp += 500;
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.id, "102");
    ++params.timestamp;
    body = {};
    EXPECT_FALSE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_TRUE(body.id.empty());

    // 其他调用方继续使用原公共 SQL，身份筛选条件也保持不变。
    params.timestamp = 3878700000;
    params.preferFrameworkName = false;
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_EQ(body.metaType, "MSTX_EVENTS");
    EXPECT_EQ(body.pid, "7");
    params.processId = "42";
    params.threadId = "pytorch";
    params.metaType = "PYTORCH_API";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_TRUE(body.id.empty());

    params.preferFrameworkName = true;
    params.name = "Optimizer.step#AdamW.step' OR 1=1 --";
    body = {};
    ASSERT_TRUE(database.QueryKernelDepthAndThread(params, body, 100));
    EXPECT_TRUE(body.id.empty());
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, QueryEventsViewDataReturnsCcuEvents)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "CREATE TABLE STRING_IDS(id INTEGER PRIMARY KEY, value TEXT);", nullptr, nullptr, nullptr),
        SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "CREATE TABLE CCU(deviceId INTEGER, globalTaskId INTEGER, name INTEGER, "
                               "startNs INTEGER, endNs INTEGER, args INTEGER);", nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO STRING_IDS(id, value) VALUES (1, 'ccu_kernel');", nullptr, nullptr,
        nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO CCU(deviceId, globalTaskId, name, startNs, endNs, args) "
                               "VALUES (0, 1, 1, 110, 150, 0);", nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);

    Dic::Protocol::EventsViewParams params;
    params.rankId = "0";
    params.metaType = "CCU";
    params.currentPage = 1;
    params.pageSize = 10;
    Dic::Protocol::EventsViewBody body;

    ASSERT_TRUE(database.QueryEventsViewData(params, body, 100));

    ASSERT_EQ(body.eventDetailList.size(), 1);
    EXPECT_EQ(body.eventDetailList[0]->name, "ccu_kernel");
    EXPECT_EQ(body.eventDetailList[0]->startTime, 10);
    EXPECT_EQ(body.eventDetailList[0]->duration, 40);
    EXPECT_EQ(body.eventDetailList[0]->processId, "CCU");
    EXPECT_EQ(body.eventDetailList[0]->threadId, "0");
    ASSERT_FALSE(body.columnList.empty());
    EXPECT_NE(std::find_if(body.columnList.begin(), body.columnList.end(), [](const auto& column) {
        return column.key == "threadName";
    }), body.columnList.end());
    database.CloseDb();
}

TEST_F(DbTraceDatabaseTest, LoadSliceCacheDoesNotConcatenateCcuDeviceId)
{
    const std::string dbPath =
        Dic::FileUtil::SplicePath(::testing::TempDir(), "test_load_slice_cache_ccu_device_id.db");
    std::remove(dbPath.c_str());
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(dbPath.c_str(), &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "CREATE TABLE STRING_IDS(id INTEGER PRIMARY KEY, value TEXT);", nullptr, nullptr, nullptr),
        SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "CREATE TABLE CCU(deviceId INTEGER, globalTaskId INTEGER, name INTEGER, "
                               "startNs INTEGER, endNs INTEGER, args INTEGER);", nullptr, nullptr, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO STRING_IDS(id, value) VALUES (1, 'ccu_kernel');", nullptr, nullptr,
        nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db, "INSERT INTO CCU(deviceId, globalTaskId, name, startNs, endNs, args) "
                               "VALUES (0, 1, 1, 110, 150, 0);", nullptr, nullptr, nullptr), SQLITE_OK);
    sqlite3_close(db);

    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    ASSERT_TRUE(database.OpenDb(dbPath, false));

    LightSliceCache cache;
    Dic::Protocol::SearchAllSliceParams params;
    params.rankId = "0' OR '1'='1";
    params.searchContent = "ccu_kernel";

    EXPECT_FALSE(database.LoadSliceCache(cache, params, 100));
    EXPECT_EQ(cache.size(), 0);
    database.CloseDb();
    std::remove(dbPath.c_str());
}

TEST_F(DbTraceDatabaseTest, AddCommunicationOpDeviceIdForOldDatabase)
{
    const std::string dbPath =
        Dic::FileUtil::SplicePath(::testing::TempDir(), "test_add_communication_op_device_id.db");
    std::remove(dbPath.c_str());
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(dbPath.c_str(), &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE COMMUNICATION_OP(opName INTEGER, startNs INTEGER, endNs INTEGER, connectionId INTEGER, "
        "groupName INTEGER, opId INTEGER PRIMARY KEY);"
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER, opId INTEGER);"
        "CREATE TABLE TASK(globalTaskId INTEGER, deviceId INTEGER);"
        "INSERT INTO COMMUNICATION_OP(opName, startNs, endNs, connectionId, groupName, opId) "
        "VALUES (1, 10, 20, 30, 40, 50);"
        "INSERT INTO COMMUNICATION_TASK_INFO(globalTaskId, opId) VALUES (60, 50);"
        "INSERT INTO TASK(globalTaskId, deviceId) VALUES (60, 7);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    sqlite3_close(db);

    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    ASSERT_TRUE(database.OpenDb(dbPath, false));
    ASSERT_FALSE(database.CheckColumnExist(TABLE_COMMUNICATION_OP, "deviceId"));
    ASSERT_TRUE(database.AddCommunicationOpDeviceIdColumnIfNotExists());
    ASSERT_TRUE(database.CheckColumnExist(TABLE_COMMUNICATION_OP, "deviceId"));
    auto stmt = database.CreatPreparedStatement("SELECT deviceId FROM COMMUNICATION_OP WHERE opId = 50;");
    ASSERT_NE(stmt, nullptr);
    auto resultSet = stmt->ExecuteQuery();
    ASSERT_NE(resultSet, nullptr);
    ASSERT_TRUE(resultSet->Next());
    EXPECT_EQ(resultSet->GetUint64("deviceId"), 7);
    database.CloseDb();
    std::remove(dbPath.c_str());
}

TEST_F(DbTraceDatabaseTest, QueryThreadTracesSummaryFiltersCommunicationOpByDeviceId)
{
    class MultiDeviceNpuInfoRepoMock : public Dic::Protocol::NpuInfoRepo {
      public:
        std::vector<uint64_t> QueryDeviceIdByFileId(const std::string &) override { return {0, 1}; }
    };

    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE STRING_IDS(id INTEGER PRIMARY KEY, value TEXT);"
        "CREATE TABLE COMMUNICATION_OP(startNs INTEGER, endNs INTEGER, deviceId INTEGER);"
        "INSERT INTO COMMUNICATION_OP(startNs, endNs, deviceId) VALUES (110, 120, 0), (150, 170, 1);",
        nullptr, nullptr, nullptr), SQLITE_OK);

    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    database.SetDbPtr(db);
    TraceDatabaseHelper::SetNpuInfoRepo(std::make_unique<MultiDeviceNpuInfoRepoMock>());

    Dic::Protocol::UnitThreadTracesSummaryParams params;
    params.cardId = "1";
    params.processId = "HCCL";
    params.metaType = "HCCL";
    params.startTime = 0;
    params.endTime = 100;
    Dic::Protocol::UnitThreadTracesSummaryBody body;
    const bool result = database.QueryThreadTracesSummary(params, body, 100);

    RestoreRepoFunc();
    database.CloseDb();
    ASSERT_TRUE(result);
    ASSERT_EQ(body.data.size(), 1);
    EXPECT_EQ(body.data[0].startTime, 50);
    EXPECT_EQ(body.data[0].duration, 20);
}

TEST_F(DbTraceDatabaseTest, TestAddHelperColumnsAddsKernelSimtDimColumnsForOldComputeTaskInfo)
{
    const std::string dbPath =
        Dic::FileUtil::SplicePath(::testing::TempDir(), "test_add_kernel_simt_dim_columns.db");
    std::remove(dbPath.c_str());
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(dbPath.c_str(), &db), SQLITE_OK);
    DatabaseTestCaseMockUtil::CreateTable(db, CREATE_TABLE_DB_COMPUTE_TASK_INFO_SQL);
    sqlite3_close(db);

    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    ASSERT_TRUE(database.OpenDb(dbPath, false));
    ASSERT_FALSE(database.CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "gridDim"));
    ASSERT_FALSE(database.CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "blockDim"));

    database.AddHelperColumnsAndSetStatus();

    auto getColumnType = [](sqlite3 *databasePtr, const std::string &columnName) {
        sqlite3_stmt *stmt = nullptr;
        std::string columnType;
        sqlite3_prepare_v2(databasePtr, "PRAGMA table_info(COMPUTE_TASK_INFO);", -1, &stmt, nullptr);
        while (sqlite3_step(stmt) == SQLITE_ROW) {
            const char *name = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 1));
            if (name != nullptr && columnName == name) {
                const char *type = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 2));
                columnType = type == nullptr ? "" : type;
                break;
            }
        }
        sqlite3_finalize(stmt);
        return columnType;
    };
    EXPECT_TRUE(database.CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "gridDim"));
    EXPECT_TRUE(database.CheckColumnExist(TABLE_COMPUTE_TASK_INFO, "blockDim"));
    sqlite3 *checkDb = nullptr;
    ASSERT_EQ(sqlite3_open(dbPath.c_str(), &checkDb), SQLITE_OK);
    EXPECT_EQ(getColumnType(checkDb, "gridDim"), "INTEGER");
    EXPECT_EQ(getColumnType(checkDb, "blockDim"), "INTEGER");
    sqlite3_close(checkDb);
    database.CloseDb();
    std::remove(dbPath.c_str());
}

TEST_F(DbTraceDatabaseTest, SameVersionDatabaseAddsAndBackfillsMissingDpuDepthColumn)
{
    const std::string dbPath = Dic::FileUtil::SplicePath(::testing::TempDir(), "test_add_dpu_depth_column.db");
    std::remove(dbPath.c_str());
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(dbPath.c_str(), &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE DPU_TASK(dpuDeviceId INTEGER, globalTid INTEGER, startNs INTEGER, endNs INTEGER, "
        "streamId INTEGER);"
        "INSERT INTO DPU_TASK(dpuDeviceId, globalTid, startNs, endNs, streamId) VALUES "
        "(0, 4294967297, 10, 100, 3), (0, 4294967297, 20, 40, 3);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    sqlite3_close(db);

    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    ASSERT_TRUE(database.OpenDb(dbPath, false));
    ASSERT_TRUE(database.SetDataBaseVersion());
    ASSERT_FALSE(database.IsDatabaseVersionChange());
    ASSERT_FALSE(database.CheckColumnExist(TABLE_DPU_TASK, "depth"));

    database.AddHelperColumnsAndSetStatus();

    ASSERT_TRUE(database.CheckColumnExist(TABLE_DPU_TASK, "depth"));
    EXPECT_TRUE(database.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
    ASSERT_TRUE(OperatorDepthPersistenceService::CalculateAndPersistDbDepth(database, "0"));
    auto stmt = database.CreatPreparedStatement("SELECT depth FROM DPU_TASK ORDER BY startNs");
    ASSERT_NE(stmt, nullptr);
    auto resultSet = stmt->ExecuteQuery();
    ASSERT_NE(resultSet, nullptr);
    ASSERT_TRUE(resultSet->Next());
    EXPECT_EQ(resultSet->GetUint32("depth"), 0);
    ASSERT_TRUE(resultSet->Next());
    EXPECT_EQ(resultSet->GetUint32("depth"), 1);
    database.CloseDb();
    std::remove(dbPath.c_str());
}

TEST_F(DbTraceDatabaseTest, HcclThreadQueryAlwaysReturnsDepthColumn)
{
    sqlite3 *db = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE TASK(globalTaskId INTEGER, deviceId INTEGER, startNs INTEGER, endNs INTEGER);"
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER, groupName TEXT, planeId INTEGER, "
        "taskType INTEGER);"
        "CREATE TABLE COMMUNICATION_OP(opId INTEGER, startNs INTEGER, endNs INTEGER, opName INTEGER, "
        "groupName TEXT);"
        "INSERT INTO TASK VALUES (1, 0, 10, 20);"
        "INSERT INTO COMMUNICATION_TASK_INFO VALUES (1, 'group', 2, 7);"
        "INSERT INTO COMMUNICATION_OP VALUES (2, 30, 40, 8, 'other');",
        nullptr, nullptr, nullptr), SQLITE_OK);
    sqlite3_stmt *stmt = nullptr;
    ASSERT_EQ(sqlite3_prepare_v2(db, HCCL_THREADS_BY_PID.c_str(), -1, &stmt, nullptr), SQLITE_OK);
    ASSERT_EQ(sqlite3_bind_int(stmt, 1, 0), SQLITE_OK);
    ASSERT_EQ(sqlite3_bind_text(stmt, 2, "group_2", -1, SQLITE_STATIC), SQLITE_OK);
    ASSERT_EQ(sqlite3_bind_text(stmt, 3, "othergroup", -1, SQLITE_STATIC), SQLITE_OK);
    ASSERT_EQ(sqlite3_bind_int64(stmt, 4, 0), SQLITE_OK);
    ASSERT_EQ(sqlite3_bind_int64(stmt, 5, 100), SQLITE_OK);
    ASSERT_EQ(sqlite3_step(stmt), SQLITE_ROW);
    EXPECT_EQ(sqlite3_column_count(stmt), 6);
    EXPECT_EQ(sqlite3_column_int(stmt, 5), 0);
    sqlite3_finalize(stmt);
    sqlite3_close(db);
}

TEST_F(DbTraceDatabaseTest, OrdinaryPytorchThreadQueryIncludesLegacyNullType)
{
    EXPECT_NE(API_THREADS_BY_PID_AND_NO_PYTHON_FUNCTION.find("type IS NULL OR type != 50003"), std::string::npos);
}

/**
 * RANK_DEVICE_MAP表和NPU_INFO都不存在的情况
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdWithRankDeviceAndNpuInfoTableNotExist) {
    Dic::Protocol::DataBaseManager::Instance().Clear();
    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    std::vector<std::string> rankIds = database.QueryRankId();
    const uint64_t expectSize = 1;
    EXPECT_EQ(rankIds.size(), expectSize);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * RANK_DEVICE_MAP表存在的情况
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdWithRankDeviceExist) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestQueryRankIdWithRankDeviceExist";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::PYTORCH, "TestQueryRankIdWithRankDeviceExist");
    std::recursive_mutex testMutex;
    MockDatabase database(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (999, 8), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    std::vector<std::string> rankIds = database.QueryRankId();
    const uint32_t expectSize = 2;
    const std::string firstRankId = "999";
    const std::string secondRankId = "276878";
    const uint32_t first = 0;
    const uint32_t second = 1;
    EXPECT_EQ(rankIds.size(), expectSize);
    EXPECT_EQ(rankIds[first], firstRankId);
    EXPECT_EQ(rankIds[second], secondRankId);
    rankIds = database.QueryRankId();
    EXPECT_EQ(rankIds.size(), expectSize);
    EXPECT_EQ(rankIds[first], firstRankId);
    EXPECT_EQ(rankIds[second], secondRankId);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * RANK_DEVICE_MAP表不存在但NPU_INFO存在的情况
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdWithNpuInfoExist) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestQueryRankIdWithNpuInfoExist";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    std::recursive_mutex testMutex;
    MockDatabase database(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE NPU_INFO (id INTEGER, name TEXT);";
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::MS_PROF, "TestQueryRankIdWithNpuInfoExist");
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO NPU_INFO (id, name) VALUES (3, 'h'), (4, 'kk');";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    std::vector<std::string> rankIds = database.QueryRankId();
    const uint32_t expectSize = 2;
    const std::string firstRankId = "3";
    const std::string secondRankId = "4";
    const uint32_t first = 0;
    const uint32_t second = 1;
    EXPECT_EQ(rankIds.size(), expectSize);
    EXPECT_EQ(rankIds[first], firstRankId);
    EXPECT_EQ(rankIds[second], secondRankId);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * QueryRankIdAndDeviceMap函数RANK_DEVICE_MAP表和NPU_INFO都不存在的情况
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdAndDeviceMapWithRankDeviceAndNpuInfoTableNotExist) {
    Dic::Protocol::DataBaseManager::Instance().Clear();
    std::recursive_mutex testMutex;
    Dic::Module::FullDb::DbTraceDataBase database(testMutex);
    std::unordered_map<std::string, std::string> rankIds = database.QueryRankIdAndDeviceMap();
    EXPECT_EQ(rankIds.size(), 0);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * QueryRankIdAndDeviceMap函数RANK_DEVICE_MAP表存在的情况
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdAndDeviceMapWithRankDeviceExist) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestQueryRankIdAndDeviceMapWithRankDeviceExist";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::PYTORCH, "TestQueryRankIdAndDeviceMapWithRankDeviceExist");
    std::recursive_mutex testMutex;
    MockDatabase database(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (999, 8), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    std::unordered_map<std::string, std::string> rankIds = database.QueryRankIdAndDeviceMap();
    const uint32_t expectSize = 2;
    const std::string firstRankId = "999";
    const std::string secondRankId = "276878";
    const std::string first = "8";
    const std::string second = "7";
    EXPECT_EQ(rankIds.size(), expectSize);
    EXPECT_EQ(rankIds[firstRankId], first);
    EXPECT_EQ(rankIds[secondRankId], second);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * QueryRankIdAndDeviceMap函数RANK_DEVICE_MAP表存在但列名错误
 */
TEST_F(DbTraceDatabaseTest, TestQueryRankIdAndDeviceMapWithRankDeviceWrongColumn) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestQueryRankIdAndDeviceMapWithRankDeviceWrongColumn";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::PYTORCH, "TestQueryRankIdAndDeviceMapWithRankDeviceWrongColumn");
    std::recursive_mutex testMutex;
    MockDatabase dataBase(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, devicId INTEGER);";
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, devicId) VALUES (999, 8), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    dataBase.SetDbPtr(db);
    std::unordered_map<std::string, std::string> rankIds = dataBase.QueryRankIdAndDeviceMap();
    EXPECT_EQ(rankIds.size(), 0);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * GetDeviceId函数host存在
 */
TEST_F(DbTraceDatabaseTest, TestGetDeviceIdWithHostExist) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestGetDeviceIdWithHostExist";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::PYTORCH, "TestGetDeviceIdWithHostExist");
    std::recursive_mutex testMutex;
    MockDatabase database(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (999, 8), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    std::string hostSql = "CREATE TABLE HOST_INFO (hostUid TEXT,hostName TEXT);";
    DatabaseTestCaseMockUtil::CreateTable(db, hostSql);
    insertSql =
        "INSERT INTO \"main\".\"HOST_INFO\" (\"hostUid\", \"hostName\") VALUES ('3203900921565068809', 'ubuntu');";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    std::string fileId = "ubuntu3203900921565068809 999";
    std::string deviceId = database.GetDeviceId(fileId);
    const std::string expectDeviceId = "8";
    EXPECT_EQ(deviceId, expectDeviceId);
    EXPECT_EQ(database.GetDeviceId("Baseline_" + fileId), expectDeviceId);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

/**
 * GetDeviceId函数host不存在
 */
TEST_F(DbTraceDatabaseTest, TestGetDeviceIdWithHostNotExist) {
    class MockDatabase : public Dic::Module::FullDb::DbTraceDataBase {
      public:
        explicit MockDatabase(std::recursive_mutex &sqlMutex) : DbTraceDataBase(sqlMutex) {}
        void SetDbPtr(sqlite3 *dbPtr) {
            isOpen = true;
            db = dbPtr;
            path = "TestGetDeviceIdWithHostNotExist";
            return;
        }
    };
    Dic::Protocol::DataBaseManager::Instance().Clear();
    Dic::Protocol::DataBaseManager::Instance().SetFileType(
        Dic::Protocol::FileType::PYTORCH, "TestGetDeviceIdWithHostNotExist");
    std::recursive_mutex testMutex;
    MockDatabase database(testMutex);
    sqlite3 *db = nullptr;
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::OpenDBAndCreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (999, 8), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    std::string fileId = "276878";
    std::string deviceId = database.GetDeviceId(fileId);
    const std::string expectDeviceId = "7";
    EXPECT_EQ(deviceId, expectDeviceId);
    Dic::Protocol::DataBaseManager::Instance().Clear();
}

TEST_F(DbTraceDatabaseTest, TestQueryAffinityOptimizerWhenDbNotOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    const Dic::Protocol::KernelDetailsParams params;
    const std::string optimizers;
    std::vector<Dic::Protocol::ThreadTraces> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAffinityOptimizer(params, optimizers, data, minTimestamp);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryAffinityOptimizerWhenTableExist) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES ('1723510445651039490', '1723510445651061410', 17738580008830245, 0, 268435456, NULL, NULL, NULL, "
        "NULL, NULL, 50002, 3);";
    std::string strData =
        "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (268435456, 'originOptimizer');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    database.SetDbPtr(db);
    Dic::Protocol::KernelDetailsParams params;
    params.orderBy = "name";
    params.order = "DESC";
    const std::string optimizers = "originOptimizer";
    std::vector<Dic::Protocol::ThreadTraces> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAffinityOptimizer(params, optimizers, data, minTimestamp);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryAffinityOptimizerWhenTableNotExist) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    database.SetDbPtr(db);
    Dic::Protocol::KernelDetailsParams params;
    params.orderBy = "name";
    params.order = "DESC";
    const std::string optimizers = "originOptimizer";
    std::vector<Dic::Protocol::ThreadTraces> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAffinityOptimizer(params, optimizers, data, minTimestamp);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryAICpuOpCanBeOptimizedWhenDbNotOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    const Dic::Protocol::KernelDetailsParams params;
    const std::vector<std::string> replace;
    const std::map<std::string, Dic::Module::Timeline::AICpuCheckDataType> dataType;
    std::vector<Dic::Protocol::KernelBaseInfo> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAICpuOpCanBeOptimized(params, replace, dataType, data, minTimestamp);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryAICpuOpCanBeOptimizedWhenDbOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_TASK, TableName::DB_COMPUTE_TASK_INFO};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string comData = "INSERT INTO \"main\".\"COMPUTE_TASK_INFO\" (\"name\", \"globalTaskId\", \"blockNum\", "
                          "\"mixBlockDim\", \"taskType\", \"opType\", \"inputFormats\", \"inputDataTypes\", "
                          "\"inputShapes\", \"outputFormats\", \"outputDataTypes\", \"outputShapes\", \"attrInfo\", "
                          "\"waitNs\") VALUES (3, 1, 8, 0, 1, 2, 6, 4, 8, 6, 5, 10, 5, 1240);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'AI_CPU');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (2, 'duration');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (3, 'MIX_AIV');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (4, 'NonZero');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (5, 'N/A');";
    std::string taskData = "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", "
                           "\"globalTaskId\", \"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", "
                           "\"modelId\", \"depth\") VALUES (1723510445634242160, 1723510445634253160, 0, 4294967295, "
                           "1, 4130085, 293, 4294967295, 0, 39, 4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, comData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    database.SetDbPtr(db);
    Dic::Protocol::KernelDetailsParams params;
    params.orderBy = "name";
    params.order = "DESC";
    std::vector<std::string> replace = {"duration"};
    std::map<std::string, Dic::Module::Timeline::AICpuCheckDataType> dataType;
    Dic::Module::Timeline::AICpuCheckDataType aiCpuCheckDataType;
    aiCpuCheckDataType.input.emplace_back("lll");
    aiCpuCheckDataType.output.emplace_back("mmm");
    dataType["other"] = aiCpuCheckDataType;
    std::vector<Dic::Protocol::KernelBaseInfo> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAICpuOpCanBeOptimized(params, replace, dataType, data, minTimestamp);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenSqlInject) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    requestParams.orderBy = "lll@#";
    const uint64_t minTimestamp = 0;
    const std::vector<uint64_t> traceId = {0};
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenDbNotOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    const std::vector<uint64_t> traceId = {0};
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenDbOpenHardWare) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_TASK, TableName::DB_COMPUTE_TASK_INFO};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"0"}});
    requestParams.metaTypeList = {"Ascend Hardware"};
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    const std::vector<uint64_t> traceId = {0};
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenDbOpenHardWareAndOverlap_NameInvalidForOverlap) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_TASK, TableName::DB_CANN_API,
        TableName::DB_COMMUNICATION_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_PYTORCH_API,
        TableName::DB_MSTX_EVENTS, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string taskData =
        "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", \"globalTaskId\", "
        "\"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", \"modelId\", \"depth\") "
        "VALUES (1742699319641107170, 1742699319641107190, 0, 72907, 7480, 1984976, 1, 4294967295, 2, 12658, "
        "4294967295, 0);";
    std::string overlapData =
        "INSERT INTO \"main\".\"OVERLAP_ANALYSIS\" (\"id\", \"deviceId\", \"startNs\", \"endNs\", \"type\") VALUES "
        "(103984, 0, 1742699321190093818, 1742699321190208301, 2);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'EVENT_WAIT');";
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"2"}});
    requestParams.name = "EVENT_WAIT";
    requestParams.rankId = "0";
    requestParams.startTime = 1742699319641100000;
    requestParams.endTime = 1742699321190208302;
    requestParams.pageSize = 10;
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    requestParams.metaTypeList = {"Ascend Hardware"};
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    uint64_t trackId = TrackInfoManager::Instance().GetTrackId("0", "17738580008830245", "2");
    const std::vector<uint64_t> traceIds = {trackId};
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceIds);
    EXPECT_EQ(result, true);
    EXPECT_EQ(responseBody.sameOperatorsDetails.size(), 1);
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].pid, "Ascend Hardware");
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenHavingDeviceMSTXEvents) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_TASK, TableName::DB_CANN_API,
        TableName::DB_COMMUNICATION_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_PYTORCH_API,
        TableName::DB_MSTX_EVENTS, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(db, taskIncludingMSTXInsert1);
    DatabaseTestCaseMockUtil::InsertData(db, mstxTableInsert1);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsTableInsert1);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.processes.push_back(SimpleProcess{"Ascend Hardware", {"2", "2_239", "2_240"}});
    requestParams.name = "start";
    requestParams.rankId = "0";
    requestParams.startTime = 1720000000000000000; // 1720000000000000000
    requestParams.endTime = 1740000000000000000; // 1740000000000000000
    requestParams.pageSize = 10; // 10
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    requestParams.metaTypeList = {"Ascend Hardware"};
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    uint64_t trackId1 = TrackInfoManager::Instance().GetTrackId("0", "Ascend Hardware", "2");
    uint64_t trackId2 = TrackInfoManager::Instance().GetTrackId("0", "Ascend Hardware", "2_239");
    uint64_t trackId3 = TrackInfoManager::Instance().GetTrackId("0", "Ascend Hardware", "2_240");
    const std::vector<uint64_t> traceIds = {trackId1, trackId2, trackId3};
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceIds);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.sameOperatorsDetails.size(), 1);
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].pid, "Ascend Hardware");
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenCANN) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_TASK, TableName::DB_CANN_API,
        TableName::DB_COMMUNICATION_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_PYTORCH_API,
        TableName::DB_MSTX_EVENTS, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.rankId = "";
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"0"}});
    requestParams.metaTypeList = {"CANN_API"};
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    requestParams.pageSize = 10;
    requestParams.current = 1;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    std::vector<uint64_t> traceId;
    for (const auto &process : requestParams.processes) {
        for (const auto &tid : process.tidList) {
            traceId.emplace_back(TrackInfoManager::Instance().GetTrackId(requestParams.rankId, process.pid, tid));
        }
    }
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, QueryThreadSameOperatorsDetailsTreatsQuotedPidAsLiteral) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, {TableName::DB_STRING_IDS, TableName::DB_CANN_API});
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO STRING_IDS(id, value) VALUES (1, 'op');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO CANN_API(startNs, endNs, type, globalTid, name, depth) VALUES (10, 20, 0, 42, 1, 0);");
    database.SetDbPtr(db);

    Dic::Protocol::UnitThreadsOperatorsParams params;
    params.rankId = "0";
    params.metaTypeList = {"CANN_API"};
    params.name = "op";
    params.endTime = 20;
    params.orderBy = "timestamp";
    params.current = 1;
    params.pageSize = 10;
    auto &tracks = TrackInfoManager::Instance();
    Dic::Protocol::UnitThreadsOperatorsBody matchingBody;
    ASSERT_TRUE(database.QueryThreadSameOperatorsDetails(params, matchingBody, 0,
        {tracks.GetTrackId(params.rankId, "42", "0")}));
    ASSERT_EQ(matchingBody.sameOperatorsDetails.size(), 1);
    EXPECT_EQ(matchingBody.sameOperatorsDetails.front().pid, "42");

    Dic::Protocol::UnitThreadsOperatorsBody quotedBody;
    ASSERT_TRUE(database.QueryThreadSameOperatorsDetails(params, quotedBody, 0,
        {tracks.GetTrackId(params.rankId, "42';worker", "0")}));
    EXPECT_TRUE(quotedBody.sameOperatorsDetails.empty());
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenMstx) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_TASK, TableName::DB_CANN_API,
        TableName::DB_COMMUNICATION_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_PYTORCH_API,
        TableName::DB_MSTX_EVENTS, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.rankId = "";
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"0"}});
    requestParams.metaTypeList = {"MSTX_EVENTS"};
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    requestParams.current = 1;
    requestParams.pageSize = 10;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    std::vector<uint64_t> traceId;
    for (const auto &process : requestParams.processes) {
        for (const auto &tid : process.tidList) {
            traceId.emplace_back(TrackInfoManager::Instance().GetTrackId(requestParams.rankId, process.pid, tid));
        }
    }
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenApi) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_TASK, TableName::DB_CANN_API,
        TableName::DB_COMMUNICATION_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_PYTORCH_API,
        TableName::DB_MSTX_EVENTS, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES ('1723510445651039490', '1723510445651061410', 17738580008830245, 0, 268435456, NULL, NULL, NULL, "
        "NULL, NULL, 50002, 3);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (268435456, 'FORMAT_ND');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.rankId = "";
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"0"}});
    requestParams.metaTypeList = {"PYTORCH_API"};
    requestParams.orderBy = "duration";
    requestParams.order = "DESC";
    const uint64_t min = 0;
    const uint64_t max = 1823510445651061410;
    requestParams.startTime = min;
    requestParams.endTime = max;
    requestParams.name = "FORMAT_ND";
    requestParams.current = 1;
    requestParams.pageSize = 10;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    std::vector<uint64_t> traceId;
    for (const auto &process : requestParams.processes) {
        for (const auto &tid : process.tidList) {
            traceId.emplace_back(TrackInfoManager::Instance().GetTrackId(requestParams.rankId, process.pid, tid));
        }
    }
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    EXPECT_EQ(result, true);
    ASSERT_EQ(responseBody.sameOperatorsDetails.size(), 1);
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].tid, "pytorch");
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].depth, 3);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenPythonStack) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES ('100', '130', 17738580008830245, 0, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3),"
        "('140', '170', 17738580008830245, 0, 268435456, NULL, NULL, NULL, NULL, NULL, 50003, 1);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (268435456, 'FORMAT_ND');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.rankId = "";
    requestParams.processes.push_back(SimpleProcess{"17738580008830245", {"python_stack:17738580008830245"}});
    requestParams.metaTypeList = {"PYTORCH_API_PYTHON_STACK"};
    requestParams.isPythonStack = true;
    requestParams.orderBy = "timestamp";
    requestParams.order = "ASC";
    requestParams.startTime = 0;
    requestParams.endTime = 200;
    requestParams.name = "FORMAT_ND";
    requestParams.current = 1;
    requestParams.pageSize = 10;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    std::vector<uint64_t> traceId;
    for (const auto &process : requestParams.processes) {
        for (const auto &tid : process.tidList) {
            traceId.emplace_back(TrackInfoManager::Instance().GetTrackId(requestParams.rankId, process.pid, tid));
        }
    }
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, 0, traceId);
    EXPECT_EQ(result, true);
    ASSERT_EQ(responseBody.sameOperatorsDetails.size(), 1);
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].tid, "python_stack:17738580008830245");
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].pid, "17738580008830245");
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].id, "2");
    EXPECT_EQ(responseBody.sameOperatorsDetails[0].depth, 1);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadSameOperatorsDetailsWhenOsrt) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_OSRT_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string osrtData = "INSERT INTO OSRT_API (name, globalTid, startNs, endNs) VALUES (100, 324875, 199, 2540);";
    std::string stringIdsData = "INSERT INTO STRING_IDS (id, value) VALUES (100, 'add');";
    DatabaseTestCaseMockUtil::InsertData(db, osrtData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitThreadsOperatorsParams requestParams;
    requestParams.rankId = "";
    requestParams.processes.push_back(SimpleProcess{"324875", {"0"}});
    requestParams.metaTypeList = {"OSRT_API"};
    requestParams.orderBy = "timestamp";
    requestParams.order = "DESC";
    const uint64_t min = 0;
    const uint64_t max = 3000;
    requestParams.startTime = min;
    requestParams.endTime = max;
    requestParams.name = "add";
    requestParams.pageSize = 10; // 10
    requestParams.current = 1;
    Dic::Protocol::UnitThreadsOperatorsBody responseBody;
    const uint64_t minTimestamp = 0;
    std::vector<uint64_t> traceId;
    for (const auto &process : requestParams.processes) {
        for (const auto &tid : process.tidList) {
            traceId.emplace_back(TrackInfoManager::Instance().GetTrackId(requestParams.rankId, process.pid, tid));
        }
    }
    bool result = database.QueryThreadSameOperatorsDetails(requestParams, responseBody, minTimestamp, traceId);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.sameOperatorsDetails.size(), 1);
}

TEST_F(DbTraceDatabaseTest, QueryRankOffsetHostSlicesReturnsOnlyMatchingSlices) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS,
        TableName::DB_PYTORCH_API, TableName::DB_OSRT_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(
        db, "INSERT INTO STRING_IDS (id, value) VALUES (1, 'rank_offset_target'), (2, 'rank_offset_other');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, name, depth) "
        "VALUES (100, 130, 0, 10, 1, 1, 0);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, sequenceNumber, fwdThreadId, "
        "inputDtypes, inputShapes, callchainId, type, depth) VALUES (140, 180, 20, 2, 2, NULL, NULL, NULL, "
        "NULL, NULL, 0, 0);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO MSTX_EVENTS (startNs, endNs, eventType, rangeId, category, message, globalTid, "
        "endGlobalTid, domainId, connectionId, depth) VALUES (190, 210, 0, 0, 0, 2, 30, 30, 0, 3, 0);");
    DatabaseTestCaseMockUtil::InsertData(
        db, "INSERT INTO OSRT_API (name, globalTid, startNs, endNs) VALUES (2, 40, 220, 240);");
    database.SetDbPtr(db);
    Dic::Module::Timeline::TraceTime::Instance().Reset();
    Dic::Module::Timeline::TraceTime::Instance().UpdateTime(20, 300);

    std::vector<Dic::Protocol::SimpleSlice> slices;
    bool result = database.QueryHostSlicesByName("rank_offset_target", "CANN_API", slices);

    ASSERT_TRUE(result);
    ASSERT_EQ(slices.size(), 1);
    EXPECT_EQ(slices.front().pid, "10");
    EXPECT_EQ(slices.front().timestamp, 100);
    Dic::Module::Timeline::TraceTime::Instance().Reset();
}

TEST_F(DbTraceDatabaseTest, QueryRankOffsetPythonStackSlicesReturnsOnlyPythonStack) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO STRING_IDS (id, value) VALUES (1, 'multiprocessing/popen_fork.py(19): __init__');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, sequenceNumber, fwdThreadId, "
        "inputDtypes, inputShapes, callchainId, type, depth) VALUES "
        "(100, 130, 1704908, 1, 1, NULL, NULL, NULL, NULL, NULL, 50002, 0),"
        "(140, 180, 1704908, 2, 1, NULL, NULL, NULL, NULL, NULL, 50003, 1);");
    database.SetDbPtr(db);

    std::vector<Dic::Protocol::SimpleSlice> slices;
    bool result = database.QueryHostSlicesByName(
        "multiprocessing/popen_fork.py(19): __init__", "PYTORCH_API_PYTHON_STACK", slices);

    ASSERT_TRUE(result);
    ASSERT_EQ(slices.size(), 1);
    EXPECT_EQ(slices.front().pid, "1704908");
    EXPECT_EQ(slices.front().metaType, "PYTORCH_API_PYTHON_STACK");
    EXPECT_EQ(slices.front().timestamp, 140);
    EXPECT_EQ(slices.front().duration, 40);
}

TEST_F(DbTraceDatabaseTest, QueryRankOffsetPytorchApiSlicesExcludesPythonStack) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO STRING_IDS (id, value) VALUES (1, 'rank_offset_target');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, sequenceNumber, fwdThreadId, "
        "inputDtypes, inputShapes, callchainId, type, depth) VALUES "
        "(100, 130, 20, 1, 1, NULL, NULL, NULL, NULL, NULL, 50002, 0),"
        "(140, 180, 30, 2, 1, NULL, NULL, NULL, NULL, NULL, 50003, 1);");
    database.SetDbPtr(db);

    std::vector<Dic::Protocol::SimpleSlice> slices;
    bool result = database.QueryHostSlicesByName("rank_offset_target", "PYTORCH_API", slices);

    ASSERT_TRUE(result);
    ASSERT_EQ(slices.size(), 1);
    EXPECT_EQ(slices.front().pid, "20");
    EXPECT_EQ(slices.front().metaType, "PYTORCH_API");
    EXPECT_EQ(slices.front().timestamp, 100);
}

TEST_F(DbTraceDatabaseTest, QueryRankOffsetDeviceSlicesReturnsOnlyMatchingSlices) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_TASK, TableName::DB_COMPUTE_TASK_INFO,
        TableName::DB_COMMUNICATION_SCHEDULE_TASK_INFO, TableName::DB_COMMUNICATION_OP, TableName::DB_OVERLAP_ANALYSIS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO STRING_IDS (id, value) VALUES (1, 'rank_offset_device_target'), "
        "(2, 'rank_offset_device_other'), (3, 'task_type');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, globalPid, taskType, "
        "contextId, streamId, taskId, modelId, depth) VALUES "
        "(100, 160, 0, 19, 1000, 1, 3, 0, 7, 0, 0, 0),"
        "(200, 260, 0, 29, 1001, 1, 3, 0, 8, 0, 0, 0);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO COMPUTE_TASK_INFO (name, globalTaskId, blockNum, mixBlockDim, taskType, opType, inputFormats, "
        "inputDataTypes, inputShapes, outputFormats, outputDataTypes, outputShapes, attrInfo, waitNs) "
        "VALUES (1, 1000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),"
        "(2, 1001, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO COMMUNICATION_OP (opName, startNs, endNs, connectionId, groupName, opId, relay, retry, "
        "dataType, algType, count, opType, waitNs, deviceId) VALUES (2, 300, 360, 19, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0);");
    database.SetDbPtr(db);

    std::vector<Dic::Protocol::SimpleSlice> slices;
    bool result = database.QueryDeviceSlicesByName("0", "rank_offset_device_target", "Ascend Hardware", slices);

    ASSERT_TRUE(result);
    ASSERT_EQ(slices.size(), 1);
    EXPECT_EQ(slices.front().pid, "Ascend Hardware");
}

TEST_F(DbTraceDatabaseTest, TestQueryAclnnOpCountExceedThresholdWhenDbNotOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    Dic::Protocol::KernelDetailsParams params;
    params.current = 1;
    params.pageSize = 10;
    const uint64_t threshold = 0;
    std::vector<Dic::Protocol::KernelBaseInfo> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAclnnOpCountExceedThreshold(params, threshold, data, minTimestamp);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryAclnnOpCountExceedThresholdWhenDbOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO, TableName::DB_TASK};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string comData = "INSERT INTO \"main\".\"COMPUTE_TASK_INFO\" (\"name\", \"globalTaskId\", \"blockNum\", "
                          "\"mixBlockDim\", \"taskType\", \"opType\", \"inputFormats\", \"inputDataTypes\", "
                          "\"inputShapes\", \"outputFormats\", \"outputDataTypes\", \"outputShapes\", \"attrInfo\", "
                          "\"waitNs\") VALUES (1, 1, 8, 0, 1, 2, 6, 4, 8, 6, 5, 10, 5, 1240);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'aclnnuuuu8');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (2, 'duration');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (3, 'MIX_AIV');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (4, 'NonZero');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (5, 'N/A');";
    std::string taskData = "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", "
                           "\"globalTaskId\", \"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", "
                           "\"modelId\", \"depth\") VALUES (1723510445634242160, 1723510445634253160, 0, 4294967295, "
                           "1, 4130085, 293, 4294967295, 0, 39, 4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, comData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    database.SetDbPtr(db);
    Dic::Protocol::KernelDetailsParams params;
    params.orderBy = "name";
    params.order = "DESC";
    params.current = 1;
    params.pageSize = 10;
    const uint64_t threshold = 0;
    std::vector<Dic::Protocol::KernelBaseInfo> data;
    const uint64_t minTimestamp = 0;
    bool result = database.QueryAclnnOpCountExceedThreshold(params, threshold, data, minTimestamp);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryFusibleOpDataWhenDbOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    Dic::Protocol::KernelDetailsParams params;
    params.orderBy = "name";
    params.order = "DESC";
    std::vector<Dic::Module::Timeline::FuseableOpRule> rule;
    rule.push_back({{"Transpose"}, "", ""});
    Protocol::OperatorFusionResBody resBody;
    const uint64_t minTimestamp = 0;
    bool result0 = database.QueryFusibleOpData(params, rule, resBody, minTimestamp);
    EXPECT_EQ(result0, false);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_COMPUTE_TASK_INFO, TableName::DB_TASK};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string comData = "INSERT INTO \"main\".\"COMPUTE_TASK_INFO\" (\"name\", \"globalTaskId\", \"blockNum\", "
                          "\"mixBlockDim\", \"taskType\", \"opType\", \"inputFormats\", \"inputDataTypes\", "
                          "\"inputShapes\", \"outputFormats\", \"outputDataTypes\", \"outputShapes\", \"attrInfo\", "
                          "\"waitNs\") VALUES (1, 1, 8, 0, 1, 2, 6, 4, 8, 6, 5, 10, 5, 1240);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'Transpose');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (2, 'Transpose');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (3, 'MIX_AIV');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (4, 'NonZero');\n"
                          "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (5, 'N/A');";
    std::string taskData = "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", "
                           "\"globalTaskId\", \"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", "
                           "\"modelId\", \"depth\") VALUES (1723510445634242160, 1723510445634253160, 0, 4294967295, "
                           "1, 4130085, 293, 4294967295, 0, 39, 4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, comData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    database.SetDbPtr(db);
    bool result = database.QueryFusibleOpData(params, rule, resBody, minTimestamp);
    EXPECT_EQ(result, true);
    rule[0].opList.emplace_back("Transpose2");
    bool result2 = database.QueryFusibleOpData(params, rule, resBody, minTimestamp);
    EXPECT_EQ(result2, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryAffinityAPIDataWhenDbOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_STRING_IDS, TableName::DB_PYTORCH_API};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES ('1723510445651039490', '1723510445651061410', 17738580008830245, 0, 268435456, NULL, NULL, NULL, "
        "NULL, NULL, 50002, 3);";
    std::string strData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (268435456, 'npu::kkk');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, strData);
    database.SetDbPtr(db);
    const Dic::Protocol::KernelDetailsParams params;
    const std::set<std::string> pattern;
    const uint64_t minTimestamp = 0;
    std::map<uint64_t, std::vector<Dic::Protocol::FlowLocation>> data;
    std::map<uint64_t, std::vector<uint32_t>> indexes;
    bool result = database.QueryAffinityAPIData(params, pattern, minTimestamp, data, indexes);
    EXPECT_EQ(result, true);
}

TEST_F(DbTraceDatabaseTest, TestQueryAffinityAPIDataWhenDbNotOpen) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    const Dic::Protocol::KernelDetailsParams params;
    const std::set<std::string> pattern;
    const uint64_t minTimestamp = 0;
    std::map<uint64_t, std::vector<Dic::Protocol::FlowLocation>> data;
    std::map<uint64_t, std::vector<uint32_t>> indexes;
    bool result = database.QueryAffinityAPIData(params, pattern, minTimestamp, data, indexes);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestGetCounterUnitsAndDataTypesWhenACCPMU) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_ACC_PMU, TableName::DB_SOC_BANDWIDTH_LEVEL, TableName::DB_NPU_MEM,
        TableName::DB_HCCS, TableName::DB_PCIE, TableName::DB_AICORE_FREQ};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    database.SetDbPtr(db);
    const std::string fileId = "ll";
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metaData;
    bool result = database.QueryUnitsMetadata(fileId, metaData);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitsMetadataPlacesPythonStacksBeforeThreads)
{
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_PYTORCH_API, TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES "
        "(100, 150, 4294967297, 0, 1, NULL, NULL, NULL, NULL, NULL, 50002, 0),"
        "(110, 140, 4294967297, 0, 1, NULL, NULL, NULL, NULL, NULL, 50003, 1),"
        "(200, 260, 4294967298, 0, 1, NULL, NULL, NULL, NULL, NULL, 50002, 0),"
        "(300, 360, 4294967299, 0, 1, NULL, NULL, NULL, NULL, NULL, 50002, 0),"
        "(310, 350, 4294967299, 0, 1, NULL, NULL, NULL, NULL, NULL, 50003, 1);";
    const std::string stringData = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'PyTorch');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, stringData);
    database.SetDbPtr(db);
    database.InitMetaDataInfo();

    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metaData;
    database.QueryUnitsMetadata("9", metaData);
    ASSERT_EQ(metaData.size(), 1);
    ASSERT_EQ(metaData[0]->children.size(), 5);
    EXPECT_EQ(metaData[0]->children[1]->metaData.threadId, "1");
    EXPECT_EQ(metaData[0]->children[2]->metaData.threadId, "2");
    EXPECT_EQ(metaData[0]->children[2]->type, "process");
    EXPECT_EQ(metaData[0]->children[4]->metaData.threadId, "3");
    std::set<std::string> pythonStackThreadIds;
    std::set<std::string> pythonStackThreadNames;
    for (size_t index : {0U, 3U}) {
        const auto &pythonStack = metaData[0]->children[index];
        const auto &thread = metaData[0]->children[index + 1];
        ASSERT_NE(thread, nullptr);
        ASSERT_NE(pythonStack, nullptr);
        EXPECT_EQ(thread->type, "process");
        EXPECT_EQ(pythonStack->type, "thread");
        EXPECT_EQ(pythonStack->metaData.metaType, "PYTORCH_API_PYTHON_STACK");
        EXPECT_EQ(pythonStack->metaData.processId, thread->metaData.processId);
        EXPECT_EQ(pythonStack->metaData.processName, thread->metaData.processName);
        EXPECT_TRUE(std::none_of(thread->children.begin(), thread->children.end(), [](const auto &child) {
            return child->metaData.metaType == "PYTORCH_API_PYTHON_STACK";
        }));
        pythonStackThreadIds.emplace(pythonStack->metaData.threadId);
        pythonStackThreadNames.emplace(pythonStack->metaData.threadName);
    }
    EXPECT_EQ(pythonStackThreadIds, std::set<std::string>({"python_stack:4294967297", "python_stack:4294967299"}));
    EXPECT_EQ(pythonStackThreadNames, std::set<std::string>({"Python Stack 1", "Python Stack 3"}));
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitsMetadataWithOnlyPythonStack)
{
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_PYTORCH_API, TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    ASSERT_EQ(sqlite3_exec(db,
        "INSERT INTO PYTORCH_API(startNs, endNs, globalTid, name, type, depth) "
        "VALUES (100, 150, 4294967297, 1, 50003, 2);"
        "INSERT INTO STRING_IDS(id, value) VALUES (1, 'python_call');",
        nullptr, nullptr, nullptr), SQLITE_OK);
    database.SetDbPtr(db);

    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metaData;
    database.QueryUnitsMetadata("9", metaData);

    const auto *pythonStack = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "PYTORCH_API_PYTHON_STACK" &&
            track.metaData.processId == "4294967297";
    });
    ASSERT_NE(pythonStack, nullptr);
    EXPECT_EQ(pythonStack->metaData.threadId, "python_stack:4294967297");
    EXPECT_EQ(pythonStack->metaData.threadName, "Python Stack 1");
    EXPECT_EQ(pythonStack->metaData.maxDepth, 3);
}

TEST_F(DbTraceDatabaseTest, MetadataUsesPersistedDepthForIndependentOperatorLanes)
{
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> tables{TableName::DB_STRING_IDS, TableName::DB_ENUM_API_TYPE,
        TableName::DB_PYTORCH_API, TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_TASK};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, tables);
    ASSERT_EQ(sqlite3_exec(db,
        "CREATE TABLE DPU_TASK(dpuDeviceId INTEGER, globalTid INTEGER, startNs INTEGER, endNs INTEGER, "
        "globalTaskId INTEGER, streamId INTEGER, taskId INTEGER, opName INTEGER, args INTEGER, depth INTEGER);"
        "INSERT INTO STRING_IDS(id, value) VALUES (9, 'domain');"
        "INSERT INTO ENUM_API_TYPE(id, name) VALUES (10000, 'acl');"
        "INSERT INTO PYTORCH_API(startNs, endNs, globalTid, type, depth) VALUES "
        "('0', '10', 4294967297, 50002, 2), ('1', '9', 4294967297, 50002, 5), "
        "('2', '8', 4294967297, 50003, 8), ('3', '7', 8589934593, 50002, NULL);"
        "INSERT INTO CANN_API(startNs, endNs, type, globalTid, connectionId, depth) "
        "VALUES (0, 10, 10000, 4294967297, 1, 4);"
        "INSERT INTO MSTX_EVENTS(startNs, endNs, globalTid, domainId, connectionId, depth) "
        "VALUES (0, 10, 4294967297, 9, 200, 6);"
        "INSERT INTO TASK(startNs, endNs, deviceId, connectionId, streamId, depth) VALUES "
        "(0, 10, 0, 100, 1, 5), (1, 9, 0, 200, 2, 3);"
        "INSERT INTO DPU_TASK(startNs, endNs, globalTid, dpuDeviceId, streamId, depth) VALUES "
        "(0, 10, 4294967297, 0, 7, 4);",
        nullptr, nullptr, nullptr), SQLITE_OK);
    database.SetDbPtr(db);

    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> metaData;
    database.QueryUnitsMetadata("0", metaData);

    const auto *pytorch = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "PYTORCH_API" && track.metaData.processId == "4294967297" &&
            track.metaData.threadId == "pytorch";
    });
    const auto *pythonStack = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "PYTORCH_API_PYTHON_STACK" &&
            track.metaData.processId == "4294967297";
    });
    const auto *emptyPytorchLane = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "PYTORCH_API" && track.metaData.processId == "8589934593" &&
            track.metaData.threadId == "pytorch";
    });
    const auto *cann = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "CANN_API" && track.metaData.threadId == "10000";
    });
    const auto *mstx = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "MSTX_EVENTS" && track.metaData.processId == "4294967297" &&
            track.metaData.threadId == "9";
    });
    const auto *ordinaryTask = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "Ascend Hardware" && track.metaData.threadId == "1";
    });
    const auto *mstxTask = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "Ascend Hardware" && track.metaData.threadId == "2_9";
    });
    const auto *dpu = FindUnitTrack(metaData, [](const auto &track) {
        return track.metaData.metaType == "DPU" && track.metaData.processId == "DPU_4294967297_0" &&
            track.metaData.threadId == "7";
    });

    ASSERT_NE(pytorch, nullptr);
    ASSERT_NE(pythonStack, nullptr);
    ASSERT_NE(emptyPytorchLane, nullptr);
    ASSERT_NE(cann, nullptr);
    ASSERT_NE(mstx, nullptr);
    ASSERT_NE(ordinaryTask, nullptr);
    ASSERT_NE(mstxTask, nullptr);
    ASSERT_NE(dpu, nullptr);
    EXPECT_EQ(pytorch->metaData.maxDepth, 6);
    EXPECT_EQ(pythonStack->metaData.maxDepth, 9);
    EXPECT_EQ(emptyPytorchLane->metaData.maxDepth, 0);
    EXPECT_EQ(cann->metaData.maxDepth, 5);
    EXPECT_EQ(mstx->metaData.maxDepth, 7);
    EXPECT_EQ(ordinaryTask->metaData.maxDepth, 6);
    EXPECT_EQ(mstxTask->metaData.maxDepth, 4);
    EXPECT_EQ(dpu->metaData.maxDepth, 5);
}

TEST_F(DbTraceDatabaseTest, TestQueryThreadsWhenPythonStackThenReturnPythonStackTid)
{
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_PYTORCH_API, TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string pyData =
        "INSERT INTO \"main\".\"PYTORCH_API\" (\"startNs\", \"endNs\", \"globalTid\", \"connectionId\", \"name\", "
        "\"sequenceNumber\", \"fwdThreadId\", \"inputDtypes\", \"inputShapes\", \"callchainId\", \"type\", \"depth\") "
        "VALUES (100, 150, 4294967297, 0, 1, NULL, NULL, NULL, NULL, NULL, 50003, 4),"
        "(110, 130, 4294967297, 0, 2, NULL, NULL, NULL, NULL, NULL, 50003, 5);";
    const std::string stringData =
        "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (1, 'stack_op'), (2, 'stack_child');";
    DatabaseTestCaseMockUtil::InsertData(db, pyData);
    DatabaseTestCaseMockUtil::InsertData(db, stringData);
    database.SetDbPtr(db);

    Dic::Protocol::UnitThreadsParams params;
    params.rankId = "9";
    params.startTime = 0;
    params.endTime = 200;
    params.startDepth = "4";
    params.endDepth = "5";
    params.metadataList.emplace_back(Dic::Protocol::Metadata{.tid = "pytorch",
        .pid = "4294967297",
        .metaType = "PYTORCH_API",
        .isPythonStack = true});
    Dic::Protocol::UnitThreadsBody body;
    bool result = database.QueryThreads(params, body, 0, {0});

    ASSERT_TRUE(result);
    ASSERT_EQ(body.data.size(), 2);
    auto parent = std::find_if(body.data.begin(), body.data.end(),
        [](const auto &item) { return item.title == "stack_op"; });
    ASSERT_NE(parent, body.data.end());
    EXPECT_EQ(parent->selfTime, 30);
    ASSERT_EQ(parent->processMap.count("4294967297"), 1);
    EXPECT_EQ(parent->processMap["4294967297"], std::set<std::string>({"python_stack:4294967297"}));
    EXPECT_EQ(parent->metaTypeList, std::set<std::string>({"PYTORCH_API_PYTHON_STACK"}));
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsWhenConnectionIdIsEmptyThenReturnFalse) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    for (const auto &item : Dic::FULL_DB_TABLE_MAP) {
        DatabaseTestCaseMockUtil::CreateTable(db, item.second);
    }
    database.SetDbPtr(db);
    const Dic::Protocol::UnitFlowsParams requestParams;
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    EXPECT_EQ(result, false);
    RestoreRepoFunc();
}

// 仅本需求的用例复用夹具；TearDown 保证 ASSERT 提前结束时也恢复测试桩。
class GraphUnitFlowsTest : public DbTraceDatabaseTest {
  protected:
    std::recursive_mutex testMutex;
    MockDatabase2 database{testMutex};
    sqlite3 *db = nullptr;
    Dic::Protocol::UnitFlowsParams params;
    Dic::Protocol::UnitFlowsBody body;
    void SetUp() override {
        DatabaseTestCaseMockUtil::OpenDB(db);
        for (const auto &item : Dic::FULL_DB_TABLE_MAP) {
            DatabaseTestCaseMockUtil::CreateTable(db, item.second);
        }
        DatabaseTestCaseMockUtil::CreateTablesFromList(db, {TableName::DB_RANK_DEVICE_MAP});
        params.metaType = "CANN_API";
        params.id = "7";
        params.rankId = "15";
    }
    void Load(const std::string &sql) {
        DatabaseTestCaseMockUtil::InsertData(db, sql);
        database.SetDbPtr(db);
        MockNpuInfoRepoFunc();
    }
    void TearDown() override { RestoreRepoFunc(); }
    ::testing::AssertionResult Query(const std::string &type, const std::string &id,
        std::initializer_list<std::pair<const char *, size_t>> groups) {
        params.metaType = type;
        params.id = id;
        body.unitAllFlows.clear();
        if (!database.QueryUnitFlows(params, body, 100, 0) || body.unitAllFlows.size() != groups.size()) {
            return ::testing::AssertionFailure() << "Unexpected query result or group count for " << type;
        }
        size_t index = 0;
        for (const auto &expected : groups) {
            const auto &actual = body.unitAllFlows[index++];
            if (actual.cat != expected.first || actual.flows.size() != expected.second) {
                return ::testing::AssertionFailure() << "Expected " << expected.first << " with " << expected.second
                    << " flows; got " << actual.cat << " with " << actual.flows.size();
            }
        }
        return ::testing::AssertionSuccess();
    }
};

TEST_F(GraphUnitFlowsTest, ModelExecuteUnitFlowsUseModelTaskAndSignedIdsForBothSelections) {
    Load(
        "INSERT INTO STRING_IDS(id,value) VALUES(13,'MODEL_EXECUTE'),(14,'NOTIFY_WAIT'),"
        "(15,'aclmdlRIExecuteAsync');"
        "INSERT INTO CANN_API(startNs,endNs,type,globalTid,connectionId,name,depth) "
        "VALUES(110,120,20000,4294967298,7,15,2);"
        // 将无关任务放在前面，验证终点由任务类型决定，而不是简单取第一条记录。
        "INSERT INTO TASK(startNs,endNs,deviceId,connectionId,globalTaskId,globalPid,taskType,streamId,depth) "
        "VALUES(125,129,15,7,1,1,14,46,0),(130,150,15,7,2,1,13,46,4);"
        // 产品启动会为其他类别补齐临时空表；不插入这些类别的数据，验证模型连线仍能独立识别。
        "INSERT INTO RANK_DEVICE_MAP(rankId,deviceId) VALUES(15,15);");
    for (const std::string connectionId : {"7", "-2"}) {
        SCOPED_TRACE(connectionId);
        DatabaseTestCaseMockUtil::InsertData(db, "UPDATE CANN_API SET connectionId=" + connectionId +
            "; UPDATE TASK SET connectionId=" + connectionId + ";");
        for (const auto &selection : std::vector<std::pair<std::string, std::string>>{
                 {"CANN_API", connectionId}, {"Ascend Hardware", "2"}}) {
            ASSERT_TRUE(Query(selection.first, selection.second, {{"HostToDevice(Graph)", 1}}));
            const auto &flow = body.unitAllFlows[0].flows[0];
            EXPECT_EQ(flow.cat, "HostToDevice(Graph)");
            EXPECT_EQ(flow.id, connectionId);
            EXPECT_EQ(flow.from.id, connectionId);
            EXPECT_EQ(flow.from.timestamp, 10U);
            EXPECT_EQ(flow.from.depth, 2U);
            EXPECT_EQ(flow.from.tid, "20000");
            EXPECT_EQ(flow.to.id, "2");
            EXPECT_EQ(flow.to.timestamp, 30U);
            EXPECT_EQ(flow.to.duration, 20U);
            EXPECT_EQ(flow.to.depth, 4U);
            EXPECT_EQ(flow.to.tid, "46");
            EXPECT_EQ(flow.to.name, "MODEL_EXECUTE");
            EXPECT_EQ(flow.to.rankId, "15");
        }
    }
}

TEST_F(GraphUnitFlowsTest, BaselineGraphPreservesCategorySelectedTaskAndDeviceIsolation) {
    Load("INSERT INTO STRING_IDS(id,value) VALUES(13,'MODEL_EXECUTE'),(14,'NOTIFY_WAIT'),(15,'replay');"
         "INSERT INTO CANN_API(startNs,endNs,type,globalTid,connectionId,name,depth) "
         "VALUES(110,120,20000,4294967298,7,15,2);"
         "INSERT INTO TASK(startNs,endNs,deviceId,connectionId,globalTaskId,globalPid,taskType,streamId,depth) "
         "VALUES(125,129,15,7,1,1,14,46,0),(130,150,15,7,2,1,13,46,4),"
         "(140,160,15,7,3,1,13,47,4),(120,140,16,7,4,1,13,46,4);"
         "INSERT INTO RANK_DEVICE_MAP(rankId,deviceId) VALUES(15,15),(16,16);");
    for (const std::string rank : {"15", "Baseline_15"}) {
        SCOPED_TRACE(rank);
        params.rankId = rank;
        // Host选择首个有效模型任务，Device选择保留后续模型任务，不能回退为普通连线。
        for (const auto &[type, selected, target] : std::vector<std::array<std::string, 3>>{
                 {"CANN_API", "7", "2"}, {"Ascend Hardware", "3", "3"}}) {
            SCOPED_TRACE(type);
            ASSERT_TRUE(Query(type, selected, {{"HostToDevice(Graph)", 1}}));
            const auto &flow = body.unitAllFlows[0].flows[0];
            EXPECT_EQ(flow.to.id, target);
            EXPECT_EQ(flow.to.name, "MODEL_EXECUTE");
            EXPECT_EQ(flow.from.rankId, rank);
            EXPECT_EQ(flow.to.rankId, "15");
        }
        // 去除展示前缀不能放宽设备匹配，也不能回退到当前卡的其他模型任务。
        params.metaType = "Ascend Hardware";
        params.id = "4";
        body.unitAllFlows.clear();
        EXPECT_FALSE(database.QueryUnitFlows(params, body, 100, 0));
        EXPECT_TRUE(body.unitAllFlows.empty());
    }
}

TEST_F(GraphUnitFlowsTest, GraphReturnsOneTargetAndPreservesSelectedHardwareTask) {
    Load("INSERT INTO STRING_IDS(id,value) VALUES(13,'MODEL_EXECUTE'),(14,'NOTIFY_WAIT'),(15,'replay');"
         "INSERT INTO CANN_API(startNs,endNs,type,globalTid,connectionId,name,depth) "
         "VALUES(110,120,20000,4294967298,7,15,2),(110,120,20000,4294967298,8,15,2);"
         "INSERT INTO TASK(startNs,endNs,deviceId,connectionId,globalTaskId,globalPid,taskType,streamId,depth) "
         "VALUES(125,129,15,7,1,1,14,46,0),(130,150,15,7,2,1,13,46,4),"
         "(140,160,15,7,3,1,13,46,4),(150,170,15,7,4,1,13,47,4),"
         "(160,180,15,8,5,1,13,46,4),(100,120,15,7,6,2,13,46,4),"
         "(120,140,16,7,7,1,13,46,4);"
         "INSERT INTO RANK_DEVICE_MAP(rankId,deviceId) VALUES(15,15),(16,16);");
    for (const std::string id : {"7", "-2"}) {
        SCOPED_TRACE(id);
        DatabaseTestCaseMockUtil::InsertData(db,
            "UPDATE CANN_API SET connectionId=" + id + " WHERE connectionId=7;"
            "UPDATE TASK SET connectionId=" + id + " WHERE connectionId=7;");
        // CPU 只连首个有效模型；选中同泳道的后续任务或另一泳道任务时，必须保留所选任务。
        const std::vector<std::array<std::string, 4>> selections{
            {"CANN_API", id, "2", "46"}, {"Ascend Hardware", "3", "3", "46"},
            {"Ascend Hardware", "4", "4", "47"}, {"CANN_API", "8", "5", "46"}};
        for (const auto &[type, selected, target, lane] : selections) {
            SCOPED_TRACE(type + ":" + selected);
            ASSERT_TRUE(Query(type, selected, {{"HostToDevice(Graph)", 1}}));
            const auto &flow = body.unitAllFlows[0].flows[0];
            EXPECT_EQ(flow.id, target == "5" ? "8" : id);
            EXPECT_EQ(flow.from.id, flow.id);
            EXPECT_EQ(flow.to.id, target);
            EXPECT_EQ(flow.to.tid, lane);
            EXPECT_EQ(flow.to.name, "MODEL_EXECUTE");
            EXPECT_EQ(flow.to.rankId, "15");
        }
        // 同卡的等待任务和不满足Graph条件的任务仍保留legacy关系，终点必须是所选任务。
        for (const auto *invalid : {"1", "6"}) {
            SCOPED_TRACE(invalid);
            ASSERT_TRUE(Query("Ascend Hardware", invalid, {{"HostToDevice", 1}}));
            const auto &flow = body.unitAllFlows[0].flows[0];
            EXPECT_EQ(flow.to.id, invalid);
            EXPECT_EQ(flow.to.rankId, "15");
        }
        // 卡15请求不能借用卡16的任务，也不能回退到卡15的其他任务冒充所选端点。
        params.metaType = "Ascend Hardware";
        params.id = "7";
        body.unitAllFlows.clear();
        EXPECT_FALSE(database.QueryUnitFlows(params, body, 100, 0));
        EXPECT_TRUE(body.unitAllFlows.empty());
    }
}

TEST_F(GraphUnitFlowsTest, ModelExecuteUsesIndependentCategoryAndPreservesLegacyPriority) {
    Load(
        "INSERT INTO STRING_IDS(id,value) VALUES(13,'MODEL_EXECUTE'),(14,'NOTIFY_WAIT'),"
        "(15,'aclmdlRIExecuteAsync'),(16,'hcom'),(17,'aten::add');"
        "INSERT INTO CANN_API(startNs,endNs,type,globalTid,connectionId,name,depth) "
        "VALUES(110,120,20000,4294967298,7,15,2);"
        "INSERT INTO TASK(startNs,endNs,deviceId,connectionId,globalTaskId,globalPid,taskType,streamId,depth) "
        "VALUES(130,150,0,7,1,1,13,46,4);"
        "INSERT INTO MSTX_EVENTS(startNs,endNs,globalTid,connectionId,message,domainId,depth) "
        "VALUES(105,125,4294967298,7,15,9,0);"
        "INSERT INTO PYTORCH_API(startNs,endNs,globalTid,connectionId,name,type,depth) "
        "VALUES(100,120,4294967298,1,17,50002,0);"
        "INSERT INTO CONNECTION_IDS(id,connectionId) VALUES(1,7);"
        // NPU 测试桩返回 device 0，通信与硬件统一放在当前卡，避免构造跨卡的假旁路。
        "INSERT INTO RANK_DEVICE_MAP(rankId,deviceId) VALUES(0,0);"
        "INSERT INTO COMMUNICATION_OP(opName,startNs,endNs,connectionId,groupName,opId,deviceId) "
        "VALUES(16,135,155,7,9,1,0);");
    params.rankId = "0";
    // 保持原有 MSTX 优先级，不能为了新增类别抢占原本明确属于 MSTX 的事件。
    ASSERT_TRUE(Query("CANN_API", "7", {{"MsTx", 1}}));
    EXPECT_EQ(body.unitAllFlows[0].flows[0].from.timestamp, 5U);
    EXPECT_EQ(body.unitAllFlows[0].flows[0].to.tid, "46_9");

    // 选中 MSTX 自身时仍只走原来的类别，不因为同关联 ID 存在模型任务就追加新连线。
    ASSERT_TRUE(Query("MSTX_EVENTS", "1", {{"MsTx", 1}}));

    DatabaseTestCaseMockUtil::InsertData(db, "DELETE FROM MSTX_EVENTS;");
    // 仅把 CANN→Hardware 替换为图回放关系，保留同链路的通信和 Python 下发旁路。
    for (const auto &selection : std::vector<std::pair<std::string, std::string>>{
             {"CANN_API", "7"}, {"Ascend Hardware", "1"}}) {
        ASSERT_TRUE(Query(selection.first, selection.second,
            {{"HostToDevice", 1}, {"async_npu", 2}, {"HostToDevice(Graph)", 1}}));
        EXPECT_EQ(body.unitAllFlows[0].flows[0].to.metaType, "HCCL");
        EXPECT_EQ(body.unitAllFlows[0].flows[0].to.id, "1");
        EXPECT_EQ(body.unitAllFlows[1].flows[0].from.name, "aten::add");
        EXPECT_EQ(body.unitAllFlows[1].flows[1].from.name, "aten::add");
        EXPECT_EQ(body.unitAllFlows[1].flows[0].to.metaType, "Ascend Hardware");
        EXPECT_EQ(body.unitAllFlows[1].flows[1].to.metaType, "HCCL");
        EXPECT_EQ(body.unitAllFlows[2].flows[0].to.id, "1");
        EXPECT_EQ(body.unitAllFlows[2].flows[0].to.tid, "46");
    }

    // 新分类只作用于模型执行的 CPU/NPU 端点，选中 Python API 仍使用原来的下发链路。
    ASSERT_TRUE(Query("PYTORCH_API", "1", {{"HostToDevice", 2}, {"async_npu", 2}}));
    for (const auto &group : body.unitAllFlows) {
        EXPECT_EQ(group.flows[0].to.metaType, "Ascend Hardware");
        EXPECT_EQ(group.flows[1].to.metaType, "HCCL");
    }

    // 普通任务保持原有两个类别；新增类别的判定不能依赖算子的展示名称。
    DatabaseTestCaseMockUtil::InsertData(db, "UPDATE TASK SET taskType=14;");
    ASSERT_TRUE(Query("CANN_API", "7", {{"HostToDevice", 2}, {"async_npu", 2}}));
}

TEST_F(GraphUnitFlowsTest, OrdinaryUnitFlowQueriesDoNotProbeModelExecute) {
    Load(
        "INSERT INTO STRING_IDS(id,value) VALUES(13,'MODEL_EXECUTE'),(14,'NOTIFY_WAIT'),(15,'runtime-api');"
        "INSERT INTO CANN_API(startNs,endNs,type,globalTid,connectionId,name,depth) "
        "VALUES(110,120,5000,4294967298,7,15,2);"
        "INSERT INTO RANK_DEVICE_MAP(rankId,deviceId) VALUES(15,15);");
    for (const bool hasTask : {false, true}) {
        if (hasTask) {
            DatabaseTestCaseMockUtil::InsertData(db,
                "INSERT INTO TASK(startNs,endNs,deviceId,connectionId,globalTaskId,globalPid,taskType,streamId,depth) "
                "VALUES(130,150,15,7,1,1,14,46,0);");
        }
        std::vector<std::string> statements;
        sqlite3_trace_v2(db, SQLITE_TRACE_STMT,
            [](unsigned, void *context, void *statement, void *) -> int {
                const char *sql = sqlite3_sql(static_cast<sqlite3_stmt *>(statement));
                if (sql != nullptr) {
                    static_cast<std::vector<std::string> *>(context)->emplace_back(sql);
                }
                return 0;
            }, &statements);
        body.unitAllFlows.clear();
        const bool result = database.QueryUnitFlows(params, body, 100, 0);
        sqlite3_trace_v2(db, 0, nullptr, nullptr);
        EXPECT_EQ(result, hasTask);
        EXPECT_EQ(body.unitAllFlows.size(), hasTask ? 1U : 0U);
        if (!body.unitAllFlows.empty() && !body.unitAllFlows[0].flows.empty()) {
            EXPECT_EQ(body.unitAllFlows[0].cat, "HostToDevice");
            EXPECT_EQ(body.unitAllFlows[0].flows[0].to.name, "NOTIFY_WAIT");
        }
        // 有普通任务和无任务两种场景，均不应执行模型执行类别的额外 SQL。
        EXPECT_TRUE(std::none_of(statements.begin(), statements.end(), [](const auto &sql) {
            return sql.find("value = 'MODEL_EXECUTE'") != std::string::npos;
        }));
    }
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsWhenCANNAndNoDeviceDataThenReturnFalse) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData =
        "INSERT INTO \"main\".\"CANN_API\" (\"startNs\", \"endNs\", \"type\", \"globalTid\", \"connectionId\", "
        "\"name\", \"depth\") VALUES (1734925661693760506, 1734925661693790778, 10000, 87471303975183, 476320, 7052, "
        "0);";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "476320";
    requestParams.metaType = "CANN_API";
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    EXPECT_EQ(result, false);
    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromCANNToAscendHardwareThenReturnTrue) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData =
        "INSERT INTO \"main\".\"CANN_API\" (\"startNs\", \"endNs\", \"type\", \"globalTid\", \"connectionId\", "
        "\"name\", \"depth\") VALUES (1734925661693760506, 1734925661693790778, 10000, 87471303975183, 476320, 7052, "
        "0);";
    const std::string taskData =
        "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", \"globalTaskId\", "
        "\"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", \"modelId\", \"depth\") VALUES "
        "(1734925661780577867, 1734925661780577887, 15, 476320, 183022, 20366, 7166, 4294967295, 0, 39, "
        "4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "476320";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "15";
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.rankId, "15");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.rankId, "15");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.metaType, "CANN_API");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.metaType, "Ascend Hardware");
    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromCANNToAscendHardwareAndDeviceUniqueThenReturnTrue) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData =
        "INSERT INTO \"main\".\"CANN_API\" (\"startNs\", \"endNs\", \"type\", \"globalTid\", \"connectionId\", "
        "\"name\", \"depth\") VALUES (1734925661693760506, 1734925661693790778, 10000, 87471303975183, 476320, 7052, "
        "0);";
    const std::string taskData =
        "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", \"globalTaskId\", "
        "\"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", \"modelId\", \"depth\") VALUES "
        "(1734925661780577867, 1734925661780577887, 15, 476320, 183022, 20366, 7166, 4294967295, 0, 39, "
        "4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    database.SetDbPtr(db);
    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "476320";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "15";
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.rankId, "15");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.rankId, "15");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.metaType, "CANN_API");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.metaType, "Ascend Hardware");
    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromCANNToAscendHardwareAndRankIdAndDeviceIdNotSame) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData =
        "INSERT INTO \"main\".\"CANN_API\" (\"startNs\", \"endNs\", \"type\", \"globalTid\", \"connectionId\", "
        "\"name\", \"depth\") VALUES (1734925661693760506, 1734925661693790778, 10000, 87471303975183, 476320, 7052, "
        "0);";
    const std::string taskData =
        "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", \"globalTaskId\", "
        "\"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", \"modelId\", \"depth\") VALUES "
        "(1734925661780577867, 1734925661780577887, 15, 476320, 183022, 20366, 7166, 4294967295, 0, 39, "
        "4294967295, 0);";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (999, 15), (276878, 7);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);
    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "476320";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "999";
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.rankId, "999");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.rankId, "999");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().from.metaType, "CANN_API");
    EXPECT_EQ(responseBody.unitAllFlows.front().flows.front().to.metaType, "Ascend Hardware");
    RestoreRepoFunc();
}

// PyTorch->CANN->Ascend Hardware连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromPyTorchToCANNToAscendHardware) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 19, 7052, 0);";
    const std::string pytorchData =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
        "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    EXPECT_EQ(responseBody.unitAllFlows[1].cat, "async_npu");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    ASSERT_EQ(responseBody.unitAllFlows[1].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 80); // 80
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[0].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[0].to.timestamp, 80); // 80
    RestoreRepoFunc();
}

// PyTorch->CANN->Ascend Hardware->Communication连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromPyTorchToCANNToAscendHardwareToCommunication) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 19, 7052, 0);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    EXPECT_EQ(responseBody.unitAllFlows[1].cat, "async_npu");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 2); // 2
    ASSERT_EQ(responseBody.unitAllFlows[1].flows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 80); // 80
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.timestamp, 110); // 110
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[0].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[0].to.timestamp, 80); // 80
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[1].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[1].flows[1].to.timestamp, 110); // 110
    RestoreRepoFunc();
}

// CANN->Ascend Hardware->Communication连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线，npumonitor采集数据无PyTorch层
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromCANNToAscendHardwareToCommunication) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 19, 7052, 0);";
    // 同connectionId，只连接第一个
    const std::string taskData = "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, "
                                 "globalPid, taskType, contextId, streamId, taskId, modelId, depth) VALUES "
                                 "(80, 100, 0, 19, 183022, 20366, 7166, 4294967295, 0, 39, 4294967295, 0),"
                                 "(90, 110, 0, 19, 183022, 20366, 7166, 4294967295, 0, 39, 4294967295, 0);";
    // 同connectionId，只连接第一个
    const std::string communicationOpData =
        "INSERT INTO COMMUNICATION_OP (opName, startNs, endNs, connectionId, "
        "groupName, opId, relay, retry, dataType, algType, count, opType, waitNs, deviceId) "
        "VALUES (6, 110, 130, 19, 8, 1, 0, 0, 4, 9, 1, 10, 726280, 0), (8, 150, 170, 19, 8, 2, 0, 0, 4, 9, 1, 10, 2985, 0);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 80); // 80
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.timestamp, 110); // 110
    RestoreRepoFunc();
}

// 增加测试用例
// CANN->Communication连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线，npumonitor采集数据无PyTorch层，可能无Ascend Hardware层
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromCANNToCommunication) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 19, 7052, 0);";
    // 同connectionId，只连接第一个
    const std::string communicationOpData =
        "INSERT INTO COMMUNICATION_OP (opName, startNs, endNs, connectionId, "
        "groupName, opId, relay, retry, dataType, algType, count, opType, waitNs, deviceId) "
        "VALUES (6, 110, 130, 19, 8, 1, 0, 0, 4, 9, 1, 10, 726280, 0), (8, 150, 170, 19, 8, 2, 0, 0, 4, 9, 1, 10, 2985, 0);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "HostToDevice");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 50); // 50
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 110); // 110
    RestoreRepoFunc();
}

// PyTorch->Ascend Hardware->Communication连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromPyTorchToAscendHardwareToCommunication) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string pytorchData =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
        "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);";
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 20, 7052, 0);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, taskDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "Ascend Hardware";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "async_npu");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 80); // 80
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.timestamp, 110); // 110
    RestoreRepoFunc();
}

// PyTorch->Ascend Hardware连线，修改前不能通过，修改后能通过，每条泳道最多有一个算子和其它泳道连线
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromPyTorchToAscendHardware) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string pytorchData =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
        "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);";
    const std::string cannApiData = "INSERT INTO CANN_API (startNs, endNs, type, globalTid, connectionId, "
                                    "name, depth) VALUES (50, 70, 10000, 87471303975183, 20, 7052, 0);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, taskDataInsertForQueryUnitFlows);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "Ascend Hardware";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "async_npu");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 80); // 80
    RestoreRepoFunc();

    // 点击后续设备任务时，仍只返回一条线，但端点必须是实际选中的任务。
    requestParams.id = "2";
    Dic::Protocol::UnitFlowsBody selectedBody;
    MockNpuInfoRepoFunc();
    const bool selectedResult = database.QueryUnitFlows(requestParams, selectedBody, 0, 0);
    RestoreRepoFunc();
    ASSERT_TRUE(selectedResult);
    ASSERT_EQ(selectedBody.unitAllFlows.size(), 1);
    ASSERT_EQ(selectedBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(selectedBody.unitAllFlows[0].flows[0].from.timestamp, 20);
    EXPECT_EQ(selectedBody.unitAllFlows[0].flows[0].to.id, "2");
    EXPECT_EQ(selectedBody.unitAllFlows[0].flows[0].to.timestamp, 90);

    // 点击Host侧仍使用首个符合条件的任务，不展开同connectionId的全部任务。
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    Dic::Protocol::UnitFlowsBody hostBody;
    MockNpuInfoRepoFunc();
    const bool hostResult = database.QueryUnitFlows(requestParams, hostBody, 0, 0);
    RestoreRepoFunc();
    ASSERT_TRUE(hostResult);
    ASSERT_EQ(hostBody.unitAllFlows.size(), 1);
    ASSERT_EQ(hostBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(hostBody.unitAllFlows[0].flows[0].to.id, "1");
    EXPECT_EQ(hostBody.unitAllFlows[0].flows[0].to.timestamp, 80);

    // 基线卡展示ID带前缀，但数据库设备rank不带；两个方向都必须保留连线。
    requestParams.rankId = "Baseline_0";
    for (const auto &metaType : {"PYTORCH_API", "Ascend Hardware"}) {
        requestParams.metaType = metaType;
        requestParams.id = requestParams.metaType == "Ascend Hardware" ? "2" : "1";
        Dic::Protocol::UnitFlowsBody baselineBody;
        MockNpuInfoRepoFunc();
        const bool baselineResult = database.QueryUnitFlows(requestParams, baselineBody, 0, 0);
        RestoreRepoFunc();
        ASSERT_TRUE(baselineResult);
        ASSERT_EQ(baselineBody.unitAllFlows.size(), 1);
        EXPECT_EQ(baselineBody.unitAllFlows[0].cat, "async_npu");
        ASSERT_EQ(baselineBody.unitAllFlows[0].flows.size(), 1);
        EXPECT_EQ(baselineBody.unitAllFlows[0].flows[0].to.id, requestParams.id);
        EXPECT_EQ(baselineBody.unitAllFlows[0].flows[0].to.timestamp,
            requestParams.metaType == "Ascend Hardware" ? 90 : 80);
    }

}

// MSTX连线，修改前和修改后都能通过，只允许一对一
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromMSTXToAscendHardware) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);

    const std::string taskData =
        "INSERT INTO TASK (startNs, endNs, deviceId, connectionId, globalTaskId, "
        "globalPid, taskType, contextId, streamId, taskId, modelId, depth) "
        "VALUES (10, 30, 0, 4294967295, 7480, 1984976, 1, 4294967295, 2, 12658, 4294967295, 0),"
        "(20, 40, 0, 4000000002, 82550, 511284, 221, 4294967295, 2, 40, 4294967295, 0),"
        "(25, 70, 0, 4000000001, 82550, 511284, 221, 4294967295, 2, 40, 4294967295, 0),"
        "(180, 200, 0, 19, 4000000001, 20366, 7166, 4294967295, 0, 39, 4294967295, 0);";
    std::string mstxData =
        "INSERT INTO MSTX_EVENTS (startNs, endNs, eventType, rangeId, category, message, globalTid, endGlobalTid, "
        "domainId, connectionId, depth) VALUES "
        "(10, 20, 2, 4294967295, 4294967295, 447, 4754301164515056, 4754301164515056, 239, 4000000001, 0),"
        "(12, 20, 2, 4294967295, 4294967295, 448, 4754301164515056, 4754301164515056, 240, 4000000002, 0);";

    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, mstxData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "MSTX_EVENTS";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "MsTx");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.rankId, "0");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.rankId, "0");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 10); // 10
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 25); // 25
    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestInitConnectionCatsClassifiesDequeueAsAsyncTaskQueue) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE CANN_API(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE COMMUNICATION_OP(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE TASK(connectionId INTEGER, globalTaskId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE CONNECTION_IDS(id INTEGER, connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE PYTORCH_API(connectionId INTEGER, name INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE STRING_IDS(id INTEGER, value TEXT);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE MSTX_EVENTS(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::InsertData(
        db, "INSERT INTO STRING_IDS VALUES (1, 'Dequeue@Conv2D'), (2, 'Dequeue@Relu');");
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO PYTORCH_API VALUES (10, 1), (11, 2);");
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO CONNECTION_IDS VALUES (10, 99), (11, 99);");
    database.SetDbPtr(db);

    ASSERT_TRUE(database.InitConnectionCats());
    std::vector<std::string> categories;
    ASSERT_TRUE(database.QueryFlowCategoryList(categories, "0"));
    ASSERT_EQ(categories.size(), 1);
    EXPECT_EQ(categories[0], "async_task_queue");
}

TEST_F(DbTraceDatabaseTest, TestInitConnectionCatsClassifiesMixedQueueEndpointsAsAsyncTaskQueue) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE CANN_API(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE COMMUNICATION_OP(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE TASK(connectionId INTEGER, globalTaskId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE COMPUTE_TASK_INFO(globalTaskId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE CONNECTION_IDS(id INTEGER, connectionId INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE PYTORCH_API(connectionId INTEGER, name INTEGER);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE STRING_IDS(id INTEGER, value TEXT);");
    DatabaseTestCaseMockUtil::CreateTable(db, "CREATE TABLE MSTX_EVENTS(connectionId INTEGER);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO STRING_IDS VALUES (1, 'ProfilerStep#8'), (2, 'Enqueue'), (3, 'Dequeue@Conv2D');");
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO PYTORCH_API VALUES (10, 1), (11, 2), (12, 3);");
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO CONNECTION_IDS VALUES (10, 99), (11, 99), (12, 99);");
    database.SetDbPtr(db);

    ASSERT_TRUE(database.InitConnectionCats());
    std::vector<std::string> categories;
    ASSERT_TRUE(database.QueryFlowCategoryList(categories, "0"));
    ASSERT_EQ(categories.size(), 1);
    EXPECT_EQ(categories[0], "async_task_queue");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsClassifiesDequeueFirstAsAsyncTaskQueue) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API,
        TableName::DB_PYTORCH_API, TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS,
        TableName::DB_COMMUNICATION_OP, TableName::DB_RANK_DEVICE_MAP, TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO STRING_IDS(id, value) VALUES "
        "(1, 'Dequeue@Conv2D'), (2, 'Enqueue'), (3, 'ProfilerStep#8');");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO PYTORCH_API(startNs, endNs, globalTid, connectionId, name, type, depth) VALUES "
        "(10, 60, 17738580008830245, 99, 3, 50002, 0), "
        "(20, 40, 17738580008830245, 1, 1, 50002, 3), "
        "(30, 50, 17738580008830245, 25, 2, 50002, 3);");
    DatabaseTestCaseMockUtil::InsertData(db,
        "INSERT INTO CONNECTION_IDS(id, connectionId) VALUES (1, 19), (25, 19), (99, 19);");
    DatabaseTestCaseMockUtil::InsertData(db, "INSERT INTO NPU_INFO(id, name) VALUES (0, 'abc');");
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    requestParams.rankId = "0";
    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();

    ASSERT_TRUE(database.QueryUnitFlows(requestParams, responseBody, 0, 0));
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "async_task_queue");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.name, "Dequeue@Conv2D");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.name, "Enqueue");
    RestoreRepoFunc();
}

// async_task_queue连线，修改前和修改后都能通过，只允许一对一，增加deque在前测试
// fwdbwd连线，修改前和修改后都能通过，只允许一对一
TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsFromPyTorchToPyTorchFlowTypeFwdBwd) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API, TableName::DB_PYTORCH_API,
        TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS, TableName::DB_COMMUNICATION_OP,
        TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);

    const std::string pytorchData =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) "
        "VALUES (20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3),"
        "(30, 90, 17738580008830245, 25, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3),"
        "(150, 170, 17738580008830245, 79, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 3);";
    const std::string connectIdsData =
        "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19), (25, 19), (79, 19);";

    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    requestParams.rankId = "0";

    Dic::Protocol::UnitFlowsBody responseBody;
    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].cat, "fwdbwd");
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.rankId, "0");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.rankId, "0");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.timestamp, 20); // 20
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.timestamp, 30); // 30
    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlowsUsesPersistedPythonStackAndPytorchDepth) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CONNECTION_IDS, TableName::DB_CANN_API,
        TableName::DB_PYTORCH_API, TableName::DB_TASK, TableName::DB_NPU_INFO, TableName::DB_MSTX_EVENTS,
        TableName::DB_COMMUNICATION_OP, TableName::DB_RANK_DEVICE_MAP};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);

    const std::string pytorchData =
        "INSERT INTO PYTORCH_API (startNs, endNs, globalTid, connectionId, name, "
        "sequenceNumber, fwdThreadId, inputDtypes, inputShapes, callchainId, type, depth) VALUES "
        "(20, 40, 17738580008830245, 1, 268435456, NULL, NULL, NULL, NULL, NULL, 50003, 9),"
        "(50, 70, 17738580008830245, 2, 268435456, NULL, NULL, NULL, NULL, NULL, 50002, 9);";
    const std::string connectIdsData =
        "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19), (2, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (0, 'abc')";
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, rankDeviceMapDataInsertForQueryUnitFlows);
    database.SetDbPtr(db);

    const std::string rankId = "0";
    const std::string pid = "17738580008830245";

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    requestParams.rankId = rankId;
    Dic::Protocol::UnitFlowsBody responseBody;

    MockNpuInfoRepoFunc();
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);

    ASSERT_TRUE(result);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1);
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1);
    const auto &flow = responseBody.unitAllFlows[0].flows[0];
    EXPECT_EQ(flow.from.tid, "python_stack:" + pid);
    EXPECT_EQ(flow.from.metaType, "PYTORCH_API_PYTHON_STACK");
    EXPECT_EQ(flow.from.depth, 9);
    EXPECT_EQ(flow.to.tid, Dic::Protocol::PYTHON_API_THREAD_ID);
    EXPECT_EQ(flow.to.metaType, "PYTORCH_API");
    EXPECT_EQ(flow.to.depth, 9);

    RestoreRepoFunc();
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromMSTX_EVENTS_ToAscendHardware_HaveName) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string mstxData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_MSTX_EVENTS);
    const std::string stringIdsData =
        "INSERT INTO STRING_IDS (id, value) VALUES (7166, 'task_name_1'), (342, 'dataloader');";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, mstxData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "MSTX_EVENTS";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1); // 1
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1); // 1
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.metaType, "MSTX_EVENTS");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.name, "dataloader");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.metaType, "Ascend Hardware");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.name, "task_name_1");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromPyTorch_ToCANN_HaveName_Fail) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string cannApiData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_CANN_API);
    const std::string pytorchData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_PYTORCH_API);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromPyTorch_ToAscendHardware_HaveName)
{
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string pytorchData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_PYTORCH_API);
    const std::string stringIdsData = "INSERT INTO STRING_IDS (id, value) VALUES "
                                      " (7166, 'task_name_1'),"
                                      " (268435456, 'python_name_1');";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1); // 1
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1); // 1
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.metaType, "PYTORCH_API");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.name, "python_name_1");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.metaType, "Ascend Hardware");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.name, "task_name_1");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromPyTorch_ToCommunication_HaveName) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string pytorchData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_PYTORCH_API);
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string communicationOpData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_COMMUNICATION_OP);
    const std::string stringIdsData = "INSERT INTO STRING_IDS (id, value) VALUES "
                                      " (393, 'hcom_broadcast__550_0_1'),"
                                      " (268435456, 'python_name_1');";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, pytorchData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "PYTORCH_API";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1); // 1
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.metaType, "PYTORCH_API");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.name, "python_name_1");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.metaType, "HCCL");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.name, "hcom_broadcast__550_0_1");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromCANN_ToAscendHardware_HaveName) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string cannApiData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_CANN_API);
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string stringIdsData = "INSERT INTO STRING_IDS (id, value) VALUES "
                                      " (7052, 'cann_name_1'),"
                                      " (7166, 'task_name_1');";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1); // 1
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 1); // 1
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.metaType, "CANN_API");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].from.name, "cann_name_1");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.metaType, "Ascend Hardware");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[0].to.name, "task_name_1");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromCANN_ToCommunication_HaveName) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string cannApiData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_CANN_API);
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string communicationOpData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_COMMUNICATION_OP);
    const std::string stringIdsData = "INSERT INTO STRING_IDS (id, value) VALUES "
                                      " (7052, 'cann_name_1'),"
                                      " (393, 'hcom_broadcast__550_0_1');";
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, cannApiData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, communicationOpData);
    DatabaseTestCaseMockUtil::InsertData(db, stringIdsData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "19";
    requestParams.metaType = "CANN_API";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    ASSERT_EQ(result, true);
    ASSERT_EQ(responseBody.unitAllFlows.size(), 1); // 1
    ASSERT_EQ(responseBody.unitAllFlows[0].flows.size(), 2); // 2
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.metaType, "CANN_API");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].from.name, "cann_name_1");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.metaType, "HCCL");
    EXPECT_EQ(responseBody.unitAllFlows[0].flows[1].to.name, "hcom_broadcast__550_0_1");
}

TEST_F(DbTraceDatabaseTest, TestQueryUnitFlows_FromAscendHardware_ToCommunication_HaveName_Fail) {
    std::recursive_mutex testMutex;
    MockDatabase2 database(testMutex);
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    const std::vector<TableName> list{TableName::DB_CANN_API, TableName::DB_MSTX_EVENTS, TableName::DB_PYTORCH_API,
        TableName::DB_NPU_INFO, TableName::DB_TASK, TableName::DB_COMMUNICATION_OP, TableName::DB_CONNECTION_IDS,
        TableName::DB_STRING_IDS};
    DatabaseTestCaseMockUtil::CreateTablesFromList(db, list);
    const std::string connectIdsData = "INSERT INTO CONNECTION_IDS (id, connectionId) VALUES (1, 19);";
    const std::string npuInfoData = "INSERT INTO NPU_INFO (id, name) VALUES (1, 'abc')";
    const std::string taskData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_TASK);
    const std::string communcationOpData = FLOW_INSERT_DATA_SQL_MAP.at(TableName::DB_COMMUNICATION_OP);
    DatabaseTestCaseMockUtil::InsertData(db, connectIdsData);
    DatabaseTestCaseMockUtil::InsertData(db, npuInfoData);
    DatabaseTestCaseMockUtil::InsertData(db, taskData);
    DatabaseTestCaseMockUtil::InsertData(db, communcationOpData);
    std::string sql = "CREATE TABLE RANK_DEVICE_MAP (rankId INTEGER, deviceId INTEGER);";
    DatabaseTestCaseMockUtil::CreateTable(db, sql);
    std::string insertSql = "INSERT INTO RANK_DEVICE_MAP (rankId, deviceId) VALUES (1, 1);";
    DatabaseTestCaseMockUtil::InsertData(db, insertSql);
    database.SetDbPtr(db);

    Dic::Protocol::UnitFlowsParams requestParams;
    requestParams.id = "1";
    requestParams.metaType = "ASCEND_HARDWARE";
    requestParams.rankId = "1";

    Dic::Protocol::UnitFlowsBody responseBody;
    bool result = database.QueryUnitFlows(requestParams, responseBody, 0, 0);
    EXPECT_EQ(result, false);
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenPython) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::API);
    trackQueryVec.emplace_back(item);
    params.order = "descend";
    params.isMatchCase = true;
    params.isMatchExact = true;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where value like ?)  SELECT api.ROWID as id, api.globalTid as pid, "
        "'pytorch' as tid, api.startNs as timestamp, api.endNs as endTime, api.depth, '' as deviceId, ids.value as "
        "value from PYTORCH_API  api join ids on ids.id = api.name WHERE api.globalTid = ? AND api.startNs >= ? AND "
        "api.endNs <= ?  AND (api.type IS NULL OR api.type != 50003)  ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenPythonStack) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::API);
    item.isPythonStack = true;
    trackQueryVec.emplace_back(item);
    params.order = "descend";
    params.isMatchCase = true;
    params.isMatchExact = true;

    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);

    EXPECT_NE(sql.find("'python_stack:' || api.globalTid as tid"), std::string::npos);
    EXPECT_NE(sql.find("AND api.type = 50003"), std::string::npos);
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenCANN) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::CANN_API);
    trackQueryVec.emplace_back(item);
    params.order = "asc";
    params.isMatchCase = true;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where value like '%'||?||'%')  SELECT cann.connectionId as id, "
        "cann.globalTid as pid, cann.type as tid, cann.startNs as timestamp, cann.endNs as endTime, cann.depth, '' as "
        "deviceId, ids.value from CANN_API  cann join ids on ids.id = cann.name WHERE globalTid = ? AND type = ? AND "
        "startNs >= ? AND endNs <= ?  ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenMstx) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::MS_TX);
    trackQueryVec.emplace_back(item);
    params.order = "asc";
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where lower(value) like lower('%'||?||'%'))  SELECT mstx.ROWID "
        "as id, mstx.globalTid as pid, mstx.domainId as tid, mstx.startNs as timestamp, mstx.endNs as endTime, "
        "mstx.depth, '' "
        "as deviceId, ids.value from MSTX_EVENTS  mstx join ids on ids.id = mstx.message WHERE globalTid = ? AND "
        "startNs >= ? AND endNs <= ?  ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenOsrt) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::OSRT_API);
    trackQueryVec.emplace_back(item);
    params.order = "asc";
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where lower(value) like lower('%'||?||'%'))  "
        "SELECT osrt.ROWID AS id, osrt.globalTid AS pid, 'OSRT_API' AS tid, osrt.startNs AS timestamp, "
        "osrt.endNs AS endTime, 0 AS depth, '' AS deviceId, ids.value AS value FROM OSRT_API  osrt "
        "JOIN ids ON ids.id = osrt.name WHERE osrt.globalTid = ? AND osrt.startNs >= ? AND osrt.endNs <= ?  "
        "ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenHardWare) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::ASCEND_HARDWARE);
    trackQueryVec.emplace_back(item);
    params.order = "asc";
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT hadware.id "
        "as id, hadware.pid as pid, hadware.tid as tid, hadware.timestamp as timestamp, hadware.endTime as endTime, "
        "hadware.depth as depth, hadware.deviceId as deviceId, ids.value  FROM (SELECT coalesce(c.name, m.message, "
        "s.name, main.taskType) as name, main.ROWID AS id, 'Ascend Hardware' as pid, main.streamId as tid,main.startNs "
        "as timestamp, main.endNs as endTime, main.depth as depth, main.deviceId as deviceId FROM TASK main left join "
        "COMPUTE_TASK_INFO c on c.globalTaskId = main.globalTaskId left join MSTX_EVENTS m on (m.connectionId = "
        "main.connectionId and  m.connectionId != 4294967295 ) left join COMMUNICATION_SCHEDULE_TASK_INFO s on "
        "main.globalTaskId = s.globalTaskId WHERE main.deviceId = ? AND main.streamId = ? AND main.startNs >= ? AND "
        "main.endNs <= ?) hadware  join ids on ids.id = hadware.name ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenGroup) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::HCCL);
    trackQueryVec.emplace_back(item);
    item.threadId = "999group";
    params.order = "asc";
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT main.ROWID "
        "as id, 'HCCL' as pid, ci.groupName||'_'||ci.planeId as tid, main.startNs as timestamp, main.endNs as endTime, "
        "main.depth, main.deviceId as deviceId, ids.value from TASK main join COMMUNICATION_TASK_INFO ci on "
        "ci.globalTaskId = main.globalTaskId join ids on ids.id = ci.taskType WHERE main.deviceId = ? and ci.groupName "
        "= ? AND ci.planeId = ? AND main.startNs >= ? AND main.endNs <= ? ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetLockRangeSqlWhenPlane) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    Dic::Module::Timeline::SearchAllSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::HCCL);
    trackQueryVec.emplace_back(item);
    item.threadId = "999";
    params.order = "asc";
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = Dic::Module::Timeline::TraceDatabaseHelper::GetLockRangeSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id, value from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT main.ROWID "
        "as id, 'HCCL' as pid, ci.groupName||'_'||ci.planeId as tid, main.startNs as timestamp, main.endNs as endTime, "
        "main.depth, main.deviceId as deviceId, ids.value from TASK main join COMMUNICATION_TASK_INFO ci on "
        "ci.globalTaskId = main.globalTaskId join ids on ids.id = ci.taskType WHERE main.deviceId = ? and ci.groupName "
        "= ? AND ci.planeId = ? AND main.startNs >= ? AND main.endNs <= ? ORDER BY timestamp DESC  LIMIT ? OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenPython) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = true;
    params.isMatchExact = true;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where value like ?)  SELECT api.ROWID as id, api.globalTid as pid, "
        "'pytorch' as tid, api.startNs as timestamp, api.endNs as endTime, api.depth, "
        "'PYTORCH_API' as metaType from PYTORCH_API  api join ids on ids.id = api.name WHERE api.globalTid = ? "
        "AND api.startNs >= ? AND api.endNs <= ?  AND (api.type IS NULL OR api.type != 50003)  ORDER BY timestamp ASC "
        "LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenCANN) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::CANN_API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = true;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where value like '%'||?||'%')  SELECT cann.connectionId "
        "as id, cann.globalTid as pid, cann.type as tid, cann.startNs as timestamp, cann.endNs as endTime, "
        "cann.depth, 'CANN_API' as metaType from CANN_API  cann join ids on ids.id = cann.name WHERE globalTid = ? "
        "AND type = ? AND startNs >= ? AND endNs <= ?  ORDER BY timestamp ASC LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenMstx) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::MS_TX);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%'))  SELECT "
        "mstx.ROWID as id, mstx.globalTid as pid, mstx.domainId as tid, mstx.startNs as timestamp, "
        "mstx.endNs as endTime, mstx.depth, 'MSTX_EVENTS' as metaType from MSTX_EVENTS  mstx join ids "
        "on ids.id = mstx.message WHERE globalTid = ? AND startNs >= ? AND endNs <= ?  ORDER BY timestamp "
        "ASC LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenOsrt) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::OSRT_API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%'))  SELECT osrt.ROWID AS id, "
        "osrt.globalTid AS pid, 'OSRT_API' AS tid, osrt.startNs AS timestamp, osrt.endNs AS endTime, 0 AS depth, "
        "'OSRT_API' as metaType FROM OSRT_API  osrt JOIN ids ON ids.id = osrt.name WHERE osrt.globalTid = ? AND "
        "osrt.startNs >= ? AND osrt.endNs <= ?  ORDER BY timestamp ASC LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenHardWare) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::ASCEND_HARDWARE);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT hadware.id as "
        "id, hadware.pid as pid, hadware.tid as tid, hadware.timestamp as timestamp, hadware.endTime as endTime, "
        "hadware.depth as depth, 'Ascend Hardware' as metaType  FROM (SELECT coalesce(c.name, m.message, s.name, "
        "main.taskType) as name, main.ROWID AS id, 'Ascend Hardware' as pid, main.streamId as tid,main.startNs as "
        "timestamp, main.endNs as endTime, main.depth as depth FROM TASK main left join COMPUTE_TASK_INFO c on "
        "c.globalTaskId = main.globalTaskId left join MSTX_EVENTS m on  (m.connectionId = main.connectionId and  "
        "m.connectionId != 4294967295 ) left join COMMUNICATION_SCHEDULE_TASK_INFO s on main.globalTaskId = "
        "s.globalTaskId WHERE main.deviceId = ? AND main.streamId = ? AND main.startNs >= ? AND main.endNs <= ?) "
        "hadware  join ids on ids.id = hadware.name  ORDER BY timestamp ASC LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchSliceNameWithLockRangeSqlWhenHccl) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::HCCL);
    item.threadId = "888group";
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%'))  "
        "SELECT op.opId as id, 'HCCL' as pid, op.groupName||'group' as tid, op.startNs as timestamp, "
        "op.endNs as endTime, 0 as depth, 'HCCL' as metaType from COMMUNICATION_OP op join ids on id = "
        "op.opName WHERE op.groupName = ? AND op.startNs >= ? AND op.endNs <= ?  ORDER BY timestamp ASC "
        "LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenPython) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = true;
    params.isMatchExact = true;
    params.rankId = "ll Host";
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql, "with ids as (select id from STRING_IDS where value like ?) SELECT count(1) as count FROM (SELECT "
        "name from PYTORCH_API WHERE globalTid = ? AND startNs >= ? AND endNs <= ?  AND (type IS NULL OR type != "
        "50003) ) api join ids on id = api.name ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenCANN) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::CANN_API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = true;
    params.isMatchExact = false;
    params.rankId = "ll Host";
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where value like '%'||?||'%') SELECT count(1) as count FROM (SELECT "
        "name from CANN_API WHERE globalTid = ? AND type = ? AND startNs >= ? AND endNs <= ?) cann join ids on "
        "id = cann.name ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenMstx) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::MS_TX);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    params.rankId = "ll Host";
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql, "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT count(1) "
        "as count FROM (SELECT message from MSTX_EVENTS WHERE globalTid = ? AND startNs >= ? AND endNs <= ?) mstx "
        "join ids on id = mstx.message ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenOsrt) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    item.rankId = path;
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::OSRT_API);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    params.rankId = "ll Host";
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) "
        "SELECT count(1) as count FROM (SELECT name from OSRT_API WHERE globalTid = ? AND startNs >= ? AND endNs <= ?) "
        "osrt join ids on id = osrt.name ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenHardWare) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::ASCEND_HARDWARE);
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT count(1) as count "
        "FROM (SELECT coalesce(c.name, m.message, s.name, main.taskType) as name FROM TASK main  left join "
        "COMPUTE_TASK_INFO c on c.globalTaskId = main.globalTaskId  left join MSTX_EVENTS m on  (m.connectionId = "
        "main.connectionId and  m.connectionId != 4294967295 ) left join COMMUNICATION_SCHEDULE_TASK_INFO s on "
        "main.globalTaskId = s.globalTaskId WHERE main.deviceId = ? AND main.streamId = ? AND main.startNs >= ? AND "
        "main.endNs <= ?) hadware  join ids on id = hadware.name ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenHccl) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    Dic::Module::Timeline::SearchCountParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::HCCL);
    item.threadId = "888group";
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql = DbTraceDataBase::GetSearchCountWithLockSql(params, trackQueryVec);
    EXPECT_EQ(sql, "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT count(1) "
        "as count FROM (SELECT opName as name from COMMUNICATION_OP WHERE groupName = ? AND startNs >= ? AND endNs "
        "<= ?) op join ids on id = op.name ");
}

TEST_F(DbTraceDatabaseTest, GetSearchCountWithLockSqlWhenHcclPlane) {
    std::vector<Dic::Module::Timeline::TrackQuery> trackQueryVec;
    Dic::Module::Timeline::TrackQuery item;
    std::string path = "lll";
    Dic::Module::Timeline::SearchSliceParams params;
    item.metaType = PROCESS_TYPE_ES.at(PROCESS_TYPE::HCCL);
    item.threadId = "888";
    trackQueryVec.emplace_back(item);
    params.isMatchCase = false;
    params.isMatchExact = false;
    std::string sql =
        Dic::Module::Timeline::TraceDatabaseHelper::GetSearchSliceNameWithLockRangeSql(params, trackQueryVec, path);
    EXPECT_EQ(sql,
        "with ids as (select id from STRING_IDS where lower(value) like lower('%'||?||'%')) SELECT main.ROWID as id, "
        "'HCCL' as pid, ci.groupName||'_'||ci.planeId as tid, main.startNs as timestamp, main.endNs as endTime, "
        "main.depth, 'HCCL' as metaType from TASK main join COMMUNICATION_TASK_INFO ci on ci.globalTaskId = "
        "main.globalTaskId join ids on ids.id = ci.taskType WHERE main.deviceId = ? and ci.groupName = ? AND "
        "ci.planeId = ? AND main.startNs >= ? AND main.endNs <= ? ORDER BY timestamp ASC LIMIT 1 OFFSET ?");
}

TEST_F(DbTraceDatabaseTest, ProcessByteAlignmentAnalyzerDataForDbTest) {
    std::vector<Dic::Module::ByteAlignmentAnalyzerLargeOperatorInfo> largeOpInfo = {{"hcom1"}, {"hcom2"}};
    std::vector<Dic::Module::ByteAlignmentAnalyzerSmallOperatorInfo> smallOpInfo = {
        {"hcom3", "Memcpy", 2, "SDMA", "ON_CHIP"}, {"hcom1", "Memcpy", 2, "SDMA", "ON_CHIP"},
        {"hcom1", "Reduce_Inline", 2, "SDMA", "ON_CHIP"}, {"hcom2", "Memcpy", 2, "SDMA", "ON_CHIP"}};
    std::vector<Dic::Module::CommunicationLargeOperatorInfo> result;
    DbTraceDataBase::ProcessByteAlignmentAnalyzerDataForDb(result, largeOpInfo, smallOpInfo);
    ASSERT_EQ(result.size(), 2); // 2
    ASSERT_EQ(result[0].memcpyTasks.size(), 1);
    ASSERT_EQ(result[0].reduceInlineTasks.size(), 1);
    ASSERT_EQ(result[1].memcpyTasks.size(), 1);
    ASSERT_EQ(result[1].reduceInlineTasks.size(), 0);
}
// clang-format on

TEST_F(DbTraceDatabaseTest, Utf8StringCacheDoesNotRepairOrConvertStoredText) {
    std::recursive_mutex mutex;
    sqlite3 *handle = nullptr;
    ASSERT_EQ(sqlite3_open(":memory:", &handle), SQLITE_OK);
    ASSERT_EQ(
        sqlite3_exec(handle, "CREATE TABLE STRING_IDS(id INTEGER, value TEXT)", nullptr, nullptr, nullptr), SQLITE_OK);
    const std::string value = u8"练 😀 中文";
    {
        Dic::Module::SqlitePreparedStatement insert(handle);
        ASSERT_TRUE(insert.Prepare("INSERT INTO STRING_IDS VALUES (1, ?)"));
        ASSERT_TRUE(insert.Execute(value));
    }
    MockDatabase2 database(mutex);
    database.SetDbPtr(handle);
    EXPECT_EQ(database.GetStringCacheValue(database.GetDbPath(), "1"), value);
    database.ClearStringsCache();
}

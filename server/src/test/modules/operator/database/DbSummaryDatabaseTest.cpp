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
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>
#include "DatabaseTestConst.h"
#include "DbSummaryDataBase.h"
#include "DbTraceDataBase.h"
#include "OperatorProtocolResponse.h"

using Dic::Module::FullDb::DbSummaryDataBase;
using Dic::Protocol::OperatorDetailCmpInfoRes;
using Dic::Protocol::OperatorDetailInfoRes;

class DbSummaryDatabaseTest : public ::testing::Test {
  protected:
    const std::set<std::string> rawPmuHeaders_ = {
        "aic_mac_time", "aic_mac_ratio", "aic_scalar_time", "aic_scalar_ratio", "aic_mte1_time", "aic_mte1_ratio"};
    const std::set<std::string> expectedPmuHeaders_ = {"aic_mac_time(us)", "aic_mac_ratio", "aic_scalar_time(us)",
        "aic_scalar_ratio", "aic_mte1_time(us)", "aic_mte1_ratio"};
};

TEST_F(DbSummaryDatabaseTest, ConvertsTimeColumnsAndPreservesRatios) {
    std::set<std::string> displayHeaders;
    std::vector<OperatorDetailInfoRes> rows(1);
    rows.front().pmuDatas = {{"aic_mac_time", "2500"}, {"aic_mac_ratio", "0.75"}, {"aic_scalar_time", "1"},
        {"aic_scalar_ratio", "0.25"}, {"aic_mte1_time", "1234"}, {"aic_mte1_ratio", "0.5"}};

    DbSummaryDataBase::ConvertPmuTimeColumnsToUs(
        rawPmuHeaders_, displayHeaders, rows, [](auto &row) -> auto & { return row.pmuDatas; });

    const std::map<std::string, std::string> expectedData = {{"aic_mac_time(us)", "2.5"}, {"aic_mac_ratio", "0.75"},
        {"aic_scalar_time(us)", "0.001"}, {"aic_scalar_ratio", "0.25"}, {"aic_mte1_time(us)", "1.234"},
        {"aic_mte1_ratio", "0.5"}};
    EXPECT_EQ(displayHeaders, expectedPmuHeaders_);
    EXPECT_EQ(rows.front().pmuDatas, expectedData);
}

TEST_F(DbSummaryDatabaseTest, PreservesEmptyAndNonNumericValues) {
    std::set<std::string> displayHeaders;
    std::vector<OperatorDetailInfoRes> rows(1);
    rows.front().pmuDatas = {
        {"aic_mac_time", ""}, {"aic_scalar_time", "N/A"}, {"aic_mte1_time", "-1250"}, {"aic_mac_ratio", "0.75"}};

    DbSummaryDataBase::ConvertPmuTimeColumnsToUs(
        rawPmuHeaders_, displayHeaders, rows, [](auto &row) -> auto & { return row.pmuDatas; });

    const std::map<std::string, std::string> expectedData = {{"aic_mac_time(us)", ""}, {"aic_scalar_time(us)", "N/A"},
        {"aic_mte1_time(us)", "-1.25"}, {"aic_mac_ratio", "0.75"}};
    EXPECT_EQ(displayHeaders, expectedPmuHeaders_);
    EXPECT_EQ(rows.front().pmuDatas, expectedData);
}

TEST_F(DbSummaryDatabaseTest, ConvertsCompareRowsWithoutChangingBaseline) {
    std::set<std::string> displayHeaders;
    std::vector<OperatorDetailCmpInfoRes> rows(1);
    rows.front().compare.pmuDatas = {{"aic_mac_time", "3000"}, {"aic_mac_ratio", "0.5"}};
    rows.front().baseline.pmuDatas = {{"aic_mac_time", "4000"}};

    DbSummaryDataBase::ConvertPmuTimeColumnsToUs(
        rawPmuHeaders_, displayHeaders, rows, [](auto &row) -> auto & { return row.compare.pmuDatas; });

    EXPECT_EQ(displayHeaders, expectedPmuHeaders_);
    EXPECT_EQ(rows.front().compare.pmuDatas.at("aic_mac_time(us)"), "3");
    EXPECT_EQ(rows.front().compare.pmuDatas.at("aic_mac_ratio"), "0.5");
    EXPECT_EQ(rows.front().compare.pmuDatas.count("aic_mac_time"), 0);
    EXPECT_EQ(rows.front().baseline.pmuDatas.at("aic_mac_time"), "4000");
}

TEST_F(DbSummaryDatabaseTest, UpdatesHeadersWhenRowsAreEmpty) {
    std::set<std::string> displayHeaders = {"stale"};
    std::vector<OperatorDetailInfoRes> rows;

    DbSummaryDataBase::ConvertPmuTimeColumnsToUs(
        rawPmuHeaders_, displayHeaders, rows, [](auto &row) -> auto & { return row.pmuDatas; });

    EXPECT_EQ(displayHeaders, expectedPmuHeaders_);
    EXPECT_TRUE(rows.empty());
}

namespace {
using namespace Dic::Global::PROFILER::MockUtil;
using namespace Dic::Protocol;

class DbSummaryOperatorDataTest : public ::testing::Test {
  protected:
    void CreateTempDirectory() {
        const std::filesystem::path root(::testing::TempDir());
        const auto stamp = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
        constexpr int MAX_ATTEMPTS = 32;
        for (int i = 0; i < MAX_ATTEMPTS; ++i) {
            const auto candidate = root / ("db-summary-ut-" + stamp + "-" + std::to_string(i));
            std::error_code error;
            if (std::filesystem::create_directory(candidate, error)) {
                tempDirectory_ = candidate;
                return;
            }
            ASSERT_FALSE(error) << error.message();
        }
        FAIL() << "Failed to create a unique test directory under " << root;
    }

    void SetUp() override {
        ASSERT_NO_FATAL_FAILURE(CreateTempDirectory());
        dbPath_ = (tempDirectory_ / "summary.db").string();
        database_ = std::make_unique<DbSummaryDataBase>(mutex_);
        ASSERT_TRUE(database_->CreateDbIfNotExist(dbPath_));
        ASSERT_TRUE(database_->AttachDb(dbPath_));
        ASSERT_TRUE(database_->ExecSql(CREATE_TABLE_DB_STRING_IDS_SQL + CREATE_TABLE_DB_COMMUNICATION_OP_SQL +
            CREATE_TABLE_DB_NPU_INFO_SQL + CREATE_TABLE_DB_RANK_DEVICE_MAP_SQL));
        ASSERT_TRUE(database_->ExecSql(
            "INSERT INTO STRING_IDS VALUES "
            "(1,'allreduce_0'),(2,'allreduce_1'),(3,'broadcast_0'),(4,'allreduce_device_1'),"
            "(10,'AllReduce'),(11,'Broadcast'),(20,'MatMul'),(21,'matmul_0'),(22,'AI_CORE'),"
            "(23,'[2,2]'),(24,'FLOAT16'),(25,'ND');"
            "INSERT INTO NPU_INFO VALUES (0,'npu0'),(1,'npu1');"
            "INSERT INTO RANK_DEVICE_MAP VALUES (0,0),(1,1);"
            "INSERT INTO COMMUNICATION_OP(opId,opName,opType,deviceId,startNs,endNs,connectionId,waitNs) VALUES "
            "(1,1,10,0,1000000,1010000,101,1000),"
            "(2,2,10,0,1020000,1040000,102,2000),"
            "(3,3,11,0,1050000,1055000,103,500),"
            "(4,4,10,1,1060000,1110000,101,3000);"));
    }

    void TearDown() override {
        if (database_) {
            database_->CloseDb();
        }
        Dic::Module::FullDb::DbTraceDataBase::ClearStringsCache();
        if (!tempDirectory_.empty()) {
            std::error_code error;
            std::filesystem::remove_all(tempDirectory_, error);
            EXPECT_FALSE(error) << error.message();
        }
    }

    void CreateComputeTables(bool withRows = false) {
        ASSERT_TRUE(database_->ExecSql(CREATE_TABLE_DB_TASK_SQL + CREATE_TABLE_DB_COMPUTE_TASK_INFO_SQL));
        if (withRows) {
            ASSERT_TRUE(database_->ExecSql(
                "INSERT INTO TASK(globalTaskId,deviceId,startNs,endNs,connectionId,streamId) VALUES "
                "(100,0,1200000,1240000,101,7),(101,1,1300000,1390000,101,8);"
                "INSERT INTO COMPUTE_TASK_INFO(globalTaskId,name,opType,taskType,blockNum,waitNs,"
                "inputShapes,inputDataTypes,inputFormats,outputShapes,outputDataTypes,outputFormats) VALUES "
                "(100,21,20,22,8,1000,23,24,25,23,24,25),"
                "(101,21,20,22,16,2000,23,24,25,23,24,25);"));
        }
    }

    void OpenDataset() {
        database_->CloseDb();
        ASSERT_TRUE(database_->OpenDb(dbPath_, false));
        // Populate the same string lookup used by operator statistics without creating trace helper tables.
        Dic::Module::FullDb::DbTraceDataBase traceDatabase(mutex_);
        ASSERT_TRUE(traceDatabase.AttachDb(dbPath_));
        traceDatabase.InitStringsCache();
        traceDatabase.CloseDb();
    }

    OperatorStatisticReqParams StatisticParams(const std::string &group, const std::string &deviceId = "0") {
        OperatorStatisticReqParams params;
        params.rankId = deviceId;
        params.deviceId = deviceId;
        params.group = group;
        params.topK = -1;
        params.pageSize = 10;
        params.orderBy = "totalTime";
        params.order = "descend";
        return params;
    }

    OperatorStatisticReqParams DetailParams(const std::string &group, const std::string &deviceId = "0") {
        auto params = StatisticParams(group, deviceId);
        params.orderBy = "duration";
        return params;
    }

    OperatorMoreInfoReqParams MoreInfoParams(const std::string &group, const std::string &deviceId = "0") {
        OperatorMoreInfoReqParams params;
        params.rankId = deviceId;
        params.deviceId = deviceId;
        params.group = group;
        params.opType = OperatorGroupConverter::IsCommunication(group) ? "AllReduce" : "MatMul";
        params.accCore = "AI_CORE";
        params.topK = -1;
        params.pageSize = 10;
        params.orderBy = "duration";
        params.order = "descend";
        return params;
    }

    void ExpectEmptyComputeQueries() {
        auto statisticParams = StatisticParams("Operator Type");
        OperatorStatisticInfoResponse statistics;
        ASSERT_TRUE(database_->QueryOperatorStatisticInfo(statisticParams, statistics));
        EXPECT_EQ(statistics.total, 0);
        EXPECT_TRUE(statistics.data.empty());
        std::vector<OperatorStatisticInfoRes> allStatistics;
        statisticParams.isCompare = true;
        ASSERT_TRUE(database_->QueryAllOperatorStatisticInfo(statisticParams, allStatistics));
        EXPECT_TRUE(allStatistics.empty());

        auto detailParams = DetailParams("Operator");
        OperatorDetailInfoResponse details;
        ASSERT_TRUE(database_->QueryOperatorDetailInfo(detailParams, details));
        EXPECT_EQ(details.total, 0);
        EXPECT_TRUE(details.data.empty());
        std::vector<OperatorDetailInfoRes> allDetails;
        std::string level;
        detailParams.isCompare = true;
        ASSERT_TRUE(database_->QueryAllOperatorDetailInfo(detailParams, allDetails, level));
        EXPECT_TRUE(allDetails.empty());

        auto moreParams = MoreInfoParams("Operator Type");
        OperatorMoreInfoResponse more;
        ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
        EXPECT_EQ(more.total, 0);
        EXPECT_TRUE(more.data.empty());
        OperatorDurationReqParams durationParams{"0", "0", "Operator Type", -1};
        std::vector<OperatorDurationRes> durations;
        ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::CATEGORY, durations));
        EXPECT_TRUE(durations.empty());
        ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::COMPUTE_UNIT, durations));
        EXPECT_TRUE(durations.empty());
    }

    std::recursive_mutex mutex_;
    std::filesystem::path tempDirectory_;
    std::string dbPath_;
    std::unique_ptr<DbSummaryDataBase> database_;
};

class DbSummaryCommunicationOnlyTest : public DbSummaryOperatorDataTest, public ::testing::WithParamInterface<bool> {
  protected:
    void SetUp() override {
        ASSERT_NO_FATAL_FAILURE(DbSummaryOperatorDataTest::SetUp());
        if (GetParam()) {
            ASSERT_NO_FATAL_FAILURE(CreateComputeTables());
        }
        ASSERT_NO_FATAL_FAILURE(OpenDataset());
    }
};

TEST_P(DbSummaryCommunicationOnlyTest, StatisticsAndCategoryChartsUseCommunicationRows) {
    auto params = StatisticParams("Communication Operator Type");
    OperatorStatisticInfoResponse response;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(params, response));
    ASSERT_EQ(response.total, 2);
    ASSERT_EQ(response.data.size(), 2U);
    const auto &allReduce = response.data.front().compare;
    EXPECT_EQ(allReduce.opType, "AllReduce");
    EXPECT_EQ(allReduce.count, "2");
    EXPECT_DOUBLE_EQ(std::stod(allReduce.totalTime), 30.0);
    EXPECT_DOUBLE_EQ(std::stod(allReduce.avgTime), 15.0);
    EXPECT_DOUBLE_EQ(std::stod(allReduce.maxTime), 20.0);
    EXPECT_DOUBLE_EQ(std::stod(allReduce.minTime), 10.0);
    EXPECT_EQ(response.data.back().compare.opType, "Broadcast");
    EXPECT_DOUBLE_EQ(std::stod(response.data.back().compare.totalTime), 5.0);

    params.isCompare = true;
    std::vector<OperatorStatisticInfoRes> allRows;
    ASSERT_TRUE(database_->QueryAllOperatorStatisticInfo(params, allRows));
    ASSERT_EQ(allRows.size(), 2U);
    EXPECT_DOUBLE_EQ(std::stod(allRows.front().totalTime), 30.0);

    OperatorDurationReqParams durationParams{"0", "0", "Communication Operator Type", -1};
    std::vector<OperatorDurationRes> durations;
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::CATEGORY, durations));
    ASSERT_EQ(durations.size(), 2U);
    EXPECT_EQ(durations[0].name, "AllReduce");
    EXPECT_DOUBLE_EQ(durations[0].duration, 30.0);
    EXPECT_EQ(durations[1].name, "Broadcast");
    EXPECT_DOUBLE_EQ(durations[1].duration, 5.0);
    durationParams.group = "Communication Operator";
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::CATEGORY, durations));
    ASSERT_EQ(durations.size(), 3U);
    EXPECT_EQ(durations[0].name, "allreduce_1");
    EXPECT_DOUBLE_EQ(durations[0].duration, 20.0);
}

TEST_P(DbSummaryCommunicationOnlyTest, DetailsCountsAndMoreInfoKeepDeviceTopKAndPaginationBindings) {
    auto params = DetailParams("Communication Operator");
    params.topK = 2;
    params.pageSize = 1;
    params.current = 2;
    OperatorDetailInfoResponse response;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(params, response));
    EXPECT_EQ(response.total, 2);
    ASSERT_EQ(response.data.size(), 1U);
    EXPECT_EQ(response.data[0].compare.name, "allreduce_0");
    EXPECT_DOUBLE_EQ(std::stod(response.data[0].compare.duration), 10.0);
    EXPECT_DOUBLE_EQ(std::stod(response.data[0].compare.waitTime), 1.0);

    params.isCompare = true;
    std::vector<OperatorDetailInfoRes> allRows;
    std::string level;
    ASSERT_TRUE(database_->QueryAllOperatorDetailInfo(params, allRows, level));
    ASSERT_EQ(allRows.size(), 3U);
    EXPECT_EQ(allRows[0].name, "allreduce_1");
    EXPECT_EQ(allRows[2].name, "broadcast_0");

    auto moreParams = MoreInfoParams("Communication Operator Type");
    moreParams.pageSize = 1;
    moreParams.current = 2;
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    EXPECT_EQ(more.total, 2);
    ASSERT_EQ(more.data.size(), 1U);
    EXPECT_EQ(more.data[0].name, "allreduce_0");
    EXPECT_DOUBLE_EQ(std::stod(more.data[0].duration), 10.0);
}

TEST_P(DbSummaryCommunicationOnlyTest, MoreInfoAccCoreFilterReturnsNoCommunicationRows) {
    auto params = MoreInfoParams("Communication Operator Type");
    params.filters.emplace_back("accCore", "AI_CORE");
    std::string error;
    ASSERT_TRUE(params.CommonCheck(error)) << error;
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(params, more));
    EXPECT_EQ(more.total, 0);
    EXPECT_TRUE(more.data.empty());
}

TEST_P(DbSummaryCommunicationOnlyTest, MissingWaitTimeIsUnavailableAndRecordedValuesArePreserved) {
    ASSERT_TRUE(database_->ExecSql("UPDATE COMMUNICATION_OP SET waitNs = NULL WHERE opId = 2;"));
    auto params = DetailParams("Communication Operator");
    OperatorDetailInfoResponse details;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(params, details));
    ASSERT_EQ(details.data.size(), 3U);
    EXPECT_EQ(details.data[0].compare.waitTime, "N/A");
    EXPECT_DOUBLE_EQ(std::stod(details.data[1].compare.waitTime), 1.0);

    params.isCompare = true;
    std::vector<OperatorDetailInfoRes> allRows;
    std::string level;
    ASSERT_TRUE(database_->QueryAllOperatorDetailInfo(params, allRows, level));
    ASSERT_EQ(allRows.size(), 3U);
    EXPECT_EQ(allRows[0].waitTime, "N/A");

    auto moreParams = MoreInfoParams("Communication Operator Type");
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    ASSERT_EQ(more.data.size(), 2U);
    EXPECT_EQ(more.data[0].waitTime, "N/A");
    EXPECT_DOUBLE_EQ(std::stod(more.data[1].waitTime), 1.0);
}

TEST_P(DbSummaryCommunicationOnlyTest, EveryCommunicationQueryIsolatesTheSecondDevice) {
    auto statisticParams = StatisticParams("Communication Operator Type", "1");
    OperatorStatisticInfoResponse statistics;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(statisticParams, statistics));
    EXPECT_EQ(statistics.total, 1);
    ASSERT_EQ(statistics.data.size(), 1U);
    EXPECT_EQ(statistics.data[0].compare.count, "1");
    EXPECT_DOUBLE_EQ(std::stod(statistics.data[0].compare.totalTime), 50.0);

    auto detailParams = DetailParams("Communication Operator", "1");
    OperatorDetailInfoResponse details;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(detailParams, details));
    EXPECT_EQ(details.total, 1);
    ASSERT_EQ(details.data.size(), 1U);
    EXPECT_EQ(details.data[0].compare.name, "allreduce_device_1");
    EXPECT_DOUBLE_EQ(std::stod(details.data[0].compare.duration), 50.0);

    auto moreParams = MoreInfoParams("Communication Operator Type", "1");
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    EXPECT_EQ(more.total, 1);
    ASSERT_EQ(more.data.size(), 1U);
    EXPECT_EQ(more.data[0].name, "allreduce_device_1");

    OperatorDurationReqParams durationParams{"1", "1", "Communication Operator Type", -1};
    std::vector<OperatorDurationRes> durations;
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::CATEGORY, durations));
    ASSERT_EQ(durations.size(), 1U);
    EXPECT_EQ(durations[0].name, "AllReduce");
    EXPECT_DOUBLE_EQ(durations[0].duration, 50.0);
}

TEST_P(DbSummaryCommunicationOnlyTest, ComputeQueriesReturnSuccessfulEmptyResults) {
    ASSERT_NO_FATAL_FAILURE(ExpectEmptyComputeQueries());
}

TEST_P(DbSummaryCommunicationOnlyTest, CommunicationGroupsHaveNoComputeUnitChart) {
    for (const auto &group : {"Communication Operator", "Communication Operator Type"}) {
        OperatorDurationReqParams params{"0", "0", group, -1};
        std::vector<OperatorDurationRes> durations;
        ASSERT_TRUE(database_->QueryOperatorDurationInfo(params, QueryType::COMPUTE_UNIT, durations));
        EXPECT_TRUE(durations.empty());
    }
}

INSTANTIATE_TEST_SUITE_P(MissingOrEmptyComputeTables, DbSummaryCommunicationOnlyTest, ::testing::Values(false, true),
    [](const ::testing::TestParamInfo<bool> &info) {
        return info.param ? "EmptyComputeTables" : "MissingComputeTables";
    });

TEST_F(DbSummaryOperatorDataTest, ComputeQueriesReturnEmptyWhenOnlyTaskTableIsMissing) {
    ASSERT_NO_FATAL_FAILURE(CreateComputeTables(true));
    ASSERT_TRUE(database_->ExecSql("DROP TABLE TASK;"));
    ASSERT_NO_FATAL_FAILURE(OpenDataset());
    ASSERT_NO_FATAL_FAILURE(ExpectEmptyComputeQueries());
}

TEST_F(DbSummaryOperatorDataTest, MixedDataKeepsComputeAndCommunicationIndependent) {
    ASSERT_NO_FATAL_FAILURE(CreateComputeTables(true));
    ASSERT_TRUE(database_->ExecSql("UPDATE TASK SET connectionId=104 WHERE globalTaskId=101;"
                                   "UPDATE COMMUNICATION_OP SET connectionId=104 WHERE opId=4;"
                                   "INSERT INTO TASK(globalTaskId,deviceId,startNs,endNs,connectionId,streamId) VALUES "
                                   "(102,0,1020000,1040000,102,7),(103,0,1050000,1055000,103,7);"));
    ASSERT_NO_FATAL_FAILURE(OpenDataset());
    auto params = StatisticParams("Operator Type");
    OperatorStatisticInfoResponse compute;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(params, compute));
    EXPECT_EQ(compute.total, 1);
    ASSERT_EQ(compute.data.size(), 1U);
    EXPECT_EQ(compute.data[0].compare.opType, "MatMul");
    EXPECT_EQ(compute.data[0].compare.accCore, "AI_CORE");
    EXPECT_DOUBLE_EQ(std::stod(compute.data[0].compare.totalTime), 40.0);

    params.group = "Communication Operator Type";
    OperatorStatisticInfoResponse communication;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(params, communication));
    EXPECT_EQ(communication.total, 2);
    ASSERT_EQ(communication.data.size(), 2U);
    EXPECT_EQ(communication.data[0].compare.count, "2");
    EXPECT_DOUBLE_EQ(std::stod(communication.data[0].compare.totalTime), 30.0);

    OperatorDurationReqParams durationParams{"0", "0", "Operator Type", -1};
    std::vector<OperatorDurationRes> durations;
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::COMPUTE_UNIT, durations));
    ASSERT_EQ(durations.size(), 1U);
    EXPECT_EQ(durations[0].name, "AI_CORE");
    EXPECT_DOUBLE_EQ(durations[0].duration, 40.0);
    durationParams.group = "Communication Operator Type";
    durations.clear();
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::COMPUTE_UNIT, durations));
    ASSERT_EQ(durations.size(), 1U);
    EXPECT_EQ(durations[0].name, "AI_CORE");
    EXPECT_DOUBLE_EQ(durations[0].duration, 40.0);
}

class DbSummaryLegacyCommunicationTest : public DbSummaryOperatorDataTest, public ::testing::WithParamInterface<bool> {
  protected:
    void SetUp() override {
        ASSERT_NO_FATAL_FAILURE(DbSummaryOperatorDataTest::SetUp());
        ASSERT_NO_FATAL_FAILURE(CreateComputeTables(true));
        ASSERT_TRUE(database_->ExecSql("DROP TABLE NPU_INFO;"));
        ASSERT_TRUE(database_->ExecSql(GetParam() ? "ALTER TABLE COMMUNICATION_OP DROP COLUMN deviceId;"
                                                  : "UPDATE COMMUNICATION_OP SET deviceId=NULL;"));
        ASSERT_NO_FATAL_FAILURE(OpenDataset());
    }
};

TEST_P(DbSummaryLegacyCommunicationTest, MissingWaitTimeRemainsLoadingWithTaskData) {
    ASSERT_TRUE(database_->ExecSql("UPDATE COMMUNICATION_OP SET waitNs = NULL;"));
    auto params = DetailParams("Communication Operator");
    OperatorDetailInfoResponse details;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(params, details));
    ASSERT_FALSE(details.data.empty());
    EXPECT_EQ(details.data.front().compare.waitTime, "Loading");

    auto moreParams = MoreInfoParams("Communication Operator Type");
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    ASSERT_FALSE(more.data.empty());
    EXPECT_EQ(more.data.front().waitTime, "Loading");
}

TEST_P(DbSummaryLegacyCommunicationTest, PreservesTaskQueriesWithoutCommunicationDeviceIds) {
    // The old join includes only connection 101 and keeps its existing multi-device semantics.
    auto params = StatisticParams("Communication Operator Type");
    OperatorStatisticInfoResponse statistics;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(params, statistics));
    ASSERT_EQ(statistics.total, 1);
    ASSERT_EQ(statistics.data.size(), 1U);
    EXPECT_EQ(statistics.data[0].compare.count, "2");
    EXPECT_DOUBLE_EQ(std::stod(statistics.data[0].compare.totalTime), 60.0);
    params.isCompare = true;
    std::vector<OperatorStatisticInfoRes> allStatistics;
    ASSERT_TRUE(database_->QueryAllOperatorStatisticInfo(params, allStatistics));
    ASSERT_EQ(allStatistics.size(), 1U);
    EXPECT_DOUBLE_EQ(std::stod(allStatistics[0].totalTime), 60.0);

    OperatorDurationReqParams durationParams{"0", "0", "Communication Operator Type", -1};
    std::vector<OperatorDurationRes> durations;
    ASSERT_TRUE(database_->QueryOperatorDurationInfo(durationParams, QueryType::CATEGORY, durations));
    ASSERT_EQ(durations.size(), 1U);
    EXPECT_DOUBLE_EQ(durations[0].duration, 60.0);

    auto detailParams = DetailParams("Communication Operator", "1");
    detailParams.topK = 3;
    detailParams.pageSize = 1;
    detailParams.current = 3;
    OperatorDetailInfoResponse details;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(detailParams, details));
    EXPECT_EQ(details.total, 3);
    ASSERT_EQ(details.data.size(), 1U);
    EXPECT_DOUBLE_EQ(std::stod(details.data[0].compare.duration), 10.0);
    detailParams.isCompare = true;
    std::vector<OperatorDetailInfoRes> allDetails;
    std::string level;
    ASSERT_TRUE(database_->QueryAllOperatorDetailInfo(detailParams, allDetails, level));
    EXPECT_EQ(allDetails.size(), 4U);

    auto moreParams = MoreInfoParams("Communication Operator Type", "1");
    moreParams.pageSize = 1;
    moreParams.current = 2;
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    EXPECT_EQ(more.total, 3); // Preserve the old count query, which does not filter by device.
    ASSERT_EQ(more.data.size(), 1U);
    EXPECT_EQ(more.data[0].name, "allreduce_0");
}

INSTANTIATE_TEST_SUITE_P(ExistingTaskData, DbSummaryLegacyCommunicationTest, ::testing::Values(false, true),
    [](const ::testing::TestParamInfo<bool> &info) { return info.param ? "MissingDeviceColumn" : "NullDeviceIds"; });

TEST_F(DbSummaryOperatorDataTest, ComputeOnlyDatabaseOpensWithoutCommunicationTable) {
    ASSERT_NO_FATAL_FAILURE(CreateComputeTables(true));
    ASSERT_TRUE(database_->ExecSql("DROP TABLE COMMUNICATION_OP;"));
    ASSERT_NO_FATAL_FAILURE(OpenDataset());

    auto params = DetailParams("Operator");
    OperatorDetailInfoResponse details;
    ASSERT_TRUE(database_->QueryOperatorDetailInfo(params, details));
    EXPECT_EQ(details.total, 1);
    ASSERT_EQ(details.data.size(), 1U);
    EXPECT_EQ(details.data[0].compare.name, "matmul_0");
    EXPECT_DOUBLE_EQ(std::stod(details.data[0].compare.duration), 40.0);
    EXPECT_EQ(details.data[0].compare.inputShape, "[2,2]");

    auto moreParams = MoreInfoParams("Operator Type");
    OperatorMoreInfoResponse more;
    ASSERT_TRUE(database_->QueryOperatorMoreInfo(moreParams, more));
    EXPECT_EQ(more.total, 1);
    ASSERT_EQ(more.data.size(), 1U);
    EXPECT_EQ(more.data[0].name, "matmul_0");

    params = StatisticParams("Communication Operator Type");
    OperatorStatisticInfoResponse communication;
    ASSERT_TRUE(database_->QueryOperatorStatisticInfo(params, communication));
    EXPECT_EQ(communication.total, 0);
    EXPECT_TRUE(communication.data.empty());
}

TEST_F(DbSummaryOperatorDataTest, CompareQueriesKeepIndependentModesForEachDatabase) {
    ASSERT_NO_FATAL_FAILURE(OpenDataset());
    const auto legacyPath = dbPath_ + ".legacy";
    {
        std::recursive_mutex legacyMutex;
        DbSummaryDataBase legacy(legacyMutex);
        ASSERT_TRUE(legacy.CreateDbIfNotExist(legacyPath));
        ASSERT_TRUE(legacy.AttachDb(legacyPath));
        ASSERT_TRUE(legacy.ExecSql(CREATE_TABLE_DB_STRING_IDS_SQL + CREATE_TABLE_DB_COMMUNICATION_OP_SQL +
            CREATE_TABLE_DB_TASK_SQL + CREATE_TABLE_DB_COMPUTE_TASK_INFO_SQL));
        ASSERT_TRUE(legacy.ExecSql("INSERT INTO STRING_IDS VALUES (1,'legacy_allreduce'),(10,'AllReduce');"
                                   "INSERT INTO TASK(globalTaskId,deviceId,connectionId) VALUES (1,0,101);"
                                   "INSERT INTO COMMUNICATION_OP(opId,opName,opType,startNs,endNs,connectionId) "
                                   "VALUES (1,1,10,1000000,1070000,101);"));
        legacy.CloseDb();
        ASSERT_TRUE(legacy.OpenDb(legacyPath, false));
        auto params = StatisticParams("Communication Operator Type");
        params.isCompare = true;
        // Alternate baseline/compare order to catch shared query-mode or placeholder state.
        for (auto *db : {&legacy, database_.get(), database_.get(), &legacy}) {
            std::vector<OperatorStatisticInfoRes> rows;
            ASSERT_TRUE(db->QueryAllOperatorStatisticInfo(params, rows));
            ASSERT_FALSE(rows.empty());
            EXPECT_DOUBLE_EQ(std::stod(rows.front().totalTime), db == &legacy ? 70.0 : 30.0);
        }
        legacy.CloseDb();
    }
}
} // namespace

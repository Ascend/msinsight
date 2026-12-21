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
#include <cmath>
#include <gtest/gtest.h>
#include "MemoryProtocolRequest.h"
#include "DataBaseManager.h"
#include "DbClusterDataBase.h"
#include "ClusterDomainObject.h"
#include "ParamsParser.h"
#include "PacketAnalyzer.h"
#include "ByteAlignmentAnalyzer.h"
#include "TestSuit.h"

using namespace Dic::Module::Timeline;
using namespace Dic::Module::FullDb;
using namespace Dic;
using namespace Dic::Module::Communication;

namespace {
bool CreatePartialCommunicationData(DbClusterDataBase &database) {
    return database.AttachDb(":memory:") &&
        database.ExecSql(
            "CREATE TABLE CommunicationGroupMapping (group_name TEXT, rank_set TEXT);"
            "INSERT INTO CommunicationGroupMapping VALUES ('group', '(0,1)');"
            "CREATE TABLE ClusterCommunicationTime (step TEXT, rank_id INTEGER, hccl_op_name TEXT, group_name TEXT, "
            "start_timestamp REAL, elapsed_time REAL, transit_time REAL, synchronization_time REAL, wait_time REAL, "
            "idle_time REAL, synchronization_time_ratio REAL, wait_time_ratio REAL);"
            "INSERT INTO ClusterCommunicationTime VALUES "
            "('step', 0, 'Total Op Info', 'group', 0, 51.9954, -1, -1, -1, -1, 0, 0),"
            "('step', 0, 'hcom_test', 'group', -1, 4.9305, -1, -1, -1, -1, 0, -1),"
            "('step', 1, 'hcom_test', 'group', 2000, 0, 0, 0, 0, 0, 0, 0);");
}
}

TEST(DbCommunicationPartialDataTest, DurationDoesNotRequireBandwidthOrMatrixTables) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.operatorName = "Total Op Info";
    std::vector<Dic::Module::DurationDo> result;

    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].elapseTime, 51.9954);
    EXPECT_DOUBLE_EQ(result[0].transitTime, -1);
    EXPECT_DOUBLE_EQ(result[0].synchronizationTime, -1);
    EXPECT_DOUBLE_EQ(result[0].waitTime, -1);
    EXPECT_DOUBLE_EQ(result[0].idleTime, -1);
    EXPECT_DOUBLE_EQ(result[0].synchronizationTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result[0].waitTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result[0].sdmaBw, -1);
    EXPECT_DOUBLE_EQ(result[0].rdmaBw, -1);
}

TEST(DbCommunicationPartialDataTest, SlowRankOperatorsKeepLargestPositiveDifferencesUpToRequestedLimit) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    ASSERT_TRUE(database.ExecSql(
        "WITH RECURSIVE ops(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM ops WHERE i < 22) "
        "INSERT INTO ClusterCommunicationTime (step, rank_id, hccl_op_name, group_name, start_timestamp, elapsed_time) "
        "SELECT 'step1', 0, 'op_' || i, 'group', 100, i FROM ops UNION ALL "
        "SELECT 'step1', 1, 'op_' || i, 'group', 100, 1 FROM ops;"));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.iterationId = "1";
    Dic::Protocol::RankDetailsForSlowRank rank;
    rank.rankId = "1";
    ASSERT_TRUE(database.QuerySlowOpByCommDuration(params, "0", rank));
    ASSERT_EQ(rank.opDetails.size(), 3U);

    params.slowRankOpLimit = 20;
    rank.opDetails.clear();
    ASSERT_TRUE(database.QuerySlowOpByCommDuration(params, "0", rank));
    ASSERT_EQ(rank.opDetails.size(), 20U);
    EXPECT_EQ(rank.opDetails.front().name, "op_22");
    EXPECT_EQ(rank.opDetails.back().name, "op_3");

    ASSERT_TRUE(database.ExecSql("DELETE FROM ClusterCommunicationTime WHERE elapsed_time > 3;"));
    rank.opDetails.clear();
    ASSERT_TRUE(database.QuerySlowOpByCommDuration(params, "0", rank));
    ASSERT_EQ(rank.opDetails.size(), 2U);
    EXPECT_EQ(rank.opDetails.back().name, "op_2");
}

TEST(DbCommunicationPartialDataTest, OperatorDetailsKeepMissingValuesAndRealZero) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    Dic::Protocol::OperatorDetailsParam params;
    params.iterationId = "step";
    params.groupIdHash = "group";
    params.rankId = "0";
    params.currentPage = 1;
    params.pageSize = 10;
    Dic::Protocol::OperatorDetailsResBody result;

    ASSERT_TRUE(database.QueryAllOperators(params, result));
    ASSERT_EQ(result.allOperators.size(), 1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].elapseTime, 4.9305);
    EXPECT_DOUBLE_EQ(result.allOperators[0].startTime, -1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].transitTime, -1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].waitTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].synchronizationTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].sdmaBw, -1);

    params.rankId = "1";
    result.allOperators.clear();
    ASSERT_TRUE(database.QueryAllOperators(params, result));
    ASSERT_EQ(result.allOperators.size(), 1);
    EXPECT_DOUBLE_EQ(result.allOperators[0].elapseTime, 0);
    EXPECT_DOUBLE_EQ(result.allOperators[0].transitTime, 0);
    EXPECT_DOUBLE_EQ(result.allOperators[0].waitTimeRatio, 0);
}

TEST(DbCommunicationPartialDataTest, DurationKeepsAvailableBandwidthAndRankFilter) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE ClusterCommunicationBandwidth (step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
        "group_name TEXT, band_type TEXT, bandwidth REAL, transit_time REAL);"
        "INSERT INTO ClusterCommunicationBandwidth VALUES ('step', 1, 'hcom_test', 'group', 'SDMA', 0, 0);"));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.operatorName = "hcom_test";
    params.rankList = {"1"};
    std::vector<Dic::Module::DurationDo> result;

    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_EQ(result[0].rankId, "1");
    EXPECT_DOUBLE_EQ(result[0].sdmaBw, 0);
    EXPECT_DOUBLE_EQ(result[0].sdmaTime, 0);
    EXPECT_DOUBLE_EQ(result[0].rdmaBw, -1);

    params.iterationId.clear();
    params.rankList = {"0"};
    result.clear();
    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].elapseTime, 4.9305);
    EXPECT_DOUBLE_EQ(result[0].sdmaBw, -1);
    EXPECT_DOUBLE_EQ(result[0].rdmaBw, -1);
}

TEST(DbCommunicationPartialDataTest, DerivesRatiosWhenOlderSchemaOmitsRatioColumns) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    ASSERT_TRUE(database.ExecSql(
        "ALTER TABLE ClusterCommunicationTime DROP COLUMN synchronization_time_ratio;"
        "ALTER TABLE ClusterCommunicationTime DROP COLUMN wait_time_ratio;"
        "UPDATE ClusterCommunicationTime SET transit_time = 3, synchronization_time = 1, wait_time = 2 "
        "WHERE rank_id = 1;"));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.operatorName = "hcom_test";
    params.rankList = {"1"};
    std::vector<Dic::Module::DurationDo> result;

    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].synchronizationTimeRatio, 0.25);
    EXPECT_DOUBLE_EQ(result[0].waitTimeRatio, 0.4);
}

TEST(DbCommunicationPartialDataTest, MissingOptionalTablesReturnEmptyData) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    Dic::Protocol::MatrixBandwidthParam matrixParams;
    std::vector<Dic::Module::MatrixInfoDo> matrix;
    EXPECT_TRUE(database.QueryMatrixList(matrixParams, matrix));
    EXPECT_TRUE(matrix.empty());

    Dic::Protocol::OperatorNamesParams namesParams;
    std::vector<Dic::Protocol::OperatorNamesObject> names;
    EXPECT_TRUE(database.QueryMatrixSortOpNames(namesParams, names));
    EXPECT_TRUE(names.empty());

    Dic::Protocol::BandwidthDataParam bandwidthParams;
    Dic::Protocol::BandwidthDataResBody bandwidth;
    EXPECT_TRUE(database.QueryBandwidthData(bandwidthParams, bandwidth));
    EXPECT_TRUE(bandwidth.items.empty());

    Dic::Protocol::DistributionDataParam distributionParams;
    Dic::Protocol::DistributionResBody distribution;
    EXPECT_TRUE(database.QueryDistributionData(distributionParams, distribution));
    EXPECT_TRUE(distribution.distributionData.empty());
}

class DbCommunicationTest : public ::testing::Test {
  public:
    static void SetUpTestSuite() {
        const ParamsOption &option = ParamsParser::Instance().GetOption();
        ServerLog::Initialize(option.logPath, option.logSize, option.logLevel, to_string(option.wsPort));
        std::string dataDir = TestSuit::GetTestDataFile("full_db");
        std::string dbFilePath = FileUtil::SplicePath(dataDir, "cluster_analysis.db");
        // FIX: 防止其他测试夹具完成后没有清理缓存导致这里的测试失败，这里手动清理一次
        DataBaseManager::Instance().Clear();
        DataBaseManager::Instance().SetDataType(DataType::DB, dbFilePath);
        DataBaseManager::Instance().SetFileType(FileType::MS_PROF, dbFilePath);
        std::string clusterDbPath = FileUtil::SplicePath(dataDir, "cluster_analysis.db");
        Dic::Module::FullDb::DataBaseManager::Instance().CreateClusterConnectionPool(
            COMPARE, clusterDbPath, Dic::Module::Timeline::DataType::DB);
        auto clusterDatabase = Dic::Module::FullDb::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    }
    static void TearDownTestSuite() {}
};

TEST_F(DbCommunicationTest, QueryIterationsData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<Dic::Protocol::IterationsOrRanksObject> responseBody;
    database->QueryIterations(responseBody);
    int expectSize = 2;
    EXPECT_EQ(responseBody.size(), expectSize);
    EXPECT_EQ(responseBody[0].iterationOrRankId, "1");
}

TEST_F(DbCommunicationTest, QueryOperatorNameData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::OperatorNamesParams requestParams;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.rankList = {};
    std::vector<Dic::Protocol::OperatorNamesObject> responseBody;
    database->QueryOperatorNames(requestParams, responseBody);
    int expectSize = 4;
    EXPECT_EQ(responseBody.size(), expectSize);
    EXPECT_EQ(responseBody[0].operatorName, "hcom_allGather__018_3_1");
    EXPECT_EQ(responseBody[1].operatorName, "hcom_allReduce__018_0_1");
}

TEST_F(DbCommunicationTest, QueryRanksData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<Dic::Protocol::IterationsOrRanksObject> responseBody;
    database->QueryRanksHandler(responseBody);
    int expectSize = 8;
    EXPECT_EQ(responseBody.size(), expectSize);
    EXPECT_EQ(responseBody[0].iterationOrRankId, "0");
    EXPECT_EQ(responseBody[1].iterationOrRankId, "1");
}

TEST_F(DbCommunicationTest, QueryDurationData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::DurationListParams requestParams;
    std::vector<Dic::Module::DurationDo> durationDoList;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.operatorName = "hcom_allReduce__018_0_1";
    database->QueryDurationList(requestParams, durationDoList);
    int expectSize = 8;
    EXPECT_EQ(durationDoList.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryDurationDataWithRank) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::DurationListParams requestParams;
    std::vector<Dic::Module::DurationDo> durationDoList;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.operatorName = "hcom_allReduce__018_0_1";
    requestParams.rankList = {"0"};
    database->QueryDurationList(requestParams, durationDoList);
    int expectSize = 1;
    EXPECT_EQ(durationDoList.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryBandwidthDistributionData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::DistributionDataParam requestParams;
    Dic::Protocol::DistributionResBody responseBody;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.operatorName = "hcom_allGather__018_3_1";
    requestParams.transportType = "HCCS";
    requestParams.rankId = "1";
    database->QueryDistributionData(requestParams, responseBody);
    std::string expectResult = "{\"0.0001\":[7,0.0100401953125]}";
    EXPECT_EQ(responseBody.distributionData, expectResult);
}

TEST_F(DbCommunicationTest, QueryBandwidthData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::BandwidthDataParam requestParams;
    Dic::Protocol::BandwidthDataResBody responseBody;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.operatorName = "hcom_allGather__018_3_1";
    requestParams.rankId = "1";
    database->QueryBandwidthData(requestParams, responseBody);
    int expectSize = 2;
    EXPECT_EQ(responseBody.items.size(), expectSize);
    EXPECT_EQ(responseBody.items[0].transportType, "HCCS");
}

TEST_F(DbCommunicationTest, QueryIterationAndCommunicationGroupDBSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::CommunicationKernelParams requestParams;
    requestParams.name = "hcom_broadcast__293_0_1";
    requestParams.rankId = "0";
    Dic::Protocol::CommunicationKernelBody responseBody;
    database->QueryIterationAndCommunicationGroup(requestParams, responseBody);
    EXPECT_EQ(responseBody.step, "1");
    EXPECT_EQ(responseBody.group, "(0,1,2,3,4,5,6,7)");
}

TEST_F(DbCommunicationTest, QueryBandwidthDataWithErrorParamReturnExpectSize0) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::BandwidthDataParam requestParams;
    Dic::Protocol::BandwidthDataResBody responseBody;
    requestParams.iterationId = "2";
    requestParams.groupIdHash = "test";
    requestParams.operatorName = "Total Op Info";
    requestParams.rankId = "1";
    database->QueryBandwidthData(requestParams, responseBody);
    const int expectSize = 0;
    EXPECT_EQ(responseBody.items.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryCommunicationDetailByRankIdAndOpName) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Module::CommunicationDetailDo detail;

    ASSERT_TRUE(database->QueryCommunicationDetail("0", "hcom_broadcast__293_1_1", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 0.016620328125);
    EXPECT_DOUBLE_EQ(detail.waitTime, 0.0083001640625);
    // The source DB has two HCCS package-size rows; the detail result keeps one row per transport type.
    ASSERT_EQ(detail.bandwidthInfo.size(), 2);
    auto hccs = std::find_if(detail.bandwidthInfo.begin(), detail.bandwidthInfo.end(),
        [](const auto &item) { return item.transportType == "HCCS"; });
    ASSERT_NE(hccs, detail.bandwidthInfo.end());
    EXPECT_DOUBLE_EQ(hccs->transitSize, 0.028575999999999997);
    EXPECT_DOUBLE_EQ(hccs->transitTime, 0.0088001796875);
    EXPECT_DOUBLE_EQ(hccs->bandwidth, 3.2472);

    ASSERT_FALSE(database->QueryCommunicationDetail("0", "hcom_missing", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 0);
    EXPECT_DOUBLE_EQ(detail.waitTime, 0);
    EXPECT_TRUE(detail.bandwidthInfo.empty());
}

TEST_F(DbCommunicationTest, QueryCommunicationDetailRejectsDuplicateRankIdAndOpName) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(database.AttachDb(":memory:"));
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE ClusterCommunicationTime (step TEXT, rank_id INTEGER, hccl_op_name TEXT, group_name TEXT, "
        "transit_time NUMERIC, wait_time NUMERIC);"
        "CREATE TABLE ClusterCommunicationBandwidth (step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
        "group_name TEXT, band_type TEXT, transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC);"
        "INSERT INTO ClusterCommunicationTime VALUES "
        "('step1', 0, 'hcom_unique', 'group', 3.5, 4.5), "
        "('step1', 0, 'hcom_duplicate', 'group', 5.5, 6.5), "
        "('step1', 0, 'hcom_duplicate', 'group', 7.5, 8.5);"));

    CommunicationDetailDo detail;
    ASSERT_TRUE(database.QueryCommunicationDetail("0", "hcom_unique", detail));
    EXPECT_TRUE(detail.bandwidthInfo.empty());

    ASSERT_FALSE(database.QueryCommunicationDetail("0", "hcom_duplicate", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 0);
    EXPECT_DOUBLE_EQ(detail.waitTime, 0);
    EXPECT_TRUE(detail.bandwidthInfo.empty());
}

TEST_F(DbCommunicationTest, QueryCommunicationDetailRejectsIncompleteRecordsAndPreservesRealZero) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(database.AttachDb(":memory:"));
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE ClusterCommunicationTime (step TEXT, rank_id INTEGER, hccl_op_name TEXT, group_name TEXT, "
        "transit_time NUMERIC, wait_time NUMERIC);"
        "CREATE TABLE ClusterCommunicationBandwidth (step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
        "group_name TEXT, band_type TEXT, transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC);"
        "INSERT INTO ClusterCommunicationTime VALUES "
        "('step1', 0, 'hcom_valid', 'group', 0, 0), "
        "(NULL, 0, 'hcom_null_step', 'group', 1, 1), "
        "('', 0, 'hcom_empty_step', 'group', 1, 1), "
        "('step1', 0, 'hcom_null_group', NULL, 1, 1), "
        "('step1', 0, 'hcom_empty_group', '', 1, 1), "
        "('step1', 0, 'hcom_null_transit', 'group', -1, 1), "
        "('step1', 0, 'hcom_null_wait', 'group', 1, -1), "
        "('step1', 0, 'hcom_mixed_candidates', 'group', 1, 1), "
        "(NULL, 0, 'hcom_mixed_candidates', 'group', 1, 1);"
        "INSERT INTO ClusterCommunicationBandwidth VALUES "
        "('step1', 0, 'hcom_valid', 'group', 'HCCS', 0, 0, 0), "
        "('step1', 0, 'hcom_valid', 'group', 'UB', 3, 4, 5), "
        "('step1', 0, 'hcom_valid', 'group', 'RDMA', -1, 0, 0), "
        "('step1', 0, 'hcom_valid', 'group', 'PCIE', 0, -1, 0), "
        "('step1', 0, 'hcom_valid', 'group', 'SDMA', 0, 0, -1), "
        "('step1', 0, 'hcom_valid', 'group', 'SIO', 1, 1, 1), "
        "('step1', 0, 'hcom_valid', 'group', 'SIO', 2, 1, 1);"));

    CommunicationDetailDo detail;
    ASSERT_TRUE(database.QueryCommunicationDetail("0", "hcom_valid", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 0);
    EXPECT_DOUBLE_EQ(detail.waitTime, 0);
    ASSERT_EQ(detail.bandwidthInfo.size(), 2);
    EXPECT_EQ(detail.bandwidthInfo[0].transportType, "HCCS");
    EXPECT_EQ(detail.bandwidthInfo[1].transportType, "UB");

    for (const auto &opName : {"hcom_null_step", "hcom_empty_step", "hcom_null_group", "hcom_empty_group",
             "hcom_null_transit", "hcom_null_wait", "hcom_mixed_candidates"}) {
        ASSERT_FALSE(database.QueryCommunicationDetail("0", opName, detail));
        EXPECT_TRUE(detail.bandwidthInfo.empty());
    }
}

TEST_F(DbCommunicationTest, QueryCommunicationDetailFromSingleRankAnalysisDb) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(database.AttachDb(":memory:"));
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE CommAnalyzerTime (hccl_op_name TEXT, group_name TEXT, transit_time NUMERIC, "
                         "wait_time NUMERIC, step TEXT);"
                         "CREATE TABLE CommAnalyzerBandwidth (hccl_op_name TEXT, group_name TEXT, transport_type TEXT, "
                         "transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC, step TEXT);"
                         "INSERT INTO CommAnalyzerTime VALUES "
                         "('hcom_valid', 'group', 0, 4.5, 'step1'), "
                         "('hcom_duplicate', 'group', 1, 2, 'step1'), "
                         "('hcom_duplicate', 'group', 3, 4, 'step1');"
                         "INSERT INTO CommAnalyzerBandwidth VALUES "
                         "('hcom_valid', 'group', 'HCCS', 5, 6, 7, 'step1'), "
                         "('hcom_valid', 'group', 'HCCS', 5, 6, 7, 'step1'), "
                         "('hcom_valid', 'group', 'SDMA', 8, 9, 10, 'step1'), "
                         "('hcom_valid', 'group', 'UB', 11, 12, 13, 'step1');"));

    CommunicationDetailDo detail;
    ASSERT_TRUE(database.QueryCommunicationDetail(
        "", "hcom_valid", detail, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL));
    EXPECT_DOUBLE_EQ(detail.transitTime, 0);
    EXPECT_DOUBLE_EQ(detail.waitTime, 4.5);
    ASSERT_EQ(detail.bandwidthInfo.size(), 3);
    EXPECT_EQ(detail.bandwidthInfo[0].transportType, "HCCS");
    EXPECT_EQ(detail.bandwidthInfo[1].transportType, "SDMA");
    EXPECT_EQ(detail.bandwidthInfo[2].transportType, "UB");

    ASSERT_FALSE(database.QueryCommunicationDetail(
        "", "hcom_duplicate", detail, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL));
    EXPECT_TRUE(detail.bandwidthInfo.empty());
}

TEST_F(DbCommunicationTest, QueryCommunicationDetailSelectsClusterOrSingleRankSchemaExplicitly) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(database.AttachDb(":memory:"));
    ASSERT_TRUE(database.ExecSql(
        "CREATE TABLE ClusterCommunicationTime (step TEXT, rank_id INTEGER, hccl_op_name TEXT, group_name TEXT, "
        "transit_time NUMERIC, wait_time NUMERIC);"
        "CREATE TABLE ClusterCommunicationBandwidth (step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
        "group_name TEXT, band_type TEXT, transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC);"
        "CREATE TABLE CommAnalyzerTime (hccl_op_name TEXT, group_name TEXT, transit_time NUMERIC, "
        "wait_time NUMERIC, step TEXT);"
        "CREATE TABLE CommAnalyzerBandwidth (hccl_op_name TEXT, group_name TEXT, transport_type TEXT, "
        "transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC, step TEXT);"
        "INSERT INTO ClusterCommunicationTime VALUES "
        "('step1', 0, 'hcom_shared', 'cluster_group', 3, 4), "
        "('step1', 0, 'hcom_cluster_only', 'cluster_group', 5, 6), "
        "('step1', '', 'hcom_cluster_empty_rank', 'cluster_group', 9, 10);"
        "INSERT INTO ClusterCommunicationBandwidth VALUES "
        "('step1', 0, 'hcom_shared', 'cluster_group', 'RDMA', 30, 31, 32), "
        "('step1', '', 'hcom_cluster_empty_rank', 'cluster_group', 'HCCS', 33, 34, 35);"
        "INSERT INTO CommAnalyzerTime VALUES "
        "('hcom_shared', 'local_group', 1, 2, 'step1'), "
        "('hcom_local_only', 'local_group', 7, 8, 'step1');"
        "INSERT INTO CommAnalyzerBandwidth VALUES "
        "('hcom_shared', 'local_group', 'HCCS', 10, 11, 12, 'step1');"));

    CommunicationDetailDo detail;
    ASSERT_TRUE(database.QueryCommunicationDetail(
        "ignored_rank", "hcom_shared", detail, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL));
    EXPECT_DOUBLE_EQ(detail.transitTime, 1);
    EXPECT_DOUBLE_EQ(detail.waitTime, 2);
    ASSERT_EQ(detail.bandwidthInfo.size(), 1);
    EXPECT_EQ(detail.bandwidthInfo[0].transportType, "HCCS");

    ASSERT_TRUE(database.QueryCommunicationDetail("0", "hcom_shared", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 3);
    EXPECT_DOUBLE_EQ(detail.waitTime, 4);
    ASSERT_EQ(detail.bandwidthInfo.size(), 1);
    EXPECT_EQ(detail.bandwidthInfo[0].transportType, "RDMA");

    ASSERT_TRUE(database.QueryCommunicationDetail("", "hcom_cluster_empty_rank", detail));
    EXPECT_DOUBLE_EQ(detail.transitTime, 9);
    EXPECT_DOUBLE_EQ(detail.waitTime, 10);

    EXPECT_FALSE(database.QueryCommunicationDetail(
        "ignored_rank", "hcom_cluster_only", detail, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL));
    EXPECT_FALSE(database.QueryCommunicationDetail("0", "hcom_local_only", detail));
}

TEST_F(DbCommunicationTest, QueryOperatorsCount) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::OperatorDetailsParam requestParams;
    Dic::Protocol::OperatorDetailsResBody responseBody;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "492248724195588293";
    requestParams.rankId = "1";
    database->QueryOperatorsCount(requestParams, responseBody);
    const int expectSize = 1320;
    EXPECT_EQ(responseBody.count, expectSize);
    requestParams.iterationId = "2";
    requestParams.groupIdHash = "test";
    requestParams.rankId = "0";
    database->QueryOperatorsCount(requestParams, responseBody);
    const int stageExpectSize = 0;
    EXPECT_EQ(responseBody.count, stageExpectSize);
}

TEST_F(DbCommunicationTest, GetCommunicationGroups) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<GroupInfoDo> groupList;
    database->GetGroups(groupList);
    int expectSize = 3;
    EXPECT_EQ(groupList.size(), expectSize);
    EXPECT_EQ(groupList[0].rankSet, "(0, 1, 2, 3, 4, 5, 6, 7)");
}

TEST_F(DbCommunicationTest, GetAllRankFromStepStatisticInfoSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<std::string> res = database->GetAllRankFromStepStatisticInfo();
    int expectSize = 8;
    EXPECT_EQ(res.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryMatrixData) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::MatrixBandwidthParam requestParams;
    std::vector<Dic::Module::MatrixInfoDo> matrixList;
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "7959537521297666018";
    requestParams.operatorName = "allgather-bottom1";
    database->QueryMatrixList(requestParams, matrixList);
    int expectSize = 64;
    EXPECT_EQ(matrixList.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryAllCommunicationOperatorsDetails) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::OperatorDetailsParam requestParams;
    Dic::Protocol::OperatorDetailsResBody responseBody;
    requestParams.iterationId = "step1";
    requestParams.groupIdHash = "492248724195588293";
    requestParams.rankId = "0";
    requestParams.currentPage = 1;
    requestParams.pageSize = 100; // pageSize = 100
    database->QueryAllOperators(requestParams, responseBody);
    int expectSize = 100;
    EXPECT_EQ(responseBody.allOperators.size(), expectSize);
    EXPECT_EQ(responseBody.allOperators[0].operatorName, "hcom_allReduce__293_647_1");
}

TEST_F(DbCommunicationTest, QueryBaseInfoSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::SummaryTopRankResBody responseBody;
    database->QueryBaseInfo(responseBody.baseInfo.compare);
    const unsigned int expectRankCount = 8;
    const unsigned int expectStepNum = 2;
    EXPECT_EQ(responseBody.baseInfo.compare.rankCount, expectRankCount);
    EXPECT_EQ(responseBody.baseInfo.compare.stepNum, expectStepNum);
}

TEST_F(DbCommunicationTest, QueryExtremumTimestampSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    uint64_t min = 0;
    uint64_t max = 0;
    bool res = database->QueryExtremumTimestamp(min, max);
    const uint64_t expectMin = 1718682999267391232;
    const uint64_t expectMax = 1718683020669117696;
    EXPECT_EQ(res, true);
    EXPECT_EQ(min, expectMin);
    EXPECT_EQ(max, expectMax);
}

TEST_F(DbCommunicationTest, UpdateCollectTimeInfoSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    SummaryBaseInfo baseInfo;
    baseInfo.collectStartTime = 1718682999267391232;
    baseInfo.collectDuration = 123.45;
    bool res = database->UpdateCollectTimeInfo(baseInfo);
    EXPECT_EQ(res, true);
    SummaryBaseInfo ans;
    database->QueryBaseInfo(ans);
    EXPECT_EQ(baseInfo.collectStartTime, ans.collectStartTime);
    EXPECT_EQ(baseInfo.collectDuration, ans.collectDuration);
}

TEST_F(DbCommunicationTest, QueryOperatorListSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::DurationListParams requestParams;
    requestParams.rankList.emplace_back("0");
    requestParams.operatorName = "hcom_broadcast__293_0_1";
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "492248724195588293";
    std::vector<Dic::Module::OperatorTimeDo> opLists;
    database->QueryOperatorList(requestParams, opLists);
    int expectSize = 1;
    EXPECT_EQ(opLists.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryMatrixSortOpNamesSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Protocol::OperatorNamesParams requestParams;
    requestParams.rankList.emplace_back("0");
    requestParams.iterationId = "1";
    requestParams.groupIdHash = "492248724195588293";
    std::vector<Protocol::OperatorNamesObject> responseBody;
    bool res = database->QueryMatrixSortOpNames(requestParams, responseBody);
    const int expectSize = 12;
    EXPECT_EQ(res, true);
    EXPECT_EQ(responseBody.size(), expectSize);
}

TEST_F(DbCommunicationTest, GetParallelConfigFromStepTraceSuccess) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    Dic::Module::ParallelStrategyConfig config;
    std::string level;
    bool res = database->GetParallelConfigFromStepTrace(config, level);
    const int exceptTpSize = 1;
    EXPECT_EQ(res, true);
    EXPECT_EQ(config.tpSize, exceptTpSize);
    EXPECT_EQ(level, "undefined");
}

TEST_F(DbCommunicationTest, QueryAllPerformanceDataByStepWhenSingleStep) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::string step = "1";
    std::unordered_map<uint32_t, Dic::Module::StepStatistic> data{};
    auto result = database->QueryAllPerformanceDataByStep(step, data);
    EXPECT_EQ(result, true);
    EXPECT_EQ(data.size(), 8); // 8
    EXPECT_EQ(data.at(0).prepareTime, 473.646); // 473.646 for result
    step = "3";
    data.clear();
    result = database->QueryAllPerformanceDataByStep(step, data);
    EXPECT_EQ(result, true);
    EXPECT_EQ(data.size(), 0);
}

TEST_F(DbCommunicationTest, QueryAllPerformanceDataByStepWhenAllStep) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::string step = "";
    std::unordered_map<uint32_t, Dic::Module::StepStatistic> data{};
    auto result = database->QueryAllPerformanceDataByStep(step, data);
    EXPECT_EQ(result, true);
    EXPECT_EQ(data.size(), 8); // 8
    EXPECT_EQ(data.at(0).prepareTime, 1075.410); // 1075.410 for result
    step = "All";
    data.clear();
    result = database->QueryAllPerformanceDataByStep(step, data);
    EXPECT_EQ(result, true);
    EXPECT_EQ(data.size(), 8); // 8
    EXPECT_EQ(data.at(0).prepareTime, 1075.410); // 1075.410 for result
}

TEST_F(DbCommunicationTest, GetCommTimeForRankDimByStepWhenAllStep) {
    auto database = DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::string step = "1";
    std::vector<Dic::Module::CommInfoUnderRank> result1 = database->GetCommTimeForRankDim(step);
    const int expectSize = 0;
    EXPECT_EQ(result1.size(), expectSize);
    step = "All";
    std::vector<Dic::Module::CommInfoUnderRank> result2 = database->GetCommTimeForRankDim(step);
    EXPECT_EQ(result2.size(), expectSize);
}

TEST_F(DbCommunicationTest, QueryParseClusterStatusSuccess) {
    auto database = Dic::Module::Timeline::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::string status = database->QueryParseClusterStatus();
    EXPECT_EQ(status, "UN_FINISH");

    database->UpdateClusterParseStatus("UNKNOWN");
    std::string status1 = database->QueryParseClusterStatus();
    EXPECT_EQ(status1, "UNKNOWN");
}

TEST_F(DbCommunicationTest, QueryPacketAnalyzerDataTest) {
    auto database = Dic::Module::Timeline::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<Dic::Module::PacketAnalyzerData> data;
    bool result = database->QueryPacketAnalyzerData(data);
    int expectSize = 20986;
    ASSERT_TRUE(result);
    ASSERT_EQ(data.size(), expectSize);
    EXPECT_EQ(data[0].type, "SDMA");
    EXPECT_EQ(data[1].type, "SDMA");
}

TEST_F(DbCommunicationTest, QueryBandwidthContentionAnalyzerDataTest) {
    auto database = Dic::Module::Timeline::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<Dic::Module::BandwidthContentionSDMAInfo> res;
    std::string rankId = "0";
    bool result = database->QueryBandwidthContentionAnalyzerData(res, rankId);
    ASSERT_TRUE(result);
    ASSERT_EQ(res.size(), 2452); // 2452
    EXPECT_EQ(res[0].name, "Total Op Info");
    EXPECT_EQ(res[1].name, "Total Op Info");
    rankId = "1";
    res.clear();
    result = database->QueryBandwidthContentionAnalyzerData(res, rankId);
    ASSERT_TRUE(result);
    ASSERT_EQ(res.size(), 2650); // 2650
    EXPECT_EQ(res[0].name, "Total Op Info");
    EXPECT_EQ(res[1].name, "Total Op Info");
}
TEST_F(DbCommunicationTest, PacketAnalyzerTest) {
    PacketAnalyzer analyzer;
    analyzer.QueryAdvisorData("compare");
    analyzer.ComputeStatistics();
    CommunicationAdvisorInfo info;
    analyzer.GenerateAdvisor(info, "compare");
    EXPECT_EQ(info.name, "Packet Analysis");
    EXPECT_EQ(info.statistics.size(), 6); // expect size 6
    analyzer.AssembleAdvisor(info);
    EXPECT_EQ(info.name, "Packet Analysis");
    EXPECT_EQ(info.statistics.size(), 6); // expect size 6
}

TEST_F(DbCommunicationTest, ByteAlignmentAnalyzerTest) {
    ByteAlignmentAnalyzer analyzer;
    analyzer.QueryAdvisorData("compare");
    analyzer.ComputeStatistics();
    CommunicationAdvisorInfo info;
    analyzer.AssembleAdvisor(info);
    EXPECT_EQ(info.name, "Byte Alignment Analysis");
    EXPECT_EQ(info.statistics.size(), 2); // expect size 2
    analyzer.GenerateAdvisor(info, "compare");
    EXPECT_EQ(info.name, "Byte Alignment Analysis");
    EXPECT_EQ(info.statistics.size(), 2); // expect size 2
}

TEST_F(DbCommunicationTest, QueryRetransmissionAnalyzerClassificationData) {
    auto database = Dic::Module::Timeline::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::vector<Dic::Module::RetransmissionClassificationInfo> data;
    bool result = database->QueryRetransmissionAnalyzerData(data);
    int expectSize = 0;
    ASSERT_TRUE(result);
    ASSERT_EQ(data.size(), expectSize);
}

TEST_F(DbCommunicationTest, GetOpStatByStepIdSuccess) {
    auto database = Dic::Module::Timeline::DataBaseManager::Instance().GetClusterDatabase(COMPARE);
    std::string stepId = "1";
    database->ClearCache();
    std::vector<Dic::Module::OpTypeStatistics> res = database->GetOpStatByStepId(stepId);
    const int expectSize = 4;
    ASSERT_EQ(res.size(), expectSize);
    ASSERT_EQ(res[0].opType, "hcomallGather");
    ASSERT_EQ(res[1].opType, "hcomallReduce");
}

TEST(DbCommunicationPartialDataTest, MissingMetricsDoNotParticipateInDerivedRatios) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    ASSERT_TRUE(database.ExecSql(
        "ALTER TABLE ClusterCommunicationTime DROP COLUMN synchronization_time_ratio;"
        "ALTER TABLE ClusterCommunicationTime DROP COLUMN wait_time_ratio;"
        "UPDATE ClusterCommunicationTime SET transit_time = 3, synchronization_time = -1, wait_time = 0 "
        "WHERE rank_id = 0;"));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.operatorName = "hcom_test";
    params.rankList = {"0"};
    std::vector<Dic::Module::DurationDo> result;

    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].startTime, -1);
    EXPECT_DOUBLE_EQ(result[0].synchronizationTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result[0].waitTimeRatio, 0);

    ASSERT_TRUE(database.ExecSql("UPDATE ClusterCommunicationTime SET transit_time = -1 WHERE rank_id = 0;"));
    params.iterationId.clear();
    result.clear();
    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].synchronizationTimeRatio, -1);
    EXPECT_DOUBLE_EQ(result[0].waitTimeRatio, -1);
}

TEST(DbCommunicationPartialDataTest, InvalidBandwidthIsNotReplacedByAnotherTransportZero) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    ASSERT_TRUE(
        database.ExecSql("CREATE TABLE ClusterCommunicationBandwidth (step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
                         "group_name TEXT, band_type TEXT, bandwidth REAL, transit_time REAL);"
                         "INSERT INTO ClusterCommunicationBandwidth VALUES "
                         "('step', 0, 'hcom_test', 'group', 'SDMA', -1, -1),"
                         "('step', 0, 'hcom_test', 'group', 'RDMA', 0, 0);"));
    Dic::Protocol::DurationListParams params;
    params.groupIdHash = "group";
    params.operatorName = "hcom_test";
    params.rankList = {"0"};
    std::vector<Dic::Module::DurationDo> result;

    ASSERT_TRUE(database.QueryDurationList(params, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].sdmaBw, -1);
    EXPECT_DOUBLE_EQ(result[0].sdmaTime, -1);
    EXPECT_DOUBLE_EQ(result[0].rdmaBw, 0);
    EXPECT_DOUBLE_EQ(result[0].rdmaTime, 0);
}

TEST(DbCommunicationPartialDataTest, RatiosAreDerivedFromTimesEvenWhenStoredRatiosAreZero) {
    std::recursive_mutex sqlMutex;
    DbClusterDataBase database(sqlMutex);
    ASSERT_TRUE(CreatePartialCommunicationData(database));
    for (const double transitTime : {0.0, 3.0}) {
        ASSERT_TRUE(database.ExecSql("UPDATE ClusterCommunicationTime SET synchronization_time = 1, wait_time = 2, "
                                     "transit_time = " +
            std::to_string(transitTime) + ", synchronization_time_ratio = 0, wait_time_ratio = 0 WHERE rank_id = 1;"));
        const double expectedSynchronizationRatio = transitTime == 0 ? 1 : 0.25;
        const double expectedWaitRatio = transitTime == 0 ? 1 : 0.4;
        Dic::Protocol::OperatorDetailsParam operatorParams;
        operatorParams.iterationId = "step";
        operatorParams.groupIdHash = "group";
        operatorParams.rankId = "1";
        operatorParams.currentPage = 1;
        operatorParams.pageSize = 10;
        Dic::Protocol::OperatorDetailsResBody operators;
        ASSERT_TRUE(database.QueryAllOperators(operatorParams, operators));
        ASSERT_EQ(operators.allOperators.size(), 1);
        EXPECT_DOUBLE_EQ(operators.allOperators[0].synchronizationTimeRatio, expectedSynchronizationRatio);
        EXPECT_DOUBLE_EQ(operators.allOperators[0].waitTimeRatio, expectedWaitRatio);

        Dic::Protocol::DurationListParams durationParams;
        durationParams.groupIdHash = "group";
        durationParams.operatorName = "hcom_test";
        durationParams.rankList = {"1"};
        std::vector<Dic::Module::DurationDo> durations;
        ASSERT_TRUE(database.QueryDurationList(durationParams, durations));
        ASSERT_EQ(durations.size(), 1);
        EXPECT_DOUBLE_EQ(durations[0].synchronizationTimeRatio, expectedSynchronizationRatio);
        EXPECT_DOUBLE_EQ(durations[0].waitTimeRatio, expectedWaitRatio);
    }
}

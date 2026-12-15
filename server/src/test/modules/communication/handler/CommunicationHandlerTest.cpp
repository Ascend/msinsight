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

#include <gtest/gtest.h>
#include <chrono>
#include <filesystem>
#include "CommunicationProtocolRequest.h"
#include "CommunicationProtocolResponse.h"
#include "DataBaseManager.h"
#include "../../timeline/handler/HandlerTest.cpp"
#include "CommunicationOperatorListsHandler.h"
#include "BandwidthHandler.h"
#include "CommunicationOperatorDetailsHandler.h"
#include "DistributionHandler.h"
#include "GroupHandler.h"
#include "IterationsHandler.h"
#include "MatrixListHandler.h"
#include "MatrixSortOpNamesHandler.h"
#include "OperatorNamesHandler.h"
#include "DurationListHandler.h"
#include "CommunicationAdvisorHandler.h"
#include "CommunicationSlowRankAnalysisHandler.h"
#include "CommunicationErrorManage.h"

using namespace Dic::Module;
using namespace Dic::Module::Communication;

TEST_F(HandlerTest, QueryCommunicationOperatorListsWithParamError) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.iterationId = ";";
    request->params.operatorName = "opName";
    request->params.stage = "1";
    CommunicationOperatorListsHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, QueryCommunicationOperatorListsWithExeSqlFail) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.iterationId = "1";
    request->params.operatorName = "opName";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    CommunicationOperatorListsHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, true);
}

TEST_F(HandlerTest, QueryCommunicationOperatorListsRejectsOversizedPage) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.iterationId = "1";
    request->params.operatorName = "opName";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    request->params.currentPage = 1;
    request->params.pageSize = Dic::MAX_PAGESIZE + 1;
    CommunicationOperatorListsHandler handler;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
}

TEST_F(HandlerTest, QueryBandwidthHandlerParamError) {
    auto request = std::make_unique<BandwidthDataRequest>();
    request->params.iterationId = ";";
    request->params.operatorName = "opName";
    request->params.stage = "1";
    BandwidthHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, QueryBandwidthHandlerWithExeSqlFail) {
    auto request = std::make_unique<BandwidthDataRequest>();
    request->params.iterationId = "1";
    request->params.operatorName = "opName";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    request->params.rankId = "0";
    BandwidthHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, CommunicationOperatorDetailsParamError) {
    auto request = std::make_unique<OperatorDetailsRequest>();
    request->params.iterationId = ";";
    request->params.orderBy = "orderBy";
    request->params.order = "order";
    request->params.stage = "1";
    CommunicationOperatorDetailsHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, CommunicationOperatorDetailsWithExeSqlFail) {
    auto request = std::make_unique<OperatorDetailsRequest>();
    request->params.iterationId = "1";
    request->params.orderBy = "orderBy";
    request->params.order = "order";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    request->params.pageSize = 1; // pageSize set to 1
    request->params.currentPage = 1; // curPage set to 1
    CommunicationOperatorDetailsHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, DistributionHandlerParamError) {
    auto request = std::make_unique<DistributionDataRequest>();
    request->params.iterationId = ";";
    request->params.operatorName = "name";
    request->params.transportType = "type";
    request->params.stage = "1";
    DistributionHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, DistributionHandlerWithExeSqlFail) {
    auto request = std::make_unique<DistributionDataRequest>();
    request->params.iterationId = "1";
    request->params.operatorName = "name";
    request->params.transportType = "type";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    request->params.rankId = "0";
    DistributionHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, GroupHandlerParamError) {
    auto request = std::make_unique<MatrixGroupRequest>();
    request->params.iterationId = ";";
    GroupHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, GroupHandlerWithExeSqlFail) {
    auto request = std::make_unique<MatrixGroupRequest>();
    request->params.iterationId = "1";
    request->params.clusterPath = "test";
    GroupHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, true);
}

TEST_F(HandlerTest, IterationsHandlerWithExeSqlFail) {
    auto request = std::make_unique<IterationsRequest>();
    request->params.clusterPath = "test";
    IterationsHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, true);
}

TEST_F(HandlerTest, MatrixListHandlerParamError) {
    auto request = std::make_unique<MatrixBandwidthRequest>();
    request->params.iterationId = ";";
    request->params.operatorName = "name";
    request->params.stage = "1";
    MatrixListHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, MatrixListHandlerWithExeSqlFail) {
    auto request = std::make_unique<MatrixBandwidthRequest>();
    request->params.iterationId = "1";
    request->params.operatorName = "name";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    MatrixListHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, true);
}

TEST_F(HandlerTest, MatrixSortOpNamesHandlerWithExeSqlFail) {
    auto request = std::make_unique<MatrixSortOpNamesRequest>();
    request->params.clusterPath = "test";
    request->params.stage = "0";
    request->params.iterationId = "0";
    MatrixSortOpNamesHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, OperatorNamesHandlerParamError) {
    auto request = std::make_unique<OperatorNamesRequest>();
    request->params.iterationId = ";";
    request->params.stage = "1";
    OperatorNamesHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, OperatorNamesHandlerWithExeSqlFail) {
    auto request = std::make_unique<OperatorNamesRequest>();
    request->params.iterationId = "1";
    request->params.stage = "1";
    request->params.clusterPath = "test";
    OperatorNamesHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, AdvisorHandlerNormalTest) {
    std::unique_ptr<CommunicationAdvisorRequest> request = std::make_unique<CommunicationAdvisorRequest>();
    request->params.clusterPath = "COMPARE";
    CommunicationAdvisorHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_TRUE(result);
}

TEST_F(HandlerTest, DurationListHandlerExecSqlFailed) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.clusterPath = "test";
    request->params.iterationId = "0";
    request->params.operatorName = "op detail";
    request->params.stage = "0";
    DurationListHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_TRUE(result);
}

TEST_F(HandlerTest, DurationListHandlerRejectsOversizedPage) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.clusterPath = "test";
    request->params.iterationId = "0";
    request->params.operatorName = "op detail";
    request->params.stage = "0";
    request->params.currentPage = 1;
    request->params.pageSize = Dic::MAX_PAGESIZE + 1;
    DurationListHandler handler;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
}

TEST_F(HandlerTest, CommunicationSlowRankAnalysisHandlerExecSqlFailed) {
    auto request = std::make_unique<DurationListRequest>();
    request->params.clusterPath = "test";
    request->params.iterationId = "0";
    request->params.operatorName = "xxx";
    request->params.stage = "0";
    CommunicationSlowRankAnalysisHandler handler;
    bool result = handler.HandleRequest(std::move(request));
    EXPECT_EQ(result, false);
}

TEST_F(HandlerTest, AllMatrixFailureIsReportedInsteadOfPartialSuccess) {
    ResponseCapture capture;
    auto request = std::make_unique<MatrixBandwidthRequest>();
    request->params.stage = "ALL";
    request->params.operatorName = "Total Op Info";
    request->params.iterationId = "2";
    request->params.clusterPath = "missing-all-matrix-cluster";
    request->params.aggregateAll = true;
    MatrixListHandler handler;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
    ASSERT_EQ(capture.session->responses.size(), 1);
    EXPECT_FALSE(capture.session->responses[0]->result);
    ASSERT_TRUE(capture.session->responses[0]->error.has_value());
    EXPECT_EQ(capture.session->responses[0]->error->code,
        static_cast<int>(Dic::Module::Communication::ErrorCode::QUERY_ALL_MATRIX_FAILED));
}

TEST_F(HandlerTest, AllMatrixRejectsASingleOperatorRequest) {
    ResponseCapture capture;
    auto request = std::make_unique<MatrixBandwidthRequest>();
    request->params.stage = "ALL";
    request->params.operatorName = "allReduce";
    request->params.iterationId = "2";
    request->params.clusterPath = "cluster";
    request->params.aggregateAll = true;
    MatrixListHandler handler;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
    ASSERT_EQ(capture.session->responses.size(), 1);
    ASSERT_TRUE(capture.session->responses[0]->error.has_value());
    EXPECT_EQ(capture.session->responses[0]->error->code, 1101);
}

TEST_F(HandlerTest, AllMatrixEmptyStepReturnsARealSuccessfulResponse) {
    ResponseCapture capture;
    const auto path = std::filesystem::temp_directory_path() /
        ("issue28-handler-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + ".db");
    auto &manager = Dic::Module::Timeline::DataBaseManager::Instance();
    struct Cleanup {
        std::string path;
        ~Cleanup() {
            Dic::Module::Timeline::DataBaseManager::Instance().EraseClusterDb(path);
            std::filesystem::remove(path);
        }
    } cleanup{path.string()};
    manager.CreateClusterConnectionPool(path.string(), path.string(), Dic::Module::Timeline::DataType::DB);
    {
        auto db = manager.GetClusterDatabase(path.string());
        ASSERT_NE(db, nullptr);
        ASSERT_TRUE(db->ExecSql(
            "CREATE TABLE ClusterCommunicationMatrix (group_name TEXT,src_rank INTEGER,"
            "dst_rank INTEGER,transport_type TEXT,transit_size REAL,transit_time REAL,step TEXT,hccl_op_name TEXT)"));
    }
    auto request = std::make_unique<MatrixBandwidthRequest>();
    request->params.stage = "ALL";
    request->params.operatorName = "Total Op Info";
    request->params.iterationId = "2";
    request->params.clusterPath = path.string();
    request->params.aggregateAll = true;
    MatrixListHandler handler;
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    ASSERT_EQ(capture.session->responses.size(), 1);
    EXPECT_TRUE(capture.session->responses[0]->result);
    const auto &response = dynamic_cast<MatrixListResponse &>(*capture.session->responses[0]);
    EXPECT_TRUE(response.body.matrixList.empty());
}

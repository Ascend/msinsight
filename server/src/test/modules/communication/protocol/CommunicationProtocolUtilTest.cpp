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

#include <cmath>
#include <limits>
#include <gtest/gtest.h>
#include <GlobalDefs.h>
#include "ProtocolDefs.h"
#include "CommunicationProtocol.h"
#include "CommunicationProtocolRequest.h"
#include "CommunicationProtocolResponse.h"

using namespace Dic::Protocol;
const uint64_t NUMBER_HUNDRED = 100;
const uint64_t NUMBER_THOUSAND = 100;
class CommunicationProtocolUtilTest : public ::testing::Test {
  protected:
    void SetUp() override { protocol.Register(); }

    void TearDown() override { protocol.UnRegister(); }

    void CheckResponseBaseStruct(const std::optional<Dic::document_t> &jsonOptional) {
        ASSERT_TRUE(jsonOptional.has_value());
        ASSERT_TRUE(jsonOptional.value().HasMember("body"));
    }

    Dic::Protocol::CommunicationProtocol protocol;
};

TEST_F(CommunicationProtocolUtilTest, ToCommunicationAdvisorRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/advisor", "params": {}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/advisor");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToAdvisorRequestLackIdTestReturnNull) {
    std::string reqJson = R"({"moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/advisor", "params": {}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of communication advisor request.");
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorDetailsRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/operatorDetails", "params": {"iterationId": 1, "rankId": "0", "orderBy": "time",
        "order": "desc", "stage": "forward", "pageSize": 10, "currentPage": 1, "queryType": "all",
        "pgName": "test", "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/operatorDetails");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorDetailsRequestLackIdTestReturnNull) {
    std::string reqJson = R"({"moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/operatorDetails", "params": {"iterationId": 1}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of operator details.");
}

TEST_F(CommunicationProtocolUtilTest, ToBandwidthDataRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/bandwidth", "params": {"iterationId": 1, "rankId": "0", "operatorName": "AllReduce",
        "stage": "forward", "pgName": "test", "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/bandwidth");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToBandwidthDataRequestLackModuleNameTestReturnNull) {
    std::string reqJson = R"({"id": 1, "type": "request", "resultCallbackId": 0,
        "command": "communication/bandwidth", "params": {"iterationId": 1}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of bandwidth data request.");
}

TEST_F(CommunicationProtocolUtilTest, ToDistributionRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/distribution", "params": {"iterationId": 1, "rankId": "0",
        "operatorName": "AllReduce", "transportType": "SDMA", "stage": "forward",
        "pgName": "test", "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/distribution");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToDistributionRequestLackIdTestReturnNull) {
    std::string reqJson = R"({"moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/distribution", "params": {"iterationId": 1}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of distribution request.");
}

TEST_F(CommunicationProtocolUtilTest, ToIterationsRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/iterations", "params": {"isCompare": true, "clusterPath": "/data"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/duration/iterations");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToIterationsRequestLackParamsTestReturnNull) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/iterations"})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of iterations request.");
}

TEST_F(CommunicationProtocolUtilTest, ToDurationRequestNormalTestWithoutTargetOperator) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/list", "params": {"iterationId": 1, "operatorName": "AllReduce",
        "stage": "forward", "pgName": "test", "isCompare": true, "baselineIterationId": 2,
        "rankList": ["0", "1"], "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/duration/list");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToDurationRequestNormalTestWithTargetOperator) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/list", "params": {"iterationId": 1, "operatorName": "AllReduce",
        "stage": "forward", "pgName": "test", "isCompare": true, "baselineIterationId": 2, "targetOperatorName": "Op",
        "rankList": ["0", "1"], "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/duration/list");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorListsRequestWithPagination) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/operatorLists", "params": {"iterationId": "1", "operatorName": "AllReduce",
        "stage": "forward", "pgName": "test", "isCompare": false, "baselineIterationId": "",
        "clusterPath": "/data", "groupIdHash": "hash123", "baselineGroupIdHash": "",
        "currentPage": 2, "pageSize": 256}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    ASSERT_NE(result, nullptr);
    auto &request = dynamic_cast<DurationListRequest &>(*result);
    EXPECT_EQ(request.params.currentPage, 2);
    EXPECT_EQ(request.params.pageSize, 256);
    EXPECT_EQ(request.params.orderBy, "rank");
    EXPECT_EQ(request.params.order, "ascend");

    auto &params = json["params"];
    params.AddMember("orderBy", "duration", json.GetAllocator());
    result = protocol.FromJson(json, err);
    ASSERT_NE(result, nullptr);
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*result).params.orderBy, "duration");
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*result).params.order, "ascend");

    params.RemoveMember("orderBy");
    params.AddMember("order", "descend", json.GetAllocator());
    result = protocol.FromJson(json, err);
    ASSERT_NE(result, nullptr);
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*result).params.orderBy, "rank");
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*result).params.order, "descend");

    params["order"].SetNull();
    result = protocol.FromJson(json, err);
    ASSERT_NE(result, nullptr);
    EXPECT_FALSE(dynamic_cast<DurationListRequest &>(*result).params.CheckOperatorListSort());
}

TEST_F(CommunicationProtocolUtilTest, SlowRankOperatorLimitDefaultsToThreeAndAllowsUpToTwenty) {
    Dic::document_t json;
    json.Parse(R"({"id":1,"type":"request","moduleName":"communication",
        "command":"communication/duration/slow-rank/list","params":{}})");
    std::string error;
    auto request = protocol.FromJson(json, error);
    ASSERT_NE(request, nullptr);
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*request).params.slowRankOpLimit, 3U);

    json["params"].AddMember("slowRankOpLimit", 20, json.GetAllocator());
    request = protocol.FromJson(json, error);
    ASSERT_NE(request, nullptr);
    EXPECT_EQ(dynamic_cast<DurationListRequest &>(*request).params.slowRankOpLimit, 20U);
    for (int invalid : {-1, 0, 21}) {
        json["params"]["slowRankOpLimit"].SetInt(invalid);
        EXPECT_EQ(protocol.FromJson(json, error), nullptr);
    }
}

TEST_F(CommunicationProtocolUtilTest, ToDurationRequestLackIdTestReturnNull) {
    std::string reqJson = R"({"moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/list", "params": {"iterationId": 1}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of duration request.");
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorNamesRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/operatorNames", "params": {"iterationId": 1, "stage": "forward",
        "pgName": "test", "rankList": ["0", "1"], "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/duration/operatorNames");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorNamesRequestLackParamsTestReturnNull) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/duration/operatorNames"})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of operator names request.");
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixOpNamesRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/matrix/sortOpNames", "params": {"iterationId": 1, "stage": "forward",
        "pgName": "test", "rankList": ["0", "1"], "clusterPath": "/data", "groupIdHash": "hash123"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/matrix/sortOpNames");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixOpNamesRequestLackIdTestReturnNull) {
    std::string reqJson = R"({"moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/matrix/sortOpNames", "params": {"iterationId": 1}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of matrix op names request.");
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixGroupRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/matrix/group",
        "params": {"iterationId": 1, "isCompare": true, "baselineIterationId": 2, "clusterPath": "/data"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/matrix/group");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixGroupRequestLackParamsTestReturnNull) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/matrix/group"})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_EQ(result, nullptr);
    EXPECT_EQ(err, "Failed to set request base info of matrix group request.");
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixListRequestNormalTest) {
    std::string reqJson = R"({"id": 1, "moduleName": "communication", "type": "request", "resultCallbackId": 0,
        "command": "communication/matrix/bandwidthInfo", "params": {"iterationId": 1, "operatorName": "AllReduce",
        "stage": "forward", "isCompare": true, "baselineIterationId": 2, "pgName": "test", "clusterPath": "/data",
        "groupIdHash": "hash123", "baselineGroupIdHash": "hash456"}})";
    Dic::document_t json;
    json.Parse(reqJson.c_str());
    std::string err;
    auto result = protocol.FromJson(json, err);
    EXPECT_NE(result, nullptr);
    EXPECT_EQ(result->id, 1);
    EXPECT_EQ(result->command, "communication/matrix/bandwidthInfo");
    EXPECT_EQ(result->type, ProtocolMessage::Type::REQUEST);
    EXPECT_EQ(result->moduleName, MODULE_COMMUNICATION);
}

TEST_F(CommunicationProtocolUtilTest, ToDurationListResponseKeepsLegacyShape) {
    Dic::Protocol::DurationResponse response;
    response.body.durationList.emplace_back();
    std::string err;

    auto jsonOptional = protocol.ToJson(response, err);

    ASSERT_TRUE(jsonOptional.has_value());
    EXPECT_TRUE(jsonOptional.value()["body"].HasMember("items"));
    EXPECT_TRUE(jsonOptional.value()["body"].HasMember("advice"));
    EXPECT_FALSE(jsonOptional.value()["body"].HasMember("total"));
}

TEST_F(CommunicationProtocolUtilTest, MissingDurationMetricsKeepRawSentinelAndSerializeInvalidDifferencesAsNull) {
    Dic::Protocol::DurationResponse response;
    response.body.durationList.emplace_back();
    auto &data = response.body.durationList.back().durationData;
    data.compare.elapseTime = 12;
    data.baseline.elapseTime = 2;
    data.compare.transitTime = -1;
    data.baseline.transitTime = 3;
    data.diff = data.compare - data.baseline;
    std::string err;

    auto json = protocol.ToJson(response, err);

    ASSERT_TRUE(json.has_value());
    const auto &item = (*json)["body"]["items"][0]["compareData"];
    EXPECT_DOUBLE_EQ(item["compare"]["transitTime"].GetDouble(), -1);
    EXPECT_TRUE(item["diff"]["transitTime"].IsNull());
    EXPECT_DOUBLE_EQ(item["compare"]["waitTime"].GetDouble(), 0);
    EXPECT_DOUBLE_EQ(item["diff"]["elapseTime"].GetDouble(), 10);
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
    EXPECT_TRUE(json->Accept(writer));
}

TEST_F(CommunicationProtocolUtilTest, MissingOperatorMetricsSerializeAsMinusOne) {
    Dic::Protocol::OperatorDetailsResponse response;
    Dic::Protocol::OperatorItem item{};
    item.elapseTime = 4.9305;
    item.transitTime = -1;
    item.sdmaBw = -1;
    response.body.allOperators.push_back(item);
    std::string err;

    auto json = protocol.ToJson(response, err);

    ASSERT_TRUE(json.has_value());
    const auto &result = (*json)["body"]["allOperators"][0];
    EXPECT_DOUBLE_EQ(result["elapseTime"].GetDouble(), 4.9305);
    EXPECT_DOUBLE_EQ(result["transitTime"].GetDouble(), -1);
    EXPECT_DOUBLE_EQ(result["sdmaBw"].GetDouble(), -1);
    EXPECT_DOUBLE_EQ(result["waitTime"].GetDouble(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToPaginatedDurationListResponseIncludesTotal) {
    Dic::Protocol::DurationResponse response;
    response.body.paginated = true;
    response.body.total = 10;
    std::string err;

    auto jsonOptional = protocol.ToJson(response, err);

    ASSERT_TRUE(jsonOptional.has_value());
    EXPECT_EQ(jsonOptional.value()["body"]["total"].GetUint64(), 10);
}

TEST_F(CommunicationProtocolUtilTest, MaximumDurationListPageStaysBelowProxyMessageLimit) {
    Dic::Protocol::DurationResponse response;
    response.body.paginated = true;
    response.body.total = Dic::MAX_PAGESIZE;
    const std::string wideRank(500, 'r');
    const std::string widePath(500, 'p');
    const double wideValue = std::numeric_limits<double>::max();
    DurationData durationData{wideValue, wideValue, wideValue, wideValue, wideValue, wideValue, wideValue, wideValue,
        wideValue, wideValue, wideValue, wideValue};
    for (int rank = 0; rank < Dic::MAX_PAGESIZE; ++rank) {
        Duration duration;
        duration.rankId = wideRank + std::to_string(rank);
        duration.dbPath = widePath;
        duration.durationData.compare = durationData;
        duration.durationData.baseline = durationData;
        duration.durationData.diff = durationData;
        response.body.durationList.push_back(std::move(duration));
    }
    response.body.bwStatistics.push_back({"SDMA", wideValue, wideValue, wideValue, wideValue, wideValue});
    response.body.bwStatistics.push_back({"RDMA", wideValue, wideValue, wideValue, wideValue, wideValue});
    std::string err;

    auto jsonOptional = protocol.ToJson(response, err);

    ASSERT_TRUE(jsonOptional.has_value());
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
    jsonOptional->Accept(writer);
    constexpr size_t PROXY_MESSAGE_LIMIT = 10 * 1024 * 1024;
    EXPECT_LT(buffer.GetSize(), PROXY_MESSAGE_LIMIT);
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorListResponseTest) {
    const std::string KEY_MIN_TIME = "minTime";
    const std::string KEY_MAX_TIME = "maxTime";
    Dic::Protocol::OperatorListsResponse response;
    std::string err;
    OperatorListsResponseBody body;
    response.body.rankLists.emplace_back("1");
    response.body.dbPathList.emplace_back("test");
    response.body.minTime = NUMBER_HUNDRED;
    response.body.maxTime = NUMBER_THOUSAND;
    OperatorTimeItem op = {"op1", 100, 900};
    CompareData<std::vector<OperatorTimeItem>> compareData;
    compareData.compare.push_back(op);
    response.body.opLists.push_back(compareData);
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.value()["body"][KEY_MIN_TIME.c_str()], response.body.minTime);
    EXPECT_EQ(jsonOptional.value()["body"][KEY_MAX_TIME.c_str()], response.body.maxTime);
    EXPECT_FALSE(jsonOptional.value()["body"].HasMember("total"));
}

TEST_F(CommunicationProtocolUtilTest, ToPaginatedOperatorListResponseIncludesTotal) {
    Dic::Protocol::OperatorListsResponse response;
    std::string err;
    response.body.paginated = true;
    response.body.total = 10;
    auto jsonOptional = protocol.ToJson(response, err);
    ASSERT_TRUE(jsonOptional.has_value());
    EXPECT_EQ(jsonOptional.value()["body"]["total"].GetUint64(), 10);
}

TEST_F(CommunicationProtocolUtilTest, MaximumOperatorListPageStaysBelowProxyMessageLimit) {
    Dic::Protocol::OperatorListsResponse response;
    response.body.paginated = true;
    response.body.total = Dic::MAX_PAGESIZE;
    response.body.minTime = 0;
    response.body.maxTime = std::numeric_limits<uint64_t>::max();
    const std::string wideName(500, 'n');
    const std::string widePath(500, 'p');
    constexpr int OPERATORS_PER_SIDE = 8;
    for (int rank = 0; rank < Dic::MAX_PAGESIZE; ++rank) {
        response.body.rankLists.push_back(std::to_string(rank));
        response.body.dbPathList.push_back(widePath);
        CompareData<std::vector<OperatorTimeItem>> data;
        for (int index = 0; index < OPERATORS_PER_SIDE; ++index) {
            const OperatorTimeItem item{
                wideName, std::numeric_limits<uint64_t>::max(), std::numeric_limits<uint64_t>::max()};
            data.compare.push_back(item);
            data.baseline.push_back(item);
        }
        response.body.opLists.push_back(std::move(data));
    }

    std::string err;
    auto jsonOptional = protocol.ToJson(response, err);
    ASSERT_TRUE(jsonOptional.has_value());
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
    jsonOptional->Accept(writer);

    constexpr size_t PROXY_MESSAGE_LIMIT = 10 * 1024 * 1024;
    EXPECT_LT(buffer.GetSize(), PROXY_MESSAGE_LIMIT);
}

TEST_F(CommunicationProtocolUtilTest, ToCommunicationAdvisorResponseEmptyDataTest) {
    CommunicationAdvisorResponse response;
    std::string err;
    response.body.items.clear();
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    CheckResponseBaseStruct(jsonOptional);
}

TEST_F(CommunicationProtocolUtilTest, ToCommunicationAdvisorResponseNormalDataTest) {
    CommunicationAdvisorResponse response;
    CommunicationAdvisorInfo info{"Packet Analysis",
        {{"Category", {"SDMA", "RDMA"}}, {"Min Size", {"16MB", "1MB"}},
            {"Packet Size <= Min Size Percentage", {"2.1", "0.5"}}}};
    response.body.items.push_back(info);
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    const int two = 2;
    CheckResponseBaseStruct(jsonOptional);
    ASSERT_TRUE(jsonOptional.value()["body"].HasMember("items"));
    ASSERT_TRUE(jsonOptional.value()["body"]["items"].IsArray());
    ASSERT_EQ(jsonOptional.value()["body"]["items"].Size(), 1);
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0].HasMember("name"));
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["name"], "Packet Analysis");
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0].HasMember("statistics"));
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"].IsObject());
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"].HasMember("Category"));
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"]["Category"].IsArray());
    ASSERT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Category"].Size(), two);
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Category"][0], "SDMA");
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Category"][1], "RDMA");
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"].HasMember("Min Size"));
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"]["Min Size"].IsArray());
    ASSERT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Min Size"].Size(), two);
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Min Size"][0], "16MB");
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Min Size"][1], "1MB");
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"].HasMember("Packet Size <= Min Size Percentage"));
    ASSERT_TRUE(jsonOptional.value()["body"]["items"][0]["statistics"]["Packet Size <= Min Size Percentage"].IsArray());
    ASSERT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Packet Size <= Min Size Percentage"].Size(), two);
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Packet Size <= Min Size Percentage"][0], "2.1");
    EXPECT_EQ(jsonOptional.value()["body"]["items"][0]["statistics"]["Packet Size <= Min Size Percentage"][1], "0.5");
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorDetailsResponseReturnFalseWithEmptyData) {
    OperatorDetailsResponse response;
    response.body.count = 0;
    response.body.pageSize = 0;
    response.body.currentPage = 0;
    response.body.allOperators = {};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body["count"].GetInt(), response.body.count);
    EXPECT_EQ(body["pageSize"].GetInt(), response.body.pageSize);
    EXPECT_EQ(body["currentPage"].GetInt(), response.body.currentPage);
    EXPECT_EQ(body["allOperators"].GetArray().Size(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToOperatorDetailsResponseReturnTrueWithNormalData) {
    OperatorDetailsResponse response;
    response.body.count = 122;
    response.body.pageSize = 50;
    response.body.currentPage = 12;
    response.body.allOperators = {
        {"AAA", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10},
        {"BBB", 11, 12, 13, 14, 15, 16, 17, 18, 19, 20},
    };
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body["count"].GetInt(), response.body.count);
    EXPECT_EQ(body["pageSize"].GetInt(), response.body.pageSize);
    EXPECT_EQ(body["currentPage"].GetInt(), response.body.currentPage);
    EXPECT_EQ(body["allOperators"].GetArray().Size(), response.body.allOperators.size());
    size_t index = 0;
    for (const auto &item : body["allOperators"].GetArray()) {
        EXPECT_EQ(item["operatorName"].GetString(), response.body.allOperators[index].operatorName);
        EXPECT_EQ(item["startTime"].GetDouble(), response.body.allOperators[index].startTime);
        EXPECT_EQ(item["sdmaBw"].GetDouble(), response.body.allOperators[index++].sdmaBw);
    }
}

TEST_F(CommunicationProtocolUtilTest, ToBandwidthDataResponseReturnFalseWithEmptyData) {
    BandwidthDataResponse response = {};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("items"), true);
    EXPECT_EQ(body["items"].GetArray().Size(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToBandwidthDataResponseReturnTrueWithNormalData) {
    BandwidthDataResponse response;
    response.body.items = {
        {"AAA", 1, 2, 3, 4},
        {"BBB", 5, 6, 7, 8},
    };
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("items"), true);
    EXPECT_EQ(body["items"].GetArray().Size(), response.body.items.size());
    size_t index = 0;
    for (const auto &item : body["items"].GetArray()) {
        EXPECT_EQ(item["transportType"].GetString(), response.body.items[index].transportType);
        EXPECT_EQ(item["transitTime"].GetDouble(), response.body.items[index].transitTime);
        EXPECT_EQ(item["largePacketRatio"].GetDouble(), response.body.items[index++].largePacketRatio);
    }
}

TEST_F(CommunicationProtocolUtilTest, ToDurationResponseReturnFalseWithEmptyData) {
    DurationResponse response = {};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("items"), true);
    EXPECT_EQ(body["items"].GetArray().Size(), 0);
    EXPECT_EQ(body.HasMember("advice"), true);
    EXPECT_EQ(body["advice"].GetArray().Size(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToDurationResponseReturnTrueWithNormalData) {
    DurationResponse response = {};
    response.body.durationList = {{"AAA", "/root/data",
        {{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}, {11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22}}}};
    response.body.bwStatistics = {{"AAA", 1, 2, 3, 4, 5}, {"BBB", 31, 32, 33, 34, 35}};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("items"), true);
    EXPECT_EQ(body["items"].GetArray().Size(), response.body.durationList.size());
    EXPECT_EQ(body.HasMember("advice"), true);
    EXPECT_EQ(body["advice"].GetArray().Size(), response.body.bwStatistics.size());
    size_t index = 0;
    for (const auto &item : body["items"].GetArray()) {
        EXPECT_EQ(item["rankId"].GetString(), response.body.durationList[index].rankId);
        EXPECT_EQ(item["dbPath"].GetString(), response.body.durationList[index].dbPath);
        EXPECT_EQ(item["compareData"]["baseline"]["sdmaBw"],
            response.body.durationList[index++].durationData.baseline.sdmaBw);
    }
    index = 0;
    for (const auto &item : body["advice"].GetArray()) {
        EXPECT_EQ(item["type"].GetString(), response.body.bwStatistics[index].type);
        EXPECT_EQ(item["avg"].GetDouble(), response.body.bwStatistics[index].avgBw);
        EXPECT_EQ(item["time"].GetDouble(), response.body.bwStatistics[index++].allTime);
    }
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixGroupResponseReturnFalseWithEmptyData) {
    MatrixGroupResponse response = {};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("data"), true);
    EXPECT_EQ(body["data"].GetArray().Size(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixGroupResponseReturnTrueWithNormalData) {
    MatrixGroupResponse response = {};
    response.body.groupList = {{"A1", "A2", "A3"}, {"B1", "B2", "B3"}};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("data"), true);
    EXPECT_EQ(body["data"].GetArray().Size(), response.body.groupList.size());
    size_t index = 0;
    for (const auto &item : body["data"].GetArray()) {
        EXPECT_EQ(item["group"].GetString(), response.body.groupList[index].group);
        EXPECT_EQ(item["parallelStrategy"].GetString(), response.body.groupList[index].parallelStrategy);
        EXPECT_EQ(item["type"].GetString(), response.body.groupList[index++].type);
    }
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixListResponseWithEmptyData) {
    MatrixListResponse response = {};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("matrixList"), true);
    EXPECT_EQ(body["matrixList"].GetArray().Size(), 0);
}

TEST_F(CommunicationProtocolUtilTest, ToMatrixListResponseWithNormalData) {
    MatrixListResponse response;
    response.body.matrixList = {{0, 1,
                                    {
                                        {"A1", "A2", 1, 2, 3},
                                        {"B1", "B2", 4, 5, 6},
                                    }},
        {1, 0,
            {
                {"C1", "C2", 7, 8, 9},
                {"D1", "D2", 10, 11, 12},
            }}};
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);
    EXPECT_EQ(jsonOptional.value().HasMember("body"), true);
    auto body = jsonOptional.value()["body"].GetObj();
    EXPECT_EQ(body.HasMember("matrixList"), true);
    EXPECT_EQ(body["matrixList"].GetArray().Size(), response.body.matrixList.size());
    size_t index = 0;
    for (const auto &item : body["matrixList"].GetArray()) {
        EXPECT_EQ(item["srcRank"].GetInt(), response.body.matrixList[index].srcRank);
        EXPECT_EQ(item["dstRank"].GetInt(), response.body.matrixList[index].dstRank);
        EXPECT_EQ(item["matrixData"]["baseline"]["transportType"].GetString(),
            response.body.matrixList[index++].matrixData.baseline.transportType);
    }
}

TEST_F(CommunicationProtocolUtilTest, TestCommunicationSlowRankAnalysisResponse) {
    CommunicationSlowRankAnalysisResponse response;
    response.body.hasAdvice = true;
    response.body.fastRankId = "7";
    response.body.fastTotalElapseTime = 300; // 300
    RankDetailsForSlowRank slowRank = {"1", 100, 200, {}}; // 100 200
    OpDetailsForSlowRank op1 = {"op1", 10, 10, 10, 10, 10}; // 10
    OpDetailsForSlowRank op2 = {"op2", 20, 20, 20, 20, 20}; // 20
    slowRank.opDetails.push_back(op1);
    slowRank.opDetails.push_back(op2);
    response.body.slowRankList.push_back(slowRank);
    std::string err;
    std::optional<Dic::document_t> jsonOptional = protocol.ToJson(response, err);
    EXPECT_EQ(jsonOptional.has_value(), true);

    ASSERT_TRUE(jsonOptional.value().HasMember("body"));
    auto body = jsonOptional.value()["body"].GetObj();
    ASSERT_TRUE(body.HasMember("hasAdvice"));
    EXPECT_TRUE(body["hasAdvice"].GetBool());
    ASSERT_TRUE(body.HasMember("fastRankId"));
    EXPECT_EQ(body["fastRankId"].GetString(), response.body.fastRankId);
    ASSERT_TRUE(body.HasMember("fastTotalElapseTime"));
    EXPECT_EQ(body["fastTotalElapseTime"].GetDouble(), response.body.fastTotalElapseTime);

    ASSERT_TRUE(body.HasMember("data"));
    auto data = body["data"].GetArray();
    ASSERT_EQ(data.Size(), 1);

    auto slowRankDetail = data[0].GetObj();
    ASSERT_TRUE(slowRankDetail.HasMember("rankId"));
    EXPECT_EQ(slowRankDetail["rankId"].GetString(), slowRank.rankId);
    ASSERT_TRUE(slowRankDetail.HasMember("totalDiffTime"));
    EXPECT_EQ(slowRankDetail["totalDiffTime"].GetDouble(), slowRank.totalDiffTime);
    ASSERT_TRUE(slowRankDetail.HasMember("totalElapseTime"));
    EXPECT_EQ(slowRankDetail["totalElapseTime"].GetDouble(), slowRank.totalElapseTime);

    ASSERT_TRUE(slowRankDetail.HasMember("opList"));
    auto opDetails = slowRankDetail["opList"].GetArray();
    ASSERT_EQ(opDetails.Size(), 2); // 2

    auto opDetail1 = opDetails[0].GetObj();
    ASSERT_TRUE(opDetail1.HasMember("name"));
    EXPECT_STREQ(opDetail1["name"].GetString(), "op1");
    ASSERT_TRUE(opDetail1.HasMember("startTime"));
    EXPECT_EQ(opDetail1["startTime"].GetDouble(), op1.startTime);
    ASSERT_TRUE(opDetail1.HasMember("diffTime"));
    EXPECT_EQ(opDetail1["diffTime"].GetDouble(), op1.diffTime);
    ASSERT_TRUE(opDetail1.HasMember("elapseTime"));
    EXPECT_EQ(opDetail1["elapseTime"].GetDouble(), op1.elapseTime);
    ASSERT_TRUE(opDetail1.HasMember("maxTime"));
    EXPECT_EQ(opDetail1["maxTime"].GetDouble(), op1.maxElapseTime);
    ASSERT_TRUE(opDetail1.HasMember("maxStartTime"));
    EXPECT_EQ(opDetail1["maxStartTime"].GetDouble(), op1.maxStartTime);
}

TEST_F(CommunicationProtocolUtilTest, DurationDifferencePropagatesInvalidMetricsFromEitherSide) {
    Dic::Protocol::DurationData compare;
    Dic::Protocol::DurationData baseline;
    compare.startTime = -1;
    baseline.startTime = 100;
    compare.transitTime = 5;
    baseline.transitTime = -1;
    compare.waitTime = -1;
    baseline.waitTime = -1;
    compare.elapseTime = 0;
    baseline.elapseTime = 2;
    const auto difference = compare - baseline;
    EXPECT_TRUE(std::isnan(difference.startTime));
    EXPECT_TRUE(std::isnan(difference.transitTime));
    EXPECT_TRUE(std::isnan(difference.waitTime));
    EXPECT_DOUBLE_EQ(difference.elapseTime, -2);
    EXPECT_DOUBLE_EQ(difference.idleTime, 0);
}

TEST_F(CommunicationProtocolUtilTest, DurationDifferencePreservesMinusOneAfterRounding) {
    for (double compareTime : {5.0, 5.00001}) {
        Dic::Protocol::DurationResponse response;
        response.body.durationList.emplace_back();
        auto &data = response.body.durationList.back().durationData;
        data.compare.elapseTime = compareTime;
        data.baseline.elapseTime = 6;
        data.compare.sdmaBw = 3;
        data.baseline.sdmaBw = 4;
        data.compare.startTime = 2;
        data.baseline.startTime = 3;
        data.compare.synchronizationTimeRatio = 0;
        data.baseline.synchronizationTimeRatio = 1;
        data.compare.transitTime = -1;
        data.baseline.transitTime = 3;
        data.diff = data.compare - data.baseline;
        EXPECT_DOUBLE_EQ(data.diff.elapseTime, -1);
        std::string err;
        auto json = protocol.ToJson(response, err);
        ASSERT_TRUE(json.has_value());
        const auto &item = (*json)["body"]["items"][0]["compareData"];
        EXPECT_DOUBLE_EQ(item["compare"]["transitTime"].GetDouble(), -1);
        const auto &difference = item["diff"];
        for (const char *field : {"elapseTime", "sdmaBw", "startTime", "synchronizationTimeRatio"}) {
            ASSERT_TRUE(difference[field].IsNumber());
            EXPECT_DOUBLE_EQ(difference[field].GetDouble(), -1);
        }
        EXPECT_TRUE(difference["transitTime"].IsNull());
        rapidjson::StringBuffer buffer;
        rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
        EXPECT_TRUE(json->Accept(writer));
    }
}

TEST_F(CommunicationProtocolUtilTest, DurationDifferenceRejectsNegativeAndNonFiniteInputsFromEitherSide) {
    for (double invalid : {-1.0, -2.0, std::numeric_limits<double>::quiet_NaN(),
             std::numeric_limits<double>::infinity(), -std::numeric_limits<double>::infinity()}) {
        Dic::Protocol::DurationData compare;
        Dic::Protocol::DurationData baseline;
        compare.elapseTime = invalid;
        baseline.elapseTime = 3;
        EXPECT_TRUE(std::isnan((compare - baseline).elapseTime));
        EXPECT_TRUE(std::isnan((baseline - compare).elapseTime));
    }
}

TEST_F(CommunicationProtocolUtilTest, AllMatrixFlagIsOptionalAndStrictlyBoolean) {
    for (const std::string flag : {"", ",\"aggregateAll\":false", ",\"aggregateAll\":true", ",\"aggregateAll\":1",
             ",\"aggregateAll\":\"true\"", ",\"aggregateAll\":null"}) {
        Dic::document_t json;
        const auto text = std::string(R"({"id":1,"moduleName":"communication","type":"request",
            "command":"communication/matrix/bandwidthInfo","params":{"iterationId":"2",
            "stage":"ALL","operatorName":"Total Op Info","clusterPath":"/cluster")") +
            flag + "}}";
        json.Parse(text.c_str());
        ASSERT_FALSE(json.HasParseError());
        std::string error;
        auto request = protocol.FromJson(json, error);
        const bool invalid = flag.find(":1") != std::string::npos || flag.find(":\"true\"") != std::string::npos ||
            flag.find(":null") != std::string::npos;
        if (invalid) {
            EXPECT_EQ(request, nullptr);
        } else {
            ASSERT_NE(request, nullptr);
            EXPECT_EQ(
                dynamic_cast<MatrixBandwidthRequest &>(*request).params.aggregateAll, flag == ",\"aggregateAll\":true");
        }
    }
}

TEST_F(CommunicationProtocolUtilTest, AllMatrixTypesAreSerializedWithoutChangingLegacyResponses) {
    MatrixListResponse response;
    response.body.matrixList.push_back({0, 1, {}});
    auto &data = response.body.matrixList.front().matrixData.compare;
    std::string error;
    auto legacy = protocol.ToJson(response, error);
    ASSERT_TRUE(legacy.has_value());
    EXPECT_FALSE((*legacy)["body"]["matrixList"][0]["matrixData"]["compare"].HasMember("transportTypes"));
    data.transportTypes = {"HCCS", "RDMA"};
    data.transportType = "Mixed";
    auto all = protocol.ToJson(response, error);
    ASSERT_TRUE(all.has_value());
    const auto &types = (*all)["body"]["matrixList"][0]["matrixData"]["compare"]["transportTypes"];
    ASSERT_EQ(types.Size(), 2);
    EXPECT_STREQ(types[0].GetString(), "HCCS");
    EXPECT_STREQ(types[1].GetString(), "RDMA");
}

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
#include "TimelineProtocolUtil.h"
#include "TimelineProtocolResponse.h"
#include "JsonUtil.h"
class TimelineProtocolUtilTest : public ::testing::Test {};

TEST_F(TimelineProtocolUtilTest, ParseSuccessEventSerializesIsFtrace) {
    Dic::Protocol::ParseSuccessEvent event;
    event.body.isFtrace = true;

    auto jsonOp = Dic::Protocol::ToEventJson(event);
    ASSERT_TRUE(jsonOp.has_value());
    const auto &json = jsonOp.value();
    ASSERT_TRUE(json.HasMember("body"));
    ASSERT_TRUE(json["body"].HasMember("isFtrace"));
    EXPECT_TRUE(json["body"]["isFtrace"].GetBool());
}

TEST_F(TimelineProtocolUtilTest, ImportActionMarksReportRelativeClock) {
    Dic::Protocol::ImportActionResponse response;
    auto &actions = response.body.result;
    actions.emplace_back().projectType = static_cast<int64_t>(Dic::ProjectTypeEnum::DB);
    actions.emplace_back().projectType = static_cast<int64_t>(Dic::ProjectTypeEnum::NSYS_REP);
    auto result = Dic::Protocol::ToResponseJson(response);
    ASSERT_TRUE(result.has_value());
    const auto &items = (*result)["body"]["result"];
    ASSERT_EQ(items.Size(), 2u);
    EXPECT_FALSE(items[0].HasMember("clockDomain"));
    ASSERT_TRUE(items[1].HasMember("clockDomain"));
    EXPECT_STREQ(items[1]["clockDomain"].GetString(), "relative");
}

TEST_F(TimelineProtocolUtilTest, ParseSuccessEventSerializesTrackDatabasePath) {
    Dic::Protocol::ParseSuccessEvent event;
    auto track = std::make_unique<Dic::Protocol::UnitTrack>();
    track->type = "process";
    track->metaData.dbPath = "source.db";
    event.body.unit.children.emplace_back(std::move(track));

    auto jsonOp = Dic::Protocol::ToEventJson(event);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &metadata = jsonOp.value()["body"]["unit"]["children"][0]["metadata"];
    ASSERT_TRUE(metadata.HasMember("dbPath"));
    EXPECT_STREQ(metadata["dbPath"].GetString(), "source.db");
}

TEST_F(TimelineProtocolUtilTest, ParseSuccessEventOmitsCapabilitiesForLegacyFtrace) {
    Dic::Protocol::ParseSuccessEvent event;
    event.body.isFtrace = true;
    auto jsonOp = Dic::Protocol::ToEventJson(event);
    ASSERT_TRUE(jsonOp.has_value());
    EXPECT_FALSE(jsonOp.value()["body"].HasMember("ftraceCapabilities"));
}

TEST_F(TimelineProtocolUtilTest, ParseSuccessEventPreservesEmptyAndExplicitFtraceCapabilities) {
    Dic::Protocol::ParseSuccessEvent event;
    event.body.isFtrace = true;
    event.body.ftraceCapabilities = std::vector<std::string>{};
    auto empty = Dic::Protocol::ToEventJson(event);
    ASSERT_TRUE(empty.has_value());
    ASSERT_TRUE(empty.value()["body"].HasMember("ftraceCapabilities"));
    EXPECT_TRUE(empty.value()["body"]["ftraceCapabilities"].Empty());

    event.body.ftraceCapabilities = std::vector<std::string>{"generic", "scheduling", "softirq"};
    auto supported = Dic::Protocol::ToEventJson(event);
    ASSERT_TRUE(supported.has_value());
    const auto &capabilities = supported.value()["body"]["ftraceCapabilities"];
    ASSERT_EQ(capabilities.Size(), 3U);
    EXPECT_STREQ(capabilities[0].GetString(), "generic");
    EXPECT_STREQ(capabilities[1].GetString(), "scheduling");
    EXPECT_STREQ(capabilities[2].GetString(), "softirq");
}

TEST_F(TimelineProtocolUtilTest, ParseSuccessEventSerializesTrackSourceLabel) {
    Dic::Protocol::ParseSuccessEvent event;
    auto track = std::make_unique<Dic::Protocol::UnitTrack>();
    track->type = "thread";
    track->metaData.sourceLabel = "Thread 2";
    event.body.unit.children.emplace_back(std::move(track));

    auto jsonOp = Dic::Protocol::ToEventJson(event);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &metadata = jsonOp.value()["body"]["unit"]["children"][0]["metadata"];
    ASSERT_TRUE(metadata.HasMember("sourceLabel"));
    EXPECT_STREQ(metadata["sourceLabel"].GetString(), "Thread 2");
}

TEST_F(TimelineProtocolUtilTest, UnitThreadDetailSerializesModelStreamIds) {
    Dic::Protocol::UnitThreadDetailResponse response;
    response.body.data.modelStreamIds = {"11", "12", "47"};

    auto jsonOp = Dic::Protocol::ToResponseJson(response);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &data = jsonOp.value()["body"]["data"];
    ASSERT_TRUE(data.HasMember("modelStreamIds"));
    const auto &streamIds = data["modelStreamIds"];
    ASSERT_TRUE(streamIds.IsArray());
    ASSERT_EQ(streamIds.Size(), 3);
    EXPECT_STREQ(streamIds[0].GetString(), "11");
    EXPECT_STREQ(streamIds[1].GetString(), "12");
    EXPECT_STREQ(streamIds[2].GetString(), "47");
}

/**
 * 测试ThreadTracesResponseToJson正常情况
 */
TEST_F(TimelineProtocolUtilTest, TestThreadTracesResponseToJsonNormal) {
    Dic::Protocol::UnitThreadTracesResponse response;
    const uint64_t curDep = 1;
    response.result = true;
    response.body.currentMaxDepth = curDep;
    const uint64_t maxDep = 2;
    response.body.maxDepth = maxDep;
    Dic::Protocol::ThreadTraces trace;
    trace.name = "kkk";
    const uint64_t end = 4444;
    trace.endTime = end;
    trace.id = "hhh";
    trace.threadId = "lll";
    const uint64_t dur = 777;
    trace.duration = dur;
    const uint64_t str = 444;
    trace.startTime = str;
    trace.pid = "ggg";
    trace.cname = "qqq";
    const uint64_t dep = 1;
    trace.depth = dep;
    std::vector<Dic::Protocol::ThreadTraces> traces;
    traces.emplace_back(trace);
    response.body.data.emplace_back(traces);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":true,\"command\":\"unit/"
        "threadTraces\",\"moduleName\":\"unknown\",\"body\":{\"maxDepth\":2,\"currentMaxDepth\":1,"
        "\"havePythonFunction\":false,\"isLoading\":false,\"data\":[[{\"name\":\"kkk\",\"duration\":777,"
        "\"startTime\":444,\"endTime\":4444,"
        "\"depth\":1,\"threadId\":\"lll\",\"cname\":\"qqq\",\"id\":\"hhh\"}]]}}";
    EXPECT_EQ(json, jsonStr);
}

/**
 * 测试ThreadTracesResponseToJson的error情况
 */
TEST_F(TimelineProtocolUtilTest, TestThreadTracesResponseToJsonError) {
    Dic::Protocol::UnitThreadTracesResponse response;
    response.result = false;
    const uint64_t errorCode = 3;
    Dic::Protocol::ErrorMessage error = {errorCode, "ll"};
    response.error = error;
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"unit/"
        "threadTraces\",\"moduleName\":\"unknown\",\"error\":{\"code\":3,\"message\":\"ll\"},\"body\":{\"maxDepth\":0,"
        "\"currentMaxDepth\":0,\"havePythonFunction\":false,\"isLoading\":false,\"data\":[]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestUnitThreadsResponseToJsonError) {
    Dic::Protocol::UnitThreadsResponse response;
    Dic::Protocol::SliceGroupItem sliceGroupItem;
    response.body.data.emplace_back(sliceGroupItem);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"unit/"
        "threads\",\"moduleName\":\"unknown\",\"body\":{\"emptyFlag\":false,\"data\":[{\"title\":\"\",\"wallDuration\":"
        "0,\"occurrences\":0,\"avgWallDuration\":0,\"maxWallDuration\":0,\"minWallDuration\":0,"
        "\"selfTime\":0,\"processes\":[],\"metaTypeList\":[]}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, UnitThreadDetailSerializesCommunicationAnalysisMetricsIncludingZero) {
    Dic::Protocol::UnitThreadDetailResponse response;
    response.body.data.transitTime = 0;
    response.body.data.waitTime = 1.25;
    response.body.data.communicationBandwidthInfo = {
        {"RDMA", 0, 0, 0},
        {"HCCS", 1907.497088, 193.3286005, 9.8666},
    };

    auto jsonOp = Dic::Protocol::ToResponseJson(response);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &data = jsonOp.value()["body"]["data"];
    ASSERT_TRUE(data.HasMember("transitTime"));
    ASSERT_TRUE(data.HasMember("waitTime"));
    EXPECT_DOUBLE_EQ(data["transitTime"].GetDouble(), 0);
    EXPECT_DOUBLE_EQ(data["waitTime"].GetDouble(), 1.25);
    ASSERT_TRUE(data.HasMember("communicationBandwidthInfo"));
    ASSERT_TRUE(data["communicationBandwidthInfo"].IsArray());
    ASSERT_EQ(data["communicationBandwidthInfo"].Size(), 2);
    const auto &rdma = data["communicationBandwidthInfo"][0];
    EXPECT_STREQ(rdma["transportType"].GetString(), "RDMA");
    EXPECT_DOUBLE_EQ(rdma["transitSize"].GetDouble(), 0);
    EXPECT_DOUBLE_EQ(rdma["transitTime"].GetDouble(), 0);
    EXPECT_DOUBLE_EQ(rdma["bandwidth"].GetDouble(), 0);
    const auto &hccs = data["communicationBandwidthInfo"][1];
    EXPECT_STREQ(hccs["transportType"].GetString(), "HCCS");
    EXPECT_DOUBLE_EQ(hccs["transitSize"].GetDouble(), 1907.497088);
    EXPECT_DOUBLE_EQ(hccs["transitTime"].GetDouble(), 193.3286005);
    EXPECT_DOUBLE_EQ(hccs["bandwidth"].GetDouble(), 9.8666);
}

TEST_F(TimelineProtocolUtilTest, UnitThreadDetailOmitsUnavailableCommunicationAnalysisMetrics) {
    Dic::Protocol::UnitThreadDetailResponse response;

    auto jsonOp = Dic::Protocol::ToResponseJson(response);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &data = jsonOp.value()["body"]["data"];
    EXPECT_FALSE(data.HasMember("transitTime"));
    EXPECT_FALSE(data.HasMember("waitTime"));
    EXPECT_FALSE(data.HasMember("communicationBandwidthInfo"));
}

TEST_F(TimelineProtocolUtilTest, TestUnitFlowsResponseToJson) {
    Dic::Protocol::UnitFlowsResponse response;
    Dic::Protocol::UnitSingleFlow unitSingleFlow;
    unitSingleFlow.from.dbPath = "thread-1.db";
    unitSingleFlow.to.dbPath = "thread-1.db";
    Dic::Protocol::UnitCatFlows unitCatFlows;
    unitCatFlows.flows.emplace_back(unitSingleFlow);
    response.body.unitAllFlows.emplace_back(unitCatFlows);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"unit/"
        "flows\",\"moduleName\":\"unknown\",\"body\":{\"unitAllFlows\":[{\"cat\":\"\",\"flows\":[{\"title\":\"\","
        "\"cat\":\"\",\"id\":\"\",\"from\":{\"dbPath\":\"thread-1.db\",\"pid\":\"\",\"tid\":\"\",\"timestamp\":0,"
        "\"duration\":0,\"depth\":0,"
        "\"name\":\"\",\"id\":\"\",\"metaType\":\"\",\"rankId\":\"\"},\"to\":{\"dbPath\":\"thread-1.db\",\"pid\":\"\","
        "\"tid\":\"\",\"timestamp\":"
        "0,\"duration\":0,\"depth\":0,\"name\":\"\",\"id\":\"\",\"metaType\":\"\",\"rankId\":\"\"}}]}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestFlowCategoryEventsResponseToJson) {
    Dic::Protocol::FlowCategoryEventsResponse response;
    std::unique_ptr<Dic::Protocol::UnitSingleFlow> unitSingleFlow = std::make_unique<Dic::Protocol::UnitSingleFlow>();
    response.body.flowDetailList.emplace_back(std::move(unitSingleFlow));
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"flow/"
        "categoryEvents\",\"moduleName\":\"unknown\",\"body\":{\"flowDetailList\":[{\"category\":\"\",\"from\":{"
        "\"pid\":\"\",\"tid\":\"\",\"timestamp\":0,\"depth\":0,\"rankId\":\"\"},\"to\":{\"pid\":\"\",\"tid\":\"\","
        "\"timestamp\":0,\"depth\":0,\"rankId\":\"\"}}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestEventsViewResponseToJson) {
    Dic::Protocol::EventsViewResponse response;
    Dic::Protocol::EventsViewColumnAttr eventsViewColumnAttr;
    std::unique_ptr<Dic::Protocol::EventDetail> host = std::make_unique<Dic::Protocol::HostEventDetail>();
    std::unique_ptr<Dic::Protocol::EventDetail> device = std::make_unique<Dic::Protocol::DeviceEventDetail>();
    class Other : public Dic::Protocol::EventDetail {};
    std::unique_ptr<Dic::Protocol::EventDetail> other = std::make_unique<Other>();
    response.body.eventDetailList.emplace_back(std::move(host));
    response.body.eventDetailList.emplace_back(std::move(device));
    response.body.eventDetailList.emplace_back(std::move(other));
    response.body.columnList.emplace_back(eventsViewColumnAttr);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"unit/"
        "eventView\",\"moduleName\":\"unknown\",\"body\":{\"eventDetails\":[{\"id\":\"\",\"name\":\"\",\"start\":0,"
        "\"duration\":0,\"depth\":0,\"threadId\":\"\",\"processId\":\"\",\"tid\":\"\",\"pid\":\"\"},{\"id\":\"\","
        "\"name\":\"\",\"start\":0,\"duration\":0,\"depth\":0,\"threadId\":\"\",\"processId\":\"\",\"threadName\":\"\","
        "\"rankId\":\"\"}],\"columnList\":[{\"name\":\"\",\"type\":\"\",\"key\":\"\"}],\"count\":0,\"pageSize\":0,"
        "\"currentPage\":0}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestCommunicationKernelResponseToJson) {
    Dic::Protocol::CommunicationKernelResponse response;
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
}

TEST_F(TimelineProtocolUtilTest, TestUnitCounterResponseToJson) {
    Dic::Protocol::UnitCounterResponse response;
    Dic::Protocol::UnitCounterData unitCounterData;
    unitCounterData.valueJsonStr = "{\"name\":\"\",\"type\":\"\",\"key\":\"\"}";
    Dic::Protocol::UnitCounterData unitCounterData2;
    unitCounterData2.valueJsonStr = "lll";
    response.body.data.emplace_back(unitCounterData);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr = "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"unit/"
                                "counter\",\"moduleName\":\"unknown\",\"body\":{\"data\":[{\"timestamp\":0,\"value\":{"
                                "\"name\":\"\",\"type\":\"\",\"key\":\"\"}}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, RankOffsetResponseSerializesWithNestedResultAndErrorObject) {
    Dic::Protocol::RankOffsetResponse response;
    response.result = true;
    response.body.baseOffset = 42;
    Dic::Protocol::RankOffsetItem item;
    item.rankId = "rank1";
    item.offset = 100;
    response.body.successList.emplace_back(item);

    auto jsonOp = Dic::Protocol::ToResponseJson(response);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &json = jsonOp.value();
    ASSERT_TRUE(json.HasMember("body"));
    ASSERT_TRUE(json["body"].IsObject());
    ASSERT_TRUE(json["body"].HasMember("result"));
    ASSERT_TRUE(json["body"]["result"].IsArray());
    ASSERT_EQ(json["body"]["result"].Size(), 1);
    EXPECT_TRUE(json["body"]["result"][0].HasMember("rankId"));
    EXPECT_STREQ(json["body"]["result"][0]["rankId"].GetString(), "rank1");
    EXPECT_EQ(json["body"]["result"][0]["offset"].GetInt64(), 100);
    EXPECT_FALSE(json["body"]["result"][0].HasMember("processId"));
    EXPECT_FALSE(json["body"]["result"][0].HasMember("cardId"));
    EXPECT_FALSE(json["body"]["result"][0].HasMember("body"));
    ASSERT_TRUE(json["body"].HasMember("baseOffset"));
    ASSERT_TRUE(json["body"]["baseOffset"].IsUint64());
    EXPECT_EQ(json["body"]["baseOffset"].GetUint64(), 42);
    EXPECT_FALSE(json.HasMember("errors"));
    ASSERT_TRUE(json.HasMember("error"));
    ASSERT_TRUE(json["error"].IsObject());
    ASSERT_TRUE(json["error"].HasMember("code"));
    ASSERT_TRUE(json["error"]["code"].IsInt());
    EXPECT_EQ(json["error"]["code"].GetInt(), 0);
    ASSERT_TRUE(json["error"].HasMember("message"));
    ASSERT_TRUE(json["error"]["message"].IsString());
    EXPECT_STREQ(json["error"]["message"].GetString(), "");
}

TEST_F(TimelineProtocolUtilTest, TestTableDataNameListResponseToJson) {
    Dic::Protocol::TableDataNameListResponse response;
    response.body.layers.emplace_back("llllllllllll", "kkkkkkkkkk");
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"tableData/"
        "nameList\",\"moduleName\":\"unknown\",\"body\":{\"layers\":[{\"name\":\"llllllllllll\",\"description\":"
        "\"kkkkkkkkkk\"}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestTableDataDatailResponseToJson) {
    Dic::Protocol::TableDataDetailResponse response;
    response.body.totalNum = 50; // 50
    Dic::Protocol::TableColumn col;
    col.key = "ggg";
    col.name = "ggg";
    col.type = "ggg";
    response.body.columnAttr.emplace_back(col);
    std::map<std::string, std::string> data;
    data["ggg"] = "ggggggggggggggggggggggggg";
    response.body.columnData.emplace_back(data);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"tableData/"
        "detail\",\"moduleName\":\"unknown\",\"body\":{\"totalNum\":50,\"tableData\":[{\"ggg\":"
        "\"ggggggggggggggggggggggggg\"}],\"columnAttr\":[{\"name\":\"ggg\",\"type\":\"ggg\",\"key\":\"ggg\"}]}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestCreateCurveResponseToJson) {
    Dic::Protocol::CreateCurveResponse response;
    response.body.curveName = "lllllllll";
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr = "{\"type\":\"response\",\"id\":0,\"requestId\":0,\"result\":false,\"command\":\"create/"
                                "curve\",\"moduleName\":\"unknown\",\"body\":{\"curveName\":\"lllllllll\"}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestUnitThreadsOperatorsResponseToJson) {
    Dic::Protocol::UnitThreadsOperatorsResponse response;
    Dic::Protocol::SameOperatorsDetails sameOperatorsDetails;
    response.body.sameOperatorsDetails.emplace_back(sameOperatorsDetails);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
}

TEST_F(TimelineProtocolUtilTest, TestSearchAllSlicesResponseToJson) {
    Dic::Protocol::SearchAllSlicesResponse response;
    Dic::Protocol::SearchAllSlices searchAllSlices;
    response.body.searchAllSlices.emplace_back(searchAllSlices);
    auto jsonOp = Dic::Protocol::ToResponseJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
}

TEST_F(TimelineProtocolUtilTest, TestAllSuccessEventToJson) {
    Dic::Protocol::AllSuccessEvent response;
    Dic::Protocol::CardOffset cardOffset;
    response.body.cardOffsets.emplace_back(cardOffset);
    auto jsonOp = Dic::Protocol::ToEventJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr =
        "{\"type\":\"event\",\"id\":0,\"event\":\"allPagesSuccess\",\"moduleName\":\"unknown\",\"body\":{"
        "\"isAllPageParsed\":false,\"cardOffsets\":[{\"cardId\":\"\",\"offset\":0}],\"minTime\":\"0\"}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestParseMemoryCompletedEventToJson) {
    Dic::Protocol::ParseMemoryCompletedEvent response;
    Dic::Protocol::MemorySuccess memorySuccess;
    response.memoryResult.emplace_back(memorySuccess);
    auto jsonOp = Dic::Protocol::ToEventJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
    const std::string json = Dic::JsonUtil::JsonDump(jsonOp.value());
    const std::string jsonStr = "{\"type\":\"event\",\"id\":0,\"event\":\"parse/memoryCompleted\","
                                "\"moduleName\":\"unknown\",\"body\":{\"isCluster\":false,"
                                "\"memoryResult\":[{\"rankId\":\"\",\"hasMemory\":false,\"dbPath\":\"\","
                                "\"rankInfo\":{\"clusterId\":\"\",\"host\":\"\",\"rankId\":\"\","
                                "\"rankName\":\"\",\"deviceId\":\"\"}}],\"dbPath\":\"\"}}";
    EXPECT_EQ(json, jsonStr);
}

TEST_F(TimelineProtocolUtilTest, TestParseProgressEventToJson) {
    Dic::Protocol::ParseProgressEvent response;
    auto jsonOp = Dic::Protocol::ToEventJson(response);
    EXPECT_EQ(jsonOp.has_value(), true);
}

TEST_F(TimelineProtocolUtilTest, KernelMfuListResponseSerializesRankOptions) {
    Dic::Protocol::KernelMfuListResponse response;
    response.available = true;
    response.rankOptions = {"0", "1"};
    response.current = 1;
    response.pageSize = 10;

    auto jsonOp = Dic::Protocol::ToResponseJson(response);

    ASSERT_TRUE(jsonOp.has_value());
    const auto &body = jsonOp.value()["body"];
    ASSERT_TRUE(body.HasMember("rankOptions"));
    ASSERT_TRUE(body["rankOptions"].IsArray());
    ASSERT_EQ(body["rankOptions"].Size(), 2);
    EXPECT_STREQ(body["rankOptions"][0].GetString(), "0");
    EXPECT_STREQ(body["rankOptions"][1].GetString(), "1");
    EXPECT_FALSE(body.HasMember("ready"));
}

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
#include "WsSessionManager.h"
#include "WsSessionImpl.h"
#include "MemSnapshotProtocolRequest.h"
#include "QueryMemSnapshotBlockHandler.h"
#include "QueryMemSnapshotEventHandler.h"
#include "QueryMemSnapshotAllocationHandler.h"
#include "QueryMemSnapshotAllocationLinesHandler.h"
#include "QueryMemSnapshotDetailHandler.h"
#include "QueryMemSnapshotStateHandler.h"
#include "MemSnapshotService.h"
#include "QueryMemSnapshotLeakStatsHandler.h"
#include "DataBaseManager.h"
#include "TestSuit.h"

using namespace Dic::Module::Timeline;
using namespace Dic::Module::MemSnapshot;
using namespace Dic::Protocol;
using namespace Dic;

class MemSnapshotHandlerTest : public ::testing::Test {
  public:
    static void SetUpTestSuite() {
        testDbPath = TestSuit::GetTestDataFile("snapshot", "snapshot_with_multi_devices.pkl.db");
        auto snapshotDb = DataBaseManager::Instance().GetMemSnapshotDatabase(testDbPath);
        ASSERT_TRUE(snapshotDb != nullptr);
        ASSERT_TRUE(snapshotDb->OpenDbReadOnly(testDbPath));
    }

    static void TearDownTestSuite() { DataBaseManager::Instance().Clear(DatabaseType::MEM_SNAPSHOT); }

  protected:
    static std::string testDbPath;
};

std::string MemSnapshotHandlerTest::testDbPath;

// ============== QueryMemSnapshotBlockHandler Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryBlocksTableWithValidParams) {
    QueryMemSnapshotBlockHandler handler;
    std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 10;
    requestPtr->params.orderBy = "id";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryBlocksViewWithValidParams) {
    QueryMemSnapshotBlockHandler handler;
    std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = false;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryBlocksViewWithPagination) {
    QueryMemSnapshotBlockHandler handler;
    std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = false;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 4000; // 超过全局 MAX_PAGESIZE，图视图宽松校验放行

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryBlocksViewWithInvalidPagination) {
    {
        QueryMemSnapshotBlockHandler handler;
        std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
        requestPtr->moduleName = MODULE_MEM_SCOPE;
        requestPtr->projectName = testDbPath;
        requestPtr->isTable = false;
        requestPtr->params.deviceId = "0";
        requestPtr->params.eventType = "BLOCK";
        requestPtr->params.currentPage = 1;
        requestPtr->params.pageSize = 100001; // 超过宽松上限

        EXPECT_FALSE(handler.HandleRequest(std::move(requestPtr)));
    }
    {
        QueryMemSnapshotBlockHandler handler;
        std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
        requestPtr->moduleName = MODULE_MEM_SCOPE;
        requestPtr->projectName = testDbPath;
        requestPtr->isTable = false;
        requestPtr->params.deviceId = "0";
        requestPtr->params.eventType = "BLOCK";
        requestPtr->params.currentPage = 1;
        requestPtr->params.pageSize = 0; // 半填：pageSize 必须与 currentPage 同缺省或同有效

        EXPECT_FALSE(handler.HandleRequest(std::move(requestPtr)));
    }
}

TEST_F(MemSnapshotHandlerTest, QueryBlocksWithInvalidEventIdxRange) {
    QueryMemSnapshotBlockHandler handler;
    std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.startEventIdx = 5000;
    requestPtr->params.endEventIdx = 100;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

// ============== QueryMemSnapshotEventHandler Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryEventsTableWithValidParams) {
    QueryMemSnapshotEventHandler handler;
    std::unique_ptr<MemSnapshotEventsRequest> requestPtr = std::make_unique<MemSnapshotEventsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 10;
    requestPtr->params.orderBy = "id";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventsViewWithValidParams) {
    QueryMemSnapshotEventHandler handler;
    std::unique_ptr<MemSnapshotEventsRequest> requestPtr = std::make_unique<MemSnapshotEventsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = false;
    requestPtr->params.pageSize = 10;
    requestPtr->params.currentPage = 1;
    requestPtr->params.deviceId = "0";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventsWithInvalidEventIdxRange) {
    QueryMemSnapshotEventHandler handler;
    std::unique_ptr<MemSnapshotEventsRequest> requestPtr = std::make_unique<MemSnapshotEventsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.startEventIdx = 10000;
    requestPtr->params.endEventIdx = 100;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventsWithFilters) {
    QueryMemSnapshotEventHandler handler;
    std::unique_ptr<MemSnapshotEventsRequest> requestPtr = std::make_unique<MemSnapshotEventsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 10;
    requestPtr->params.orderBy = "id";
    requestPtr->params.filters["action"] = "alloc";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

// ============== QueryMemSnapshotAllocationHandler Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryAllocationsWithValidParams) {
    QueryMemSnapshotAllocationHandler handler;
    std::unique_ptr<MemSnapshotAllocationsRequest> requestPtr = std::make_unique<MemSnapshotAllocationsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryAllocationsRejectsDeviceIdWithTrailingSpaceInLegacyDatabase) {
    QueryMemSnapshotAllocationHandler handler;
    auto request = std::make_unique<MemSnapshotAllocationsRequest>();
    request->moduleName = MODULE_MEM_SCOPE;
    request->projectName = testDbPath;
    request->params.deviceId = "0 ";
    request->params.eventType = "BLOCK";

    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
}

TEST_F(MemSnapshotHandlerTest, QueryAllocationsWithPagination) {
    QueryMemSnapshotAllocationHandler handler;
    std::unique_ptr<MemSnapshotAllocationsRequest> requestPtr = std::make_unique<MemSnapshotAllocationsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 1000;

    EXPECT_TRUE(handler.HandleRequest(std::move(requestPtr)));
}

TEST_F(MemSnapshotHandlerTest, QueryAllocationsRejectsOversizedPage) {
    QueryMemSnapshotAllocationHandler handler;
    std::unique_ptr<MemSnapshotAllocationsRequest> requestPtr = std::make_unique<MemSnapshotAllocationsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = MemSnapshotAllocationParams::MAX_PAGE_SIZE + 1;

    EXPECT_FALSE(handler.HandleRequest(std::move(requestPtr)));
}

TEST_F(MemSnapshotHandlerTest, QueryAllocationLinesWithValidParams) {
    QueryMemSnapshotAllocationLinesHandler handler;
    auto requestPtr = std::make_unique<MemSnapshotAllocationLinesRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";

    EXPECT_TRUE(handler.HandleRequest(std::move(requestPtr)));
}

TEST_F(MemSnapshotHandlerTest, QueryAllocationsRejectsClosedDatabase) {
    auto snapshotDb = DataBaseManager::Instance().GetMemSnapshotDatabase(testDbPath);
    ASSERT_TRUE(snapshotDb != nullptr);
    snapshotDb->CloseDb();

    QueryMemSnapshotAllocationHandler handler;
    auto requestPtr = std::make_unique<MemSnapshotAllocationsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    EXPECT_FALSE(handler.HandleRequest(std::move(requestPtr)));

    QueryMemSnapshotAllocationLinesHandler linesHandler;
    auto linesRequest = std::make_unique<MemSnapshotAllocationLinesRequest>();
    linesRequest->moduleName = MODULE_MEM_SCOPE;
    linesRequest->projectName = testDbPath;
    linesRequest->params.deviceId = "0";
    linesRequest->params.eventType = "BLOCK";
    EXPECT_FALSE(linesHandler.HandleRequest(std::move(linesRequest)));

    ASSERT_TRUE(snapshotDb->OpenDbReadOnly(testDbPath));
}

// ============== QueryMemSnapshotLeakStatsHandler Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryLeakStatsWithValidParams) {
    QueryMemSnapshotLeakStatsHandler handler;
    std::unique_ptr<MemSnapshotLeakStatsRequest> requestPtr = std::make_unique<MemSnapshotLeakStatsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.startEventIdx = 100;
    requestPtr->params.endEventIdx = 1000;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryLeakStatsWithInvalidEventIdxRange) {
    QueryMemSnapshotLeakStatsHandler handler;
    std::unique_ptr<MemSnapshotLeakStatsRequest> requestPtr = std::make_unique<MemSnapshotLeakStatsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.deviceId = "0";
    requestPtr->params.startEventIdx = 5000;
    requestPtr->params.endEventIdx = 100;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryLeakStatsWhileManifestMissingReturnsEmptySuccess) {
    QueryMemSnapshotLeakStatsHandler handler;
    std::unique_ptr<MemSnapshotLeakStatsRequest> requestPtr = std::make_unique<MemSnapshotLeakStatsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->fileId = "C:\\\\data\\\\pickle\\\\missing.pickle";
    requestPtr->params.deviceId = "0";
    requestPtr->params.startEventIdx = 0;
    requestPtr->params.endEventIdx = 100;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryLeakStatsValidatesDeviceIdBeforeReturningPendingResult) {
    QueryMemSnapshotLeakStatsHandler handler;
    const std::vector<std::pair<std::string, bool>> cases = {
        {"12", true},
        {std::string(20, '1'), true},
        {std::string(21, '1'), false},
        {"", false},
        {"01", false},
        {"0 1", false},
        {"abc", false},
    };
    for (const auto &[deviceId, expectedSuccess] : cases) {
        auto request = std::make_unique<MemSnapshotLeakStatsRequest>();
        request->moduleName = MODULE_MEM_SCOPE;
        request->fileId = testDbPath + ".missing";
        request->params.deviceId = deviceId;
        EXPECT_EQ(handler.HandleRequest(std::move(request)), expectedSuccess) << "deviceId=[" << deviceId << "]";
    }
}

TEST_F(MemSnapshotHandlerTest, QueryDetailWhileManifestMissingReturnsEmptySuccess) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->fileId = "C:\\\\data\\\\pickle\\\\missing.pickle";
    requestPtr->params.type = "block";
    requestPtr->params.id = 1;
    requestPtr->params.deviceId = "0";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

// ============== QueryMemSnapshotDetailHandler Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryBlockDetailWithValidParams) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->params.deviceId = "0";
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.type = "block";
    requestPtr->params.id = 1;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventDetailWithValidParams) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.type = "event";
    requestPtr->params.id = 1;
    requestPtr->params.deviceId = "0";
    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryStateValidAndInvalidRequests) {
    QueryMemSnapshotStateHandler handler;
    auto valid = std::make_unique<MemSnapshotStateRequest>();
    valid->moduleName = MODULE_MEM_SCOPE;
    valid->projectName = testDbPath;
    valid->params.deviceId = "0";
    valid->params.eventId = 1;
    EXPECT_TRUE(handler.HandleRequest(std::move(valid)));

    auto invalid = std::make_unique<MemSnapshotStateRequest>();
    invalid->moduleName = MODULE_MEM_SCOPE;
    invalid->projectName = testDbPath;
    invalid->params.deviceId = "";
    EXPECT_FALSE(handler.HandleRequest(std::move(invalid)));

    auto missing = std::make_unique<MemSnapshotStateRequest>();
    missing->moduleName = MODULE_MEM_SCOPE;
    missing->projectName = testDbPath + ".missing";
    missing->params.deviceId = "0";
    EXPECT_FALSE(handler.HandleRequest(std::move(missing)));
}

TEST_F(MemSnapshotHandlerTest, QuerySegmentDetailRejectsMalformedAndMissingAddress) {
    QueryMemSnapshotDetailHandler handler;
    for (const std::string &address : {"invalid", "0xffffffffffffffff"}) {
        auto request = std::make_unique<MemSnapshotDetailRequest>();
        request->moduleName = MODULE_MEM_SCOPE;
        request->projectName = testDbPath;
        request->params.deviceId = "0";
        request->params.type = "segment";
        request->params.eventId = 1;
        request->params.segmentAddress = address;
        request->params.hasEventId = true;
        request->params.hasSegmentAddress = true;
        request->params.hasStream = true;
        EXPECT_FALSE(handler.HandleRequest(std::move(request)));
    }
}

TEST_F(MemSnapshotHandlerTest, QuerySegmentDetailUsesComputedAndCachedState) {
    auto database = DataBaseManager::Instance().GetMemSnapshotDatabase(testDbPath);
    ASSERT_NE(database, nullptr);
    const auto segments = MemSnapshotService::GetSegmentsByEventId(1, "0", database);
    ASSERT_FALSE(segments.empty());
    QueryMemSnapshotDetailHandler handler;
    for (int attempt = 0; attempt < 2; ++attempt) {
        auto request = std::make_unique<MemSnapshotDetailRequest>();
        request->moduleName = MODULE_MEM_SCOPE;
        request->projectName = testDbPath;
        request->params.deviceId = "0";
        request->params.type = "segment";
        request->params.eventId = 1;
        request->params.segmentAddress = std::to_string(segments.front().address);
        request->params.stream = segments.front().stream;
        request->params.hasEventId = true;
        request->params.hasSegmentAddress = true;
        request->params.hasStream = true;
        EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    }
}

TEST_F(MemSnapshotHandlerTest, QueryDetailWithInvalidType) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.type = "invalid_type";
    requestPtr->params.id = 1;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryBlockDetailWithNonExistentId) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.type = "block";
    requestPtr->params.id = -99999;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventDetailWithNonExistentId) {
    QueryMemSnapshotDetailHandler handler;
    std::unique_ptr<MemSnapshotDetailRequest> requestPtr = std::make_unique<MemSnapshotDetailRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->params.type = "event";
    requestPtr->params.id = -99999;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_FALSE(result);
}

// ============== Combined Filter Tests ==============

TEST_F(MemSnapshotHandlerTest, QueryBlocksWithMultipleFilters) {
    QueryMemSnapshotBlockHandler handler;
    std::unique_ptr<MemSnapshotBlocksRequest> requestPtr = std::make_unique<MemSnapshotBlocksRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.eventType = "BLOCK";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 10;
    requestPtr->params.orderBy = "id";
    requestPtr->params.startEventIdx = 100;
    requestPtr->params.endEventIdx = 5000;
    requestPtr->params.minSize = 1024;
    requestPtr->params.maxSize = 1048576;
    requestPtr->params.filters["state"] = "allocated";

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

TEST_F(MemSnapshotHandlerTest, QueryEventsWithEventIdxRange) {
    QueryMemSnapshotEventHandler handler;
    std::unique_ptr<MemSnapshotEventsRequest> requestPtr = std::make_unique<MemSnapshotEventsRequest>();
    requestPtr->moduleName = MODULE_MEM_SCOPE;
    requestPtr->projectName = testDbPath;
    requestPtr->isTable = true;
    requestPtr->params.deviceId = "0";
    requestPtr->params.currentPage = 1;
    requestPtr->params.pageSize = 10;
    requestPtr->params.orderBy = "id";
    requestPtr->params.startEventIdx = 100;
    requestPtr->params.endEventIdx = 1000;

    bool result = handler.HandleRequest(std::move(requestPtr));
    EXPECT_TRUE(result);
}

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

#include "TimelineHandlerTestSupport.h"
#include "SearchAllSlicesHandler.h"
#include "SearchCountHandler.h"
#include "SearchSliceHandler.h"
#include "NsysQuery.h"
#include "NsysTraceDbWriter.h"
#include "../core/parser/NsysReportFixture.h"

namespace Dic::Module::Timeline::Test {
class SearchAllSlicesHandlerTest : public TimelineHandlerDatabaseTest {
  protected:
    std::unique_ptr<Protocol::SearchAllSlicesRequest> Request() {
        auto request = std::make_unique<Protocol::SearchAllSlicesRequest>();
        request->fileId = "request-file";
        request->params.rankId = "search";
        request->params.searchContent = "Mat";
        request->params.orderBy = "timestamp";
        request->params.order = "ascend";
        request->params.current = 1;
        request->params.pageSize = 1;
        return request;
    }
};

TEST_F(SearchAllSlicesHandlerTest, LoadsCacheFiltersAndReturnsPageWithSourceIdentity) {
    const auto path = AddDatabase("search");
    ASSERT_FALSE(path.empty());
    AddSlices("search");
    SearchAllSlicesHandler handler;
    auto request = Request();
    request->params.nameFilter = "GRAD";
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    const auto *response = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(response, nullptr);
    EXPECT_TRUE(response->result);
    EXPECT_EQ(response->body.count, 1U);
    EXPECT_EQ(response->body.dbPath, path);
    EXPECT_EQ(response->body.currentPage, 1U);
    ASSERT_EQ(response->body.searchAllSlices.size(), 1U);
    const auto &row = response->body.searchAllSlices[0];
    EXPECT_EQ(row.name, "MatMulGrad");
    EXPECT_EQ(row.id, "2");
    EXPECT_EQ(row.timestamp, 80U);
    EXPECT_EQ(row.fileId, "request-file");
    EXPECT_EQ(row.rankId, "search");
    EXPECT_TRUE(SearchSliceCacheManager::Instance().exists(SearchSliceCacheManager::makeKey("search", "", "Mat")));
}

TEST_F(SearchAllSlicesHandlerTest, SortsBeforePaginationAndUsesExplicitDatabasePath) {
    const auto path = AddDatabase("source");
    ASSERT_FALSE(path.empty());
    AddSlices("source");
    auto request = Request();
    request->params.dbPath = path;
    request->params.orderBy = "duration";
    request->params.order = "descend";
    SearchAllSlicesHandler handler;
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    const auto *response = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(response, nullptr);
    EXPECT_EQ(response->body.count, 2U);
    ASSERT_EQ(response->body.searchAllSlices.size(), 1U);
    EXPECT_EQ(response->body.searchAllSlices[0].name, "MatMulGrad");
    EXPECT_EQ(response->body.searchAllSlices[0].fileId, "request-file");
    EXPECT_EQ(response->body.dbPath, path);
}

TEST_F(SearchAllSlicesHandlerTest, ResolvesSearchHitsOnDerivedFtraceAndItsBaseline) {
    const auto cachePath = AddDatabase("build");
    ASSERT_FALSE(cachePath.empty());
    AddSlices("build");
    auto &manager = DataBaseManager::Instance();
    manager.ReleaseDatabaseByFileId(cachePath);
    const std::string sourceId = "source.db::msprof_ftrace";
    const std::string baselineId = sourceId + "::baseline:7";
    ASSERT_TRUE(manager.PublishDerivedTextTraceConnectionPool(sourceId, sourceId, cachePath));
    ASSERT_TRUE(manager.AliasDerivedTextTraceConnectionPool(baselineId, baselineId, sourceId));

    for (const auto &cardId : {sourceId, baselineId}) {
        SCOPED_TRACE(cardId);
        auto count = std::make_unique<Protocol::SearchCountRequest>();
        count->params.rankId = cardId;
        count->params.searchContent = "Mat";
        ASSERT_TRUE(SearchCountHandler().HandleRequest(std::move(count)));
        const auto *counts = session->Get<Protocol::SearchCountResponse>();
        ASSERT_NE(counts, nullptr);
        ASSERT_EQ(counts->body.countList.size(), 1U);
        EXPECT_EQ(counts->body.totalCount, 2U);
        const auto resultPath = counts->body.countList.front().dbPath;
        EXPECT_EQ(resultPath, cardId);

        auto slice = std::make_unique<Protocol::SearchSliceRequest>();
        slice->params.rankId = cardId;
        slice->params.dbPath = resultPath;
        slice->params.searchContent = "Mat";
        slice->params.index = 1;
        ASSERT_TRUE(SearchSliceHandler().HandleRequest(std::move(slice)));
        const auto *hit = session->Get<Protocol::SearchSliceResponse>();
        ASSERT_NE(hit, nullptr);
        EXPECT_EQ(hit->body.dbPath, cardId);
        EXPECT_EQ(hit->body.id, "1");

        auto page = Request();
        page->params.rankId = cardId;
        page->params.dbPath = cardId;
        ASSERT_TRUE(SearchAllSlicesHandler().HandleRequest(std::move(page)));
        const auto *hits = session->Get<Protocol::SearchAllSlicesResponse>();
        ASSERT_NE(hits, nullptr);
        EXPECT_EQ(hits->body.dbPath, cardId);
        ASSERT_EQ(hits->body.searchAllSlices.size(), 1U);
        EXPECT_EQ(hits->body.searchAllSlices.front().fileId, cardId);
    }
}

TEST_F(SearchAllSlicesHandlerTest, EmptySearchFallsBackToSqlAndReturnsZeroCount) {
    ASSERT_FALSE(AddDatabase("search").empty());
    AddSlices("search");
    auto request = Request();
    request->params.searchContent = "absent";
    SearchAllSlicesHandler handler;
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    const auto *response = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(response, nullptr);
    EXPECT_TRUE(response->result);
    EXPECT_EQ(response->body.count, 0U);
    EXPECT_TRUE(response->body.searchAllSlices.empty());
}

TEST_F(SearchAllSlicesHandlerTest, LockRangeLimitsSearchAndBypassesTheCache) {
    ASSERT_FALSE(AddDatabase("search").empty());
    AddSlices("search");
    auto request = Request();
    Protocol::Metadata metadata;
    metadata.rankId = "search";
    metadata.pid = "10";
    metadata.tid = "11";
    metadata.metaType = "TEXT";
    metadata.lockStartTime = 10;
    metadata.lockEndTime = 45;
    request->params.metadataList = {metadata};
    SearchAllSlicesHandler handler;
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    const auto *response = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(response, nullptr);
    EXPECT_EQ(response->body.count, 1U);
    ASSERT_EQ(response->body.searchAllSlices.size(), 1U);
    EXPECT_EQ(response->body.searchAllSlices[0].name, "MatMul");
    EXPECT_EQ(SearchSliceCacheManager::Instance().size(), 0U);
}

class NsysLockedSearchTest : public TimelineHandlerDatabaseTest {
  protected:
    const std::string rank = "nsys-report";
    const std::string gpu = "g:" + std::to_string(NsysTest::PID) + ":0:1";
    static constexpr uint64_t origin = NsysTest::KERNEL_START - 120;

    void SetUp() override {
        ASSERT_NO_FATAL_FAILURE(TimelineHandlerDatabaseTest::SetUp());
        using namespace NsysTest;
        const auto annotation = Envelope(59, 102,
            Number(1, 59) + Number(2, KERNEL_START - 101) + Blob(7, "training phase") + Number(9, TID) +
                Number(10, KERNEL_START + 11));
        const auto report = directory / "locked.nsys-rep";
        std::ofstream(report, std::ios::binary) << Report(Block(Message(Events() + annotation)));
        const auto path = (directory / "timeline.db").string();
        std::recursive_mutex mutex;
        TextTraceDatabase db(mutex);
        std::string error;
        ASSERT_TRUE(db.OpenDb(path, true));
        ASSERT_TRUE(NsysTraceDbWriter::Write(report.string(), db, {}, error)) << error;
        TrackInfoManager::Instance().UpdateTrackIdMap(rank, db.QueryAllThreadMap());
        db.CloseDb();
        ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(
            rank, rank, path, {}, ProjectTypeEnum::NSYS_REP));
        TraceTime::Instance().RegisterRelativeCard(rank, origin, KERNEL_END);
    }

    void CheckHits(const std::vector<Protocol::Metadata> &lanes, const std::string &keyword,
        const std::vector<std::string> &expectedIds, const std::string &tid, const std::string &metaType) {
        SCOPED_TRACE(lanes.front().tid + " / " + keyword);
        auto count = std::make_unique<Protocol::SearchCountRequest>();
        count->params.rankId = rank;
        count->params.searchContent = keyword;
        count->params.metadataList = lanes;
        ASSERT_TRUE(SearchCountHandler().HandleRequest(std::move(count)));
        const auto *counts = session->Get<Protocol::SearchCountResponse>();
        ASSERT_NE(counts, nullptr);
        EXPECT_EQ(counts->body.totalCount, expectedIds.size());

        auto list = std::make_unique<Protocol::SearchAllSlicesRequest>();
        list->params.rankId = rank;
        list->params.dbPath = rank;
        list->params.searchContent = keyword;
        list->params.metadataList = lanes;
        list->params.orderBy = "timestamp";
        list->params.order = "ascend";
        list->params.current = 1;
        list->params.pageSize = 10;
        ASSERT_TRUE(SearchAllSlicesHandler().HandleRequest(std::move(list)));
        const auto *results = session->Get<Protocol::SearchAllSlicesResponse>();
        ASSERT_NE(results, nullptr);
        EXPECT_EQ(results->body.count, expectedIds.size());
        const auto rows = results->body.searchAllSlices;
        ASSERT_EQ(rows.size(), expectedIds.size());
        for (size_t i = 0; i < rows.size(); ++i) {
            SCOPED_TRACE(i);
            EXPECT_EQ(rows[i].id, expectedIds[i]);
            EXPECT_EQ(rows[i].timestamp, NsysTest::KERNEL_START - origin);
            EXPECT_EQ(rows[i].duration, NsysTest::KERNEL_END - NsysTest::KERNEL_START);
            EXPECT_EQ(rows[i].pid, gpu);
            EXPECT_EQ(rows[i].tid, tid);
            EXPECT_EQ(rows[i].metaType, metaType);
            auto jump = std::make_unique<Protocol::SearchSliceRequest>();
            jump->params.rankId = rank;
            jump->params.dbPath = rank;
            jump->params.searchContent = keyword;
            jump->params.metadataList = lanes;
            jump->params.index = i + 1;
            ASSERT_TRUE(SearchSliceHandler().HandleRequest(std::move(jump)));
            const auto *hit = session->Get<Protocol::SearchSliceResponse>();
            ASSERT_NE(hit, nullptr);
            EXPECT_EQ(hit->body.id, rows[i].id);
            EXPECT_EQ(hit->body.startTime, rows[i].timestamp);
            EXPECT_EQ(hit->body.duration, rows[i].duration);
            EXPECT_EQ(hit->body.pid, rows[i].pid);
            EXPECT_EQ(hit->body.tid, rows[i].tid);
            EXPECT_EQ(hit->body.metaType, rows[i].metaType);
        }
    }
};

TEST_F(NsysLockedSearchTest, OverviewSearchUsesContextCategoryAndOneHitPerSourceEvent) {
    const uint64_t end = NsysTest::KERNEL_END - origin;
    const Protocol::Metadata streams{"all-streams", gpu, NSYS_ALL_STREAMS, rank, 0, end};
    const Protocol::Metadata kernels{"all-kernels", gpu, NSYS_ALL_STREAMS, rank, 0, end};
    const Protocol::Metadata memory{"all-memory", gpu, NSYS_ALL_STREAMS, rank, 0, end};
    const Protocol::Metadata physical{"2", gpu, "TEXT", rank, 0, end};
    CheckHits({streams}, "elementwise", {"2"}, "2", "TEXT");
    CheckHits({kernels}, "elementwise", {"2"}, "2", "TEXT");
    CheckHits({streams, kernels, physical}, "elementwise", {"2"}, "2", "TEXT");
    CheckHits({memory}, "CUDA mem", {"3", "4"}, "2", "TEXT");
    CheckHits({memory}, "elementwise", {}, "", "");
    const std::string otherContext = "g:" + std::to_string(NsysTest::PID) + ":0:2";
    CheckHits({{"all-kernels", otherContext, NSYS_ALL_STREAMS, rank, 0, end}}, "elementwise", {}, "", "");
    CheckHits({{"all-kernels", gpu, NSYS_ALL_STREAMS, rank, 0, end - 1}, memory}, "elementwise", {}, "", "");
    CheckHits({{"all-kernels", gpu, NSYS_ALL_STREAMS, rank, 1, end}, physical}, "elementwise", {"2"}, "2", "TEXT");
}

TEST_F(NsysLockedSearchTest, ProjectedNvtxSearchUsesGpuRangeAndLaneForNavigation) {
    const Protocol::Metadata projection{
        "all-nvtx:0", gpu, NSYS_GPU_NVTX, rank, NsysTest::KERNEL_START - origin, NsysTest::KERNEL_END - origin};
    CheckHits({projection, projection}, "training phase", {"6"}, "all-nvtx:0", NSYS_GPU_NVTX);
    auto stream = projection;
    stream.tid = "stream-nvtx:0";
    CheckHits({stream}, "training phase", {"6"}, stream.tid, NSYS_GPU_NVTX);
    CheckHits({projection, stream}, "training phase", {"6"}, stream.tid, NSYS_GPU_NVTX);
}

TEST_F(SearchAllSlicesHandlerTest, ReportsValidationConnectionAndSqlFallbackErrors) {
    SearchAllSlicesHandler handler;
    auto request = Request();
    request->params.pageSize = 0;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
    ExpectFailure<Protocol::SearchAllSlicesResponse>(ErrorCode::PARAMS_ERROR);
    ResetResponse();
    EXPECT_FALSE(handler.HandleRequest(Request()));
    ExpectFailure<Protocol::SearchAllSlicesResponse>(ErrorCode::CONNECT_DATABASE_FAILED);
    ResetResponse();
    ASSERT_FALSE(AddDatabase("search").empty());
    Exec("search", "DROP TABLE slice;");
    EXPECT_FALSE(handler.HandleRequest(Request()));
    ExpectFailure<Protocol::SearchAllSlicesResponse>(ErrorCode::QUERY_SLICE_DETAIL_FAILED);
}

TEST_F(SearchAllSlicesHandlerTest, RefreshesExistingCacheWhenTheSourceChangesAndKeepsPartialResultCount) {
    ASSERT_FALSE(AddDatabase("search").empty());
    AddSlices("search");
    SearchAllSlicesHandler handler;
    EXPECT_TRUE(handler.HandleRequest(Request()));
    const auto *first = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(first, nullptr);
    EXPECT_EQ(first->body.count, 2U);
    ResetResponse();
    Exec("search", "UPDATE slice SET name='Renamed' WHERE id=2;");
    EXPECT_TRUE(handler.HandleRequest(Request()));
    const auto *refreshed = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(refreshed, nullptr);
    EXPECT_EQ(refreshed->body.count, 1U);
    ASSERT_EQ(refreshed->body.searchAllSlices.size(), 1U);
    EXPECT_EQ(refreshed->body.searchAllSlices[0].name, "MatMul");
    ResetResponse();
    Exec("search", "DROP TABLE thread;");
    EXPECT_TRUE(handler.HandleRequest(Request()));
    const auto *partial = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(partial, nullptr);
    EXPECT_TRUE(partial->result);
    EXPECT_EQ(partial->body.count, 1U);
    EXPECT_TRUE(partial->body.searchAllSlices.empty());
}
TEST_F(SearchAllSlicesHandlerTest, ReturnsSqlRowsWhenTheCacheCannotReadRowIds) {
    const auto path = AddDatabase("search");
    ASSERT_FALSE(path.empty());
    AddSlices("search");
    Exec("search",
        "ALTER TABLE slice RENAME TO original_slice;"
        "CREATE TABLE slice(id INTEGER PRIMARY KEY,name TEXT,timestamp INTEGER,duration INTEGER,"
        "end_time INTEGER,depth INTEGER,track_id INTEGER) WITHOUT ROWID;"
        "INSERT INTO slice SELECT id,name,timestamp,duration,end_time,depth,track_id FROM original_slice;");
    auto database = DataBaseManager::Instance().GetTraceDatabaseByRankId("search");
    ASSERT_NE(database, nullptr);
    LightSliceCache unavailableCache;
    EXPECT_FALSE(database->LoadSliceCache(unavailableCache, Request()->params, 100));
    SearchAllSlicesHandler handler;
    EXPECT_TRUE(handler.HandleRequest(Request()));
    const auto *response = session->Get<Protocol::SearchAllSlicesResponse>();
    ASSERT_NE(response, nullptr);
    EXPECT_TRUE(response->result);
    EXPECT_EQ(response->body.count, 2U);
    EXPECT_EQ(response->body.currentPage, 1U);
    EXPECT_EQ(response->body.pageSize, 1U);
    EXPECT_EQ(response->body.dbPath, path);
    ASSERT_EQ(response->body.searchAllSlices.size(), 1U);
    EXPECT_EQ(response->body.searchAllSlices[0].id, "1");
    EXPECT_EQ(response->body.searchAllSlices[0].name, "MatMul");
    EXPECT_EQ(response->body.searchAllSlices[0].timestamp, 20U);
    EXPECT_EQ(response->body.searchAllSlices[0].fileId, "request-file");
}

TEST_F(SearchAllSlicesHandlerTest, ReportsLockRangeSqlFailureWithoutCreatingCache) {
    ASSERT_FALSE(AddDatabase("search").empty());
    AddSlices("search");
    Exec("search", "DROP TABLE slice;");
    auto request = Request();
    Protocol::Metadata metadata;
    metadata.rankId = "search";
    metadata.pid = "10";
    metadata.tid = "11";
    metadata.metaType = "TEXT";
    metadata.lockStartTime = 10;
    metadata.lockEndTime = 45;
    request->params.metadataList = {metadata};
    SearchAllSlicesHandler handler;
    EXPECT_FALSE(handler.HandleRequest(std::move(request)));
    ExpectFailure<Protocol::SearchAllSlicesResponse>(ErrorCode::QUERY_SLICE_DETAIL_FAILED);
    EXPECT_EQ(SearchSliceCacheManager::Instance().size(), 0U);
}
} // namespace Dic::Module::Timeline::Test

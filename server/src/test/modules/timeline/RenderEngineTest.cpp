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
#include <chrono>
#include <cstdio>
#include <set>
#include <tuple>
#include <utility>
#include <gtest/gtest.h>
#include "DataEngine.h"
#include "TrackInfoManager.h"
#include "CacheManager.h"
#include "RenderEngine.h"
#include "DominQuery.h"
#include "BaselineManager.h"
#include "TestSuit.h"
#include "TextTraceDatabase.h"
#include "TextRepository.h"
#include "NsysQuery.h"
#include "NsysTraceDbWriter.h"
#include "core/parser/NsysReportFixture.h"

using namespace Dic::Module::Timeline;
class RenderEngineTest : public ::testing::Test {
  protected:
    bool CreateEmptyTextTraceDatabase(const std::string &path) {
        // Slice details are supplied by the test mock; only the trace source and sibling communication data are needed.
        std::recursive_mutex mutex;
        TextTraceDatabase database(mutex);
        return database.OpenDb(path, false) && database.CreateTable();
    }

    void SetUp() override {
        Dic::Module::Global::BaselineManager::Instance().Reset();
        DataBaseManager::Instance().Clear();
        TrackInfoManager::Instance().Reset();
        CacheManager::Instance().ClearAll();
    }

    void TearDown() override {
        DataBaseManager::Instance().Clear();
        for (const auto &path : tempDbPaths) {
            for (const auto &suffix : {"", "-shm", "-wal"}) {
                const std::string file = path + suffix;
                std::remove(file.c_str());
            }
        }
        for (const auto &path : tempDirs) {
            try {
                fs::remove_all(path);
            } catch (const fs::filesystem_error &) {
                // The database manager has already released all handles. Leave cleanup failures to the OS temp area.
            }
        }
        TrackInfoManager::Instance().Reset();
        CacheManager::Instance().ClearAll();
        Dic::Module::Global::BaselineManager::Instance().Reset();
    }

    std::vector<std::string> tempDbPaths;
    std::vector<std::string> tempDirs;
};

class SingleRankCommunicationRenderEngineTest : public RenderEngineTest,
                                                public ::testing::WithParamInterface<DataType> {};

/**
 * 根据时间点查询算子，名字存在，但没有算子信息
 */
TEST_F(RenderEngineTest, TestFindSliceByTimePointNormal) {
    const uint64_t expectTrackId = 8;
    const uint64_t expectId = 70;
    const uint32_t expectDepth = 2;
    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceByTimepointAndName(
            const SliceQuery &sliceQuery, CompeteSliceDomain &competeSliceDomain) override {
            competeSliceDomain.trackId = expectTrackId;
            competeSliceDomain.id = expectId;
            competeSliceDomain.depth = expectDepth;
            return true;
        }
    };
    RenderEngine renderEngine;
    std::shared_ptr<DataEngineMock> dataEngineMock = std::make_unique<DataEngineMock>();
    renderEngine.SetDataEngineInterface(dataEngineMock);
    CompeteSliceDomain slice = renderEngine.FindSliceByTimePoint("", "", 0, "TEXT");
    EXPECT_EQ(slice.depth, expectDepth);
}

/**
 * 根据时间点查询算子，查询返回 false，打印日志中的特殊字符转义
 */
TEST_F(RenderEngineTest, TestFindSliceByTimePointTypeWrong) {
    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceByTimepointAndName(
            const SliceQuery &sliceQuery, CompeteSliceDomain &competeSliceDomain) override {
            return false;
        }
    };
    RenderEngine renderEngine;
    std::shared_ptr<DataEngineMock> dataEngineMock = std::make_unique<DataEngineMock>();
    renderEngine.SetDataEngineInterface(dataEngineMock);
    CompeteSliceDomain slice = renderEngine.FindSliceByTimePoint("", "AAA\n%\t\\", 0, "TEXT");
}

TEST_F(RenderEngineTest, QueryThreadDetailUsesPersistedDepthForSelfTime) {
    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceDetailInfo(const SliceQuery &sliceQuery, CompeteSliceDomain &competeSliceDomain) override {
            competeSliceDomain.id = 1;
            competeSliceDomain.timestamp = 0;
            competeSliceDomain.endTime = 100;
            competeSliceDomain.depth = 4;
            competeSliceDomain.name = "parent";
            return true;
        }

        void QuerySimpleSliceWithOutNameByTrackId(
            const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            EXPECT_EQ(sliceQuery.startTime, 0);
            EXPECT_EQ(sliceQuery.endTime, UINT64_MAX);
            sliceVec = {
                SliceDomain{1, 0, 100, 4, ""},
                SliceDomain{2, 10, 120, 5, ""},
                SliceDomain{3, 50, 70, 5, ""},
                SliceDomain{4, 60, 65, 6, ""},
            };
        }
    };

    RenderEngine renderEngine;
    std::shared_ptr<DataEngineMock> dataEngineMock = std::make_unique<DataEngineMock>();
    renderEngine.SetDataEngineInterface(dataEngineMock);
    ThreadDetailParams request;
    request.id = "1";
    request.metaType = "TEXT";
    request.rankId = "0";
    UnitThreadDetailBody response;

    renderEngine.QueryThreadDetail(request, response, 8);

    EXPECT_EQ(response.data.duration, 100);
    EXPECT_EQ(response.data.selfTime, 10);
}

TEST_F(RenderEngineTest, QueryFlowCategoryEventsKeepsDbRepositoryDepth) {
    class DataEngineMock : public DataEngine {
      public:
        void QueryFlowPointByCategory(const FlowQuery &, std::vector<FlowPoint> &flowPointVec) override {
            FlowPoint startPoint;
            startPoint.id = 1;
            startPoint.flowId = "persisted_depth_flow";
            startPoint.trackId = 10;
            startPoint.timestamp = 10;
            startPoint.type = Protocol::LINE_START;
            startPoint.depth = 4;
            startPoint.rankId = "rank0";
            flowPointVec.emplace_back(startPoint);

            FlowPoint endPoint;
            endPoint.id = 2;
            endPoint.flowId = "persisted_depth_flow";
            endPoint.trackId = 20;
            endPoint.timestamp = 20;
            endPoint.type = Protocol::LINE_END;
            endPoint.depth = 7;
            endPoint.rankId = "rank0";
            flowPointVec.emplace_back(endPoint);
        }

        void QuerySimpleSliceWithOutNameByTrackId(const SliceQuery &, std::vector<SliceDomain> &) override {
            ADD_FAILURE() << "DB flow points must not trigger TEXT depth resolution";
        }
    };

    TrackInfoManager::Instance().UpdateTrackIdMap(
        "rank0", {{10, {"thread0", "process0"}}, {20, {"thread1", "process1"}}});
    RenderEngine renderEngine;
    renderEngine.SetDataEngineInterface(std::make_shared<DataEngineMock>());
    FlowCategoryEventsParams params;
    params.rankId = "rank0";
    params.category = "test_flow";
    params.startTime = 0;
    params.endTime = 100;
    std::vector<std::unique_ptr<UnitSingleFlow>> flowDetailList;

    ASSERT_TRUE(renderEngine.QueryFlowCategoryEvents(params, 0, flowDetailList));

    ASSERT_EQ(flowDetailList.size(), 1);
    EXPECT_EQ(flowDetailList[0]->from.depth, 4);
    EXPECT_EQ(flowDetailList[0]->to.depth, 7);
}

class NsysRenderTest : public NsysTest::NsysReportFileFixture {
  protected:
    const std::string rank = "report";
    const std::string file = "report-file";
    void Publish(const std::string &events) {
        using namespace NsysTest;
        Write(Report(NsysTest::Block(Message(events))));
        std::recursive_mutex mutex;
        TextTraceDatabase db(mutex);
        std::string error;
        ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
        ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
        TrackInfoManager::Instance().UpdateTrackIdMap(rank, db.QueryAllThreadMap());
        db.CloseDb();
        ASSERT_TRUE(DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(
            file, rank, databasePath.u8string(), {}, Dic::ProjectTypeEnum::NSYS_REP));
    }
    Dic::document_t SliceArgs(const std::string &id) const {
        TextRepository repo;
        SliceQuery query;
        query.rankId = rank;
        query.sliceId = id;
        CompeteSliceDomain detail;
        EXPECT_TRUE(repo.QuerySliceDetailInfo(query, detail));
        Dic::document_t doc;
        doc.Parse(detail.args.c_str());
        EXPECT_TRUE(doc.IsObject());
        return doc;
    }
    void TearDown() override {
        DataBaseManager::Instance().Clear();
        TrackInfoManager::Instance().Reset();
        NsysReportFileFixture::TearDown();
    }
};

TEST_F(NsysRenderTest, GroupsHardwareAndThreadsByOwnerWithoutChangingLeafQueryIds) {
    using namespace NsysTest;
    ASSERT_NO_FATAL_FAILURE(Publish(Events()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->ExecSql("UPDATE nsys_track_meta SET process_name='python3';"
                            "UPDATE nsys_track_meta SET thread_name='worker' WHERE track_id=1;"));
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    EXPECT_EQ(tree[0]->metaData.processName, "Processes");
    ASSERT_EQ(tree[0]->children.size(), 1u);
    const auto &owner = *tree[0]->children[0];
    EXPECT_EQ(owner.metaData.processName, "[161] python3");
    ASSERT_EQ(owner.children.size(), 2u);
    const auto &gpu = *owner.children[0];
    EXPECT_EQ(gpu.metaData.processName, "CUDA Hardware (GPU 0)");
    EXPECT_EQ(gpu.metaData.label, "GPU");
    ASSERT_EQ(gpu.children.size(), 4u);
    const auto &overview = *gpu.children[0];
    EXPECT_EQ(overview.metaData.threadName, "[All Streams]");
    EXPECT_EQ(overview.metaData.metaType, NSYS_ALL_STREAMS);
    EXPECT_EQ(overview.metaData.threadId, "all-streams");
    EXPECT_TRUE(overview.children.empty());
    EXPECT_EQ(overview.metaData.nsysSourceThreadId, "2");
    EXPECT_EQ(overview.metaData.processId, "g:" + std::to_string(PID) + ":0:1");
    EXPECT_EQ(gpu.children[1]->metaData.threadId, "all-kernels");
    EXPECT_EQ(gpu.children[2]->metaData.threadId, "all-memory");
    const auto &sync = gpu.children[3]->metaData;
    EXPECT_EQ(sync.nsysTrackKind, "gpu_sync_source");
    EXPECT_EQ(sync.threadName, "Synchronization (Stream 7)");
    EXPECT_EQ(sync.threadId, "3");
    EXPECT_EQ(sync.processId, overview.metaData.processId);
    const auto &threads = *owner.children[1];
    EXPECT_EQ(threads.metaData.processName, "Threads");
    ASSERT_EQ(threads.children.size(), 1u);
    const auto &thread = *threads.children[0];
    EXPECT_EQ(thread.metaData.processName, "[161] worker");
    ASSERT_EQ(thread.children.size(), 1u);
    const auto &api = thread.children[0]->metaData;
    EXPECT_EQ(api.threadName, "CUDA API");
    EXPECT_EQ(api.processId, "h:" + std::to_string(PID));
    EXPECT_EQ(api.threadId, "1");
}

TEST_F(NsysRenderTest, OrdersExistingProcessesByCpuAndTraceShare) {
    using namespace NsysTest;
    const auto host = [](uint64_t owner, uint64_t apiClass, uint64_t start) {
        return Envelope(48, 108,
            Number(1, start) + Number(2, start + 1) + Number(6, apiClass) + Number(7, 0) +
                Number(13, (owner << 24) + owner));
    };
    const auto metadata = [](uint64_t owner, uint64_t type) {
        return Envelope(type, 102, Number(1, type) + Number(2, 10) + Number(9, (owner << 24) + owner) + Number(13, 1));
    };
    const auto sync = Envelope(106, 107,
        Number(1, 10) + Number(2, 20) + Number(4, 0) + Number(5, 1) + Number(6, 7) + Number(8, 162ULL << 24) +
            Blob(105, Number(4, 3)));
    // 163 has all CPU activity. 164 has three trace events including NVTX names, 161 has two.
    // Synchronizations do not increase 162's trace share. Metadata alone does not create a process.
    ASSERT_NO_FATAL_FAILURE(Publish(host(161, 1, 1) + host(161, 1, 5) + sync + sync + sync + sync + host(163, 27, 50) +
        host(163, 27, 5) + host(164, 1, 10) + metadata(164, 75) + metadata(164, 76) + metadata(165, 75)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    std::vector<std::string> processes;
    for (const auto &owner : tree.front()->children) {
        processes.push_back(owner->metaData.processName);
    }
    const std::vector<std::string> expected{"[163] Process", "[164] Process", "[161] Process", "[162] Process"};
    EXPECT_EQ(processes, expected);
}

namespace {
std::string MixedHostActivities() {
    using namespace NsysTest;
    const auto api = [](uint64_t kind, uint64_t tid, uint64_t start, uint64_t end) {
        return Envelope(48, 108, Number(1, start) + Number(2, end) + Number(6, kind) + Number(7, 0) + Number(13, tid));
    };
    const auto range = [](uint64_t domain, uint64_t start, uint64_t end) {
        return Envelope(59, 102,
            Number(1, 59) + Number(2, start) + Blob(7, "phase") + Number(9, TID) + Number(10, end) +
                Number(13, domain));
    };
    const auto domainName = [](uint64_t domain, const char *name) {
        return Envelope(75, 102, Number(1, 75) + Number(2, 80) + Blob(7, name) + Number(9, TID) + Number(13, domain));
    };
    const auto kernel = Envelope(79, 107,
        Number(1, 210) + Number(2, 220) + Number(4, 0) + Number(5, 1) + Number(6, 7) + Number(8, PID) +
            Blob(101, Number(1, 2) + Number(2, 1)));
    return api(1, TID, 100, 115) + api(27, TID, 112, 130) + range(0, 126, 148) + range(1, 160, 165) +
        range(2, 161, 170) + range(17, 164, 171) + api(27, TID + 1, 186, 195) + domainName(1, "NCCL") +
        domainName(2, "CCCL") + kernel + api(27, TID + (1ULL << 24), 230, 235) + api(27, PID, 102, 110);
}

std::string MultiContextEvents() {
    using namespace NsysTest;
    const auto sync = [](uint64_t pid, uint32_t device, uint32_t context, uint32_t stream, uint64_t start) {
        return Envelope(106, 107,
            Number(1, start) + Number(2, start + 5) + Number(4, device) + Number(5, context) + Number(6, stream) +
                Number(8, pid) + Blob(105, Number(4, 3)));
    };
    return sync(PID, 0, 1, 7, 100) + sync(PID, 0, 2, 7, 120) + sync(PID, 0, 1, UINT32_MAX, 140) +
        sync(PID, 1, 1, 7, 160) + sync(PID + (1u << 24), 0, 1, 7, 180);
}
} // namespace

TEST_F(NsysRenderTest, KeepsHostLanesUnderTheOriginatingThreadAndOrdersNamedDomains) {
    ASSERT_NO_FATAL_FAILURE(Publish(MixedHostActivities()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    ASSERT_EQ(tree[0]->children.size(), 2u);
    const auto &owner = *tree[0]->children.front();
    ASSERT_EQ(owner.children.size(), 2u);
    const auto &threads = *owner.children.back();
    ASSERT_EQ(threads.metaData.processName, "Threads");
    ASSERT_EQ(threads.children.size(), 3u);
    const auto &main = *threads.children.front();
    EXPECT_EQ(main.metaData.processName, "[161] Thread");
    std::vector<std::string> names;
    std::set<std::string> laneIds;
    for (const auto &lane : main.children) {
        names.push_back(lane->metaData.threadName);
        laneIds.insert(lane->metaData.threadId);
        EXPECT_EQ(lane->metaData.nsysTrackKind == "cuda_api", lane->metaData.threadName == "CUDA API");
        EXPECT_EQ(lane->metaData.processId, "h:" + std::to_string(NsysTest::PID));
    }
    EXPECT_EQ(laneIds.size(), 6u);
    EXPECT_EQ(names,
        (std::vector<std::string>{"OS runtime libraries", "NVTX", "CCCL", "NCCL", "NVTX (Domain 17)", "CUDA API"}));
    const auto &worker = *threads.children[1];
    EXPECT_EQ(worker.metaData.processName, "[162] Thread");
    ASSERT_EQ(worker.children.size(), 1u);
    EXPECT_EQ(worker.children[0]->metaData.threadName, "OS runtime libraries");
    EXPECT_EQ(laneIds.count(worker.children[0]->metaData.threadId), 0u);
    EXPECT_EQ(threads.children.back()->metaData.processName, "[0] Thread");
}

TEST_F(NsysRenderTest, RanksThreadsByActivityWithinTheProcessBeforeTid) {
    using namespace NsysTest;
    const auto host = [](uint64_t tid, uint64_t apiClass, uint64_t start) {
        return Envelope(
            48, 108, Number(1, start) + Number(2, start + 1) + Number(6, apiClass) + Number(7, 0) + Number(13, tid));
    };
    // The worker owns two of three API calls. A second worker owns the only CPU running interval.
    ASSERT_NO_FATAL_FAILURE(Publish(host(TID, 1, 10) + host(TID + 1, 27, 10) + host(TID + 2, 1, 20) +
        host(TID + 2, 1, 30) + host(TID + 3, 27, 10) + host(TID + 3, 27, 40)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    const auto &threads = tree.at(0)->children.at(0)->children.at(0)->children;
    ASSERT_EQ(threads.size(), 4u);
    EXPECT_EQ(threads[0]->metaData.processName, "[164] Thread");
    EXPECT_EQ(threads[1]->metaData.processName, "[163] Thread");
    EXPECT_EQ(threads[2]->metaData.processName, "[161] Thread");
    EXPECT_EQ(threads[3]->metaData.processName, "[162] Thread");
}

TEST_F(NsysRenderTest, ProcessRuntimeBoundariesDoNotCreateAnEmptyThread) {
    using namespace NsysTest;
    const auto marker = [](uint64_t kind, uint64_t time) {
        return Envelope(48, 108, Number(1, time) + Number(2, time) + Number(6, kind) + Number(7, 0) + Number(13, PID));
    };
    ASSERT_NO_FATAL_FAILURE(Publish(marker(31, 10) + Events() + marker(32, KERNEL_END + 100)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    ASSERT_EQ(tree.front()->children.size(), 1u);
    const auto &owner = *tree.front()->children.front();
    ASSERT_EQ(owner.children.size(), 2u);
    const auto &threads = *owner.children.back();
    ASSERT_EQ(threads.metaData.processName, "Threads");
    ASSERT_EQ(threads.children.size(), 1u);
    EXPECT_EQ(threads.children.front()->metaData.processName, "[161] Thread");
    uint64_t start = 0;
    uint64_t end = 0;
    ASSERT_TRUE(db->QueryExtremumTimestamp(start, end));
    EXPECT_EQ(start, 10u);
    EXPECT_EQ(end, KERNEL_END + 100);
}

TEST_F(NsysRenderTest, HostSliceDetailsUseThreadIdentityAndResolveNvtxDomains) {
    ASSERT_NO_FATAL_FAILURE(Publish(MixedHostActivities()));
    auto os = SliceArgs("2");
    ASSERT_TRUE(os.HasMember("globalTid"));
    EXPECT_EQ(os["globalTid"].GetUint64(), NsysTest::TID);
    ASSERT_TRUE(os.HasMember("eventClass"));
    EXPECT_EQ(os["eventClass"].GetUint64(), 27u);
    EXPECT_FALSE(os.HasMember("streamId"));
    auto namedRange = SliceArgs("4");
    ASSERT_TRUE(namedRange.HasMember("domainId"));
    EXPECT_EQ(namedRange["domainId"].GetUint64(), 1u);
    EXPECT_EQ(Dic::JsonUtil::GetString(namedRange, "domainName"), "NCCL");
    EXPECT_FALSE(namedRange.HasMember("streamId"));
    auto defaultRange = SliceArgs("3");
    ASSERT_TRUE(defaultRange.HasMember("domainId"));
    EXPECT_EQ(defaultRange["domainId"].GetUint64(), 0u);
    EXPECT_FALSE(defaultRange.HasMember("domainName"));
}

TEST_F(NsysRenderTest, SummariesMergeOverlappingChildIntervalsAndRespectTheGroupAndTimeWindow) {
    using namespace NsysTest;
    ASSERT_NO_FATAL_FAILURE(Publish(MixedHostActivities()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    const auto pid = std::to_string(PID);
    using Intervals = std::vector<std::pair<uint64_t, uint64_t>>;
    const auto check = [&](const std::string &group, const char *type, uint64_t from, uint64_t to,
                           const Intervals &expected) {
        SCOPED_TRACE(group);
        Dic::Protocol::UnitThreadTracesSummaryParams params;
        params.cardId = rank;
        params.processId = group;
        params.metaType = type;
        params.startTime = from;
        params.endTime = to;
        Dic::Protocol::UnitThreadTracesSummaryBody body;
        ASSERT_TRUE(db->QueryThreadTracesSummary(params, body, 90));
        Intervals intervals;
        for (const auto &item : body.data) {
            intervals.emplace_back(item.startTime, item.duration);
        }
        EXPECT_EQ(intervals, expected);
    };
    check("processes", "NSYS_GROUP", 0, 150, {{10, 48}, {70, 11}, {96, 9}, {120, 10}, {140, 5}});
    check("process:" + pid, "NSYS_GROUP", 0, 150, {{10, 48}, {70, 11}, {96, 9}, {120, 10}});
    check("threads:" + pid, "NSYS_GROUP", 0, 150, {{10, 48}, {70, 11}, {96, 9}});
    check("thread:" + std::to_string(TID), "NSYS_GROUP", 65, 85, {{70, 11}});
    check("thread:" + std::to_string(TID), "NSYS_GROUP", 25, 75, {{25, 33}, {70, 5}});
    check("gpu:" + pid + ":0", "NSYS_GPU", 0, 150, {{120, 10}});
}

TEST_F(NsysRenderTest, DisambiguatesEqualStreamIdsAcrossContextsAndSeparatesSynchronization) {
    ASSERT_NO_FATAL_FAILURE(Publish(MultiContextEvents()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    ASSERT_EQ(tree[0]->children.size(), 2u);
    const auto &owner = *tree[0]->children[0];
    EXPECT_EQ(owner.metaData.processName, "[161] Process");
    ASSERT_EQ(owner.children.size(), 2u);
    const auto &contexts = owner.children[0]->children;
    ASSERT_EQ(contexts.size(), 2u);
    EXPECT_EQ(contexts[0]->metaData.processName, "Context 1");
    EXPECT_EQ(contexts[1]->metaData.processName, "Context 2");
    ASSERT_EQ(contexts[0]->children.size(), 2u);
    ASSERT_EQ(contexts[1]->children.size(), 1u);
    EXPECT_EQ(contexts[0]->children[0]->metaData.threadName, "Synchronization (Stream 7)");
    EXPECT_EQ(contexts[1]->children[0]->metaData.threadName, "Synchronization (Stream 7)");
    EXPECT_EQ(contexts[0]->children[0]->metaData.nsysTrackKind, "gpu_sync");
    EXPECT_EQ(contexts[0]->children[1]->metaData.threadName, "Synchronization");
}

TEST_F(NsysRenderTest, CountsOnlyStreamsWithGpuWorkPerContext) {
    using namespace NsysTest;
    const auto work = [](uint64_t context, uint64_t stream) {
        return Envelope(79, 107,
            Number(1, 180) + Number(2, 200) + Number(4, 0) + Number(5, context) + Number(6, stream) + Number(8, PID) +
                Blob(101, Number(1, 2)));
    };
    // Context 1 also has a wait-only stream and a context fence. Neither should create a visible stream.
    ASSERT_NO_FATAL_FAILURE(Publish(MultiContextEvents() + work(1, 8) + work(2, 7) + work(2, 12)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    const auto &contexts = tree.at(0)->children.at(0)->children.at(0)->children;
    ASSERT_EQ(contexts.size(), 2u);
    const auto &single = contexts[0]->children;
    ASSERT_EQ(single.size(), 4u);
    EXPECT_EQ(single[0]->metaData.nsysSourceThreadId, "6");
    EXPECT_EQ(single[1]->metaData.threadId, "all-kernels");
    EXPECT_EQ(single[2]->metaData.nsysTrackKind, "gpu_sync_source");
    EXPECT_EQ(single[3]->metaData.nsysTrackKind, "gpu_sync_source");
    const auto &multi = contexts[1]->children;
    ASSERT_EQ(multi.size(), 4u);
    EXPECT_TRUE(multi[0]->metaData.nsysSourceThreadId.empty());
    ASSERT_EQ(multi[0]->children.size(), 1u);
    EXPECT_EQ(multi[0]->children[0]->metaData.threadId, "all-kernels");
    EXPECT_EQ(multi[1]->metaData.threadName, "Stream 7");
    EXPECT_EQ(multi[2]->metaData.threadName, "Stream 12");
    EXPECT_EQ(multi[3]->metaData.nsysTrackKind, "gpu_sync_source");
}

TEST_F(NsysRenderTest, AllStreamsProjectsOnlyTheRequestedContextAndCategoryWithRealEventIdentities) {
    using namespace NsysTest;
    const auto kernel = [](uint64_t pid, int device, int context, int stream) {
        return Envelope(79, 107,
            Number(1, 180) + Number(2, 200) + Number(4, device) + Number(5, context) + Number(6, stream) +
                Number(8, pid) + Blob(101, Number(1, 2) + Number(2, 1)));
    };
    const auto copy = Envelope(80, 107,
        Number(1, 190) + Number(2, 205) + Number(4, 0) + Number(5, 1) + Number(6, 8) + Number(8, PID) +
            Blob(102, Number(1, 64) + Number(2, 1)));
    ASSERT_NO_FATAL_FAILURE(Publish(MultiContextEvents() + kernel(PID, 0, 1, 7) + copy + kernel(PID, 0, 2, 7) +
        kernel(PID, 1, 1, 7) + kernel(PID + (1u << 24), 0, 1, 7)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    Dic::Protocol::UnitThreadTracesParams params;
    params.metaType = NSYS_ALL_STREAMS;
    params.processId = "g:" + std::to_string(PID) + ":0:1";
    params.endTime = 110;
    const auto check = [&](const char *scope, const std::vector<std::string> &ids) {
        SCOPED_TRACE(scope);
        params.threadId = scope;
        Dic::Protocol::UnitThreadTracesBody traces;
        ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 100, traces));
        ASSERT_EQ(traces.data.size(), 1u);
        ASSERT_EQ(traces.data[0].size(), ids.size());
        EXPECT_EQ(traces.maxDepth, params.threadId == "all-streams" ? 2u : 1u);
        EXPECT_EQ(traces.currentMaxDepth, ids.size());
        Dic::Protocol::EventsViewParams events;
        events.rankId = rank;
        events.pid = params.processId;
        events.metaType = NSYS_ALL_STREAMS;
        events.tid = scope;
        events.currentPage = 1;
        events.pageSize = 10;
        events.startTime = params.startTime;
        events.endTime = params.endTime;
        Dic::Protocol::EventsViewBody page;
        ASSERT_TRUE(db->QueryEventsViewData(events, page, 100));
        EXPECT_EQ(page.count, ids.size());
        ASSERT_EQ(page.eventDetailList.size(), ids.size());
        for (size_t i = 0; i < ids.size(); ++i) {
            const auto &slice = traces.data[0][i];
            const auto &detail = *page.eventDetailList[i];
            EXPECT_EQ(slice.id, ids[i]);
            EXPECT_EQ(slice.id, detail.id);
            EXPECT_EQ(slice.pid, params.processId);
            EXPECT_EQ(slice.threadId, detail.threadId);
            EXPECT_EQ(slice.depth, detail.depth);
            EXPECT_EQ(slice.startTime, detail.startTime);
        }
    };
    check("all-streams", {"6", "7"});
    check("all-kernels", {"6"});
    check("all-memory", {"7"});
    params.startTime = 102; // The copy began before the visible range and remains active.
    check("all-streams", {"7"});
    params.startTime = 106;
    check("all-streams", {});
}

TEST_F(NsysRenderTest, MeasuresOverviewDepthBeforeSamplingDenseActivities) {
    using namespace NsysTest;
    std::string events;
    constexpr uint64_t count = 2049;
    for (uint64_t i = 0; i < count; ++i) {
        events += Envelope(79, 107,
            Number(1, 100) + Number(2, 120) + Number(4, 0) + Number(5, 1) + Number(6, i + 1) + Number(8, PID) +
                Blob(101, Number(1, 2)));
    }
    ASSERT_NO_FATAL_FAILURE(Publish(events));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    Dic::Protocol::UnitThreadTracesParams params;
    params.processId = "g:" + std::to_string(PID) + ":0:1";
    params.metaType = NSYS_ALL_STREAMS;
    params.threadId = "all-kernels";
    params.endTime = 120;
    Dic::Protocol::UnitThreadTracesBody traces;
    ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 0, traces));
    EXPECT_EQ(traces.maxDepth, count);
    EXPECT_EQ(traces.currentMaxDepth, 1u);
}

TEST_F(NsysRenderTest, KeepsTheFullGpuProjectionDepthWhenTheViewportIsEmpty) {
    using namespace NsysTest;
    constexpr uint64_t domain = UINT64_MAX - 7;
    const auto range = [](uint64_t start) {
        return Envelope(59, 102,
            Number(1, 59) + Number(2, start) + Blob(7, "range") + Number(9, TID) + Number(10, KERNEL_END + 10) +
                Number(13, domain));
    };
    ASSERT_NO_FATAL_FAILURE(Publish(Events() + range(KERNEL_START - 150) + range(KERNEL_START - 120)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    Dic::Protocol::UnitThreadTracesParams params;
    params.processId = "g:" + std::to_string(PID) + ":0:1";
    params.metaType = NSYS_GPU_NVTX;
    params.threadId = "all-nvtx:" + std::to_string(domain);
    params.endTime = KERNEL_END;
    Dic::Protocol::UnitThreadTracesBody full;
    ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 0, full));
    EXPECT_EQ(full.maxDepth, 2u);
    EXPECT_EQ(full.currentMaxDepth, 2u);
    params.threadId = "stream-nvtx:" + std::to_string(domain);
    Dic::Protocol::UnitThreadTracesBody single;
    ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 0, single));
    ASSERT_EQ(single.data.size(), 1u);
    ASSERT_EQ(single.data[0].size(), 2u);
    EXPECT_EQ(single.data[0][0].threadId, params.threadId);
    EXPECT_EQ(single.data[0][0].id, full.data[0][0].id);
    params.endTime = KERNEL_START - 1;
    Dic::Protocol::UnitThreadTracesBody empty;
    ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 0, empty));
    EXPECT_EQ(empty.maxDepth, 2u);
    EXPECT_EQ(empty.currentMaxDepth, 0u);
}

TEST_F(NsysRenderTest, DenseStreamOverviewRetainsLongEventsEachActivityKindAndBothViewportEdges) {
    ASSERT_NO_FATAL_FAILURE(Publish(NsysTest::Events()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->ExecSql(
        "WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<2047)"
        " INSERT INTO slice(id,track_id,kind,timestamp,duration) SELECT 10000+i,2,1,2001,1 FROM seq;"
        " INSERT INTO slice(id,track_id,kind,timestamp,duration) VALUES"
        " (9001,2,1,2001,500),(9002,2,1,2002,500),(9003,2,2,2002,0),(9004,2,1,102000,1),(9005,2,7,2002,8);"));
    Dic::Protocol::UnitThreadTracesParams params;
    params.threadId = "all-streams";
    params.processId = "g:" + std::to_string(NsysTest::PID) + ":0:1";
    const auto check = [&](uint64_t from, uint64_t to, const std::vector<std::string> &expected) {
        params.startTime = from;
        params.endTime = to;
        Dic::Protocol::UnitThreadTracesBody body;
        ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 0, body));
        ASSERT_EQ(body.data.size(), 1u);
        std::vector<std::string> ids;
        for (const auto &row : body.data[0]) {
            ids.push_back(row.id);
        }
        EXPECT_EQ(ids, expected);
    };
    check(2000, 102000, {"9001", "9003", "9005", "9004"});
    check(2501, 2501, {"9001", "9002"});
    params.threadId = "all-graphs";
    check(2000, 102000, {"9005"});
    params.threadId = "all-streams";
    // Imported reports already in the cache do not have the activity index or duration bound.
    ASSERT_TRUE(db->ExecSql("DROP INDEX nsys_gpu_window; DELETE FROM status_info WHERE key='nsys_gpu_max_duration';"));
    check(2501, 2501, {"9001", "9002"});
}

TEST_F(NsysRenderTest, GpuNvtxQueryKeepsTheHostSliceIdentityAndUsesTheSelectedContextAndDomainTimes) {
    ASSERT_NO_FATAL_FAILURE(Publish(MixedHostActivities()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(
        db->ExecSql("UPDATE slice SET depth=3 WHERE id=4;"
                    " INSERT INTO nsys_gpu_projection(context_pid,domain_id,host_slice_id,gpu_start,gpu_end) VALUES"
                    " ('gpu-a',1,4,500,550),('gpu-a',2,5,515,590),('gpu-b',1,4,510,555);"
                    " INSERT INTO nsys_gpu_projection_domain(context_pid,domain_id,sample_id,max_duration) VALUES"
                    " ('gpu-a',1,4,50),('gpu-a',2,5,75),('gpu-b',1,4,45);"));
    Dic::Protocol::UnitThreadTracesParams params;
    params.metaType = NSYS_GPU_NVTX;
    params.threadId = "all-nvtx:1";
    params.startTime = 34;
    params.endTime = 35;
    const auto check = [&](const char *context, uint64_t expectedStart, uint64_t expectedDuration) {
        params.processId = context;
        Dic::Protocol::UnitThreadTracesBody body;
        ASSERT_TRUE(QueryNsysStreamActivity(*db, params, 500, body));
        ASSERT_EQ(body.data.size(), 1u);
        ASSERT_EQ(body.data[0].size(), 1u);
        const auto &slice = body.data[0][0];
        EXPECT_EQ(slice.id, "4");
        EXPECT_EQ(slice.name, "phase");
        EXPECT_EQ(slice.depth, 3u);
        EXPECT_EQ(slice.pid, context);
        EXPECT_EQ(slice.threadId, params.threadId);
        EXPECT_EQ(slice.startTime, expectedStart);
        EXPECT_EQ(slice.duration, expectedDuration);
    };
    check("gpu-a", 0, 50);
    check("gpu-b", 10, 45);
}

TEST_F(NsysRenderTest, StreamEventsStayInTheRequestedContext) {
    ASSERT_NO_FATAL_FAILURE(Publish(MultiContextEvents()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    Dic::Protocol::EventsViewParams params;
    params.rankId = rank;
    params.pid = "g:" + std::to_string(NsysTest::PID) + ":0:1";
    params.threadIdList = {"1", "2"};
    params.currentPage = 1;
    params.pageSize = 1;
    params.orderBy = "start";
    Dic::Protocol::EventsViewBody body;
    ASSERT_TRUE(db->QueryEventsViewData(params, body, 100));
    EXPECT_EQ(body.count, 1u);
    ASSERT_EQ(body.eventDetailList.size(), 1u);
    const auto &row = body.eventDetailList.front();
    EXPECT_EQ(row->startTime, 0u);
    EXPECT_EQ(row->threadId, "1");
    EXPECT_EQ(row->processId, params.pid);
}

TEST_F(NsysRenderTest, NsightEventsPageKeepsReportClockAndSliceIdentity) {
    ASSERT_NO_FATAL_FAILURE(Publish(NsysTest::Events()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->ExecSql("INSERT INTO thread(track_id,tid,pid,thread_name) VALUES(99,'7','gpu','Stream 7');"));
    ASSERT_TRUE(db->ExecSql("INSERT INTO slice(id,timestamp,duration,short_name,depth,track_id) VALUES "
                            "(12,5030,10,'MatMul',2,99),(13,5030,20,'MatMul',1,99);"));
    Dic::Protocol::EventsViewParams params;
    params.rankId = rank;
    params.processName = "GPU 0";
    params.pid = "gpu";
    params.threadIdList = {"7"};
    params.currentPage = 2;
    params.pageSize = 1;
    params.startTime = 30;
    params.endTime = 31;
    Dic::Protocol::EventsViewBody body;
    ASSERT_TRUE(db->QueryEventsViewData(params, body, 5000));
    EXPECT_EQ(body.count, 2u);
    ASSERT_EQ(body.eventDetailList.size(), 1u);
    const auto &row = body.eventDetailList.front();
    EXPECT_EQ(row->id, "13");
    EXPECT_EQ(row->startTime, 30u);
    EXPECT_EQ(row->duration, 20u);
    EXPECT_EQ(row->depth, 1u);
    EXPECT_EQ(row->threadId, "7");
    EXPECT_EQ(row->processId, "gpu");
}

TEST_F(NsysRenderTest, LocksEitherEndpointOfSpanningFlowsAndPreservesExactSliceIdentity) {
    using namespace NsysTest;
    const auto extra = Number(1, KERNEL_START) + Number(2, KERNEL_END) + Number(3, 146) + Number(4, 0) + Number(5, 1) +
        Number(6, 7) + Number(8, PID) + Blob(101, Number(1, 2));
    ASSERT_NO_FATAL_FAILURE(Publish(Events() + Envelope(79, 107, extra)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->ExecSql("UPDATE slice SET depth=3 WHERE id=6"));

    const uint64_t origin = KERNEL_START - 120;
    UnitFlowsParams slice;
    slice.rankId = rank;
    slice.id = "1";
    UnitFlowsBody clicked;
    ASSERT_TRUE(db->QueryUnitFlows(slice, clicked, origin, 1));
    ASSERT_EQ(clicked.unitAllFlows.size(), 1u);
    ASSERT_EQ(clicked.unitAllFlows.front().flows.size(), 2u);
    slice.id = "6";
    clicked.unitAllFlows.clear();
    ASSERT_TRUE(db->QueryUnitFlows(slice, clicked, origin, 2));
    ASSERT_EQ(clicked.unitAllFlows.size(), 1u);
    ASSERT_EQ(clicked.unitAllFlows.front().flows.size(), 1u);
    EXPECT_EQ(clicked.unitAllFlows.front().flows.front().to.depth, 3u);

    FlowCategoryEventsParams params;
    params.rankId = rank;
    params.dbPath = file;
    params.category = "async_gpu";
    params.startTime = 40;
    params.endTime = 90;
    Protocol::Metadata selected;
    selected.pid = "g:" + std::to_string(PID) + ":0:1";
    selected.tid = "2";
    params.metadataList.push_back(selected);
    params.lockStartTime = params.lockEndTime = 120;
    RenderEngine engine;
    std::vector<std::unique_ptr<UnitSingleFlow>> result;
    ASSERT_TRUE(engine.QueryFlowCategoryEvents(params, origin, result));
    ASSERT_EQ(result.size(), 2u);
    EXPECT_EQ(result.front()->from.timestamp, 20u);
    EXPECT_EQ(result.front()->to.timestamp, 120u);
    EXPECT_EQ(result.front()->from.rankId, rank);
    EXPECT_EQ(result.front()->to.dbPath, file);
    EXPECT_NE(result.front()->to.depth, result.back()->to.depth);
    result.clear();
    params.lockStartTime = params.lockEndTime = 20;
    ASSERT_TRUE(engine.QueryFlowCategoryEvents(params, origin, result));
    EXPECT_TRUE(result.empty());
    params.metadataList.front().pid = "h:" + std::to_string(PID);
    params.metadataList.front().tid = "1";
    ASSERT_TRUE(engine.QueryFlowCategoryEvents(params, origin, result));
    EXPECT_EQ(result.size(), 2u);
}

TEST_F(NsysRenderTest, LockedStreamOverviewFiltersFlowsByContextAndActivity) {
    using namespace NsysTest;
    const auto activity =
        Number(1, KERNEL_START) + Number(2, KERNEL_END) + Number(3, 146) + Number(4, 0) + Number(6, 7) + Number(8, PID);
    ASSERT_NO_FATAL_FAILURE(Publish(Events() + Envelope(80, 107, activity + Number(5, 1) + Blob(102, Number(1, 64))) +
        Envelope(79, 107, activity + Number(5, 2) + Blob(101, Number(1, 2)))));
    const auto gpu = "g:" + std::to_string(PID) + ":0:1";
    FlowCategoryEventsParams params;
    params.rankId = rank;
    params.dbPath = file;
    params.category = "async_gpu";
    params.startTime = 40;
    params.endTime = 90;
    params.lockStartTime = params.lockEndTime = 120;
    RenderEngine engine;
    const auto check = [&](std::vector<Protocol::Metadata> lanes, const std::set<std::string> &expected) {
        params.metadataList = std::move(lanes);
        std::vector<std::unique_ptr<UnitSingleFlow>> result;
        ASSERT_TRUE(engine.QueryFlowCategoryEvents(params, KERNEL_START - 120, result));
        std::set<std::string> ids;
        for (const auto &flow : result) {
            EXPECT_EQ(flow->to.pid, gpu);
            EXPECT_EQ(flow->to.tid, "2");
            ids.insert(flow->to.id);
        }
        EXPECT_EQ(result.size(), expected.size());
        EXPECT_EQ(ids, expected);
    };
    check({{"all-streams", gpu, NSYS_ALL_STREAMS}}, {"2", "6"});
    check({{"all-kernels", gpu, NSYS_ALL_STREAMS}}, {"2"});
    check({{"all-memory", gpu, NSYS_ALL_STREAMS}}, {"6"});
    check({{"all-kernels", gpu, NSYS_ALL_STREAMS}, {"2", gpu, "TEXT"}}, {"2", "6"});
    params.lockStartTime = params.lockEndTime = 20;
    check({{"all-streams", gpu, NSYS_ALL_STREAMS}}, {});
}

TEST_F(NsysRenderTest, ExpandsOnlyRequestedDetailsAndPreservesWideIdsAndRawEnums) {
    using namespace NsysTest;
    const auto legacySync = Number(1, KERNEL_START) + Number(2, KERNEL_END) + Number(4, 0) + Number(5, 1) +
        Number(6, UINT32_MAX) + Number(8, PID) + Blob(105, Number(2, 0));
    ASSERT_NO_FATAL_FAILURE(Publish(Events() + Envelope(106, 107, legacySync)));
    auto db = std::dynamic_pointer_cast<TextTraceDatabase>(DataBaseManager::Instance().GetTraceDatabaseByRankId(rank));
    ASSERT_NE(db, nullptr);
    const auto processes = db->QueryAllProcess();
    ASSERT_EQ(processes.size(), 2u);
    EXPECT_EQ(processes.front().name, "CUDA API · PID 161");
    ASSERT_TRUE(db->ExecSql("UPDATE nsys_track_meta SET global_tid=-1 WHERE track_id=1"));
    EXPECT_EQ(Dic::JsonUtil::GetString(SliceArgs("1"), "globalTid"), "18446744073709551615");
    auto kernel = SliceArgs("2");
    EXPECT_EQ(Dic::JsonUtil::GetString(kernel, "demangledName"), "full kernel name");
    EXPECT_FALSE(kernel.HasMember("dn"));
    EXPECT_FALSE(kernel.HasMember("corr"));
    ASSERT_TRUE(kernel.HasMember("correlationId"));
    EXPECT_EQ(kernel["correlationId"].GetUint(), 146u);
    EXPECT_EQ(Dic::JsonUtil::GetString(SliceArgs("3"), "direction"), "Host-to-Device");
    EXPECT_EQ(Dic::JsonUtil::GetString(SliceArgs("5"), "syncTypeLabel"), "Stream sync");
    auto sync = SliceArgs("6");
    EXPECT_EQ(Dic::JsonUtil::GetString(sync, "deprecatedSyncTypeLabel"), "Context sync");
    ASSERT_TRUE(sync.HasMember("deprecatedSyncType"));
    EXPECT_EQ(sync["deprecatedSyncType"].GetUint(), 0u);
    EXPECT_EQ(sync["streamId"].GetUint(), UINT32_MAX);
    ASSERT_TRUE(db->DropTable());
    EXPECT_FALSE(db->CheckTableExist("nsys_track_meta"));
    EXPECT_FALSE(db->CheckTableExist("nsys_strings"));
    EXPECT_FALSE(db->CheckTableExist("nsys_details"));
}

TEST_F(NsysRenderTest, SamplesDenseCategoriesButDoesNotTruncateExplicitSliceLinks) {
    using namespace NsysTest;
    auto events = Events();
    constexpr int extra = 2100;
    for (int i = 1; i <= extra; ++i) {
        const auto start = KERNEL_START + i;
        events += Envelope(79, 107,
            Number(1, start) + Number(2, start + 1) + Number(3, 146) + Number(4, 0) + Number(5, 1) + Number(6, 7) +
                Number(8, PID) + Blob(101, Number(1, 2)));
    }
    ASSERT_NO_FATAL_FAILURE(Publish(events));
    FlowCategoryEventsParams params;
    params.rankId = rank;
    params.category = "async_gpu";
    params.endTime = extra + 100;
    RenderEngine engine;
    std::vector<std::unique_ptr<UnitSingleFlow>> result;
    ASSERT_TRUE(engine.QueryFlowCategoryEvents(params, KERNEL_START - 100, result));
    EXPECT_FALSE(result.empty());
    EXPECT_LE(result.size(), 2048u);
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    UnitFlowsParams slice;
    slice.rankId = rank;
    slice.id = "1";
    UnitFlowsBody clicked;
    ASSERT_TRUE(db->QueryUnitFlows(slice, clicked, KERNEL_START - 100, 1));
    ASSERT_EQ(clicked.unitAllFlows.size(), 1u);
    EXPECT_EQ(clicked.unitAllFlows.front().flows.size(), extra + 1u);
}

TEST_F(NsysRenderTest, ProjectsOnlyFullyContainedLaunchesToEachGpuContextAndNvtxRange) {
    using namespace NsysTest;
    const auto range = [](uint64_t kind, uint64_t start, uint64_t end, uint64_t domain, uint64_t endTid) {
        return Envelope(kind, 102,
            Number(1, kind) + Number(2, start) + Blob(7, "range") + Number(9, TID) + Number(10, end) +
                Number(11, endTid) + Number(13, domain));
    };
    const auto api = [](uint64_t start, uint64_t correlation) {
        return Envelope(48, 108,
            Number(1, start) + Number(2, start + 10) + Number(3, correlation) + Number(6, 1) + Number(7, 0) +
                Number(13, TID));
    };
    const auto work = [](uint64_t context, uint64_t start, uint64_t end, uint64_t correlation) {
        return Envelope(79, 107,
            Number(1, start) + Number(2, end) + Number(3, correlation) + Number(4, 0) + Number(5, context) +
                Number(6, 7) + Number(8, PID) + Blob(101, Number(1, 2)));
    };
    // The outer range contains all three API calls. Its GPU work may run later, out of order, or on two contexts.
    constexpr uint64_t domain = UINT64_MAX - 7;
    ASSERT_NO_FATAL_FAILURE(Publish(range(59, 100, 400, 0, 0) + range(60, 100, 150, domain, TID) +
        range(59, 140, 170, domain, 0) + range(59, 105, 115, 0, 0) + range(60, 100, 500, domain, TID + 1) +
        range(34, 110, 110, 0, 0) + api(110, 10) + api(150, 20) + api(200, 30) + work(1, 400, 420, 10) +
        work(2, 421, 430, 10) + work(1, 270, 272, 20) + work(1, 450, 480, 30)));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    const auto stmt = db->CreatPreparedStatement(
        "SELECT context_pid,host_slice_id,gpu_start,gpu_end,sample_id,max_duration FROM nsys_gpu_projection"
        " JOIN nsys_gpu_projection_domain USING(context_pid,domain_id) WHERE domain_id IN (0,-8)"
        " ORDER BY context_pid,host_slice_id");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    using Projection = std::tuple<std::string, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t>;
    std::vector<Projection> result;
    while (rows->Next()) {
        result.emplace_back(rows->GetString("context_pid"), rows->GetUint64(1), rows->GetUint64(2), rows->GetUint64(3),
            rows->GetUint64(4), rows->GetUint64(5));
    }
    const auto prefix = "g:" + std::to_string(PID) + ":0:";
    EXPECT_EQ(result,
        (std::vector<Projection>{{prefix + "1", 1, 270, 480, 1, 210}, {prefix + "1", 2, 400, 420, 2, 20},
            {prefix + "1", 3, 270, 272, 2, 20}, {prefix + "2", 1, 421, 430, 1, 9}, {prefix + "2", 2, 421, 430, 2, 9}}));
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    const auto &contexts = tree.at(0)->children.at(0)->children.at(0)->children;
    ASSERT_EQ(contexts.size(), 2u);
    for (const auto &context : contexts) {
        ASSERT_EQ(context->children.size(), 4u);
        const auto &overview = context->children.at(0);
        ASSERT_EQ(overview->children.size(), 2u);
        EXPECT_EQ(overview->children[0]->metaData.threadName, "NVTX");
        EXPECT_EQ(overview->children[1]->metaData.threadId, "all-nvtx:" + std::to_string(domain));
        EXPECT_EQ(context->children[1]->metaData.threadName, "100.0% Kernels");
        EXPECT_EQ(context->children[2]->metaData.threadName, "NVTX");
        EXPECT_EQ(context->children[3]->metaData.threadName, "[Domain " + std::to_string(domain) + "]");
        EXPECT_EQ(context->children[3]->metaData.threadId, "stream-nvtx:" + std::to_string(domain));
        EXPECT_EQ(context->children[3]->metaData.metaType, NSYS_GPU_NVTX);
    }
    const auto counts = db->CreatPreparedStatement("SELECT (SELECT COUNT(*) FROM slice) AS slices,"
                                                   "(SELECT COUNT(*) FROM flow) AS endpoints");
    ASSERT_NE(counts, nullptr);
    const auto totals = counts->ExecuteQuery();
    ASSERT_TRUE(totals && totals->Next());
    EXPECT_EQ(totals->GetUint64("slices"), 13u);
    EXPECT_EQ(totals->GetUint64("endpoints"), 8u);
}

TEST_F(NsysRenderTest, AllStreamsEventsViewPagesAndFiltersOriginalEvents) {
    using namespace NsysTest;
    ASSERT_NO_FATAL_FAILURE(Publish(Events()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    Dic::Protocol::EventsViewParams params;
    params.rankId = rank;
    params.pid = "g:" + std::to_string(PID) + ":0:1";
    params.tid = "all-streams";
    params.metaType = NSYS_ALL_STREAMS;
    params.pageSize = 1;
    const auto check = [&](uint64_t page, uint64_t total, const std::vector<std::string> &expectedIds) {
        SCOPED_TRACE(page);
        params.currentPage = page;
        Dic::Protocol::EventsViewBody body;
        ASSERT_TRUE(db->QueryEventsViewData(params, body, KERNEL_START - 100));
        EXPECT_EQ(body.count, total);
        EXPECT_EQ(body.currentPage, page);
        std::vector<std::string> ids;
        for (const auto &event : body.eventDetailList) {
            ids.push_back(event->id);
        }
        EXPECT_EQ(ids, expectedIds);
    };
    // All three activities start together. The original IDs break ties across page boundaries.
    check(1, 3, {"2"});
    check(2, 3, {"3"});
    check(4, 3, {});
    params.filters = {{"name", "VECTORIZED"}};
    check(1, 1, {"2"});
    check(2, 1, {});
}

TEST_F(NsysRenderTest, AllStreamsCategoryPercentagesUseContextActivityDurations) {
    using namespace NsysTest;
    const auto device = [](uint64_t context, uint64_t duration) {
        return Number(1, KERNEL_START) + Number(2, KERNEL_START + duration) + Number(4, 0) + Number(5, context) +
            Number(6, 7) + Number(8, PID);
    };
    const auto kernel = [](const std::string &fields) { return Envelope(79, 107, fields + Blob(101, Number(1, 2))); };
    const auto copy = [](const std::string &fields) { return Envelope(80, 107, fields + Blob(102, Number(1, 64))); };
    const auto graph = [](const std::string &fields) {
        return Envelope(130, 107, fields + Blob(107, Number(1, 11) + Number(2, 12)));
    };
    ASSERT_NO_FATAL_FAILURE(Publish(Events() + kernel(device(2, 10)) + copy(device(2, 0)) + copy(device(3, 10)) +
        kernel(device(4, 0)) + graph(device(5, 2)) + kernel(device(5, 8)) + graph(device(6, 1))));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Dic::Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rank, tree));
    ASSERT_EQ(tree.size(), 1u);
    ASSERT_EQ(tree.front()->children.size(), 1u);
    const auto &process = tree.front()->children.front();
    ASSERT_FALSE(process->children.empty());
    const auto &contexts = process->children.front()->children;
    ASSERT_EQ(contexts.size(), 6u);
    const auto check = [&](size_t index, const std::vector<std::string> &expected) {
        SCOPED_TRACE(contexts[index]->metaData.processName);
        ASSERT_FALSE(contexts[index]->children.empty());
        const auto &overview = contexts[index]->children.front();
        ASSERT_EQ(overview->metaData.threadName, "[All Streams]");
        std::vector<std::string> names;
        for (const auto &category : contexts[index]->children) {
            if (category != overview && category->metaData.metaType == NSYS_ALL_STREAMS) {
                names.emplace_back(category->metaData.threadName);
            }
        }
        EXPECT_EQ(names, expected);
    };
    // Events() contains a kernel, memcpy, memset and sync with identical intervals.
    check(0, {"33.3% Kernels", "66.7% Memory"});
    check(1, {"100.0% Kernels", "0.0% Memory"});
    check(2, {"100.0% Memory"});
    check(3, {"0.0% Kernels"});
    check(4, {"20.0% Graphs", "80.0% Kernels"});
    check(5, {"100.0% Graphs"});
}

TEST_F(RenderEngineTest, QueryFlowCategoryEventsResolvesTextDepthAfterSampling) {
    class DataEngineMock : public DataEngine {
      public:
        void QueryFlowPointByCategory(const FlowQuery &, std::vector<FlowPoint> &flowPointVec) override {
            FlowPoint startPoint;
            startPoint.id = 1;
            startPoint.flowId = "deferred_depth_flow";
            startPoint.trackId = 10;
            startPoint.timestamp = 10;
            startPoint.type = Protocol::LINE_START;
            startPoint.resolveDepthAfterSampling = true;
            flowPointVec.emplace_back(startPoint);

            FlowPoint endPoint;
            endPoint.id = 2;
            endPoint.flowId = "deferred_depth_flow";
            endPoint.trackId = 20;
            endPoint.timestamp = 20;
            endPoint.type = Protocol::LINE_END;
            endPoint.resolveDepthAfterSampling = true;
            flowPointVec.emplace_back(endPoint);
        }

        void QuerySimpleSliceWithOutNameByTrackId(
            const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            ++sliceQueryCount;
            EXPECT_EQ(sliceQuery.metaType, PROCESS_TYPE::TEXT);
            EXPECT_EQ(sliceQuery.rankId, "rank0");
            EXPECT_TRUE(sliceQuery.dbPath.empty());
            EXPECT_EQ(sliceQuery.startTime, 0);
            EXPECT_EQ(sliceQuery.endTime, UINT64_MAX);
            if (sliceQuery.trackId == 10) {
                sliceVec = {SliceDomain{1, 110, 130, 4, ""}};
            } else if (sliceQuery.trackId == 20) {
                sliceVec = {SliceDomain{2, 125, 140, 7, ""}};
            }
        }

        uint32_t sliceQueryCount = 0;
    };

    TrackInfoManager::Instance().UpdateTrackIdMap(
        "rank0", {{10, {"thread0", "process0"}}, {20, {"thread1", "process1"}}});
    RenderEngine renderEngine;
    auto dataEngine = std::make_shared<DataEngineMock>();
    renderEngine.SetDataEngineInterface(dataEngine);
    FlowCategoryEventsParams params;
    params.rankId = "rank0";
    params.category = "test_flow";
    params.startTime = 0;
    params.endTime = 100;
    std::vector<std::unique_ptr<UnitSingleFlow>> flowDetailList;

    ASSERT_TRUE(renderEngine.QueryFlowCategoryEvents(params, 100, flowDetailList));

    ASSERT_EQ(flowDetailList.size(), 1);
    EXPECT_EQ(flowDetailList[0]->from.depth, 4);
    EXPECT_EQ(flowDetailList[0]->to.depth, 7);
    EXPECT_EQ(flowDetailList[0]->from.pid, "process0");
    EXPECT_EQ(flowDetailList[0]->from.tid, "thread0");
    EXPECT_EQ(flowDetailList[0]->to.pid, "process1");
    EXPECT_EQ(flowDetailList[0]->to.tid, "thread1");

    flowDetailList.clear();
    ASSERT_TRUE(renderEngine.QueryFlowCategoryEvents(params, 100, flowDetailList));
    ASSERT_EQ(flowDetailList.size(), 1);
    EXPECT_EQ(dataEngine->sliceQueryCount, 4);
}

TEST_F(RenderEngineTest, QueryFlowCategoryEventsFindsLatestWrappingTextSlice) {
    class DataEngineMock : public DataEngine {
      public:
        void QueryFlowPointByCategory(const FlowQuery &, std::vector<FlowPoint> &flowPointVec) override {
            flowPointVec = {
                FlowPoint{.id = 1,
                    .flowId = "nested_flow",
                    .trackId = 10,
                    .timestamp = 65,
                    .type = Protocol::LINE_START,
                    .resolveDepthAfterSampling = true},
                FlowPoint{.id = 2,
                    .flowId = "nested_flow",
                    .trackId = 20,
                    .timestamp = 75,
                    .type = Protocol::LINE_END,
                    .resolveDepthAfterSampling = true},
            };
        }

        void QuerySimpleSliceWithOutNameByTrackId(
            const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            if (sliceQuery.trackId == 10) {
                sliceVec = {
                    SliceDomain{1, 100, 300, 3, ""},
                    SliceDomain{2, 150, 200, 9, ""},
                    SliceDomain{3, 150, 220, 11, ""},
                    SliceDomain{4, 170, 180, 13, ""},
                };
            } else if (sliceQuery.trackId == 20) {
                sliceVec = {SliceDomain{5, 180, 190, 15, ""}};
            }
        }
    };

    TrackInfoManager::Instance().UpdateTrackIdMap(
        "rank0", {{10, {"thread0", "process0"}}, {20, {"thread1", "process1"}}});
    RenderEngine renderEngine;
    renderEngine.SetDataEngineInterface(std::make_shared<DataEngineMock>());
    FlowCategoryEventsParams params;
    params.rankId = "rank0";
    params.category = "test_flow";
    params.startTime = 0;
    params.endTime = 100;
    std::vector<std::unique_ptr<UnitSingleFlow>> flowDetailList;

    ASSERT_TRUE(renderEngine.QueryFlowCategoryEvents(params, 100, flowDetailList));

    ASSERT_EQ(flowDetailList.size(), 1);
    EXPECT_EQ(flowDetailList[0]->from.depth, 11);
    EXPECT_EQ(flowDetailList[0]->to.depth, 15);
}

TEST_F(RenderEngineTest, QueryFlowCategoryEventsKeepsTextDepthFallbackSemantics) {
    class DataEngineMock : public DataEngine {
      public:
        void QueryFlowPointByCategory(const FlowQuery &, std::vector<FlowPoint> &flowPointVec) override {
            flowPointVec = {
                FlowPoint{.id = 1,
                    .flowId = "fallback_flow",
                    .trackId = 10,
                    .timestamp = 65,
                    .type = Protocol::LINE_START,
                    .resolveDepthAfterSampling = true},
                FlowPoint{.id = 2,
                    .flowId = "fallback_flow",
                    .trackId = 20,
                    .timestamp = 75,
                    .type = Protocol::LINE_END,
                    .resolveDepthAfterSampling = true},
                FlowPoint{.id = 3,
                    .flowId = "after_last_slice_flow",
                    .trackId = 30,
                    .timestamp = 100,
                    .type = Protocol::LINE_START,
                    .resolveDepthAfterSampling = true},
                FlowPoint{.id = 4,
                    .flowId = "after_last_slice_flow",
                    .trackId = 40,
                    .timestamp = 110,
                    .type = Protocol::LINE_END,
                    .resolveDepthAfterSampling = true},
            };
        }

        void QuerySimpleSliceWithOutNameByTrackId(
            const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            if (sliceQuery.trackId == 10) {
                sliceVec = {SliceDomain{1, 150, 160, 9, ""}, SliceDomain{2, 170, 180, 11, ""}};
            } else if (sliceQuery.trackId == 20) {
                sliceVec = {SliceDomain{3, 180, 190, 13, ""}};
            } else if (sliceQuery.trackId == 30) {
                sliceVec = {SliceDomain{4, 180, 190, 15, ""}};
            }
        }
    };

    TrackInfoManager::Instance().UpdateTrackIdMap("rank0",
        {{10, {"thread0", "process0"}}, {20, {"thread1", "process1"}}, {30, {"thread2", "process2"}},
            {40, {"thread3", "process3"}}});
    RenderEngine renderEngine;
    renderEngine.SetDataEngineInterface(std::make_shared<DataEngineMock>());
    FlowCategoryEventsParams params;
    params.rankId = "rank0";
    params.category = "test_flow";
    params.startTime = 0;
    params.endTime = 200;
    std::vector<std::unique_ptr<UnitSingleFlow>> flowDetailList;

    ASSERT_TRUE(renderEngine.QueryFlowCategoryEvents(params, 100, flowDetailList));

    ASSERT_EQ(flowDetailList.size(), 2);
    EXPECT_EQ(flowDetailList[0]->from.depth, 0);
    EXPECT_EQ(flowDetailList[0]->to.depth, 0);
    EXPECT_EQ(flowDetailList[1]->from.depth, 9);
    EXPECT_EQ(flowDetailList[1]->to.depth, 13);
}

TEST_F(RenderEngineTest, PythonStackThreadTracesKeepVirtualLaneIdentityForDetailRequests) {
    class DataEngineMock : public DataEngine {
      public:
        uint64_t QueryPythonFunctionCountByTrackId(const SliceQuery &sliceQuery) override {
            observedPythonStack = sliceQuery.isPythonStack;
            return 1;
        }

        bool QuerySliceByCatAndTimeRange(const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            observedPythonStack = observedPythonStack && sliceQuery.isPythonStack;
            sliceVec = {SliceDomain{1, 10, 20, 3, ""}};
            return true;
        }

        void QueryCompeteSliceByIds(const SliceQuery &sliceQuery, const std::vector<uint64_t> &sliceIds,
            std::vector<CompeteSliceDomain> &competeSliceVec) override {
            observedPythonStack = observedPythonStack && sliceQuery.isPythonStack;
            if (sliceIds.empty()) {
                return;
            }
            CompeteSliceDomain slice;
            slice.id = sliceIds.front();
            slice.timestamp = 10;
            slice.endTime = 20;
            slice.depth = 3;
            slice.name = "python_call";
            competeSliceVec.emplace_back(slice);
        }

        bool observedPythonStack = true;
    };

    auto queryThreadTraces = [](const std::string &rankId, const std::string &processId, const std::string &threadId,
                                 const std::string &metaType) {
        RenderEngine renderEngine;
        auto dataEngineMock = std::make_shared<DataEngineMock>();
        renderEngine.SetDataEngineInterface(dataEngineMock);
        UnitThreadTracesParams request;
        request.cardId = rankId;
        request.processId = processId;
        request.threadId = threadId;
        request.metaType = metaType;
        request.startTime = 0;
        request.endTime = 100;
        request.isPythonStack = true;
        UnitThreadTracesBody response;

        renderEngine.QueryThreadTraces(request, response, 0, 8);

        EXPECT_TRUE(dataEngineMock->observedPythonStack);
        EXPECT_GT(response.data.size(), 3);
        EXPECT_EQ(response.data[3].size(), 1);
        return response.data[3][0].threadId;
    };

    EXPECT_EQ(
        queryThreadTraces("python_stack_detail_db", "4294967297", "pytorch", "PYTORCH_API"), "python_stack:4294967297");
    EXPECT_EQ(queryThreadTraces("python_stack_detail_text", "100", "101", "TEXT"), "python_stack:text:101");
}

TEST_F(RenderEngineTest, PythonStackThreadDetailPropagatesLaneIdentityToQueries) {
    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceDetailInfo(const SliceQuery &sliceQuery, CompeteSliceDomain &competeSliceDomain) override {
            detailQueryIsPythonStack = sliceQuery.isPythonStack;
            competeSliceDomain.id = 1;
            competeSliceDomain.timestamp = 10;
            competeSliceDomain.endTime = 30;
            competeSliceDomain.depth = 2;
            competeSliceDomain.name = "python_parent";
            return true;
        }

        bool QuerySliceByCatAndTimeRange(const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {
            childQueryIsPythonStack = sliceQuery.isPythonStack;
            sliceVec = {SliceDomain{2, 15, 20, 3, ""}};
            return true;
        }

        bool detailQueryIsPythonStack = false;
        bool childQueryIsPythonStack = false;
    };

    RenderEngine renderEngine;
    auto dataEngineMock = std::make_shared<DataEngineMock>();
    renderEngine.SetDataEngineInterface(dataEngineMock);
    ThreadDetailParams request;
    request.id = "1";
    request.metaType = "PYTORCH_API";
    request.rankId = "python_stack_detail";
    request.isPythonStack = true;
    UnitThreadDetailBody response;

    renderEngine.QueryThreadDetail(request, response, 8);

    EXPECT_TRUE(dataEngineMock->detailQueryIsPythonStack);
    EXPECT_TRUE(dataEngineMock->childQueryIsPythonStack);
    EXPECT_EQ(response.data.selfTime, 15);
}

TEST_F(RenderEngineTest, QueryThreadTracesReadsPythonFunctionStatusFromDbPathSource) {
    class DataEngineMock : public DataEngine {
      public:
        void QuerySimpleSliceWithOutNameByTrackId(
            const SliceQuery &sliceQuery, std::vector<SliceDomain> &sliceVec) override {}

        void QuerySliceIdsByCat(const SliceQuery &sliceQuery, std::vector<uint64_t> &sliceIds) override {}

        void QueryCompeteSliceByIds(const SliceQuery &sliceQuery, const std::vector<uint64_t> &sliceIds,
            std::vector<CompeteSliceDomain> &competeSliceVec) override {}
    };

    constexpr uint64_t traceId = 8;
    UnitThreadTracesParams request;
    request.cardId = "rank0";
    request.dbPath = "thread-2.db";
    request.metaType = "TEXT";
    request.startTime = 0;
    request.endTime = 100;

    SliceQuery sliceQuery;
    sliceQuery.rankId = request.cardId;
    sliceQuery.dbPath = request.dbPath;
    sliceQuery.trackId = traceId;
    sliceQuery.startTime = request.startTime;
    sliceQuery.endTime = request.endTime;
    const std::string sourceKey = SliceCacheManager::BuildPythonFunctionCacheKey(sliceQuery.GetDataSourceId(), traceId);
    auto &cache = SliceCacheManager::Instance();
    cache.Clear();
    cache.SetPythonFunctionStatus(sourceKey, PYTHON_FUNCTION_STATUS::EXIST);
    cache.PutPythonFunctionIdVec(sourceKey, {1}, sliceQuery);

    RenderEngine renderEngine;
    renderEngine.SetDataEngineInterface(std::make_shared<DataEngineMock>());
    UnitThreadTracesBody response;
    renderEngine.QueryThreadTraces(request, response, 0, traceId);

    EXPECT_TRUE(response.havePythonFunction);
    EXPECT_EQ(cache.GetPythonFunctionStatus(sourceKey), PYTHON_FUNCTION_STATUS::EXIST);
    EXPECT_EQ(cache.GetPythonFunctionStatus(SliceCacheManager::BuildPythonFunctionCacheKey(request.cardId, traceId)),
        PYTHON_FUNCTION_STATUS::UNKNOWN);
    cache.Clear();
}

TEST_F(RenderEngineTest, QueryThreadDetailUsesGlobalCommunicationRankForMultiHostMsprof) {
    constexpr uint64_t trackId = 8;
    constexpr uint64_t sliceId = 1;
    constexpr uint64_t sliceStartNs = 1000000;
    constexpr uint64_t sliceEndNs = sliceStartNs + 100;
    const std::string opName = "hcom_allReduce_multi_host";
    const std::string timelineRankId = "hostB222_0 0";
    const std::string uniqueId = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    const std::string traceDbPath =
        FileUtil::SplicePath(::testing::TempDir(), "RenderEngineTest_trace_" + uniqueId + ".db");
    const std::string clusterDbPath =
        FileUtil::SplicePath(::testing::TempDir(), "RenderEngineTest_cluster_" + uniqueId + ".db");
    tempDbPaths = {traceDbPath, clusterDbPath};

    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceDetailInfo(const SliceQuery &, CompeteSliceDomain &slice) override {
            slice.id = id;
            slice.timestamp = startTime;
            slice.endTime = endTime;
            slice.name = opName;
            slice.isCommunicationGroup = true;
            return true;
        }

        uint64_t id = 0;
        uint64_t startTime = 0;
        uint64_t endTime = 0;
        std::string opName;
    };

    auto &databaseManager = DataBaseManager::Instance();
    databaseManager.SetDataType(DataType::DB, traceDbPath);
    databaseManager.SetFileType(FileType::MS_PROF, traceDbPath);
    ASSERT_TRUE(databaseManager.CreateTraceConnectionPool(timelineRankId, traceDbPath));
    auto traceDatabase = databaseManager.GetTraceDatabaseByRankId(timelineRankId);
    ASSERT_NE(traceDatabase, nullptr);
    ASSERT_TRUE(traceDatabase->ExecSql("CREATE TABLE HOST_INFO(hostUid INTEGER, hostName TEXT);"
                                       "INSERT INTO HOST_INFO VALUES (222, 'hostB');"));
    traceDatabase.reset();
    databaseManager.CreateCommunicationDetailConnectionPool(
        traceDbPath, clusterDbPath, Dic::Module::CommunicationDetailSourceMode::CLUSTER);
    auto clusterDatabaseHandle = databaseManager.GetCommunicationDetailDatabaseHandleByFileId(traceDbPath);
    ASSERT_TRUE(clusterDatabaseHandle.has_value());
    auto clusterDatabase = clusterDatabaseHandle->GetConnection();
    ASSERT_NE(clusterDatabase, nullptr);
    ASSERT_TRUE(clusterDatabase->ExecSql(
        "CREATE TABLE HostInfo(hostUid INTEGER, hostName TEXT);"
        "CREATE TABLE RankDeviceMap(rankId INTEGER, deviceId INTEGER, hostUid INTEGER);"
        "CREATE TABLE ClusterCommunicationTime(step TEXT, rank_id INTEGER, hccl_op_name TEXT, group_name TEXT, "
        "transit_time NUMERIC, wait_time NUMERIC);"
        "CREATE TABLE ClusterCommunicationBandwidth(step TEXT, rank_id INTEGER, hccl_op_name TEXT, "
        "group_name TEXT, band_type TEXT, transit_size NUMERIC, transit_time NUMERIC, bandwidth NUMERIC);"
        "INSERT INTO HostInfo VALUES (111, 'hostA'), (222, 'hostB');"
        "INSERT INTO RankDeviceMap VALUES (0, 0, 111), (8, 0, 222);"
        "INSERT INTO ClusterCommunicationTime VALUES "
        "('step1', 0, 'hcom_allReduce_multi_host', 'group', 1, 2), "
        "('step1', 8, 'hcom_allReduce_multi_host', 'group', 8, 9);"
        "INSERT INTO ClusterCommunicationBandwidth VALUES "
        "('step1', 0, 'hcom_allReduce_multi_host', 'group', 'HCCS', 1, 1, 1), "
        "('step1', 8, 'hcom_allReduce_multi_host', 'group', 'RDMA', 8, 8, 8);"));
    // Return the initialized connection to the pool so QueryThreadDetail reuses it.
    clusterDatabase.reset();

    const Dic::RankInfo rankInfo{"cluster", "hostB222_0 ", timelineRankId, "0", "0"};
    TrackInfoManager::Instance().SetRankListByFileId(traceDbPath, rankInfo);
    // Setting a parsed rank as the baseline registers the same RankInfo again. Exact duplicates must remain unique.
    TrackInfoManager::Instance().SetRankListByFileId(traceDbPath, rankInfo);

    SliceQuery cacheQuery;
    cacheQuery.rankId = timelineRankId;
    cacheQuery.startTime = sliceStartNs;
    cacheQuery.endTime = sliceEndNs;
    SliceCacheManager::Instance().UpdateSliceCache(
        std::to_string(trackId), {SliceDomain{sliceId, sliceStartNs, sliceEndNs, 0, ""}}, cacheQuery);

    RenderEngine renderEngine;
    auto dataEngine = std::make_shared<DataEngineMock>();
    dataEngine->id = sliceId;
    dataEngine->startTime = sliceStartNs;
    dataEngine->endTime = sliceEndNs;
    dataEngine->opName = opName;
    renderEngine.SetDataEngineInterface(dataEngine);
    ThreadDetailParams request;
    request.id = std::to_string(sliceId);
    request.metaType = "TEXT";
    request.rankId = timelineRankId;
    request.dbPath = traceDbPath;
    UnitThreadDetailBody response;

    renderEngine.QueryThreadDetail(request, response, trackId);

    // RankDeviceMap identifies hostB/device0 as global communication rank 8. Rank 0 belongs to hostA.
    ASSERT_TRUE(response.data.transitTime.has_value());
    ASSERT_TRUE(response.data.waitTime.has_value());
    EXPECT_DOUBLE_EQ(response.data.transitTime.value(), 8);
    EXPECT_DOUBLE_EQ(response.data.waitTime.value(), 9);
    ASSERT_EQ(response.data.communicationBandwidthInfo.size(), 1);
    EXPECT_EQ(response.data.communicationBandwidthInfo[0].transportType, "RDMA");
    EXPECT_DOUBLE_EQ(response.data.communicationBandwidthInfo[0].transitSize, 8);

    clusterDatabase = clusterDatabaseHandle->GetConnection();
    ASSERT_NE(clusterDatabase, nullptr);
    ASSERT_TRUE(clusterDatabase->ExecSql("UPDATE HostInfo SET hostName = 'unknownHost' WHERE hostUid = 222;"));
    clusterDatabase.reset();

    UnitThreadDetailBody missingHostMappingResponse;
    renderEngine.QueryThreadDetail(request, missingHostMappingResponse, trackId);

    // A missing explicit host/device mapping must not fall back to local device rank 0.
    EXPECT_FALSE(missingHostMappingResponse.data.transitTime.has_value());
    EXPECT_FALSE(missingHostMappingResponse.data.waitTime.has_value());
    EXPECT_TRUE(missingHostMappingResponse.data.communicationBandwidthInfo.empty());

    clusterDatabase = clusterDatabaseHandle->GetConnection();
    ASSERT_NE(clusterDatabase, nullptr);
    ASSERT_TRUE(clusterDatabase->ExecSql("UPDATE HostInfo SET hostName = 'hostB' WHERE hostUid = 222;"
                                         "INSERT INTO RankDeviceMap VALUES (9, 0, 222);"));
    clusterDatabase.reset();

    UnitThreadDetailBody ambiguousMappingResponse;
    renderEngine.QueryThreadDetail(request, ambiguousMappingResponse, trackId);

    // Never fall back to local device rank 0 when the explicit host/device mapping is not unique.
    EXPECT_FALSE(ambiguousMappingResponse.data.transitTime.has_value());
    EXPECT_FALSE(ambiguousMappingResponse.data.waitTime.has_value());
    EXPECT_TRUE(ambiguousMappingResponse.data.communicationBandwidthInfo.empty());
}

TEST_P(SingleRankCommunicationRenderEngineTest, QueryThreadDetailSupportsSingleCardPytorchAnalysisDb) {
    constexpr uint64_t trackId = 8;
    constexpr uint64_t sliceId = 1;
    constexpr uint64_t sliceStartNs = 1000000;
    constexpr uint64_t sliceEndNs = sliceStartNs + 100;
    const std::string opName = "hcom_allReduce__865_0_1";
    const std::string timelineRankId = "0";
    const std::string dbSourceDir = FileUtil::SplicePath(
        TestSuit::GetRootTestPath(), "data", "pytorch", "db", "level2", "rank0_ascend_pt", "ASCEND_PROFILER_OUTPUT");
    const std::string traceDbName =
        GetParam() == DataType::DB ? "ascend_pytorch_profiler_0.db" : "mindstudio_insight_data.db";
    const auto uniqueId = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    const std::string tempDir = FileUtil::SplicePath(::testing::TempDir(),
        "RenderEngineTest_single_rank_analysis_" + std::to_string(static_cast<int>(GetParam())) + "_" + uniqueId);
    tempDirs.emplace_back(tempDir);
    ASSERT_TRUE(fs::create_directories(tempDir));
    const std::string traceDbPath = FileUtil::SplicePath(tempDir, traceDbName);
    const std::string analysisDbPath = FileUtil::SplicePath(tempDir, "analysis.db");
    if (GetParam() == DataType::DB) {
        ASSERT_TRUE(FileUtil::CopyFileByPath(FileUtil::SplicePath(dbSourceDir, traceDbName), traceDbPath));
    } else {
        ASSERT_TRUE(CreateEmptyTextTraceDatabase(traceDbPath));
    }
    ASSERT_TRUE(FileUtil::CopyFileByPath(FileUtil::SplicePath(dbSourceDir, "analysis.db"), analysisDbPath));
    ASSERT_TRUE(FileUtil::IsRegularFile(traceDbPath));
    ASSERT_TRUE(FileUtil::IsRegularFile(analysisDbPath));

    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceDetailInfo(const SliceQuery &, CompeteSliceDomain &slice) override {
            slice.id = id;
            slice.timestamp = startTime;
            slice.endTime = endTime;
            slice.name = opName;
            slice.isCommunicationGroup = true;
            return true;
        }

        uint64_t id = 0;
        uint64_t startTime = 0;
        uint64_t endTime = 0;
        std::string opName;
    };

    auto &databaseManager = DataBaseManager::Instance();
    databaseManager.SetDataType(GetParam(), traceDbPath);
    databaseManager.SetFileType(FileType::PYTORCH, traceDbPath);
    ASSERT_TRUE(databaseManager.CreateTraceConnectionPool(timelineRankId, traceDbPath));
    ASSERT_FALSE(databaseManager.GetCommunicationDetailDatabaseHandleByFileId(traceDbPath).has_value());
    // A single-rank project still registers a synthetic project-to-rank relation, but it has no cluster DB pool.
    // This must not prevent the sibling analysis.db from being used in RANK_LOCAL mode.
    TrackInfoManager::Instance().UpdateClusterDbToFileIdMap("single-rank-project", traceDbPath);
    ASSERT_FALSE(databaseManager.HasClusterDatabase("single-rank-project"));

    SliceQuery cacheQuery;
    cacheQuery.rankId = timelineRankId;
    cacheQuery.startTime = sliceStartNs;
    cacheQuery.endTime = sliceEndNs;
    SliceCacheManager::Instance().UpdateSliceCache(
        std::to_string(trackId), {SliceDomain{sliceId, sliceStartNs, sliceEndNs, 0, ""}}, cacheQuery);

    RenderEngine renderEngine;
    auto dataEngine = std::make_shared<DataEngineMock>();
    dataEngine->id = sliceId;
    dataEngine->startTime = sliceStartNs;
    dataEngine->endTime = sliceEndNs;
    dataEngine->opName = opName;
    renderEngine.SetDataEngineInterface(dataEngine);
    ThreadDetailParams request;
    request.id = std::to_string(sliceId);
    request.metaType = "HCCL";
    request.rankId = timelineRankId;
    request.dbPath = traceDbPath;
    UnitThreadDetailBody response;

    renderEngine.QueryThreadDetail(request, response, trackId);

    EXPECT_EQ(response.data.title, opName);
    EXPECT_EQ(response.data.duration, sliceEndNs - sliceStartNs);
    ASSERT_TRUE(response.data.transitTime.has_value());
    ASSERT_TRUE(response.data.waitTime.has_value());
    EXPECT_DOUBLE_EQ(response.data.transitTime.value(), 0.23684471875);
    EXPECT_DOUBLE_EQ(response.data.waitTime.value(), 0.048080968749999994);
    ASSERT_EQ(response.data.communicationBandwidthInfo.size(), 2);
    EXPECT_EQ(response.data.communicationBandwidthInfo[0].transportType, "HCCS");
    EXPECT_DOUBLE_EQ(response.data.communicationBandwidthInfo[0].transitSize, 28.647232000000002);
    EXPECT_DOUBLE_EQ(response.data.communicationBandwidthInfo[0].transitTime, 1.8092962187500001);
    EXPECT_DOUBLE_EQ(response.data.communicationBandwidthInfo[0].bandwidth, 15.8334);
    EXPECT_EQ(response.data.communicationBandwidthInfo[1].transportType, "SDMA");
    const auto communicationDatabaseHandle = databaseManager.GetCommunicationDetailDatabaseHandleByFileId(traceDbPath);
    ASSERT_TRUE(communicationDatabaseHandle.has_value());
    EXPECT_EQ(communicationDatabaseHandle->sourceMode, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL);
    EXPECT_EQ(communicationDatabaseHandle->pool->GetDbPath(), analysisDbPath);
    ASSERT_NE(communicationDatabaseHandle->GetConnection(), nullptr);
}

INSTANTIATE_TEST_SUITE_P(
    DbAndTextTraceData, SingleRankCommunicationRenderEngineTest, ::testing::Values(DataType::DB, DataType::TEXT));

TEST_F(RenderEngineTest, QueryThreadDetailSupportsSingleCardTextCommunicationJson) {
    constexpr uint64_t trackId = 17;
    constexpr uint64_t sliceId = 4408;
    constexpr uint64_t sliceStartNs = 1695115378810042500ULL;
    constexpr uint64_t sliceEndNs = sliceStartNs + 896487;
    const std::string opName = "hcom_send__822_0";
    const std::string timelineRankId = "0";
    const std::string sourceDir = TestSuit::GetTestDataFile("test_rank_0", "ASCEND_PROFILER_OUTPUT");
    const auto uniqueId = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    const std::string tempDir =
        FileUtil::SplicePath(::testing::TempDir(), "RenderEngineTest_single_rank_text_" + uniqueId);
    tempDirs.emplace_back(tempDir);
    ASSERT_TRUE(fs::create_directories(tempDir));

    const std::string traceDbPath = FileUtil::SplicePath(tempDir, "mindstudio_insight_data.db");
    const std::string communicationJsonPath = FileUtil::SplicePath(tempDir, "communication.json");
    ASSERT_TRUE(CreateEmptyTextTraceDatabase(traceDbPath));
    ASSERT_TRUE(FileUtil::CopyFileByPath(FileUtil::SplicePath(sourceDir, "communication.json"), communicationJsonPath));
    ASSERT_FALSE(FileUtil::IsRegularFile(FileUtil::SplicePath(tempDir, "analysis.db")));

    class DataEngineMock : public DataEngine {
      public:
        bool QuerySliceDetailInfo(const SliceQuery &, CompeteSliceDomain &slice) override {
            slice.id = id;
            slice.timestamp = startTime;
            slice.endTime = endTime;
            slice.name = opName;
            slice.isCommunicationGroup = true;
            return true;
        }

        uint64_t id = 0;
        uint64_t startTime = 0;
        uint64_t endTime = 0;
        std::string opName;
    };

    auto &databaseManager = DataBaseManager::Instance();
    databaseManager.SetDataType(DataType::TEXT, traceDbPath);
    databaseManager.SetFileType(FileType::PYTORCH, traceDbPath);
    ASSERT_TRUE(databaseManager.CreateTraceConnectionPool(timelineRankId, traceDbPath));
    ASSERT_FALSE(databaseManager.GetCommunicationDetailDatabaseHandleByFileId(traceDbPath).has_value());

    SliceQuery cacheQuery;
    cacheQuery.rankId = timelineRankId;
    cacheQuery.startTime = sliceStartNs;
    cacheQuery.endTime = sliceEndNs;
    SliceCacheManager::Instance().UpdateSliceCache(
        std::to_string(trackId), {SliceDomain{sliceId, sliceStartNs, sliceEndNs, 0, ""}}, cacheQuery);

    RenderEngine renderEngine;
    auto dataEngine = std::make_shared<DataEngineMock>();
    dataEngine->id = sliceId;
    dataEngine->startTime = sliceStartNs;
    dataEngine->endTime = sliceEndNs;
    dataEngine->opName = opName;
    renderEngine.SetDataEngineInterface(dataEngine);
    ThreadDetailParams request;
    request.id = std::to_string(sliceId);
    request.metaType = "HCCL";
    request.rankId = timelineRankId;
    request.dbPath = traceDbPath;
    UnitThreadDetailBody response;

    renderEngine.QueryThreadDetail(request, response, trackId);

    EXPECT_EQ(response.data.title, opName);
    ASSERT_TRUE(response.data.transitTime.has_value());
    ASSERT_TRUE(response.data.waitTime.has_value());
    EXPECT_DOUBLE_EQ(response.data.transitTime.value(), 0.86381540625);
    EXPECT_DOUBLE_EQ(response.data.waitTime.value(), 0);
    ASSERT_EQ(response.data.communicationBandwidthInfo.size(), 4);
    const auto rdma = std::find_if(response.data.communicationBandwidthInfo.begin(),
        response.data.communicationBandwidthInfo.end(), [](const auto &item) { return item.transportType == "RDMA"; });
    ASSERT_NE(rdma, response.data.communicationBandwidthInfo.end());
    EXPECT_DOUBLE_EQ(rdma->transitSize, 20.97152);
    EXPECT_DOUBLE_EQ(rdma->transitTime, 0.86381540625);
    EXPECT_DOUBLE_EQ(rdma->bandwidth, 24.2778);
    EXPECT_TRUE(std::any_of(response.data.communicationBandwidthInfo.begin(),
        response.data.communicationBandwidthInfo.end(), [](const auto &item) {
            return item.transportType != "RDMA" && item.transitSize == 0 && item.transitTime == 0 &&
                item.bandwidth == 0;
        }));

    const auto communicationDatabaseHandle = databaseManager.GetCommunicationDetailDatabaseHandleByFileId(traceDbPath);
    ASSERT_TRUE(communicationDatabaseHandle.has_value());
    EXPECT_EQ(communicationDatabaseHandle->sourceMode, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL);
    EXPECT_EQ(communicationDatabaseHandle->pool->GetDbPath(), traceDbPath + ".communication_detail.db");
    ASSERT_NE(communicationDatabaseHandle->GetConnection(), nullptr);
}

TEST_F(RenderEngineTest, ResetBaselineReleasesSingleCardCommunicationDetailDatabase) {
    const std::string rankId = "baseline_rank";
    const std::string fileId = "baseline_trace.db";
    const auto uniqueId = std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    const std::string analysisDbPath =
        FileUtil::SplicePath(::testing::TempDir(), "RenderEngineTest_baseline_analysis_" + uniqueId + ".db");
    const std::string replacementAnalysisDbPath =
        FileUtil::SplicePath(::testing::TempDir(), "RenderEngineTest_replacement_analysis_" + uniqueId + ".db");
    tempDbPaths.emplace_back(analysisDbPath);
    tempDbPaths.emplace_back(replacementAnalysisDbPath);
    auto &databaseManager = DataBaseManager::Instance();
    databaseManager.SetRankIdFileIdMapping(rankId, fileId);
    databaseManager.CreateCommunicationDetailConnectionPool(fileId, analysisDbPath);
    auto communicationDatabaseHandle = databaseManager.GetCommunicationDetailDatabaseHandleByFileId(fileId);
    ASSERT_TRUE(communicationDatabaseHandle.has_value());
    EXPECT_EQ(communicationDatabaseHandle->sourceMode, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL);
    ASSERT_NE(communicationDatabaseHandle->GetConnection(), nullptr);
    communicationDatabaseHandle.reset();

    databaseManager.CreateCommunicationDetailConnectionPool(fileId, replacementAnalysisDbPath);
    communicationDatabaseHandle = databaseManager.GetCommunicationDetailDatabaseHandleByFileId(fileId);
    ASSERT_TRUE(communicationDatabaseHandle.has_value());
    EXPECT_EQ(communicationDatabaseHandle->pool->GetDbPath(), replacementAnalysisDbPath);
    communicationDatabaseHandle.reset();

    Dic::Module::Global::BaselineInfo baselineInfo;
    baselineInfo.rankId = rankId;
    Dic::Module::Global::BaselineManager::Instance().SetBaselineInfo(baselineInfo);
    EXPECT_TRUE(databaseManager.ResetBaseline(true));
    EXPECT_FALSE(databaseManager.GetCommunicationDetailDatabaseHandleByFileId(fileId).has_value());
    EXPECT_FALSE(databaseManager.CreateCommunicationDetailConnectionPool(
        fileId, analysisDbPath, Dic::Module::CommunicationDetailSourceMode::RANK_LOCAL, true));
    EXPECT_FALSE(databaseManager.GetCommunicationDetailDatabaseHandleByFileId(fileId).has_value());
    Dic::Module::Global::BaselineManager::Instance().Reset();
}

TEST_F(NsysRenderTest, AllStreamsSliceListAndDetailsUseOneUnionOfSourceEvents) {
    using namespace Dic::Protocol;
    using namespace NsysTest;
    ASSERT_NO_FATAL_FAILURE(Publish(Events()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(db->ExecSql("UPDATE slice SET timestamp=100,duration=id,short_name='shared';"
                            "INSERT INTO thread(track_id,pid,tid,thread_name) SELECT 90,pid,'90','Stream 12'"
                            " FROM thread WHERE track_id=2;"
                            "INSERT INTO slice(id,timestamp,duration,short_name,kind,track_id)"
                            " VALUES(90,100,10,'shared',7,90);"));
    const std::string gpu = "g:" + std::to_string(PID) + ":0:1";
    const std::string host = "h:" + std::to_string(PID);
    UnitThreadsParams selection;
    selection.rankId = rank;
    selection.endTime = 25;
    selection.metadataList = {{"all-streams", gpu, NSYS_ALL_STREAMS}, {"all-kernels", gpu, NSYS_ALL_STREAMS},
        {"all-memory", gpu, NSYS_ALL_STREAMS}, {"2", gpu, "TEXT"}, {"3", gpu, "TEXT"}, {"1", host, "TEXT"},
        {"1", host, "TEXT"}};
    UnitThreadsBody aggregate;
    ASSERT_TRUE(db->QueryThreads(selection, aggregate, 95, {0, 0, 0, 2, 3, 1, 1}));
    ASSERT_EQ(aggregate.data.size(), 1u);
    const auto &group = aggregate.data.front();
    EXPECT_EQ(group.occurrences, 6u);
    EXPECT_EQ(group.wallDuration, 25u);
    EXPECT_EQ(group.selfTime, 25u);
    EXPECT_EQ(group.processMap.at(gpu), (std::set<std::string>{"2", "3", "90"}));
    EXPECT_EQ(group.processMap.at(host), (std::set<std::string>{"1"}));
    EXPECT_EQ(group.metaTypeList, (std::set<std::string>{"TEXT"}));
    selection.metadataList = {{"all-graphs", gpu, NSYS_ALL_STREAMS}};
    UnitThreadsBody graphs;
    ASSERT_TRUE(db->QueryThreads(selection, graphs, 95, {0}));
    ASSERT_EQ(graphs.data.size(), 1u);
    EXPECT_EQ(graphs.data.front().occurrences, 1u);
    EXPECT_EQ(graphs.data.front().wallDuration, 10u);

    UnitThreadsOperatorsParams details;
    details.rankId = rank;
    details.endTime = selection.endTime;
    details.selectionMetadataList = {{"all-memory", gpu, NSYS_ALL_STREAMS}, {"all-memory", gpu, NSYS_ALL_STREAMS}};
    details.name = "shared";
    details.orderBy = "duration";
    details.order = "descend";
    details.current = 1;
    details.pageSize = 1;
    UnitThreadsOperatorsBody page;
    ASSERT_TRUE(db->QueryThreadSameOperatorsDetails(details, page, 95, {}));
    ASSERT_EQ(page.count, 2u);
    ASSERT_EQ(page.sameOperatorsDetails.size(), 1u);
    EXPECT_EQ(page.sameOperatorsDetails.front().id, "4");
    EXPECT_EQ(page.sameOperatorsDetails.front().pid, gpu);
    EXPECT_EQ(page.sameOperatorsDetails.front().tid, "2");
}

TEST_F(NsysRenderTest, ProjectedSliceListUsesGpuTimeAndKeepsHostAndProjectionDistinct) {
    using namespace Dic::Protocol;
    ASSERT_NO_FATAL_FAILURE(Publish(MixedHostActivities()));
    auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rank);
    ASSERT_NE(db, nullptr);
    ASSERT_TRUE(
        db->ExecSql("INSERT INTO slice(id,timestamp,duration,short_name,kind,track_id,depth)"
                    " SELECT 90,127,2,'phase',6,track_id,1 FROM slice WHERE id=3;"
                    "INSERT OR REPLACE INTO nsys_gpu_projection VALUES('gpu',0,3,145,200),('gpu',0,90,150,160)"));
    auto stmt =
        db->CreatPreparedStatement("SELECT t.pid,t.tid FROM slice s JOIN thread t USING(track_id) WHERE s.id=3");
    auto host = stmt ? stmt->ExecuteQuery() : nullptr;
    ASSERT_TRUE(host && host->Next());
    UnitThreadsParams selection;
    selection.rankId = rank;
    selection.startTime = 45;
    selection.endTime = 46;
    selection.metadataList = {{"all-nvtx:0", "gpu", NSYS_GPU_NVTX}, {"stream-nvtx:0", "gpu", NSYS_GPU_NVTX},
        {host->GetString("tid"), host->GetString("pid"), "TEXT"}};
    UnitThreadsBody aggregate;
    ASSERT_TRUE(db->QueryThreads(selection, aggregate, 100, {}));
    ASSERT_EQ(aggregate.data.size(), 1u);
    EXPECT_EQ(aggregate.data[0].title, "phase");
    EXPECT_EQ(aggregate.data[0].occurrences, 2u);
    EXPECT_EQ(aggregate.data[0].wallDuration, 77u);
    EXPECT_EQ(aggregate.data[0].metaTypeList, (std::set<std::string>{"TEXT", NSYS_GPU_NVTX}));
    UnitThreadsOperatorsParams details;
    details.rankId = rank;
    details.startTime = 80;
    details.endTime = 85;
    details.selectionMetadataList = selection.metadataList;
    details.name = "phase";
    details.current = 1;
    details.pageSize = 5;
    UnitThreadsOperatorsBody page;
    ASSERT_TRUE(db->QueryThreadSameOperatorsDetails(details, page, 100, {}));
    ASSERT_EQ(page.count, 1u);
    ASSERT_EQ(page.sameOperatorsDetails.size(), 1u);
    const auto &row = page.sameOperatorsDetails.front();
    EXPECT_EQ(row.id, "3");
    EXPECT_EQ(row.pid, "gpu");
    EXPECT_EQ(row.tid, "stream-nvtx:0");
    EXPECT_EQ(row.timestamp, 45u);
    EXPECT_EQ(row.duration, 55u);
    selection.startTime = 52;
    selection.endTime = 54;
    selection.metadataList.resize(1);
    UnitThreadsBody nested;
    ASSERT_TRUE(db->QueryThreads(selection, nested, 100, {}));
    ASSERT_EQ(nested.data.size(), 1u);
    EXPECT_EQ(nested.data[0].occurrences, 2u);
    EXPECT_EQ(nested.data[0].wallDuration, 65u);
    EXPECT_EQ(nested.data[0].selfTime, 65u);
}

/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include <array>
#include <thread>
#include "NsysReportFixture.h"
#include "ProjectParserNsys.h"
#include "NsysImportService.h"
#include "DataBaseManager.h"
#include "HashUtil.h"
#include "ParserStatusManager.h"
#include "SliceAnalyzer.h"
#include "TextRepository.h"

namespace Dic::Module::Timeline {
namespace {
using namespace NsysTest;
namespace fs = std::filesystem;

class NsysTraceCacheTest : public NsysReportFileFixture {
  protected:
    void SetUp() override {
        NsysReportFileFixture::SetUp();
        cacheDir = fs::current_path() / ("cache-" + dir.filename().u8string());
        ASSERT_TRUE(fs::create_directory(cacheDir));
        fileId = (cacheDir / "logical-source.db").u8string();
        rankId = "nsys:" + dir.filename().u8string();
        Write(Report(Block(Message(Events()))));
    }

    void TearDown() override {
        service.Remove(rankId);
        if (!fileId.empty()) {
#ifdef _WIN32
            service.DeleteCache(fileId);
            auto base = fs::path(FileUtil::ConvertToLongPathW(fileId)).parent_path();
            DeleteFileW((base / "nsys_cache" / ".catalog.lock").c_str());
            RemoveDirectoryW((base / "nsys_cache").c_str());
            while (base != fs::path(FileUtil::ConvertToLongPathW(cacheDir.u8string()))) {
                RemoveDirectoryW(base.c_str());
                base = base.parent_path();
            }
            RemoveDirectoryW(base.c_str());
#else
            fs::remove_all(cacheDir);
#endif
        }
        NsysReportFileFixture::TearDown();
    }

    std::string Load(const NsysImportService::Progress &progress = {}) {
        return service.Import(report.u8string(), rankId, fileId, progress).get();
    }

    void WriteProfilerOverheadReport() {
        const auto overhead = [](uint64_t thread, uint64_t start, uint64_t end, uint64_t name,
                                  const std::string &detail = "") {
            return Envelope(48, 108,
                Number(1, start) + Number(2, end) + Number(3, 146) + Number(6, 3) + Number(7, name) +
                    Number(13, thread) + detail);
        };
        const auto events = Events() + overhead(TID, 100, 160, 3) + overhead(TID, 125, 140, 4, Number(8, 3)) +
            overhead(TID + (1ULL << 24), 100, 110, 3);
        Write(Report(Block(Message(events)), "lz4", "2025@5@1", {}, Blob(1, "TLS allocation") + Blob(1, "Unknown")));
    }

    NsysImportService &service = NsysImportService::Instance();
    DataBaseManager &manager = DataBaseManager::Instance();
    fs::path cacheDir;
    std::string fileId;
    std::string rankId;
};

TEST_F(NsysTraceCacheTest, ReopensWithoutRebuildingAndRepairsCountMismatch) {
    ASSERT_EQ(Load(), "");
    const auto original = manager.GetDbPathByRankId(rankId);
    ASSERT_TRUE(manager.IsNsysReport(rankId));
    {
        auto db = manager.GetTraceDatabaseByRankId(rankId);
        ASSERT_NE(db, nullptr);
        auto stmt = db->CreatPreparedStatement("SELECT 1 FROM nsys_gpu_projection UNION ALL "
                                               "SELECT 1 FROM nsys_gpu_projection_domain LIMIT 1");
        ASSERT_NE(stmt, nullptr);
        auto rows = stmt->ExecuteQuery();
        ASSERT_NE(rows, nullptr);
        EXPECT_FALSE(rows->Next());
        EXPECT_EQ(rows->GetErrorCode(), SQLITE_DONE);
    }
    ASSERT_TRUE(service.Remove(rankId));
    bool rebuilt = false;
    ASSERT_EQ(Load([&](unsigned percent) { rebuilt |= percent == 90; }), "");
    EXPECT_FALSE(rebuilt);
    EXPECT_EQ(manager.GetDbPathByRankId(rankId), original);
    {
        auto db = manager.GetTraceDatabaseByRankId(rankId);
        ASSERT_NE(db, nullptr);
        ASSERT_TRUE(db->ExecSql("DELETE FROM flow"));
    }
    ASSERT_EQ(Load(), "");
    const auto repaired = manager.GetDbPathByRankId(rankId);
    EXPECT_NE(repaired, original);
    EXPECT_FALSE(FileUtil::IsRegularFile(original));
    service.DeleteCache(fileId);
    EXPECT_FALSE(FileUtil::IsRegularFile(repaired));
    EXPECT_FALSE(manager.IsNsysReport(rankId));
}

TEST_F(NsysTraceCacheTest, RepublishingSamePathReplacesPhysicalLaneSnapshots) {
    const auto kernel = [](uint64_t start, uint64_t end) {
        const auto gpu = Number(1, start) + Number(2, end) + Number(3, 146) + Number(4, 0) + Number(5, 1) +
            Number(6, 7) + Number(8, PID);
        return Envelope(79, 107, gpu + Blob(101, Number(1, 2) + Number(2, 1)));
    };
    Write(Report(Block(Message(kernel(10, 20)))));
    ASSERT_EQ(Load(), "");
    SliceQuery query;
    query.rankId = rankId;
    query.dbPath = fileId;
    query.trackId = 1;
    query.metaType = PROCESS_TYPE::TEXT;
    SliceAnalyzer analyzer;
    std::vector<SliceDomain> rows;
    analyzer.ComputeSliceDomainVecByTrackId(query, rows);
    ASSERT_EQ(rows.size(), 1u);
    EXPECT_EQ(rows.front().timestamp, 10u);

    Write(Report(Block(Message(kernel(100, 150) + kernel(110, 120)))));
    ASSERT_EQ(Load(), "");
    analyzer.ComputeSliceDomainVecByTrackId(query, rows);
    ASSERT_EQ(rows.size(), 2u);
    EXPECT_EQ(rows.front().timestamp, 100u);
    EXPECT_EQ(rows.back().depth, 1u);
    ASSERT_NE(SliceCacheManager::Instance().GetSliceSnapshot("1", fileId, query), nullptr);
    ASSERT_TRUE(service.Remove(rankId));
    EXPECT_EQ(SliceCacheManager::Instance().GetSliceSnapshot("1", fileId, query), nullptr);
}

TEST_F(NsysTraceCacheTest, RebuildsIncompleteGpuProjectionSchema) {
    ASSERT_EQ(Load(), "");
    for (const auto *sql : {"DROP TABLE nsys_gpu_projection", "DROP TABLE nsys_gpu_projection_domain",
             "ALTER TABLE nsys_gpu_projection RENAME COLUMN gpu_end TO old_end",
             "ALTER TABLE nsys_gpu_projection_domain RENAME COLUMN sample_id TO old_sample"}) {
        SCOPED_TRACE(sql);
        const auto original = manager.GetDbPathByRankId(rankId);
        {
            auto db = manager.GetTraceDatabaseByRankId(rankId);
            ASSERT_NE(db, nullptr);
            ASSERT_TRUE(db->ExecSql(sql));
        }
        ASSERT_TRUE(service.Remove(rankId));
        ASSERT_EQ(Load(), "");
        ASSERT_NE(manager.GetDbPathByRankId(rankId), original);
    }
}

TEST_F(NsysTraceCacheTest, StoresProfilerOverheadOnTheOwningThreadWithItsOwnDepth) {
    WriteProfilerOverheadReport();
    ASSERT_EQ(Load(), "");
    auto db = manager.GetTraceDatabaseByRankId(rankId);
    ASSERT_NE(db, nullptr);
    std::vector<std::unique_ptr<Protocol::UnitTrack>> tree;
    ASSERT_TRUE(db->QueryUnitsMetadata(rankId, tree));
    ASSERT_EQ(tree.size(), 1u);
    const auto &owners = tree.front()->children;
    ASSERT_EQ(owners.size(), 2u);
    for (size_t i = 0; i < owners.size(); ++i) {
        SCOPED_TRACE(i);
        const auto &groups = owners[i]->children;
        ASSERT_EQ(groups.size(), i == 0 ? 2u : 1u);
        const auto &threads = *groups.back();
        EXPECT_EQ(threads.metaData.processName, "Threads");
        ASSERT_EQ(threads.children.size(), 1u);
        const auto &thread = *threads.children.front();
        EXPECT_EQ(thread.metaData.processId, "thread:" + std::to_string(TID + (i << 24)));
        ASSERT_EQ(thread.children.size(), i == 0 ? 2u : 1u);
        if (i == 0) {
            EXPECT_EQ(thread.children.front()->metaData.threadName, "CUDA API");
        }
        const auto &lane = thread.children.back()->metaData;
        EXPECT_EQ(lane.threadName, "Profiler overhead");
        EXPECT_EQ(lane.nsysTrackKind, "profiler_overhead");
        EXPECT_EQ(lane.metaType, "TEXT");
        EXPECT_EQ(lane.maxDepth, i == 0 ? 2 : 1);
    }
    std::vector<Protocol::SimpleSlice> hits;
    ASSERT_TRUE(db->QueryTextSlicesByName("TLS allocation", "TEXT", hits));
    EXPECT_EQ(hits.size(), 2u);
    hits.clear();
    ASSERT_TRUE(db->QueryTextSlicesByName("Unknown", "TEXT", hits));
    ASSERT_EQ(hits.size(), 1u);
    EXPECT_EQ(hits.front().timestamp, 125u);
    EXPECT_EQ(hits.front().duration, 15u);
    SliceQuery query;
    query.rankId = rankId;
    query.sliceId = std::to_string(hits.front().id);
    CompeteSliceDomain detail;
    ASSERT_TRUE(TextRepository().QuerySliceDetailInfo(query, detail));
    document_t args;
    ASSERT_TRUE(args.Parse(detail.args.c_str()).IsObject());
    ASSERT_TRUE(args.HasMember("overheadType") && args["overheadType"].IsUint());
    EXPECT_EQ(args["overheadType"].GetUint(), 3u);
    EXPECT_FALSE(args.HasMember("returnValue"));
    EXPECT_FALSE(args.HasMember("correlationId"));
}

TEST_F(NsysTraceCacheTest, RebuildsCacheWrittenBeforeProfilerOverheadWasSupported) {
    ASSERT_EQ(Load(), "");
    const auto generation = fs::u8path(manager.GetDbPathByRankId(rankId)).parent_path();
    // A v6 cache of the mixed report contains only its CUDA slices.
    WriteProfilerOverheadReport();
    const auto legacy =
        HashUtil::CalculateFileSha256(report.u8string(), "nsys-db-v6|" + Database::GetCompileDataBaseVersion() + "|");
    {
        auto db = manager.GetTraceDatabaseByRankId(rankId);
        ASSERT_NE(db, nullptr);
        ASSERT_TRUE(db->UpdateValueIntoStatusInfoTable("Timeline files parsing status", legacy));
    }
    ASSERT_TRUE(service.Remove(rankId));
    const auto legacyDir =
        generation.parent_path() / (HashUtil::CalculateSha256(fileId).substr(0, 16) + "-" + legacy.substr(0, 24));
    fs::rename(generation, legacyDir);
    ASSERT_EQ(Load(), "");
    const auto rebuilt = manager.GetDbPathByRankId(rankId);
    EXPECT_NE(fs::u8path(rebuilt).parent_path(), legacyDir);
    ASSERT_TRUE(service.Remove(rankId));
    ASSERT_EQ(Load(), "");
    EXPECT_EQ(manager.GetDbPathByRankId(rankId), rebuilt);
    auto db = manager.GetTraceDatabaseByRankId(rankId);
    ASSERT_NE(db, nullptr);
    std::vector<Protocol::SimpleSlice> hits;
    ASSERT_TRUE(db->QueryTextSlicesByName("TLS allocation", "TEXT", hits));
    EXPECT_EQ(hits.size(), 2u);
}

TEST_F(NsysTraceCacheTest, ChangedSourceEvenWithRestoredMtimeCannotReplaceActivePool) {
    ASSERT_EQ(Load(), "");
    const auto original = manager.GetDbPathByRankId(rankId);
    Write(Report(Block(Message(Events())), "lz4", "2026@2@1"));
    const auto time = fs::last_write_time(report);
    const auto error = Load([&](unsigned percent) {
        if (percent == 95) {
            std::ofstream(report, std::ios::binary | std::ios::app) << "modified";
            fs::last_write_time(report, time);
        }
    });
    EXPECT_NE(error.find("changed"), std::string::npos) << error;
    EXPECT_EQ(manager.GetDbPathByRankId(rankId), original);
    for (const auto &entry : fs::directory_iterator(cacheDir / "nsys_cache")) {
        EXPECT_NE(entry.path().extension(), ".tmp");
    }
}

TEST_F(NsysTraceCacheTest, FailureDuringBuildReleasesStagingAndFinishesStatus) {
    EXPECT_EQ(Load([](unsigned percent) {
        if (percent == 90) {
            throw std::runtime_error("simulated interruption");
        }
    }),
        "simulated interruption");
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::FINISH);
    for (const auto &entry : fs::directory_iterator(cacheDir / "nsys_cache")) {
        EXPECT_FALSE(entry.is_directory());
    }
    EXPECT_EQ(Load(), "");
}

TEST_F(NsysTraceCacheTest, CancellationBeforeImportReplyAllowsRetry) {
    auto &status = ParserStatusManager::Instance();
    status.ResetParse();
    auto job = service.Import(report.u8string(), rankId, fileId);
    auto duplicate = service.Import(report.u8string(), rankId, fileId);
    EXPECT_TRUE(service.Remove(rankId));
    status.NotifyStartParse();
    ASSERT_TRUE(job.valid());
    EXPECT_EQ(duplicate.get(), job.get());
    EXPECT_FALSE(job.get().empty());
    EXPECT_EQ(status.GetParserStatus(rankId), ParserStatus::UN_KNOW);
    EXPECT_EQ(Load(), "");
}

TEST_F(NsysTraceCacheTest, AbandoningPreparedWorkersPreservesAnExistingRank) {
    auto &status = ParserStatusManager::Instance();
    status.ResetParse();
    auto running = service.Import(report.u8string(), rankId, fileId);
    auto duplicate = service.Prepare(report.u8string(), rankId, fileId, true);
    ASSERT_NE(duplicate, nullptr);
    auto shared = service.Start(*duplicate);
    duplicate.reset();
    auto replacement = service.Prepare(report.u8string(), rankId, fileId, false);
    ASSERT_NE(replacement, nullptr);
    replacement.reset();
    EXPECT_EQ(status.GetParserStatus(rankId), ParserStatus::INIT);
    status.NotifyStartParse();
    EXPECT_EQ(running.get(), "");
    EXPECT_EQ(shared.get(), "");
    EXPECT_TRUE(FileUtil::IsRegularFile(manager.GetDbPathByRankId(rankId)));
}

TEST_F(NsysTraceCacheTest, DirectoryReportsShareOneWorkerAndQueuedRemovalDoesNotWaitForTheGate) {
    fs::copy_file(report, dir / "second.nsys-rep");
    fs::copy_file(report, dir / "third.nsys-rep");
    const auto reports = ProjectParserNsys::FindReports(dir.u8string());
    constexpr size_t count = 3;
    ASSERT_EQ(reports.size(), count);
    std::array<std::thread::id, count> threads{};
    std::vector<std::unique_ptr<NsysImportService::PreparedImport>> pending;
    for (size_t i = 0; i < count; ++i) {
        pending.emplace_back(service.Prepare(reports[i], rankId + std::to_string(i), fileId + std::to_string(i), false,
            [&, i](unsigned) { threads[i] = std::this_thread::get_id(); }));
        ASSERT_NE(pending.back(), nullptr);
    }

    auto &status = ParserStatusManager::Instance();
    status.ResetParse();
    std::vector<std::shared_future<std::string>> results;
    for (const auto &prepared : pending) {
        results.push_back(service.Start(*prepared));
    }
    auto removal = std::async(std::launch::async, [&] { return service.Remove(rankId + "1"); });
    EXPECT_EQ(removal.wait_for(std::chrono::seconds(3)), std::future_status::ready);
    status.NotifyStartParse();
    EXPECT_TRUE(removal.get());
    EXPECT_NE(results[1].get(), "");
    EXPECT_EQ(results[0].get(), "");
    EXPECT_EQ(results[2].get(), "");
    EXPECT_EQ(service.Start(*pending[1]).get(), results[1].get());
    EXPECT_EQ(status.GetParserStatus(rankId + "1"), ParserStatus::UN_KNOW);
    EXPECT_EQ(threads[1], std::thread::id{});
    EXPECT_EQ(threads[0], threads[2]);
    for (size_t i = 0; i < count; ++i) {
        service.DeleteCache(fileId + std::to_string(i));
    }
    fs::remove(dir / "second.nsys-rep");
    fs::remove(dir / "third.nsys-rep");
}

TEST_F(NsysTraceCacheTest, ReopensLongCachePath) {
    fileId = (cacheDir / std::string(100, 'a') / std::string(100, 'b') / "logical-source.db").u8string();
    ASSERT_EQ(service.Import(report.generic_u8string(), rankId, fileId, {}).get(), "");
    const auto path = manager.GetDbPathByRankId(rankId);
    EXPECT_GT(path.size(), 260u);
    ASSERT_TRUE(service.Remove(rankId));
    bool rebuilt = false;
    ASSERT_EQ(Load([&](unsigned percent) { rebuilt |= percent == 90; }), "");
    EXPECT_FALSE(rebuilt);
    EXPECT_EQ(manager.GetDbPathByRankId(rankId), path);
    service.DeleteCache(fileId);
    EXPECT_FALSE(FileUtil::IsRegularFile(path));
}

TEST_F(NsysTraceCacheTest, CacheLeaseOutlivesTheRankWhenPoolHasAnotherReader) {
    ASSERT_EQ(Load(), "");
    const auto path = manager.GetDbPathByRankId(rankId);
    const auto alias = rankId + "-reader";
    ASSERT_TRUE(manager.AliasDerivedTextTraceConnectionPool(alias, alias, fileId));
    service.DeleteCache(fileId);
    EXPECT_TRUE(FileUtil::IsRegularFile(path));
    manager.ReleaseDatabaseByFileId(alias);
    service.DeleteCache(fileId);
    EXPECT_FALSE(FileUtil::IsRegularFile(path));
}
} // namespace
} // namespace Dic::Module::Timeline

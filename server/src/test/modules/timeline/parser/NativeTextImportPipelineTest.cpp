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
#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <future>
#include <map>
#include <cstdlib>
#include <thread>
#include "ConstantDefs.h"
#include "ImportArtifactStore.h"
#include "ImportMemoryBudget.h"
#include "NativeTextImportPipeline.h"
#include "OperatorDepthCalculator.h"
#include "TextTraceDatabase.h"
#include "TrackInfoManager.h"
#include "TextModelIdSummary.h"
#include "JsonUtil.h"
#include "EventUtil.h"

using namespace Dic;
using namespace Dic::Module;
using namespace Dic::Module::Timeline;
namespace {
TEST(NativeImportMemoryTest, LargeDbWritebackSurvivesRejectedSortAndReleasesBudget) {
    constexpr auto mib = ImportMemoryBudget::MIB;
    constexpr auto slots = 19099787ULL;
    constexpr auto available = 4 * 1024 * mib;
    {
        const ImportMemoryBudget writeback(available, slots);
        ASSERT_EQ(writeback.numericBytes, slots);
        const ImportMemoryBudget sort(available, slots * 32);
        EXPECT_EQ(sort.numericBytes, 0U);
        const ImportMemoryBudget concurrent(available, available / 8 - slots);
        EXPECT_EQ(concurrent.numericBytes, available / 8 - slots);
    }
    const ImportMemoryBudget released(available, available / 8);
    EXPECT_EQ(released.numericBytes, available / 8);
}

TEST(NativeImportMemoryTest, ConcurrentWritersShareHeadroomAndReleaseItOnFailure) {
    constexpr auto mib = ImportMemoryBudget::MIB;
    const ImportMemoryBudget first(16 * 1024 * mib, 256 * mib, true);
    EXPECT_EQ(first.cacheKiB, 512 * 1024u);
    auto second = std::async(std::launch::async, [=]() {
        const ImportMemoryBudget budget(16 * 1024 * mib, 256 * mib, true);
        EXPECT_EQ(budget.cacheKiB, 0u);
        EXPECT_LE(budget.numericBytes + budget.numericBytes / 2, 128 * mib);
        throw std::runtime_error("cancelled");
    });
    EXPECT_THROW(second.get(), std::runtime_error);
    const ImportMemoryBudget retry(16 * 1024 * mib, 64 * mib, true);
    EXPECT_EQ(retry.numericBytes, 64 * mib);
    EXPECT_EQ(retry.cacheKiB, 32 * 1024u);
}

TEST(NativeImportMemoryTest, PrefetchUsesOnlyUnreservedHeadroom) {
    constexpr auto mib = ImportMemoryBudget::MIB;
    const ImportMemoryBudget low(0, 256 * mib, true, true);
    EXPECT_EQ(low.prefetchBytes, 0u);
    const ImportMemoryBudget first(16 * 1024 * mib, 256 * mib, true, true);
    EXPECT_EQ(first.cacheKiB, 512 * 1024u);
    EXPECT_EQ(first.prefetchBytes, 116 * mib);
    const ImportMemoryBudget concurrent(16 * 1024 * mib, 256 * mib, true, true);
    EXPECT_EQ(concurrent.prefetchBytes, 0u);
}

TEST(NativeImportMemoryTest, LowMemoryUsesSpillAndRespectsSmallerCallerBudget) {
    constexpr auto mib = ImportMemoryBudget::MIB;
    const ImportMemoryBudget low(0, 256 * mib, true);
    EXPECT_EQ(low.numericBytes, 8 * mib);
    EXPECT_EQ(low.cacheKiB, 0u);
    const ImportMemoryBudget custom(16 * 1024 * mib, 256, false);
    EXPECT_EQ(custom.numericBytes, 256u);
    EXPECT_EQ(custom.cacheKiB, 0u);
}

class NativeDatabase : public TextTraceDatabase {
  public:
    explicit NativeDatabase(std::recursive_mutex &mutex) : TextTraceDatabase(mutex) {}
    sqlite3 *Handle() { return db; }
};
class NativeTextImportPipelineTest : public testing::Test {
  protected:
    std::recursive_mutex sqlMutex;
    std::shared_ptr<NativeDatabase> database;
    std::filesystem::path directory;
    std::atomic<bool> cancelled{false};
    std::string rank;
    void SetUp() override {
        directory = std::filesystem::temp_directory_path() /
            ("native-import-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        ASSERT_TRUE(std::filesystem::create_directory(directory));
        rank = (directory / "trace.json").u8string();
        database = std::make_shared<NativeDatabase>(sqlMutex);
        ASSERT_TRUE(database->Database::OpenDb((directory / "trace.db").u8string(), false));
        ASSERT_TRUE(database->CreateTable());
        // 与生产路径一致，写入前先建立未完成标记，避免事后建表使摘要失效。
        ASSERT_TRUE(database->UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
        ASSERT_TRUE(database->UpdateParseStatus(NOT_FINISH_STATUS));
    }
    void TearDown() override {
        database.reset();
        TrackInfoManager::Instance().RemoveFile(rank, rank);
        std::error_code ignored;
        std::filesystem::remove_all(directory, ignored);
    }
    std::unique_ptr<NativeTextImportPipeline> Pipeline(size_t numericBytes = 256, size_t queueBytes = 32768) {
        return std::make_unique<NativeTextImportPipeline>(
            database, rank, [&]() { return cancelled.load(); }, numericBytes, queueBytes);
    }
    static Trace::Slice Slice(
        int64_t start, int64_t end, const std::string &name, const std::string &group = "", bool python = false) {
        Trace::Slice slice;
        slice.ts = start;
        slice.end = end;
        slice.dur = end - start;
        slice.name = name;
        slice.pid = "p";
        slice.tid = "t";
        slice.groupId = group;
        if (python) {
            slice.cat = "python_function";
        }
        return slice;
    }
    static NativeImportBatch Batch(std::vector<Trace::Slice> slices) {
        NativeImportBatch batch;
        for (auto &slice : slices) {
            batch.Append(std::move(slice));
        }
        return batch;
    }
    int Count(const std::string &table) {
        auto stmt = database->CreatPreparedStatement("SELECT COUNT(*) FROM " + table);
        auto row = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
        return row && row->Next() ? row->GetInt32(0) : -1;
    }
    bool WaitWritten(NativeTextImportPipeline &pipeline) {
        const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(3);
        while (pipeline.WrittenSliceCount() == 0 && std::chrono::steady_clock::now() < end) {
            std::this_thread::yield();
        }
        return pipeline.WrittenSliceCount() != 0;
    }
    std::map<std::string, std::string> LegacyModels(const std::string &query = TEXT_MODEL_ID_SQL) {
        std::map<std::string, std::string> result;
        auto stmt = database->CreatPreparedStatement(query);
        if (!stmt) {
            ADD_FAILURE() << "legacy query prepare failed";
            return result;
        }
        auto rows = stmt->ExecuteQuery();
        if (!rows) {
            ADD_FAILURE() << "legacy query failed";
            return result;
        }
        while (rows->Next()) {
            auto args = rows->GetString(2);
            std::string error;
            auto doc = JsonUtil::TryParse(args, error);
            if (!doc || !error.empty()) {
                continue;
            }
            std::string model;
            if (JsonUtil::IsJsonKeyValid(*doc, "Model Id")) {
                model = JsonUtil::GetString(*doc, "Model Id");
            }
            if (JsonUtil::IsJsonKeyValid(*doc, "model id")) {
                model = JsonUtil::GetString(*doc, "model id");
            }
            result[rows->GetString(0)] = model;
        }
        EXPECT_EQ(rows->GetErrorCode(), SQLITE_DONE);
        return result;
    }
    void ExpectDepthEquality() {
        auto stmt =
            database->CreatPreparedStatement("SELECT track_id,CASE WHEN cat='python_function' THEN 1 ELSE 0 END,"
                                             "id,MAX(timestamp,0),MAX(end_time,timestamp,0),COALESCE(group_id,''),"
                                             "depth FROM slice ORDER BY 1,2,timestamp,id");
        auto rows = stmt->ExecuteQuery();
        std::map<std::pair<uint64_t, uint32_t>, std::vector<SliceDomain>> lanes;
        std::map<uint64_t, uint32_t> actual;
        while (rows->Next()) {
            SliceDomain s;
            s.id = rows->GetUint64(2);
            s.timestamp = rows->GetUint64(3);
            s.endTime = rows->GetUint64(4);
            s.groupId = rows->GetString(5);
            actual[s.id] = rows->GetUint32(6);
            lanes[{rows->GetUint64(0), rows->GetUint32(1)}].push_back(s);
        }
        ASSERT_EQ(rows->GetErrorCode(), SQLITE_DONE);
        for (auto &[lane, slices] : lanes) {
            OperatorDepthCalculator::AssignDepths(slices);
            for (const auto &s : slices) {
                EXPECT_EQ(actual[s.id], s.depth) << s.id;
            }
        }
    }
};
}

TEST_F(NativeTextImportPipelineTest, SliceArgsRemainOwnedAcrossReuseAndOversizedPayloads) {
    NativeImportBatch batch;
    const std::string large(100000, 'a');
    const std::vector<std::string> inputs = {R"({"ph":"X","args":{"n":42,"s":"a\u0000b"}})",
        R"({"ph":"X","args":{"large":")" + large + R"("}})", R"({"ph":"X","args":[true,null]})", R"({"ph":"X"})",
        R"({"ph":"X","args":"text"})"};
    for (const auto &input : inputs) {
        document_t doc;
        doc.Parse<rapidjson::kParseNumbersAsStringsFlag>(input.c_str());
        ASSERT_FALSE(doc.HasParseError());
        auto *slice = dynamic_cast<Trace::Slice *>(EventUtil::Instance().FromJson(doc, "X"));
        ASSERT_NE(slice, nullptr);
        batch.Append(std::move(*slice));
    }
    const auto args = [&](size_t i) { return std::get<Trace::Slice>(batch.events[i]).args; };
    EXPECT_EQ(args(0), R"({"n":"42","s":"a\u0000b"})");
    EXPECT_EQ(args(1), R"({"large":")" + large + R"("})");
    EXPECT_EQ(args(2), "[true,null]");
    EXPECT_FALSE(args(3));
    EXPECT_EQ(args(4), "text");
}

TEST_F(NativeTextImportPipelineTest, ReusableFactoriesRefillMovedTypesAndPreserveMetadataRetainedFields) {
    auto convert = [](const char *json, const std::string &type) {
        document_t doc;
        doc.Parse(json);
        if (doc.HasParseError()) {
            return static_cast<Trace::Event *>(nullptr);
        }
        return EventUtil::Instance().FromJson(doc, type);
    };
    auto first = dynamic_cast<Trace::Slice *>(
        convert(R"({"ph":"X","pid":1,"tid":2,"ts":1,"dur":2,"name":"first","args":{"value":"first"}})", "X"));
    ASSERT_NE(first, nullptr);
    auto moved = std::move(*first);
    EXPECT_EQ(moved.type, "X");
    auto second = dynamic_cast<Trace::Slice *>(convert(R"({"ph":"I","pid":1,"tid":3,"ts":2,"name":"second"})", "I"));
    ASSERT_NE(second, nullptr);
    EXPECT_EQ(second->type, "I");
    EXPECT_EQ(second->name, "second");
    EXPECT_FALSE(second->args);
    EXPECT_EQ(moved.name, "first");
    ASSERT_TRUE(moved.args);
    EXPECT_NE(moved.args->find("first"), std::string::npos);
    auto start = dynamic_cast<Trace::Flow *>(convert(R"({"ph":"s","pid":1,"tid":2,"ts":1,"id":7,"name":"flow"})", "s"));
    ASSERT_NE(start, nullptr);
    auto movedFlow = std::move(*start);
    EXPECT_EQ(movedFlow.type, "s");
    auto end = dynamic_cast<Trace::Flow *>(convert(R"({"ph":"f","pid":1,"tid":3,"ts":2,"id":7,"name":"flow"})", "f"));
    ASSERT_NE(end, nullptr);
    EXPECT_EQ(end->type, "f");
    EXPECT_EQ(end->flowId, movedFlow.flowId);
    auto counter =
        dynamic_cast<Trace::Counter *>(convert(R"({"ph":"C","pid":1,"ts":1,"name":"count","args":{"value":7}})", "C"));
    ASSERT_NE(counter, nullptr);
    auto movedCounter = std::move(*counter);
    EXPECT_EQ(movedCounter.type, "C");
    auto counter2 =
        dynamic_cast<Trace::Counter *>(convert(R"({"ph":"C","pid":1,"ts":2,"name":"count2","args":{"value":8}})", "C"));
    ASSERT_NE(counter2, nullptr);
    EXPECT_EQ(counter2->type, "C");
    EXPECT_NE(counter2->args, movedCounter.args);
    auto metadata = dynamic_cast<Trace::MetaData *>(convert(
        R"({"ph":"M","pid":1,"tid":2,"name":"thread_name","args":{"name":"Stream retained","labels":"label","sort_index":7}})",
        "M"));
    ASSERT_NE(metadata, nullptr);
    auto owned = *metadata;
    auto transferred = std::move(owned); // 与元数据处理一致，先复制再移交。
    EXPECT_EQ(metadata->type, "M");
    EXPECT_EQ(transferred.args.name, "Stream retained");
    auto late =
        dynamic_cast<Trace::MetaData *>(convert(R"({"ph":"M","pid":1,"tid":2,"name":"thread_sort_index"})", "M"));
    ASSERT_NE(late, nullptr);
    EXPECT_EQ(late->type, "M");
    EXPECT_EQ(late->args.name, "Stream retained");
    EXPECT_EQ(late->args.labels, "label");
    EXPECT_EQ(late->args.sortIndex, 7);
}

TEST_F(NativeTextImportPipelineTest, EarlyFactsAndStableSourceIdsWithOutOfOrderProducers) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    ASSERT_TRUE(pipeline->Submit(1, Batch({Slice(7, 10, "future")})));
    pipeline->EndFragment(1, true);
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 9, "first"), Slice(0, 4, "tie")})));
    // 首个分片尚未结束，事件已写入 SQLite。
    ASSERT_TRUE(WaitWritten(*pipeline));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(2, 8, "python", "", true)})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_LT(pipeline->GetStatistics().firstInsertCompletedFragments, 2);
    EXPECT_LE(pipeline->GetStatistics().peakQueuedBytes, 32768);
    EXPECT_FALSE(pipeline->GetStatistics().groupedCompatibilityPath);
    auto stmt = database->CreatPreparedStatement("SELECT id,name FROM slice ORDER BY id");
    auto rows = stmt->ExecuteQuery();
    uint64_t id = 0;
    for (const auto &name : {"first", "tie", "python", "future"}) {
        ASSERT_TRUE(rows->Next());
        EXPECT_EQ(rows->GetUint64(0), ++id);
        EXPECT_EQ(rows->GetString(1), name);
    }
    EXPECT_FALSE(rows->Next());
    EXPECT_EQ(Count("slice"), 4);
    ExpectDepthEquality();
}

TEST_F(NativeTextImportPipelineTest, OrderedOverlapsAreInsertedAtFinalDepthAcrossBatches) {
    ASSERT_TRUE(database->ExecSql("PRAGMA cache_size=-8192"));
    ASSERT_TRUE(database->ExecSql("CREATE TEMP TRIGGER reject_rewrite BEFORE UPDATE OF depth ON slice "
                                  "BEGIN SELECT RAISE(ABORT,'unexpected update'); END"));
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 10, "outer"), Slice(0, 5, "tie")})));
    ASSERT_TRUE(pipeline->Submit(
        0, Batch({Slice(1, 6, "inner"), Slice(1, 5, "py", "", true), Slice(5, 7, "reuse"), Slice(10, 11, "next")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(pipeline->GetStatistics().changedDepths, 0u);
    EXPECT_EQ(Count("slice WHERE depth>0"), 3);
    ExpectDepthEquality();
    auto stmt = database->CreatPreparedStatement("PRAGMA cache_size");
    auto row = stmt->ExecuteQuery();
    ASSERT_TRUE(row && row->Next());
    EXPECT_EQ(row->GetInt64(0), -8192);
}

TEST_F(NativeTextImportPipelineTest, BatchPredictionKeepsSourceIdsAndAvoidsLocalInversionUpdates) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(
        0, Batch({Slice(5, 9, "inner"), Slice(1, 12, "outer"), Slice(5, 7, "tie"), Slice(2, 11, "python", "", true)})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([] { return true; }));
    EXPECT_EQ(pipeline->GetStatistics().changedDepths, 0u);
    EXPECT_EQ(Count("slice WHERE (id=1 AND name='inner' AND depth=1) OR (id=2 AND name='outer' AND depth=0) "
                    "OR (id=3 AND name='tie' AND depth=2) OR (id=4 AND name='python' AND depth=0)"),
        4);
    ExpectDepthEquality();
}

TEST_F(NativeTextImportPipelineTest, LateGroupCorrectsPreviouslyPredictedNonzeroDepthBackToZero) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(4, 10, "late"), Slice(5, 8, "predicted-one")})));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 5, "first", "group")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(Count("slice WHERE id=2 AND depth=0"), 1);
    EXPECT_EQ(Count("slice WHERE id=1 AND depth=1"), 1);
    ExpectDepthEquality();
}

TEST_F(NativeTextImportPipelineTest, ForcedNumericSpillMatchesDepthCalculatorIncludingTiesAndPython) {
    auto pipeline = Pipeline(40 * 2);
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    for (int64_t i = 0; i < 137; ++i) {
        ASSERT_TRUE(pipeline->Submit(
            0, Batch({Slice((i * 19) % 71, (i * 19) % 71 + i % 9, "row-" + std::to_string(i), "", i % 3 == 0)})));
    }
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_GT(pipeline->GetStatistics().numericRuns, 32);
    EXPECT_EQ(Count("slice"), 137);
    ExpectDepthEquality();
}

TEST_F(NativeTextImportPipelineTest, GroupsRemainSharedAndIndependentAcrossPythonLanes) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    ASSERT_TRUE(pipeline->Submit(1, Batch({Slice(8, 12, "late-group", "g"), Slice(5, 7, "ordinary")})));
    pipeline->EndFragment(1, true);
    ASSERT_TRUE(pipeline->Submit(
        0, Batch({Slice(0, 4, "early-group", "g"), Slice(1, 9, "overlap"), Slice(2, 8, "python", "g", true)})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_TRUE(pipeline->GetStatistics().groupedCompatibilityPath);
    ExpectDepthEquality();
}

TEST_F(NativeTextImportPipelineTest, RecordLargerThanQueuePreservesEmbeddedNull) {
    auto pipeline = Pipeline(256, 1024);
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    auto slice = Slice(10, 20, "large");
    slice.args = std::string(2048, 'x');
    (*slice.args)[7] = '\0';
    const auto size = slice.args->size();
    ASSERT_TRUE(pipeline->Submit(0, Batch({std::move(slice)})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    auto query = database->CreatPreparedStatement("SELECT length(CAST(args AS BLOB)),cat IS NULL,depth FROM slice");
    auto rows = query->ExecuteQuery();
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64(0), size);
    EXPECT_EQ(rows->GetInt32(1), 1);
    EXPECT_EQ(rows->GetInt32(2), 0);
}

TEST_F(NativeTextImportPipelineTest, FingerprintFailureAndCancellationRollBackEarlyFacts) {
    for (bool cancel : {false, true}) {
        auto pipeline = Pipeline();
        ASSERT_TRUE(pipeline->ConfigureFragments(2));
        ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(1, 2, "must-rollback")})));
        ASSERT_TRUE(WaitWritten(*pipeline));
        pipeline->EndFragment(0, true);
        if (cancel) {
            cancelled = true;
        }
        pipeline->EndFragment(1, !cancel);
        EXPECT_FALSE(pipeline->Finish([]() { return false; }));
        EXPECT_EQ(Count("slice"), 0);
        EXPECT_EQ(Count("thread"), 0);
        EXPECT_FALSE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
        cancelled = false;
    }
}

TEST_F(NativeTextImportPipelineTest, SealingAnIncompleteFragmentRollsBackWrittenRows) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 1, "unfinished")})));
    ASSERT_TRUE(WaitWritten(*pipeline));
    auto finish = std::async(std::launch::async, [&]() { return pipeline->Finish([] { return true; }); });
    const auto status = finish.wait_for(std::chrono::seconds(3));
    if (status != std::future_status::ready) {
        pipeline->Abort();
    }
    EXPECT_EQ(status, std::future_status::ready);
    EXPECT_FALSE(finish.get());
    EXPECT_EQ(Count("slice"), 0);
    EXPECT_FALSE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST_F(NativeTextImportPipelineTest, FutureQueueCannotStarveHeadAndAbortWakesBlockedProducer) {
    auto pipeline = Pipeline(256, 2048);
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    auto future = std::async(std::launch::async, [&]() {
        for (int i = 0; i < 100; ++i) {
            if (!pipeline->Submit(1, Batch({Slice(i, i + 1, "future")}))) {
                return false;
            }
        }
        return true;
    });
    const bool submitted = pipeline->Submit(0, Batch({Slice(1, 2, "head")}));
    const bool written = submitted && WaitWritten(*pipeline);
    pipeline->Abort();
    ASSERT_EQ(future.wait_for(std::chrono::seconds(3)), std::future_status::ready);
    EXPECT_FALSE(future.get());
    EXPECT_FALSE(pipeline->Finish([]() { return true; }));
    EXPECT_TRUE(submitted);
    EXPECT_TRUE(written);
    EXPECT_EQ(Count("slice"), 0);
}

TEST_F(NativeTextImportPipelineTest, MultiEventHeadAdvancesWhenNextFragmentOccupiesItsReservation) {
    auto head = Batch({Slice(1, 2, std::string(4096, 'a')), Slice(2, 3, "second")});
    auto pipeline = Pipeline(256, head.Bytes());
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    ASSERT_TRUE(pipeline->Submit(1, Batch({Slice(3, 4, "future")})));
    pipeline->EndFragment(1, true);
    auto submitted = std::async(std::launch::async, [&] { return pipeline->Submit(0, std::move(head)); });
    if (submitted.wait_for(std::chrono::seconds(3)) != std::future_status::ready) {
        pipeline->Abort();
    }
    ASSERT_TRUE(submitted.get());
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([] { return true; }));
    EXPECT_EQ(Count("slice WHERE id=timestamp"), 3);
}

TEST_F(NativeTextImportPipelineTest, NextFragmentCanQueueBehindLargeHeadWithoutLosingSourceOrder) {
    const auto bytes = Batch({Slice(1, 2, "next")}).Bytes();
    auto pipeline = Pipeline(256, 4 * bytes);
    ASSERT_TRUE(pipeline->ConfigureFragments(4));
    ASSERT_TRUE(pipeline->Submit(2, Batch({Slice(3, 4, "late")})));
    auto distant = std::async(std::launch::async, [&]() { return pipeline->Submit(3, Batch({Slice(4, 5, "last")})); });
    const bool held = distant.wait_for(std::chrono::milliseconds(50)) == std::future_status::timeout;
    auto producer = std::async(std::launch::async, [&]() {
        if (!pipeline->Submit(1, Batch({Slice(2, 3, "next")}))) {
            return false;
        }
        auto head = Slice(1, 2, "head");
        head.args = std::string(2 * bytes, 'x');
        return pipeline->Submit(0, Batch({head}));
    });
    if (producer.wait_for(std::chrono::seconds(3)) != std::future_status::ready) {
        pipeline->Abort();
    }
    const bool submitted = producer.get();
    for (size_t i = 0; i < 3; ++i) {
        pipeline->EndFragment(i, submitted);
    }
    if (distant.wait_for(std::chrono::seconds(3)) != std::future_status::ready) {
        pipeline->Abort();
    }
    pipeline->EndFragment(3, distant.get());
    ASSERT_TRUE(pipeline->Finish([] { return true; }));
    EXPECT_TRUE(held);
    EXPECT_EQ(Count("slice"), 4);
    EXPECT_EQ(Count("slice WHERE id=timestamp"), 4);
}

TEST_F(NativeTextImportPipelineTest, DecoderWindowBoundsDomLifetimeAndAdvancesWithSourceHead) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(6));
    auto later = std::async(std::launch::async, [&]() { return pipeline->WaitForDecoderWindow(4); });
    const bool initiallyBlocked = later.wait_for(std::chrono::milliseconds(20)) == std::future_status::timeout;
    pipeline->EndFragment(0, true);
    const bool becameReady = later.wait_for(std::chrono::seconds(3)) == std::future_status::ready;
    if (!becameReady) {
        pipeline->Abort();
    }
    const bool allowed = later.get();
    for (size_t i = 1; i < 6; ++i) {
        pipeline->EndFragment(i, true);
    }
    EXPECT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_TRUE(initiallyBlocked);
    EXPECT_TRUE(becameReady);
    EXPECT_TRUE(allowed);
}

TEST_F(NativeTextImportPipelineTest, LateSliceCoversRepeatedFlowsWithoutFlowDelete) {
    auto denyFlowDelete = [](void *, int action, const char *table, const char *, const char *, const char *) {
        return action == SQLITE_DELETE && table && std::string(table) == "flow" ? SQLITE_DENY : SQLITE_OK;
    };
    ASSERT_EQ(sqlite3_set_authorizer(database->Handle(), denyFlowDelete, nullptr), SQLITE_OK);
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    NativeImportBatch batch;
    for (int i = 0; i < 3; ++i) {
        Trace::Flow flow;
        flow.pid = "p";
        flow.tid = "t";
        flow.ts = i;
        flow.type = "s";
        flow.flowId = "shared";
        batch.Append(std::move(flow));
    }
    ASSERT_TRUE(pipeline->Submit(0, std::move(batch)));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Submit(1, Batch({Slice(0, 10, "later")})));
    pipeline->EndFragment(1, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(Count("flow"), 3);
}

TEST_F(NativeTextImportPipelineTest, MissingSliceStillRemovesOnlyOrphanFlows) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    auto batch = Batch({Slice(0, 10, "covered")});
    for (const char *tid : {"t", "other"}) {
        Trace::Flow flow;
        flow.pid = "p";
        flow.tid = tid;
        flow.ts = 1;
        flow.type = "s";
        flow.flowId = tid;
        batch.Append(std::move(flow));
    }
    ASSERT_TRUE(pipeline->Submit(0, std::move(batch)));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(Count("flow"), 1);
    EXPECT_EQ(Count("flow WHERE flow_id='t'"), 1);
}

TEST_F(NativeTextImportPipelineTest, ExistingFlowOutsideWriterIsStillChecked) {
    ASSERT_TRUE(database->ExecSql("INSERT INTO flow(track_id,flow_id) VALUES(NULL,'old')"));
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 10, "covered")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(Count("flow"), 0);
}

TEST_F(NativeTextImportPipelineTest, TriggerGeneratedFlowOutsideWriterIsStillChecked) {
    ASSERT_TRUE(database->ExecSql("CREATE TEMP TRIGGER extra_flow AFTER INSERT ON slice BEGIN "
                                  "INSERT INTO flow(track_id,flow_id) VALUES(NULL,'generated'); END"));
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(0, 10, "covered")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    EXPECT_EQ(Count("flow"), 0);
}

TEST_F(NativeTextImportPipelineTest, ExplicitMetadataOverridesDefaultsAndNativeFlowCounterFactsSurvive) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    NativeImportBatch batch;
    auto slice = Slice(10, 30, "UTF8-事件");
    slice.args = std::string("a\0b", 3);
    batch.Append(std::move(slice));
    Trace::MetaData process;
    process.pid = "p";
    process.name = "process_name";
    process.args.name = "explicit-process";
    batch.Append(std::move(process));
    Trace::MetaData thread;
    thread.pid = "p";
    thread.tid = "t";
    thread.name = "thread_name";
    thread.args.name = "explicit-thread";
    batch.Append(std::move(thread));
    Trace::Flow flow;
    flow.pid = "p";
    flow.tid = "t";
    flow.ts = 11;
    flow.type = "s";
    flow.flowId = "flow-id";
    flow.name = "flow-name";
    flow.cat = "flow-cat";
    batch.Append(std::move(flow));
    Trace::Counter counter;
    counter.pid = "p";
    counter.tid = "counter";
    counter.ts = 50;
    counter.name = "frequency";
    counter.args = "{\"value\":\"7\"}";
    batch.Append(std::move(counter));
    ASSERT_TRUE(pipeline->Submit(0, std::move(batch)));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    auto names = database->CreatPreparedStatement(
        "SELECT p.process_name,t.thread_name FROM process p JOIN thread t ON p.pid=t.pid WHERE t.tid='t'");
    auto row = names->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetString(0), "explicit-process");
    EXPECT_EQ(row->GetString(1), "explicit-thread");
    auto facts = database->CreatPreparedStatement("SELECT id,name,hex(args),cat IS NULL FROM slice");
    row = facts->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetInt32(0), 1);
    EXPECT_EQ(row->GetString(1), "UTF8-事件");
    EXPECT_EQ(row->GetString(2), "610062");
    EXPECT_EQ(row->GetInt32(3), 1);
    auto points = database->CreatPreparedStatement("SELECT flow_id,name,timestamp,type,cat FROM flow");
    row = points->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetString(0), "flow-id");
    EXPECT_EQ(row->GetString(1), "flow-name");
    EXPECT_EQ(row->GetInt32(2), 11);
    EXPECT_EQ(row->GetString(3), "s");
    EXPECT_EQ(row->GetString(4), "flow-cat");
    auto counters = database->CreatPreparedStatement("SELECT name,timestamp,cat IS NULL,args FROM counter");
    row = counters->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetString(0), "frequency");
    EXPECT_EQ(row->GetInt32(1), 50);
    EXPECT_EQ(row->GetInt32(2), 1);
    EXPECT_EQ(row->GetString(3), "{\"value\":\"7\"}");
}

TEST_F(NativeTextImportPipelineTest, PublishedSummariesSurviveCompletionPrecheckAndCachePreparation) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(10, 30, "outer"), Slice(15, 20, "inner")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    ASSERT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH"));
    ASSERT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_TIME"));
    ASSERT_TRUE(database->CreateTraceTaskSummaryTable());
    ASSERT_TRUE(database->CreateTraceIrqDetailTable());
    auto prepared = ImportArtifactStore::Prepare(*database, "slice_depth", "SELECT MAX(depth)+1 FROM slice");
    ASSERT_NE(prepared, nullptr);
    auto row = prepared->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetInt32(0), 2);
    ASSERT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH"));
    ASSERT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_TIME"));
    auto summary = database->CreatPreparedStatement("SELECT maxDepth FROM INSIGHT_IMPORT_TEXT_DEPTH");
    ASSERT_NE(summary, nullptr);
    row = summary->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetInt32(0), 2);
    auto time = database->CreatPreparedStatement("SELECT * FROM INSIGHT_IMPORT_TEXT_TIME");
    ASSERT_NE(time, nullptr);
    row = time->ExecuteQuery();
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetInt32(0), 10);
    EXPECT_EQ(row->GetInt32(1), 30);
}

TEST_F(NativeTextImportPipelineTest, MissingStatusPreconditionIsARealSchemaInvalidationNotAUsableSummary) {
    // 故意省略初始化时的状态标记。
    ASSERT_TRUE(database->ExecSql("DROP TABLE status_info"));
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(10, 30, "outer"), Slice(15, 20, "inner")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }));
    ASSERT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH"));
    EXPECT_FALSE(ImportArtifactStore::IsCurrent(*database));
    auto query = ImportArtifactStore::Prepare(*database, "slice_depth", "SELECT MAX(depth)+1 FROM slice");
    ASSERT_NE(query, nullptr);
    auto row = query->ExecuteQuery();
    ASSERT_NE(row, nullptr);
    ASSERT_TRUE(row->Next());
    EXPECT_EQ(row->GetInt32(0), 2);
    EXPECT_FALSE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH"));
    EXPECT_FALSE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_TIME"));
}

TEST_F(NativeTextImportPipelineTest, ModelTextPredicateMatchesSqliteIncludingEmbeddedNullAndNonKeys) {
    const std::vector<std::string> cases = {"", "model", "MODEL ID", "Model Id", "model  id", "model\tid", "xmodel idy",
        "{\"nested\":{\"MODEL ID\":3}}", "{\"value\":\"model id\"}", "{\"model\\u0020id\":\"x\"}",
        std::string("a\0MODEL ID", 10), std::string("MODEL ID\0x", 10), "模型 model Id", "mODeL iD"};
    auto stmt = database->CreatPreparedStatement("SELECT INSTR(LOWER(?),'model id')>0");
    ASSERT_NE(stmt, nullptr);
    for (const auto &args : cases) {
        stmt->Reset();
        auto rows = stmt->ExecuteQuery(args);
        ASSERT_NE(rows, nullptr);
        ASSERT_TRUE(rows->Next());
        EXPECT_EQ(IsTextModelIdCandidate(args), rows->GetInt32(0) != 0) << args;
    }
    EXPECT_EQ(ParseTextModelId("{\"Model Id\":\"first\",\"model id\":\"second\"}"),
        std::make_pair(true, std::string("second")));
    EXPECT_EQ(
        ParseTextModelId("{\"Model Id\":\"first\",\"model id\":null}"), std::make_pair(true, std::string("first")));
    EXPECT_EQ(ParseTextModelId("{\"Model Id\":\"first\",\"model id\":3}"), std::make_pair(true, std::string("")));
    EXPECT_EQ(ParseTextModelId("{\"Model Id\":\"a\\u0000b\"}"), std::make_pair(true, std::string("a")));
    EXPECT_EQ(ParseTextModelId("invalid model id"), std::make_pair(false, std::string("")));
    EXPECT_EQ(ParseTextModelId("{\"model id\":\"first-duplicate\",\"model id\":\"second-duplicate\"}"),
        std::make_pair(true, std::string("first-duplicate")));
}

TEST_F(NativeTextImportPipelineTest, ModelSummaryUsesGuardedRepresentativeAndFinalMetadataAcrossFragments) {
    auto slice = [](const std::string &pid, const std::string &tid, const std::string &args) {
        auto s = Slice(10, 20, "model");
        s.pid = pid;
        s.tid = tid;
        s.args = args;
        return s;
    };
    auto metadata = [](const std::string &pid, const std::string &tid, const std::string &name) {
        Trace::MetaData m;
        m.name = "thread_name";
        m.pid = pid;
        m.tid = tid;
        m.args.name = name;
        return m;
    };
    NativeImportBatch head, tail;
    head.Append(slice("p", "same", "{\"Model Id\":\"first\",\"model id\":\"winner\"}"));
    head.Append(slice("p", "same", "{\"model id\":\"must-not-replace\"}"));
    head.Append(slice("q", "same", "{\"model id\":\"other-track\"}"));
    head.Append(slice("p", "bad", "invalid model id"));
    head.Append(slice("p", "bad", "{\"model id\":\"must-not-rescue\"}"));
    head.Append(slice("p", "nested", "{\"nested\":{\"model id\":\"not-a-top-level-key\"}}"));
    head.Append(slice("p", "typed", "{\"Model Id\":\"x\",\"model id\":false}"));
    head.Append(slice("p", "null", "{\"Model Id\":\"x\",\"model id\":null}"));
    head.Append(slice("p", "renamed", "{\"model id\":\"excluded\"}"));
    head.Append(metadata("p", "renamed", "Stream old"));
    const std::string nulTid("n\0t", 3);
    head.Append(slice("p", nulTid, "{\"model id\":\"NUL\\u0000tail\"}"));
    for (const auto &tid : {"same", "bad", "nested", "typed", "null"}) {
        tail.Append(metadata("p", tid, "Stream final"));
    }
    tail.Append(metadata("q", "same", "Stream other"));
    tail.Append(metadata("p", nulTid, "Stream nul"));
    tail.Append(metadata("p", "renamed", "not Stream"));
    auto pipeline = Pipeline(256, 131072);
    ASSERT_TRUE(pipeline->ConfigureFragments(2));
    // 后续分片的元数据先到，仍应按源顺序生效。
    ASSERT_TRUE(pipeline->Submit(1, std::move(tail)));
    pipeline->EndFragment(1, true);
    ASSERT_TRUE(pipeline->Submit(0, std::move(head)));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }, "source-v1"));
    ASSERT_TRUE(TextModelIdSummary::SupportsLegacySelection(*database));
    ASSERT_TRUE(pipeline->GetStatistics().modelSummaryPublished);
    EXPECT_EQ(pipeline->GetStatistics().modelCandidateCount, 10);
    EXPECT_EQ(pipeline->GetStatistics().modelParsedCandidates, 8);
    std::map<std::string, std::string> notComplete;
    EXPECT_FALSE(ImportArtifactStore::ReadTextModelIds(*database, "source-v1", notComplete));
    ASSERT_TRUE(database->UpdateParseStatus("source-v1"));
    const auto expected = LegacyModels();
    EXPECT_EQ(expected.at("same"), "other-track");
    EXPECT_EQ(expected.count("bad"), 0);
    EXPECT_EQ(expected.at("nested"), "");
    EXPECT_EQ(expected.at("typed"), "");
    EXPECT_EQ(expected.at("null"), "x");
    EXPECT_EQ(expected.count("renamed"), 0);
    EXPECT_EQ(expected.at(nulTid), "NUL");
    // 建表查询也必须选中同一条参数记录。
    ASSERT_TRUE(database->ExecSql("CREATE TEMP TABLE model_oracle AS " + TEXT_MODEL_ID_SQL));
    EXPECT_EQ(LegacyModels("SELECT * FROM temp.model_oracle"), expected);
    std::vector<std::string> executed;
    sqlite3_trace_v2(
        database->Handle(), SQLITE_TRACE_STMT,
        [](unsigned, void *context, void *raw, void *) {
            static_cast<std::vector<std::string> *>(context)->emplace_back(
                sqlite3_sql(static_cast<sqlite3_stmt *>(raw)));
            return 0;
        },
        &executed);
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), expected);
    sqlite3_trace_v2(database->Handle(), 0, nullptr, nullptr);
    EXPECT_FALSE(std::any_of(executed.begin(), executed.end(),
        [](const std::string &sql) { return sql.find("LOWER(slice.args)") != std::string::npos; }));
    ASSERT_TRUE(database->CreateTraceTaskSummaryTable());
    ASSERT_TRUE(database->CreateTraceIrqDetailTable());
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), expected);
    EXPECT_TRUE(database->CheckTableExist("INSIGHT_IMPORT_TEXT_DEPTH"));
    // 只变更元数据时，模型失效但无需重算深度。
    ASSERT_TRUE(database->ExecSql("UPDATE thread SET thread_name='no longer stream' WHERE tid='same'"));
    EXPECT_FALSE(ImportArtifactStore::ReadTextModelIds(*database, "source-v1", notComplete));
    EXPECT_TRUE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), LegacyModels());
    EXPECT_TRUE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
}

TEST_F(NativeTextImportPipelineTest, ModelPlanBudgetAndFailedBuildKeepLegacyFallback) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    auto s = Slice(10, 20, "model");
    s.tid = "Stream 1";
    s.args = "{\"model id\":\"x\"}";
    ASSERT_TRUE(pipeline->Submit(0, Batch({s})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }, "source-v1"));
    ASSERT_TRUE(database->UpdateParseStatus("source-v1"));
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), LegacyModels());
    ASSERT_TRUE(database->ExecSql("PRAGMA threads=1"));
    EXPECT_FALSE(TextModelIdSummary::SupportsLegacySelection(*database));
    ASSERT_TRUE(database->ExecSql("PRAGMA threads=0"));
    TextModelIdSummary tooLarge;
    tooLarge.Observe(1, std::string(TextModelIdSummary::BUDGET + 1, 'x'));
    EXPECT_TRUE(tooLarge.BudgetExceeded());
    std::map<std::string, std::string> result;
    EXPECT_FALSE(tooLarge.Resolve(*database, result));
    // 签名不匹配时回退查询，深度仍有效。
    ASSERT_TRUE(database->ExecSql("UPDATE INSIGHT_IMPORT_ENTRIES SET signature='old-algorithm' "
                                  "WHERE name='INSIGHT_IMPORT_RESULT_TEXT_MODELS'"));
    EXPECT_FALSE(ImportArtifactStore::ReadTextModelIds(*database, "source-v1", result));
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), LegacyModels());
    EXPECT_TRUE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    // 使用覆盖索引改变分组查询计划。
    ASSERT_TRUE(database->ExecSql("CREATE INDEX test_model_plan_change ON slice(track_id,args)"));
    EXPECT_FALSE(TextModelIdSummary::SupportsLegacySelection(*database));
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), LegacyModels());
}

TEST_F(NativeTextImportPipelineTest, ModelSummaryRollsBackWhenSourceValidationFails) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    auto s = Slice(1, 2, "model");
    s.tid = "Stream 1";
    s.args = "{\"model id\":\"x\"}";
    ASSERT_TRUE(pipeline->Submit(0, Batch({s})));
    pipeline->EndFragment(0, true);
    EXPECT_FALSE(pipeline->Finish([]() { return false; }, "source-v1"));
    EXPECT_FALSE(database->CheckTableExist("INSIGHT_IMPORT_RESULT_TEXT_MODELS"));
    EXPECT_EQ(Count("slice"), 0);
    std::map<std::string, std::string> result;
    EXPECT_FALSE(ImportArtifactStore::ReadTextModelIds(*database, "source-v1", result));
}

TEST_F(NativeTextImportPipelineTest, UnsupportedModelSelectionPlanBuildsFactsButDoesNotPublishSummary) {
    ASSERT_TRUE(database->ExecSql("PRAGMA threads=1"));
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    auto s = Slice(1, 2, "model");
    s.tid = "Stream 1";
    s.args = "{\"model id\":\"x\"}";
    ASSERT_TRUE(pipeline->Submit(0, Batch({s})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }, "source-v1"));
    EXPECT_FALSE(pipeline->GetStatistics().modelSummaryPublished);
    EXPECT_FALSE(database->CheckTableExist("INSIGHT_IMPORT_RESULT_TEXT_MODELS"));
    ASSERT_TRUE(database->UpdateParseStatus("source-v1"));
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), LegacyModels());
    EXPECT_EQ(Count("slice"), 1);
}

TEST_F(NativeTextImportPipelineTest, EmptyModelSummaryIsARealHitWithoutRawSliceReads) {
    auto pipeline = Pipeline();
    ASSERT_TRUE(pipeline->ConfigureFragments(1));
    ASSERT_TRUE(pipeline->Submit(0, Batch({Slice(1, 2, "no model")})));
    pipeline->EndFragment(0, true);
    ASSERT_TRUE(pipeline->Finish([]() { return true; }, "source-v1"));
    ASSERT_TRUE(pipeline->GetStatistics().modelSummaryPublished);
    ASSERT_TRUE(database->UpdateParseStatus("source-v1"));
    unsigned rawReadAttempts = 0;
    sqlite3_set_authorizer(
        database->Handle(),
        [](void *context, int action, const char *table, const char *, const char *, const char *) {
            if (action == SQLITE_READ && table && std::string(table) == "slice") {
                ++*static_cast<unsigned *>(context);
                return SQLITE_DENY;
            }
            return SQLITE_OK;
        },
        &rawReadAttempts);
    EXPECT_TRUE(database->QueryAllModelIdOfAscendHardwareThreads().empty());
    EXPECT_EQ(rawReadAttempts, 0);
    sqlite3_set_authorizer(database->Handle(), nullptr, nullptr);
}

TEST(ImportArtifactProcessTest, NativeModelBuildAndReopen) {
    const char *phase = std::getenv("MSINSIGHT_ARTIFACT_TEST_PHASE");
    const char *file = std::getenv("MSINSIGHT_ARTIFACT_TEST_PATH");
    if (!phase || !file) {
        GTEST_SKIP() << "Requires subprocess runner";
    }
    std::recursive_mutex mutex;
    auto database = std::make_shared<NativeDatabase>(mutex);
    ASSERT_TRUE(database->Database::OpenDb(file, false));
    if (std::string(phase) == "build") {
        ASSERT_TRUE(database->CreateTable());
        ASSERT_TRUE(database->UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, NOT_FINISH_STATUS));
        ASSERT_TRUE(database->UpdateParseStatus(NOT_FINISH_STATUS));
        NativeImportBatch batch;
        Trace::Slice slice;
        slice.pid = "p";
        slice.tid = "Stream 1";
        slice.name = "model";
        slice.ts = 1;
        slice.end = 2;
        slice.dur = 1;
        slice.args = "{\"model id\":\"first\"}";
        batch.Append(slice);
        slice.args = "{\"model id\":\"second\"}";
        batch.Append(slice);
        NativeTextImportPipeline pipeline(database, file, []() { return false; });
        ASSERT_TRUE(pipeline.ConfigureFragments(1));
        ASSERT_TRUE(pipeline.Submit(0, std::move(batch)));
        pipeline.EndFragment(0, true);
        ASSERT_TRUE(pipeline.Finish([]() { return true; }, "process-source-v1"));
        ASSERT_TRUE(pipeline.GetStatistics().modelSummaryPublished);
        ASSERT_TRUE(database->UpdateParseStatus("process-source-v1"));
        TrackInfoManager::Instance().RemoveFile(file, file);
    } else {
        ASSERT_EQ(std::string(phase), "reopen");
        sqlite3_set_authorizer(
            database->Handle(),
            [](void *, int action, const char *table, const char *, const char *, const char *) {
                return action == SQLITE_READ && table && std::string(table) == "slice" ? SQLITE_DENY : SQLITE_OK;
            },
            nullptr);
    }
    const std::map<std::string, std::string> expected = {{"Stream 1", "first"}};
    EXPECT_EQ(database->QueryAllModelIdOfAscendHardwareThreads(), expected);
    EXPECT_TRUE(database->CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS));
    sqlite3_set_authorizer(database->Handle(), nullptr, nullptr);
    std::map<std::string, std::string> result;
    ASSERT_TRUE(database->UpdateParseStatus("different-input"));
    EXPECT_FALSE(ImportArtifactStore::ReadTextModelIds(*database, "different-input", result));
    ASSERT_TRUE(database->UpdateParseStatus("process-source-v1"));
}

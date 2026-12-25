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
#include <chrono>
#include <filesystem>
#include <functional>
#include <future>
#include <string>
#include <thread>
#include <vector>

#include <gtest/gtest.h>

#include "DataBaseManager.h"
#include "DbMemoryDataBase.h"
#include "EventNotifyThreadPoolExecutor.h"
#include "FullDbParser.h"
#include "JsonFileParserManager.h"
#include "ParserStatusManager.h"
#include "ProjectParserFactory.h"
#include "TrackInfoManager.h"

namespace Dic::Module::FullDb {

class FullDbParserTestAccessor {
  public:
    static ThreadPool &ParserPool() { return *FullDbParser::Instance().threadPool; }

    static uint64_t BackgroundGeneration() { return FullDbParser::backgroundGeneration.load(); }

    static bool InitPlatform(const std::string &rankId, const std::string &filePath) {
        return FullDbParser::InitPlatform(rankId, filePath);
    }

    static void EndParseTask(const std::vector<std::string> &rankIds, const std::string &filePath,
        const std::shared_ptr<std::vector<std::future<bool>>> &futures,
        const std::string &embeddedPlatformRankId = "") {
        FullDbParser::EndParseTask(
            rankIds, filePath, futures, std::chrono::high_resolution_clock::now(), embeddedPlatformRankId);
    }
};

namespace {
namespace fs = std::filesystem;
using namespace Timeline;

class FullDbParserTest : public ::testing::Test {
  protected:
    void SetUp() override { ResetParserState(); }

    void TearDown() override {
        ResetParserState();
        if (!temporaryDb_.empty()) {
            fs::remove(temporaryDb_);
        }
    }

    void ResetParserState() {
        FullDbParser::Instance().FileParser::Reset();
        DataBaseManager::Instance().Clear();
        ParserStatusManager::Instance().ClearAllParserStatus();
    }

    fs::path temporaryDb_;
};

TEST_F(FullDbParserTest, ConcurrentMemoryRanksAreCompleteAndClearedOnProjectSwitch) {
    DbMemoryDataBase::Reset();
    std::recursive_mutex dbMutex;
    DbMemoryDataBase database(dbMutex);
    constexpr size_t rankCount = 16;
    auto &pool = FullDbParserTestAccessor::ParserPool();
    std::vector<std::future<decltype(database.GetRanks())>> workers;
    std::promise<void> start;
    auto ready = start.get_future().share();
    for (size_t i = 0; i < rankCount; ++i) {
        workers.emplace_back(pool.AddTask(
            [ready, i, &database]() {
                const auto rank = std::to_string(i);
                ready.wait();
                DbMemoryDataBase::ParserEnd(rank, true, "capture-" + rank);
                return database.GetRanks();
            },
            "memory-ranks"));
    }
    start.set_value();
    for (auto &worker : workers) {
        const auto snapshot = worker.get();
        EXPECT_FALSE(snapshot.empty());
        for (const auto &[id, entry] : snapshot) {
            EXPECT_EQ(entry.rankId, id);
            EXPECT_EQ(entry.fileId, "capture-" + id);
            EXPECT_TRUE(entry.parseSuccess && entry.hasFile);
        }
    }
    const auto previous = database.GetRanks();
    DbMemoryDataBase::Reset();
    EXPECT_EQ(previous.size(), rankCount);
    EXPECT_TRUE(database.GetRanks().empty());
    DbMemoryDataBase::ParserEnd("0", true, "new-capture");
    const auto current = database.GetRanks();
    DbMemoryDataBase::Reset();
    TrackInfoManager::Instance().Reset();
    ASSERT_EQ(current.size(), 1U);
    EXPECT_EQ(current.at("0").fileId, "new-capture");
}

TEST_F(FullDbParserTest, ReusesAlreadyOpenedPlatformDatabase) {
    temporaryDb_ = fs::path(::testing::TempDir()) / "full-db-parser-platform.db";
    fs::remove(temporaryDb_);
    const std::string databasePath = temporaryDb_.string();
    auto &manager = DataBaseManager::Instance();
    auto alreadyOpenedDatabase = manager.CreatePlatformDataBase("numa:" + databasePath, databasePath);
    ASSERT_NE(alreadyOpenedDatabase, nullptr);
    ASSERT_TRUE(alreadyOpenedDatabase->OpenDb(databasePath, false));

    EXPECT_TRUE(FullDbParserTestAccessor::InitPlatform("platform-rank", databasePath));

    auto databaseByPlatformRank = manager.GetPlatformDatabaseByRankId("platform-rank");
    ASSERT_NE(databaseByPlatformRank, nullptr);
    EXPECT_EQ(databaseByPlatformRank, alreadyOpenedDatabase);
    EXPECT_TRUE(databaseByPlatformRank->IsOpen());
}

TEST_F(FullDbParserTest, DoesNotInitializeStandalonePlatformDatabase) {
    const std::string invalidDbPath = ::testing::TempDir();
    const std::vector<std::string> rankIds = {"platform-rank-0", "platform-rank-1"};
    auto &databaseManager = DataBaseManager::Instance();
    databaseManager.SetFileType(FileType::PLATFORM, invalidDbPath);
    for (const auto &rankId : rankIds) {
        databaseManager.SetRankIdFileIdMapping(rankId, invalidDbPath);
        ParserStatusManager::Instance().SetParserStatus(rankId, ParserStatus::INIT);
    }

    size_t callbackCount = 0;
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&callbackCount](const std::string, const std::string, bool, const std::string) { ++callbackCount; };
    FullDbParser::Instance().SetParseEndCallBack(callback);

    FullDbParser::InitOpenDb(invalidDbPath, rankIds);

    EXPECT_EQ(callbackCount, 0U);
    for (const auto &rankId : rankIds) {
        EXPECT_EQ(databaseManager.GetPlatformDatabaseByRankId(rankId), nullptr);
        EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::INIT);
    }
}

class FullDbParserDepthTest : public ::testing::Test {
  protected:
    const std::string rankId = "full_db_parser_depth_test";
    std::string dbPath;
    std::shared_ptr<DbTraceDataBase> database;

    void SetUp() override {
        DataBaseManager::Instance().Clear();
        ParserStatusManager::Instance().ClearAllParserStatus();
        dbPath = (std::filesystem::temp_directory_path() /
            ("msinsight-full-db-parser-depth-" +
                std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + ".db"))
                     .string();
        std::filesystem::remove(dbPath);
        DataBaseManager::Instance().SetDataType(DataType::DB, dbPath);
        ASSERT_TRUE(DataBaseManager::Instance().CreateTraceConnectionPool(rankId, dbPath));
        DataBaseManager::Instance().SetDbPathMapping(rankId, dbPath, "");
        database =
            std::dynamic_pointer_cast<DbTraceDataBase>(DataBaseManager::Instance().GetTraceDatabaseByRankId(rankId));
        ASSERT_NE(database, nullptr);
        ParserStatusManager::Instance().SetParserStatus(rankId, ParserStatus::RUNNING);
    }

    void TearDown() override {
        FullDbParser::Instance().SetParseEndCallBack(emptyCallback);
        database.reset();
        DataBaseManager::Instance().Clear();
        ParserStatusManager::Instance().ClearAllParserStatus();
        std::filesystem::remove(dbPath);
    }

    std::function<void(const std::string, const std::string, bool, const std::string)> emptyCallback;
};

TEST_F(FullDbParserDepthTest, PendingDepthFutureBlocksSuccessUntilCompletion) {
    bool callbackCalled = false;
    bool callbackResult = false;
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&callbackCalled, &callbackResult](const std::string, const std::string, bool result, const std::string) {
            callbackCalled = true;
            callbackResult = result;
        };
    FullDbParser::Instance().SetParseEndCallBack(callback);
    std::promise<bool> depthPromise;
    auto futures = std::make_shared<std::vector<std::future<bool>>>();
    futures->emplace_back(depthPromise.get_future());

    auto endTask =
        std::async(std::launch::async, [&]() { FullDbParserTestAccessor::EndParseTask({rankId}, dbPath, futures); });
    std::this_thread::sleep_for(std::chrono::milliseconds(20));

    EXPECT_FALSE(callbackCalled);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::RUNNING);
    EXPECT_EQ(database->QueryDatabaseVersion(), "0");

    depthPromise.set_value(true);
    endTask.get();

    EXPECT_TRUE(callbackCalled);
    EXPECT_TRUE(callbackResult);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::FINISH_ALL);
    EXPECT_EQ(database->QueryDatabaseVersion(), Database::GetCompileDataBaseVersion());
}

TEST_F(FullDbParserDepthTest, EmbeddedPlatformSharesSuccessfulParseResult) {
    std::vector<std::pair<std::string, bool>> callbackResults;
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&callbackResults](const std::string &callbackRankId, const std::string &, bool result, const std::string &) {
            callbackResults.emplace_back(callbackRankId, result);
        };
    FullDbParser::Instance().SetParseEndCallBack(callback);
    auto futures = std::make_shared<std::vector<std::future<bool>>>();
    futures->emplace_back(std::async(std::launch::deferred, []() { return true; }));
    const std::string embeddedRankId = rankId + "#platform";

    FullDbParserTestAccessor::EndParseTask({rankId}, dbPath, futures, embeddedRankId);

    ASSERT_EQ(callbackResults.size(), 2U);
    EXPECT_EQ(callbackResults[0], std::make_pair(rankId, true));
    EXPECT_EQ(callbackResults[1], std::make_pair(embeddedRankId, true));
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::FINISH_ALL);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(embeddedRankId), ParserStatus::FINISH_ALL);
    EXPECT_EQ(database->QueryDatabaseVersion(), Database::GetCompileDataBaseVersion());
}

TEST_F(FullDbParserDepthTest, FailedDepthFutureBlocksSuccessAndDatabaseVersionWrite) {
    bool callbackCalled = false;
    bool callbackResult = true;
    size_t callbackCount = 0;
    std::string callbackMessage;
    std::function<void(const std::string, const std::string, bool, const std::string)> callback =
        [&callbackCalled, &callbackResult, &callbackCount, &callbackMessage](
            const std::string, const std::string, bool result, const std::string &message) {
            callbackCalled = true;
            callbackResult = result;
            ++callbackCount;
            callbackMessage = message;
        };
    FullDbParser::Instance().SetParseEndCallBack(callback);
    auto futures = std::make_shared<std::vector<std::future<bool>>>();
    futures->emplace_back(std::async(std::launch::deferred, []() { return false; }));
    const std::string embeddedRankId = rankId + "#platform";

    FullDbParserTestAccessor::EndParseTask({rankId}, dbPath, futures, embeddedRankId);

    EXPECT_TRUE(callbackCalled);
    EXPECT_EQ(callbackCount, 2U);
    EXPECT_FALSE(callbackResult);
    EXPECT_NE(callbackMessage.find("operator depth"), std::string::npos);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::TERMINATE);
    EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(embeddedRankId), ParserStatus::TERMINATE);
    EXPECT_EQ(database->QueryDatabaseVersion(), "0");
}

TEST_F(FullDbParserDepthTest, ResetWhileWaitingForDepthSuppressesSuccessAndFailure) {
    std::function<void(const std::string, const std::string, bool, const std::string)> callback = [](auto...) {
        ADD_FAILURE() << "Stale project callback";
    };
    FullDbParser::Instance().SetParseEndCallBack(callback);
    for (bool success : {true, false}) {
        auto futures = std::make_shared<std::vector<std::future<bool>>>();
        futures->emplace_back(std::async(std::launch::deferred, [success] {
            FullDbParser::CancelBackground();
            return success;
        }));
        FullDbParserTestAccessor::EndParseTask({rankId}, dbPath, futures, rankId + "#platform");
        EXPECT_EQ(ParserStatusManager::Instance().GetParserStatus(rankId), ParserStatus::RUNNING);
        EXPECT_EQ(database->QueryDatabaseVersion(), "0");
    }
}

TEST_F(FullDbParserDepthTest, ProjectResetStopsNotifierWhenClusterStepTwoWasDiscarded) {
    JsonFileParserManager::GetTraceFileParser();
    database.reset();
    auto &status = ParserStatusManager::Instance();
    status.NotifyStartParse();
    // 第一阶段已完成，负责置 FINISH 的第二阶段在重置时被移出队列。
    ASSERT_TRUE(status.SetClusterParseStatus("cluster", ParserStatus::INIT));
    ASSERT_TRUE(status.SetClusterParseStatus("cluster", ParserStatus::RUNNING));
    std::promise<void> started;
    auto notifier = Timeline::EventNotifyThreadPoolExecutor::Instance().GetThreadPool()->AddTask(
        [&started] {
            started.set_value();
            ProjectParserBase::SendAllParseSuccess();
        },
        "");
    started.get_future().get();
    auto reset = std::async(std::launch::async, [] { ParserFactory::Reset(); });
    const auto completed = reset.wait_for(std::chrono::seconds(3));
    if (completed != std::future_status::ready) {
        status.SetClusterParseStatus("cluster", ParserStatus::FINISH);
    }
    reset.get();
    notifier.get();
    EXPECT_EQ(completed, std::future_status::ready);
    EXPECT_TRUE(status.SetClusterParseStatus("cluster", ParserStatus::INIT));
    EXPECT_TRUE(status.SetClusterParseStatus("cluster", ParserStatus::RUNNING));
    EXPECT_TRUE(status.SetClusterParseStatus("cluster", ParserStatus::FINISH));
}

TEST_F(FullDbParserDepthTest, ProjectSwitchCancelsBackgroundBeforeStoppingConnections) {
    // JSON 重置会停止共享 DB 连接池，模拟后台任务在收到取消前仍持有连接。
    JsonFileParserManager::GetTraceFileParser();
    const auto generation = FullDbParserTestAccessor::BackgroundGeneration();
    std::promise<void> acquired;
    auto acquiredFuture = acquired.get_future();
    auto background = std::async(std::launch::async, [lease = std::move(database), &acquired, generation]() mutable {
        acquired.set_value();
        while (generation == FullDbParserTestAccessor::BackgroundGeneration()) {
            std::this_thread::yield();
        }
        lease.reset();
    });
    acquiredFuture.get();

    auto reset = std::async(std::launch::async, [] { ParserFactory::Reset(); });
    const auto completed = reset.wait_for(std::chrono::seconds(2));
    // 失败时也要取消并归还连接，避免旧实现让整个测试进程挂死。
    if (completed != std::future_status::ready) {
        FullDbParser::CancelBackground();
    }
    reset.get();
    background.get();

    EXPECT_EQ(completed, std::future_status::ready);
    EXPECT_NE(generation, FullDbParserTestAccessor::BackgroundGeneration());
    EXPECT_TRUE(DataBaseManager::Instance().GetAllTraceDatabase().empty());
}
} // namespace
} // namespace Dic::Module::FullDb

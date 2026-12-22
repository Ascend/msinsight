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
#include <cstdio>
#include <cstdlib>
#include <future>
#include <map>
#include <shared_mutex>
#include "GlobalDefs.h"
#include "ParserStatusManager.h"
#include "ConstantDefs.h"
using namespace Dic::Module::Timeline;
namespace {
class ParserStatusManagerTest : public ::testing::Test {
  protected:
    ParserStatusManager &manager = ParserStatusManager::Instance();
    void SetUp() override {
        manager.ClearAllParserStatus();
        manager.NotifyStartParse();
    }
    void TearDown() override {
        manager.ClearAllParserStatus();
        manager.NotifyStartParse();
    }
};
TEST_F(ParserStatusManagerTest, DecoderHandleStopsOnTerminationClearAndSameIdRestart) {
    EXPECT_FALSE(manager.GetStatusHandle("rank"));
    manager.SetParserStatus("rank", ParserStatus::RUNNING);
    const auto first = manager.GetStatusHandle("rank");
    ASSERT_TRUE(first);
    auto stop = std::async(std::launch::async, [&]() { manager.SetTerminateStatus("rank"); });
    stop.get();
    EXPECT_EQ(first->load(), ParserStatus::TERMINATE);
    manager.SetParserStatus("rank", ParserStatus::INIT);
    ASSERT_TRUE(manager.SetRunningStatus("rank"));
    EXPECT_NE(first->load(), ParserStatus::RUNNING);
    const auto second = manager.GetStatusHandle("rank");
    ASSERT_TRUE(second);
    EXPECT_EQ(second->load(), ParserStatus::RUNNING);
    manager.ClearParserStatus("rank");
    manager.SetParserStatus("rank", ParserStatus::RUNNING);
    EXPECT_NE(second->load(), ParserStatus::RUNNING);
    const auto third = manager.GetStatusHandle("rank");
    ASSERT_TRUE(third);
    manager.ClearAllParserStatus();
    EXPECT_NE(third->load(), ParserStatus::RUNNING);
}

TEST_F(ParserStatusManagerTest, FileTransitionsRejectMissingAndInvalidPredecessors) {
    EXPECT_EQ(manager.GetParserStatus("file"), ParserStatus::UN_KNOW);
    EXPECT_FALSE(manager.SetRunningStatus("file"));
    EXPECT_FALSE(manager.SetFinishStatus("file"));
    EXPECT_EQ(manager.SetTerminateStatus("file"), ParserStatus::UN_KNOW);
    manager.SetParserStatus("file", ParserStatus::INIT);
    EXPECT_FALSE(manager.SetFinishStatus("file"));
    EXPECT_TRUE(manager.SetRunningStatus("file"));
    EXPECT_FALSE(manager.SetRunningStatus("file"));
    EXPECT_TRUE(manager.SetFinishStatus("file"));
    EXPECT_EQ(manager.GetParserStatus("file"), ParserStatus::FINISH);
    EXPECT_FALSE(manager.SetFinishStatus("file"));
    EXPECT_EQ(manager.SetTerminateStatus("file"), ParserStatus::FINISH);
    EXPECT_EQ(manager.GetParserStatus("file"), ParserStatus::FINISH);
}
TEST_F(ParserStatusManagerTest, TerminationPreservesCompletedTasksAndCanFinishTerminatedTask) {
    manager.SetParserStatus("running", ParserStatus::RUNNING);
    manager.SetParserStatus("done", ParserStatus::FINISH_ALL);
    EXPECT_EQ(manager.SetTerminateStatus("running"), ParserStatus::RUNNING);
    EXPECT_EQ(manager.GetParserStatus("running"), ParserStatus::TERMINATE);
    EXPECT_TRUE(manager.SetFinishStatus("running"));
    manager.SetParserStatus("initial", ParserStatus::INIT);
    manager.SetAllTerminateStatus();
    EXPECT_EQ(manager.GetParserStatus("done"), ParserStatus::FINISH_ALL);
    EXPECT_EQ(manager.GetParserStatus("running"), ParserStatus::FINISH);
    EXPECT_EQ(manager.GetParserStatus("initial"), ParserStatus::TERMINATE);
}
TEST_F(ParserStatusManagerTest, ResetCancelsUnfinishedClusterStagesUntilStateIsCleared) {
    ASSERT_TRUE(manager.SetClusterParseStatus("queued", ParserStatus::INIT));
    ASSERT_TRUE(manager.SetClusterParseStatus("active", ParserStatus::INIT));
    ASSERT_TRUE(manager.SetClusterParseStatus("active", ParserStatus::RUNNING));
    manager.SetAllTerminateStatus();
    EXPECT_TRUE(manager.IsClusterParserFinalState("queued"));
    EXPECT_TRUE(manager.IsClusterParserFinalState("active"));
    EXPECT_FALSE(manager.SetClusterParseStatus("queued", ParserStatus::RUNNING));
    EXPECT_FALSE(manager.SetClusterParseStatus("active", ParserStatus::FINISH));
    EXPECT_TRUE(manager.IsResetting());
    manager.ClearAllParserStatus();
    EXPECT_FALSE(manager.IsResetting());
    EXPECT_TRUE(manager.SetClusterParseStatus("active", ParserStatus::INIT));
    std::string unfinished;
    EXPECT_FALSE(manager.IsAllFinished(unfinished));
    EXPECT_EQ(unfinished, "active");
}

TEST_F(ParserStatusManagerTest, ClusterLifecycleRejectsInvalidAndRepeatedTransitions) {
    EXPECT_TRUE(manager.IsClusterParserFinalState("cluster"));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::RUNNING));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::FINISH));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::UN_KNOW));
    EXPECT_TRUE(manager.SetClusterParseStatus("cluster", ParserStatus::INIT));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::INIT));
    EXPECT_FALSE(manager.IsClusterParserFinalState("cluster"));
    EXPECT_TRUE(manager.SetClusterParseStatus("cluster", ParserStatus::RUNNING));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::RUNNING));
    EXPECT_TRUE(manager.SetClusterParseStatus("cluster", ParserStatus::FINISH_ALL));
    EXPECT_FALSE(manager.SetClusterParseStatus("cluster", ParserStatus::TERMINATE));
    EXPECT_TRUE(manager.IsClusterParserFinalState("cluster"));
}

TEST_F(ParserStatusManagerTest, ClusterTransitionsPreserveEveryAllowedPredecessor) {
    const std::vector<ParserStatus> states = {ParserStatus::INIT, ParserStatus::RUNNING, ParserStatus::FINISH,
        ParserStatus::FINISH_ALL, ParserStatus::TERMINATE};
    for (int previous = -1; previous < static_cast<int>(states.size()); ++previous) {
        for (const auto next : {ParserStatus::UN_KNOW, ParserStatus::INIT, ParserStatus::RUNNING, ParserStatus::FINISH,
                 ParserStatus::FINISH_ALL, ParserStatus::TERMINATE}) {
            manager.ClearAllParserStatus();
            if (previous >= 0) {
                ASSERT_TRUE(manager.SetClusterParseStatus("cluster", ParserStatus::INIT));
                if (previous > 0) {
                    ASSERT_TRUE(manager.SetClusterParseStatus("cluster", states[previous]));
                }
            }
            const bool allowed = previous < 0   ? next == ParserStatus::INIT
                : next == ParserStatus::RUNNING ? states[previous] == ParserStatus::INIT
                                                : (next == ParserStatus::FINISH || next == ParserStatus::FINISH_ALL ||
                                                      next == ParserStatus::TERMINATE) &&
                    (states[previous] == ParserStatus::INIT || states[previous] == ParserStatus::RUNNING);
            EXPECT_EQ(manager.SetClusterParseStatus("cluster", next), allowed);
            const auto final = allowed ? next : previous < 0 ? ParserStatus::UN_KNOW : states[previous];
            EXPECT_EQ(manager.IsClusterParserFinalState("cluster"),
                final == ParserStatus::UN_KNOW || final == ParserStatus::FINISH || final == ParserStatus::FINISH_ALL ||
                    final == ParserStatus::TERMINATE);
        }
    }
}
TEST_F(ParserStatusManagerTest, ClusterEraseOnlyRemovesMatchingKeysAndAllowsReinitialize) {
    manager.SetClusterParseStatus("rankA/one", ParserStatus::INIT);
    manager.SetClusterParseStatus("rankB/two", ParserStatus::INIT);
    manager.EraseClusterParserStatusByKeyWord("rankA");
    EXPECT_TRUE(manager.IsClusterParserFinalState("rankA/one"));
    EXPECT_FALSE(manager.IsClusterParserFinalState("rankB/two"));
    EXPECT_TRUE(manager.SetClusterParseStatus("rankA/one", ParserStatus::INIT));
    EXPECT_TRUE(manager.SetClusterParseStatus("rankA/one", ParserStatus::TERMINATE));
}
TEST_F(ParserStatusManagerTest, PendingPathsBlockCompletionAndTransitionsClearThem) {
    using Dic::ProjectTypeEnum;
    const auto type = static_cast<ProjectTypeEnum>(0);
    manager.SetPendingStatus("rank", {type, {"first.json", "second.json"}});
    EXPECT_EQ(manager.QueryPendingFilePath("rank").second, (std::vector<std::string>{"first.json", "second.json"}));
    std::string unfinished;
    EXPECT_FALSE(manager.IsAllFinished(unfinished));
    EXPECT_EQ(unfinished, "first.json");
    manager.SetParserStatus("rank", ParserStatus::INIT);
    EXPECT_TRUE(manager.QueryPendingFilePath("rank").second.empty());
    EXPECT_FALSE(manager.IsAllFinished(unfinished));
    EXPECT_EQ(unfinished, "rank");
    manager.ClearParserStatus("rank");
    EXPECT_TRUE(manager.IsAllFinished(unfinished));
    manager.SetClusterParseStatus("cluster", ParserStatus::INIT);
    EXPECT_FALSE(manager.IsAllFinished(unfinished));
    EXPECT_EQ(unfinished, "cluster");
    manager.SetClusterParseStatus("cluster", ParserStatus::FINISH);
    EXPECT_TRUE(manager.IsAllFinished(unfinished));
}
TEST_F(ParserStatusManagerTest, FailedRankCanBeDeletedButCancellationStillWaitsForWorkerOnRetry) {
    const std::string file = "rank";
    manager.SetParserStatus(file, ParserStatus::RUNNING);
    ASSERT_TRUE(manager.CompleteParse(file, false));
    EXPECT_EQ(manager.SetTerminateStatus(file), ParserStatus::TERMINATE);
    EXPECT_FALSE(manager.IsKernelAndMemoryFinished(file));
    auto wait = [&] { manager.WaitAllFinished({file}); };
    auto failed = std::async(std::launch::async, wait);
    if (failed.wait_for(std::chrono::seconds(2)) != std::future_status::ready) {
        manager.ClearAllParserStatus();
        FAIL() << "Delete waited for a worker that already exited";
    }
    failed.get();
    manager.SetParserStatus(file, ParserStatus::INIT);
    ASSERT_TRUE(manager.SetRunningStatus(file));
    EXPECT_EQ(manager.SetTerminateStatus(file), ParserStatus::RUNNING);
    auto cancelled = std::async(std::launch::async, wait);
    EXPECT_EQ(cancelled.wait_for(std::chrono::milliseconds(20)), std::future_status::timeout);
    EXPECT_TRUE(manager.CompleteParse(file, false));
    EXPECT_EQ(manager.GetParserStatus(file), ParserStatus::FINISH);
    if (cancelled.wait_for(std::chrono::seconds(2)) != std::future_status::ready) {
        manager.ClearAllParserStatus();
        FAIL() << "Delete was not released after cancellation";
    }
    cancelled.get();
}

TEST_F(ParserStatusManagerTest, WaitAllFinishedIncludesKernelAndMemoryBeforeReturning) {
    const std::string file = "rank";
    manager.SetParserStatus(file, ParserStatus::FINISH);
    manager.SetParserStatus(Dic::KERNEL_PREFIX + file, ParserStatus::RUNNING);
    manager.SetParserStatus(Dic::MEMORY_PREFIX + file, ParserStatus::RUNNING);
    EXPECT_FALSE(manager.IsKernelAndMemoryFinished(file));
    std::promise<void> entered;
    auto done = std::async(std::launch::async, [&] {
        entered.set_value();
        manager.WaitAllFinished({file});
    });
    entered.get_future().wait();
    EXPECT_EQ(done.wait_for(std::chrono::milliseconds(10)), std::future_status::timeout);
    manager.SetFinishStatus(Dic::KERNEL_PREFIX + file);
    EXPECT_EQ(done.wait_for(std::chrono::milliseconds(10)), std::future_status::timeout);
    manager.SetFinishStatus(Dic::MEMORY_PREFIX + file);
    const auto status = done.wait_for(std::chrono::seconds(5));
    EXPECT_EQ(status, std::future_status::ready);
    if (status != std::future_status::ready) {
        // The next timed wake observes that there are no unfinished tasks.
        manager.ClearAllParserStatus();
    }
    done.get();
    EXPECT_TRUE(manager.IsKernelAndMemoryFinished(file));
}
TEST_F(ParserStatusManagerTest, ImportNotificationReleasesWaiterAfterReset) {
    // An unnotified waiter can only be abandoned safely in a separate process.
    GTEST_FLAG_SET(death_test_style, "threadsafe");
    ASSERT_EXIT(
        {
            manager.ResetParse();
            std::promise<void> entered;
            auto done = std::async(std::launch::async, [&] {
                entered.set_value();
                manager.WaitStartParse();
                manager.WaitStartParse();
            });
            if (entered.get_future().wait_for(std::chrono::seconds(5)) != std::future_status::ready) {
                std::fputs("The import waiter did not start.\n", stderr);
                std::_Exit(EXIT_FAILURE);
            }
            if (done.wait_for(std::chrono::milliseconds(10)) != std::future_status::timeout) {
                std::fputs("The import waiter returned before notification.\n", stderr);
                std::_Exit(EXIT_FAILURE);
            }
            manager.NotifyStartParse();
            if (done.wait_for(std::chrono::seconds(5)) != std::future_status::ready) {
                std::fputs("The import notification did not release the waiter.\n", stderr);
                std::_Exit(EXIT_FAILURE);
            }
            done.get();
            std::_Exit(EXIT_SUCCESS);
        },
        ::testing::ExitedWithCode(EXIT_SUCCESS), "");
}
}

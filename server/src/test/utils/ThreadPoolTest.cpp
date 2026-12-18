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
#include <chrono>
#include <future>
#include "ThreadPool.h"

namespace Dic {
namespace {
using namespace std::chrono_literals;

TEST(ThreadPoolTest, IdleShutdownIsRepeatableAndDoesNotStrandNewTasks) {
    ThreadPool pool(2);
    pool.ShutDown();
    pool.ShutDown();
    auto rejected = pool.AddTask([] { return 1; }, "");
    ASSERT_EQ(rejected.wait_for(0s), std::future_status::ready);
    EXPECT_THROW(rejected.get(), std::future_error);
    pool.WaitForAllTasks();
}

TEST(ThreadPoolTest, ConcurrentShutdownDrainsQueuedAndNestedTasks) {
    ThreadPool pool(1);
    std::promise<void> release;
    auto gate = release.get_future().share();
    auto parent = pool.AddTask(
        [&pool, gate] {
            gate.wait();
            return pool.AddTask([] { return 42; }, "");
        },
        "");
    auto queued = pool.AddTask([] { return 7; }, "");
    auto first = std::async(std::launch::async, [&pool] { pool.ShutDown(); });
    auto second = std::async(std::launch::async, [&pool] { pool.ShutDown(); });
    release.set_value();
    first.get();
    second.get();
    auto child = parent.get();
    ASSERT_EQ(child.wait_for(0s), std::future_status::ready);
    EXPECT_EQ(child.get(), 42);
    EXPECT_EQ(queued.get(), 7);
}

TEST(ThreadPoolTest, ResetCancelsQueuedWorkAndKeepsWorkersAvailable) {
    ThreadPool pool(1);
    std::promise<void> started;
    std::promise<void> release;
    auto active = pool.AddTask(
        [&started, gate = release.get_future().share()] {
            started.set_value();
            gate.wait();
            return 1;
        },
        "");
    started.get_future().wait();
    auto queued = pool.AddTask([] { return 2; }, "");
    auto reset = std::async(std::launch::async, [&pool] { pool.Reset(); });
    EXPECT_EQ(queued.wait_for(5s), std::future_status::ready);
    EXPECT_EQ(reset.wait_for(0s), std::future_status::timeout);
    release.set_value();
    reset.get();
    EXPECT_EQ(active.get(), 1);
    EXPECT_THROW(queued.get(), std::future_error);
    EXPECT_EQ(pool.AddTask([] { return 3; }, "").get(), 3);
}

TEST(ThreadPoolTest, SubmissionRacingWithShutdownAlwaysResolves) {
    ThreadPool pool(2);
    std::promise<void> start;
    auto submit = std::async(std::launch::async, [&pool, gate = start.get_future()]() mutable {
        gate.wait();
        return pool.AddTask([] { return 9; }, "");
    });
    start.set_value();
    pool.ShutDown();
    auto result = submit.get();
    ASSERT_EQ(result.wait_for(0s), std::future_status::ready);
    try {
        EXPECT_EQ(result.get(), 9);
    } catch (const std::future_error &error) {
        EXPECT_EQ(error.code(), std::make_error_code(std::future_errc::broken_promise));
    }
}
} // namespace
} // namespace Dic

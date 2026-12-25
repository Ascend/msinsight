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
#include <filesystem>
#include <random>
#include "FileUtil.h"
#include "ImportNumericSorter.h"

using namespace Dic;
using namespace Dic::Module::Timeline;
namespace {
struct Record {
    int64_t time;
    uint64_t id;
};
struct Order {
    bool operator()(const Record &a, const Record &b) const {
        return a.time < b.time || (a.time == b.time && a.id < b.id);
    }
};
class ImportNumericSorterTest : public testing::Test {
  protected:
    std::filesystem::path directory;
    void SetUp() override {
        directory = std::filesystem::temp_directory_path() /
            ("native-sort-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        ASSERT_TRUE(std::filesystem::create_directory(directory));
    }
    void TearDown() override {
        std::error_code error;
        std::filesystem::remove_all(directory, error);
    }
    FILE *Open(const std::string &name, const char *mode) {
        return FileUtil::OpenCFile((directory / name).u8string(), mode);
    }
};
}

TEST_F(ImportNumericSorterTest, MemoryAndMultiPassSpillHaveIdenticalStableTieOrder) {
    std::vector<Record> source;
    for (uint64_t i = 0; i < 4097; ++i) {
        source.push_back({static_cast<int64_t>(i % 21) - 10, i});
    }
    std::mt19937 random(37);
    std::shuffle(source.begin(), source.end(), random);
    auto expected = source;
    std::sort(expected.begin(), expected.end(), Order{});
    for (size_t budget : {size_t(2 * sizeof(Record)), size_t(1024 * 1024)}) {
        ImportNumericSorter<Record, Order> sorter(budget, std::to_string(budget),
            [&](const std::string &name, const char *mode) { return Open(name, mode); });
        for (const auto &record : source) {
            ASSERT_TRUE(sorter.Append(record));
        }
        EXPECT_LE(sorter.ResidentCapacityBytes(), budget);
        size_t index = 0;
        ASSERT_TRUE(sorter.ForEach([&](const Record &record) {
            EXPECT_LT(index, expected.size());
            EXPECT_EQ(record.time, expected[index].time);
            EXPECT_EQ(record.id, expected[index].id);
            ++index;
            return true;
        }));
        EXPECT_EQ(index, source.size());
        EXPECT_EQ(sorter.Count(), source.size());
        EXPECT_EQ(sorter.SpillRuns() > 32, budget == 2 * sizeof(Record));
        EXPECT_FALSE(sorter.Append({0, 9000}));
        EXPECT_FALSE(sorter.ForEach([](const Record &) { return true; }));
    }
}

TEST_F(ImportNumericSorterTest, CorruptTruncatedRunIsNotPublishedAsComplete) {
    ImportNumericSorter<Record, Order> sorter(
        sizeof(Record), "broken", [&](const std::string &name, const char *mode) { return Open(name, mode); });
    ASSERT_TRUE(sorter.Append({2, 1}));
    ASSERT_TRUE(sorter.Append({1, 2})); // 触发首次溢写
    std::filesystem::resize_file(directory / "broken-0.bin", sizeof(uint64_t) + 1);
    EXPECT_FALSE(sorter.ForEach([](const Record &) { return true; }));
}

TEST_F(ImportNumericSorterTest, WriteFailureAndVisitorCancellationPropagate) {
    ImportNumericSorter<Record, Order> failed(
        sizeof(Record), "failed", [](const std::string &, const char *) -> FILE * { return nullptr; });
    ASSERT_TRUE(failed.Append({2, 1}));
    EXPECT_FALSE(failed.Append({1, 2}));
    EXPECT_FALSE(failed.ForEach([](const Record &) { return true; }));
    ImportNumericSorter<Record, Order> cancelled(
        sizeof(Record), "cancelled", [&](const std::string &name, const char *mode) { return Open(name, mode); });
    for (uint64_t i = 0; i < 100; ++i) {
        ASSERT_TRUE(cancelled.Append({int64_t(i), i}));
    }
    size_t visited = 0;
    EXPECT_FALSE(cancelled.ForEach([&](const Record &) { return ++visited < 17; }));
    EXPECT_EQ(visited, 17);
}

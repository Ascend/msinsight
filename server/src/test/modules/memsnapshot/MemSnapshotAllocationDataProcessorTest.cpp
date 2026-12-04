/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

#include <gtest/gtest.h>
#include <algorithm>
#include "MemSnapshotAllocationDataProcessor.h"
#include "MemSnapshotProtocolResponse.h"

using namespace Dic::Module::MemSnapshot;

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsHandlesEmptyAndSingleRecord) {
    const auto emptyResult = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints({});
    EXPECT_TRUE(emptyResult.empty());

    const std::vector<Dic::Protocol::AllocationRecord> singleRecord = {{7, 100, 100}};
    const auto singleResult = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(singleRecord);

    ASSERT_EQ(singleResult.size(), size_t{1});
    EXPECT_EQ(singleResult.front().timestamp, 7);
    EXPECT_EQ(singleResult.front().totalSize, uint64_t{100});
}

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsKeepsPeaksValleysAndEndpoints) {
    std::vector<Dic::Protocol::AllocationRecord> records;
    records.reserve(3001);
    for (int64_t timestamp = 0; timestamp <= 3000; ++timestamp) {
        records.emplace_back(timestamp, static_cast<uint64_t>(timestamp), static_cast<uint64_t>(timestamp));
    }
    records[1000].allocated = 5000;
    records[2000].allocated = 0;
    records[2500].allocated = 4000;
    records[2501].allocated = 4000;

    const auto turningPoints = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);

    const std::vector<int64_t> expectedTimestamps = {0, 1000, 2000, 2500, 2501, 3000};
    for (int64_t timestamp : expectedTimestamps) {
        EXPECT_NE(std::find_if(turningPoints.begin(), turningPoints.end(),
                      [timestamp](const auto &record) { return record.timestamp == timestamp; }),
            turningPoints.end());
    }
}

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsKeepsAllAvailableSparseRecords) {
    const std::vector<Dic::Protocol::AllocationRecord> records = {{0, 10, 10}, {100, 20, 20}, {200, 30, 30}};

    const auto turningPoints = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);

    ASSERT_EQ(turningPoints.size(), records.size());
    for (size_t index = 0; index < records.size(); ++index) {
        EXPECT_EQ(turningPoints[index].timestamp, records[index].timestamp);
        EXPECT_EQ(turningPoints[index].totalSize, records[index].allocated);
    }
}

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsLimitsTimestampGap) {
    std::vector<Dic::Protocol::AllocationRecord> records;
    records.reserve(3001);
    for (int64_t timestamp = 0; timestamp <= 3000; ++timestamp) {
        records.emplace_back(timestamp, static_cast<uint64_t>(timestamp), static_cast<uint64_t>(timestamp));
    }

    const auto turningPoints = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);

    ASSERT_LT(turningPoints.size(), records.size());
    EXPECT_EQ(turningPoints.front().timestamp, 0);
    EXPECT_EQ(turningPoints.back().timestamp, 3000);
    for (size_t index = 1; index < turningPoints.size(); ++index) {
        EXPECT_LE(turningPoints[index].timestamp - turningPoints[index - 1].timestamp, 3);
    }
}

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsKeepsBothEndsOfFlatExtrema) {
    const std::vector<Dic::Protocol::AllocationRecord> records = {
        {0, 10, 10}, {1, 20, 20}, {2, 20, 20}, {3, 10, 10}, {4, 5, 10}, {5, 5, 10}, {6, 15, 15}};

    const auto result = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);
    const std::vector<int64_t> expected = {0, 1, 2, 3, 4, 5, 6};
    ASSERT_EQ(result.size(), expected.size());
    for (size_t i = 0; i < expected.size(); ++i) {
        EXPECT_EQ(result[i].timestamp, expected[i]);
    }
}

TEST(MemSnapshotAllocationDataProcessorTest, ExtractAllocationTurningPointsPreservesConstantEndpoints) {
    const std::vector<Dic::Protocol::AllocationRecord> records = {{0, 10, 10}, {1, 10, 10}, {2, 10, 10}};
    const auto result = MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(records);

    ASSERT_EQ(result.size(), 3);
    EXPECT_EQ(result.front().timestamp, 0);
    EXPECT_EQ(result.back().timestamp, 2);
}

TEST(MemSnapshotAllocationDataProcessorTest, CompressReservedLineDropsOnlyMiddleDuplicatePoints) {
    const std::vector<Dic::Protocol::AllocationRecord> records = {
        {0, 5, 10}, {1, 6, 10}, {2, 7, 10}, {3, 20, 15}, {4, 19, 20}, {5, 30, 25}};

    const auto compressed = MemSnapshotAllocationDataProcessor::CompressReservedLine(records);

    ASSERT_EQ(compressed.size(), 5);
    EXPECT_EQ(compressed[0].timestamp, 0);
    EXPECT_EQ(compressed[0].reservedSize, 10);
    EXPECT_EQ(compressed[1].timestamp, 2);
    EXPECT_EQ(compressed[1].reservedSize, 10);
    EXPECT_EQ(compressed[2].timestamp, 3);
    EXPECT_EQ(compressed[2].reservedSize, 20);
    EXPECT_EQ(compressed[3].timestamp, 4);
    EXPECT_EQ(compressed[3].reservedSize, 20);
    EXPECT_EQ(compressed[4].timestamp, 5);
    EXPECT_EQ(compressed[4].reservedSize, 30);
}

TEST(MemSnapshotAllocationDataProcessorTest, CompressReservedLineHandlesEmptyConstantAndSingletonRuns) {
    EXPECT_TRUE(MemSnapshotAllocationDataProcessor::CompressReservedLine({}).empty());
    const std::vector<Dic::Protocol::AllocationRecord> records = {{0, 1, 10}, {1, 2, 10}, {2, 3, 10}, {3, 4, 20}};
    const auto result = MemSnapshotAllocationDataProcessor::CompressReservedLine(records);

    ASSERT_EQ(result.size(), 3);
    EXPECT_EQ(result[0].timestamp, 0);
    EXPECT_EQ(result[1].timestamp, 2);
    EXPECT_EQ(result[2].timestamp, 3);
    EXPECT_EQ(result[2].reservedSize, 20);
}

TEST(MemSnapshotAllocationDataProcessorTest, ResponsesSeparateOverviewAndAllocationLines) {
    Dic::Protocol::MemSnapshotAllocationsResponse overviewResponse;
    overviewResponse.allocations.emplace_back(1, 100);
    overviewResponse.maxSize = 200;
    Dic::Protocol::MemSnapshotAllocationLinesResponse linesResponse;
    linesResponse.reservedLine.emplace_back(1, 200);

    const auto overviewJson = overviewResponse.ToJson();
    const auto linesJson = linesResponse.ToJson();

    ASSERT_TRUE(overviewJson.has_value());
    ASSERT_TRUE(linesJson.has_value());
    ASSERT_TRUE((*overviewJson)["body"]["allocations"].IsArray());
    EXPECT_EQ((*overviewJson)["body"]["maxSize"].GetUint64(), uint64_t{200});
    EXPECT_FALSE((*overviewJson)["body"].HasMember("reservedLine"));
    EXPECT_FALSE((*linesJson)["body"].HasMember("allocations"));
    ASSERT_TRUE((*linesJson)["body"]["reservedLine"].IsArray());
    const auto &allocation = (*overviewJson)["body"]["allocations"][0];
    EXPECT_TRUE(allocation.HasMember("timestamp"));
    EXPECT_TRUE(allocation.HasMember("totalSize"));
    EXPECT_FALSE(allocation.HasMember("reservedSize"));
    const auto &reserved = (*linesJson)["body"]["reservedLine"][0];
    EXPECT_TRUE(reserved.HasMember("timestamp"));
    EXPECT_TRUE(reserved.HasMember("reservedSize"));
    EXPECT_FALSE(reserved.HasMember("totalSize"));
}

TEST(MemSnapshotAllocationDataProcessorTest, PaginatedResponseIncludesSeriesTotals) {
    Dic::Protocol::MemSnapshotAllocationsResponse overviewResponse;
    overviewResponse.paginated = true;
    overviewResponse.allocationsTotal = 11;
    Dic::Protocol::MemSnapshotAllocationLinesResponse linesResponse;
    linesResponse.paginated = true;
    linesResponse.reservedLineTotal = 7;

    const auto overviewJson = overviewResponse.ToJson();
    const auto linesJson = linesResponse.ToJson();

    ASSERT_TRUE(overviewJson.has_value());
    ASSERT_TRUE(linesJson.has_value());
    EXPECT_EQ((*overviewJson)["body"]["total"]["allocations"].GetUint64(), uint64_t{11});
    EXPECT_EQ((*linesJson)["body"]["total"]["reservedLine"].GetUint64(), uint64_t{7});
}

TEST(MemSnapshotAllocationDataProcessorTest, DenseOverviewKeepsEndpointsAndSpikesWithinBudget) {
    std::vector<Dic::Protocol::AllocationRecordDTO> points;
    for (int index = 0; index < 50000; ++index) {
        points.emplace_back(index, index % 2 ? 1 : 100);
    }
    points[12345].totalSize = 10000;
    const auto sampled = MemSnapshotAllocationDataProcessor::SampleOverview(points);
    ASSERT_LE(sampled.size(), 16000U);
    ASSERT_FALSE(sampled.empty());
    EXPECT_EQ(sampled.front().timestamp, points.front().timestamp);
    EXPECT_EQ(sampled.back().timestamp, points.back().timestamp);
    EXPECT_TRUE(
        std::any_of(sampled.begin(), sampled.end(), [](const auto &point) { return point.totalSize == 10000; }));
    for (size_t index = 1; index < sampled.size(); ++index) {
        EXPECT_LT(sampled[index - 1].timestamp, sampled[index].timestamp);
    }
}

TEST(MemSnapshotAllocationDataProcessorTest, OverviewSamplingKeepsExtremaAtRepeatedTimestamps) {
    std::vector<Dic::Protocol::AllocationRecordDTO> points;
    for (int index = 0; index < 50000; ++index) {
        points.emplace_back(index / 5, index % 2 ? 1 : 100);
    }
    points[12345].totalSize = 10000;
    const auto sampled = MemSnapshotAllocationDataProcessor::SampleOverview(points);
    ASSERT_FALSE(sampled.empty());
    EXPECT_LE(sampled.size(), 16000U);
    EXPECT_EQ(sampled.front().timestamp, points.front().timestamp);
    EXPECT_EQ(sampled.back().timestamp, points.back().timestamp);
    EXPECT_TRUE(std::any_of(sampled.begin(), sampled.end(), [](const auto &p) { return p.totalSize == 10000; }));
    EXPECT_TRUE(std::is_sorted(sampled.begin(), sampled.end(),
        [](const auto &left, const auto &right) { return left.timestamp < right.timestamp; }));

    for (auto &point : points) {
        point.timestamp = 7;
    }
    const auto sameTime = MemSnapshotAllocationDataProcessor::SampleOverview(points);
    EXPECT_LE(sameTime.size(), 4U);
    EXPECT_TRUE(std::any_of(sameTime.begin(), sameTime.end(), [](const auto &p) { return p.totalSize == 10000; }));
}

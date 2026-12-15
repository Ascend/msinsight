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

#include <gtest/gtest.h>
#include <limits>
#include "AllMatrixInfo.h"
#include "ClusterCovert.h"

using namespace Dic::Module;
using namespace Dic::Module::Communication;

TEST(AllMatrixInfoTest, SumsDirectedPairsAndRecomputesBandwidthWithoutDoubleRounding) {
    std::vector<MatrixInfoDo> rows = {
        {0, 1, "RDMA", "Total Op Info", 100, 10, 10},
        {0, 1, "HCCS", "Total Op Info", 200, 40, 5},
        {1, 0, "RDMA", "Total Op Info", 9, 3, 3},
        {0, 0, "LOCAL", "Total Op Info", 1, 0, 0},
        {2, 3, "RDMA", "Total Op Info", 0.00004, 0.1, 0},
        {2, 3, "RDMA", "Total Op Info", 0.00004, 0.1, 0},
    };
    std::vector<MatrixInfoDo> result;
    ASSERT_TRUE(AggregateAllMatrixInfo(rows, result));
    ASSERT_EQ(result.size(), 4);
    EXPECT_EQ(result[0].srcRank, 0);
    EXPECT_EQ(result[0].dstRank, 0);
    EXPECT_EQ(result[0].bandwidth, 0);
    EXPECT_EQ(result[1].transitSize, 300);
    EXPECT_EQ(result[1].transitTime, 50);
    EXPECT_EQ(result[1].bandwidth, 6);
    EXPECT_EQ(result[1].transportType, "Mixed");
    EXPECT_EQ(result[1].transportTypes, (std::vector<std::string>{"HCCS", "RDMA"}));
    EXPECT_EQ(result[2].bandwidth, 3);
    EXPECT_DOUBLE_EQ(result[3].transitSize, 0.0001);
    EXPECT_DOUBLE_EQ(result[3].bandwidth, 0.0004);
}

TEST(AllMatrixInfoTest, TypesAreDeduplicatedAndSortedAndEmptyInputIsValid) {
    std::vector<MatrixInfoDo> result;
    ASSERT_TRUE(AggregateAllMatrixInfo({}, result));
    EXPECT_TRUE(result.empty());
    ASSERT_TRUE(AggregateAllMatrixInfo(
        {{0, 1, "RDMA", "Total Op Info", 1, 2, 0}, {0, 1, "RDMA", "Total Op Info", 2, 1, 0}}, result));
    EXPECT_EQ(result[0].transportType, "RDMA");
    EXPECT_EQ(result[0].transportTypes, (std::vector<std::string>{"RDMA"}));
}

TEST(AllMatrixInfoTest, RejectsNonTotalsAndInvalidNumbersWithoutPartialResults) {
    for (double invalid : {-1.0, std::numeric_limits<double>::infinity(), std::numeric_limits<double>::quiet_NaN(),
             std::numeric_limits<double>::max()}) {
        std::vector<MatrixInfoDo> result;
        EXPECT_FALSE(AggregateAllMatrixInfo({{0, 1, "RDMA", "Total Op Info", invalid, 1, 0}}, result));
        EXPECT_TRUE(result.empty());
        EXPECT_FALSE(AggregateAllMatrixInfo({{0, 1, "RDMA", "Total Op Info", 1, invalid, 0}}, result));
    }
    std::vector<MatrixInfoDo> result;
    EXPECT_FALSE(AggregateAllMatrixInfo({{0, 1, "RDMA", "allReduce", 1, 1, 0}}, result));
}

TEST(AllMatrixInfoTest, ComparisonSubtractsIndependentlyComputedBandwidths) {
    std::vector<MatrixInfoDo> current;
    std::vector<MatrixInfoDo> baseline;
    ASSERT_TRUE(AggregateAllMatrixInfo(
        {{0, 1, "RDMA", "Total Op Info", 100, 10, 0}, {0, 1, "HCCS", "Total Op Info", 200, 40, 0}}, current));
    ASSERT_TRUE(AggregateAllMatrixInfo({{0, 1, "RDMA", "Total Op Info", 150, 25, 0}}, baseline));
    const auto diff =
        ClusterCovert::CovertMatrixDoToInfo(current[0]) - ClusterCovert::CovertMatrixDoToInfo(baseline[0]);
    EXPECT_EQ(diff.transitSize, 150);
    EXPECT_EQ(diff.transitTime, 25);
    EXPECT_EQ(diff.bandwidth, 0);
}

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
#include <chrono>
#include <filesystem>
#include "ClusterService.h"
#include "BaselineManager.h"

using namespace Dic::Module;
using namespace Dic::Module::Communication;

class AllMatrixServiceTest : public ::testing::Test {
  protected:
    fs::path directory;
    std::string current;
    std::string baseline;
    std::string previousBaseline;
    Dic::Protocol::MatrixBandwidthParam params;
    void SetUp() override {
        directory = fs::temp_directory_path() /
            ("issue28-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        ASSERT_TRUE(fs::create_directory(directory));
        fs::permissions(directory, fs::perms::owner_all);
        current = (directory / "current.db").string();
        baseline = (directory / "baseline.db").string();
        previousBaseline = BaselineManager::Instance().GetBaseLineClusterPath();
        BaselineManager::Instance().SetBaselineClusterPath(baseline);
        for (const auto &path : {current, baseline}) {
            Timeline::DataBaseManager::Instance().CreateClusterConnectionPool(path, path, Timeline::DataType::DB);
            auto db = Timeline::DataBaseManager::Instance().GetClusterDatabase(path);
            ASSERT_NE(db, nullptr);
            ASSERT_TRUE(db->ExecSql("CREATE TABLE ClusterCommunicationMatrix (group_name TEXT,src_rank INTEGER,"
                                    "dst_rank INTEGER,transport_type TEXT,transit_size REAL,transit_time REAL,step "
                                    "TEXT,hccl_op_name TEXT)"));
        }
        params.aggregateAll = true;
        params.stage = "ALL";
        params.operatorName = "Total Op Info";
        params.iterationId = "2";
        params.baselineIterationId = "3";
        params.clusterPath = current;
        params.isCompare = true;
    }
    void TearDown() override {
        BaselineManager::Instance().SetBaselineClusterPath(previousBaseline);
        for (const auto &path : {current, baseline}) {
            Timeline::DataBaseManager::Instance().EraseClusterDb(path);
        }
        fs::remove_all(directory);
    }
    void Insert(const std::string &path, const std::string &rows) {
        auto db = Timeline::DataBaseManager::Instance().GetClusterDatabase(path);
        ASSERT_NE(db, nullptr);
        ASSERT_TRUE(db->ExecSql("INSERT INTO ClusterCommunicationMatrix VALUES " + rows));
    }
};

TEST_F(AllMatrixServiceTest, AggregatesSidesIndependentlyAndSubtractsBandwidths) {
    Insert(current,
        "('a',0,1,'RDMA',100,10,'step2','Total Op Info'),"
        "('b',0,1,'HCCS',200,40,'step2','Total Op Info')");
    Insert(baseline, "('c',0,1,'RDMA',100,25,'step3','Total Op Info')");
    Dic::Protocol::MatrixListResponseBody body;
    ASSERT_TRUE(ClusterService::QueryAllMatrixInfo(params, body));
    ASSERT_EQ(body.matrixList.size(), 1);
    const auto &data = body.matrixList[0].matrixData;
    EXPECT_EQ(data.compare.transitSize, 300);
    EXPECT_EQ(data.baseline.bandwidth, 4);
    EXPECT_EQ(data.diff.bandwidth, 2);
    EXPECT_EQ(data.diff.transitTime, 25);
    EXPECT_EQ(data.compare.transportTypes, (std::vector<std::string>{"HCCS", "RDMA"}));
}

TEST_F(AllMatrixServiceTest, EmptySideUsesZerosAndSingleModeDoesNotQueryBaseline) {
    Insert(current, "('a',0,1,'RDMA',100,10,'step2','Total Op Info')");
    Dic::Protocol::MatrixListResponseBody body;
    ASSERT_TRUE(ClusterService::QueryAllMatrixInfo(params, body));
    ASSERT_EQ(body.matrixList.size(), 1);
    EXPECT_EQ(body.matrixList[0].matrixData.diff.bandwidth, 10);
    EXPECT_TRUE(body.matrixList[0].matrixData.baseline.transportTypes.empty());
    Timeline::DataBaseManager::Instance().EraseClusterDb(baseline);
    EXPECT_FALSE(ClusterService::QueryAllMatrixInfo(params, body));
    EXPECT_TRUE(body.matrixList.empty());
    params.isCompare = false;
    EXPECT_TRUE(ClusterService::QueryAllMatrixInfo(params, body));
    EXPECT_EQ(body.matrixList.size(), 1);
}

TEST_F(AllMatrixServiceTest, FailedBaselineCannotReturnCurrentSideAsSuccess) {
    Insert(current, "('a',0,1,'RDMA',100,10,'step2','Total Op Info')");
    Insert(baseline, "('c',0,1,'RDMA',100,25,'step3','allReduce')");
    Dic::Protocol::MatrixListResponseBody body;
    EXPECT_FALSE(ClusterService::QueryAllMatrixInfo(params, body));
    EXPECT_TRUE(body.matrixList.empty());
    params.aggregateAll = false;
    EXPECT_FALSE(ClusterService::QueryAllMatrixInfo(params, body));
}

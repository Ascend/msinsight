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
#include <type_traits>
#include "DbClusterDataBase.h"
#include "TextClusterDatabase.h"
#include "AllMatrixInfo.h"

using namespace Dic::Module;
using namespace Dic::Module::Communication;

template <typename Backend> class AllMatrixDatabaseTest : public ::testing::Test {
  protected:
    class MemoryDatabase : public Backend {
      public:
        explicit MemoryDatabase(std::recursive_mutex &mutex) : Backend(mutex) {}
        bool OpenMemory() {
            isOpen = sqlite3_open(":memory:", &this->db) == SQLITE_OK;
            this->path = ":memory:";
            return isOpen;
        }
        void Trace(int &count) {
            sqlite3_trace_v2(
                this->db, SQLITE_TRACE_STMT,
                [](unsigned, void *context, void *, void *) {
                    ++*static_cast<int *>(context);
                    return 0;
                },
                &count);
        }
        void LimitQuerySteps(int &budget) {
            // Bound VM work rather than wall time so the regression is stable across machines.
            sqlite3_progress_handler(
                this->db, 1000, [](void *context) -> int { return --*static_cast<int *>(context) <= 0; }, &budget);
        }
        void ClearQueryStepLimit() { sqlite3_progress_handler(this->db, 0, nullptr, nullptr); }
        using Backend::isOpen;
    };
    std::recursive_mutex mutex;
    MemoryDatabase database{mutex};
    std::string table =
        std::is_same_v<Backend, FullDb::DbClusterDataBase> ? "ClusterCommunicationMatrix" : "communication_matrix";
    Dic::Protocol::MatrixBandwidthParam params;
    void SetUp() override {
        ASSERT_TRUE(database.OpenMemory());
        ASSERT_TRUE(database.ExecSql("CREATE TABLE " + table +
            " (group_name TEXT, src_rank INTEGER, dst_rank INTEGER, transport_type TEXT, transit_size REAL,"
            " transit_time REAL, step TEXT, iteration_id TEXT, hccl_op_name TEXT, op_sort TEXT,"
            " op_name TEXT, bandwidth REAL)"));
        params.stage = "ALL";
        params.operatorName = "Total Op Info";
        params.iterationId = "2";
        params.aggregateAll = true;
    }
    void Add(const std::string &group, int src, int dst, const std::string &type, double size, double time,
        const std::string &op = "Total Op Info", const std::string &step = "2") {
        ASSERT_TRUE(database.ExecSql("INSERT INTO " + table + " VALUES ('" + group + "'," + std::to_string(src) + "," +
            std::to_string(dst) + ",'" + type + "'," + std::to_string(size) + "," + std::to_string(time) + ",'step" +
            step + "','" + step + "','" + op + "','" + op + "','" + op + "',999)"));
    }
};
using MatrixBackends = ::testing::Types<FullDb::DbClusterDataBase, TextClusterDatabase>;
TYPED_TEST_SUITE(AllMatrixDatabaseTest, MatrixBackends);

TYPED_TEST(AllMatrixDatabaseTest, SumsDifferentGroupsIncludingP2PAndExcludesDetailsAndOtherSteps) {
    this->Add("domain_a", 0, 1, "RDMA", 100, 10);
    this->Add("domain_b", 0, 1, "HCCS", 200, 40);
    this->Add("p2p", 1, 0, "RDMA", 9, 3);
    this->Add("domain_a", 0, 0, "LOCAL", 2, 0);
    this->Add("domain_a", 0, 1, "RDMA", 1000, 1000, "allReduce_total");
    this->Add("domain_a", 0, 1, "RDMA", 1000, 1000, "allReduce_top1");
    this->Add("other_step", 2, 3, "RDMA", 999, 999, "Total Op Info", "3");
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    std::vector<MatrixInfoDo> result;
    ASSERT_TRUE(AggregateAllMatrixInfo(rows, result));
    ASSERT_EQ(result.size(), 3);
    EXPECT_EQ(result[1].transitSize, 300);
    EXPECT_EQ(result[1].transitTime, 50);
    EXPECT_EQ(result[1].bandwidth, 6);
    EXPECT_EQ(result[1].transportType, "Mixed");
    EXPECT_EQ(result[2].srcRank, 1);
    EXPECT_EQ(result[2].dstRank, 0);
    EXPECT_EQ(this->params.iterationId, "2");
}

TYPED_TEST(AllMatrixDatabaseTest, RoundsAfterSummationNotBefore) {
    this->Add("a", 0, 1, "RDMA", 0.00004, 0.1);
    this->Add("b", 0, 1, "RDMA", 0.00004, 0.1);
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    std::vector<MatrixInfoDo> result;
    ASSERT_TRUE(AggregateAllMatrixInfo(rows, result));
    ASSERT_EQ(result.size(), 1);
    EXPECT_DOUBLE_EQ(result[0].transitSize, 0.0001);
    EXPECT_DOUBLE_EQ(result[0].bandwidth, 0.0004);
}

TYPED_TEST(AllMatrixDatabaseTest, EmptyStepIsSuccessfulButPartialTotalsFailWithoutRows) {
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
    this->Add("complete", 0, 1, "RDMA", 100, 10);
    this->Add("missing", 0, 1, "RDMA", 200, 40, "allReduce");
    EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, RequiresTotalsForEachDirectionAndTransportType) {
    this->Add("domain", 0, 1, "RDMA", 100, 10);
    this->Add("domain", 0, 1, "HCCS", 200, 40, "allReduce");
    std::vector<MatrixInfoDo> rows;
    EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    this->Add("domain", 0, 1, "HCCS", 200, 40);
    EXPECT_TRUE(this->database.QueryMatrixList(this->params, rows));
    this->Add("domain", 1, 0, "RDMA", 200, 40, "allReduce");
    EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, CanRunInsideAnExistingTransaction) {
    ASSERT_TRUE(this->database.StartTransaction());
    this->Add("a", 0, 1, "RDMA", 100, 10);
    std::vector<MatrixInfoDo> rows;
    EXPECT_TRUE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_EQ(rows.size(), 1);
    EXPECT_TRUE(this->database.RollbackTransaction());
    EXPECT_TRUE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, SqlFailureIsNotAnEmptySuccess) {
    ASSERT_TRUE(this->database.ExecSql("DROP TABLE " + this->table));
    std::vector<MatrixInfoDo> rows;
    EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, OrdinaryGroupQueryWithoutMatrixTablePreservesBackendBehavior) {
    ASSERT_TRUE(this->database.ExecSql("DROP TABLE " + this->table));
    this->params.aggregateAll = false;
    std::vector<MatrixInfoDo> rows(1);
    if constexpr (std::is_same_v<TypeParam, FullDb::DbClusterDataBase>) {
        EXPECT_TRUE(this->database.QueryMatrixList(this->params, rows));
        EXPECT_TRUE(rows.empty());
    } else {
        EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    }
}

TYPED_TEST(AllMatrixDatabaseTest, InvalidMetricsDoNotReturnPartialTotals) {
    this->Add("a", 0, 1, "RDMA", 1, 1);
    this->Add("b", 0, 1, "HCCS", -1, 1);
    std::vector<MatrixInfoDo> rows;
    EXPECT_FALSE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_TRUE(rows.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, ExcludedDetailMetricsDoNotInvalidateACompleteTotal) {
    this->Add("a", 0, 1, "RDMA", 100, 10);
    this->Add("a", 0, 1, "RDMA", -999, -999, "allReduce_top1");
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    ASSERT_EQ(rows.size(), 1);
    EXPECT_EQ(rows[0].transitSize, 100);
    EXPECT_EQ(rows[0].transitTime, 10);
}

TYPED_TEST(AllMatrixDatabaseTest, OrdinaryGroupQueriesKeepTheirExistingScope) {
    this->Add("a", 0, 1, "RDMA", 100, 10);
    this->Add("b", 0, 1, "HCCS", 200, 40);
    this->params.aggregateAll = false;
    this->params.stage = "(0, 1)";
    this->params.groupIdHash = "a";
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    ASSERT_EQ(rows.size(), 1);
    EXPECT_EQ(rows[0].transitSize, 100);
    EXPECT_EQ(rows[0].bandwidth, 999);
    EXPECT_TRUE(rows[0].transportTypes.empty());
}

TYPED_TEST(AllMatrixDatabaseTest, AThousandGroupsStillUseOneReadStatementAndOneResultPair) {
    for (int i = 0; i < 1000; ++i) {
        this->Add("domain_" + std::to_string(i), 0, 1, "RDMA", 1, 1);
    }
    int statements = 0;
    this->database.Trace(statements);
    std::vector<MatrixInfoDo> rows;
    ASSERT_TRUE(this->database.QueryMatrixList(this->params, rows));
    EXPECT_EQ(statements, 1);
    ASSERT_EQ(rows.size(), 1);
    EXPECT_EQ(rows[0].transitSize, 1000);
    EXPECT_EQ(rows[0].transitTime, 1000);
}

TYPED_TEST(AllMatrixDatabaseTest, ManyDetailsValidateTotalsWithinALinearWorkBudget) {
    constexpr int ranks = 128;
    constexpr int details = 64;
    ASSERT_TRUE(this->database.StartTransaction());
    for (int rank = 0; rank < ranks; ++rank) {
        this->Add("domain", rank, (rank + 1) % ranks, "RDMA", 100, 10);
        for (int op = 0; op < details; ++op) {
            this->Add("domain", rank, (rank + 1) % ranks, "RDMA", 1, 1, "allReduce_" + std::to_string(op));
        }
    }
    ASSERT_TRUE(this->database.EndTransaction());
    int budget = 2000;
    this->database.LimitQuerySteps(budget);
    std::vector<MatrixInfoDo> rows;
    const bool success = this->database.QueryMatrixList(this->params, rows);
    this->database.ClearQueryStepLimit();
    ASSERT_TRUE(success);
    ASSERT_EQ(rows.size(), ranks);
    for (int rank = 0; rank < ranks; ++rank) {
        EXPECT_EQ(rows[rank].srcRank, rank);
        EXPECT_EQ(rows[rank].dstRank, (rank + 1) % ranks);
        EXPECT_EQ(rows[rank].transitSize, 100);
        EXPECT_EQ(rows[rank].transitTime, 10);
    }
}

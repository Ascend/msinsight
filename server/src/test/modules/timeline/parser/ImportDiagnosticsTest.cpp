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
#include <stdexcept>
#include "TextTraceDatabase.h"
#include "TextSqlConstant.h"
#include "ConstantDefs.h"

using namespace Dic::Module;
using namespace Dic::Module::Timeline;
namespace {
class DiagnosticDatabase : public TextTraceDatabase {
  public:
    explicit DiagnosticDatabase(std::recursive_mutex &mutex) : TextTraceDatabase(mutex) {}
    void OpenMemory() {
        ASSERT_EQ(sqlite3_open(":memory:", &db), SQLITE_OK);
        isOpen = true;
        path = ":memory:";
        ASSERT_TRUE(CreateTable());
    }
    sqlite3 *Handle() { return db; }
};
int Scalar(sqlite3 *db, const char *sql) {
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr) != SQLITE_OK) {
        return -1;
    }
    const int value = sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
    sqlite3_finalize(stmt);
    return value;
}
class ImportDiagnosticsTest : public testing::Test {
  protected:
    std::recursive_mutex mutex;
    DiagnosticDatabase database{mutex};
    void SetUp() override { database.OpenMemory(); }
    static Trace::Slice Slice(int64_t timestamp) {
        Trace::Slice slice;
        slice.ts = timestamp;
        slice.end = timestamp + 7;
        slice.dur = 7;
        slice.trackId = 1;
        slice.name = "diagnostic-row";
        slice.args = std::string("a\0b", 3);
        slice.depth = 0;
        return slice;
    }
};
}

TEST_F(ImportDiagnosticsTest, NativeZeroBudgetAndFailedExecutionNeverRetainPoisonedBindings) {
    ASSERT_TRUE(database.InitStmt());
    NativeStatementCacheStatistics zero;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() { return database.InsertSliceList({Slice(1)}) && database.InsertSliceList({Slice(2)}); }, zero, 0));
    EXPECT_EQ(zero.hits, 0);
    EXPECT_EQ(zero.misses, 2);
    EXPECT_EQ(zero.uncacheable, 2);
    EXPECT_EQ(zero.peakRetainedBytes, 0);
    NativeStatementCacheStatistics failure;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() {
            if (!database.InsertSliceList({Slice(3), Slice(4)})) {
                return false;
            }
            if (!database.ExecSql("CREATE TEMP TRIGGER reject_native BEFORE INSERT ON slice BEGIN SELECT "
                                  "RAISE(ABORT,'test failure'); END")) {
                return false;
            }
            const bool rejected = !database.InsertSliceList({Slice(5), Slice(6)});
            if (!database.ExecSql("DROP TRIGGER reject_native")) {
                return false;
            }
            return rejected && database.InsertSliceList({Slice(7), Slice(8)});
        },
        failure));
    EXPECT_EQ(failure.hits, 1);
    EXPECT_EQ(failure.misses, 2);
    EXPECT_EQ(failure.admissions, 2);
    EXPECT_EQ(failure.retainedBytes, 0);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM slice"), 6);
    NativeStatementCacheStatistics interrupted;
    EXPECT_THROW(database.RunWithNativeImportStatementCache(
                     [&]() -> bool {
                         if (!database.InsertSliceList({Slice(9)})) {
                             return false;
                         }
                         throw std::runtime_error("scope cancellation");
                     },
                     interrupted),
        std::runtime_error);
    EXPECT_EQ(interrupted.retainedBytes, 0);
    NativeStatementCacheStatistics fresh;
    ASSERT_TRUE(
        database.RunWithNativeImportStatementCache([&]() { return database.InsertSliceList({Slice(10)}); }, fresh));
    EXPECT_EQ(fresh.misses, 1);
    EXPECT_EQ(fresh.hits, 0);
}

TEST_F(ImportDiagnosticsTest, NativeCanonicalSliceRangesPreserveEveryFieldAndBorrowedPayloads) {
    ASSERT_TRUE(database.InitStmt());
    std::vector<Trace::Slice> input;
    for (size_t i = 0; i < 7; ++i) {
        auto event = Slice(-100 + static_cast<int64_t>(i));
        event.name = std::string("n\0m", 3);
        event.trackId = uint64_t{1} << 40;
        event.dur = -9;
        event.end = event.ts - 9;
        event.cname = std::string("c\0n", 3);
        event.flagId = std::string("f\0i", 3);
        event.groupId = std::string("g\0r", 3);
        event.cat = i % 3 == 0 ? std::optional<std::string>{}
                               : std::optional<std::string>{i % 3 == 1 ? "" : std::string("p\0y", 3)};
        event.args = i % 3 == 0 ? std::optional<std::string>{}
                                : std::optional<std::string>{i % 3 == 1 ? "" : std::string("a\0b", 3)};
        event.depth = i % 2 ? std::optional<uint32_t>{UINT32_MAX} : std::optional<uint32_t>{};
        input.emplace_back(std::move(event));
    }
    input.back().args = std::string(4096, 'x') + std::string("\0end", 4);
    const auto *payload = input.back().args->data();
    NativeStatementCacheStatistics stats;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() { return database.InsertSliceList({}) && database.InsertSliceList(input); }, stats));
    EXPECT_EQ(input.back().args->data(), payload);
    EXPECT_EQ(stats.misses, 3);
    EXPECT_EQ(stats.retainedBytes, 0);
    auto query = database.CreatPreparedStatement(
        "SELECT id,timestamp,duration,name,track_id,cat,args,cname,end_time,flag_id,group_id,depth FROM slice ORDER BY "
        "id");
    auto rows = query->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    for (size_t i = 0; i < input.size(); ++i) {
        ASSERT_TRUE(rows->Next());
        const auto &event = input[i];
        EXPECT_EQ(rows->GetUint64(0), i + 1);
        EXPECT_EQ(rows->GetInt64(1), event.ts);
        EXPECT_EQ(rows->GetInt64(2), event.dur);
        EXPECT_EQ(rows->GetString(3), event.name);
        EXPECT_EQ(rows->GetUint64(4), event.trackId);
        EXPECT_EQ(sqlite3_column_type(query->stmt, 5) == SQLITE_NULL, !event.cat.has_value());
        if (event.cat) {
            EXPECT_EQ(rows->GetString(5), *event.cat);
        }
        EXPECT_EQ(sqlite3_column_type(query->stmt, 6) == SQLITE_NULL, !event.args.has_value());
        if (event.args) {
            EXPECT_EQ(rows->GetString(6), *event.args);
        }
        EXPECT_EQ(rows->GetString(7), event.cname);
        EXPECT_EQ(rows->GetInt64(8), event.end);
        EXPECT_EQ(rows->GetString(9), event.flagId);
        EXPECT_EQ(rows->GetString(10), event.groupId);
        EXPECT_EQ(sqlite3_column_type(query->stmt, 11) == SQLITE_NULL, !event.depth.has_value());
        if (event.depth) {
            EXPECT_EQ(sqlite3_column_type(query->stmt, 11), SQLITE_INTEGER);
            EXPECT_EQ(rows->GetInt64(11), static_cast<int64_t>(*event.depth));
        }
    }
    EXPECT_FALSE(rows->Next());
    EXPECT_EQ(rows->GetErrorCode(), SQLITE_DONE);
}

TEST_F(ImportDiagnosticsTest, BorrowedSlicesFollowReferenceOrderAndReleaseBindingsBeforeReuse) {
    ASSERT_TRUE(database.InitStmt());
    NativeStatementCacheStatistics stats;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() {
            for (int offset : {0, 3}) {
                auto first = Slice(offset + 1);
                auto second = Slice(offset + 2);
                second.args.reset();
                auto third = Slice(offset + 3);
                third.args = std::string(65536, 'x');
                if (!database.InsertNativeSlices({third, first, second})) {
                    return false;
                }
            }
            return true;
        },
        stats));
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT COUNT(*) FROM slice WHERE "
                  "(id%3=1 AND timestamp=id+2 AND length(args)=65536) OR "
                  "(id%3=2 AND timestamp=id-1 AND hex(args)='610062') OR "
                  "(id%3=0 AND timestamp=id-1 AND args IS NULL)"),
        6);
    EXPECT_EQ(stats.hits, 2u);
}

TEST_F(ImportDiagnosticsTest, BorrowedSliceLabelsKeepEmptyTextAndMixedStatementsSeparate) {
    ASSERT_TRUE(database.InitStmt());
    NativeStatementCacheStatistics stats;
    auto empty = Slice(10);
    auto mixed = Slice(20);
    mixed.cname = "blue";
    mixed.flagId = std::string("f\0x", 3);
    mixed.groupId = "group";
    mixed.depth = 7;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() {
            return database.InsertNativeSlices({empty, empty}) && database.InsertNativeSlices({empty, mixed}) &&
                database.InsertNativeSlices({empty, empty}) && database.InsertNativeSlices({mixed, empty});
        },
        stats));
    EXPECT_EQ(stats.misses, 2u);
    EXPECT_EQ(stats.hits, 2u);
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT COUNT(*) FROM slice WHERE cname='' AND flag_id='' AND group_id='' "
                  "AND end_time=17 AND depth=0 AND cat IS NULL AND hex(args)='610062'"),
        6);
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT COUNT(*) FROM slice WHERE id IN (4,7) AND cname='blue' "
                  "AND hex(flag_id)='660078' AND group_id='group' AND end_time=27 AND depth=7"),
        2);
}

TEST_F(ImportDiagnosticsTest, NativeFlowRangesKeepRepeatedLinksAndOrderAcrossVariableBatches) {
    ASSERT_TRUE(database.InitStmt());
    ASSERT_TRUE(database.StartImmediateTransaction());
    NativeStatementCacheStatistics stats;
    int rows = 0;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() {
            for (int size : {0, 1, 16, 17, 33, 1000}) {
                std::vector<Trace::Flow> batch(size);
                for (auto &flow : batch) {
                    flow.ts = ++rows;
                    flow.trackId = rows % 11;
                    flow.flowId = "shared";
                    flow.name = rows % 17 ? "short" : std::string(4096, 'x');
                    flow.cat = "link";
                    flow.type = rows % 2 ? "s" : "f";
                }
                if (!database.InsertFlowList(batch)) {
                    return false;
                }
            }
            return true;
        },
        stats));
    ASSERT_TRUE(database.EndTransaction());
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM flow"), rows);
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT COUNT(*) FROM flow WHERE id=timestamp AND track_id=id%11 "
                  "AND flow_id='shared' AND cat='link' AND type=CASE WHEN id%2 THEN 's' ELSE 'f' END "
                  "AND length(name)=CASE WHEN id%17 THEN 5 ELSE 4096 END"),
        rows);
}

TEST_F(ImportDiagnosticsTest, TextSummaryMergesAcrossTracksWithoutIncludingOtherProcesses) {
    ASSERT_TRUE(database.ExecSql(
        "INSERT INTO thread(track_id,pid,tid) VALUES(1,'10','1'),(2,'10','2'),(3,'20','3');"
        "INSERT INTO slice(track_id,timestamp,end_time) VALUES(2,21,30),(1,10,20),(3,10,100),(1,35,40)"));
    Dic::Protocol::UnitThreadTracesSummaryParams params;
    params.processId = "10";
    params.endTime = 30000;
    Dic::Protocol::UnitThreadTracesSummaryBody body;
    ASSERT_TRUE(database.QueryThreadTracesSummary(params, body, 5));
    ASSERT_EQ(body.data.size(), 2u);
    EXPECT_EQ(body.data[0].startTime, 5u);
    EXPECT_EQ(body.data[0].duration, 20u);
    EXPECT_EQ(body.data[1].startTime, 30u);
    EXPECT_EQ(body.data[1].duration, 5u);
    params.processId = "20";
    body.data.clear();
    ASSERT_TRUE(database.QueryThreadTracesSummary(params, body, 5));
    ASSERT_EQ(body.data.size(), 1u);
    EXPECT_EQ(body.data[0].duration, 90u);
}

TEST_F(ImportDiagnosticsTest, SliceBindFailureDoesNotInsertNullPayloadOrPoisonNextBatch) {
    ASSERT_TRUE(database.InitStmt());
    auto event = Slice(10);
    event.args = std::string(4096, 'x');
    const int previous = sqlite3_limit(database.Handle(), SQLITE_LIMIT_LENGTH, 1024);
    NativeStatementCacheStatistics stats;
    const bool inserted =
        database.RunWithNativeImportStatementCache([&]() { return database.InsertNativeSlices({event}); }, stats);
    sqlite3_limit(database.Handle(), SQLITE_LIMIT_LENGTH, previous);
    EXPECT_FALSE(inserted);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM slice"), 0);
    ASSERT_TRUE(database.InsertSliceList({event}));
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM slice WHERE id=1 AND length(args)=4096"), 1);
}

TEST_F(ImportDiagnosticsTest, FlowBorrowedTextPreservesBytesAndRecoversFromBindFailure) {
    ASSERT_TRUE(database.InitStmt());
    Trace::Flow flow;
    flow.trackId = UINT64_MAX;
    flow.ts = -7;
    flow.flowId = std::string("f\0x", 3);
    flow.name = std::string(4096, 'n');
    flow.type = "s";
    std::vector<Trace::Flow> batch(Dic::Module::Timeline::CACHE_SIZE, flow);
    batch.back().cat = std::string("a\0b", 3);
    batch.front().cat = "";
    const int limit = sqlite3_limit(database.Handle(), SQLITE_LIMIT_LENGTH, 1024);
    const bool written = database.InsertFlowList(batch);
    sqlite3_limit(database.Handle(), SQLITE_LIMIT_LENGTH, limit);
    EXPECT_FALSE(written);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT count(*) FROM flow"), 0);
    ASSERT_TRUE(database.InsertFlowList(batch));
    batch.clear();
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT count(*) FROM flow WHERE hex(flow_id)='660078' AND timestamp=-7 "
                  "AND track_id=9223372036854775807 AND length(name)=4096 AND type='s'"),
        Dic::Module::Timeline::CACHE_SIZE);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT count(*) FROM flow WHERE cat IS NULL"),
        Dic::Module::Timeline::CACHE_SIZE - 2);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT count(*) FROM flow WHERE cat='' OR hex(cat)='610062'"), 2);
}

TEST_F(ImportDiagnosticsTest, FlowTailFailureIsAtomicWithAndWithoutNativeTransaction) {
    ASSERT_TRUE(database.InitStmt());
    ASSERT_TRUE(database.ExecSql("CREATE TEMP TRIGGER reject_flow BEFORE INSERT ON flow WHEN new.timestamp=17 "
                                 "BEGIN SELECT RAISE(ABORT,'tail failure'); END"));
    std::vector<Trace::Flow> batch(19);
    for (size_t i = 0; i < batch.size(); ++i) {
        batch[i].ts = i;
    }
    for (bool transaction : {false, true}) {
        if (transaction) {
            ASSERT_TRUE(database.StartImmediateTransaction());
        }
        NativeStatementCacheStatistics stats;
        EXPECT_FALSE(
            database.RunWithNativeImportStatementCache([&]() { return database.InsertFlowList(batch); }, stats));
        if (transaction) {
            ASSERT_TRUE(database.RollbackTransaction());
        }
        EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM flow"), 0);
    }
}

TEST_F(ImportDiagnosticsTest, NativeCanonicalLaterRangeFailureRollsBackEarlierRangesAndRowIds) {
    ASSERT_TRUE(database.InitStmt());
    ASSERT_TRUE(database.ExecSql("CREATE TEMP TRIGGER reject_tail BEFORE INSERT ON slice WHEN new.timestamp=5 BEGIN "
                                 "SELECT RAISE(ABORT,'tail failure'); END"));
    ASSERT_TRUE(database.StartImmediateTransaction());
    NativeStatementCacheStatistics failed;
    EXPECT_FALSE(database.RunWithNativeImportStatementCache(
        [&]() {
            return database.InsertSliceList({Slice(0), Slice(1), Slice(2), Slice(3), Slice(4), Slice(5), Slice(6)});
        },
        failed));
    EXPECT_EQ(failed.retainedBytes, 0);
    ASSERT_TRUE(database.RollbackTransaction());
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM slice"), 0);
    ASSERT_TRUE(database.ExecSql("DROP TRIGGER reject_tail"));
    NativeStatementCacheStatistics retried;
    ASSERT_TRUE(database.RunWithNativeImportStatementCache(
        [&]() { return database.InsertSliceList({Slice(100), Slice(101), Slice(102)}); }, retried));
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM slice WHERE id=timestamp-99"), 3);
    EXPECT_EQ(retried.retainedBytes, 0);
}

TEST_F(ImportDiagnosticsTest, NativeIndexBudgetIsScopedAndPreservesSqlOrderAndTransaction) {
    ASSERT_TRUE(database.ExecSql("PRAGMA synchronous=FULL;PRAGMA cache_size=-2000"));
    ASSERT_TRUE(database.StartImmediateTransaction());
    std::vector<std::string> statements;
    std::vector<int> budgetAtIndex;
    struct TraceContext {
        std::vector<std::string> &sql;
        std::vector<int> &budgets;
        sqlite3 *db;
    } trace{statements, budgetAtIndex, database.Handle()};
    sqlite3_trace_v2(
        database.Handle(), SQLITE_TRACE_STMT,
        [](unsigned, void *context, void *raw, void *) {
            auto &state = *static_cast<TraceContext *>(context);
            const auto *sql = sqlite3_sql(static_cast<sqlite3_stmt *>(raw));
            if (sql && std::string(sql).find("CREATE INDEX IF NOT EXISTS") == 0) {
                state.sql.emplace_back(sql);
                state.budgets.push_back(Scalar(state.db, "PRAGMA cache_size"));
            }
            return 0;
        },
        &trace);
    ASSERT_TRUE(database.CreateNativeImportIndexes());
    sqlite3_trace_v2(database.Handle(), 0, nullptr, nullptr);
    ASSERT_EQ(statements.size(), 3);
    EXPECT_EQ(budgetAtIndex, (std::vector<int>{-65536, -65536, -65536}));
    std::string sql;
    for (const auto &statement : statements) {
        sql += statement;
    }
    EXPECT_EQ(sql, CREATE_INDEX_SQL);
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA cache_size"), -2000);
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA synchronous"), 2);
    EXPECT_EQ(sqlite3_get_autocommit(database.Handle()), 0);
    ASSERT_TRUE(database.RollbackTransaction());
    EXPECT_EQ(Scalar(database.Handle(),
                  "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN "
                  "('track_id_timestamp_end_time_index','track_id_cat_index','flow_id_time_index')"),
        0);
}

TEST_F(ImportDiagnosticsTest, NativeIndexBudgetRestoresPositivePolicyAndDoesNotShrinkLargerBudget) {
    ASSERT_TRUE(database.ExecSql("PRAGMA cache_size=123"));
    ASSERT_TRUE(database.CreateNativeImportIndexes());
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA cache_size"), 123);
    ASSERT_TRUE(database.ExecSql("PRAGMA cache_size=-131072"));
    ASSERT_TRUE(database.CreateNativeImportIndexes());
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA cache_size"), -131072);
}

TEST_F(ImportDiagnosticsTest, NativeIndexBudgetFailureRestoresPolicyWithoutCommittingPartialIndexes) {
    ASSERT_TRUE(database.ExecSql("PRAGMA threads=0"));
    ASSERT_TRUE(database.ExecSql("PRAGMA cache_size=-2000"));
    ASSERT_TRUE(database.StartImmediateTransaction());
    sqlite3_set_authorizer(
        database.Handle(),
        [](void *, int action, const char *name, const char *, const char *, const char *) {
            return action == SQLITE_CREATE_INDEX && name && std::string(name) == "track_id_cat_index" ? SQLITE_DENY
                                                                                                      : SQLITE_OK;
        },
        nullptr);
    EXPECT_FALSE(database.CreateNativeImportIndexes());
    sqlite3_set_authorizer(database.Handle(), nullptr, nullptr);
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA threads"), 0);
    EXPECT_EQ(Scalar(database.Handle(), "PRAGMA cache_size"), -2000);
    EXPECT_EQ(sqlite3_get_autocommit(database.Handle()), 0);
    EXPECT_EQ(
        Scalar(database.Handle(), "SELECT COUNT(*) FROM sqlite_master WHERE name='track_id_timestamp_end_time_index'"),
        1);
    EXPECT_EQ(Scalar(database.Handle(), "SELECT COUNT(*) FROM sqlite_master WHERE name='flow_id_time_index'"), 0);
    ASSERT_TRUE(database.RollbackTransaction());
    EXPECT_EQ(
        Scalar(database.Handle(), "SELECT COUNT(*) FROM sqlite_master WHERE name='track_id_timestamp_end_time_index'"),
        0);
}

TEST_F(ImportDiagnosticsTest, NativeIndexWorkersAreScopedAndRespectCallerLimits) {
    auto *db = database.Handle();
    for (int requested : {0, 1}) {
        sqlite3_limit(db, SQLITE_LIMIT_WORKER_THREADS, 2);
        const int supported = sqlite3_limit(db, SQLITE_LIMIT_WORKER_THREADS, requested);
        const int before = sqlite3_limit(db, SQLITE_LIMIT_WORKER_THREADS, -1);
        ASSERT_TRUE(database.StartImmediateTransaction());
        struct Observation {
            sqlite3 *db;
            std::vector<int> limits;
        } observed{db, {}};
        sqlite3_set_authorizer(
            db,
            [](void *context, int action, const char *, const char *, const char *, const char *) {
                auto &state = *static_cast<Observation *>(context);
                if (action == SQLITE_CREATE_INDEX) {
                    state.limits.push_back(sqlite3_limit(state.db, SQLITE_LIMIT_WORKER_THREADS, -1));
                }
                return SQLITE_OK;
            },
            &observed);
        const bool success = database.CreateNativeImportIndexes();
        sqlite3_set_authorizer(db, nullptr, nullptr);
        ASSERT_TRUE(success);
        EXPECT_EQ(observed.limits, std::vector<int>(3, before == 0 ? supported : before));
        EXPECT_EQ(Scalar(db, "PRAGMA threads"), before);
        ASSERT_TRUE(database.RollbackTransaction());
    }
}

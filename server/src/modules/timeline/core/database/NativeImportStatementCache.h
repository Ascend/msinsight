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

#ifndef DIC_NATIVE_IMPORT_STATEMENT_CACHE_H
#define DIC_NATIVE_IMPORT_STATEMENT_CACHE_H

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <list>
#include <memory>
#include "SqlitePreparedStatement.h"

namespace Dic::Module::Timeline {
enum class NativeInsertKind { Slice, Flow, Counter, SliceEmptyLabels };
struct NativeStatementCacheStatistics {
    uint64_t hits = 0, misses = 0, admissions = 0, evictions = 0, uncacheable = 0;
    uint64_t memoryMeasurements = 0, reprepareRechecks = 0;
    size_t retainedBytes = 0, peakRetainedBytes = 0, peakEntries = 0;
};
struct NativeStatementMemoryTicket {
    sqlite3_stmt *identity = nullptr;
    size_t chargedBytes = 0;
    int reprepares = 0;
};

// 单写线程独占当前连接的空闲语句，取出后由调用方负责释放。
class NativeImportStatementCache {
  public:
    static constexpr size_t DEFAULT_BUDGET = 32 * 1024 * 1024;
    static constexpr size_t DEFAULT_ENTRIES = 64;
    explicit NativeImportStatementCache(size_t budget = DEFAULT_BUDGET, size_t entries = DEFAULT_ENTRIES)
        : budget(budget), maxEntries(entries) {}
    std::unique_ptr<SqlitePreparedStatement> Take(
        NativeInsertKind kind, size_t rows, NativeStatementMemoryTicket *ticket = nullptr) {
        if (ticket) {
            *ticket = {};
        }
        for (auto it = idle.begin(); it != idle.end(); ++it) {
            if (it->kind == kind && it->rows == rows) {
                ++statistics.hits;
                statistics.retainedBytes -= it->bytes;
                if (ticket) {
                    *ticket = {it->statement->stmt, it->bytes, it->reprepares};
                }
                auto result = std::move(it->statement);
                idle.erase(it);
                return result;
            }
        }
        ++statistics.misses;
        return nullptr;
    }
    // 仅回收执行完成且已清空绑定的语句。
    // 只估算空闲语句及容器节点的内存。
    void Put(NativeInsertKind kind, size_t rows, std::unique_ptr<SqlitePreparedStatement> statement,
        NativeStatementMemoryTicket ticket = {}) {
        if (!statement || !statement->stmt || sqlite3_stmt_busy(statement->stmt)) {
            ++statistics.uncacheable;
            return;
        }
        const int reprepares = sqlite3_stmt_status(statement->stmt, SQLITE_STMTSTATUS_REPREPARE, 0);
        size_t bytes = ticket.chargedBytes;
        // 查询 MEMUSED 需遍历虚拟机，清空绑定后只在重新编译时更新估算。
        if (ticket.identity != statement->stmt || bytes == 0 || ticket.reprepares != reprepares) {
            if (ticket.identity == statement->stmt && ticket.reprepares != reprepares) {
                ++statistics.reprepareRechecks;
            }
            ++statistics.memoryMeasurements;
            const int sqliteBytes = sqlite3_stmt_status(statement->stmt, SQLITE_STMTSTATUS_MEMUSED, 0);
            if (sqliteBytes <= 0) {
                ++statistics.uncacheable;
                return;
            }
            bytes =
                static_cast<size_t>(sqliteBytes) + sizeof(Entry) + sizeof(SqlitePreparedStatement) + 2 * sizeof(void *);
        }
        if (bytes > budget || maxEntries == 0) {
            ++statistics.uncacheable;
            return;
        }
        while (!idle.empty() && (statistics.retainedBytes > budget - bytes || idle.size() >= maxEntries)) {
            statistics.retainedBytes -= idle.back().bytes;
            idle.pop_back();
            ++statistics.evictions;
        }
        idle.push_front({kind, rows, bytes, reprepares, std::move(statement)});
        ++statistics.admissions;
        statistics.retainedBytes += bytes;
        statistics.peakRetainedBytes = std::max(statistics.peakRetainedBytes, statistics.retainedBytes);
        statistics.peakEntries = std::max(statistics.peakEntries, idle.size());
    }
    void Clear() noexcept {
        idle.clear();
        statistics.retainedBytes = 0;
    }
    const NativeStatementCacheStatistics &Statistics() const { return statistics; }

  private:
    struct Entry {
        NativeInsertKind kind;
        size_t rows, bytes;
        int reprepares;
        std::unique_ptr<SqlitePreparedStatement> statement;
    };
    const size_t budget, maxEntries;
    std::list<Entry> idle; // 最近使用的语句在前。
    NativeStatementCacheStatistics statistics;
};
}
#endif

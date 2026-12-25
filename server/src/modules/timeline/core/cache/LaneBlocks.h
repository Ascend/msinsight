/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
#ifndef MSINSIGHT_LANE_BLOCKS_H
#define MSINSIGHT_LANE_BLOCKS_H
#include <algorithm>
#include <charconv>
#include <cstdint>
#include <string_view>
#include "Database.h"
#include "ConstantDefs.h"
#include "DominQuery.h"
#include "DomainObject.h"

namespace Dic::Module::Timeline {
// 块内按开始时间、ROWID 排序。首条时间差为零，其余为相对上一条的纳秒差。
class LaneBlocks {
    static constexpr size_t blockSize = 8192;
    static constexpr std::string_view header = "deltaNs,durationNs,id,depth\n";

    static void Put(std::string &text, uint64_t value, char separator) {
        char digits[20];
        const auto result = std::to_chars(digits, digits + sizeof(digits), value);
        text.append(digits, result.ptr);
        text.push_back(separator);
    }

    static bool Get(const char *&pos, const char *end, uint64_t &value, char separator) {
        const auto result = std::from_chars(pos, end, value);
        if (result.ec != std::errc{} || result.ptr == end || *result.ptr != separator || value > INT64_MAX) {
            return false;
        }
        pos = result.ptr + 1;
        return true;
    }

    static uint32_t Checksum(std::string_view data, uint64_t base) {
        uint32_t hash = 2166136261U ^ static_cast<uint32_t>(base ^ (base >> 32));
        for (unsigned char byte : data) {
            hash = (hash ^ byte) * 16777619U;
        }
        return hash;
    }

    static bool Decode(sqlite3_stmt *stmt, size_t count, uint64_t start, uint64_t end, std::vector<SliceDomain> &out) {
        if (sqlite3_column_type(stmt, 3) != SQLITE_TEXT || sqlite3_column_type(stmt, 4) != SQLITE_INTEGER ||
            sqlite3_column_type(stmt, 5) != SQLITE_INTEGER) {
            return false;
        }
        uint64_t timestamp = sqlite3_column_int64(stmt, 4);
        auto pos = reinterpret_cast<const char *>(sqlite3_column_text(stmt, 3));
        const size_t size = sqlite3_column_bytes(stmt, 3);
        if (!pos || timestamp > INT64_MAX || size < header.size() || size > header.size() + blockSize * 71 ||
            std::string_view(pos, header.size()) != header ||
            Checksum({pos, size}, timestamp) != sqlite3_column_int64(stmt, 2)) {
            return false;
        }
        const auto limit = pos + size;
        pos += header.size();
        uint64_t maxEnd = 0;
        for (size_t i = 0; i < count; ++i) {
            uint64_t delta, duration, id, depth;
            if (!Get(pos, limit, delta, ',') || !Get(pos, limit, duration, ',') || !Get(pos, limit, id, ',') ||
                !Get(pos, limit, depth, '\n') || depth >= UINT32_MAX || (i == 0 && delta) ||
                delta > INT64_MAX - timestamp || duration > INT64_MAX - timestamp - delta) {
                return false;
            }
            timestamp += delta;
            maxEnd = std::max(maxEnd, timestamp + duration);
            if (timestamp <= end && timestamp + duration >= start) {
                out.push_back({id, timestamp, timestamp + duration, static_cast<uint32_t>(depth)});
            }
        }
        return pos == limit && maxEnd == static_cast<uint64_t>(sqlite3_column_int64(stmt, 5));
    }

  public:
    static constexpr const char *schema =
        "CREATE TABLE MSI_LANE_BLOCK("
        "lane TEXT,seq INTEGER,total INTEGER,baseTimeNs INTEGER,maxEndNs INTEGER,checksum INTEGER,events TEXT,"
        "PRIMARY KEY(lane,seq)) WITHOUT ROWID";
    static constexpr const char *status = "MSI_LANE_BLOCK_V2";
    static constexpr int64_t minDecimal = 1000000000000000000LL;
    static bool ParseDecimalTime(sqlite3_stmt *stmt, int column, int64_t &value) {
        const auto *text = reinterpret_cast<const char *>(sqlite3_column_text(stmt, column));
        if (!text || sqlite3_column_bytes(stmt, column) != 19) {
            return false;
        }
        const auto result = std::from_chars(text, text + 19, value);
        return result.ec == std::errc{} && result.ptr == text + 19 && value >= minDecimal;
    }
    static bool IsDecimalTime(sqlite3_stmt *stmt, int column, int64_t value) {
        int64_t parsed = 0;
        return ParseDecimalTime(stmt, column, parsed) && parsed == value;
    }
    static bool Available(Database &db) {
        auto stmt =
            db.CreatPreparedStatement("SELECT sql FROM sqlite_schema WHERE type='table' AND name='MSI_LANE_BLOCK'");
        auto result = stmt ? stmt->ExecuteQuery() : nullptr;
        return result && result->Next() && result->GetString(static_cast<int>(0)) == schema;
    }
    static bool Prepare(Database &db) {
        if (!db.CheckTableExist("MSI_LANE_BLOCK")) {
            return db.ExecSql(schema);
        }
        return Available(db) && db.ExecSql("DELETE FROM MSI_LANE_BLOCK");
    }

    template <typename Rows>
    static bool Write(
        Database &db, const std::string &key, const Rows &rows, const std::vector<uint64_t> *connectionIds = nullptr) {
        if (connectionIds && connectionIds->size() != rows.size()) {
            return false;
        }
        auto insert = db.CreatPreparedStatement("INSERT INTO MSI_LANE_BLOCK VALUES(?,?,?,?,?,?,?)");
        if (!insert) {
            return false;
        }
        std::string text;
        for (size_t offset = 0; offset < rows.size(); offset += blockSize) {
            text.assign(header);
            uint64_t previous = rows[offset].timestamp, maxEnd = 0;
            for (size_t i = offset; i < std::min(offset + blockSize, rows.size()); ++i) {
                const auto &row = rows[i];
                Put(text, row.timestamp - previous, ',');
                previous = row.timestamp;
                maxEnd = std::max(maxEnd, row.endTime);
                Put(text, row.endTime - row.timestamp, ',');
                Put(text, connectionIds ? (*connectionIds)[i] : row.id, ',');
                Put(text, row.depth, '\n');
            }
            insert->Reset();
            insert->BindParams(key, static_cast<uint64_t>(offset / blockSize), static_cast<uint64_t>(rows.size()),
                rows[offset].timestamp, maxEnd, static_cast<uint64_t>(Checksum(text, rows[offset].timestamp)), text);
            if (insert->GetErrorCode() != SQLITE_OK || !insert->Execute()) {
                return false;
            }
        }
        return true;
    }

    static bool Read(Database &db, const std::string &key, const SliceQuery &query, std::vector<SliceDomain> &out) {
        return Read(db, key, query.startTime, query.endTime, query.minTimestamp, out);
    }
    static bool Read(Database &db, const std::string &key, uint64_t start, uint64_t end, uint64_t origin,
        std::vector<SliceDomain> &out) {
        if (key.empty() || start > end || end > INT64_MAX || origin > INT64_MAX - end || !Available(db) ||
            !db.CheckValueFromStatusInfoTable(status, FINISH_STATUS) ||
            !db.CheckValueFromStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS)) {
            return false;
        }
        if (key.front() == 'K') {
            if (!db.CheckTableExist("ENUM_API_TYPE")) {
                return false;
            }
            auto check = db.CreatPreparedStatement("SELECT id FROM ENUM_API_TYPE WHERE name='trace'");
            auto rows = check ? check->ExecuteQuery() : nullptr;
            if (!rows || !rows->Next() || sqlite3_column_type(check->stmt, 0) != SQLITE_INTEGER ||
                sqlite3_column_int64(check->stmt, 0) != 50003 || rows->Next() || rows->GetErrorCode() != SQLITE_DONE) {
                return false;
            }
        }
        // CANN 和 DPU 原查询未指定排序，存在索引时不能假设按 ROWID 返回。
        if (key.front() == 'C' || key.front() == 'D') {
            auto check = db.CreatPreparedStatement("SELECT 1 FROM pragma_index_list(?) LIMIT 1");
            auto rows =
                check ? check->ExecuteQuery(std::string(key.front() == 'C' ? "CANN_API" : "DPU_TASK")) : nullptr;
            if (!rows || rows->Next() || rows->GetErrorCode() != SQLITE_DONE) {
                return false;
            }
        }
        auto stmt =
            db.CreatPreparedStatement("SELECT seq,total,checksum,events,baseTimeNs,maxEndNs FROM MSI_LANE_BLOCK "
                                      "WHERE lane IN (?,?) ORDER BY lane,seq");
        const auto alternate = start + origin >= minDecimal ? "s" + key : key;
        auto result = stmt ? stmt->ExecuteQuery(key, alternate) : nullptr;
        const auto original = out.size();
        int64_t total = 0, seen = 0;
        while (result && result->Next()) {
            const auto n = sqlite3_column_int64(stmt->stmt, 1);
            if (seen == 0) {
                total = n;
            }
            const auto count = std::min<int64_t>(blockSize, total - seen);
            if (n != total || count <= 0 ||
                sqlite3_column_int64(stmt->stmt, 0) != seen / static_cast<int64_t>(blockSize) ||
                !Decode(stmt->stmt, count, start + origin, end + origin, out)) {
                out.resize(original);
                return false;
            }
            seen += count;
        }
        if (!result || total <= 0 || seen != total || result->GetErrorCode() != SQLITE_DONE) {
            out.resize(original);
            return false;
        }
        return true;
    }
};
}
#endif

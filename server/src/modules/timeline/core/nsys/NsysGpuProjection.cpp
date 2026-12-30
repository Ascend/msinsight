/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysGpuProjection.h"
#include <algorithm>
#include <map>
#include <utility>
#include <vector>
#include "Database.h"
#include "NsysWire.h"

namespace Dic::Module::Timeline {
namespace {
constexpr char TABLE[] = "CREATE TABLE nsys_gpu_projection(context_pid TEXT NOT NULL,domain_id INTEGER NOT NULL,"
                         "host_slice_id INTEGER NOT NULL,gpu_start INTEGER NOT NULL,gpu_end INTEGER NOT NULL,"
                         "PRIMARY KEY(context_pid,host_slice_id)) WITHOUT ROWID";
constexpr char API_TRACKS[] = "SELECT track_id,global_tid FROM nsys_track_meta WHERE track_kind='cuda_api'"
                              " AND global_tid IN (SELECT global_tid FROM nsys_track_meta WHERE track_kind='nvtx')";
// Process-local domains on one thread may overlap. A start/end range completed on another thread
// and an instantaneous mark have no same-thread launch interval to project.
constexpr char RANGES[] =
    "SELECT s.id,s.timestamp,s.end_time,m.domain_id FROM nsys_track_meta m CROSS JOIN slice s USING(track_id)"
    " CROSS JOIN nsys_details d ON d.id=s.detail_id WHERE m.track_kind='nvtx' AND m.global_tid=?"
    " AND json_extract(d.args,'$.eventType') IN (59,60)"
    " AND COALESCE(CAST(json_extract(d.args,'$.endGlobalTid') AS TEXT),printf('%llu',m.global_tid))"
    " = printf('%llu',m.global_tid) ORDER BY s.timestamp,s.id";
// The track/time index on the host flow starts the scan at the first eligible CPU range.
// The device endpoints already identify the exact physical GPU activity and its context.
constexpr char LAUNCHES[] =
    "SELECT h.timestamp,a.end_time,t.pid,g.timestamp,g.end_time FROM flow h"
    " CROSS JOIN slice a ON a.id=h.slice_id CROSS JOIN flow f ON f.flow_id=h.flow_id AND f.type='f'"
    " CROSS JOIN slice g ON g.id=f.slice_id CROSS JOIN thread t ON t.track_id=g.track_id"
    " WHERE h.track_id=? AND h.timestamp>=? AND h.type='s' ORDER BY h.timestamp";

struct Range {
    uint64_t id;
    uint64_t end;
    int64_t domain;
    std::map<std::string, std::pair<uint64_t, uint64_t>> contexts;
};

bool Next(SqliteResultSet &rows) {
    if (rows.Next()) {
        return true;
    }
    if (rows.GetErrorCode() != SQLITE_DONE) {
        throw std::runtime_error(rows.GetErrorMessage());
    }
    return false;
}

void WriteRange(const Range &range, SqlitePreparedStatement &insert) {
    for (const auto &[context, span] : range.contexts) {
        insert.Reset();
        insert.BindParams(context, range.domain, range.id, span.first, span.second);
        if (!insert.Execute()) {
            throw std::runtime_error(insert.GetErrorMessage());
        }
    }
}

void ProjectThread(SqliteResultSet &ranges, SqliteResultSet &launches, SqlitePreparedStatement &insert,
    const std::function<bool()> &cancelled) {
    bool nextRange = true; // The caller positioned ranges on its first row.
    std::vector<Range> active;
    uint64_t steps = 0;
    while (Next(launches)) {
        const auto start = std::as_const(launches).GetUint64(0);
        const auto end = launches.GetUint64(1);
        auto expired = std::remove_if(active.begin(), active.end(), [&](const Range &range) {
            if (range.end >= start) {
                return false;
            }
            WriteRange(range, insert);
            return true;
        });
        active.erase(expired, active.end());
        while (nextRange && ranges.GetUint64(1) <= start) {
            if (ranges.GetUint64(2) >= start) {
                active.push_back({std::as_const(ranges).GetUint64(0), ranges.GetUint64(2), ranges.GetInt64(3), {}});
            }
            nextRange = Next(ranges);
            if (++steps % 1024 == 0) {
                NsysWire::CheckCancelled(cancelled);
            }
        }
        if (!nextRange && active.empty()) {
            break;
        }
        const auto context = launches.GetString(2);
        const auto gpuStart = launches.GetUint64(3);
        const auto gpuEnd = launches.GetUint64(4);
        for (auto &range : active) {
            if (range.end >= end) {
                auto &span = range.contexts.try_emplace(context, gpuStart, gpuEnd).first->second;
                span.first = std::min(span.first, gpuStart);
                span.second = std::max(span.second, gpuEnd);
            }
        }
        if (++steps % 1024 == 0) {
            NsysWire::CheckCancelled(cancelled);
        }
    }
    for (const auto &range : active) {
        WriteRange(range, insert);
    }
}
} // namespace

void BuildNsysGpuProjections(Database &db, const std::function<bool()> &cancelled) {
    NsysWire::CheckCancelled(cancelled);
    NsysWire::Check(db.ExecSql(TABLE), "Failed to create Nsight GPU projection table");
    auto tracks = db.CreatPreparedStatement(API_TRACKS);
    auto ranges = db.CreatPreparedStatement(RANGES);
    auto launches = db.CreatPreparedStatement(LAUNCHES);
    auto insert = db.CreatPreparedStatement("INSERT INTO nsys_gpu_projection VALUES(?,?,?,?,?)");
    NsysWire::Check(tracks && ranges && launches && insert, "Failed to prepare Nsight GPU projection statements");
    auto threads = tracks->ExecuteQuery();
    NsysWire::Check(threads != nullptr, "Failed to read Nsight threads for GPU projections");
    while (Next(*threads)) {
        NsysWire::CheckCancelled(cancelled);
        ranges->Reset();
        auto cpu = ranges->ExecuteQuery(threads->GetInt64(1));
        NsysWire::Check(cpu != nullptr, "Failed to read Nsight NVTX ranges");
        if (!Next(*cpu)) {
            continue;
        }
        launches->Reset();
        auto gpu = launches->ExecuteQuery(std::as_const(*threads).GetUint64(0), cpu->GetUint64(1));
        NsysWire::Check(gpu != nullptr, "Failed to read Nsight launches for GPU projections");
        ProjectThread(*cpu, *gpu, *insert, cancelled);
    }
    ranges->Reset();
    launches->Reset();
    NsysWire::CheckCancelled(cancelled);
    NsysWire::Check(db.ExecSql("CREATE INDEX nsys_projection_window ON nsys_gpu_projection"
                               "(context_pid,domain_id,gpu_start,gpu_end);"
                               "CREATE TABLE nsys_gpu_projection_domain(context_pid TEXT NOT NULL,"
                               "domain_id INTEGER NOT NULL,sample_id INTEGER NOT NULL,max_duration INTEGER NOT NULL,"
                               "PRIMARY KEY(context_pid,domain_id)) WITHOUT ROWID;"
                               "INSERT INTO nsys_gpu_projection_domain SELECT context_pid,domain_id,MIN(host_slice_id),"
                               "MAX(gpu_end-gpu_start) FROM nsys_gpu_projection GROUP BY context_pid,domain_id;"),
        "Failed to index Nsight GPU projections");
}
} // namespace Dic::Module::Timeline

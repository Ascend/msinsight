/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysQuery.h"
#include <algorithm>
#include <cmath>
#include <unordered_map>
#include "TimeRangeUtils.h"
#include "TimelineProtocolEvent.h"
#include "TraceDatabaseHelper.h"

namespace Dic::Module::Timeline {
namespace {
using Protocol::UnitTrack;
constexpr uint64_t LOCAL_ID_MASK = 0xffffff;
// Keep the stored pid/tid on each leaf. Tree-only groups have their own identities.
constexpr char TRACKS_SQL[] =
    "SELECT t.pid,t.tid,t.thread_name AS lane_title,m.*,depths.max_depth,"
    " MAX(m.process_name) OVER (PARTITION BY global_pid) AS owner_name,"
    " MIN(p.process_sort_index) OVER (PARTITION BY global_pid) AS owner_order,"
    " MIN(context_id) OVER device != MAX(context_id) OVER device AS multiple_contexts,"
    " SUM(track_kind='gpu_stream') OVER context AS active_streams,"
    " TOTAL(depths.graph_time) OVER context AS context_graph_time,"
    " TOTAL(depths.kernel_time) OVER context AS context_kernel_time,"
    " TOTAL(depths.memory_time) OVER context AS context_memory_time,"
    " MAX(depths.has_kernels) OVER context AS context_has_kernels,"
    " MAX(depths.has_memory) OVER context AS context_has_memory, MAX(depths.has_graphs) OVER context AS "
    "context_has_graphs"
    " FROM nsys_track_meta m JOIN thread t USING(track_id) JOIN process p ON p.pid=t.pid"
    " JOIN (SELECT track_id, MAX(depth)+1 AS max_depth, MAX(kind=1) AS has_kernels, MAX(kind=7) AS has_graphs,"
    " TOTAL(duration) FILTER (WHERE kind=7) AS graph_time,"
    " MAX(kind IN (2,4)) AS has_memory, TOTAL(duration) FILTER (WHERE kind=1) AS kernel_time,"
    " TOTAL(duration) FILTER (WHERE kind IN (2,4)) AS memory_time FROM slice GROUP BY track_id) depths USING(track_id)"
    // OSRT start/finish markers carry a process ID with no local TID. Keep the recording bounds in the
    // database, but only show a TID 0 runtime lane if it also contains actual calls.
    " WHERE m.track_kind!='os_runtime' OR (m.global_tid & 16777215)!=0 OR EXISTS ("
    " SELECT 1 FROM slice s JOIN nsys_details d ON d.id=s.detail_id WHERE s.track_id=m.track_id"
    " AND json_extract(d.args,'$.eventClass') NOT IN (31,32))"
    " WINDOW device AS (PARTITION BY global_pid,device_id),context AS (PARTITION BY global_pid,device_id,context_id)"
    " ORDER BY owner_order,(global_pid >> 24) & 16777215,global_pid,global_tid IS NOT NULL,device_id,"
    " context_id,track_kind='gpu_sync',stream_id,"
    " (global_tid & 16777215)=0,t.thread_sort_index,global_tid,"
    " CASE WHEN track_kind='os_runtime' THEN 0 WHEN track_kind='nvtx' AND domain_id=0 THEN 1"
    " WHEN track_kind='nvtx' THEN 2 WHEN track_kind='cuda_api' THEN 3 ELSE 4 END,"
    " domain_name IS NULL,domain_name COLLATE NOCASE,domain_id";

std::string Title(const std::string &name, const char *fallback, uint64_t id) {
    return "[" + std::to_string(id & LOCAL_ID_MASK) + "] " + (name.empty() ? fallback : name);
}

// Tracks are sorted so that all children of a group arrive consecutively.
UnitTrack &Group(UnitTrack &parent, const std::string &id, const std::string &title, const char *type = "NSYS_GROUP") {
    if (parent.children.empty() || parent.children.back()->metaData.processId != id) {
        auto &group = *parent.children.emplace_back(std::make_unique<UnitTrack>());
        group.type = "process";
        group.metaData.cardId = parent.metaData.cardId;
        group.metaData.processId = id;
        group.metaData.processName = title;
        group.metaData.metaType = type;
    }
    return *parent.children.back();
}

void AddLane(UnitTrack &parent, SqliteResultSet &row, const std::string &kind, const std::string &title) {
    auto &lane = *parent.children.emplace_back(std::make_unique<UnitTrack>());
    lane.type = "thread";
    auto &meta = lane.metaData;
    meta.cardId = parent.metaData.cardId;
    meta.metaType = "TEXT";
    meta.processId = row.GetString("pid");
    meta.threadId = row.GetString("tid");
    meta.threadName = title;
    meta.nsysTrackKind = kind;
    meta.maxDepth = row.GetInt32("max_depth");
}

std::string HostLaneTitle(SqliteResultSet &row, const std::string &kind) {
    if (kind == "os_runtime") {
        return "OS runtime libraries";
    }
    if (kind == "cuda_api") {
        return "CUDA API";
    }
    if (kind == "profiler_overhead") {
        return "Profiler overhead";
    }
    const auto domain = static_cast<uint64_t>(row.GetInt64("domain_id"));
    if (domain == 0) {
        return "NVTX";
    }
    const auto name = row.GetString("domain_name");
    return name.empty() ? "NVTX (Domain " + std::to_string(domain) + ")" : name;
}

std::string ActivityShare(double duration, double total) {
    const auto tenths = total > 0 ? std::lround(duration / total * 1000) : 0;
    if (duration > 0 && tenths == 0) {
        return "<0.1% ";
    }
    if (duration < total && tenths == 1000) {
        return ">99.9% ";
    }
    return std::to_string(tenths / 10) + "." + std::to_string(tenths % 10) + "% ";
}

UnitTrack &OverviewLane(UnitTrack &parent, const std::string &pid, const std::string &scope, const std::string &title,
    const char *metaType = NSYS_ALL_STREAMS) {
    auto &lane = *parent.children.emplace_back(std::make_unique<UnitTrack>());
    lane.type = "thread";
    auto &meta = lane.metaData;
    meta.cardId = parent.metaData.cardId;
    meta.processId = pid;
    meta.threadId = scope;
    meta.threadName = title;
    meta.metaType = metaType;
    meta.maxDepth = 1;
    return lane;
}

void AddCategories(UnitTrack &parent, SqliteResultSet &row) {
    const auto pid = row.GetString("pid");
    const auto graphs = row.GetDouble("context_graph_time");
    const auto kernels = row.GetDouble("context_kernel_time");
    const auto memory = row.GetDouble("context_memory_time");
    const auto total = graphs + kernels + memory;
    if (row.GetInt32("context_has_graphs")) {
        OverviewLane(parent, pid, "all-graphs", ActivityShare(graphs, total) + "Graphs");
    }
    if (row.GetInt32("context_has_kernels")) {
        OverviewLane(parent, pid, "all-kernels", ActivityShare(kernels, total) + "Kernels");
    }
    if (row.GetInt32("context_has_memory")) {
        OverviewLane(parent, pid, "all-memory", ActivityShare(memory, total) + "Memory");
    }
}

using GpuDomains = std::unordered_map<std::string, std::vector<std::pair<std::string, std::string>>>;

void AddGpuTrack(UnitTrack &context, SqliteResultSet &row, const GpuDomains &domains) {
    const auto streams = row.GetInt32("active_streams");
    if (row.GetString("track_kind") == "gpu_sync") {
        // Keep sync-only reports usable. Otherwise show waits on explicit navigation, not as active streams.
        AddLane(context, row, streams == 0 ? "gpu_sync" : "gpu_sync_source", row.GetString("lane_title"));
        return;
    }
    if (context.children.empty()) {
        const auto pid = row.GetString("pid");
        const bool single = streams == 1;
        auto &overview = OverviewLane(context, pid, "all-streams", "[All Streams]");
        if (single) {
            overview.metaData.nsysSourceThreadId = row.GetString("tid");
        }
        AddCategories(single ? context : overview, row);
        const auto found = domains.find(pid);
        if (found != domains.end()) {
            for (const auto &[id, title] : found->second) {
                OverviewLane(overview, pid, NSYS_GPU_NVTX_PREFIX + id, title, NSYS_GPU_NVTX);
                // With one active stream the context projection is also the stream projection.
                if (single) {
                    OverviewLane(context, pid, NSYS_STREAM_NVTX_PREFIX + id, title, NSYS_GPU_NVTX);
                }
            }
        }
    }
    if (streams > 1) {
        AddLane(context, row, "gpu_stream", row.GetString("lane_title"));
    }
}

void AddTrack(UnitTrack &root, SqliteResultSet &row, const GpuDomains &domains) {
    const auto owner = static_cast<uint64_t>(row.GetInt64("global_pid"));
    const auto pid = std::to_string(owner);
    auto &process = Group(root, "process:" + pid, Title(row.GetString("owner_name"), "Process", owner >> 24));
    const std::string kind = row.GetString("track_kind");
    if (kind == "cuda_api" || kind == "os_runtime" || kind == "nvtx" || kind == "profiler_overhead") {
        const auto tid = static_cast<uint64_t>(row.GetInt64("global_tid"));
        auto &threads = Group(process, "threads:" + pid, "Threads");
        threads.metaData.label = "CPU";
        auto &thread =
            Group(threads, "thread:" + std::to_string(tid), Title(row.GetString("thread_name"), "Thread", tid));
        if (row.GetInt32("is_profiler_thread")) {
            thread.metaData.nsysTrackKind = "profiler_thread";
        }
        AddLane(thread, row, kind, HostLaneTitle(row, kind));
        return;
    }
    const auto device = std::to_string(static_cast<uint64_t>(row.GetInt64("device_id")));
    const auto key = pid + ":" + device;
    auto &gpu = Group(process, "gpu:" + key, "CUDA Hardware (GPU " + device + ")", "NSYS_GPU");
    gpu.metaData.label = "GPU";
    const auto contextId = std::to_string(static_cast<uint64_t>(row.GetInt64("context_id")));
    auto &context = row.GetInt32("multiple_contexts")
        ? Group(gpu, "context:" + key + ":" + contextId, "Context " + contextId)
        : gpu;
    AddGpuTrack(context, row, domains);
}

bool ReadGpuNvtxDomains(Database &db, GpuDomains &domains) {
    if (!db.CheckTableExist("nsys_gpu_projection_domain")) {
        return true;
    }
    // One representative host range provides the domain name, including for user-defined domains.
    auto stmt =
        db.CreatPreparedStatement("SELECT d.context_pid,d.domain_id,m.domain_name FROM nsys_gpu_projection_domain d"
                                  " JOIN slice s ON s.id=d.sample_id JOIN nsys_track_meta m ON m.track_id=s.track_id"
                                  " ORDER BY d.context_pid,d.domain_id<0,d.domain_id");
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    if (!rows) {
        return false;
    }
    while (rows->Next()) {
        const auto pid = rows->GetString("context_pid");
        const auto id = static_cast<uint64_t>(rows->GetInt64("domain_id"));
        auto title = id == 0 ? "NVTX" : rows->GetString("domain_name");
        if (title.empty()) {
            title = "[Domain " + std::to_string(id) + "]";
        }
        domains[pid].emplace_back(std::to_string(id), title);
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}
} // namespace

bool QueryNsysTrackTree(Database &db, const std::string &rankId, std::vector<std::unique_ptr<UnitTrack>> &tracks) {
    GpuDomains domains;
    if (!ReadGpuNvtxDomains(db, domains)) {
        return false;
    }
    auto stmt = db.CreatPreparedStatement(TRACKS_SQL);
    auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
    if (!rows) {
        return false;
    }
    UnitTrack card;
    card.metaData.cardId = rankId;
    auto &root = Group(card, "processes", "Processes");
    while (rows->Next()) {
        AddTrack(root, *rows, domains);
    }
    if (rows->GetErrorCode() != SQLITE_DONE || root.children.empty()) {
        return false;
    }
    tracks.push_back(std::move(card.children.front()));
    return true;
}

bool QueryNsysGroupSummary(Database &db, const Protocol::UnitThreadTracesSummaryParams &params, uint64_t origin,
    Protocol::UnitThreadTracesSummaryBody &body) {
    if (params.startTime > params.endTime) {
        return false;
    }
    const auto start = AddTimestampOffset(origin, params.startTime);
    if (start > INT64_MAX) {
        return true;
    }
    const auto end = std::min<uint64_t>(AddTimestampOffset(origin, params.endTime), INT64_MAX);
    // The root can stream the time index directly. For other groups, start with the matching tracks
    // so that folding a single thread in a large report only reads slices on its own lanes.
    const std::string select = "SELECT MAX(s.timestamp,?1) AS timestamp,MIN(s.end_time,?2) AS end_time ";
    const std::string window = "s.timestamp<=?2 AND s.end_time>=?1 ORDER BY s.timestamp";
    auto sql = select + "FROM slice s WHERE " + window;
    if (params.processId != "processes") {
        sql = select +
            "FROM nsys_track_meta m CROSS JOIN slice s ON s.track_id=m.track_id WHERE ("
            "?3=printf('process:%llu',m.global_pid) OR "
            "(m.global_tid IS NOT NULL AND (?3=printf('threads:%llu',m.global_pid) OR "
            "?3=printf('thread:%llu',m.global_tid))) OR "
            "(m.device_id IS NOT NULL AND (?3=printf('gpu:%llu:%llu',m.global_pid,m.device_id) OR "
            "?3=printf('context:%llu:%llu:%llu',m.global_pid,m.device_id,m.context_id)))) AND " +
            window;
    }
    auto stmt = db.CreatPreparedStatement(sql);
    if (!stmt) {
        return false;
    }
    stmt->BindParams(start, end);
    if (params.processId != "processes") {
        stmt->BindParams(params.processId);
    }
    auto rows = stmt->ExecuteQuery();
    if (!rows) {
        return false;
    }
    constexpr uint64_t maxIntervals = 30000;
    const auto resolution = std::max<uint64_t>(1, (end - start) / maxIntervals);
    TraceDatabaseHelper::QueryAllSliceInRangeByTrackIdHelper(rows, resolution, origin, body);
    return rows->GetErrorCode() == SQLITE_DONE;
}
} // namespace Dic::Module::Timeline

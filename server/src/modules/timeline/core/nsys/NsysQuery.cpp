/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysQuery.h"
#include <algorithm>
#include <array>
#include <charconv>
#include <optional>
#include <set>
#include "JsonUtil.h"
#include "OperatorDepthCalculator.h"
#include "TimeRangeUtils.h"
#include "TrackInfoManager.h"

namespace Dic::Module::Timeline {
namespace {
constexpr char CATEGORY[] = "async_gpu";
constexpr uint64_t MAX_TIME = INT64_MAX;
constexpr int SCREEN_LIMIT = 2048;
constexpr int BUCKETS = 64;
constexpr std::array COPY_KINDS = {"Unknown", "Host-to-Device", "Device-to-Host", "Host-to-Array", "Array-to-Host",
    "Array-to-Array", "Array-to-Device", "Device-to-Array", "Device-to-Device", "Host-to-Host", "Peer-to-Peer",
    "Unified Host-to-Device", "Unified Device-to-Host", "Unified Device-to-Device"};
constexpr std::array SYNC_TYPES = {"Unknown", "Event sync", "Stream wait sync", "Stream sync", "Context sync"};
constexpr std::array LEGACY_SYNC_TYPES = {"Context sync", "Event sync", "Stream sync"};

template <size_t N>
void AddLabel(document_t &args, const char *key, const char *label, const std::array<const char *, N> &labels) {
    if (args.HasMember(key) && args[key].IsUint() && args[key].GetUint() < N) {
        args.AddMember(
            rapidjson::StringRef(label), rapidjson::StringRef(labels[args[key].GetUint()]), args.GetAllocator());
    }
}

void AddId(document_t &args, const char *key, int64_t stored) {
    // SQLite stores the full bit pattern. Preserve unsigned IDs beyond the JS integer range as strings.
    const auto value = static_cast<uint64_t>(stored);
    if (value >= (1ULL << 53)) {
        JsonUtil::AddMember(args, key, std::to_string(value), args.GetAllocator());
    } else {
        args.AddMember(rapidjson::StringRef(key), value, args.GetAllocator());
    }
}

constexpr char PAIR_SQL[] = "SELECT h.flow_id, a.id, a.timestamp, a.duration, a.depth, x.pid, x.tid,"
                            " b.id, b.timestamp, b.duration, b.depth, y.pid, y.tid FROM flow h"
                            " CROSS JOIN flow d ON d.flow_id=h.flow_id AND d.type='f'"
                            " CROSS JOIN slice a ON a.id=h.slice_id CROSS JOIN thread x ON x.track_id=a.track_id"
                            " CROSS JOIN slice b ON b.id=d.slice_id CROSS JOIN thread y ON y.track_id=b.track_id"
                            " WHERE h.type='s' AND ";

template <typename Params, typename Visitor>
bool ReadPairs(SqlitePreparedStatement &stmt, const Params &params, uint64_t origin, Visitor visit) {
    auto rows = stmt.ExecuteQuery();
    if (!rows) {
        return false;
    }
    const auto endpoint = [&](int col) {
        Protocol::FlowLocation loc;
        loc.id = rows->GetString(col);
        loc.timestamp = rows->GetUint64(col + 1) - origin;
        loc.duration = rows->GetUint64(col + 2);
        loc.depth = rows->GetUint32(col + 3);
        loc.pid = rows->GetString(col + 4);
        loc.tid = rows->GetString(col + 5);
        loc.metaType = "TEXT";
        loc.rankId = params.rankId;
        loc.dbPath = params.dbPath;
        return loc;
    };
    while (rows->Next()) {
        if (rows->GetUint64(2) < origin || rows->GetUint64(8) < origin) {
            continue;
        }
        Protocol::UnitSingleFlow pair;
        pair.cat = CATEGORY;
        pair.id = rows->GetString("flow_id");
        pair.from = endpoint(1);
        pair.to = endpoint(7);
        visit(std::move(pair));
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}

std::string IdList(const std::set<uint64_t> &ids) {
    std::string result;
    for (auto id : ids) {
        if (!result.empty()) {
            result += ',';
        }
        result += std::to_string(id);
    }
    return result;
}

// Read row IDs first. Only dense views need sampling, and even then only the selected
// pairs need slice lookups. Sample across time instead of truncating the right of the screen.
template <typename Fetch> bool SampleWindow(uint64_t lo, uint64_t hi, Fetch fetch, std::set<uint64_t> &ids) {
    if (lo > hi) {
        return true;
    }
    if (!fetch(lo, hi, SCREEN_LIMIT + 1)) {
        return false;
    }
    if (ids.size() <= SCREEN_LIMIT) {
        return true;
    }
    ids.clear();
    const uint64_t step = (hi - lo) / BUCKETS + 1;
    for (auto start = lo; start <= hi; start += step) {
        if (!fetch(start, std::min(start + step - 1, hi), SCREEN_LIMIT / BUCKETS)) {
            return false;
        }
    }
    return true;
}

bool SelectHostRows(
    Database &db, const Protocol::FlowCategoryEventsParams &params, uint64_t origin, std::set<uint64_t> &ids) {
    const auto left = AddTimestampOffset(params.startTime, origin);
    const auto right = std::min(MAX_TIME, AddTimestampOffset(params.endTime, origin));
    if (left > right) {
        return true;
    }
    const auto duration = db.GetValueFromStatusInfoTable("nsys_flow_max_duration");
    uint64_t span = 0;
    const auto end = duration.data() + duration.size();
    const auto parsed = std::from_chars(duration.data(), end, span);
    if (parsed.ec != std::errc{} || parsed.ptr != end || span > MAX_TIME) {
        return false;
    }
    const bool overview = std::any_of(params.metadataList.begin(), params.metadataList.end(),
        [](const auto &lane) { return lane.metaType == NSYS_ALL_STREAMS; });
    std::set<uint64_t> tracks;
    if (!overview) {
        for (const auto &lane : params.metadataList) {
            if (!lane.pid.empty() && !lane.tid.empty()) {
                tracks.insert(TrackInfoManager::Instance().GetTrackId(params.rankId, lane.pid, lane.tid));
            }
        }
    }
    // Endpoints may straddle the viewport. Bound the search by the longest observed delay.
    uint64_t lo = left > span ? std::max(origin, left - span) : origin;
    uint64_t hi = right;
    std::string sql = "SELECT id FROM flow WHERE type='s' AND timestamp BETWEEN ?1 AND ?2"
                      " AND end_time>=?3 ORDER BY timestamp,end_time,id LIMIT ?4";
    std::string overviewLanes;
    const bool locked = overview || !tracks.empty();
    if (locked) {
        lo = std::max(lo, AddTimestampOffset(params.lockStartTime, origin));
        hi = std::min({MAX_TIME, right + span, AddTimestampOffset(params.lockEndTime, origin)});
        // Either endpoint may be locked, independently of which part of the line is visible.
        if (overview) {
            overviewLanes = NsysSelectionJson(params.metadataList);
            sql = NsysOverviewFlowSql();
        } else {
            sql = "SELECT DISTINCT h.id FROM flow e CROSS JOIN flow h ON h.flow_id=e.flow_id AND h.type='s'"
                  " WHERE e.track_id IN (" +
                IdList(tracks) + ") AND e.timestamp BETWEEN ?1 AND ?2 AND h.end_time>=?3 AND h.timestamp<=?5 LIMIT ?4";
        }
    }
    auto stmt = db.CreatPreparedStatement(sql);
    if (!stmt) {
        return false;
    }
    return SampleWindow(
        lo, hi,
        [&](uint64_t start, uint64_t stop, int limit) {
            stmt->Reset();
            stmt->BindParams(start, stop, left, limit);
            if (locked) {
                stmt->BindParams(right);
            }
            if (overview) {
                stmt->BindParams(overviewLanes);
            }
            auto rows = stmt->ExecuteQuery();
            if (!rows) {
                return false;
            }
            while (rows->Next()) {
                ids.insert(rows->GetUint64("id"));
            }
            return rows->GetErrorCode() == SQLITE_DONE;
        },
        ids);
}
// Read only the activity index until the representative slice IDs are known. This keeps
// zooming into a long recording independent of the number of CPU and synchronization events.
bool SelectStreamActivity(Database &db, const Protocol::UnitThreadTracesParams &params, uint64_t start, uint64_t end,
    const std::optional<int64_t> &domain, std::set<uint64_t> &ids) {
    constexpr size_t timeBuckets = 1000;
    constexpr size_t activityKinds = 4;
    struct Representative {
        uint64_t id = 0;
        uint64_t duration = 0;
    };
    std::array<Representative, timeBuckets * activityKinds> representatives{};
    const std::string sql = domain
        ? "SELECT host_slice_id,gpu_end-gpu_start,(MAX(gpu_start,?2)-?2)/?4,0 FROM nsys_gpu_projection"
          " WHERE context_pid=?1 AND domain_id=?5 AND gpu_start BETWEEN ?2-(SELECT max_duration"
          " FROM nsys_gpu_projection_domain WHERE context_pid=?1 AND domain_id=?5) AND ?3 AND gpu_end>=?2"
        : "SELECT s.id,s.duration,(MAX(s.timestamp,?2)-?2)/?4,"
          " CASE s.cat WHEN 'CUDA kernel' THEN 0 WHEN 'CUDA memcpy' THEN 1"
          " WHEN 'CUDA memset' THEN 2 ELSE 3 END FROM thread t"
          " CROSS JOIN slice s ON s.track_id=t.track_id WHERE t.pid=?1 AND s.kind IN (1,2,4,7)"
          " AND s.timestamp BETWEEN COALESCE((SELECT ?2-CAST(value AS INTEGER) FROM status_info"
          " WHERE key='nsys_gpu_max_duration'),0) AND ?3 AND s.timestamp+s.duration>=?2 AND " +
            std::string(NsysStreamActivityPredicate(params.threadId));
    auto stmt = db.CreatPreparedStatement(sql);
    if (!stmt) {
        return false;
    }
    const auto width = (end - start) / timeBuckets + 1;
    stmt->BindParams(params.processId, start, end, width);
    if (domain) {
        stmt->BindParams(*domain);
    }
    auto rows = stmt->ExecuteQuery();
    if (!rows) {
        return false;
    }
    const SqliteResultSet &row = *rows;
    while (rows->Next()) {
        const auto id = row.GetUint64(0);
        const auto duration = row.GetUint64(1);
        if (ids.size() <= SCREEN_LIMIT) {
            ids.insert(id);
        }
        auto &best = representatives[row.GetUint32(2) * activityKinds + row.GetUint32(3)];
        if (!best.id || duration > best.duration || (duration == best.duration && id < best.id)) {
            best = {id, duration};
        }
    }
    if (ids.size() > SCREEN_LIMIT) {
        ids.clear();
        for (const auto &sample : representatives) {
            if (sample.id) {
                ids.insert(sample.id);
            }
        }
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}
} // namespace

bool ParseNsysGpuDomain(const std::string &scope, int64_t &domain) {
    size_t prefixSize = sizeof(NSYS_GPU_NVTX_PREFIX) - 1;
    if (scope.rfind(NSYS_STREAM_NVTX_PREFIX, 0) == 0) {
        prefixSize = sizeof(NSYS_STREAM_NVTX_PREFIX) - 1;
    } else if (scope.rfind(NSYS_GPU_NVTX_PREFIX, 0) != 0) {
        return false;
    }
    uint64_t id = 0;
    const auto end = scope.data() + scope.size();
    const auto parsed = std::from_chars(scope.data() + prefixSize, end, id);
    if (parsed.ec != std::errc{} || parsed.ptr != end) {
        return false;
    }
    domain = static_cast<int64_t>(id);
    return true;
}

const char *NsysStreamActivityPredicate(const std::string &threadId) {
    if (threadId == "all-streams") {
        return "s.cat IN ('CUDA kernel','CUDA memcpy','CUDA memset','CUDA graph')";
    }
    if (threadId == "all-kernels") {
        return "s.cat='CUDA kernel'";
    }
    if (threadId == "all-memory") {
        return "s.cat IN ('CUDA memcpy','CUDA memset')";
    }
    if (threadId == "all-graphs") {
        return "s.cat='CUDA graph'";
    }
    return "0";
}

bool QueryNsysStreamActivity(Database &db, const Protocol::UnitThreadTracesParams &params, uint64_t origin,
    Protocol::UnitThreadTracesBody &body) {
    const auto depth = db.GetValueFromStatusInfoTable(NsysOverviewDepthKey(params.processId, params.threadId));
    const auto parsed = std::from_chars(depth.data(), depth.data() + depth.size(), body.maxDepth);
    const bool hasDepth = parsed.ec == std::errc{} && parsed.ptr == depth.data() + depth.size() && body.maxDepth > 0;
    if (!hasDepth) {
        body.maxDepth = 1;
    }
    const auto start = AddTimestampOffset(origin, params.startTime);
    const auto end = std::min(MAX_TIME, AddTimestampOffset(origin, params.endTime));
    if (start > end) {
        return params.startTime <= params.endTime;
    }
    std::optional<int64_t> domain;
    if (params.metaType == NSYS_GPU_NVTX) {
        int64_t id;
        if (!ParseNsysGpuDomain(params.threadId, id)) {
            return false;
        }
        domain = id;
    }
    std::set<uint64_t> ids;
    if (!SelectStreamActivity(db, params, start, end, domain, ids)) {
        return false;
    }
    auto &events = body.data.emplace_back();
    if (ids.empty()) {
        return true;
    }
    const std::string details = domain
        ? "SELECT s.id,s.name,p.gpu_start AS lane_start,p.gpu_end-p.gpu_start,s.depth FROM nsys_gpu_projection p"
          " JOIN slice s ON s.id=p.host_slice_id WHERE p.context_pid=?1 AND p.domain_id=?2 AND p.host_slice_id IN ("
        : "SELECT s.id,s.name,s.timestamp AS lane_start,s.duration,s.depth,t.tid FROM slice s"
          " JOIN thread t ON t.track_id=s.track_id WHERE s.id IN (";
    auto stmt = db.CreatPreparedStatement(details + IdList(ids) + ") ORDER BY lane_start,s.id");
    if (!stmt) {
        return false;
    }
    auto rows = domain ? stmt->ExecuteQuery(params.processId, *domain) : stmt->ExecuteQuery();
    if (!rows) {
        return false;
    }
    LaneDepthAllocator visible;
    while (rows->Next()) {
        const auto timestamp = rows->GetUint64(2);
        if (timestamp < origin) {
            continue;
        }
        auto &event = events.emplace_back();
        event.id = rows->GetString("id");
        event.name = rows->GetString(1);
        event.startTime = timestamp - origin;
        event.duration = rows->GetUint64(3);
        event.endTime = event.startTime + event.duration;
        event.depth = rows->GetUint32(4);
        event.threadId = domain ? params.threadId : rows->GetString(5);
        event.pid = params.processId;
        visible.Place(event.startTime, event.endTime);
    }
    body.currentMaxDepth = visible.Count();
    if (!hasDepth) {
        body.maxDepth = std::max(body.maxDepth, body.currentMaxDepth);
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}

bool ExpandNsysArgs(Database &db, uint64_t trackId, std::string &args) {
    document_t ref;
    if (!ref.Parse(args.c_str()).IsObject() || !ref.HasMember("p") || !ref["p"].IsUint()) {
        return false;
    }
    auto stmt = db.CreatPreparedStatement("SELECT global_pid,global_tid,device_id,context_id,stream_id,track_kind,"
                                          " s.text,d.args,domain_id,domain_name,global_tid IS NOT NULL AS host"
                                          " FROM nsys_track_meta JOIN nsys_details d ON d.id=?"
                                          " LEFT JOIN nsys_strings s ON s.id=d.name_id WHERE track_id=?");
    auto row = stmt ? stmt->ExecuteQuery(ref["p"].GetUint(), trackId) : nullptr;
    document_t doc;
    if (!row || !row->Next() || !doc.Parse(row->GetString(7).c_str()).IsObject()) {
        return false;
    }
    AddId(doc, "globalPid", row->GetInt64("global_pid"));
    if (row->GetInt32("host")) {
        AddId(doc, "globalTid", row->GetInt64(1));
        if (row->GetString(5) == "nvtx") {
            AddId(doc, "domainId", row->GetInt64("domain_id"));
            const auto name = row->GetString("domain_name");
            if (!name.empty()) {
                JsonUtil::AddMember(doc, "domainName", name, doc.GetAllocator());
            }
        }
    } else {
        AddId(doc, "deviceId", row->GetInt64(2));
        AddId(doc, "contextId", row->GetInt64(3));
        AddId(doc, "streamId", row->GetInt64(4));
    }
    if (doc.RemoveMember("dn")) {
        JsonUtil::AddMember(doc, "demangledName", row->GetString(6), doc.GetAllocator());
    }
    if (ref.HasMember("corr") && ref["corr"].IsInt64()) {
        AddId(doc, "correlationId", ref["corr"].GetInt64());
    }
    if (ref.HasMember("eventSyncId") && ref["eventSyncId"].IsInt64()) {
        AddId(doc, "eventSyncId", ref["eventSyncId"].GetInt64());
    }
    AddLabel(doc, "copyKind", "direction", COPY_KINDS);
    AddLabel(doc, "syncType", "syncTypeLabel", SYNC_TYPES);
    AddLabel(doc, "deprecatedSyncType", "deprecatedSyncTypeLabel", LEGACY_SYNC_TYPES);
    args = JsonUtil::JsonDump(doc);
    return true;
}

bool QueryNsysGpuProjectionDetail(
    Database &db, const Protocol::ThreadDetailParams &params, Protocol::UnitThreadDetailBody &body) {
    int64_t domain = 0;
    if (!ParseNsysGpuDomain(params.tid, domain)) {
        return false;
    }
    auto stmt =
        db.CreatPreparedStatement("SELECT p.gpu_start,p.gpu_end,s.name,s.timestamp,s.end_time,s.track_id,s.args,"
                                  " (m.global_pid >> 24) & 16777215 AS host_pid,m.global_tid & 16777215 AS host_tid"
                                  " FROM nsys_gpu_projection p JOIN slice s ON s.id=p.host_slice_id"
                                  " JOIN nsys_track_meta m ON m.track_id=s.track_id"
                                  " WHERE p.context_pid=? AND p.host_slice_id=? AND p.domain_id=?");
    auto row = stmt ? stmt->ExecuteQuery(params.pid, params.id, domain) : nullptr;
    if (!row || !row->Next()) {
        body.emptyFlag = true;
        return row && row->GetErrorCode() == SQLITE_DONE;
    }
    auto &detail = body.data;
    detail.title = row->GetString("name");
    detail.cat = "NVTX";
    detail.rawTimestamp = row->GetUint64("gpu_start");
    detail.rawEndstamp = row->GetUint64("gpu_end");
    detail.duration = detail.rawEndstamp - detail.rawTimestamp;
    detail.args = row->GetString("args");
    ExpandNsysArgs(db, row->GetUint64("track_id"), detail.args);
    document_t args;
    if (!args.Parse(detail.args.c_str()).IsObject()) {
        args.SetObject();
    }
    AddId(args, "hostStartNs", row->GetInt64("timestamp"));
    AddId(args, "hostEndNs", row->GetInt64("end_time"));
    AddId(args, "hostPid", row->GetInt64("host_pid"));
    AddId(args, "hostTid", row->GetInt64("host_tid"));
    detail.args = JsonUtil::JsonDump(args);
    return true;
}

bool QueryNsysCategoryFlows(Database &db, const Protocol::FlowCategoryEventsParams &params, uint64_t origin,
    std::vector<std::unique_ptr<Protocol::UnitSingleFlow>> &flows) {
    if (params.category != CATEGORY) {
        return true;
    }
    std::set<uint64_t> ids;
    if (!SelectHostRows(db, params, origin, ids)) {
        return false;
    }
    if (ids.empty()) {
        return true;
    }
    auto stmt = db.CreatPreparedStatement(std::string(PAIR_SQL) + "h.id IN (" + IdList(ids) + ")");
    return stmt && ReadPairs(*stmt, params, origin, [&](Protocol::UnitSingleFlow &&pair) {
        flows.push_back(std::make_unique<Protocol::UnitSingleFlow>(std::move(pair)));
    });
}

bool QueryNsysSliceFlows(
    Database &db, const Protocol::UnitFlowsParams &params, uint64_t origin, Protocol::UnitFlowsBody &body) {
    // The slice's primary key also gives the track/time keys used by the lock-window index.
    auto stmt = db.CreatPreparedStatement(std::string(PAIR_SQL) +
        "h.flow_id IN (SELECT e.flow_id FROM slice s CROSS JOIN flow e "
        "ON e.track_id=s.track_id AND e.timestamp=s.timestamp AND e.slice_id=s.id WHERE s.id=?)");
    if (!stmt) {
        return false;
    }
    stmt->BindParams(params.id);
    Protocol::UnitCatFlows group;
    group.cat = CATEGORY;
    if (!ReadPairs(
            *stmt, params, origin, [&](Protocol::UnitSingleFlow &&pair) { group.flows.push_back(std::move(pair)); })) {
        return false;
    }
    if (!group.flows.empty()) {
        body.unitAllFlows.push_back(std::move(group));
    }
    return true;
}
} // namespace Dic::Module::Timeline

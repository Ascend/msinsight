/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysQuery.h"
#include <algorithm>
#include <utility>
#include "DataBaseManager.h"
#include "SliceAnalyzer.h"
#include "TextSqlConstant.h"
#include "TimeRangeUtils.h"
#include "TraceDatabaseHelper.h"
#include "stringbuffer.h"
#include "writer.h"

namespace Dic::Module::Timeline {
using namespace Protocol;

namespace {
using JsonWriter = rapidjson::Writer<rapidjson::StringBuffer>;

void WriteLane(JsonWriter &json, const std::string &pid, const std::string &tid, const std::string &metaType) {
    int64_t domain = 0;
    const bool projected = metaType == NSYS_GPU_NVTX && ParseNsysGpuDomain(tid, domain);
    json.StartArray();
    json.String(pid.c_str());
    json.String(tid.c_str());
    json.String(metaType.c_str());
    if (projected) {
        json.Int64(domain);
    } else {
        json.Null();
    }
}
} // namespace

std::string NsysSelectionJson(const std::vector<Metadata> &selection) {
    rapidjson::StringBuffer buffer;
    JsonWriter json(buffer);
    json.StartArray();
    for (const auto &lane : selection) {
        WriteLane(json, lane.pid, lane.tid, lane.metaType);
        json.EndArray();
    }
    json.EndArray();
    return buffer.GetString();
}

namespace {
// Resolve overlapping physical and overview lanes to one set of permitted activities per track.
std::string SelectedTracksSql(const char *selectionParam, std::string &activities, bool lockedSearch = false) {
    const std::pair<const char *, const char *> scopes[] = {
        {"all-streams", "overview"}, {"all-kernels", "kernels"}, {"all-memory", "memory"}, {"all-graphs", "graphs"}};
    std::string tracks = "SELECT t.track_id,t.pid,t.tid,MAX(l.meta!='NSYS_ALL_STREAMS') AS physical";
    activities = "physical";
    for (const auto &[scope, column] : scopes) {
        tracks += ",MAX(l.meta='NSYS_ALL_STREAMS' AND l.tid='" + std::string(scope) + "') AS " + column;
        activities += " OR (" + std::string(column) + " AND " + NsysStreamActivityPredicate(scope) + ")";
    }
    // Search carries a separate absolute time window for each lane (including independently shifted cards).
    const std::string bounds = lockedSearch ? ",json_extract(value,'$[4]') AS lo,json_extract(value,'$[5]') AS hi" : "";
    const std::string rangeColumns = lockedSearch ? ",l.lo,l.hi" : "";
    return std::string("WITH lanes AS (SELECT DISTINCT json_extract(value,'$[0]') AS pid,") +
        "json_extract(value,'$[1]') AS tid,json_extract(value,'$[2]') AS meta,"
        "json_extract(value,'$[3]') AS domain" +
        bounds + " FROM json_each(" + selectionParam + ")), tracks AS (" + tracks + rangeColumns +
        " FROM lanes l JOIN thread t ON t.pid=l.pid AND (l.tid=t.tid OR l.meta='NSYS_ALL_STREAMS')"
        " WHERE l.meta!='NSYS_GPU_NVTX' GROUP BY t.track_id" +
        rangeColumns + ")";
}

std::string SelectionSql(bool hasProjection, const std::vector<TrackQuery> &searchRanges = {}) {
    const bool lockedSearch = !searchRanges.empty();
    // Tracks are already unique within one window. Deduplicate slices only when a track may match several windows.
    const bool multipleWindows = std::any_of(searchRanges.begin(), searchRanges.end(), [&](const auto &range) {
        return range.startTime != searchRanges.front().startTime || range.endTime != searchRanges.front().endTime;
    });
    std::string activities;
    auto sql = SelectedTracksSql("?1", activities, lockedSearch);
    const std::string select = multipleWindows ? "SELECT DISTINCT " : "SELECT ";
    sql += ", selected AS (" + select +
        "s.id,s.name,s.timestamp,s.duration,s.depth,t.pid,t.tid,'TEXT' AS meta,s.track_id FROM tracks t"
        " CROSS JOIN slice s ON s.track_id=t.track_id WHERE ";
    sql += lockedSearch
        ? "s.timestamp BETWEEN t.lo AND t.hi AND s.end_time<=t.hi"
        : "s.timestamp BETWEEN CASE WHEN t.physical THEN 0 ELSE"
          " COALESCE((SELECT ?2-CAST(value AS INTEGER) FROM status_info WHERE key='nsys_gpu_max_duration'),0) END"
          " AND ?3 AND s.end_time>=?2";
    sql += " AND (" + activities + ")";
    if (hasProjection) {
        // A single stream and its overview share one projection. Keep the selected lane's ID
        // for jumps, preferring the visible stream row when both aliases were selected.
        const std::string bounds = lockedSearch ? ",lo,hi" : "";
        sql += " UNION ALL " + select +
            "s.id,s.name,p.gpu_start,p.gpu_end-p.gpu_start,s.depth,l.pid,l.tid,l.meta,s.track_id"
            " FROM (SELECT DISTINCT pid,MAX(tid) OVER (PARTITION BY pid,domain) AS tid,meta,domain" +
            bounds +
            " FROM lanes WHERE meta='NSYS_GPU_NVTX') l"
            " JOIN nsys_gpu_projection p ON p.context_pid=l.pid AND p.domain_id=l.domain"
            " JOIN slice s ON s.id=p.host_slice_id WHERE ";
        sql += lockedSearch ? "p.gpu_start BETWEEN l.lo AND l.hi AND p.gpu_end<=l.hi"
                            : "p.gpu_start BETWEEN COALESCE((SELECT ?2-max_duration FROM nsys_gpu_projection_domain d"
                              " WHERE d.context_pid=l.pid AND d.domain_id=l.domain),0) AND ?3 AND p.gpu_end>=?2";
    }
    return sql + ") ";
}

template <typename Lane> bool HasProjection(const std::vector<Lane> &lanes) {
    return std::any_of(lanes.begin(), lanes.end(), [](const auto &lane) { return lane.metaType == NSYS_GPU_NVTX; });
}

std::string SearchLanesJson(const std::vector<TrackQuery> &tracks) {
    rapidjson::StringBuffer buffer;
    JsonWriter json(buffer);
    json.StartArray();
    for (const auto &track : tracks) {
        WriteLane(json, track.processId, track.threadId, track.metaType);
        json.Uint64(track.startTime);
        json.Uint64(track.endTime);
        json.EndArray();
    }
    json.EndArray();
    return buffer.GetString();
}

template <typename Params>
std::string SearchSql(const std::vector<TrackQuery> &tracks, const Params &params, const std::string &nameFilter = "") {
    return SelectionSql(HasProjection(tracks), tracks) + ", matches AS (SELECT * FROM selected WHERE " +
        TextSqlConstant::GetSearchNameSqlSuffix(params.isMatchExact, params.isMatchCase) +
        (nameFilter.empty() ? "" : " AND lower(name) LIKE lower('%'||?||'%')") + ") ";
}

bool CountMatches(Database &db, const std::string &sql, const std::string &lanes, const std::string &name,
    const std::string &nameFilter, uint64_t &total) {
    auto stmt = db.CreatPreparedStatement(sql + "SELECT COUNT(*) AS total FROM matches");
    if (!stmt) {
        return false;
    }
    stmt->BindParams(lanes, name);
    if (!nameFilter.empty()) {
        stmt->BindParams(nameFilter);
    }
    auto rows = stmt->ExecuteQuery();
    if (!rows || !rows->Next()) {
        return false;
    }
    total = rows->GetUint64("total");
    return true;
}

SearchAllSlices ReadSearchSlice(SqliteResultSet &rows, uint64_t origin) {
    SearchAllSlices slice;
    slice.id = rows.GetString("id");
    slice.name = rows.GetString("name");
    slice.pid = rows.GetString("pid");
    slice.tid = rows.GetString("tid");
    slice.metaType = rows.GetString("meta");
    slice.timestamp = rows.GetUint64("timestamp") - origin;
    slice.duration = rows.GetUint64("duration");
    slice.depth = rows.GetUint32("depth");
    return slice;
}
} // namespace

bool HasNsysSearchSelection(const std::string &rankId, const std::vector<TrackQuery> &tracks) {
    return std::any_of(
               tracks.begin(), tracks.end(), [](const auto &track) { return IsNsysVirtualLane(track.metaType); }) &&
        DataBaseManager::Instance().IsNsysReport(rankId);
}

uint32_t CountNsysSearchSlices(Database &db, const SearchCountParams &params, const std::vector<TrackQuery> &tracks) {
    uint64_t count = 0;
    CountMatches(db, SearchSql(tracks, params, params.nameFilter), SearchLanesJson(tracks), params.searchContent,
        params.nameFilter, count);
    return static_cast<uint32_t>(std::min<uint64_t>(count, UINT32_MAX));
}

bool FindNsysSearchSlice(Database &db, const SearchSliceParams &params, const std::vector<TrackQuery> &tracks,
    int index, uint64_t origin, SearchSliceBody &body) {
    auto stmt = db.CreatPreparedStatement(
        SearchSql(tracks, params) + "SELECT * FROM matches ORDER BY timestamp,track_id,id,pid,tid LIMIT 1 OFFSET ?");
    auto rows = stmt ? stmt->ExecuteQuery(SearchLanesJson(tracks), params.searchContent, index) : nullptr;
    if (!rows || !rows->Next()) {
        return false;
    }
    const auto slice = ReadSearchSlice(*rows, origin);
    body.id = slice.id;
    body.pid = slice.pid;
    body.tid = slice.tid;
    body.metaType = slice.metaType;
    body.startTime = slice.timestamp;
    body.duration = slice.duration;
    body.depth = slice.depth;
    return true;
}

bool ListNsysSearchSlices(Database &db, const SearchAllSliceParams &params, const std::vector<TrackQuery> &tracks,
    uint64_t origin, SearchAllSlicesBody &body) {
    const auto sql = SearchSql(tracks, params, params.nameFilter);
    const auto lanes = SearchLanesJson(tracks);
    body.currentPage = params.current;
    body.pageSize = params.pageSize;
    if (!CountMatches(db, sql, lanes, params.searchContent, params.nameFilter, body.count)) {
        return false;
    }
    const auto offset = (params.current - 1) * params.pageSize;
    if (offset >= body.count) {
        return true;
    }
    const std::string order = params.orderBy == "duration" || params.orderBy == "name" ? params.orderBy : "timestamp";
    auto stmt = db.CreatPreparedStatement(sql + "SELECT * FROM matches ORDER BY " + order +
        (params.order == "descend" ? " DESC" : " ASC") + ",track_id,id,pid,tid LIMIT ? OFFSET ?");
    if (!stmt) {
        return false;
    }
    stmt->BindParams(lanes, params.searchContent);
    if (!params.nameFilter.empty()) {
        stmt->BindParams(params.nameFilter);
    }
    auto rows = stmt->ExecuteQuery(params.pageSize, offset);
    if (!rows) {
        return false;
    }
    while (rows->Next()) {
        auto &slice = body.searchAllSlices.emplace_back(ReadSearchSlice(*rows, origin));
        slice.rankId = slice.deviceId = params.rankId;
        slice.fileId = params.fileId;
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}

std::string NsysOverviewFlowSql() {
    std::string activities;
    auto sql = SelectedTracksSql("?6", activities);
    return sql +
        " SELECT DISTINCT h.id FROM tracks t CROSS JOIN flow e ON e.track_id=t.track_id"
        " CROSS JOIN slice s ON s.id=e.slice_id CROSS JOIN flow h ON h.flow_id=e.flow_id AND h.type='s'"
        " WHERE e.timestamp BETWEEN ?1 AND ?2 AND h.end_time>=?3 AND h.timestamp<=?5 AND (" +
        activities + ") LIMIT ?4";
}

bool HasNsysSelection(const std::vector<Protocol::Metadata> &selection) {
    return std::any_of(
        selection.begin(), selection.end(), [](const auto &lane) { return IsNsysVirtualLane(lane.metaType); });
}

bool QueryNsysSelectedThreads(
    Database &db, const Protocol::UnitThreadsParams &params, uint64_t origin, Protocol::UnitThreadsBody &body) {
    const auto start = AddTimestampOffset(origin, params.startTime);
    const auto end = std::min<uint64_t>(INT64_MAX, AddTimestampOffset(origin, params.endTime));
    if (start > end) {
        body.emptyFlag = true;
        return params.startTime <= params.endTime;
    }
    auto stmt = db.CreatPreparedStatement(SelectionSql(HasProjection(params.metadataList)) +
        "SELECT id,name,timestamp,duration,depth,pid,tid,meta,track_id FROM selected"
        " ORDER BY pid,tid,track_id,depth,timestamp,id");
    auto rows = stmt ? stmt->ExecuteQuery(NsysSelectionJson(params.metadataList), start, end) : nullptr;
    if (!rows) {
        return false;
    }
    std::vector<Protocol::SimpleSlice> lane;
    std::map<std::string, uint64_t> selfTime;
    const auto reduce = [&] {
        if (!lane.empty()) {
            if (lane.front().metaType == NSYS_GPU_NVTX) {
                // GPU projections can overlap independently of their original CPU nesting.
                for (const auto &range : lane) {
                    selfTime[range.name] += range.duration;
                }
            } else {
                SliceAnalyzer::CalculateSelfTime(lane, selfTime);
            }
            TraceDatabaseHelper::ReduceThread(lane, selfTime, body);
            lane.clear();
        }
    };
    uint64_t previousTrack = 0;
    while (rows->Next()) {
        const auto pid = rows->GetString(5);
        const auto tid = rows->GetString(6);
        const auto track = rows->GetUint64(8);
        if (!lane.empty() && (lane.back().pid != pid || lane.back().tid != tid || previousTrack != track)) {
            reduce();
        }
        auto &slice = lane.emplace_back();
        slice.id = rows->GetUint64("id");
        slice.name = rows->GetString(1);
        slice.timestamp = rows->GetUint64(2);
        slice.duration = rows->GetUint64(3);
        slice.endTime = slice.timestamp + slice.duration;
        slice.depth = rows->GetUint32(4);
        slice.pid = pid;
        slice.tid = tid;
        slice.metaType = rows->GetString(7);
        previousTrack = track;
    }
    reduce();
    for (auto &group : body.data) {
        group.selfTime = selfTime.at(group.title);
    }
    body.emptyFlag = body.data.empty();
    return rows->GetErrorCode() == SQLITE_DONE;
}

bool QueryNsysSelectedOperators(Database &db, const Protocol::UnitThreadsOperatorsParams &params, uint64_t origin,
    Protocol::UnitThreadsOperatorsBody &body) {
    if (!params.current || !params.pageSize || params.pageSize > INT64_MAX ||
        (params.current - 1) > INT64_MAX / params.pageSize) {
        return false;
    }
    const auto start = AddTimestampOffset(origin, params.startTime);
    const auto end = std::min<uint64_t>(INT64_MAX, AddTimestampOffset(origin, params.endTime));
    body.currentPage = params.current;
    body.pageSize = params.pageSize;
    if (start > end) {
        return params.startTime <= params.endTime;
    }
    const auto selection = NsysSelectionJson(params.selectionMetadataList);
    const auto sql = SelectionSql(HasProjection(params.selectionMetadataList));
    auto count = db.CreatPreparedStatement(sql + "SELECT COUNT(*) AS total FROM selected WHERE name=?4");
    auto total = count ? count->ExecuteQuery(selection, start, end, params.name) : nullptr;
    if (!total || !total->Next()) {
        return false;
    }
    body.count = total->GetUint64("total");
    const auto offset = (params.current - 1) * params.pageSize;
    if (offset >= body.count) {
        return true;
    }
    const std::string order = params.orderBy == "duration" ? "duration" : "timestamp";
    auto stmt = db.CreatPreparedStatement(sql +
        "SELECT timestamp,duration,id,depth,tid,pid FROM selected WHERE name=?4"
        " ORDER BY " +
        order + (params.order == "descend" ? " DESC" : " ASC") + ",pid,tid,id LIMIT ?5 OFFSET ?6");
    auto rows = stmt ? stmt->ExecuteQuery(selection, start, end, params.name, params.pageSize, offset) : nullptr;
    if (!rows) {
        return false;
    }
    while (rows->Next()) {
        auto &item = body.sameOperatorsDetails.emplace_back();
        const auto startTime = rows->GetUint64("timestamp");
        item.timestamp = startTime < origin ? 0 : startTime - origin;
        item.duration = rows->GetUint64(1);
        item.id = rows->GetString(2);
        item.depth = rows->GetUint32(3);
        item.tid = rows->GetString(4);
        item.pid = rows->GetString(5);
    }
    return rows->GetErrorCode() == SQLITE_DONE;
}
} // namespace Dic::Module::Timeline

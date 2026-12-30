/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysTraceDbWriter.h"

#include <array>
#include <cmath>
#include <map>
#include <optional>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include "NsysFlowMatcher.h"
#include "NsysGpuProjection.h"
#include "NsysQuery.h"
#include "NsysReportReader.h"
#include "NsysWire.h"
#include "OperatorDepthCalculator.h"
#include "ServerLog.h"
#include "TextTraceDatabase.h"
#include "stringbuffer.h"
#include "writer.h"

namespace Dic::Module::Timeline {
namespace {
using NsysWire::Cancel;
using NsysWire::CheckCancelled;
using Progress = std::function<void(unsigned int)>;
using Writer = rapidjson::Writer<rapidjson::StringBuffer>;
constexpr uint64_t LOCAL_ID_MASK = 0xffffff;
constexpr uint64_t JS_SAFE_INTEGER = (1ULL << 53) - 1;
constexpr const char *CATEGORIES[] = {"CUDA API", "CUDA kernel", "CUDA memcpy", "CUDA synchronization", "CUDA memset",
    "OS runtime libraries", "NVTX", "CUDA graph", "Profiler overhead"};
constexpr const char *EXTRA_TABLES =
    "CREATE TABLE nsys_strings (id INTEGER PRIMARY KEY, text TEXT NOT NULL);"
    "CREATE TABLE nsys_track_meta (track_id INTEGER PRIMARY KEY, global_pid INTEGER NOT NULL, global_tid INTEGER,"
    " device_id INTEGER, context_id INTEGER, stream_id INTEGER, track_kind TEXT NOT NULL,"
    " process_name TEXT, thread_name TEXT, domain_id INTEGER, domain_name TEXT, is_profiler_thread INTEGER);"
    "CREATE TABLE nsys_details (id INTEGER PRIMARY KEY, args TEXT NOT NULL, name_id INTEGER);"
    // Only replace the two empty tables just created in our private transaction.
    // Generated columns retain the regular Text query schema without duplicating per-row strings and times.
    "DROP TABLE flow;"
    "CREATE TABLE flow (id INTEGER PRIMARY KEY, flow_id INTEGER, name TEXT AS ('CUDA launch'),"
    " cat TEXT AS ('async_gpu'), track_id INTEGER, timestamp INTEGER, type TEXT, slice_id INTEGER, end_time INTEGER);"
    "DROP TABLE slice;"
    "CREATE TABLE slice (id INTEGER PRIMARY KEY, timestamp INTEGER, duration INTEGER,"
    " name TEXT AS (coalesce(short_name,cat)), depth INTEGER DEFAULT 0, track_id INTEGER,"
    " cat TEXT AS (CASE kind WHEN 0 THEN 'CUDA API' WHEN 1 THEN 'CUDA kernel' WHEN 2 THEN 'CUDA memcpy'"
    " WHEN 3 THEN 'CUDA synchronization' WHEN 4 THEN 'CUDA memset' WHEN 5 THEN 'OS runtime libraries'"
    " WHEN 6 THEN 'NVTX' WHEN 7 THEN 'CUDA graph' WHEN 8 THEN 'Profiler overhead' END),"
    " args TEXT AS (json_object('p',detail_id,'corr',correlation_id,'eventSyncId',event_sync_id)),"
    " cname TEXT, end_time INTEGER AS (timestamp+duration), flag_id TEXT, group_id TEXT,"
    " short_name TEXT, kind INTEGER, detail_id INTEGER, correlation_id INTEGER, event_sync_id INTEGER);";
constexpr const char *NSYS_INDEXES =
    "CREATE INDEX nsys_gpu_window ON slice(track_id,cat,timestamp,duration) WHERE kind IN (1,2,4,7);"
    "CREATE INDEX nsys_flow_track_time ON flow(track_id,timestamp,slice_id,flow_id);"
    "CREATE INDEX nsys_flow_id ON flow(flow_id);"
    // Only the host endpoint carries the complete interval.
    "CREATE INDEX nsys_flow_cat_time ON flow(timestamp,end_time) WHERE type='s';";

void CheckSql(bool ok, sqlite3 *db) {
    if (!ok) {
        if (sqlite3_errcode(db) == SQLITE_FULL) {
            throw std::runtime_error("Disk full while writing the Nsight timeline");
        }
        throw std::runtime_error(std::string("Failed to write Nsight timeline: ") + sqlite3_errmsg(db));
    }
}

// A partial final batch leaves unused parameters NULL. The first column of every real row is non-null.
class Batch {
  public:
    Batch(sqlite3 *db, const char *table, const char *columns, const char *row) : statement(db) {
        std::string sql = "WITH batch AS (VALUES ";
        for (size_t i = 0; i < BATCH_SIZE; ++i) {
            if (i != 0) {
                sql += ',';
            }
            sql += row;
        }
        sql +=
            ") INSERT INTO " + std::string(table) + "(" + columns + ") SELECT * FROM batch WHERE column1 IS NOT NULL";
        CheckSql(statement.Prepare(sql), db);
    }

    template <class... Args> void Add(const Args &...args) {
        // Check each binding before the next one can overwrite its error code.
        if (!((Bind(args) == SQLITE_OK) && ...)) {
            CheckSql(false, sqlite3_db_handle(statement.stmt));
        }
        if (++size == BATCH_SIZE) {
            Flush();
        }
    }

    void Flush() {
        if (size != 0) {
            sqlite3 *db = sqlite3_db_handle(statement.stmt);
            CheckSql(statement.Execute(), db);
            NsysWire::Check(static_cast<size_t>(sqlite3_changes(db)) == size, "Incomplete Nsight database batch");
            statement.Reset();
            sqlite3_clear_bindings(statement.stmt);
            size = 0;
        }
    }

  private:
    static constexpr size_t BATCH_SIZE = 64;
    SqlitePreparedStatement statement;
    size_t size = 0;

    int Bind(int64_t value) { return sqlite3_bind_int64(statement.stmt, statement.bindIndex++, value); }

    int Bind(std::optional<int64_t> value) {
        return value ? Bind(*value) : sqlite3_bind_null(statement.stmt, statement.bindIndex++);
    }

    int Bind(std::string_view text) {
        return sqlite3_bind_text(
            statement.stmt, statement.bindIndex++, text.data(), static_cast<int>(text.size()), SQLITE_TRANSIENT);
    }
};

void Value(Writer &writer, uint64_t value) {
    if (value <= JS_SAFE_INTEGER) {
        writer.Uint64(value);
    } else {
        writer.String(std::to_string(value).c_str());
    }
}

void Arguments(Writer &writer, const NsysEvent &e, uint64_t fullNameId) {
    writer.StartObject();
    auto number = [&](const char *key, uint64_t value) {
        writer.Key(key);
        Value(writer, value);
    };
    auto optional = [&](unsigned bit, const char *key, uint64_t value) {
        if ((e.detailFields >> bit) & 1) {
            number(key, value);
        }
    };
    auto dimensions = [&](unsigned bit, const char *key, uint64_t x, uint64_t y, uint64_t z) {
        if (((e.detailFields >> bit) & 7) == 7) {
            writer.Key(key);
            writer.StartArray();
            Value(writer, x);
            Value(writer, y);
            Value(writer, z);
            writer.EndArray();
        }
    };
    switch (e.kind) {
    case NsysEventKind::CudaApi:
    case NsysEventKind::OsRuntime:
        number("eventClass", e.eventClass);
        if (e.hasReturnValue) {
            number("returnValue", e.returnValue);
        }
        break;
    case NsysEventKind::Nvtx:
        number("eventType", e.eventType);
        if (e.endGlobalTid != 0) {
            number("endGlobalTid", e.endGlobalTid);
        }
        break;
    case NsysEventKind::Kernel:
        if (fullNameId != 0) {
            number("dn", fullNameId);
        }
        dimensions(10, "grid", e.gridX, e.gridY, e.gridZ);
        dimensions(13, "block", e.blockX, e.blockY, e.blockZ);
        optional(21, "registersPerThread", e.registersPerThread);
        optional(16, "staticSharedMemory", e.staticSharedMemory);
        optional(17, "dynamicSharedMemory", e.dynamicSharedMemory);
        break;
    case NsysEventKind::Memcpy:
        optional(1, "bytes", e.bytes);
        optional(2, "copyKind", e.copyKind);
        optional(4, "srcKind", e.srcKind);
        optional(5, "dstKind", e.dstKind);
        optional(16, "copyCount", e.copyCount);
        break;
    case NsysEventKind::Memset:
        optional(1, "bytes", e.bytes);
        optional(2, "value", e.value);
        optional(4, "memKind", e.memKind);
        break;
    case NsysEventKind::Synchronization:
        optional(4, "syncType", e.syncType);
        optional(2, "deprecatedSyncType", e.deprecatedSyncType);
        optional(1, "eventId", e.eventId);
        break;
    case NsysEventKind::Graph:
        optional(1, "graphId", e.graphId);
        optional(2, "graphExecId", e.graphExecId);
        break;
    case NsysEventKind::ProfilerOverhead:
        number("overheadType", e.overheadType);
        break;
    }
    writer.EndObject();
}

bool ValidName(std::string_view text) {
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer, rapidjson::UTF8<>, rapidjson::UTF8<>, rapidjson::CrtAllocator,
        rapidjson::kWriteValidateEncodingFlag>
        writer(buffer);
    return text.size() <= (1U << 20) && writer.String(text.data(), static_cast<rapidjson::SizeType>(text.size()));
}

void ValidateName(std::string_view text) {
    NsysWire::Check(ValidName(text), "Invalid UTF-8 or oversized name in Nsight Systems report");
}

template <typename Key> std::string_view TrackName(const std::map<Key, std::string> &names, const Key &owner) {
    auto it = names.find(owner);
    return it != names.end() && ValidName(it->second) ? std::string_view(it->second) : std::string_view{};
}

class Names {
  public:
    uint64_t Intern(const NsysEvent &event) {
        const bool inlineName = event.kind == NsysEventKind::Nvtx && event.nameId == UINT64_MAX;
        if (inlineName || (event.nameId != UINT64_MAX && shortIds.insert(event.nameId).second)) {
            ValidateName(event.name);
        }
        if (event.demangledName.empty()) {
            return 0;
        }
        auto [entry, inserted] = fullIds.try_emplace(event.demangledNameId, 0);
        if (inserted) {
            ValidateName(event.demangledName);
            entry->second = names.try_emplace(std::string(event.demangledName), names.size() + 1).first->second;
        }
        return entry->second;
    }

    void Write(sqlite3 *db) const {
        Batch strings(db, "nsys_strings", "id,text", "(?,?)");
        for (const auto &[name, id] : names) {
            strings.Add(id, name);
        }
        strings.Flush();
    }

  private:
    std::unordered_set<uint64_t> shortIds;
    std::unordered_map<uint64_t, uint64_t> fullIds;
    std::unordered_map<std::string, uint64_t> names;
};

class Tracks {
    // Nsight assigns priority 10 to its own thread names, including the CUPTI worker.
    static constexpr uint64_t PROFILER_NAME_PRIORITY = 10;
    enum class Kind { OsRuntime, Nvtx, ProfilerOverhead, CudaApi, Stream, Sync };
    static constexpr std::array TRACK_KINDS = {
        "os_runtime", "nvtx", "profiler_overhead", "cuda_api", "gpu_stream", "gpu_sync"};
    using Group = std::tuple<bool, uint64_t, uint64_t, uint64_t, uint64_t>;
    using Lane = std::tuple<Group, Kind, uint64_t, uint64_t>;
    std::map<Lane, uint32_t> lanes;

    static int64_t RelevanceIndex(double cpuShare, uint64_t events, uint64_t totalEvents) {
        const double eventShare = totalEvents == 0 ? 0.0 : static_cast<double>(events) / totalEvents;
        // Nsight orders by the sum of both shares, with 0.001 percentage-point precision.
        return std::lround((2.0 - cpuShare - eventShare) * 100000);
    }

    static Kind TrackKind(const NsysEvent &event) {
        switch (event.kind) {
        case NsysEventKind::OsRuntime:
            return Kind::OsRuntime;
        case NsysEventKind::Nvtx:
            return Kind::Nvtx;
        case NsysEventKind::CudaApi:
            return Kind::CudaApi;
        case NsysEventKind::ProfilerOverhead:
            return Kind::ProfilerOverhead;
        case NsysEventKind::Synchronization:
            // Keep synchronization searchable without turning a wait-only stream into a work lane.
            return Kind::Sync;
        default:
            return Kind::Stream;
        }
    }

  public:
    uint32_t Get(const NsysEvent &event) {
        const auto kind = TrackKind(event);
        const bool gpu = kind == Kind::Stream || kind == Kind::Sync;
        Group group{gpu, event.deviceId, event.contextId, (event.globalPid >> 24) & LOCAL_ID_MASK, event.globalPid};
        Lane lane{group, kind, gpu ? event.streamId : event.globalTid, event.domainId};
        return lanes.try_emplace(lane, static_cast<uint32_t>(lanes.size() + 1)).first->second;
    }

    void Write(sqlite3 *db, const NsysTrackNames &names) const {
        Batch processes(db, "process", "pid,process_name,label,process_sort_index", "(?,?,?,?)");
        Batch threads(db, "thread", "track_id,tid,pid,thread_name,thread_sort_index", "(?,?,?,?,?)");
        Batch metadata(db, "nsys_track_meta",
            "track_id,global_pid,global_tid,device_id,context_id,stream_id,track_kind,process_name,thread_name,"
            "domain_id,domain_name,is_profiler_thread",
            "(?,?,?,?,?,?,?,?,?,?,?,?)");
        std::optional<Group> previous;
        std::string pid;
        uint64_t totalEvents = 0;
        for (const auto &entry : names.traceEvents) {
            totalEvents += entry.second;
        }
        uint32_t threadOrder = 0;
        uint64_t processEvents = 0;
        for (const auto &[lane, trackId] : lanes) {
            const auto &[group, kind, thread, domain] = lane;
            const auto &[gpu, device, context, localPid, globalPid] = group;
            const auto domainName =
                kind == Kind::Nvtx ? TrackName(names.domains, std::make_pair(globalPid, domain)) : std::string_view{};
            if (group != previous) {
                previous = group;
                pid = gpu
                    ? "g:" + std::to_string(globalPid) + ":" + std::to_string(device) + ":" + std::to_string(context)
                    : "h:" + std::to_string(globalPid);
                // In the flat process list retain the CUDA-only title when this process only has CUDA API tracks.
                const std::string title = gpu
                    ? "GPU " + std::to_string(device) + " · Context " + std::to_string(context)
                    : (kind == Kind::CudaApi ? "CUDA API" : "Threads");
                const auto cpu = names.cpuUsage.find(globalPid);
                const auto events = names.traceEvents.find(globalPid);
                processEvents = events == names.traceEvents.end() ? 0 : events->second;
                processes.Add(pid, title + " · PID " + std::to_string(localPid), gpu ? "GPU" : "CPU",
                    RelevanceIndex(cpu == names.cpuUsage.end() ? 0 : cpu->second, processEvents, totalEvents));
                threadOrder = 0;
            }
            std::string name = !gpu  ? "Thread " + std::to_string(thread & LOCAL_ID_MASK)
                : kind == Kind::Sync ? "Synchronization"
                                     : "Stream " + std::to_string(thread);
            if (kind == Kind::Sync && thread != UINT32_MAX) {
                name += " (Stream " + std::to_string(thread) + ")";
            } else if (kind == Kind::OsRuntime) {
                name += " · OS runtime libraries";
            } else if (kind == Kind::ProfilerOverhead) {
                name += " · Profiler overhead";
            } else if (kind == Kind::Nvtx) {
                name += " · ";
                name += domainName.empty() ? (domain == 0 ? "NVTX" : "NVTX (Domain " + std::to_string(domain) + ")")
                                           : std::string(domainName);
            }
            const auto activity = gpu ? names.threadActivity.end() : names.threadActivity.find(thread);
            const auto stats = activity == names.threadActivity.end() ? NsysThreadActivity{} : activity->second;
            // All lanes of the same host thread share its rank within the process.
            const auto order = gpu ? ++threadOrder : RelevanceIndex(stats.cpuUsage, stats.traceEvents, processEvents);
            threads.Add(trackId, std::to_string(trackId), pid, name, order);
            // Preserve all bits, including unsigned IDs above INT64_MAX. Read as int64_t and cast back on lookup.
            const std::optional<int64_t> none;
            metadata.Add(trackId, static_cast<int64_t>(globalPid), gpu ? none : static_cast<int64_t>(thread),
                gpu ? static_cast<int64_t>(device) : none, gpu ? static_cast<int64_t>(context) : none,
                gpu ? static_cast<int64_t>(thread) : none, TRACK_KINDS[static_cast<size_t>(kind)],
                TrackName(names.processes, globalPid), gpu ? std::string_view{} : TrackName(names.threads, thread),
                kind == Kind::Nvtx ? static_cast<int64_t>(domain) : none, domainName,
                stats.namePriority == PROFILER_NAME_PRIORITY && stats.traceEvents == 0);
        }
        processes.Flush();
        threads.Flush();
        metadata.Flush();
    }
};

struct Statistics {
    NsysReadStats read;
    NsysFlowCounts flows;
    uint32_t slices = 0;
    uint32_t withoutCorrelation = 0;
    int64_t maxGpuDuration = 0;
    int64_t timestampShift = 0;
    std::array<uint32_t, std::size(CATEGORIES)> categories{};

    void Log() const {
        using Server::ServerLog;
        ServerLog::Info("Nsight ", read.version, " slices=", slices, " skipped=", read.skippedEvents,
            " unresolvedNames=", read.missingNames, " matchedFlows=", flows.matched, " missingHost=", flows.missing,
            " ambiguousHost=", flows.ambiguous, " beforeHost=", flows.beforeHost,
            " missingCorrelation=", withoutCorrelation);
        for (size_t i = 0; i < categories.size(); ++i) {
            ServerLog::Info(CATEGORIES[i], " count=", categories[i]);
        }
        for (const auto &[type, count] : read.skippedTypes) {
            ServerLog::Info("Nsight skipped type=", type, " count=", count);
        }
        for (const auto &[type, count] : read.skippedApiClasses) {
            ServerLog::Info("Nsight skipped type=48 eventClass=", type, " count=", count);
        }
    }
};

void ReadSlices(const std::string &path, sqlite3 *db, NsysFlowMatcher &matcher, Statistics &stats,
    const Cancel &cancelled, const Progress &progress) {
    Batch slices(db, "slice", "id,timestamp,duration,short_name,track_id,kind,detail_id,correlation_id,event_sync_id",
        "(?,?,?,?,?,?,?,?,?)");
    Batch details(db, "nsys_details", "id,args,name_id", "(?,?,?)");
    std::unordered_map<std::string, uint32_t> payloads;
    Tracks tracks;
    Names names;
    rapidjson::StringBuffer args;
    Writer writer(args);
    int64_t earliest = 0;
    int64_t latest = 0;
    auto write = [&](const NsysEvent &e) {
        earliest = std::min(earliest, e.start);
        latest = std::max(latest, e.end);
        // Include zero in the bounds so both the shift and all shifted endpoints fit SQLite INTEGER.
        NsysWire::Check(earliest >= latest - INT64_MAX, "Nsight timeline exceeds the supported time span");
        NsysWire::Check(stats.slices != UINT32_MAX, "Too many Nsight slices");
        const uint32_t sliceId = ++stats.slices;
        const uint32_t track = tracks.Get(e);
        const auto kind = static_cast<size_t>(e.kind);
        ++stats.categories[kind];
        args.Clear();
        writer.Reset(args);
        const auto nameId = names.Intern(e);
        Arguments(writer, e, nameId);
        // Use the first slice ID as the payload ID. A reset bounds memory even for unique launch shapes.
        if (payloads.size() >= 65536) {
            payloads.clear();
        }
        auto [payload, fresh] = payloads.try_emplace(std::string(args.GetString(), args.GetSize()), sliceId);
        if (fresh) {
            details.Add(sliceId, payload->first, nameId);
        }
        const std::optional<int64_t> absent;
        const bool hasSyncId = e.kind == NsysEventKind::Synchronization && (e.detailFields & (1U << 3));
        slices.Add(sliceId, e.start, e.end - e.start, e.name == CATEGORIES[kind] ? std::string_view{} : e.name, track,
            kind, payload->second, e.hasCorrelationId ? static_cast<int64_t>(e.correlationId) : absent,
            hasSyncId ? static_cast<int64_t>(e.eventSyncId) : absent);
        const bool cudaApi = e.kind == NsysEventKind::CudaApi;
        const bool gpuWork = e.kind == NsysEventKind::Kernel || e.kind == NsysEventKind::Memcpy ||
            e.kind == NsysEventKind::Memset || e.kind == NsysEventKind::Graph;
        if (gpuWork) {
            stats.maxGpuDuration = std::max(stats.maxGpuDuration, e.end - e.start);
        }
        if ((cudaApi || gpuWork) && e.hasCorrelationId) {
            matcher.Record(cudaApi, {e.globalPid, e.correlationId, e.start, track, sliceId});
        } else if (gpuWork) {
            ++stats.withoutCorrelation;
        }
    };
    std::string error;
    NsysTrackNames owners;
    if (!NsysReportReader::Read(path, write, cancelled, error, &stats.read, progress, &owners)) {
        throw std::runtime_error(error);
    }
    slices.Flush();
    details.Flush();
    // Timeline queries use nonnegative time. Shift once, before indexing, to preserve cross-zero intervals.
    if (earliest < 0) {
        CheckCancelled(cancelled);
        stats.timestampShift = -earliest;
        SqlitePreparedStatement shift(db);
        CheckSql(shift.Prepare("UPDATE slice SET timestamp = timestamp + ?") &&
                sqlite3_bind_int64(shift.stmt, 1, stats.timestampShift) == SQLITE_OK && shift.Execute(),
            db);
    }
    tracks.Write(db, owners);
    names.Write(db);
}

NsysFlowCounts WriteFlows(
    sqlite3 *db, NsysFlowMatcher &matcher, int64_t shift, const Cancel &cancelled, const Progress &progress) {
    Batch flows(db, "flow", "flow_id,track_id,timestamp,slice_id,end_time,type", "(?,?,?,?,?,?)");
    auto write = [&](const NsysFlowEndpoint &host, const NsysFlowEndpoint &gpu, uint64_t edgeId) {
        flows.Add(edgeId, host.trackId, host.timestamp + shift, host.sliceId, gpu.timestamp + shift, "s");
        flows.Add(edgeId, gpu.trackId, gpu.timestamp + shift, gpu.sliceId, std::optional<int64_t>{}, "f");
    };
    auto counts = matcher.Match(write, cancelled, progress);
    flows.Flush();
    return counts;
}

// Virtual lanes combine multiple physical streams. Measure overlap before viewport sampling
// so fixed heights remain stable even when the busiest part of the report is off screen.
void WriteOverviewDepths(TextTraceDatabase &db, const Cancel &cancel) {
    std::map<std::string, LaneDepthAllocator> lanes;
    const auto scan = [&](const char *sql, bool projection) {
        auto stmt = db.CreatPreparedStatement(sql);
        auto rows = stmt ? stmt->ExecuteQuery() : nullptr;
        NsysWire::Check(rows != nullptr, "Failed to query Nsight overview depths");
        size_t count = 0;
        while (rows->Next()) {
            if (++count % 4096 == 0) {
                CheckCancelled(cancel);
            }
            const auto pid = rows->GetString("pid");
            const auto start = rows->GetUint64(1);
            const auto end = rows->GetUint64(2);
            if (!projection) {
                lanes[NsysOverviewDepthKey(pid, "all-streams")].Place(start, end);
            }
            const auto scope = projection
                ? NSYS_GPU_NVTX_PREFIX + std::to_string(static_cast<uint64_t>(rows->GetInt64(3)))
                : rows->GetString(3);
            lanes[NsysOverviewDepthKey(pid, scope)].Place(start, end);
        }
        NsysWire::Check(rows->GetErrorCode() == SQLITE_DONE, "Failed to read Nsight overview depths");
    };
    scan("SELECT t.pid,s.timestamp,s.end_time,CASE s.kind WHEN 1 THEN 'all-kernels' WHEN 7 THEN 'all-graphs'"
         " ELSE 'all-memory' END FROM slice s JOIN thread t ON t.track_id=s.track_id"
         " WHERE s.kind IN (1,2,4,7) ORDER BY s.timestamp,s.duration",
        false);
    scan("SELECT context_pid AS pid,gpu_start,gpu_end,domain_id FROM nsys_gpu_projection"
         " ORDER BY context_pid,domain_id,gpu_start,gpu_end",
        true);
    for (const auto &[key, lane] : lanes) {
        NsysWire::Check(db.UpdateValueIntoStatusInfoTable(key, std::to_string(lane.Count())),
            "Failed to save Nsight overview depth");
    }
}

} // namespace

bool NsysTraceDbWriter::Write(const std::string &reportPath, TextTraceDatabase &db, const Cancel &cancel,
    std::string &error, const Progress &progress) {
    error.clear();
    auto probe = db.CreatPreparedStatement("SELECT 1");
    if (!probe) {
        error = "Could not open the private Nsight database";
        return false;
    }
    sqlite3 *handle = sqlite3_db_handle(probe->stmt);
    probe.reset();
    try {
        CheckCancelled(cancel);
        // A private, empty database needs no WAL copy of the entire import.
        CheckSql(db.ExecSql("PRAGMA journal_mode=DELETE") && db.StartImmediateTransaction(), handle);
        CheckSql(db.CreateTable() && db.ExecSql(EXTRA_TABLES), handle);
        Statistics stats;
        {
            NsysFlowMatcher matcher;
            ReadSlices(reportPath, handle, matcher, stats, cancel, [&](unsigned int p) {
                if (progress) {
                    progress(p * 70 / 100);
                }
            });
            stats.flows = WriteFlows(handle, matcher, stats.timestampShift, cancel, [&](unsigned int p) {
                if (progress) {
                    progress(70 + p * 15 / 100);
                }
            });
        }
        CheckCancelled(cancel);
        CheckSql(db.CreateIndex() && db.ExecSql(NSYS_INDEXES), handle);
        BuildNsysGpuProjections(db, cancel);
        WriteOverviewDepths(db, cancel);
        CheckSql(db.UpdateValueIntoStatusInfoTable("process_title_verbatim", "1") &&
                db.UpdateValueIntoStatusInfoTable("nsys_timestamp_shift_ns", std::to_string(stats.timestampShift)) &&
                db.UpdateValueIntoStatusInfoTable("nsys_slice_count", std::to_string(stats.slices)) &&
                db.UpdateValueIntoStatusInfoTable("nsys_flow_count", std::to_string(2 * stats.flows.matched)) &&
                db.UpdateValueIntoStatusInfoTable("nsys_flow_max_duration", std::to_string(stats.flows.maxDuration)) &&
                db.UpdateValueIntoStatusInfoTable("nsys_gpu_max_duration", std::to_string(stats.maxGpuDuration)) &&
                db.SetDataBaseVersion(),
            handle);
        if (progress) {
            progress(100);
        }
        CheckCancelled(cancel);
        CheckSql(db.EndTransaction(), handle);
        stats.Log();
    } catch (const std::exception &exception) {
        error = sqlite3_errcode(handle) == SQLITE_INTERRUPT ? "Import cancelled" : exception.what();
    }
    if (!error.empty() && !sqlite3_get_autocommit(handle)) {
        db.RollbackTransaction();
    }
    return error.empty();
}
} // namespace Dic::Module::Timeline

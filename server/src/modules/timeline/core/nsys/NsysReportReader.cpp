/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysReportReader.h"
#include "NsysContainer.h"

#include <algorithm>
#include <array>
#include <unordered_map>
#include <vector>

namespace Dic::Module::Timeline {
using namespace NsysWire;

namespace {
constexpr uint64_t NO_ID = UINT64_MAX;
constexpr uint64_t PROCESS_INFO = 27;
constexpr uint64_t SCHED_EVENT = 41;
constexpr uint64_t HOST_API = 48;
constexpr uint64_t PROFILER_OVERHEAD_CLASS = 3;
constexpr uint64_t NVTX_MARK = 34;
constexpr uint64_t NVTX_PUSH_POP = 59;
constexpr uint64_t NVTX_START_END = 60;
constexpr uint64_t NVTX_DOMAIN_CREATE = 75;
constexpr uint64_t NVTX_CATEGORY_NAME = 76;
constexpr uint64_t KERNEL = 79;
constexpr uint64_t MEMORY = 80;
constexpr uint64_t SYNCHRONIZATION = 106;
constexpr uint64_t GRAPH_TRACE = 130;
constexpr uint64_t DEVICE_MEMCPY = 142;
constexpr uint32_t MEMCPY_DETAIL = 102;
constexpr uint64_t TID_MASK = (1ULL << 24) - 1;
constexpr size_t MAX_TRACKED_TYPES = 512;
constexpr size_t MAX_TRACK_NAMES = 65536;
constexpr size_t SINGLE_PASS_LIMIT = 32 * 1024 * 1024;
constexpr size_t MAX_REFERENCED_NAMES = 4 * 1024 * 1024;
constexpr size_t MAX_RETAINED_NAME_BYTES = 256 * 1024 * 1024;

template <size_t N> struct Values {
    std::array<uint64_t, N> number{};
    uint64_t present = 0;
    uint32_t detailType = 0;
    Bytes detail;

    explicit Values(Bytes input, Bytes *nvtxText = nullptr) {
        while (!input.empty()) {
            const auto field = Next(input);
            if (field.id < N && field.wire == 0) {
                number[field.id] = field.value;
                present |= uint64_t{1} << field.id;
            } else if (nvtxText && field.id == 7 && field.wire == 2) {
                *nvtxText = field.bytes;
            } else if (field.wire == 2 && ((field.id >= 101 && field.id <= 105) || field.id == 107)) {
                detail = field.bytes;
                detailType = field.id;
            }
        }
    }

    bool Has(uint32_t id) const { return (present & (uint64_t{1} << id)) != 0; }
    uint64_t Id(uint32_t id) const { return Has(id) ? number[id] : NO_ID; }
};

bool Kernel(Bytes data, NsysEvent &e) {
    Values<37> fields(data);
    e.detailFields = fields.present;
    e.kind = NsysEventKind::Kernel;
    e.nameId = fields.Id(2);
    e.demangledNameId = fields.Id(1);
    e.gridX = fields.number[10];
    e.gridY = fields.number[11];
    e.gridZ = fields.number[12];
    e.blockX = fields.number[13];
    e.blockY = fields.number[14];
    e.blockZ = fields.number[15];
    e.staticSharedMemory = fields.number[16];
    e.dynamicSharedMemory = fields.number[17];
    e.registersPerThread = fields.number[21];
    return true;
}

bool Memory(uint32_t subtype, Bytes data, NsysEvent &event) {
    Values<18> fields(data);
    event.detailFields = fields.present;
    event.bytes = fields.number[1];
    if (subtype == MEMCPY_DETAIL) {
        event.kind = NsysEventKind::Memcpy;
        event.name = "CUDA memcpy";
        event.copyKind = fields.number[2];
        event.srcKind = fields.number[4];
        event.dstKind = fields.number[5];
        event.copyCount = fields.number[16];
        return true;
    }
    if (subtype == 103) {
        event.kind = NsysEventKind::Memset;
        event.name = "CUDA memset";
        event.value = fields.number[2];
        event.memKind = fields.number[4];
        return true;
    }
    return false;
}

bool Decode(uint64_t type, Bytes payload, NsysEvent &event) {
    Values<14> fields(payload);
    if (type == HOST_API) {
        event.eventClass = fields.Id(6);
        if (event.eventClass == PROFILER_OVERHEAD_CLASS) {
            event.kind = NsysEventKind::ProfilerOverhead;
            if (fields.number[13] == 0 || fields.number[13] == NO_ID) {
                return false;
            }
        } else if (event.eventClass == 27 || event.eventClass == 31 || event.eventClass == 32) {
            event.kind = NsysEventKind::OsRuntime;
        } else if (event.eventClass > 1) {
            return false;
        }
        if (!fields.Has(13)) {
            return false;
        }
    }
    if (!fields.Has(1) || !fields.Has(2)) {
        return false;
    }
    event.start = static_cast<int64_t>(fields.number[1]);
    event.end = static_cast<int64_t>(fields.number[2]);
    if (event.end < event.start) {
        return false;
    }
    event.correlationId = fields.number[3];
    event.hasCorrelationId = fields.Has(3) && (type != HOST_API || event.kind == NsysEventKind::CudaApi);
    if (type == HOST_API) {
        event.nameId = fields.Id(7);
        if (event.kind == NsysEventKind::ProfilerOverhead) {
            // Nsight exports the host record's returnValue32 as PROFILER_OVERHEAD.overheadType.
            event.overheadType = fields.number[8];
        } else {
            event.returnValue = fields.number[8];
            event.hasReturnValue = fields.Has(8);
        }
        event.globalTid = fields.number[13];
        event.globalPid = event.globalTid & ~TID_MASK;
        return true;
    }
    if (!fields.Has(8) || !fields.Has(4) || !fields.Has(5) || !fields.Has(6)) {
        return false;
    }
    event.deviceId = fields.number[4];
    event.contextId = fields.number[5];
    event.streamId = fields.number[6];
    event.globalPid = fields.number[8];
    if (type == KERNEL && fields.detailType == 101) {
        return Kernel(fields.detail, event);
    }
    // CudaDeviceMemcpy shares the copy payload with CudaDeviceMemory, but cannot carry a memset.
    if (type == MEMORY || (type == DEVICE_MEMCPY && fields.detailType == MEMCPY_DETAIL)) {
        return Memory(fields.detailType, fields.detail, event);
    }
    if (type == GRAPH_TRACE && fields.detailType == 107) {
        Values<3> graph(fields.detail);
        event.kind = NsysEventKind::Graph;
        event.name = "CUDA graph";
        event.detailFields = graph.present;
        event.graphId = graph.number[1];
        event.graphExecId = graph.number[2];
        return true;
    }
    if (type == SYNCHRONIZATION && fields.detailType == 105) {
        Values<5> sync(fields.detail);
        event.detailFields = sync.present;
        event.kind = NsysEventKind::Synchronization;
        event.name = "CUDA synchronization";
        event.eventId = sync.number[1];
        event.deprecatedSyncType = sync.number[2];
        event.eventSyncId = sync.number[3];
        event.syncType = sync.number[4];
        return true;
    }
    return false;
}

bool Nvtx(uint64_t type, Bytes payload, NsysEvent &event) {
    Values<14> fields(payload, &event.name);
    if (fields.Id(1) != type || !fields.Has(9)) {
        return false;
    }
    event.kind = NsysEventKind::Nvtx;
    event.eventType = type;
    event.domainId = fields.number[13];
    event.globalTid = fields.number[9];
    event.globalPid = event.globalTid & ~TID_MASK;
    event.nameId = event.name.empty() ? fields.Id(12) : NO_ID;
    if (type == NVTX_CATEGORY_NAME) {
        return true;
    }
    if (type == NVTX_DOMAIN_CREATE) {
        // Domain creation can predate capture and may follow the first use in file order.
        return fields.Has(13);
    }
    if (!fields.Has(2) || (type != NVTX_MARK && !fields.Has(10))) {
        return false;
    }
    event.start = static_cast<int64_t>(fields.number[2]);
    event.end = type == NVTX_MARK ? event.start : static_cast<int64_t>(fields.number[10]);
    event.endGlobalTid = fields.number[11];
    return event.start <= event.end;
}

bool Envelope(Bytes row, uint64_t &type, NsysEvent &event) {
    Bytes gpu;
    Bytes host;
    Bytes nvtx;
    while (!row.empty()) {
        auto field = Next(row);
        if (field.id == 1 && field.wire == 0) {
            type = field.value;
        } else if (field.id == 102 && field.wire == 2) {
            nvtx = field.bytes;
        } else if (field.id == 107 && field.wire == 2) {
            gpu = field.bytes;
        } else if (field.id == 108 && field.wire == 2) {
            host = field.bytes;
        }
    }
    if (type == NVTX_MARK || type == NVTX_PUSH_POP || type == NVTX_START_END || type == NVTX_DOMAIN_CREATE ||
        type == NVTX_CATEGORY_NAME) {
        return !nvtx.empty() && Nvtx(type, nvtx, event);
    }
    if (type == HOST_API && !host.empty()) {
        return Decode(type, host, event);
    }
    const bool device =
        type == KERNEL || type == MEMORY || type == DEVICE_MEMCPY || type == SYNCHRONIZATION || type == GRAPH_TRACE;
    return device && !gpu.empty() && Decode(type, gpu, event);
}

void CountSkipped(std::map<uint64_t, uint64_t> &counts, uint64_t id) {
    if (id != NO_ID && (counts.size() < MAX_TRACKED_TYPES || counts.count(id) != 0)) {
        ++counts[id];
    }
}

template <typename Key> void AddTrackName(std::map<Key, std::string> &names, const Key &id, Bytes name) {
    if (!name.empty() && name.size() <= 256 && name.find('\0') == Bytes::npos && names.size() < MAX_TRACK_NAMES) {
        names.try_emplace(id, name);
    }
}

void ReadProcessName(Bytes envelope, NsysTrackNames &tracks) {
    while (!envelope.empty()) {
        auto row = Next(envelope);
        if (row.id != 113 || row.wire != 2) {
            continue;
        }
        uint64_t pid = NO_ID;
        Bytes name;
        Bytes executable;
        while (!row.bytes.empty()) {
            auto field = Next(row.bytes);
            if (field.id == 2 && field.wire == 0) {
                pid = field.value;
            } else if (field.id == 6 && field.wire == 2) {
                name = field.bytes;
            } else if (field.id == 5 && field.wire == 2) {
                executable = field.bytes;
            }
        }
        if (pid != NO_ID) {
            auto title = name.empty() ? executable : name;
            AddTrackName(tracks.processes, pid, title.substr(title.find_last_of("/\\") + 1));
        }
    }
}

class CpuActivity {
  public:
    void AddOsRuntime(const NsysEvent &event) {
        if (!hasScheduling && event.eventClass == 27) {
            calls[event.globalTid].emplace_back(event.start, event.end);
        }
    }

    void AddSwitch(Bytes envelope) {
        while (!envelope.empty()) {
            auto row = Next(envelope);
            if (row.id != 106 || row.wire != 2) {
                continue;
            }
            Values<7> fields(row.bytes);
            if (!fields.Has(1) || !fields.Has(3) || !fields.Has(4) || !fields.Has(6) || fields.number[4] > 1) {
                continue;
            }
            if (!hasScheduling) {
                hasScheduling = true;
                calls.clear();
            }
            // Each CPU's switch stream is chronological, even when different CPUs' blocks interleave.
            const auto cpu = fields.number[3];
            const auto tid = fields.number[6];
            const auto time = static_cast<int64_t>(fields.number[1]);
            if (fields.number[4] == 1) {
                running[cpu] = {tid, time};
            } else {
                const auto start = running.find(cpu);
                if (start != running.end()) {
                    if (start->second.first == tid && start->second.second <= time) {
                        durations[tid] += static_cast<uint64_t>(time) - static_cast<uint64_t>(start->second.second);
                    }
                    running.erase(start);
                }
            }
        }
    }

    void Finish(NsysTrackNames &tracks, const Cancel &cancel) {
        // Without scheduler records Nsight estimates thread activity in the gaps between OS runtime calls.
        for (auto &[tid, spans] : calls) {
            CheckCancelled(cancel);
            if (!std::is_sorted(spans.begin(), spans.end())) {
                std::sort(spans.begin(), spans.end());
            }
            auto &duration = durations[tid];
            // Nested calls can finish before their caller. Only gaps outside all calls count as activity.
            auto coveredEnd = spans.front().second;
            for (size_t i = 1; i < spans.size(); ++i) {
                if ((i % 65536) == 0) {
                    CheckCancelled(cancel);
                }
                if (spans[i].first > coveredEnd) {
                    duration += static_cast<uint64_t>(spans[i].first) - static_cast<uint64_t>(coveredEnd);
                }
                coveredEnd = std::max(coveredEnd, spans[i].second);
            }
        }
        double total = 0;
        std::map<uint64_t, double> processDurations;
        for (const auto &[tid, duration] : durations) {
            processDurations[tid & ~TID_MASK] += duration;
            total += duration;
        }
        if (total == 0) {
            return;
        }
        for (const auto &[tid, duration] : durations) {
            if (duration > 0) {
                tracks.threadActivity[tid].cpuUsage = duration / processDurations.at(tid & ~TID_MASK);
            }
        }
        for (const auto &[pid, duration] : processDurations) {
            tracks.cpuUsage.emplace(pid, duration / total);
        }
    }

  private:
    std::unordered_map<uint64_t, std::vector<std::pair<int64_t, int64_t>>> calls;
    std::unordered_map<uint64_t, std::pair<uint64_t, int64_t>> running;
    std::map<uint64_t, double> durations;
    bool hasScheduling = false;
};

class Reader {
  public:
    Reader(const std::string &path, const Cancel &cancelled, const std::function<void(const NsysEvent &)> &callback,
        NsysReadStats &readStats, const std::function<void(unsigned int)> &onProgress)
        : container(path, cancelled), cancel(cancelled), onEvent(callback), stats(readStats), progress(onProgress) {}

    void Read(NsysTrackNames *trackNames) {
        tracks = trackNames;
        container.Open(stats.version);
        UpdateProgress(0);
        const bool small = container.DictionarySize() <= SINGLE_PASS_LIMIT;
        if (!small) {
            // Large tables may contain hundreds of MiB of unused symbols and source files.
            container.Events([this](Bytes block, double fraction) {
                Scan(block, true);
                UpdateProgress(static_cast<unsigned int>(40 * fraction));
            });
        }
        ResolveNames(container.Strings(), small);
        const unsigned int start = small ? 10 : 50;
        UpdateProgress(start);
        container.Events([this, start](Bytes block, double fraction) {
            Scan(block, false);
            UpdateProgress(start + static_cast<unsigned int>((100 - start) * fraction));
        });
        CheckCancelled(cancel);
        Check(supported != 0, "No supported Nsight Timeline activities found");
        if (tracks) {
            cpu.Finish(*tracks, cancel);
        }
    }

  private:
    void UpdateProgress(unsigned int current) {
        if (progress && current != lastProgress) {
            progress(current);
            lastProgress = current;
        }
    }

    void Need(uint64_t id) {
        if (id != NO_ID) {
            names.try_emplace(id);
            Check(names.size() <= MAX_REFERENCED_NAMES, "String reference index exceeds memory limit");
        }
    }

    // Use the highest priority binding per TID. On ties retain the first record from the report.
    // Sort the chosen references by string ID to share the ordinary dictionary pass.
    std::multimap<uint64_t, uint64_t> ThreadReferences() {
        std::multimap<uint64_t, uint64_t> refs;
        if (tracks) {
            try {
                std::map<uint64_t, std::pair<uint64_t, uint64_t>> byTid;
                auto record = container.ThreadNameRecord();
                Bytes data(record);
                size_t count = 0;
                while (!data.empty() && byTid.size() < MAX_TRACK_NAMES) {
                    if (++count % 1024 == 0) {
                        CheckCancelled(cancel);
                    }
                    auto row = Next(data);
                    if (row.id == 1 && row.wire == 2) {
                        Values<5> fields(row.bytes);
                        if (fields.Has(2) && fields.Has(4)) {
                            auto binding = std::make_pair(fields.number[3], fields.number[2]);
                            auto [entry, fresh] = byTid.try_emplace(fields.number[4], binding);
                            if (!fresh && entry->second.first < binding.first) {
                                entry->second = binding;
                            }
                        }
                    }
                }
                for (const auto &[tid, binding] : byTid) {
                    refs.emplace(binding.second, tid);
                    tracks->threadActivity[tid].namePriority = binding.first;
                }
            } catch (const std::runtime_error &) {
                CheckCancelled(cancel);
                return {};
            }
        }
        return refs;
    }

    void ResolveNames(Bytes dictionary, bool small) {
        const auto refs = ThreadReferences();
        auto thread = refs.begin();
        if (small) {
            arena.reserve(dictionary.size());
            offsets.push_back(0);
        }
        uint64_t id = 0;
        size_t retained = 0;
        while (!dictionary.empty()) {
            auto row = Message(dictionary);
            while (!row.empty()) {
                if ((id % 1024) == 0) {
                    CheckCancelled(cancel);
                }
                auto field = Next(row);
                if (field.id != 1 || field.wire != 2) {
                    continue;
                }
                while (thread != refs.end() && thread->first == id) {
                    AddTrackName(tracks->threads, thread->second, field.bytes);
                    ++thread;
                }
                if (small) {
                    arena.append(field.bytes);
                    offsets.push_back(static_cast<uint32_t>(arena.size()));
                    ++id;
                    continue;
                }
                auto entry = names.find(id++);
                if (entry != names.end()) {
                    Check(field.bytes.size() <= MAX_RETAINED_NAME_BYTES - retained,
                        "Referenced names exceed memory limit");
                    entry->second.assign(field.bytes.data(), field.bytes.size());
                    retained += field.bytes.size();
                }
            }
        }
    }

    Bytes Name(uint64_t id) const {
        if (!offsets.empty()) {
            if (id >= offsets.size() - 1) {
                return {};
            }
            return Bytes(arena).substr(offsets[id], offsets[id + 1] - offsets[id]);
        }
        return names.at(id);
    }

    void Scan(Bytes block, bool collectNames) {
        if (!collectNames) {
            ++stats.eventBlocks;
        }
        uint32_t count = 0;
        while (!block.empty()) {
            auto batch = Message(block);
            while (!batch.empty()) {
                if (++count % 1024 == 0) {
                    CheckCancelled(cancel);
                }
                auto row = Next(batch);
                if (row.id != 1 || row.wire != 2) {
                    continue;
                }
                uint64_t type = NO_ID;
                NsysEvent event;
                bool decoded = false;
                try {
                    decoded = Envelope(row.bytes, type, event);
                } catch (const UnsupportedWireType &) {
                    // Next(batch) already validated and consumed the entire length-delimited row.
                    // Skip this activity only. Invalid tags, lengths and directory entries remain fatal.
                }
                if (tracks && !collectNames && (type == PROCESS_INFO || type == SCHED_EVENT)) {
                    try {
                        if (type == SCHED_EVENT) {
                            cpu.AddSwitch(row.bytes);
                        } else {
                            ReadProcessName(row.bytes, *tracks);
                        }
                    } catch (const std::runtime_error &) {
                        // Unknown optional process metadata must not discard the CUDA activities.
                    }
                }
                if (decoded) {
                    if (tracks && !collectNames && event.kind == NsysEventKind::OsRuntime) {
                        cpu.AddOsRuntime(event);
                    }
                    Handle(event, collectNames);
                } else if (!collectNames) {
                    ++stats.skippedEvents;
                    CountSkipped(stats.skippedTypes, type);
                    if (type == HOST_API && event.eventClass > 1) {
                        CountSkipped(stats.skippedApiClasses, event.eventClass);
                    }
                }
            }
        }
    }

    void Handle(NsysEvent &event, bool collectNames) {
        if (collectNames) {
            Need(event.nameId);
            Need(event.demangledNameId);
            return;
        }
        // Nsight counts CUDA API, kernel, memory and NVTX records (including names) toward process relevance.
        if (tracks && event.kind != NsysEventKind::OsRuntime && event.kind != NsysEventKind::Synchronization &&
            event.kind != NsysEventKind::Graph && event.kind != NsysEventKind::ProfilerOverhead) {
            ++tracks->traceEvents[event.globalPid];
            if (event.kind == NsysEventKind::CudaApi || event.kind == NsysEventKind::Nvtx) {
                ++tracks->threadActivity[event.globalTid].traceEvents;
            }
        }
        if (event.eventType == NVTX_CATEGORY_NAME) {
            return;
        }
        if (event.eventType == NVTX_DOMAIN_CREATE) {
            if (tracks) {
                if (event.name.empty() && event.nameId != NO_ID) {
                    event.name = Name(event.nameId);
                }
                AddTrackName(tracks->domains, std::make_pair(event.globalPid, event.domainId), event.name);
            }
            return;
        }
        ++supported;
        if (event.demangledNameId != NO_ID) {
            event.demangledName = Name(event.demangledNameId);
        }
        std::string fallback;
        if (event.name.empty()) {
            if (event.nameId != NO_ID) {
                event.name = Name(event.nameId);
            }
            if (event.name.empty()) {
                ++stats.missingNames;
                if (event.kind == NsysEventKind::ProfilerOverhead) {
                    fallback = "Unknown";
                } else if (event.nameId != NO_ID) {
                    fallback = "String ID " + std::to_string(event.nameId);
                } else if (event.kind == NsysEventKind::Nvtx) {
                    fallback = "Unnamed NVTX event";
                } else {
                    fallback =
                        event.kind == NsysEventKind::OsRuntime ? "Unknown OS runtime call" : "Unknown CUDA activity";
                }
                event.name = fallback;
            }
        }
        onEvent(event);
    }

    NsysContainer container;
    const Cancel &cancel;
    const std::function<void(const NsysEvent &)> &onEvent;
    NsysReadStats &stats;
    NsysTrackNames *tracks = nullptr;
    CpuActivity cpu;
    const std::function<void(unsigned int)> &progress;
    unsigned int lastProgress = 101;
    std::string arena;
    std::vector<uint32_t> offsets;
    std::unordered_map<uint64_t, std::string> names;
    uint64_t supported = 0;
};
} // namespace

bool NsysReportReader::Read(const std::string &path, const std::function<void(const NsysEvent &)> &onEvent,
    const std::function<bool()> &cancelled, std::string &error, NsysReadStats *stats,
    const std::function<void(unsigned int)> &progress, NsysTrackNames *tracks) {
    NsysReadStats local;
    error.clear();
    try {
        CheckCancelled(cancelled);
        Check(static_cast<bool>(onEvent), "Missing Nsight Timeline event consumer");
        Reader reader(path, cancelled, onEvent, local, progress);
        if (tracks) {
            *tracks = {};
        }
        reader.Read(tracks);
    } catch (const std::exception &e) {
        error = (local.version.empty() ? "Nsight report" : "Nsight " + local.version) + ": " + e.what();
    }
    if (stats != nullptr) {
        *stats = std::move(local);
    }
    return error.empty();
}
} // namespace Dic::Module::Timeline

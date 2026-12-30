/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_REPORT_READER_H
#define MINDSTUDIO_INSIGHT_NSYS_REPORT_READER_H

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <utility>

namespace Dic::Module::Timeline {
enum class NsysEventKind { CudaApi, Kernel, Memcpy, Synchronization, Memset, OsRuntime, Nvtx, Graph, ProfilerOverhead };

struct NsysEvent {
    NsysEventKind kind = NsysEventKind::CudaApi;
    // Nsight timestamps are relative to capture start. Pre-capture activities can be negative.
    int64_t start = 0;
    int64_t end = 0;
    uint64_t globalPid = 0;
    uint64_t globalTid = 0;
    uint64_t endGlobalTid = 0;
    uint64_t eventType = 0;
    uint64_t domainId = 0;
    uint64_t deviceId = 0;
    uint64_t contextId = 0;
    uint64_t streamId = 0;
    uint64_t correlationId = 0;
    bool hasCorrelationId = false;
    uint64_t nameId = UINT64_MAX;
    uint64_t demangledNameId = UINT64_MAX;
    std::string_view name;
    std::string_view demangledName;
    // Presence mask for optional numeric fields of the original activity detail message.
    uint64_t detailFields = 0;
    uint64_t eventClass = 0;
    uint64_t overheadType = 0;
    uint64_t returnValue = 0;
    bool hasReturnValue = false;
    uint64_t bytes = 0;
    uint64_t copyKind = 0;
    uint64_t srcKind = 0;
    uint64_t dstKind = 0;
    uint64_t copyCount = 0;
    uint64_t value = 0;
    uint64_t memKind = 0;
    uint64_t syncType = 0;
    uint64_t deprecatedSyncType = 0;
    uint64_t eventId = 0;
    uint64_t eventSyncId = 0;
    uint64_t graphId = 0;
    uint64_t graphExecId = 0;
    uint64_t gridX = 0;
    uint64_t gridY = 0;
    uint64_t gridZ = 0;
    uint64_t blockX = 0;
    uint64_t blockY = 0;
    uint64_t blockZ = 0;
    uint64_t registersPerThread = 0;
    uint64_t staticSharedMemory = 0;
    uint64_t dynamicSharedMemory = 0;
};

struct NsysReadStats {
    std::string version;
    uint64_t eventBlocks = 0;
    uint64_t skippedEvents = 0;
    uint64_t missingNames = 0;
    std::map<uint64_t, uint64_t> skippedTypes;
    std::map<uint64_t, uint64_t> skippedApiClasses;
};

struct NsysThreadActivity {
    // Fraction of the owning process's observed CPU running time.
    double cpuUsage = 0;
    uint64_t traceEvents = 0;
    uint64_t namePriority = 0;
};

struct NsysTrackNames {
    // Fraction of the report's observed CPU running time, keyed by global PID.
    std::map<uint64_t, double> cpuUsage;
    std::map<uint64_t, std::string> processes;
    std::map<uint64_t, std::string> threads;
    std::map<uint64_t, uint64_t> traceEvents;
    std::map<uint64_t, NsysThreadActivity> threadActivity;
    // NVTX assigns domain IDs independently in each process.
    std::map<std::pair<uint64_t, uint64_t>, std::string> domains;
};

class NsysReportReader {
  public:
    // Event string views are valid for the duration of the callback.
    static bool Read(const std::string &path, const std::function<void(const NsysEvent &)> &onEvent,
        const std::function<bool()> &cancelled, std::string &error, NsysReadStats *stats = nullptr,
        const std::function<void(unsigned int)> &progress = {}, NsysTrackNames *tracks = nullptr);
};
} // namespace Dic::Module::Timeline
#endif

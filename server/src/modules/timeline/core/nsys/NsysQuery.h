/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_QUERY_H
#define MINDSTUDIO_INSIGHT_NSYS_QUERY_H

#include "Database.h"
#include "TimelineProtocolRequest.h"
#include "TimelineProtocolResponse.h"

namespace Dic::Protocol {
struct UnitTrack;
}

namespace Dic::Module::Timeline {
struct TrackQuery;
inline constexpr char NSYS_ALL_STREAMS[] = "NSYS_ALL_STREAMS";
inline constexpr char NSYS_GPU_NVTX[] = "NSYS_GPU_NVTX";
inline constexpr char NSYS_GPU_NVTX_PREFIX[] = "all-nvtx:";
inline constexpr char NSYS_STREAM_NVTX_PREFIX[] = "stream-nvtx:";
inline std::string NsysOverviewDepthKey(const std::string &pid, const std::string &scope) {
    if (scope.rfind(NSYS_STREAM_NVTX_PREFIX, 0) == 0) {
        return "nsys_depth:" + pid + "/" + NSYS_GPU_NVTX_PREFIX + scope.substr(sizeof(NSYS_STREAM_NVTX_PREFIX) - 1);
    }
    return "nsys_depth:" + pid + "/" + scope;
}
bool ParseNsysGpuDomain(const std::string &scope, int64_t &domain);
const char *NsysStreamActivityPredicate(const std::string &threadId);
inline bool IsNsysVirtualLane(const std::string &metaType) {
    return metaType == NSYS_ALL_STREAMS || metaType == NSYS_GPU_NVTX;
}
bool HasNsysSearchSelection(const std::string &rankId, const std::vector<TrackQuery> &tracks);
uint32_t CountNsysSearchSlices(
    Database &db, const Protocol::SearchCountParams &params, const std::vector<TrackQuery> &tracks);
bool FindNsysSearchSlice(Database &db, const Protocol::SearchSliceParams &params, const std::vector<TrackQuery> &tracks,
    int index, uint64_t origin, Protocol::SearchSliceBody &body);
bool ListNsysSearchSlices(Database &db, const Protocol::SearchAllSliceParams &params,
    const std::vector<TrackQuery> &tracks, uint64_t origin, Protocol::SearchAllSlicesBody &body);
std::string NsysSelectionJson(const std::vector<Protocol::Metadata> &selection);
std::string NsysOverviewFlowSql();
bool HasNsysSelection(const std::vector<Protocol::Metadata> &selection);
bool QueryNsysSelectedThreads(
    Database &db, const Protocol::UnitThreadsParams &params, uint64_t origin, Protocol::UnitThreadsBody &body);
bool QueryNsysSelectedOperators(Database &db, const Protocol::UnitThreadsOperatorsParams &params, uint64_t origin,
    Protocol::UnitThreadsOperatorsBody &body);
bool QueryNsysStreamActivity(Database &db, const Protocol::UnitThreadTracesParams &params, uint64_t origin,
    Protocol::UnitThreadTracesBody &body);
bool QueryNsysTrackTree(
    Database &db, const std::string &rankId, std::vector<std::unique_ptr<Protocol::UnitTrack>> &tracks);
bool QueryNsysGroupSummary(Database &db, const Protocol::UnitThreadTracesSummaryParams &params, uint64_t origin,
    Protocol::UnitThreadTracesSummaryBody &body);
bool ExpandNsysArgs(Database &db, uint64_t trackId, std::string &args);
bool QueryNsysGpuProjectionDetail(
    Database &db, const Protocol::ThreadDetailParams &params, Protocol::UnitThreadDetailBody &body);
bool QueryNsysCategoryFlows(Database &db, const Protocol::FlowCategoryEventsParams &params, uint64_t origin,
    std::vector<std::unique_ptr<Protocol::UnitSingleFlow>> &flows);
bool QueryNsysSliceFlows(
    Database &db, const Protocol::UnitFlowsParams &params, uint64_t origin, Protocol::UnitFlowsBody &body);
} // namespace Dic::Module::Timeline

#endif

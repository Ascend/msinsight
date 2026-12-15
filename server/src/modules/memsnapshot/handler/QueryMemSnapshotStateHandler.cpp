/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan
 * PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY
 * KIND, EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
 * NON-INFRINGEMENT, MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE. See the
 * Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */

#include "QueryMemSnapshotStateHandler.h"
#include "MemSnapshotService.h"
#include "MemSnapshotStateCache.h"
#include "DataBaseManager.h"
#include <deque>
#include <mutex>
#include <tuple>

using namespace Dic::Module::MemSnapshot;

namespace Dic::Module::MemSnapshot {

namespace {
constexpr size_t MAX_GROUPS = 20000;
constexpr size_t MAX_STACK_BYTES = 2 * 1024 * 1024;
constexpr size_t INLINE_BLOCK_IDS = 5;
constexpr size_t BLOCK_PAGE_SIZE = 4096;
using PeakKey = std::tuple<std::string, std::string, std::string>;
struct PeakRows {
    std::vector<std::pair<std::string, Protocol::MemSnapshotStackGroup>> groups;
    int64_t event;
    int slice;
    uint64_t bytes;
    bool complete;
};

std::mutex peakMutex;
struct PeakLocation {
    int slice;
    uint64_t event;
};
std::deque<std::pair<PeakKey, PeakLocation>> recentLocations;

// Group ordinals follow the ordered stack map, including across fragmented peak responses.
using BlockKey = std::tuple<PeakKey, bool, int, uint64_t, int64_t>;
std::deque<std::pair<BlockKey, std::shared_ptr<const PeakRows>>> recentPages;
using BlockLists = std::map<int64_t, std::vector<int64_t>>;
std::deque<std::pair<BlockKey, std::shared_ptr<const BlockLists>>> recentBlockLists;

std::shared_ptr<const BlockLists> CachedBlockLists(const BlockKey &key) {
    std::lock_guard<std::mutex> lock(peakMutex);
    for (const auto &entry : recentBlockLists) {
        if (entry.first == key) {
            return entry.second;
        }
    }
    return nullptr;
}

bool FillBlockPage(const BlockLists &lists, const Protocol::MemSnapshotStateParams &params,
    MemSnapshotStateResponse &response, std::string &error) {
    const auto found = lists.find(params.blockGroupIndex);
    if (found == lists.end() || static_cast<uint64_t>(params.blockOffset) >= found->second.size()) {
        error = "Invalid live block cursor";
        return false;
    }
    const auto &ids = found->second;
    const size_t offset = static_cast<size_t>(params.blockOffset);
    response.blockTotal = ids.size();
    response.blockIds.emplace(
        ids.begin() + offset, ids.begin() + offset + std::min(BLOCK_PAGE_SIZE, ids.size() - offset));
    return true;
}

bool PrepareBlockLists(std::map<std::string, Protocol::MemSnapshotStackGroup> &groups, const BlockKey &key,
    const Protocol::MemSnapshotStateParams &params, MemSnapshotStateResponse &response, std::string &error) {
    auto lists = std::make_shared<BlockLists>();
    int64_t index = 0;
    for (auto &[stack, group] : groups) {
        if (group.samples.size() > INLINE_BLOCK_IDS) {
            auto &ids = (*lists)[index];
            ids.swap(group.samples);
            std::sort(ids.begin(), ids.end());
            group.blockGroupIndex = index;
            group.samples.assign(ids.begin(), ids.begin() + INLINE_BLOCK_IDS);
        }
        ++index;
    }
    if (!lists->empty() && !std::get<2>(std::get<0>(key)).empty()) {
        std::lock_guard<std::mutex> lock(peakMutex);
        recentBlockLists.erase(std::remove_if(recentBlockLists.begin(), recentBlockLists.end(),
                                   [&](const auto &entry) { return entry.first == key; }),
            recentBlockLists.end());
        recentBlockLists.emplace_back(key, lists);
        if (recentBlockLists.size() > 2) {
            recentBlockLists.pop_front();
        }
    }
    return params.blockGroupIndex < 0 || FillBlockPage(*lists, params, response, error);
}

bool FillPeakPage(const PeakRows &peak, const Protocol::MemSnapshotStateParams &params,
    MemSnapshotStateResponse &response, std::string &error) {
    size_t index = static_cast<size_t>(params.stackGroupOffset);
    size_t start = static_cast<size_t>(params.stackTextOffset);
    if (index >= peak.groups.size() ||
        (start != 0 &&
            (start >= peak.groups[index].first.size() ||
                (static_cast<unsigned char>(peak.groups[index].first[start]) & 0xc0) == 0x80))) {
        error = "Invalid peak stack cursor";
        return false;
    }
    response.comparisonEventId = peak.event;
    response.peakSliceIndex = peak.slice;
    response.allocatedBytes = peak.bytes;
    response.coverageComplete = peak.complete;
    size_t remaining = MAX_STACK_BYTES;
    while (index < peak.groups.size() && response.stackGroups.size() < MAX_GROUPS) {
        const auto &[stack, group] = peak.groups[index];
        if (stack.size() - start > remaining) {
            if (response.stackGroups.empty()) {
                size_t end = start + remaining;
                // Keep a UTF-8 character wholly inside one JSON string.
                while (end > start && (static_cast<unsigned char>(stack[end]) & 0xc0) == 0x80) {
                    --end;
                }
                if (end == start) {
                    error = "Invalid UTF-8 in allocation stack";
                    return false;
                }
                response.stackFragment = stack.substr(start, end - start);
                response.nextStackTextOffset = static_cast<int64_t>(end);
            }
            break;
        }
        remaining -= stack.size() - start;
        response.stackGroups.emplace(stack.substr(start), group);
        ++index;
        // A suffix is not a full stack key; avoid collisions with later keys on this page.
        if (start != 0) {
            break;
        }
    }
    if (index < peak.groups.size()) {
        response.nextStackGroupOffset = static_cast<int64_t>(index);
    }
    return true;
}

}

/**
 * @brief 处理内存池状态查询请求
 *
 * 执行流程：
 * 1. 验证请求参数
 * 2. 获取数据库连接
 * 3. 调用MemSnapshotService获取segments状态
 * 4. 转换为响应格式并返回
 */
bool QueryMemSnapshotStateHandler::HandleRequest(std::unique_ptr<Protocol::Request> requestPtr) {
    auto &request = dynamic_cast<MemSnapshotStateRequest &>(*requestPtr);
    auto responsePtr = std::make_unique<MemSnapshotStateResponse>();
    auto &response = *responsePtr;
    SetBaseResponse(request, response);
    std::string errMsg;
    if (!request.params.CommonCheck(errMsg)) {
        SendResponse(std::move(responsePtr), false, errMsg);
        return false;
    }
    if (request.params.mosaicPeak && !SelectAllocatedPeak(request, errMsg)) {
        SendResponse(std::move(responsePtr), false, errMsg);
        return false;
    }
    const auto resolved = ResolveMemSnapshotRequest(request, request.params.deviceId, request.params.sliceIndex);
    const auto &database = resolved.database;
    if (database == nullptr || !database->IsOpen()) {
        errMsg = LOG_TAG + "Failed to query state: get database connection failed";
        SendResponse(std::move(responsePtr), false, errMsg);
        return false;
    }
    if (request.params.groupByStack) {
        const bool success = BuildStackComparison(request, response, resolved, errMsg);
        SendResponse(std::move(responsePtr), success, errMsg);
        return success;
    }
    auto segments = MemSnapshotService::GetSegmentsByEventId(request.params.eventId, request.params.deviceId, database);
    MemSnapshotStateCache::Put(GetMemSnapshotStateCacheKey(request, request.params.deviceId, request.params.sliceIndex),
        request.params.deviceId, request.params.eventId, segments);
    BuildSegmentsStateInfoFromSegments(segments, response.segments);
    SendResponse(std::move(responsePtr), true);
    return true;
}

bool QueryMemSnapshotStateHandler::BuildStackComparison(const MemSnapshotStateRequest &request,
    MemSnapshotStateResponse &response, const MemSnapshotResolvedRequest &resolved, std::string &error) {
    const auto &params = request.params;
    const auto &device = params.deviceId;
    const auto &database = resolved.database;
    const auto first = static_cast<int64_t>(params.eventId);
    const auto last = params.peakEndEventId;
    const auto manifest = MemSnapshotSliceService::LoadManifest(GetMemSnapshotDataKey(request));
    const BlockKey blockKey{{GetMemSnapshotDataKey(request), device, manifest ? manifest->cacheHash : ""},
        params.mosaicPeak, params.sliceIndex, params.eventId, last};
    if (params.blockGroupIndex >= 0) {
        if (auto cached = CachedBlockLists(blockKey)) {
            return FillBlockPage(*cached, params, response, error);
        }
    }
    if (params.stackGroupOffset > 0 || params.stackTextOffset > 0) {
        std::shared_ptr<const PeakRows> cached;
        {
            std::lock_guard<std::mutex> lock(peakMutex);
            for (const auto &entry : recentPages) {
                if (entry.first == blockKey) {
                    cached = entry.second;
                }
            }
        }
        if (cached) {
            return FillPeakPage(*cached, params, response, error);
        }
    }
    if (!database->IsDeviceIdValid(device) ||
        (resolved.slice &&
            (first < resolved.slice->startEventId || first > resolved.slice->endEventId ||
                last > resolved.slice->endEventId))) {
        error = "Comparison event range is outside the selected device or window";
        return false;
    }
    const auto event =
        last < 0 ? database->QueryTraceEntryById(first, device) : database->QueryAllocatedPeak(first, last, device);
    if (!event) {
        error = "No event in the selected comparison range";
        return false;
    }
    std::vector<Block> blocks;
    if (!database->QueryActiveBlocksByEventId(event->id, device, blocks)) {
        error = "Could not query blocks at the selected comparison event";
        return false;
    }
    std::map<uint64_t, int64_t> latestFreeRequest;
    if (!database->QueryFreeRequestedEventsUntil(device, event->id, latestFreeRequest)) {
        error = "Could not query pending frees for the selected comparison event";
        return false;
    }
    if (manifest && resolved.slice) {
        auto earliest = resolved.slice->startEventId;
        for (const auto &block : blocks) {
            if (block.allocEventId >= 0) {
                earliest = std::min(earliest, block.allocEventId);
            }
        }
        const auto deviceSlices = manifest->devices.find(device);
        if (deviceSlices != manifest->devices.end()) {
            for (const auto &slice : deviceSlices->second.slices) {
                if (!slice.ready || slice.endEventId < earliest || slice.endEventId >= resolved.slice->startEventId) {
                    continue;
                }
                const auto earlier = GetMemSnapshotDatabaseByRequest(request, device, slice.index);
                if (!earlier || !earlier->IsOpen() ||
                    !earlier->QueryFreeRequestedEventsUntil(device, slice.endEventId, latestFreeRequest)) {
                    error = "Could not reconstruct carried allocations from an earlier window";
                    return false;
                }
            }
        }
    }
    std::map<int, std::vector<int64_t>> idsBySlice;
    std::vector<const Block *> eligible;
    for (const auto &block : blocks) {
        if (block.state == BLOCK_STATE_INACTIVE) {
            continue;
        }
        const auto free = latestFreeRequest.find(block.address);
        const auto lowerBound =
            block.allocEventId >= 0 ? block.allocEventId : (resolved.slice ? resolved.slice->startEventId - 1 : -1);
        if ((free != latestFreeRequest.end() && free->second > lowerBound) ||
            (block.allocEventId < 0 && block.state == BLOCK_STATE_ACTIVE_PENDING_FREE)) {
            continue;
        }
        eligible.push_back(&block);
        if (block.allocEventId >= 0) {
            const auto owner = manifest
                ? MemSnapshotSliceService::ResolveSliceByEventId(*manifest, device, block.allocEventId)
                : std::nullopt;
            idsBySlice[owner ? owner->index : params.sliceIndex].push_back(block.allocEventId);
        }
    }
    std::map<int64_t, std::string> stacks;
    for (auto &[index, ids] : idsBySlice) {
        const auto source =
            index == params.sliceIndex ? database : GetMemSnapshotDatabaseByRequest(request, device, index);
        if (source && source->IsOpen()) {
            std::sort(ids.begin(), ids.end());
            ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
            if (!source->QueryAllocationStacks(device, ids, stacks)) {
                error = "Could not query allocation call stacks";
                return false;
            }
        }
    }
    size_t stackBytes = 0;
    uint64_t summed = 0;
    std::map<std::string, MemSnapshotStackGroup> groups;
    for (const auto *item : eligible) {
        const auto &block = *item;
        const auto stack = stacks.find(block.allocEventId);
        static const std::string emptyStack;
        const auto &key = stack == stacks.end() ? emptyStack : stack->second;
        auto [it, added] = groups.try_emplace(key);
        stackBytes += added ? key.size() : 0;
        if (params.stackGroupOffset < 0 && params.blockGroupIndex < 0 &&
            (groups.size() > MAX_GROUPS || stackBytes > MAX_STACK_BYTES)) {
            error = "Call stack result is too large; select a lower-memory event";
            return false;
        }
        auto &group = it->second;
        group.bytes += block.size;
        summed += block.size;
        ++group.blockCount;
        group.samples.push_back(block.id);
    }
    if (summed < event->allocated) {
        groups[""].bytes += event->allocated - summed;
    }
    if (!PrepareBlockLists(groups, blockKey, params, response, error)) {
        return false;
    }
    if (params.blockGroupIndex >= 0) {
        return true;
    }
    response.comparisonEventId = event->id;
    response.peakSliceIndex = params.sliceIndex;
    response.allocatedBytes = event->allocated;
    response.coverageComplete = summed <= event->allocated;
    if (!response.coverageComplete) {
        return true;
    }
    if (params.stackGroupOffset > 0 || params.stackTextOffset > 0 ||
        (params.stackGroupOffset == 0 && (groups.size() > MAX_GROUPS || stackBytes > MAX_STACK_BYTES))) {
        auto rows = std::make_shared<PeakRows>();
        rows->event = event->id;
        rows->slice = params.sliceIndex;
        rows->bytes = event->allocated;
        rows->complete = true;
        rows->groups.reserve(groups.size());
        while (!groups.empty()) {
            auto node = groups.extract(groups.begin());
            rows->groups.emplace_back(std::move(node.key()), std::move(node.mapped()));
        }
        if (manifest && !manifest->cacheHash.empty()) {
            std::lock_guard<std::mutex> lock(peakMutex);
            recentPages.erase(std::remove_if(recentPages.begin(), recentPages.end(),
                                  [&](const auto &entry) { return entry.first == blockKey; }),
                recentPages.end());
            recentPages.emplace_back(blockKey, rows);
            if (recentPages.size() > 2) {
                recentPages.pop_front();
            }
        }
        return FillPeakPage(*rows, params, response, error);
    }
    response.stackGroups = std::move(groups);
    return true;
}

bool QueryMemSnapshotStateHandler::SelectAllocatedPeak(MemSnapshotStateRequest &request, std::string &error) {
    const auto &device = request.params.deviceId;
    const auto manifest = MemSnapshotSliceService::LoadManifest(GetMemSnapshotDataKey(request));
    const PeakKey key{GetMemSnapshotDataKey(request), device, manifest ? manifest->cacheHash : ""};
    const bool cacheable = !std::get<2>(key).empty();
    std::vector<MemSnapshotSliceInfo> slices;
    if (manifest) {
        const auto deviceSlices = manifest->devices.find(device);
        if (deviceSlices == manifest->devices.end() || deviceSlices->second.slices.empty() ||
            std::any_of(deviceSlices->second.slices.begin(), deviceSlices->second.slices.end(),
                [](const auto &slice) { return !slice.ready; })) {
            error = "The complete device trace is not available";
            return false;
        }
        slices = deviceSlices->second.slices;
    } else {
        slices.push_back({-1, 0, INT64_MAX, "", true});
    }
    if (cacheable) {
        std::lock_guard<std::mutex> lock(peakMutex);
        for (const auto &[source, location] : recentLocations) {
            if (key == source) {
                request.params.sliceIndex = location.slice;
                request.params.eventId = location.event;
                return true;
            }
        }
    }
    std::optional<TraceEntry> peak;
    for (const auto &slice : slices) {
        const auto database = GetMemSnapshotDatabaseByRequest(request, device, slice.index);
        const auto event = database && database->IsOpen()
            ? database->QueryAllocatedPeak(slice.startEventId, slice.endEventId, device)
            : std::nullopt;
        if (!event) {
            error = "Could not read the allocated peak for a device window";
            return false;
        }
        if (!peak || event->allocated > peak->allocated ||
            (event->allocated == peak->allocated && event->id < peak->id)) {
            peak = event;
            request.params.sliceIndex = slice.index;
            request.params.eventId = event->id;
        }
    }
    if (cacheable) {
        std::lock_guard<std::mutex> lock(peakMutex);
        recentLocations.emplace_back(key, PeakLocation{request.params.sliceIndex, request.params.eventId});
        if (recentLocations.size() > 2) {
            recentLocations.pop_front();
        }
    }
    return true;
}

void QueryMemSnapshotStateHandler::BuildSegmentsStateInfoFromSegments(
    const std::vector<Segment> &segments, std::vector<SegmentItemDTO> &stateInfos) {
    for (const auto &segment : segments) {
        SegmentItemDTO stateInfo;
        stateInfo.address = segment.address;
        stateInfo.stream = segment.stream;
        stateInfo.size = segment.totalSize;
        stateInfo.allocated = segment.allocated;
        stateInfo.allocOrMapEventId = segment.allocOrMapEventId;
        for (const auto &block : segment.blocks) {
            SegmentBlockItemDTO blockInfo;
            blockInfo.id = block.id;
            blockInfo.size = block.size;
            blockInfo.offset = block.address - segment.address;
            stateInfo.blocks.push_back(blockInfo);
        }

        stateInfos.push_back(stateInfo);
    }
}
} // namespace Dic::Module::MemSnapshot

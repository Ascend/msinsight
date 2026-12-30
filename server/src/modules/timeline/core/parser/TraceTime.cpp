/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
#include "pch.h"
#include "TraceTime.h"
#include <string_view>

namespace Dic {
namespace Module {
namespace Timeline {
namespace {
constexpr std::string_view BASELINE_CARD_PREFIX = "Baseline_";

std::string GetOriginalRankIdIfBaselineCard(const std::string &fileId) {
    if (fileId.size() > BASELINE_CARD_PREFIX.size() &&
        fileId.compare(0, BASELINE_CARD_PREFIX.size(), BASELINE_CARD_PREFIX.data(), BASELINE_CARD_PREFIX.size()) == 0) {
        return fileId.substr(BASELINE_CARD_PREFIX.size());
    }
    return "";
}
}

TraceTime &TraceTime::Instance() {
    static TraceTime instance;
    return instance;
}

void TraceTime::Reset() {
    std::unique_lock<std::mutex> lock(mutex);
    maxTimestamp = 0;
    minTimestamp = UINT64_MAX;
    cardTimeDurationMap.clear();
    relativeCardRanges.clear();
    cardGroupTimeDurations.clear();
    rankMinTimestampMap.clear();
    isSimulation = false;
}

TraceTime::TraceTime() { Reset(); }

void TraceTime::RemoveCard(const std::string &fileId) {
    std::lock_guard<std::mutex> lock(mutex);
    if (relativeCardRanges.erase(fileId) != 0) {
        return;
    }
    cardTimeDurationMap.erase(fileId);
    rankMinTimestampMap.erase(fileId);
    cardGroupTimeDurations.clear();
    minTimestamp = UINT64_MAX;
    maxTimestamp = 0;
    for (const auto &item : cardTimeDurationMap) {
        UpdateCardGroupTime(item.second.first, item.second.second);
        minTimestamp = std::min(minTimestamp, item.second.first);
        maxTimestamp = std::max(maxTimestamp, item.second.second);
    }
    for (const auto &item : rankMinTimestampMap) {
        minTimestamp = std::min(minTimestamp, item.second);
    }
}

void TraceTime::UpdateTime(uint64_t min, uint64_t max) {
    std::unique_lock<std::mutex> lock(mutex);
    if (min > 0) {
        minTimestamp = std::min(minTimestamp, min);
    }
    maxTimestamp = std::max(maxTimestamp, max);
}

uint64_t TraceTime::GetStartTime(const std::string &rankId) {
    std::lock_guard<std::mutex> lock(mutex);
    auto relative = relativeCardRanges.find(rankId);
    if (relative != relativeCardRanges.end()) {
        return relative->second.first;
    }
    if (minTimestamp == UINT64_MAX && !relativeCardRanges.empty()) {
        return 0; // A project containing only report-relative clocks has no shared epoch.
    }
    return minTimestamp;
}

uint64_t TraceTime::GetDuration() {
    std::unique_lock<std::mutex> lock(mutex);
    uint64_t maxDuration = 0;
    for (const auto &cardGroup : cardGroupTimeDurations) {
        uint64_t duration = NumberSafe::Sub(cardGroup.groupMaxTime, cardGroup.groupMinTime);
        if (duration > maxDuration) {
            maxDuration = duration;
        }
    }
    for (const auto &item : relativeCardRanges) {
        maxDuration = std::max(maxDuration, item.second.second - item.second.first);
    }
    return maxDuration;
}

void TraceTime::RegisterRelativeCard(const std::string &rankId, uint64_t min, uint64_t max) {
    if (min <= max) {
        std::lock_guard<std::mutex> lock(mutex);
        relativeCardRanges[rankId] = {min, max};
    }
}

void TraceTime::UpdateCardTimeDuration(const std::string &fileId, uint64_t min, uint64_t max) {
    std::unique_lock<std::mutex> lock(mutex);
    if (relativeCardRanges.count(fileId) != 0) {
        if (min <= max) {
            relativeCardRanges[fileId] = {min, max};
        }
        return;
    }
    maxTimestamp = std::max(maxTimestamp, max);
    if (cardTimeDurationMap.count(fileId) == 0) {
        cardTimeDurationMap[fileId] = {min, max};
    } else {
        const uint64_t tempMin = std::min(cardTimeDurationMap[fileId].first, min);
        const uint64_t tempMax = std::min(cardTimeDurationMap[fileId].second, max);
        cardTimeDurationMap[fileId] = {tempMin, tempMax};
    }
    UpdateCardGroupTime(min, max);
    minTimestamp = std::min(minTimestamp, cardGroupTimeDurations.begin()->groupMinTime);
}

std::vector<std::pair<std::string, uint64_t>> TraceTime::ComputeCardMinTimeInfo() {
    std::unique_lock<std::mutex> lock(mutex);
    std::vector<std::pair<std::string, uint64_t>> result;
    for (const auto &item : cardTimeDurationMap) {
        uint64_t offset = ComputetargetOffset(item.second);
        result.emplace_back(item.first, offset);
    }
    for (const auto &item : relativeCardRanges) {
        result.emplace_back(item.first, 0);
    }
    return result;
}

uint64_t TraceTime::GetOffsetByFileId(const std::string &fileId) {
    std::unique_lock<std::mutex> lock(mutex);
    auto it = cardTimeDurationMap.find(fileId);
    if (it == cardTimeDurationMap.end()) {
        const std::string originalRankId = GetOriginalRankIdIfBaselineCard(fileId);
        if (!originalRankId.empty()) {
            it = cardTimeDurationMap.find(originalRankId);
        }
        if (it == cardTimeDurationMap.end()) {
            return 0;
        }
    }
    return ComputetargetOffset(it->second);
}

uint64_t TraceTime::GetOffsetByFileIdUsingMinTimestamp(const std::string &fileId) {
    std::unique_lock<std::mutex> lock(mutex);
    auto it = rankMinTimestampMap.find(fileId);
    if (it == rankMinTimestampMap.end()) {
        // 全量DB基线卡使用 Baseline_<rankId> 作为内部标识，时间戳仍登记在原始 rankId 上
        const std::string originalRankId = GetOriginalRankIdIfBaselineCard(fileId);
        if (!originalRankId.empty()) {
            it = rankMinTimestampMap.find(originalRankId);
        }
        if (it == rankMinTimestampMap.end()) {
            return 0;
        }
    }
    uint64_t deviceMinTimestamp = it->second;
    if (deviceMinTimestamp > minTimestamp) {
        return deviceMinTimestamp - minTimestamp;
    }
    return 0;
}

uint64_t TraceTime::ComputetargetOffset(const std::pair<uint64_t, uint64_t> &targetTime) {
    uint64_t cardMinTime = targetTime.first;
    for (const auto &item : cardGroupTimeDurations) {
        if (item.groupMinTime <= targetTime.first && item.groupMaxTime >= targetTime.second) {
            cardMinTime = item.groupMinTime;
        }
    }
    if (cardMinTime > minTimestamp) {
        return (cardMinTime - minTimestamp);
    }
    return 0;
}

void TraceTime::SetIsSimulation(bool simulation) {
    std::unique_lock<std::mutex> lock(mutex);
    isSimulation = simulation;
}

bool TraceTime::GetIsSimulation() {
    std::unique_lock<std::mutex> lock(mutex);
    return isSimulation;
}

void TraceTime::UpdateCardGroupTime(uint64_t min, uint64_t max) {
    CardGroup cardGroup = {min, max};
    auto it = lower_bound(cardGroupTimeDurations.begin(), cardGroupTimeDurations.end(), cardGroup);
    cardGroupTimeDurations.insert(it, cardGroup);
    std::vector<CardGroup> mergeDurations;
    // 遍历现有的区间，进行合并
    for (const auto &item : cardGroupTimeDurations) {
        // 如果mergedIntervals为空，或者当前区间与最后一个合并区间不重叠
        if (mergeDurations.empty() || mergeDurations.back().groupMaxTime < item.groupMinTime) {
            mergeDurations.push_back(item);
        } else {
            // 否则，存在交集，合并当前区间和最后一个合并区间
            mergeDurations.back().groupMaxTime = std::max(mergeDurations.back().groupMaxTime, item.groupMaxTime);
        }
    }
    cardGroupTimeDurations = mergeDurations;
}

void TraceTime::UpdateCardMinTimestamp(const std::string &fileId, uint64_t minTs) {
    std::unique_lock<std::mutex> lock(mutex);
    if (relativeCardRanges.count(fileId) != 0) {
        return;
    }
    if (rankMinTimestampMap.find(fileId) == rankMinTimestampMap.end()) {
        rankMinTimestampMap[fileId] = minTs;
    } else {
        rankMinTimestampMap[fileId] = std::min(rankMinTimestampMap[fileId], minTs);
    }
    minTimestamp = std::min(minTimestamp, rankMinTimestampMap[fileId]);
}
} // end of namespace Timeline
} // end of namespace Module
} // end of namespace Dic

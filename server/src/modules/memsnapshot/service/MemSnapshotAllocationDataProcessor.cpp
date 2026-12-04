/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

#include "MemSnapshotAllocationDataProcessor.h"
#include <algorithm>

namespace Dic::Module::MemSnapshot {
std::vector<Protocol::AllocationRecordDTO> MemSnapshotAllocationDataProcessor::SampleOverview(
    const std::vector<Protocol::AllocationRecordDTO> &points, size_t maxPoints) {
    if (points.size() <= maxPoints) {
        return points;
    }
    if (maxPoints < 4) {
        return {}; // 内部预算必须容纳首尾和至少一组极值。
    }
    const size_t buckets = (maxPoints - 2) / 2;
    std::vector<Protocol::AllocationRecordDTO> sampled;
    sampled.reserve(maxPoints);
    sampled.push_back(points.front());
    const long double span = static_cast<long double>(points.back().timestamp) - points.front().timestamp;
    const auto bucketOf = [&](size_t index) {
        return span <= 0
            ? size_t{0}
            : std::min(buckets - 1,
                  static_cast<size_t>(
                      (static_cast<long double>(points[index].timestamp) - points.front().timestamp) * buckets / span));
    };
    for (size_t begin = 1; begin + 1 < points.size();) {
        size_t end = begin + 1;
        const auto bucket = bucketOf(begin);
        while (end + 1 < points.size() && bucketOf(end) == bucket) {
            ++end;
        }
        size_t low = begin;
        size_t high = begin;
        for (size_t index = begin + 1; index < end; ++index) {
            if (points[index].totalSize < points[low].totalSize) {
                low = index;
            }
            if (points[index].totalSize > points[high].totalSize) {
                high = index;
            }
        }
        sampled.push_back(points[std::min(low, high)]);
        if (low != high) {
            sampled.push_back(points[std::max(low, high)]);
        }
        begin = end;
    }
    sampled.push_back(points.back());
    return sampled;
}

std::vector<Protocol::AllocationRecordDTO> MemSnapshotAllocationDataProcessor::ExtractAllocationTurningPoints(
    const std::vector<Protocol::AllocationRecord> &records) {
    std::vector<Protocol::AllocationRecordDTO> result;
    if (records.empty()) {
        return result;
    }

    std::vector<size_t> turningPointIndices;
    const auto appendTurningPoint = [&turningPointIndices](const size_t index) {
        if (!turningPointIndices.empty() && turningPointIndices.back() == index) {
            return;
        }
        turningPointIndices.emplace_back(index);
    };

    for (size_t start = 0; start < records.size();) {
        size_t end = start;
        while (end + 1 < records.size() && records[end + 1].allocated == records[start].allocated) {
            ++end;
        }
        const bool isEndpoint = start == 0 || end + 1 == records.size();
        const bool isTurningPoint = !isEndpoint &&
            ((records[start].allocated > records[start - 1].allocated &&
                 records[start].allocated > records[end + 1].allocated) ||
                (records[start].allocated < records[start - 1].allocated &&
                    records[start].allocated < records[end + 1].allocated));
        if (isEndpoint || isTurningPoint) {
            appendTurningPoint(start);
            appendTurningPoint(end);
        }
        start = end + 1;
    }

    if (turningPointIndices.size() == 1) {
        result.emplace_back(records.front().timestamp, records.front().allocated);
        return result;
    }

    const int64_t totalTimestampSpan = records.back().timestamp - records.front().timestamp;
    const int64_t maxTimestampGap = std::max<int64_t>(1,
        totalTimestampSpan / MAX_TIMESTAMP_INTERVAL_COUNT +
            (totalTimestampSpan % MAX_TIMESTAMP_INTERVAL_COUNT == 0 ? 0 : 1));
    std::vector<size_t> sampledIndices;
    sampledIndices.reserve(turningPointIndices.size());
    sampledIndices.emplace_back(turningPointIndices.front());
    for (size_t index = 1; index < turningPointIndices.size(); ++index) {
        const size_t nextTurningPoint = turningPointIndices[index];
        size_t candidate = sampledIndices.back() + 1;
        while (candidate < nextTurningPoint &&
            records[nextTurningPoint].timestamp - records[sampledIndices.back()].timestamp > maxTimestampGap) {
            const int64_t targetTimestamp = records[sampledIndices.back()].timestamp + maxTimestampGap;
            size_t insertionIndex = candidate;
            while (insertionIndex + 1 < nextTurningPoint && records[insertionIndex + 1].timestamp <= targetTimestamp) {
                ++insertionIndex;
            }
            sampledIndices.emplace_back(insertionIndex);
            candidate = insertionIndex + 1;
        }
        sampledIndices.emplace_back(nextTurningPoint);
    }

    result.reserve(sampledIndices.size());
    for (size_t index : sampledIndices) {
        result.emplace_back(records[index].timestamp, records[index].allocated);
    }
    return SampleOverview(result);
}

std::vector<Protocol::ReservedRecordDTO> MemSnapshotAllocationDataProcessor::CompressReservedLine(
    const std::vector<Protocol::AllocationRecord> &records) {
    std::vector<Protocol::ReservedRecordDTO> result;
    for (size_t start = 0; start < records.size();) {
        const uint64_t reserved = records[start].reserved;
        size_t end = start;
        while (end + 1 < records.size() && records[end + 1].reserved == reserved) {
            ++end;
        }
        result.emplace_back(records[start].timestamp, reserved);
        if (end != start) {
            result.emplace_back(records[end].timestamp, reserved);
        }
        start = end + 1;
    }
    return result;
}
}

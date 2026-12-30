/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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

#ifndef PROFILER_SERVER_OPERATORDEPTHCALCULATOR_H
#define PROFILER_SERVER_OPERATORDEPTHCALCULATOR_H

#include <cstdint>
#include <deque>
#include <functional>
#include <queue>
#include <vector>

#include "DomainObject.h"

namespace Dic::Module::Timeline {
// 按泳道存储紧凑记录，无需保存分组字符串。
struct LaneInterval {
    uint64_t timestamp, endTime;
    uint32_t id, depth;
    bool operator<(const LaneInterval &other) const {
        return timestamp < other.timestamp || (timestamp == other.timestamp && id < other.id);
    }
};

// Feed intervals in start-time order. Reuse the lowest free depth for adjacent slices.
class LaneDepthAllocator {
  public:
    uint32_t Place(uint64_t start, uint64_t end);
    uint32_t Count() const { return next; }

  private:
    using BusyDepth = std::pair<uint64_t, uint32_t>;
    std::priority_queue<BusyDepth, std::vector<BusyDepth>, std::greater<BusyDepth>> busy;
    std::priority_queue<uint32_t, std::vector<uint32_t>, std::greater<uint32_t>> free;
    uint32_t next = 0;
};

class OperatorDepthCalculator {
  public:
    static uint32_t AssignDepths(std::vector<SliceDomain> &slices);
    static uint32_t AssignDepths(std::deque<LaneInterval> &ordered);
};
}

#endif // PROFILER_SERVER_OPERATORDEPTHCALCULATOR_H

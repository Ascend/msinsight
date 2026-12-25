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

class OperatorDepthCalculator {
  public:
    static uint32_t AssignDepths(std::vector<SliceDomain> &slices);
    static uint32_t AssignDepths(std::deque<LaneInterval> &ordered);
};
}

#endif // PROFILER_SERVER_OPERATORDEPTHCALCULATOR_H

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

#ifndef PROFILER_SERVER_SEGMENTSUMMARYCALCULATOR_H
#define PROFILER_SERVER_SEGMENTSUMMARYCALCULATOR_H

#include "MemSnapshotDefs.h"

namespace Dic::Module::MemSnapshot {
struct SegmentSummary {
    uint64_t segmentSize{0};
    uint64_t allocatedSize{0};
    uint64_t gapSize{0};
    uint64_t blockCount{0};
    uint64_t gapCount{0};
    uint64_t maxGapSize{0};
};

SegmentSummary ComputeSegmentSummary(const Segment &segment);
}

#endif // PROFILER_SERVER_SEGMENTSUMMARYCALCULATOR_H

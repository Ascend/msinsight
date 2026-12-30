/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_FLOW_MATCHER_H
#define MINDSTUDIO_INSIGHT_NSYS_FLOW_MATCHER_H

#include <cstdint>
#include <functional>
#include <vector>

namespace Dic::Module::Timeline {
struct NsysFlowEndpoint {
    uint64_t ownerPid;
    uint64_t correlationId;
    int64_t timestamp;
    uint32_t trackId;
    uint32_t sliceId; // Also the original record order within the report.
};

struct NsysFlowCounts {
    uint64_t matched = 0;
    uint64_t missing = 0;
    uint64_t ambiguous = 0;
    uint64_t beforeHost = 0;
    uint64_t maxDuration = 0;
};

class NsysFlowMatcher {
  public:
    using Visitor = std::function<void(const NsysFlowEndpoint &, const NsysFlowEndpoint &, uint64_t)>;

    void Record(bool host, const NsysFlowEndpoint &endpoint);
    NsysFlowCounts Match(const Visitor &visitor, const std::function<bool()> &cancelled,
        const std::function<void(unsigned int)> &progress = {});

  private:
    std::vector<NsysFlowEndpoint> hosts;
    std::vector<NsysFlowEndpoint> devices;
};
} // namespace Dic::Module::Timeline
#endif

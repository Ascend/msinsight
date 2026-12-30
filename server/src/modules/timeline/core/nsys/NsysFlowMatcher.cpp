/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysFlowMatcher.h"

#include <algorithm>
#include <tuple>
#include "NsysWire.h"

namespace Dic::Module::Timeline {
namespace {
auto Key(const NsysFlowEndpoint &point) { return std::tie(point.ownerPid, point.correlationId); }
}

void NsysFlowMatcher::Record(bool host, const NsysFlowEndpoint &endpoint) {
    (host ? hosts : devices).push_back(endpoint);
}

NsysFlowCounts NsysFlowMatcher::Match(
    const Visitor &visitor, const std::function<bool()> &cancelled, const std::function<void(unsigned int)> &progress) {
    NsysWire::CheckCancelled(cancelled);
    NsysFlowCounts counts;
    if (devices.empty()) {
        return counts;
    }
    uint32_t steps = 0;
    auto check = [&] {
        if (++steps % 65536 == 0) {
            NsysWire::CheckCancelled(cancelled);
        }
    };
    auto less = [&](const NsysFlowEndpoint &a, const NsysFlowEndpoint &b) {
        check();
        return std::tie(a.ownerPid, a.correlationId, a.sliceId) < std::tie(b.ownerPid, b.correlationId, b.sliceId);
    };
    std::sort(hosts.begin(), hosts.end(), less);
    std::sort(devices.begin(), devices.end(), less);
    auto host = hosts.begin();
    for (size_t i = 0; i < devices.size(); ++i) {
        if (i % 4096 == 0) {
            if (progress) {
                progress(static_cast<unsigned int>(100ULL * i / devices.size()));
            }
            NsysWire::CheckCancelled(cancelled);
        }
        const auto &device = devices[i];
        while (host != hosts.end() && Key(*host) < Key(device)) {
            check();
            ++host;
        }
        if (host == hosts.end() || Key(*host) != Key(device)) {
            ++counts.missing;
        } else if (host + 1 != hosts.end() && Key(*(host + 1)) == Key(device)) {
            ++counts.ambiguous;
        } else if (host->timestamp > device.timestamp) {
            ++counts.beforeHost;
        } else {
            visitor(*host, device, ++counts.matched);
            const auto duration = static_cast<uint64_t>(device.timestamp) - static_cast<uint64_t>(host->timestamp);
            counts.maxDuration = std::max(counts.maxDuration, duration);
        }
    }
    if (progress) {
        progress(100);
    }
    NsysWire::CheckCancelled(cancelled);
    return counts;
}
} // namespace Dic::Module::Timeline

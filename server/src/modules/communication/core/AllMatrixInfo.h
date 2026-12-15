/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
#ifndef PROFILER_SERVER_ALLMATRIXINFO_H
#define PROFILER_SERVER_ALLMATRIXINFO_H

#include <cmath>
#include <limits>
#include <map>
#include <set>
#include "ClusterDomainObject.h"
#include "NumberUtil.h"

namespace Dic::Module::Communication {
inline bool AggregateAllMatrixInfo(const std::vector<MatrixInfoDo> &rows, std::vector<MatrixInfoDo> &result) {
    struct Accumulator {
        double size = 0;
        double time = 0;
        std::set<std::string> types;
    };
    std::map<std::pair<int, int>, Accumulator> pairs;
    result.clear();
    for (const auto &row : rows) {
        if (row.opName != "Total Op Info" || !std::isfinite(row.transitSize) || !std::isfinite(row.transitTime) ||
            row.transitSize < 0 || row.transitTime < 0) {
            return false;
        }
        auto &pair = pairs[{row.srcRank, row.dstRank}];
        pair.size += row.transitSize;
        pair.time += row.transitTime;
        pair.types.insert(row.transportType);
    }
    std::vector<MatrixInfoDo> aggregated;
    for (const auto &[ranks, pair] : pairs) {
        const double bandwidth = pair.time > 0 ? pair.size / pair.time : 0;
        // Rounding multiplies by 10^4; reject overflow rather than serialize infinity.
        const double limit = std::numeric_limits<double>::max() / 10000;
        if (!std::isfinite(pair.size) || !std::isfinite(pair.time) || !std::isfinite(bandwidth) || pair.size > limit ||
            pair.time > limit || bandwidth > limit) {
            return false;
        }
        MatrixInfoDo item{ranks.first, ranks.second, pair.types.size() == 1 ? *pair.types.begin() : "Mixed",
            "Total Op Info", NumberUtil::DoubleReservedNDigits(pair.size, 4),
            NumberUtil::DoubleReservedNDigits(pair.time, 4), NumberUtil::DoubleReservedNDigits(bandwidth, 4)};
        item.transportTypes.assign(pair.types.begin(), pair.types.end());
        aggregated.emplace_back(std::move(item));
    }
    result = std::move(aggregated);
    return true;
}
} // namespace Dic::Module::Communication
#endif

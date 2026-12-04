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
#ifndef PROFILER_SERVER_PMU_COUNTER_CALCULATOR_H
#define PROFILER_SERVER_PMU_COUNTER_CALCULATOR_H

#include "PmuCounterTypes.h"
#include <memory>

namespace Dic::Module::Timeline {
class PmuCounterCalculator {
  public:
    PmuCounterCalculator(
        const PmuCounterInfo &counter, const PmuCounterCapabilities &capabilities, const PmuCounterQuery &query);
    ~PmuCounterCalculator();
    PmuCounterCalculator(const PmuCounterCalculator &) = delete;
    PmuCounterCalculator &operator=(const PmuCounterCalculator &) = delete;
    void Consume(const PmuCounterSample &sample);
    PmuCounterResult Finish();
    static PmuCounterResult Calculate(const std::vector<PmuCounterSample> &samples, const PmuCounterInfo &counter,
        const PmuCounterCapabilities &capabilities, const PmuCounterQuery &query);

  private:
    class Impl;
    std::unique_ptr<Impl> impl;
};
}
#endif

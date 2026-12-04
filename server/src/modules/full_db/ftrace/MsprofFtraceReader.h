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
#ifndef PROFILER_SERVER_MSPROFFTRACEREADER_H
#define PROFILER_SERVER_MSPROFFTRACEREADER_H

#include <functional>
#include "MsprofFtraceTypes.h"

namespace Dic::Module::FullDb {

class MsprofFtraceReader {
  public:
    using Consumer = std::function<bool(const MsprofFtraceEvent &)>;
    using Cancelled = std::function<bool()>;

    static MsprofFtraceInspection Inspect(const std::string &path);

    // Only supported scheduling/interrupt tracepoints are decoded. Other source rows remain untouched.
    // All callbacks run synchronously. Returning false stops the read without publishing a partial cache.
    static bool Read(
        const std::string &path, const Consumer &consumer, std::string &error, const Cancelled &cancelled = {});
};

}
#endif

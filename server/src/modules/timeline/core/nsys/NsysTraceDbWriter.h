/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_TRACE_DB_WRITER_H
#define MINDSTUDIO_INSIGHT_NSYS_TRACE_DB_WRITER_H

#include <functional>
#include <string>

namespace Dic::Module::Timeline {
class TextTraceDatabase;

class NsysTraceDbWriter {
  public:
    // The caller owns the empty, private database and publishes it only after depth assignment.
    static bool Write(const std::string &reportPath, TextTraceDatabase &db, const std::function<bool()> &cancelled,
        std::string &error, const std::function<void(unsigned int)> &progress = {});
};
} // namespace Dic::Module::Timeline
#endif

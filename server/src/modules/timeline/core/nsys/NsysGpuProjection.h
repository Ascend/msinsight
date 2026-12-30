/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_GPU_PROJECTION_H
#define MINDSTUDIO_INSIGHT_NSYS_GPU_PROJECTION_H

#include <functional>

namespace Dic::Module {
class Database;
namespace Timeline {
// The writer owns the private transaction and has already indexed the original slices and launch flows.
void BuildNsysGpuProjections(Database &db, const std::function<bool()> &cancelled);
} // namespace Timeline
} // namespace Dic::Module
#endif

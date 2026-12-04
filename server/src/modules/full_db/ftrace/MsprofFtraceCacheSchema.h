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
#ifndef PROFILER_SERVER_MSPROFFTRACECACHESCHEMA_H
#define PROFILER_SERVER_MSPROFFTRACECACHESCHEMA_H
namespace Dic::Module::FullDb {
// An empty table identifies a private adapter cache; only the final row marks it reusable.
inline constexpr const char *MSPROF_FTRACE_CACHE_SCHEMA =
    "CREATE TABLE IF NOT EXISTS msprof_ftrace_cache(fingerprint TEXT,version TEXT,capabilities TEXT)";
}
#endif

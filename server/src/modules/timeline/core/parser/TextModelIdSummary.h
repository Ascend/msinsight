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

#ifndef DIC_TEXT_MODEL_ID_SUMMARY_H
#define DIC_TEXT_MODEL_ID_SUMMARY_H

#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <utility>

namespace Dic::Module {
class Database;
}
namespace Dic::Module::Timeline {
// 不支持的查询计划必须回退到原 SQL。
inline const std::string TEXT_MODEL_ID_SQL =
    "select thread.tid, thread.track_id, slice.args from slice join thread on "
    "slice.track_id = thread.track_id where INSTR(LOWER(slice.args), 'model id') > 0 "
    "and thread.thread_name like 'Stream%' group by thread.track_id;";

bool IsTextModelIdCandidate(std::string_view args);
// 返回 false 表示解析失败，不写入空字符串。
std::pair<bool, std::string> ParseTextModelId(const std::string &args);

class TextModelIdSummary {
  public:
    // 预算只限制可选优化，不限制输入规模。
    static constexpr size_t BUDGET = 4 * 1024 * 1024;
    static bool SupportsLegacySelection(Database &database);
    // 按来源顺序收集，保留每条轨道的首个候选。
    void Observe(uint64_t track, const std::string &args);
    bool Resolve(Database &database, std::map<std::string, std::string> &result) const;
    size_t RetainedBytesEstimate() const { return retainedBytes; }
    uint64_t ParsedCandidates() const { return parsed; }
    bool BudgetExceeded() const { return unsupported; }

  private:
    struct Candidate {
        bool valid;
        std::string model;
    };
    std::map<uint64_t, Candidate> firstByTrack;
    size_t retainedBytes = 0;
    uint64_t parsed = 0;
    bool unsupported = false;
};
}
#endif

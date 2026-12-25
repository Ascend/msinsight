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

#include "TextModelIdSummary.h"
#include <cstring>
#include "Database.h"
#include "JsonUtil.h"
#include "NativeImportBatch.h"

namespace Dic::Module::Timeline {
namespace {
constexpr const char *SUPPORTED_SOURCE =
    "2024-08-13 09:16:08 c9c2ab54ba1f5f46360f1b4f35d849cd3f080e6fc2b6c60e91b16c63f69a1e33";
// 比对实际执行指令，仅归一化根页和结构版本；索引或分组策略变化时回退。
// 建表查询沿用相同的分组取值规则，目标表只影响结果写入。
constexpr const char *EXPECTED_PLAN = R"plan(Init|0|52|0||0
SorterOpen|2|3|0|k(1,B)|0
Integer|0|2|0||0
Null|0|5|5||0
Gosub|4|48|0||0
OpenRead|0|slice|0|8|0
OpenRead|1|thread|0|4|0
Rewind|0|23|0||0
Column|0|7|10||0
Function|0|10|8|lower(1)|0
Function|2|8|7|instr(2)|0
Le|11|22|7||80
Column|0|5|12||0
SeekRowid|1|22|12||0
Column|1|3|14||0
Function|1|13|7|like(2)|0
IfNot|7|22|1||0
Rowid|1|18|0||0
Column|1|1|19||0
Column|0|7|20||0
MakeRecord|18|3|7||0
SorterInsert|2|7|0||0
Next|0|8|0||1
OpenPseudo|3|7|3||0
SorterSort|2|51|0||0
SorterData|2|7|3||0
Column|3|0|6||0
Compare|5|6|1|k(1,B)|0
Jump|29|33|29||0
Move|6|5|1||0
Gosub|3|43|0||0
IfPos|2|51|0||0
Gosub|4|48|0||0
If|1|37|0||0
Column|3|1|15||0
Column|3|0|16||0
Column|3|2|17||0
Integer|1|1|0||0
SorterNext|2|25|0||0
Gosub|3|43|0||0
Goto|0|51|0||0
Integer|1|2|0||0
Return|3|0|0||0
IfPos|1|45|0||0
Return|3|0|0||0
Copy|15|21|2||0
ResultRow|21|3|0||0
Return|3|0|0||0
Null|0|15|17||0
Integer|0|1|0||0
Return|4|0|0||0
Halt|0|0|0||0
Transaction|0|0|schema|0|1
String8|0|9|0|model id|0
Integer|0|11|0||0
String8|0|13|0|Stream%|0
Goto|0|1|0||0
)plan";
}

bool IsTextModelIdCandidate(std::string_view args) {
    // 按 SQLite 的 ASCII 小写规则匹配，保留内嵌空字符。
    constexpr std::string_view needle = "model id";
    for (size_t i = 0; i + needle.size() <= args.size(); ++i) {
        if ((static_cast<unsigned char>(args[i]) | 0x20) != 'm') {
            continue;
        }
        size_t j = 1;
        for (; j < needle.size(); ++j) {
            const auto c = static_cast<unsigned char>(args[i + j]);
            if ((needle[j] == ' ' ? c : (c | 0x20)) != static_cast<unsigned char>(needle[j])) {
                break;
            }
        }
        if (j == needle.size()) {
            return true;
        }
    }
    return false;
}

std::pair<bool, std::string> ParseTextModelId(const std::string &args) {
    std::string error;
    auto json = JsonUtil::TryParse(args, error);
    if (!json.has_value() || !error.empty()) {
        return {false, {}};
    }
    std::string model;
    if (JsonUtil::IsJsonKeyValid(*json, "Model Id")) {
        model = JsonUtil::GetString(*json, "Model Id");
    }
    if (JsonUtil::IsJsonKeyValid(*json, "model id")) {
        model = JsonUtil::GetString(*json, "model id");
    }
    return {true, std::move(model)};
}

void NativeImportBatch::CollectModelCandidates() {
    if (modelCandidatesCollected) {
        return;
    }
    for (size_t i = 0; i < events.size(); ++i) {
        const auto *slice = std::get_if<Trace::Slice>(&events[i]);
        if (slice && slice->args && IsTextModelIdCandidate(*slice->args)) {
            modelCandidates.emplace_back(i);
        }
    }
    modelCandidatesCollected = true;
}

bool TextModelIdSummary::SupportsLegacySelection(Database &database) {
    if (std::strcmp(sqlite3_sourceid(), SUPPORTED_SOURCE) != 0) {
        return false;
    }
    auto threads = database.CreatPreparedStatement("PRAGMA threads");
    auto row = threads == nullptr ? nullptr : threads->ExecuteQuery();
    if (row == nullptr || !row->Next() || row->GetInt32(0) != 0) {
        return false;
    }
    auto roots = database.CreatPreparedStatement(
        "SELECT name,rootpage FROM sqlite_master WHERE type='table' AND name IN ('slice','thread')");
    auto tables = roots == nullptr ? nullptr : roots->ExecuteQuery();
    std::map<std::string, std::string> pages;
    if (tables == nullptr) {
        return false;
    }
    while (tables->Next()) {
        pages[tables->GetString(0)] = tables->GetString(1);
    }
    if (tables->GetErrorCode() != SQLITE_DONE || pages.size() != 2) {
        return false;
    }
    auto explain = database.CreatPreparedStatement("EXPLAIN " + TEXT_MODEL_ID_SQL);
    auto plan = explain == nullptr ? nullptr : explain->ExecuteQuery();
    if (plan == nullptr) {
        return false;
    }
    std::string actual;
    while (plan->Next()) {
        const auto op = plan->GetString(1);
        auto p2 = plan->GetString(3);
        auto p3 = plan->GetString(4);
        if (op == "OpenRead") {
            const auto table = plan->GetInt32(2) == 0 ? "slice" : "thread";
            if (p2 != pages[table]) {
                return false;
            }
            p2 = table;
        }
        if (op == "Transaction") {
            p3 = "schema";
        }
        actual += op + "|" + plan->GetString(2) + "|" + p2 + "|" + p3 + "|" + plan->GetString(5) + "|" +
            plan->GetString(6) + "\n";
    }
    return plan->GetErrorCode() == SQLITE_DONE && actual == EXPECTED_PLAN;
}

void TextModelIdSummary::Observe(uint64_t track, const std::string &args) {
    if (unsupported || firstByTrack.count(track)) {
        return;
    }
    if (args.size() > BUDGET || retainedBytes + sizeof(Candidate) + 64 > BUDGET) {
        unsupported = true;
        firstByTrack.clear();
        return;
    }
    ++parsed;
    auto result = ParseTextModelId(args);
    retainedBytes += sizeof(Candidate) + 64 + result.second.capacity(); // 节点开销估算
    if (retainedBytes > BUDGET) {
        unsupported = true;
        firstByTrack.clear();
        return;
    }
    firstByTrack.emplace(track, Candidate{result.first, std::move(result.second)});
}

bool TextModelIdSummary::Resolve(Database &database, std::map<std::string, std::string> &result) const {
    if (unsupported || !SupportsLegacySelection(database)) {
        return false;
    }
    // 按最终元数据执行 LIKE，按轨道顺序覆盖同名线程，跳过解析失败的记录。
    auto stmt = database.CreatPreparedStatement(
        "SELECT track_id,tid FROM thread WHERE thread_name like 'Stream%' ORDER BY track_id");
    auto rows = stmt == nullptr ? nullptr : stmt->ExecuteQuery();
    if (rows == nullptr) {
        return false;
    }
    std::map<std::string, std::string> resolved;
    while (rows->Next()) {
        auto candidate = firstByTrack.find(rows->GetUint64(0));
        if (candidate != firstByTrack.end() && candidate->second.valid) {
            resolved[rows->GetString(1)] = candidate->second.model;
        }
    }
    if (rows->GetErrorCode() != SQLITE_DONE) {
        return false;
    }
    result = std::move(resolved);
    return true;
}
}

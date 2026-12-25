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

#ifndef DIC_IMPORT_NUMERIC_SORTER_H
#define DIC_IMPORT_NUMERIC_SORTER_H

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <limits>
#include <memory>
#include <queue>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace Dic::Module::Timeline {
// 按定长数值记录分段排序和归并，临时目录及清理由调用方负责。
template <typename Record, typename Less> class ImportNumericSorter {
    static_assert(std::is_trivially_copyable_v<Record>);

  public:
    using OpenFile = std::function<FILE *(const std::string &, const char *)>;
    using RemoveFile = std::function<void(const std::string &)>;
    using Visitor = std::function<bool(const Record &)>;
    ImportNumericSorter(size_t byteBudget, std::string prefix, OpenFile open, RemoveFile remove = {})
        : limit(std::max(size_t(1), byteBudget / sizeof(Record))), prefix(std::move(prefix)), open(std::move(open)),
          remove(std::move(remove)) {}

    bool Append(const Record &record) {
        if (finished || failed || count == UINT64_MAX) {
            return false;
        }
        if (records.empty() && records.capacity() == 0) {
            records.reserve(limit);
        }
        if (records.size() == limit && !Flush()) {
            return false;
        }
        records.emplace_back(record);
        ++count;
        return true;
    }

    bool ForEach(const Visitor &visitor) {
        if (finished || failed) {
            return false;
        }
        finished = true;
        if (runs.empty()) {
            std::sort(records.begin(), records.end(), Less{});
            for (const auto &record : records) {
                if (!visitor(record)) {
                    return false;
                }
            }
            return true;
        }
        if (!Flush()) {
            return false;
        }
        // 打开归并读句柄前释放排序缓冲。
        std::vector<Record>().swap(records);
        while (runs.size() > FAN_IN) {
            std::vector<Run> next;
            for (size_t first = 0; first < runs.size(); first += FAN_IN) {
                const size_t last = std::min(runs.size(), first + FAN_IN);
                Run target{NextName(), 0};
                for (size_t i = first; i < last; ++i) {
                    if (target.count > UINT64_MAX - runs[i].count) {
                        return false;
                    }
                    target.count += runs[i].count;
                }
                File output(open(target.name, "wb"), fclose);
                if (!output || fwrite(&target.count, sizeof(target.count), 1, output.get()) != 1 ||
                    !Merge(first, last,
                        [&](const Record &record) { return fwrite(&record, sizeof(record), 1, output.get()) == 1; }) ||
                    fflush(output.get()) != 0) {
                    return false;
                }
                output.reset();
                if (remove) {
                    for (size_t i = first; i < last; ++i) {
                        remove(runs[i].name);
                    }
                }
                next.emplace_back(std::move(target));
            }
            runs = std::move(next);
        }
        return Merge(0, runs.size(), visitor);
    }

    uint64_t Count() const { return count; }
    uint64_t SpillRuns() const { return serial; }
    size_t ResidentCapacityBytes() const { return records.capacity() * sizeof(Record); }

  private:
    using File = std::unique_ptr<FILE, decltype(&fclose)>;
    struct Run {
        std::string name;
        uint64_t count;
    };
    struct Reader {
        File file{nullptr, fclose};
        uint64_t remaining = 0;
        Record head{};
    };
    struct Node {
        Record record;
        size_t reader;
    };
    struct Later {
        bool operator()(const Node &a, const Node &b) const { return Less{}(b.record, a.record); }
    };
    static constexpr size_t FAN_IN = 32;
    size_t limit;
    std::string prefix;
    OpenFile open;
    RemoveFile remove;
    std::vector<Record> records;
    std::vector<Run> runs;
    uint64_t count = 0;
    uint64_t serial = 0;
    bool finished = false;
    bool failed = false;

    std::string NextName() { return prefix + "-" + std::to_string(serial++) + ".bin"; }
    bool Flush() {
        if (records.empty()) {
            return true;
        }
        std::sort(records.begin(), records.end(), Less{});
        Run run{NextName(), static_cast<uint64_t>(records.size())};
        File file(open(run.name, "wb"), fclose);
        if (!file || fwrite(&run.count, sizeof(run.count), 1, file.get()) != 1 ||
            fwrite(records.data(), sizeof(Record), records.size(), file.get()) != records.size() ||
            fflush(file.get()) != 0) {
            failed = true;
            return false;
        }
        runs.emplace_back(std::move(run));
        records.clear();
        return true;
    }
    bool Merge(size_t first, size_t last, const Visitor &visitor) {
        std::vector<Reader> readers(last - first);
        std::priority_queue<Node, std::vector<Node>, Later> heads;
        for (size_t i = first; i < last; ++i) {
            auto &reader = readers[i - first];
            reader.file.reset(open(runs[i].name, "rb"));
            if (!reader.file || fread(&reader.remaining, sizeof(reader.remaining), 1, reader.file.get()) != 1 ||
                reader.remaining != runs[i].count || reader.remaining == 0 ||
                fread(&reader.head, sizeof(Record), 1, reader.file.get()) != 1) {
                return false;
            }
            --reader.remaining;
            heads.push({reader.head, i - first});
        }
        while (!heads.empty()) {
            const Node node = heads.top();
            heads.pop();
            if (!visitor(node.record)) {
                return false;
            }
            auto &reader = readers[node.reader];
            if (reader.remaining != 0) {
                if (fread(&reader.head, sizeof(Record), 1, reader.file.get()) != 1 ||
                    Less{}(reader.head, node.record)) {
                    return false;
                }
                --reader.remaining;
                heads.push({reader.head, node.reader});
            } else if (fgetc(reader.file.get()) != EOF || ferror(reader.file.get())) {
                return false; // 拒绝截断、尾部多余数据和乱序分段。
            }
        }
        return true;
    }
};
}
#endif

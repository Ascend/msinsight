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

#ifndef DIC_NATIVE_IMPORT_BATCH_H
#define DIC_NATIVE_IMPORT_BATCH_H

#include <variant>
#include <type_traits>
#include <utility>
#include <vector>
#include "EventDef.h"

namespace Dic::Module::Timeline {
using NativeImportEvent = std::variant<Trace::Slice, Trace::Flow, Trace::Counter, Trace::MetaData>;
static_assert(
    std::is_nothrow_move_constructible_v<NativeImportEvent> && std::is_nothrow_move_assignable_v<NativeImportEvent>,
    "Native vector relocation must transfer owned event payloads, not copy them.");

inline size_t NativeEventStringBytes(const Trace::Slice &s) {
    return s.type.capacity() + s.pid.capacity() + s.tid.capacity() + s.name.capacity() + s.processName.capacity() +
        s.threadName.capacity() + s.cname.capacity() + s.flagId.capacity() + s.groupId.capacity() +
        (s.cat ? s.cat->capacity() : 0) + (s.args ? s.args->capacity() : 0);
}
inline size_t NativeEventStringBytes(const Trace::Flow &s) {
    return s.type.capacity() + s.pid.capacity() + s.tid.capacity() + s.name.capacity() + s.flowId.capacity() +
        (s.cat ? s.cat->capacity() : 0);
}
inline size_t NativeEventStringBytes(const Trace::Counter &s) {
    return s.type.capacity() + s.pid.capacity() + s.tid.capacity() + s.name.capacity() + s.args.capacity() +
        (s.cat ? s.cat->capacity() : 0);
}
inline size_t NativeEventStringBytes(const Trace::MetaData &s) {
    return s.type.capacity() + s.pid.capacity() + s.tid.capacity() + s.name.capacity() + s.args.name.capacity() +
        s.args.labels.capacity();
}
struct NativeImportBatch {
    static constexpr size_t ROWS = 1000;
    static constexpr size_t BYTES = 4 * 1024 * 1024;
    std::vector<NativeImportEvent> events;
    // 仅保存批内索引，写线程按分片和事件顺序消费。
    std::vector<size_t> modelCandidates;
    bool modelCandidatesCollected = false;
    void CollectModelCandidates();
    size_t stringBytes = 0;
    size_t Bytes() const {
        return events.capacity() * sizeof(NativeImportEvent) + stringBytes +
            modelCandidates.capacity() * sizeof(size_t);
    }
    template <typename T> void Append(T &&event) {
        stringBytes += NativeEventStringBytes(event);
        events.emplace_back(std::forward<T>(event));
    }
};
}
#endif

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

#ifndef DIC_IMPORT_MEMORY_BUDGET_H
#define DIC_IMPORT_MEMORY_BUDGET_H

#include <algorithm>
#include <atomic>
#include <cstdint>
#include "SystemUtil.h"

namespace Dic::Module::Timeline {
// 同一进程的写入任务共享预算，避免解码线程等待其他卡释放内存。
class ImportMemoryBudget {
  public:
    static constexpr uint64_t MIB = 1024 * 1024;
    static uint64_t Headroom() {
#ifdef _WIN32
        MEMORYSTATUSEX status{};
        status.dwLength = sizeof(status);
        if (!GlobalMemoryStatusEx(&status)) {
            return 0;
        }
        return std::min(status.ullAvailPhys, status.ullAvailPageFile);
#else
        return Dic::SystemUtil::GetAvailablePhysicalMemoryBytes();
#endif
    }
    // DB 缓冲区按实际需求预留，排序申请失败时仍为深度回填保留空间。
    ImportMemoryBudget(uint64_t available, uint64_t requested) {
        const auto limit = std::min<uint64_t>(available / 8, 1024 * MIB);
        auto used = reserved.load();
        do {
            if (used >= limit || requested > limit - used) {
                return;
            }
        } while (!reserved.compare_exchange_weak(used, used + requested));
        charge = numericBytes = requested;
    }
    ImportMemoryBudget(uint64_t available, uint64_t requested, bool defaultCache, bool prefetch = false) {
        const auto limit = std::min<uint64_t>(available / 8, 1024 * MIB);
        auto used = reserved.load();
        do {
            const auto remaining = limit > used ? limit - used : 0;
            // 纠错排序使用数值排序一半的预算；内存紧张时提前溢写。
            numericBytes = std::min(requested, std::max(8 * MIB, remaining * 2 / 3));
            const auto sortBytes = numericBytes + numericBytes / 2;
            cacheKiB = 0;
            if (defaultCache && available >= 8192 * MIB && remaining > sortBytes) {
                const auto bytes = std::min({available / 32, 512 * MIB, remaining - sortBytes});
                if (bytes >= 2 * MIB) {
                    cacheKiB = bytes / 1024;
                }
            }
            charge = sortBytes + cacheKiB * 1024;
            // 预取只用排序和 SQLite 预留后的剩余空间。
            prefetchBytes =
                prefetch && available >= 8192 * MIB && remaining > charge ? std::min(remaining - charge, 128 * MIB) : 0;
            charge += prefetchBytes;
        } while (!reserved.compare_exchange_weak(used, used + charge));
    }
    ~ImportMemoryBudget() { reserved.fetch_sub(charge); }
    ImportMemoryBudget(const ImportMemoryBudget &) = delete;
    ImportMemoryBudget &operator=(const ImportMemoryBudget &) = delete;

    uint64_t numericBytes = 0;
    uint64_t cacheKiB = 0;
    uint64_t prefetchBytes = 0;

  private:
    inline static std::atomic<uint64_t> reserved{0};
    uint64_t charge = 0;
};
}
#endif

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

#include "ImportSourceFingerprint.h"
#include <algorithm>
#include <array>
#include <cstdint>
#include <filesystem>
#include <sstream>
#include "FileUtil.h"

namespace Dic::Module::Timeline {
std::string ComputeImportSourceFingerprint(const std::vector<std::string> &paths) {
    std::vector<std::string> sorted(paths);
    std::sort(sorted.begin(), sorted.end());
    if (sorted.empty()) {
        return {};
    }
    std::ostringstream fingerprint;
    fingerprint << "trace-source-v1:";
    for (const auto &path : sorted) {
        std::error_code error;
        const auto native = std::filesystem::u8path(FileUtil::ConvertToLongPath(path));
        const auto size = std::filesystem::file_size(native, error);
        if (error) {
            return {};
        }
        const auto modified = std::filesystem::last_write_time(native, error);
        if (error) {
            return {};
        }
        auto input = FileUtil::OpenRead(path, std::ios::in | std::ios::binary);
        if (!input) {
            return {};
        }
        std::array<char, 4096> bytes{};
        uint64_t hash = 14695981039346656037ULL;
        for (uint64_t offset : {uint64_t(0), size > bytes.size() ? size - bytes.size() : uint64_t(0)}) {
            input.clear();
            input.seekg(static_cast<std::streamoff>(offset));
            input.read(bytes.data(), static_cast<std::streamsize>(std::min<uint64_t>(size - offset, bytes.size())));
            if (input.bad() ||
                static_cast<uint64_t>(input.gcount()) != std::min<uint64_t>(size - offset, bytes.size())) {
                return {};
            }
            for (std::streamsize i = 0; i < input.gcount(); ++i) {
                hash = (hash ^ static_cast<unsigned char>(bytes[static_cast<size_t>(i)])) * 1099511628211ULL;
            }
        }
        const auto afterSize = std::filesystem::file_size(native, error);
        if (error || afterSize != size || std::filesystem::last_write_time(native, error) != modified || error) {
            return {};
        }
        // libc++ 的文件时间可能为 128 位，不能直接写入输出流。
        const auto ticks = modified.time_since_epoch().count();
        if (ticks < INT64_MIN || ticks > INT64_MAX) {
            return {};
        }
        fingerprint << path.size() << ':' << path << ':' << size << ':' << static_cast<int64_t>(ticks) << ':' << hash
                    << ';';
    }
    return fingerprint.str();
}
}

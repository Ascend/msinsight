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
#include <cerrno>
#include <cstdint>
#include <filesystem>
#include <sstream>
#include "FileUtil.h"
#include "ServerLog.h"

namespace Dic::Module::Timeline {
namespace {
using Server::ServerLog;

struct SourceMetadata {
    uint64_t size = 0;
    int64_t modified = 0;
};

bool ReadSourceMetadata(const std::string &path, SourceMetadata &metadata) {
#ifdef _WIN32
    // MinGW filesystem queries use _wstat64, which can reject extended paths on Windows 10.
    const auto native = FileUtil::ConvertToLongPathW(path);
    WIN32_FILE_ATTRIBUTE_DATA data{};
    if (!GetFileAttributesExW(native.c_str(), GetFileExInfoStandard, &data)) {
        const auto error = GetLastError();
        ServerLog::Error("Import fingerprint: GetFileAttributesExW failed, error:", error, ", path:", path);
        return false;
    }
    if ((data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
        ServerLog::Error("Import fingerprint: expected a file, got directory:", path);
        return false;
    }
    metadata.size = (static_cast<uint64_t>(data.nFileSizeHigh) << 32) | data.nFileSizeLow;
    const auto &time = data.ftLastWriteTime;
    metadata.modified = static_cast<int64_t>((static_cast<uint64_t>(time.dwHighDateTime) << 32) | time.dwLowDateTime);
#else
    std::error_code error;
    const auto native = std::filesystem::u8path(FileUtil::ConvertToLongPath(path));
    metadata.size = std::filesystem::file_size(native, error);
    if (error) {
        ServerLog::Error("Import fingerprint: file_size failed, error:", error.value(), ", path:", path);
        return false;
    }
    const auto modified = std::filesystem::last_write_time(native, error);
    if (error) {
        ServerLog::Error("Import fingerprint: last_write_time failed, error:", error.value(), ", path:", path);
        return false;
    }
    // libc++ may use a 128-bit file clock.
    const auto ticks = modified.time_since_epoch().count();
    if (ticks < INT64_MIN || ticks > INT64_MAX) {
        ServerLog::Error("Import fingerprint: modification time out of range, path:", path);
        return false;
    }
    metadata.modified = static_cast<int64_t>(ticks);
#endif
    return true;
}

bool GetFingerprintTicks(const SourceMetadata &metadata, int64_t &ticks) {
#if defined(_WIN32) && defined(__GLIBCXX__)
    // Preserve trace-source-v1: MinGW stat reports whole seconds, libstdc++ file_clock uses ns since 2174.
    constexpr int64_t fileTimeTicksPerSecond = 10000000;
    constexpr int64_t unixEpochSeconds = 11644473600;
    constexpr int64_t fileClockEpochSeconds = 6437664000;
    constexpr int64_t nanosPerSecond = 1000000000;
    const auto seconds = metadata.modified / fileTimeTicksPerSecond - unixEpochSeconds - fileClockEpochSeconds;
    if (seconds < INT64_MIN / nanosPerSecond || seconds > INT64_MAX / nanosPerSecond) {
        return false;
    }
    ticks = seconds * nanosPerSecond;
#else
    ticks = metadata.modified;
#endif
    return true;
}
}

std::string ComputeImportSourceFingerprint(const std::vector<std::string> &paths) {
    std::vector<std::string> sorted(paths);
    std::sort(sorted.begin(), sorted.end());
    if (sorted.empty()) {
        ServerLog::Error("Import fingerprint: no source files.");
        return {};
    }
    std::ostringstream fingerprint;
    fingerprint << "trace-source-v1:";
    for (const auto &path : sorted) {
        SourceMetadata before;
        if (!ReadSourceMetadata(path, before)) {
            return {};
        }
        const auto size = before.size;
        auto input = FileUtil::OpenRead(path, std::ios::in | std::ios::binary);
        if (!input) {
            ServerLog::Error("Import fingerprint: open failed, errno:", errno, ", path:", path);
            return {};
        }
        std::array<char, 4096> bytes{};
        uint64_t hash = 14695981039346656037ULL;
        for (uint64_t offset : {uint64_t(0), size > bytes.size() ? size - bytes.size() : uint64_t(0)}) {
            input.clear();
            input.seekg(static_cast<std::streamoff>(offset));
            if (!input) {
                ServerLog::Error("Import fingerprint: seek failed, offset:", offset, ", path:", path);
                return {};
            }
            const auto count = static_cast<std::streamsize>(std::min<uint64_t>(size - offset, bytes.size()));
            input.read(bytes.data(), count);
            if (input.bad() || input.gcount() != count) {
                ServerLog::Error("Import fingerprint: read failed, offset:", offset, ", expected:", count,
                    ", actual:", input.gcount(), ", path:", path);
                return {};
            }
            for (std::streamsize i = 0; i < input.gcount(); ++i) {
                hash = (hash ^ static_cast<unsigned char>(bytes[static_cast<size_t>(i)])) * 1099511628211ULL;
            }
        }
        SourceMetadata after;
        if (!ReadSourceMetadata(path, after)) {
            return {};
        }
        if (after.size != size || after.modified != before.modified) {
            ServerLog::Error("Import fingerprint: source changed while sampling, path:", path);
            return {};
        }
        int64_t ticks;
        if (!GetFingerprintTicks(before, ticks)) {
            ServerLog::Error("Import fingerprint: modification time out of range, path:", path);
            return {};
        }
        fingerprint << path.size() << ':' << path << ':' << size << ':' << ticks << ':' << hash << ';';
    }
    return fingerprint.str();
}
}

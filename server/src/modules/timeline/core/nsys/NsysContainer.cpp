/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysContainer.h"

#include <algorithm>
#include "FileUtil.h"

namespace Dic::Module::Timeline {
using namespace NsysWire;

namespace {
constexpr uint64_t MIB = 1024 * 1024;
constexpr Bytes HEADER = "NVIDIA Tegra Profiler Report ";
constexpr Bytes FOOTER = "U3w[END]";
constexpr Bytes RAW_HEADER = "QDTEXT00";
constexpr uint64_t EVENT_BLOCK_LIMIT = 64 * MIB;
constexpr uint64_t STRING_BLOCK_LIMIT = 512 * MIB; // The perf_compile dictionary expands to 289 MB.

uint64_t LittleEndian64(Bytes bytes) {
    uint64_t result = 0;
    for (size_t i = 0; i < 8; ++i) {
        result |= static_cast<uint64_t>(static_cast<uint8_t>(bytes[i])) << (8 * i);
    }
    return result;
}

std::string ReportVersion(Bytes prefix) {
    Check(prefix.substr(0, HEADER.size()) == HEADER, "Missing Nsight Systems report header");
    prefix.remove_prefix(HEADER.size());
    size_t end = 0;
    for (size_t component = 0; component < 3; ++component) {
        const auto start = end;
        end = prefix.find_first_not_of("0123456789", start);
        if (end == Bytes::npos || end == start || prefix[end] != '@') {
            return {};
        }
        ++end;
    }
    --end;
    std::string version(prefix.substr(0, end));
    std::replace(version.begin(), version.end(), '@', '.');
    return version;
}
} // namespace

NsysContainer::NsysContainer(const std::string &path, const Cancel &isCancelled)
    : file(FileUtil::OpenRead(path, std::ios::binary | std::ios::ate)), cancel(isCancelled) {
    Check(file.good(), "Cannot open Nsight Systems report");
    const auto end = file.tellg();
    Check(end >= 64, "Truncated Nsight Systems report");
    fileSize = static_cast<uint64_t>(end);
}

void NsysContainer::Seek(uint64_t offset) {
    Check(offset <= fileSize, "Section offset outside report");
    file.seekg(static_cast<std::streamoff>(offset));
    Check(file.good(), "Cannot seek inside Nsight Systems report");
    position = offset;
}

std::string NsysContainer::Read(uint64_t size, uint64_t limit) {
    Check(position <= limit && size <= limit - position, "Read exceeds Nsight Systems section");
    std::string result(static_cast<size_t>(size), '\0');
    size_t done = 0;
    while (done < result.size()) {
        CheckCancelled(cancel);
        const auto chunk = std::min<size_t>(MIB, result.size() - done);
        file.read(result.data() + done, static_cast<std::streamsize>(chunk));
        Check(file.good(), "Truncated Nsight Systems section");
        done += chunk;
    }
    position += size;
    return result;
}

uint64_t NsysContainer::Length(uint64_t limit) {
    uint64_t value = 0;
    for (uint32_t shift = 0; shift < 64; shift += 7) {
        Check(position < limit, "Truncated Nsight Systems length");
        int byte = file.get();
        Check(byte >= 0 && (shift != 63 || byte <= 1), "Invalid Nsight Systems length");
        ++position;
        value |= static_cast<uint64_t>(byte & 0x7f) << shift;
        if (byte < 0x80) {
            return value;
        }
    }
    throw std::runtime_error("Overflow in Nsight Systems length");
}

void NsysContainer::Directory(Bytes directory, uint64_t end) {
    while (!directory.empty()) {
        auto entry = Next(directory);
        if (entry.id != 1 || entry.wire != 2) {
            continue;
        }
        Bytes name;
        Range range;
        auto row = entry.bytes;
        while (!row.empty()) {
            auto column = Next(row);
            if (column.id == 1 && column.wire == 2) {
                name = column.bytes;
            } else if (column.id == 2 && column.wire == 0) {
                range.start = column.value;
            } else if (column.id == 3 && column.wire == 0) {
                range.size = column.value;
            }
        }
        Check(range.start <= end && range.size <= end - range.start, "Report section outside directory bounds");
        if (name == "Raw Sampling Data") {
            Check(raw.size == 0 && range.size != 0, "Invalid raw sampling section");
            raw = range;
        } else if (name == "Sampling Data Offsets") {
            Check(index.size == 0 && range.size != 0, "Invalid sampling index section");
            index = range;
        }
    }
    Check(raw.size > RAW_HEADER.size() && index.size != 0 && index.size <= MIB, "Missing or invalid sampling index");
    Check(
        raw.start + raw.size <= index.start || index.start + index.size <= raw.start, "Overlapping sampling sections");
}

void NsysContainer::Open(std::string &version) {
    Seek(0);
    version = ReportVersion(Read(60, fileSize));
    const uint64_t footerOffset = fileSize - 16;
    Seek(footerOffset);
    const auto footer = Read(16, fileSize);
    Check(Bytes(footer).substr(8) == FOOTER, "Invalid report trailer");
    const auto directory = LittleEndian64(footer);
    Check(directory < footerOffset && footerOffset - directory <= MIB, "Invalid report directory location");
    Seek(directory);
    Directory(Read(footerOffset - directory, footerOffset), directory);

    Seek(index.start);
    const auto indexData = Read(index.size, index.start + index.size);
    Bytes offsets(indexData);
    Bytes codec;
    uint64_t relativeStrings = 0;
    while (!offsets.empty()) {
        auto field = Next(offsets);
        if (field.id == 1 && field.wire == 2) {
            codec = field.bytes;
        } else if (field.id == 2 && field.wire == 0) {
            relativeStrings = field.value;
        }
    }
    Check(codec == "lz4", "Unsupported Nsight Systems compression");
    Check(relativeStrings > 0 && relativeStrings < raw.size - RAW_HEADER.size(), "Invalid string dictionary offset");
    stringsBegin = raw.start + RAW_HEADER.size() + relativeStrings;
    Seek(raw.start);
    Check(Read(RAW_HEADER.size(), stringsBegin) == RAW_HEADER, "Unsupported raw sampling layout");
    // The two length-delimited records preceding activity blocks describe the capture and stream metadata.
    for (size_t i = 0; i < 2; ++i) {
        auto length = Length(stringsBegin);
        Check(length <= stringsBegin - position, "Invalid sampling metadata length");
        Seek(position + length);
    }
    eventsBegin = position;
    // The single dictionary block can be followed by uncompressed capture metadata.
    Seek(stringsBegin);
    dictionary = ReadBlockSize(raw.start + raw.size, STRING_BLOCK_LIMIT);
    dictionaryData = position;
}

NsysContainer::BlockSize NsysContainer::ReadBlockSize(uint64_t limit, uint64_t budget) {
    CheckCancelled(cancel);
    const auto compressed = Length(limit);
    const auto expanded = Length(limit);
    // LZ4 literals require at most one extension byte per 255 bytes, plus a small fixed overhead.
    Check(expanded != 0 && expanded <= budget && compressed != 0 && compressed <= expanded + expanded / 255 + 16 &&
            expanded <= 255 * compressed + 16,
        "Invalid or unsupported LZ4 block size");
    Check(compressed <= limit - position, "Truncated LZ4 block");
    return {compressed, expanded};
}

std::string NsysContainer::Strings() {
    Seek(dictionaryData);
    return UnpackLz4(Read(dictionary.compressed, raw.start + raw.size), dictionary.expanded, cancel);
}

std::string NsysContainer::ThreadNameRecord() {
    const auto end = raw.start + raw.size;
    Seek(dictionaryData + dictionary.compressed);
    if (position == end) {
        return {};
    }
    const auto size = Length(end);
    return size <= 4 * MIB && size <= end - position ? Read(size, end) : std::string{};
}

void NsysContainer::Events(const std::function<void(Bytes, double)> &onBlock) {
    Seek(eventsBegin);
    while (position < stringsBegin) {
        try {
            auto size = ReadBlockSize(stringsBegin, EVENT_BLOCK_LIMIT);
            auto block = UnpackLz4(Read(size.compressed, stringsBegin), size.expanded, cancel);
            const double fraction = static_cast<double>(position - eventsBegin) / (stringsBegin - eventsBegin);
            onBlock(block, fraction);
        } catch (const std::exception &e) {
            throw std::runtime_error("Activity block near byte " + std::to_string(position) + ": " + e.what());
        }
    }
}
} // namespace Dic::Module::Timeline

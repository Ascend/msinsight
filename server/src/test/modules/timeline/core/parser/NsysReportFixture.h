/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_NSYS_REPORT_FIXTURE_H
#define MINDSTUDIO_NSYS_REPORT_FIXTURE_H

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <random>
#include <string>
#include <gtest/gtest.h>

namespace Dic::Module::Timeline::NsysTest {
constexpr uint64_t PID = 281477677842432ULL;
constexpr uint64_t TID = PID + 161;
constexpr uint64_t KERNEL_START = 32207956360ULL;
constexpr uint64_t KERNEL_END = 32207958024ULL;

inline std::string Var(uint64_t n) {
    std::string data;
    while (n >= 128) {
        data.push_back(static_cast<char>((n & 127) | 128));
        n >>= 7;
    }
    data.push_back(static_cast<char>(n));
    return data;
}

inline std::string Number(uint32_t tag, uint64_t value) { return Var(tag * 8) + Var(value); }

inline std::string Message(const std::string &bytes) { return Var(bytes.size()) + bytes; }

inline std::string Blob(uint32_t tag, const std::string &bytes) { return Var(tag * 8 + 2) + Message(bytes); }

inline std::string Envelope(uint64_t type, uint32_t payloadTag, const std::string &fields) {
    return Blob(1, Number(1, type) + Blob(payloadTag, fields));
}

inline std::string Block(const std::string &raw) {
    std::string packed;
    auto length = raw.size();
    packed.push_back(static_cast<char>(std::min<size_t>(length, 15) << 4));
    if (length >= 15) {
        length -= 15;
        while (length >= 255) {
            packed.push_back(static_cast<char>(255));
            length -= 255;
        }
        packed.push_back(static_cast<char>(length));
    }
    packed += raw;
    return Var(packed.size()) + Var(raw.size()) + packed;
}

inline std::string Events() {
    const std::string api = Number(1, KERNEL_START - 100) + Number(2, KERNEL_START + 10) + Number(3, 146) +
        Number(6, 1) + Number(7, 0) + Number(8, 0) + Number(13, TID);
    const std::string device =
        Number(1, KERNEL_START) + Number(2, KERNEL_END) + Number(4, 0) + Number(5, 1) + Number(6, 7) + Number(8, PID);
    return Envelope(48, 108, api) +
        Envelope(79, 107, device + Number(3, 146) + Blob(101, Number(1, 2) + Number(2, 1) + Number(13, 128))) +
        Envelope(80, 107, device + Blob(102, Number(1, 64) + Number(2, 1))) +
        Envelope(80, 107, device + Blob(103, Number(1, 128) + Number(2, 17))) +
        Envelope(106, 107, device + Blob(105, Number(4, 3))) + Envelope(113, 108, api);
}

// Build the file independently of the reader, including a real little-endian footer offset.
inline std::string Report(const std::string &eventBlock, const std::string &codec = "lz4",
    const std::string &version = "2025@5@1", const std::string &trailer = {}, const std::string &moreStrings = {}) {
    std::string header = "NVIDIA Tegra Profiler Report " + version + "@121-255136380782v0.";
    std::string raw = std::string("QDTEXT00") + Message("") + Message("") + eventBlock;
    std::string index = Blob(1, codec) + Number(2, raw.size() - 8);
    raw += Block(Message(Blob(1, "cudaLaunchKernel_v7000") + Blob(1, "vectorized_elementwise_kernel") +
        Blob(1, "full kernel name") + moreStrings));
    raw += trailer;
    auto entry = [](const char *name, size_t offset, size_t size) {
        return Blob(1, Blob(1, name) + Number(2, offset) + Number(3, size));
    };
    auto data = header + raw + index;
    uint64_t directory = data.size();
    data += entry("Sampling Data Offsets", header.size() + raw.size(), index.size()) +
        entry("Raw Sampling Data", header.size(), raw.size());
    for (size_t i = 0; i < 8; ++i) {
        data.push_back(static_cast<char>(directory >> (i * 8)));
    }
    return data + "U3w[END]";
}

class NsysReportFileFixture : public ::testing::Test {
  protected:
    void SetUp() override {
        std::random_device random;
        dir = std::filesystem::temp_directory_path() / ("insight-nsys-" + std::to_string(random()));
        ASSERT_TRUE(std::filesystem::create_directory(dir));
        report = dir / "report.nsys-rep";
        databasePath = dir / "timeline.db";
    }

    void TearDown() override {
        if (!report.empty()) {
            std::filesystem::remove(databasePath);
            std::filesystem::remove(report);
            std::filesystem::remove(dir);
        }
    }

    void Write(const std::string &data) {
        std::ofstream out(report, std::ios::binary);
        out.write(data.data(), static_cast<std::streamsize>(data.size()));
        out.close();
        ASSERT_TRUE(out.good());
    }

    std::filesystem::path dir;
    std::filesystem::path report;
    std::filesystem::path databasePath;
};

} // namespace Dic::Module::Timeline::NsysTest
#endif

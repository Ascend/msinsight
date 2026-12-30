/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_WIRE_H
#define MINDSTUDIO_INSIGHT_NSYS_WIRE_H

#include <cstdint>
#include <functional>
#include <stdexcept>
#include <string>
#include <string_view>

namespace Dic::Module::Timeline::NsysWire {
using Bytes = std::string_view;
using Cancel = std::function<bool()>;

class UnsupportedWireType : public std::runtime_error {
  public:
    UnsupportedWireType() : std::runtime_error("Unsupported Protobuf wire type") {}
};

inline void Check(bool valid, const char *message) {
    if (!valid) {
        throw std::runtime_error(message);
    }
}

inline void CheckCancelled(const Cancel &cancel) {
    if (cancel && cancel()) {
        throw std::runtime_error("Import cancelled");
    }
}

uint64_t Varint(Bytes &input);
Bytes Take(Bytes &input, uint64_t count);
Bytes Message(Bytes &input);

struct Field {
    uint32_t id = 0;
    uint32_t wire = 0;
    uint64_t value = 0;
    Bytes bytes;
};

// Consumes exactly one Protobuf wire field. Unknown scalar and byte fields are skippable.
Field Next(Bytes &message);
std::string UnpackLz4(Bytes compressed, size_t expected, const Cancel &cancel);
} // namespace Dic::Module::Timeline::NsysWire
#endif

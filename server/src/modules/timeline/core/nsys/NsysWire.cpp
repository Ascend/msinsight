/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysWire.h"

#include <limits>
#include "lz4.h"

namespace Dic::Module::Timeline::NsysWire {
uint64_t Varint(Bytes &input) {
    uint64_t value = 0;
    for (uint32_t shift = 0; shift < 64; shift += 7) {
        Check(!input.empty(), "Truncated varint");
        auto byte = static_cast<uint8_t>(input.front());
        input.remove_prefix(1);
        Check(shift != 63 || byte <= 1, "Overflow in varint");
        value |= static_cast<uint64_t>(byte & 0x7f) << shift;
        if (byte < 0x80) {
            return value;
        }
    }
    throw std::runtime_error("Invalid varint");
}

Bytes Take(Bytes &input, uint64_t count) {
    Check(count <= input.size(), "Truncated length-delimited field");
    auto result = input.substr(0, static_cast<size_t>(count));
    input.remove_prefix(result.size());
    return result;
}

Bytes Message(Bytes &input) {
    auto size = Varint(input);
    return Take(input, size);
}

Field Next(Bytes &message) {
    uint64_t key = Varint(message);
    Check(key >= 8 && key <= UINT32_MAX, "Invalid Protobuf tag");
    Field field;
    field.id = static_cast<uint32_t>(key >> 3);
    field.wire = static_cast<uint32_t>(key & 7);
    if (field.wire == 0) {
        field.value = Varint(message);
    } else if (field.wire == 2) {
        field.bytes = Message(message);
    } else if (field.wire == 1 || field.wire == 5) {
        auto bytes = Take(message, field.wire == 1 ? 8 : 4);
        for (size_t i = 0; i < bytes.size(); ++i) {
            field.value |= static_cast<uint64_t>(static_cast<uint8_t>(bytes[i])) << (8 * i);
        }
    } else {
        throw UnsupportedWireType();
    }
    return field;
}

std::string UnpackLz4(Bytes input, size_t expected, const Cancel &cancel) {
    constexpr auto maxLength = static_cast<size_t>(std::numeric_limits<int>::max());
    Check(!input.empty() && input.size() <= maxLength && expected > 0 && expected <= maxLength,
        "Invalid LZ4 block length");
    CheckCancelled(cancel);
    std::string output(expected, '\0');
    const int decoded =
        LZ4_decompress_safe(input.data(), output.data(), static_cast<int>(input.size()), static_cast<int>(expected));
    Check(decoded == static_cast<int>(expected), "Invalid LZ4 data or expanded block size");
    CheckCancelled(cancel);
    return output;
}
} // namespace Dic::Module::Timeline::NsysWire

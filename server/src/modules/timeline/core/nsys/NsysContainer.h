/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_CONTAINER_H
#define MINDSTUDIO_INSIGHT_NSYS_CONTAINER_H

#include "NsysWire.h"

#include <fstream>

namespace Dic::Module::Timeline {
class NsysContainer {
  public:
    explicit NsysContainer(const std::string &path, const NsysWire::Cancel &cancel);
    void Open(std::string &version);
    uint64_t DictionarySize() const { return dictionary.expanded; }
    std::string Strings();
    std::string ThreadNameRecord();
    void Events(const std::function<void(NsysWire::Bytes, double)> &block);

  private:
    struct Range {
        uint64_t start = 0;
        uint64_t size = 0;
    };
    struct BlockSize {
        uint64_t compressed = 0;
        uint64_t expanded = 0;
    };
    void Seek(uint64_t offset);
    uint64_t Length(uint64_t limit);
    std::string Read(uint64_t size, uint64_t limit);
    BlockSize ReadBlockSize(uint64_t limit, uint64_t budget);
    void Directory(NsysWire::Bytes directory, uint64_t end);
    std::ifstream file;
    const NsysWire::Cancel &cancel;
    uint64_t position = 0;
    uint64_t fileSize = 0;
    Range raw;
    Range index;
    uint64_t eventsBegin = 0;
    uint64_t stringsBegin = 0;
    BlockSize dictionary;
    uint64_t dictionaryData = 0;
};
} // namespace Dic::Module::Timeline
#endif

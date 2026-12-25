/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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

#ifndef DATA_INSIGHT_CORE_MODULE_CORE_EVENT_PARSER_H
#define DATA_INSIGHT_CORE_MODULE_CORE_EVENT_PARSER_H

#include <string>
#include <map>
#include <functional>
#include <unordered_set>
#include "GlobalDefs.h"
#include "TextTraceDatabase.h"
#include "IFileReader.h"
#include "EventDef.h"
#include "NativeImportBatch.h"

namespace Dic {
namespace Module {
namespace Timeline {
class EventParser {
  public:
    EventParser(
        const std::string &filePath, const std::string &fileId, std::shared_ptr<TextTraceDatabase> textDatabase);
    ~EventParser() = default;
    bool Parse(int64_t startPosition, int64_t endPosition);
    std::string GetError() const;
    void SetSimulationStatus(const bool &isSimulation);
    using SliceSink = std::function<bool(const std::vector<Trace::Slice> &)>;
    void SetImportSinks(SliceSink slices, std::function<void(int64_t)> counters);
    using NativeSink = std::function<bool(NativeImportBatch &&)>;
    void SetNativeImportSink(NativeSink sink);

  protected:
    std::unique_ptr<IFileReader> fileReader = nullptr;

  private:
    std::string filePath;
    std::string fileId;
    std::string error;
    int parseCount = 0;
    int ignoreCount = 0;
    bool m_isSimulation = false;
    SliceSink sliceSink;
    std::function<void(int64_t)> counterSink;
    std::vector<Trace::Slice> pendingSlices;
    size_t pendingBytes = 0;
    bool sinkFailed = false;
    NativeSink nativeSink;
    NativeImportBatch nativeBatch;
    bool FlushNativeBatch();
    template <typename T> void EmitNative(T &event) {
        const size_t bytes = sizeof(NativeImportEvent) + NativeEventStringBytes(event);
        if (!nativeBatch.events.empty() &&
            (bytes > NativeImportBatch::BYTES || nativeBatch.Bytes() > NativeImportBatch::BYTES - bytes)) {
            FlushNativeBatch();
        }
        if (sinkFailed) {
            return;
        }
        nativeBatch.Append(std::move(event));
        if (nativeBatch.events.size() >= NativeImportBatch::ROWS || nativeBatch.Bytes() >= NativeImportBatch::BYTES) {
            FlushNativeBatch();
        }
    }
    void EmitSlice(const Trace::Slice &slice);
    bool FlushSlices();
    std::shared_ptr<TextTraceDatabase> database;
    std::map<std::string, std::function<void(Trace::Event *)>> eventHandleMap;

    void EventHandle(const rapidjson::Value &json);
    void InitEventHandle();
    void MetaDataHandle(Trace::Event *eventPtr);
    void CompleteEventsHandle(Trace::Event *eventPtr);
    bool RequireSimulationDatabase();
    void SimulationBeginEventHandle(Trace::Event *eventPtr);
    void SimulationEndEventHandle(Trace::Event *eventPtr);
    void SimulationEventHandle(Trace::Event *eventPtr);
    void FlowEventsHandle(Trace::Event *eventPtr);
    void SimulationFlowEventsHandle(Trace::Event *eventPtr);
    void CounterEventsHandle(Trace::Event *eventPtr);
    std::map<std::string, uint64_t> trackIdMap;
    inline static const std::unordered_set<std::string> SET_FLAG_NAMES = {
        "SET_FLAG", "set_event", "SET_INTRA_BLOCK", "SET_INTRA_BLOCKI"};
    inline static const std::unordered_set<std::string> WAIT_FLAG_NAMES = {
        "WAIT_FLAG", "wait_event", "WAIT_INTRA_BLOCK", "WAIT_INTRA_BLOCKI"};
    std::map<std::string, Trace::Slice> setFlagSliceMap;
    std::map<std::string, Trace::Slice> waitFlagSliceMap;
    uint64_t GetTrackId(const std::string &pid, const std::string &tid);

    void ProcessLastFlagSlice();
};
} // end of namespace Timeline
} // end of namespace Module
} // end of namespace Dic

#endif // DATA_INSIGHT_CORE_MODULE_CORE_EVENT_PARSER_H

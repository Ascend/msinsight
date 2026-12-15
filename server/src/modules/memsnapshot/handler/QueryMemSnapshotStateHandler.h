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

#ifndef PROFILER_SERVER_QUERY_MEM_SNAPSHOT_STATE_HANDLER_H
#define PROFILER_SERVER_QUERY_MEM_SNAPSHOT_STATE_HANDLER_H

#include "MemSnapshotRequestHandler.h"

namespace Dic::Module::MemSnapshot {

/**
 * @brief 内存池状态查询处理器
 *
 * 用于查询某个事件id发生后的内存池状态，返回segments及其blocks信息。
 */
class QueryMemSnapshotStateHandler : public MemSnapshotRequestHandler {
  public:
    QueryMemSnapshotStateHandler() { command = Protocol::REQ_RES_MEM_SNAPSHOT_STATE; }
    ~QueryMemSnapshotStateHandler() override = default;
    bool HandleRequest(std::unique_ptr<Protocol::Request> requestPtr) override;

  private:
    bool BuildStackComparison(const MemSnapshotStateRequest &request, MemSnapshotStateResponse &response,
        const MemSnapshotResolvedRequest &resolved, std::string &error);
    bool SelectAllocatedPeak(MemSnapshotStateRequest &request, std::string &error);
    const std::string LOG_TAG = "[MemSnapshotStateHandler] ";
    static void BuildSegmentsStateInfoFromSegments(
        const std::vector<Segment> &segments, std::vector<SegmentItemDTO> &stateInfos);
};
} // namespace Dic::Module::MemSnapshot

#endif // PROFILER_SERVER_QUERY_MEM_SNAPSHOT_STATE_HANDLER_H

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

#ifndef PROFILER_SERVER_MEM_SNAPSHOT_PROTOCOL_RESPONSE_H
#define PROFILER_SERVER_MEM_SNAPSHOT_PROTOCOL_RESPONSE_H
#include <vector>
#include "GlobalDefs.h"
#include "ProtocolDefs.h"
#include "ProtocolMessage.h"
#include "CommonRequests.h"
#include "MemSnapshotDefs.h"
#include "MemSnapshotTableColumn.h"
#include "MemSnapshotResponseDTO.h"
#include "MemSnapshotFrameTreeService.h"

namespace Dic::Protocol {
using namespace Dic::Module;
using namespace Dic::Module::MemSnapshot;
using ColumnBounds = std::unordered_map<std::string_view, std::pair<int64_t, int64_t>>;

struct MemSnapshotLeakStatsResponse : public JsonResponse, MemSnapshotLeakStatsDTO {
    MemSnapshotLeakStatsResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_LEAK_STATS) {}

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        JsonUtil::AddMember(body, "totalSize", totalSize, allocator);
        JsonUtil::AddMember(body, "maxSize", maxSize, allocator);
        JsonUtil::AddMember(body, "minSize", minSize, allocator);
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotBlocksResponse : public JsonResponse {
    MemSnapshotBlocksResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_BLOCKS) {}
    std::vector<BlockTableItemDTO> tableBlocks;
    std::vector<BlockViewItemDTO> viewBlocks;
    uint64_t minSize{0};
    uint64_t maxSize{0};
    uint64_t minTimestamp{0};
    uint64_t maxTimestamp{0};
    uint64_t total{0};
    bool isTable{false};

    ColumnBounds rangeFiltersBoundsMap;

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t jsonBlocks(kArrayType);
        JsonUtil::AddMember(body, "minTimestamp", minTimestamp, allocator);
        JsonUtil::AddMember(body, "maxTimestamp", maxTimestamp, allocator);
        JsonUtil::AddMember(body, "minSize", minSize, allocator);
        JsonUtil::AddMember(body, "maxSize", maxSize, allocator);
        JsonUtil::AddMember(body, "total", total, allocator);
        if (isTable) {
            json_t jsonHeaders(kArrayType);
            for (const auto &header : BlockTableColumn::FIELD_FULL_COLUMNS) {
                if (!header.visible) {
                    continue;
                }
                auto headerJson = header.ToTableHeaderJson(allocator);
                if (header.rangeFilterable && rangeFiltersBoundsMap.find(header.key) != rangeFiltersBoundsMap.end()) {
                    JsonUtil::AddMember(headerJson, "min", rangeFiltersBoundsMap.at(header.key).first, allocator);
                    JsonUtil::AddMember(headerJson, "max", rangeFiltersBoundsMap.at(header.key).second, allocator);
                }
                jsonHeaders.PushBack(headerJson, allocator);
            }
            JsonUtil::AddMember(body, "headers", jsonHeaders, allocator);
            for (const auto &block : tableBlocks) {
                auto blockJson = block.ToJson(allocator);
                jsonBlocks.PushBack(blockJson, allocator);
            }
        } else {
            for (auto &block : viewBlocks) {
                auto tmpBlock = BlockViewItemDTO(block);
                tmpBlock.originalAllocEventId = block.allocEventId;
                tmpBlock.originalFreeEventId = block.freeEventId;
                // 跨分片块只在当前窗口内绘制；真实申请/释放事件号仍通过 allocEventId/freeEventId 返回。
                tmpBlock.allocEventId = block.allocEventId < static_cast<int64_t>(minTimestamp)
                    ? static_cast<int64_t>(minTimestamp)
                    : block.allocEventId;
                tmpBlock.freeEventId = block.freeEventId < 0 || block.freeEventId > static_cast<int64_t>(maxTimestamp)
                    ? static_cast<int64_t>(maxTimestamp)
                    : block.freeEventId;
                auto blockJson = tmpBlock.ToJson(allocator);
                jsonBlocks.PushBack(blockJson, allocator);
            }
        }
        JsonUtil::AddMember(body, "blocks", jsonBlocks, allocator);
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotFrameTreeResponse : public JsonResponse {
    MemSnapshotFrameTreeResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_FRAME_TREE) {}
    std::shared_ptr<const SnapshotFrameTree> tree;
    uint64_t offset{0};
    uint64_t pageSize{0};

    // 页长只限制节点数，不限制文本长度。计入 JSON 转义后校验整页，超限明确失败，不能返回短页。
    [[nodiscard]] bool CheckPageBudget() const {
        constexpr uint64_t MAX_PAGE_BYTES = 16 * 1024 * 1024;
        uint64_t remaining = MAX_PAGE_BYTES - 4096;
        const uint64_t total = tree ? tree->nodes.size() : 0;
        const auto end = offset < total ? offset + std::min(pageSize, total - offset) : offset;
        for (auto index = offset; index < end; ++index) {
            const auto &node = tree->nodes[index];
            const auto textBytes = node.nodeId.size() + (node.parentId ? node.parentId->size() : 0) + node.kind.size() +
                (node.frame ? node.frame->filename.size() + node.frame->name.size() : 0);
            if (remaining < 1024 || textBytes > (remaining - 1024) / 6) {
                return false;
            }
            remaining -= 1024 + 6 * textBytes;
        }
        return true;
    }

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t nodes(kArrayType);
        const uint64_t total = tree ? tree->nodes.size() : 0;
        JsonUtil::AddMember(body, "total", total, allocator);
        const auto end = offset < total ? offset + std::min(pageSize, total - offset) : offset;
        for (auto i = offset; i < end; ++i) {
            const auto &node = tree->nodes[i];
            json_t value(kObjectType);
            JsonUtil::AddMember(value, "nodeId", node.nodeId, allocator);
            json_t parent(kNullType);
            if (node.parentId.has_value()) {
                parent.SetString(node.parentId->data(), node.parentId->size(), allocator);
            }
            JsonUtil::AddMember(value, "parentId", parent, allocator);
            JsonUtil::AddMember(value, "depth", node.depth, allocator);
            JsonUtil::AddMember(value, "kind", node.kind, allocator);
            json_t frame(kNullType);
            if (node.frame.has_value()) {
                frame.SetObject();
                JsonUtil::AddMember(frame, "filename", node.frame->filename, allocator);
                JsonUtil::AddMember(frame, "line", node.frame->line, allocator);
                JsonUtil::AddMember(frame, "name", node.frame->name, allocator);
            }
            JsonUtil::AddMember(value, "frame", frame, allocator);
            JsonUtil::AddMember(value, "sizeBytes", std::to_string(node.total.sizeBytes), allocator);
            JsonUtil::AddMember(value, "selfBytes", std::to_string(node.self.sizeBytes), allocator);
            JsonUtil::AddMember(value, "requestedBytes", std::to_string(node.total.requestedBytes), allocator);
            JsonUtil::AddMember(value, "selfRequestedBytes", std::to_string(node.self.requestedBytes), allocator);
            JsonUtil::AddMember(value, "blockCount", std::to_string(node.total.blockCount), allocator);
            JsonUtil::AddMember(value, "selfBlockCount", std::to_string(node.self.blockCount), allocator);
            JsonUtil::AddMember(value, "childCount", node.childCount, allocator);
            nodes.PushBack(value, allocator);
        }
        JsonUtil::AddMember(body, "nodes", nodes, allocator);
        if (tree) {
            json_t coverage(kObjectType);
            JsonUtil::AddMember(coverage, "dynamicBlocks", std::to_string(tree->dynamicBlocks), allocator);
            JsonUtil::AddMember(coverage, "allocationEventsResolved", std::to_string(tree->resolvedBlocks), allocator);
            JsonUtil::AddMember(coverage, "orderedFrameBlocks", std::to_string(tree->orderedFrameBlocks), allocator);
            JsonUtil::AddMember(
                coverage, "allocationSourceComplete", tree->resolvedBlocks == tree->dynamicBlocks, allocator);
            JsonUtil::AddMember(
                coverage, "orderedFramesComplete", tree->orderedFrameBlocks == tree->dynamicBlocks, allocator);
            JsonUtil::AddMember(body, "sourceCoverage", coverage, allocator);
        }
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotEventsResponse : public JsonResponse {
    MemSnapshotEventsResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_EVENTS) {}
    std::vector<TraceEntryListItemDTO> listEntries;
    std::vector<TraceEntryTableItemDTO> tableEntries;
    uint64_t total{0};
    uint64_t minTimestamp{0};
    uint64_t maxTimestamp{0};

    bool isTable{false};

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t jsonEntries(kArrayType);
        JsonUtil::AddMember(body, "minTimestamp", minTimestamp, allocator);
        JsonUtil::AddMember(body, "maxTimestamp", maxTimestamp, allocator);
        JsonUtil::AddMember(body, "total", total, allocator);
        json_t jsonHeaders(kArrayType);
        if (isTable) {
            for (const auto &header : TraceEntryTableColumn::FIELD_FULL_COLUMNS) {
                if (header.visible) {
                    jsonHeaders.PushBack(header.ToTableHeaderJson(allocator), allocator);
                }
            }
            JsonUtil::AddMember(body, "headers", jsonHeaders, allocator);
            for (const auto &entry : tableEntries) {
                auto entryJson = entry.ToJson(allocator);
                jsonEntries.PushBack(entryJson, allocator);
            }
        } else {
            for (const auto &entry : listEntries) {
                auto entryJson = entry.ToJson(allocator);
                jsonEntries.PushBack(entryJson, allocator);
            }
        }
        JsonUtil::AddMember(body, "events", jsonEntries, allocator);
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotAllocationsResponse : public JsonResponse {
    MemSnapshotAllocationsResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_ALLOCATIONS) {}
    uint64_t minEventId{0};
    uint64_t maxEventId{0};
    uint64_t maxSize{0};
    uint64_t allocationsTotal{0};
    bool paginated{false};
    std::vector<AllocationRecordDTO> allocations;

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t allocationsJson(kArrayType);
        JsonUtil::AddMember(body, "minTimestamp", minEventId, allocator);
        JsonUtil::AddMember(body, "maxTimestamp", maxEventId, allocator);
        JsonUtil::AddMember(body, "maxSize", maxSize, allocator);
        if (paginated) {
            json_t totalJson(kObjectType);
            JsonUtil::AddMember(totalJson, "allocations", allocationsTotal, allocator);
            JsonUtil::AddMember(body, "total", totalJson, allocator);
        }
        for (const auto &record : allocations) {
            allocationsJson.PushBack(record.ToJson(allocator), allocator);
        }
        JsonUtil::AddMember(body, "allocations", allocationsJson, allocator);
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotAllocationLinesResponse : public JsonResponse {
    MemSnapshotAllocationLinesResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_ALLOCATION_LINES) {}
    uint64_t minEventId{0};
    uint64_t maxEventId{0};
    uint64_t reservedLineTotal{0};
    bool paginated{false};
    std::vector<ReservedRecordDTO> reservedLine;

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t reservedLineJson(kArrayType);
        JsonUtil::AddMember(body, "minTimestamp", minEventId, allocator);
        JsonUtil::AddMember(body, "maxTimestamp", maxEventId, allocator);
        if (paginated) {
            json_t totalJson(kObjectType);
            JsonUtil::AddMember(totalJson, "reservedLine", reservedLineTotal, allocator);
            JsonUtil::AddMember(body, "total", totalJson, allocator);
        }
        for (const auto &record : reservedLine) {
            reservedLineJson.PushBack(record.ToJson(allocator), allocator);
        }
        JsonUtil::AddMember(body, "reservedLine", reservedLineJson, allocator);
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotDetailResponse : public JsonResponse {
    MemSnapshotDetailResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_DETAIL) {}
    std::string type;
    std::optional<std::unique_ptr<JsonSerializable>> detail;

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        if (detail.has_value()) {
            auto detailJson = detail.value()->ToJson(allocator);
            JsonUtil::AddMember(json, "body", detailJson, allocator);
        }
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotParseComparisonResponse : public JsonResponse {
    MemSnapshotParseComparisonResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_PARSE_COMPARISON) {}

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        JsonUtil::AddMember(json, "body", body, json.GetAllocator());
        return std::optional<document_t>{std::move(json)};
    }
};

struct MemSnapshotStackGroup {
    uint64_t bytes{0};
    uint64_t blockCount{0};
    std::vector<int64_t> samples;
    int64_t blockGroupIndex{-1};
};

struct MemSnapshotStateResponse : public JsonResponse {
    MemSnapshotStateResponse() : JsonResponse(REQ_RES_MEM_SNAPSHOT_STATE) {}
    std::vector<SegmentItemDTO> segments;
    std::optional<int64_t> comparisonEventId;
    std::optional<int> peakSliceIndex;
    std::optional<std::vector<int64_t>> blockIds;
    uint64_t blockTotal{0};
    std::optional<int64_t> nextStackGroupOffset;
    int64_t nextStackTextOffset{0};
    std::string stackFragment;
    uint64_t allocatedBytes{0};
    bool coverageComplete{true};
    std::map<std::string, MemSnapshotStackGroup> stackGroups;

    [[nodiscard]] std::optional<document_t> ToJson() const override {
        document_t json(kObjectType);
        auto &allocator = json.GetAllocator();
        ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
        json_t body(kObjectType);
        json_t segmentsJson(kArrayType);
        for (const auto &segment : segments) {
            segmentsJson.PushBack(segment.ToJson(allocator), allocator);
        }
        JsonUtil::AddMember(body, "segments", segmentsJson, allocator);
        if (blockIds) {
            json_t ids(kArrayType);
            for (const auto id : *blockIds) {
                ids.PushBack(id, allocator);
            }
            JsonUtil::AddMember(body, "blockIds", ids, allocator);
            JsonUtil::AddMember(body, "blockTotal", blockTotal, allocator);
        }
        if (comparisonEventId) {
            JsonUtil::AddMember(body, "eventId", *comparisonEventId, allocator);
            if (!stackFragment.empty()) {
                JsonUtil::AddMember(body, "stackFragment", stackFragment, allocator);
                JsonUtil::AddMember(body, "nextStackTextOffset", nextStackTextOffset, allocator);
            }
            if (nextStackGroupOffset) {
                JsonUtil::AddMember(body, "nextStackGroupOffset", *nextStackGroupOffset, allocator);
            }
            if (peakSliceIndex) {
                JsonUtil::AddMember(body, "peakSliceIndex", *peakSliceIndex, allocator);
            }
            JsonUtil::AddMember(body, "allocatedBytes", std::to_string(allocatedBytes), allocator);
            JsonUtil::AddMember(body, "coverageComplete", coverageComplete, allocator);
            json_t groups(kArrayType);
            for (const auto &[stack, group] : stackGroups) {
                json_t item(kObjectType);
                JsonUtil::AddMember(item, "stack", stack, allocator);
                JsonUtil::AddMember(item, "bytes", std::to_string(group.bytes), allocator);
                JsonUtil::AddMember(item, "blockCount", group.blockCount, allocator);
                if (group.blockGroupIndex >= 0) {
                    JsonUtil::AddMember(item, "blockGroupIndex", group.blockGroupIndex, allocator);
                }
                json_t samples(kArrayType);
                for (const auto id : group.samples) {
                    samples.PushBack(id, allocator);
                }
                JsonUtil::AddMember(item, "samples", samples, allocator);
                groups.PushBack(item, allocator);
            }
            JsonUtil::AddMember(body, "groups", groups, allocator);
        }
        JsonUtil::AddMember(json, "body", body, allocator);
        return std::optional<document_t>{std::move(json)};
    }
};
}
#endif // PROFILER_SERVER_MEM_SNAPSHOT_PROTOCOL_RESPONSE_H

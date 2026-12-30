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

#ifndef DIC_TIMELINE_PROTOCOL_REQUEST_H
#define DIC_TIMELINE_PROTOCOL_REQUEST_H

#include <string>
#include <optional>
#include <vector>
#include <set>
#include "DomainObject.h"
#include "FileUtil.h"
#include "ProtocolDefs.h"
#include "ProtocolParamUtil.h"
#include "TimelineParamStrcut.h"
#include "ProtocolMessage.h"
#include "TimelineErrorManager.h"
#include "FreeAttributionService.h"

namespace Dic {
namespace Protocol {
using namespace Dic::Module::Timeline;
const std::string PYTHON_STACK_THREAD_ID_PREFIX = "python_stack:";
const std::string PYTHON_API_THREAD_ID = "pytorch";
enum class ProjectActionEnum { TRANSFER_PROJECT = 0, ADD_FILE, UNKNOWN };

struct ImportActionParams {
    std::string projectName;
    std::vector<std::string> path;
    ProjectActionEnum projectAction = ProjectActionEnum::UNKNOWN;
    bool isConflict = false;
    bool CommonCheck(std::string &errorMsg) {
        if (this->projectName.empty()) {
            errorMsg = "Import project is empty.";
            return false;
        }
        if (this->projectAction == ProjectActionEnum::UNKNOWN) {
            errorMsg = "Unknown operator.";
            return false;
        }
        return true;
    }
    bool ConvertToRealPath(std::string &errorMsg) {
        // 导入新文件时验证，路径不允许为空
        if (this->path.empty()) {
            errorMsg = "Import file path is empty.";
            Dic::Module::Timeline::SetTimelineError(Dic::Module::Timeline::ErrorCode::FILE_PATH_IS_EMPTY);
            return false;
        }
        bool isSafePath = std::all_of(path.begin(), path.end(), [](const std::string &p) {
            if (FileUtil::IsFolder(p)) {
                return FileUtil::CheckPathSecurity(p);
            } else {
                return FileUtil::CheckPathSecurity(p, CHECK_FILE_READ);
            }
        });
        if (!isSafePath) {
            errorMsg = "Import path is unsafe.";
            Server::ServerLog::Error("Import path is not safe, please check log for more in");
            return false;
        }
        if (!FileUtil::ConvertToRealPath(errorMsg, this->path)) {
            return false;
        }
        std::string importPath = this->path.front();
        std::string realPath = FileUtil::GetRealPath(importPath);
        if (!FileUtil::IsFolder(realPath)) {
            return true;
        }
        std::vector<std::string> folders;
        std::vector<std::string> files;
        FileUtil::FindFolders(realPath, folders, files);
        if (std::empty(folders) && std::empty(files)) {
            errorMsg = "Import path is empty folder!";
            Dic::Module::Timeline::SetTimelineError(Dic::Module::Timeline::ErrorCode::FOLDER_IS_EMPTY);
            return false;
        }
        return true;
    }
};

struct ImportActionRequest : public Request {
    ImportActionRequest() : Request(REQ_RES_IMPORT_ACTION) {};
    ImportActionParams params;
};
struct ParseCardsParams {
    std::vector<std::string> cards;
    std::vector<std::string> fileIds;
};
struct ParseCardsRequest : public Request {
    ParseCardsRequest() : Request(REQ_RES_PARSE_CARDS) {};
    ParseCardsParams params;
};

struct UnitThreadTracesParams {
    std::string cardId;
    std::string dbPath;
    std::string processId;
    std::string threadId;
    std::vector<std::string> threadIdList;
    std::string metaType;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    double timePerPx = 0; // totalTime / pixel
    bool isFilterPythonFunction = false;
    bool isPythonStack = false;
    bool isHideFlagEvents = false;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "unit thread traces start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "unit thread traces end time is invalid";
            return false;
        }
        return true;
    }
};

struct UnitThreadTracesRequest : public Request {
    UnitThreadTracesRequest() : Request(REQ_RES_UNIT_THREAD_TRACES) {};
    UnitThreadTracesParams params;
};

struct UnitThreadTracesSummaryParams {
    std::string cardId;
    std::string dbPath;
    std::string processId;
    std::string metaType;
    std::string unitType;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "unit threads start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "unit threads end time is invalid";
            return false;
        }
        return true;
    }
};

struct UnitThreadTracesSummaryRequest : public Request {
    UnitThreadTracesSummaryRequest() : Request(REQ_RES_UNIT_THREAD_TRACES_SUMMARY) {};
    UnitThreadTracesSummaryParams params;
};

struct UnitThreadsParams {
    std::string rankId;
    std::string dbPath;
    std::vector<Metadata> metadataList;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    std::string startDepth;
    std::string endDepth;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const;
};

struct UnitThreadsRequest : public Request {
    UnitThreadsRequest() : Request(REQ_RES_UNIT_THREADS) {};
    UnitThreadsParams params;
};

struct ThreadDetailRequest : public Request {
    ThreadDetailRequest() : Request(REQ_RES_UNIT_THREAD_DETAIL) {};
    ThreadDetailParams params;
};

struct UnitFlowsParams {
    std::string dbPath;
    std::string rankId;
    std::string tid;
    std::string pid;
    std::string id;
    std::string metaType;
    // Python Stack 请求在进入数据库前会把虚拟 tid 还原为底层 Text/PyTorch tid，
    // 必须保留该标记，后续才能选择虚拟泳道独立的 slice 集合和 depth cache。
    bool isPythonStack = false;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    bool isSimulation = false;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "unit flows start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "unit flows end time is invalid";
            return false;
        }
        return true;
    }
};

struct UnitFlowsRequest : public Request {
    UnitFlowsRequest() : Request(REQ_RES_UNIT_FLOWS) {};
    UnitFlowsParams params;
};

struct SetCardAliasRequest : public Request {
    SetCardAliasRequest() : Request(REQ_RES_UNIT_SET_CARD_ALIAS) {};
    SetCardAliasParams params;
};

struct ResetWindowParams {};

struct ResetWindowRequest : public Request {
    ResetWindowRequest() : Request(REQ_RES_RESET_WINDOW) {};
    ResetWindowParams params;
};

struct SearchCountParams {
    bool isMatchCase = false;
    bool isMatchExact = false;
    std::string rankId;
    std::string dbPath;
    std::string searchContent;
    std::string nameFilter; // 二级筛选关键字
    std::vector<Metadata> metadataList;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        for (const auto &item : metadataList) {
            if (item.lockStartTime > item.lockEndTime) {
                warnMsg = "Search count lock start time is bigger than lock end time";
                return false;
            }
            if (item.lockEndTime > UINT64_MAX - minTime) {
                warnMsg = "Search count events lock end time is invalid";
                return false;
            }
        }
        return true;
    }
};

struct SearchCountRequest : public Request {
    SearchCountRequest() : Request(REQ_RES_SEARCH_COUNT) {};
    SearchCountParams params;
};

struct SearchSliceParams {
    bool isMatchCase = false;
    bool isMatchExact = false;
    std::string rankId;
    std::string dbPath;
    std::string searchContent;
    int index = 0;
    std::vector<Metadata> metadataList;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        for (const auto &item : metadataList) {
            if (item.lockStartTime > item.lockEndTime) {
                warnMsg = "Search slice lock start time is bigger than lock end time";
                return false;
            }
            if (item.lockEndTime > UINT64_MAX - minTime) {
                warnMsg = "Search slice events lock end time is invalid";
                return false;
            }
        }
        if (index <= 0) {
            warnMsg = "Search slice index is invalid";
            return false;
        }
        return true;
    }
};

struct SearchSliceRequest : public Request {
    SearchSliceRequest() : Request(REQ_RES_SEARCH_SLICE) {};
    SearchSliceParams params;
};

struct RemoteDeleteParams {
    std::vector<std::string> rankId;
};

struct RemoteDeleteRequest : public Request {
    RemoteDeleteRequest() : Request(REQ_RES_REMOTE_DELETE) {};
    RemoteDeleteParams params;
};

struct FlowCategoryListParams {
    std::string dbPath;
    std::string rankId;
};

struct FlowCategoryListRequest : public Request {
    FlowCategoryListRequest() : Request(REQ_RES_FLOW_CATEGORY_LIST) {};
    FlowCategoryListParams params;
};

struct FlowCategoryEventsParams {
    std::string dbPath;
    std::string rankId;
    std::string host;
    std::string category;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    double timePerPx = 0;
    bool isSimulation = false;
    std::vector<Metadata> metadataList;
    uint64_t lockStartTime = 0;
    uint64_t lockEndTime = 0;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "flow category events start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "flow category events end time is invalid";
            return false;
        }
        if (lockStartTime > lockEndTime) {
            warnMsg = "flow category events lock start time is bigger than lock end time";
            return false;
        }
        if (lockEndTime > UINT64_MAX - minTime) {
            warnMsg = "flow category events lock end time is invalid";
            return false;
        }
        return true;
    }
};

struct FlowCategoryEventsRequest : public Request {
    FlowCategoryEventsRequest() : Request(REQ_RES_FLOW_CATEGORY_EVENTS) {};
    FlowCategoryEventsParams params;
};

struct UnitCounterParams {
    std::string rankId;
    std::string pid;
    std::string threadName;
    std::string threadId;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    std::string metaType;
    std::string dbPath;
    std::string metricGroup;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "unit counter start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "unit counter end time is invalid";
            return false;
        }
        return true;
    }
};

struct UnitCounterRequest : public Request {
    UnitCounterRequest() : Request(REQ_RES_UNIT_COUNTER) {};
    UnitCounterParams params;
};

struct PmuCounterParams {
    std::string dbPath;
    std::string rankId;
    std::string counterId;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    uint32_t targetBuckets = 1024;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const;
};

struct PmuCounterRequest : public Request {
    PmuCounterRequest() : Request(REQ_RES_PMU_COUNTER) {};
    PmuCounterParams params;
};

struct CreateCurveParams {
    std::string fileId;
    std::string pid;
    std::string tid;
    std::string x;
    std::vector<std::string> y;
    std::string type;
};

struct CreateCurveRequest : public Request {
    CreateCurveRequest() : Request(REQ_RES_CREATE_CURVE) {};
    CreateCurveParams params;
};

struct CustomClassificationRule {
    std::string category;
    std::vector<std::string> keywords;
    bool splitByDirection = true;
};

struct SystemViewOverallReqParam {
    std::string rankId;
    std::string deviceId;
    std::vector<std::string> categoryList;
    std::string name;
    OrderParam order;
    PageParam page{};
    uint64_t startTime = 0; // time range analysis mode while startTime not equal to endTime
    uint64_t endTime = 0; // time range analysis mode while startTime not equal to endTime
    std::vector<CustomClassificationRule> customClassificationRules;
    bool CheckParams(uint64_t minTime, std::string &errMsg) const;
};

struct SystemViewOverallRequest : public Request {
    SystemViewOverallRequest() : Request(REQ_RES_SYSTEM_VIEW_OVERALL) {};
    SystemViewOverallReqParam params;
};

struct SystemViewOverallMoreDetailsRequest : public Request {
    SystemViewOverallMoreDetailsRequest() : Request(REQ_RES_SYSTEM_VIEW_OVERALL_MORE_DETAILS) {};
    SystemViewOverallReqParam params;
};

struct SystemViewFtraceStatParams {
    std::string layer; // 前端传递的layer字符串
    uint64_t current = 0;
    uint64_t pageSize = 0;
    std::string rankId;
    std::string orderBy; // 排序字段名（前端 dataIndex）
    std::string order; // 排序方向："descend" / "ascend" / ""
    std::vector<std::pair<std::string, std::string>> filters; // 筛选条件

    bool CheckParams(std::string &warnMsg) const;
};

struct SystemViewFtraceStatRequest : public Request {
    SystemViewFtraceStatRequest() : Request(REQ_RES_SYSTEM_VIEW_FTRACE_STAT) {}
    SystemViewFtraceStatParams params;
};

struct KernelMfuListParams {
    std::string clusterPath;
    uint64_t current = 0;
    uint64_t pageSize = 0;
    std::vector<std::string> rankIds;
    std::string opName;
    std::string kernelName;
    std::string orderBy;
    std::string order;

    bool CheckParams(std::string &errorMsg) const;
};

struct KernelMfuListRequest : public Request {
    KernelMfuListRequest() : Request(REQ_RES_SYSTEM_VIEW_KERNEL_MFU_LIST) {}
    KernelMfuListParams params;
};

struct SystemViewParams {
    std::string orderBy;
    std::string order;
    uint64_t current = 0;
    uint64_t pageSize = 0;
    std::string type;
    std::string rankId;
    std::string dbPath;
    std::string deviceId;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    bool isQueryTotal = false;
    std::string layer;
    std::string searchName;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const;
};

struct SystemViewRequest : public Request {
    SystemViewRequest() : Request(REQ_RES_UNIT_SYSTEM_VIEW) {};
    SystemViewParams params;
};

struct SystemViewAICoreFreqParams {
    std::string rankId;
    std::string deviceId;
    std::string laneName;
    std::string lanePid;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    bool statisticsOnly = false;
    bool hasTimeRange = false;
    double viewStartTime = 0;
    double viewEndTime = 0;
    double chartWidth = 0;
    bool hasCounterRange = false;
    uint64_t counterStartTime = 0;
    uint64_t counterEndTime = 0;
};

struct ExpAnaAICoreFreqRequest : public Request {
    ExpAnaAICoreFreqRequest() : Request(REQ_RES_EXPERT_ANALYSIS_AICORE_FREQ) {};
    SystemViewAICoreFreqParams params;
};

struct EventsViewParams {
    std::string orderBy;
    std::string order;
    uint64_t currentPage = 0;
    uint64_t pageSize = 0;
    std::string dbPath;
    std::string rankId;
    std::string pid;
    std::string processName;
    std::string tid;
    std::string threadName;
    std::string metaType;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    std::vector<std::string> threadIdList;
    std::vector<std::pair<std::string, std::string>> filters;
    bool isPythonStack = false;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const;
};

struct EventsViewRequest : public Request {
    EventsViewRequest() : Request(REQ_RES_UNIT_EVENTS_VIEW) {};
    EventsViewParams params;
};

struct KernelDetailsParams {
    std::string orderBy;
    std::string order;
    uint64_t current{};
    uint64_t pageSize{};
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    std::string rankId;
    std::string deviceId;
    std::string coreType;
    std::string searchName;
    bool computingOnly = false;
    std::vector<std::pair<std::string, std::string>> filters;
    void Check(uint64_t minTime, std::string &error) const;
};

struct KernelDetailsRequest : public Request {
    KernelDetailsRequest() : Request(REQ_RES_UNIT_KERNEL_DETAILS) {};
    KernelDetailsParams params;
};

struct KernelE2ETimeParams {
    std::string rankId;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    uint64_t current = 1;
    uint64_t pageSize = 100;
    std::string pathType = "all";
    std::string opName;
    std::string sortField = "endToEndTime";
    std::string sortOrder = "desc";
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (startTime > endTime) {
            warnMsg = "kernel e2e time start time is bigger than end time";
            return false;
        }
        if (endTime > UINT64_MAX - minTime) {
            warnMsg = "kernel e2e time end time is invalid";
            return false;
        }
        if (rankId.empty()) {
            warnMsg = "kernel e2e time rank id is empty";
            return false;
        }
        return CheckUnsignPageValid(pageSize, current, warnMsg);
    }
};

struct KernelE2ETimeRequest : public Request {
    KernelE2ETimeRequest() : Request(REQ_RES_KERNEL_E2E_TIME) {};
    KernelE2ETimeParams params;
};

struct FreeAttributionSummaryRequest : public Request {
    FreeAttributionSummaryRequest() : Request(REQ_RES_FREE_ATTRIBUTION_SUMMARY) {}
    FreeAttributionParams params;
};

struct FreeAttributionDetailsRequest : public Request {
    FreeAttributionDetailsRequest() : Request(REQ_RES_FREE_ATTRIBUTION_DETAILS) {
        params.orderBy = "freeStartTime";
        params.order = "asc";
    }
    FreeAttributionParams params;
};

struct KernelParams {
    std::string rankId;
    std::string dbPath;
    std::string name;
    uint64_t timestamp = 0;
    uint64_t duration = 0;
    std::string threadId;
    std::string processId;
    std::string metaType;
    bool preferFrameworkName = false;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const {
        if (timestamp > UINT64_MAX - minTime) {
            warnMsg = "kernel time is invalid";
            return false;
        }
        return true;
    }
};

struct KernelRequest : public Request {
    KernelRequest() : Request(REQ_RES_ONE_KERNEL_DETAILS) {};
    KernelParams params;
};

struct CommunicationKernelParams {
    std::string rankId;
    std::string name;
    std::string clusterPath;
};

struct CommunicationKernelRequest : public Request {
    CommunicationKernelRequest() : Request(REQ_RES_COMMUNICATION_KERNEL_DETAIL) {};
    CommunicationKernelParams params;
};

struct SimpleProcess {
    std::string pid;
    std::set<std::string> tidList;
};

struct UnitThreadsOperatorsParams {
    std::string rankId;
    std::string dbPath;
    std::vector<SimpleProcess> processes;
    std::vector<Metadata> selectionMetadataList;
    std::vector<std::string> metaTypeList;
    bool isPythonStack = false;
    uint64_t startTime = 0;
    uint64_t endTime = 0;
    std::string name;
    std::string orderBy;
    std::string order;
    uint64_t current = 0;
    uint64_t pageSize = 0;
    std::string startDepth;
    std::string endDepth;
    bool CheckParams(uint64_t minTime, std::string &warnMsg) const;
};

struct UnitThreadsOperatorsRequest : public Request {
    UnitThreadsOperatorsRequest() : Request(REQ_RES_SAME_OPERATORS_DURATION) {};
    UnitThreadsOperatorsParams params;
};

struct SearchAllSlicesRequest : public Request {
    SearchAllSlicesRequest() : Request(REQ_RES_SEARCH_ALL_SLICES) {};
    SearchAllSliceParams params;
};

struct TableDataNameListRequest : public Request {
    TableDataNameListRequest() : Request(REQ_RES_TABLE_DATA_NAME_LIST) {};
    TableDataNameListParams params;
};

struct TableDataDetailRequest : public Request {
    TableDataDetailRequest() : Request(REQ_RES_TABLE_DATA_DETAIL) {};
    TableDataDetailParams params;
};

struct MemcpyOverallRequest : public Request {
    MemcpyOverallRequest() : Request(REQ_RES_MEMCPY_OVERALL) {};
    struct Params {
        std::string rankId;
        std::string deviceId;
        PageParam page{};
        uint64_t startTime = 0; // time range analysis mode while startTime not equal to endTime
        uint64_t endTime = 0; // time range analysis mode while startTime not equal to endTime
        bool CheckParams(uint64_t minTime, std::string &errMsg) const;
    } params;
};

struct KernelOverallRequest : public Request {
    KernelOverallRequest() : Request(REQ_RES_KERNEL_OVERALL) {};
    struct Params {
        std::string rankId;
        std::string deviceId;
        std::vector<std::pair<std::string, std::string>> filters;
        PageParam page{};
        uint64_t startTime = 0;
        uint64_t endTime = 0;
        std::string orderBy;
        std::string order;
        bool CheckParams(uint64_t minTime, std::string &errMsg) const;
    } params;
};

struct RankOffsetParams {
    std::string sliceName;
    std::string rankId;
    std::string fileId;
    std::string pid;
    std::string metaType;
    std::string alignType;
    std::string id;
    uint64_t startTime = 0;
    uint64_t duration = 0;
    bool CheckParams(std::string &errorMsg) const {
        if (sliceName.empty()) {
            errorMsg = "Rank offset request sliceName is empty.";
            return false;
        }
        if (rankId.empty()) {
            errorMsg = "Rank offset request rankId is empty.";
            return false;
        }
        if (fileId.empty()) {
            errorMsg = "Rank offset request fileId is empty.";
            return false;
        }
        if (pid.empty()) {
            errorMsg = "Rank offset request pid is empty.";
            return false;
        }
        if (metaType.empty()) {
            errorMsg = "Rank offset request metaType is empty.";
            return false;
        }
        if (alignType != "LEFT" && alignType != "RIGHT") {
            errorMsg = "Rank offset request alignType is not LEFT or RIGHT.";
            return false;
        }
        return true;
    }
};

struct RankOffsetRequest : public Request {
    RankOffsetRequest() : Request(REQ_RES_RANK_OFFSET) {};
    RankOffsetParams params;
};
} // end of namespace Protocol
} // end of namespace Dic

#endif // DIC_TIMELINE_PROTOCOL_REQUEST_H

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
#include <unordered_map>
#include "TimelineRequestHandler.h"
#include "ModuleRequestHandler.h"
#include "FullDbParser.h"
#include "DataBaseManager.h"
#include "CommonDefs.h"
#include "ClusterFileParser.h"
#include "ClusterParseThreadPoolExecutor.h"
#include "ParserStatusManager.h"
#include "EventNotifyThreadPoolExecutor.h"
#include "TrackInfoManager.h"
#include "BaselineManager.h"
#include "TimeUtil.h"
#include "ProjectExplorerManager.h"
#include "ProjectParserJson.h"
#include "ProjectAnalyze.h"
#include "DbPlatformDataBase.h"
#include "ProjectParserDb.h"
#include "RankLaneMergeCoordinator.h"
#include "RankOverlapStore.h"
#include "RankOverlapCalculator.h"
#include "NumaDataSourceResolver.h"
#include "MsprofFtraceImportService.h"

namespace Dic {
namespace Module {
using namespace Timeline;
using namespace Dic::Server;

namespace {
// Derived resources are logical project entries, never source database paths.
bool IsMsprofFtraceEntry(const std::shared_ptr<ParseFileInfo> &file) {
    const auto suffix = FullDb::MsprofFtraceImportService::ResourceId("");
    return file && file->projectType == static_cast<int64_t>(ProjectTypeEnum::DB_FTRACE) &&
        file->parseFilePath == file->fileId && file->fileId.size() > suffix.size() &&
        file->fileId.compare(file->fileId.size() - suffix.size(), suffix.size(), suffix) == 0;
}

void PruneFtraceProjectEntries(Global::ProjectExplorerInfo &project) {
    std::set<std::string> stale;
    for (const auto &file : project.subParseFileInfo) {
        if (IsMsprofFtraceEntry(file) && !FullDb::MsprofFtraceImportService::Instance().IsResource(file->fileId)) {
            stale.insert(file->fileId);
        }
    }
    if (stale.empty()) {
        return;
    }
    Global::ProjectExplorerManager::Instance().DeleteProjectAndFilePath(
        project.projectName, {stale.begin(), stale.end()});
    const auto isStale = [&stale](const auto &file) { return file && stale.count(file->fileId) != 0; };
    const auto removeTreeEntries = [&isStale](auto &self, auto &files) -> void {
        files.erase(std::remove_if(files.begin(), files.end(), isStale), files.end());
        for (const auto &file : files) {
            if (file) {
                self(self, file->subParseFile);
            }
        }
    };
    removeTreeEntries(removeTreeEntries, project.projectFileTree);
    project.subParseFileInfo.erase(
        std::remove_if(project.subParseFileInfo.begin(), project.subParseFileInfo.end(), isStale),
        project.subParseFileInfo.end());
    for (auto entry = project.fileInfoMap.begin(); entry != project.fileInfoMap.end();) {
        if (isStale(entry->second)) {
            entry = project.fileInfoMap.erase(entry);
        } else {
            ++entry;
        }
    }
}

bool AttachFtraceSibling(std::vector<std::shared_ptr<ParseFileInfo>> &files,
    const std::shared_ptr<ParseFileInfo> &source, const std::shared_ptr<ParseFileInfo> &derived) {
    for (const auto &file : files) {
        if (file == source) {
            files.push_back(derived);
            return true;
        }
        if (file && AttachFtraceSibling(file->subParseFile, source, derived)) {
            return true;
        }
    }
    return false;
}

void AddFtraceProjectEntries(
    std::vector<Global::ProjectExplorerInfo> &projects, const std::map<std::string, HostInfo> &hosts) {
    auto &service = FullDb::MsprofFtraceImportService::Instance();
    for (auto &project : projects) {
        PruneFtraceProjectEntries(project);
        for (const auto &host : hosts) {
            for (const auto &source : host.second) {
                const auto resource = service.GetResource(FullDb::MsprofFtraceImportService::ResourceId(source.first));
                if (!resource || resource->projectName != project.projectName) {
                    continue;
                }
                const auto existing = std::find_if(project.subParseFileInfo.begin(), project.subParseFileInfo.end(),
                    [&resource](const auto &file) { return file && file->parseFilePath == resource->fileId; });
                if (existing != project.subParseFileInfo.end()) {
                    (*existing)->curDirName = "Ftrace";
                    continue;
                }
                const auto binding = std::find_if(
                    project.subParseFileInfo.begin(), project.subParseFileInfo.end(), [&source](const auto &file) {
                        return file && !IsMsprofFtraceEntry(file) &&
                            (file->fileId == source.first || FileUtil::IsSubDir(file->parseFilePath, source.first));
                    });
                if (binding == project.subParseFileInfo.end()) {
                    continue;
                }
                auto derived = std::make_shared<ParseFileInfo>();
                derived->projectExplorerId = (*binding)->projectExplorerId;
                derived->clusterId = resource->cluster;
                derived->parseFilePath = resource->fileId;
                derived->fileId = resource->fileId;
                derived->rankId = resource->rankId;
                derived->host = resource->host;
                derived->subId = FileUtil::SplicePath(
                    (*binding)->parseFilePath, FileUtil::GetFileName(source.first) + "::msprof_ftrace");
                derived->curDirName = "Ftrace";
                derived->type = Global::ParseFileType::RANK;
                derived->projectType = static_cast<int64_t>(ProjectTypeEnum::DB_FTRACE);
                if (!AttachFtraceSibling(project.projectFileTree, *binding, derived)) {
                    continue;
                }
                project.fileInfoMap.emplace(derived->subId, derived);
                project.subParseFileInfo.push_back(derived);
            }
        }
    }
}

bool HasNumaData(const Dic::Protocol::ImportActionResponse &response, const std::string &projectName) {
    std::set<std::pair<std::string, std::string>> candidates;
    const auto addCandidate = [&candidates](const std::string &rankId, const std::string &fileId) {
        if (!rankId.empty() || !fileId.empty()) {
            candidates.emplace(rankId, fileId);
        }
    };
    for (const auto &action : response.body.result) {
        addCandidate(action.rankId, action.fileId);
    }
    const auto projectExplorerInfo =
        Dic::Module::Global::ProjectExplorerManager::Instance().QueryProjectExplorer(projectName, {});
    for (const auto &project : projectExplorerInfo) {
        for (const auto &file : project.subParseFileInfo) {
            if (file != nullptr) {
                addCandidate(file->rankId, file->fileId);
            }
        }
        for (const auto &dbPath : project.dbPath) {
            addCandidate("", dbPath);
        }
    }

    Dic::Module::Numa::NumaDataSourceResolver resolver;
    for (const auto &[rankId, fileId] : candidates) {
        const Dic::Module::Numa::NumaDataSourceContext context = {rankId, fileId};
        if (resolver.Resolve(context) != nullptr) {
            return true;
        }
    }
    return false;
}

bool ContainsParseFilePath(const std::shared_ptr<ParseFileInfo> &fileInfo, const std::string &parseFilePath) {
    if (fileInfo == nullptr) {
        return false;
    }
    if (fileInfo->parseFilePath == parseFilePath) {
        return true;
    }
    return std::any_of(fileInfo->subParseFile.cbegin(), fileInfo->subParseFile.cend(),
        [&parseFilePath](const auto &child) { return ContainsParseFilePath(child, parseFilePath); });
}

std::string GetBaselineClusterPath(const Global::ProjectExplorerInfo &projectInfo, const std::string &parseFilePath) {
    const auto clusterInfos = projectInfo.GetClusterInfos();
    if (clusterInfos.empty()) {
        return projectInfo.fileName;
    }
    std::string matchedPath;
    for (const auto &clusterInfo : clusterInfos) {
        if (!ContainsParseFilePath(clusterInfo, parseFilePath)) {
            continue;
        }
        if (!matchedPath.empty()) {
            return "";
        }
        matchedPath = clusterInfo->parseFilePath;
    }
    return matchedPath;
}

void CreateBaselineCommunicationDetailConnection(
    const Global::ProjectExplorerInfo &projectInfo, const std::string &parseFilePath, const std::string &traceDbPath) {
    if (projectInfo.projectType != static_cast<int64_t>(ProjectTypeEnum::DB_CLUSTER)) {
        return;
    }
    const std::string clusterPath = GetBaselineClusterPath(projectInfo, parseFilePath);
    if (clusterPath.empty()) {
        ServerLog::Warn("Failed to uniquely locate the cluster of baseline rank. path:", parseFilePath);
        return;
    }
    const std::vector<std::string> clusterDbPaths =
        FileUtil::FindFilesWithFilter(clusterPath, std::regex(clusterDBReg));
    if (clusterDbPaths.size() != 1) {
        ServerLog::Warn("Failed to uniquely locate baseline cluster analysis database. path:", clusterPath);
        return;
    }
    DataBaseManager::Instance().CreateCommunicationDetailConnectionPool(
        traceDbPath, clusterDbPaths.front(), CommunicationDetailSourceMode::CLUSTER);
}
} // namespace

void ProjectParserDb::Parser(const std::vector<Global::ProjectExplorerInfo> &projectInfos, ImportActionRequest &request,
    ImportActionResponse &response) {
    ModuleRequestHandler::SetBaseResponse(request, response);
    auto projects = projectInfos;
    auto hostInfoMap = GetReportFiles(projects);
    AddFtraceProjectEntries(projects, hostInfoMap);
    SetHostInfo(hostInfoMap, response, projectInfos[0].projectType);
    SetParseCallBack();
    response.command = Protocol::REQ_RES_IMPORT_ACTION;
    response.moduleName = MODULE_TIMELINE;
    ProjectTypeEnum curProjectTypeEnum = Global::ProjectExplorerManager::GetProjectType(projectInfos);
    response.body.isCluster =
        CheckIsOpenClusterTag(request.params.projectAction, curProjectTypeEnum, projectInfos[0].projectName);

    bool isCluster = response.body.isCluster;
    bool isPending = response.body.isPending;
    MergeFileTree(response.body.projectFileTree, projects[0].projectFileTree);
    // add response to response queue in session
    std::for_each(projects.begin(), projects.end(), [](const auto &project) {
        if (!Global::ProjectExplorerManager::Instance().UpdateParseFileInfo(
                project.projectName, project.subParseFileInfo)) {
            ServerLog::Error("Failed to update project in parsing");
        }
    });
    for (const auto &hostInfo : hostInfoMap) {
        for (const auto &ranks : hostInfo.second) {
            const auto resource = FullDb::MsprofFtraceImportService::Instance().GetResource(
                FullDb::MsprofFtraceImportService::ResourceId(ranks.first));
            if (isPending) {
                if (!ranks.second.empty()) {
                    ParserStatusManager::Instance().SetPendingStatus(
                        ranks.second.front(), {ProjectTypeEnum::DB, {ranks.first}});
                }
                if (resource) {
                    ParserStatusManager::Instance().SetPendingStatus(
                        resource->rankId, {ProjectTypeEnum::DB_FTRACE, {ranks.first}});
                }
                continue;
            }
            if (ranks.second.empty()) {
                if (resource) {
                    FullDb::MsprofFtraceImportService::Instance().Schedule(ranks.first);
                }
                continue;
            }
            FullDb::FullDbParser::Instance().Parse(ranks.second, ranks.first);
        }
    }
    // 执行集群数据解析
    ParseClusterInfo(projectInfos, isCluster, curProjectTypeEnum);
    response.body.hasNumaData = HasNumaData(response, request.params.projectName);
}

void ProjectParserDb::SetHostInfo(
    std::map<std::string, HostInfo> &hostInfoMap, ImportActionResponse &response, int64_t projectType) {
    struct RankActionSource {
        std::string rankName;
        std::string host;
        std::string fileId;
        std::string normalizedFileId;
    };
    struct PlatformActionSource {
        Action action;
        std::string normalizedFileId;
    };
    std::map<std::string, RankActionSource> rankActions;
    std::map<std::string, PlatformActionSource> platformActions;
    std::map<std::string, Action> ftraceActions;
    for (auto &hostInfo : hostInfoMap) {
        for (auto &ranks : hostInfo.second) {
            for (auto &rank : ranks.second) {
                const std::string rankName = rank;
                rank = hostInfo.first + rankName;
                const std::string normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(ranks.first);
                auto action = rankActions.find(rank);
                if (action == rankActions.end() || normalizedFileId < action->second.normalizedFileId) {
                    rankActions[rank] = {rankName, hostInfo.first, ranks.first, normalizedFileId};
                }
            }
            const auto resource = FullDb::MsprofFtraceImportService::Instance().GetResource(
                FullDb::MsprofFtraceImportService::ResourceId(ranks.first));
            if (resource) {
                Action action;
                action.cardName = "Ftrace";
                action.cluster = resource->cluster;
                action.rankId = resource->rankId;
                action.host = hostInfo.first.empty() ? "" : hostInfo.first.substr(0, hostInfo.first.length() - 1);
                action.fileId = resource->fileId;
                action.projectType = static_cast<int64_t>(ProjectTypeEnum::DB_FTRACE);
                action.cardPath = "Directory: " + FileUtil::GetRankIdFromPath(ranks.first);
                action.dataPathList.push_back(resource->fileId);
                action.dataPathList.push_back(ranks.first);
                action.dataPathList.push_back(FileUtil::GetParentPath(ranks.first));
                ftraceActions.emplace(resource->fileId, std::move(action));
            }
            if (ranks.second.empty()) {
                continue;
            }

            auto database = DataBaseManager::Instance().GetTraceDatabaseByFileId(ranks.first);
            if (!FullDb::HasPlatformTimelineData(database)) {
                continue;
            }

            // 合并主库只增加一个逻辑 Platform 卡片，物理路径仍指向当前 Insight 主库。
            const std::string normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(ranks.first);
            Action platformAction;
            platformAction.cardName = "Platform Metrics";
            platformAction.cluster = TrackInfoManager::Instance().GetClusterByFileId(ranks.first);
            const std::string platformRankId = FullDb::BuildEmbeddedPlatformRankId(ranks.second.front());
            platformAction.rankId = platformRankId;
            platformAction.host = hostInfo.first.empty() ? "" : hostInfo.first.substr(0, hostInfo.first.length() - 1);
            platformAction.result = true;
            platformAction.fileId = ranks.first;
            platformAction.projectType = projectType;
            platformAction.cardPath = "Directory: " + FileUtil::GetRankIdFromPath(ranks.first);
            platformAction.dataPathList.push_back(FileUtil::GetParentPath(ranks.first));
            auto existing = platformActions.find(platformRankId);
            if (existing == platformActions.end() || normalizedFileId < existing->second.normalizedFileId) {
                platformActions[platformRankId] = PlatformActionSource{std::move(platformAction), normalizedFileId};
            }
        }
    }
    for (const auto &item : rankActions) {
        const auto &action = item.second;
        SetBaseActionOfResponse(response, action.rankName, action.host, action.fileId, projectType);
    }
    for (auto &item : platformActions) {
        response.body.result.emplace_back(std::move(item.second.action));
    }
    for (auto &item : ftraceActions) {
        response.body.result.emplace_back(std::move(item.second));
    }
    bool isPendingParse = rankActions.size() >= PENDIND_CRITICAL_VALUE;
    response.body.isPending = isPendingParse;
}

// LCOV_EXCL_BR_START
void ProjectParserDb::ClusterProcess(std::shared_ptr<ParseFileInfo> clusterInfo, bool isCluster,
    ProjectTypeEnum curProjectTypeEnum, std::map<std::string, std::vector<std::string>> &dataPathToDbMap,
    const std::string &projectName) {
    ParserStatusManager::Instance().WaitStartParse();
    std::string parseClusterResult = PARSE_RESULT_NONE;
    if (curProjectTypeEnum == ProjectTypeEnum::DB_CLUSTER) {
        // database先传空指针，等完成mstt解析之后再对该指针赋值
        ClusterFileParser clusterFileParser(
            clusterInfo->parseFilePath, nullptr, clusterInfo->parseFilePath + TimeUtil::Instance().NowStr());
        if (clusterFileParser.ParserClusterOfDb()) {
            ServerLog::Info("The cluster db file is parsed successfully.");
            dataPathToDbMap[clusterInfo->parseFilePath].push_back(clusterFileParser.GetClusterDbPath());
            parseClusterResult = PARSE_RESULT_OK;
        } else {
            ServerLog::Warn("Failed to parse cluster db files");
            parseClusterResult = PARSE_RESULT_FAIL;
        }
    }
    SaveDbPath(projectName, dataPathToDbMap);
    // send event
    ProjectParserBase::ParseClusterEndProcess(parseClusterResult, isCluster, clusterInfo->parseFilePath);
    // 全量db也必须发step2完成事件，否则通信耗时分析会卡住
    auto event = std::make_unique<ParseClusterStep2CompletedEvent>();
    event->moduleName = MODULE_TIMELINE;
    event->result = true;
    event->body.parseResult = std::move(parseClusterResult);
    event->body.clusterPath = clusterInfo->parseFilePath;
    SendEvent(std::move(event));
}
// LCOV_EXCL_BR_STOP

std::map<std::string, HostInfo> ProjectParserDb::GetReportFiles(
    const std::vector<ProjectExplorerInfo> &projectInfos, std::optional<std::string> parseFilePathFilter) {
    std::map<std::string, HostInfo> hostMap;
    for (const auto &project : projectInfos) {
        for (const auto &file : project.subParseFileInfo) {
            if (!file || IsMsprofFtraceEntry(file)) {
                continue;
            }
            if (parseFilePathFilter.has_value() && file->parseFilePath != parseFilePathFilter.value()) {
                continue;
            }
            std::vector<std::string> dbFiles = GetDbFilesInDir(file->parseFilePath);
            std::for_each(dbFiles.begin(), dbFiles.end(), [&project, &hostMap, &file, this](const std::string &dbFile) {
                GetReportFilesOneFile(project, hostMap, file, dbFile);
            });
        }
    }
    return hostMap;
}

void ProjectParserDb::GetReportFilesOneFile(const Dic::Module::Global::ProjectExplorerInfo &project,
    std::map<std::string, HostInfo> &hostMap, std::shared_ptr<ParseFileInfo> parsefileInfo, const std::string &file) {
    // 非RL数据不下发集群
    std::string clusterId = project.GetClusterInfos().empty() ? "" : parsefileInfo->clusterId;
    auto database = GetTraceDbConnect(file);
    if (!database) {
        return;
    }
    auto host = database->QueryHostInfo();
    if (FullDb::MsprofFtraceImportService::Instance().Discover(file, host, clusterId, project.projectName)) {
        // Keep an owning DB without accelerator ranks discoverable as a Host resource.
        hostMap[host][file];
    }
    auto rankList = database->QueryRankId();
    const bool isMsprof = DataBaseManager::Instance().GetFileType(file) == FileType::MS_PROF;
    const bool hasPlatformData = FullDb::HasPlatformTimelineData(database);
    bool platformSourceRegistered = false;
    for (auto rank : rankList) {
        // 过滤-1的rankId, cann层感知不到rankId时用-1填充，暂时过滤，后续合并
        if (rank == "-1" && rankList.size() > 1) {
            ServerLog::Warn("Find rankId equals -1");
            continue;
        }
        if (parsefileInfo->type == DEVICE_CHIP) {
            if (rank == "-1") {
                rank = parsefileInfo->deviceId;
            } else if (parsefileInfo->deviceId != rank) {
                continue;
            }
        }
        parsefileInfo->host = host;
        parsefileInfo->rankId = host + rank;
        auto rankIdDeviceMap = database->QueryRankIdAndDeviceMap();
        if (isMsprof && parsefileInfo->type != DEVICE_CHIP && !rank.empty() &&
            rank.find_first_not_of("0123456789") == std::string::npos) {
            parsefileInfo->deviceId = rank;
        } else {
            SetRankDeviceMap(parsefileInfo, rankIdDeviceMap, database->GetDeviceIdFromMemoryTable(), rank);
        }
        std::string rankName = rank;
        hostMap[host][file].push_back(rank);
        DataBaseManager::Instance().SetDbPathMapping(host + rank, file, host + "Host");
        DataBaseManager::Instance().SetRankIdFileIdMapping(host + rank, file);
        auto &coordinator = RankLaneMergeCoordinator::Instance();
        coordinator.RegisterSource(host + rank, file);
        if (hasPlatformData && !platformSourceRegistered) {
            coordinator.RegisterSource(FullDb::BuildEmbeddedPlatformRankId(host + rank), file);
            platformSourceRegistered = true;
        }
        ServerLog::Info("Registered rank lane source. rankId:", host + rank, ", fileId:", file);
        TrackInfoManager::Instance().UpdateHost(host + rank, host);
        TrackInfoManager::Instance().UpdateDeviceMap(host + rank, rankIdDeviceMap);
        TrackInfoManager::Instance().UpdateDeviceToRankIdMap(host + parsefileInfo->deviceId, rank);
        TrackInfoManager::Instance().UpdateHostCardId(host + rank, file);
        TrackInfoManager::Instance().SetRankListByFileId(
            file, {clusterId, parsefileInfo->host, parsefileInfo->rankId, parsefileInfo->deviceId, rankName});
        DataBaseManager::Instance().UpdateRankIdToDeviceId(file, host + rank, parsefileInfo->deviceId);
    }
    TrackInfoManager::Instance().AddRankToCluster(parsefileInfo->clusterId, parsefileInfo->rankId);
    TrackInfoManager::Instance().SetClusterByFileId(file, parsefileInfo->clusterId);
}

void ProjectParserDb::SetParseCallBack() {
    std::function<void(const std::string, const std::string, bool, const std::string)> func =
        std::bind(ParseRankEndCallBack, std::placeholders::_1, std::placeholders::_2, std::placeholders::_3,
            std::placeholders::_4);
    FullDb::FullDbParser::Instance().SetParseEndCallBack(func);
}

void ProjectParserDb::ParseRankEndCallBack(
    const std::string &rankId, const std::string &fileId, bool result, const std::string &message) {
    auto &coordinator = RankLaneMergeCoordinator::Instance();
    if (result) {
        coordinator.MarkSourceSucceeded(rankId, fileId);
    } else {
        coordinator.MarkSourceFailed(rankId, fileId, message);
    }
    if (coordinator.GetRegisteredSourceCount(rankId) <= 1) {
        ParseEndCallBack(rankId, fileId, result, message);
        if (result) {
            coordinator.MarkRankEventEmitted(rankId);
        }
        return;
    }
    if (!result) {
        SendParseFailEvent(rankId, fileId, message);
    }
    if (!coordinator.IsRankReady(rankId)) {
        ServerLog::Info("Rank lane merge is waiting for remaining sources. rankId:", rankId, ", fileId:", fileId);
        return;
    }
    const std::string representative = coordinator.GetRepresentativeSource(rankId);
    if (representative.empty()) {
        return;
    }
    if (!coordinator.TryStartRankFinalization(rankId)) {
        ServerLog::Info("Suppress duplicate rank lane finalization. rankId:", rankId);
        return;
    }
    ServerLog::Info("Selected representative rank lane source. rankId:", rankId, ", fileId:", representative);
    DataBaseManager::Instance().SetRepresentativeSource(rankId, representative);
    if (FullDb::IsEmbeddedPlatformRankId(rankId)) {
        ParseEndCallBack(rankId, representative, true, "");
        coordinator.MarkRankEventEmitted(rankId);
        return;
    }
    const bool requiresRankMerge = coordinator.GetRegisteredSourceCount(rankId) > 1;
    if (requiresRankMerge && !FinalizeRankOverlap(rankId, representative, coordinator.GetSuccessfulSources(rankId))) {
        coordinator.MarkRankFinalizationFailed(rankId);
        SendParseFailEvent(rankId, representative, "Failed to finalize same-rank timeline lanes.");
        return;
    }
    SendParseSuccessEvent(rankId, representative);
    coordinator.MarkRankEventEmitted(rankId);
}

bool ProjectParserDb::FinalizeRankOverlap(
    const std::string &rankId, const std::string &representative, const std::vector<std::string> &successfulSources) {
    std::vector<RankInterval> computing;
    std::vector<RankInterval> communication;
    std::optional<RankInterval> taskSpan;
    size_t usableSourceCount = 0;
    auto &databaseManager = DataBaseManager::Instance();
    for (const auto &source : successfulSources) {
        auto database =
            std::dynamic_pointer_cast<FullDb::DbTraceDataBase>(databaseManager.GetTraceDatabaseByFileId(source));
        if (database == nullptr) {
            ServerLog::Warn("Exclude rank overlap source without full DB connection. fileId:", source);
            continue;
        }
        const std::string deviceId = databaseManager.GetDeviceIdByFileIdAndRankId(source, rankId);
        FullDb::RANK_OVERLAP_INPUT input;
        if (deviceId.empty() || !database->QueryRankOverlapInput(deviceId, input)) {
            ServerLog::Warn("Exclude rank overlap source without usable raw input. fileId:", source);
            continue;
        }
        ++usableSourceCount;
        for (const auto &interval : input.computing) {
            computing.push_back({interval.startNs, interval.endNs});
        }
        for (const auto &interval : input.communication) {
            communication.push_back({interval.startNs, interval.endNs});
        }
        if (input.taskSpan.has_value()) {
            if (!taskSpan.has_value()) {
                taskSpan = {input.taskSpan->first, input.taskSpan->second};
            } else {
                taskSpan->startNs = std::min(taskSpan->startNs, input.taskSpan->first);
                taskSpan->endNs = std::max(taskSpan->endNs, input.taskSpan->second);
            }
        }
    }
    if (usableSourceCount == 0) {
        ServerLog::Warn("No usable raw rank overlap input; retain representative overlap. rankId:", rankId);
        return true;
    }

    const std::string representativeDeviceId = databaseManager.GetDeviceIdByFileIdAndRankId(representative, rankId);
    if (representativeDeviceId.empty()) {
        ServerLog::Error("Failed to locate representative device for rank overlap. rankId:", rankId);
        return false;
    }
    const auto rows = RankOverlapCalculator::Calculate(computing, communication, taskSpan);
    if (RankOverlapStore::Instance().Publish(rankId, representativeDeviceId, rows).empty()) {
        ServerLog::Error("Failed to publish derived rank overlap. rankId:", rankId);
        return false;
    }
    ServerLog::Info("Finalized rank overlap. rankId:", rankId, ", sources:", usableSourceCount, ", rows:", rows.size());
    return true;
}

void ProjectParserDb::SetBaseActionOfResponse(ImportActionResponse &response, const std::string &rankId,
    const std::string &host, const std::string &dbFile, int64_t projectType) {
    Action action;
    action.cardName = rankId;
    action.cluster = TrackInfoManager::Instance().GetClusterByFileId(dbFile);
    action.rankId = host + rankId;
    action.host = host.length() >= 1 ? host.substr(0, host.length() - 1) : "";
    action.result = true;
    action.fileId = dbFile;
    action.projectType = projectType;
    if (!dbFile.empty()) {
        action.cardPath = "Directory: " + FileUtil::GetRankIdFromPath(dbFile);
        action.dataPathList.push_back(FileUtil::GetParentPath(dbFile));
    }
    response.body.result.emplace_back(action);
}

ProjectTypeEnum ProjectParserDb::GetProjectType(const std::string &dataPath) {
    if (dataPath.empty()) {
        return ProjectTypeEnum::DB;
    }
    std::vector<std::string> frameworkFiles = FileUtil::FindFilesWithFilter(dataPath, std::regex(pytorchDBReg));
    if (frameworkFiles.empty()) {
        frameworkFiles = FileUtil::FindFilesWithFilter(dataPath, std::regex(mindsporeDBReg));
    }
    std::vector<std::string> msprofFiles = FileUtil::FindFilesWithFilter(dataPath, std::regex(msprofDBReg));
    std::vector<std::string> clusterPath = FileUtil::FindFilesWithFilter(dataPath, std::regex(clusterDBReg));
    uint64_t rankCount = frameworkFiles.size() + msprofFiles.size();
    // 如果rank的数据大于1个或导入数据包含了cluster_analysis.db文件，则判断需要进行集群分析
    bool isCluster = rankCount > 1 || clusterPath.size() > 0;
    return isCluster ? ProjectTypeEnum::DB_CLUSTER : ProjectTypeEnum::DB;
}

std::vector<std::string> ProjectParserDb::GetParseFileByImportFile(const std::string &importFile, std::string &error) {
    DataBaseManager::Instance().SetDataType(DataType::DB, importFile);
    std::vector<std::string> frameworkFiles = FileUtil::FindFilesWithFilter(importFile, std::regex(pytorchDBReg));
    if (frameworkFiles.empty()) {
        frameworkFiles = FileUtil::FindFilesWithFilter(importFile, std::regex(mindsporeDBReg));
    }
    std::vector<std::string> msprofFiles = FileUtil::FindFilesWithFilter(importFile, std::regex(msprofDBReg));
    if (frameworkFiles.empty() && msprofFiles.empty()) {
        error = "No parsable db files found";
        ServerLog::Info(error);
        return {importFile};
    }
    std::vector<std::string> reportFiles = {};
    if (!frameworkFiles.empty()) {
        reportFiles = frameworkFiles;
        DataBaseManager::Instance().SetFileType(FileType::PYTORCH, importFile);
    } else {
        reportFiles = msprofFiles;
        DataBaseManager::Instance().SetFileType(FileType::MS_PROF, importFile);
    }
    std::vector<std::string> res;
    for (const auto &item : reportFiles) {
        res.push_back(FileUtil::IsRegularFile(importFile) ? item : FileUtil::GetParentPath(item));
    }
    return res;
}

// LCOV_EXCL_BR_START
void ProjectParserDb::ParserBaseline(
    const Global::ProjectExplorerInfo &projectInfo, Global::BaselineInfo &baselineInfo) {
    if (projectInfo.fileInfoMap.empty()) {
        return;
    }
    if (baselineInfo.isCluster) {
        ProjectParserDb::ParseBaselineClusterInfo(projectInfo, baselineInfo);
        return;
    }
    std::string parseFilePath = baselineInfo.parsedFilePath;
    std::string file = GetBaselineDbFile(parseFilePath);
    if (file.empty()) {
        return;
    }
    bool isParsed = Timeline::DataBaseManager::Instance().IsContainDatabasePath(file);
    auto hostInfoMap = GetReportFiles({projectInfo}, parseFilePath);
    if (std::empty(hostInfoMap)) {
        Global::BaselineManager::Instance().SetBaselineInfo(baselineInfo);
        baselineInfo.errorMessage = "Can't get host info, and failed to compare!";
        return;
    }
    FilterHostMap(hostInfoMap, parseFilePath);
    if (std::empty(hostInfoMap.begin()->second) || std::empty(hostInfoMap.begin()->second.begin()->second)) {
        Global::BaselineManager::Instance().SetBaselineInfo(baselineInfo);
        baselineInfo.errorMessage = "Can't get rank info, and failed to compare!";
        return;
    }
    const std::string cardId = hostInfoMap.begin()->first + hostInfoMap.begin()->second.begin()->second[0];
    baselineInfo.rankId = cardId;
    baselineInfo.cardId = "Baseline_" + cardId;
    baselineInfo.cardName = baselineInfo.cardId;
    baselineInfo.host = hostInfoMap.begin()->first;
    baselineInfo.fileId = file;
    Global::BaselineManager::Instance().SetBaselineInfo(baselineInfo);
    CreateBaselineCommunicationDetailConnection(projectInfo, parseFilePath, file);
    // 基线新增独立 cardId 后，Timeline 的数据库及泳道映射必须统一使用 cardId；
    // 否则只能修复卡片颜色，详细泳道和框选仍可能命中相同 rankId 的对比卡数据。
    auto rankList = Timeline::TrackInfoManager::Instance().GetRankListByFileId(file, cardId);
    std::unordered_map<std::string, std::string> rankAndDeviceMap;
    for (const auto &rankInfo : rankList) {
        rankAndDeviceMap[rankInfo.rankName] = rankInfo.deviceId;
    }
    Timeline::TrackInfoManager::Instance().UpdateHost(baselineInfo.cardId, baselineInfo.host);
    Timeline::TrackInfoManager::Instance().UpdateDeviceMap(baselineInfo.cardId, rankAndDeviceMap);
    Timeline::TrackInfoManager::Instance().UpdateHostCardId(baselineInfo.cardId, file);
    for (auto &rankInfo : rankList) {
        rankInfo.rankId = baselineInfo.cardId;
        Timeline::TrackInfoManager::Instance().SetRankListByFileId(file, rankInfo);
        Timeline::DataBaseManager::Instance().UpdateRankIdToDeviceId(file, baselineInfo.cardId, rankInfo.deviceId);
    }
    Timeline::DataBaseManager::Instance().SetDbPathMapping(
        baselineInfo.cardId, file, "Baseline_" + baselineInfo.host + "Host");
    if (!Timeline::DataBaseManager::Instance().CreateTraceConnectionPool(baselineInfo.cardId, file)) {
        ServerLog::Error("Failed to create baseline connection pool. ");
    }
    if (isParsed) {
        ServerLog::Info("Baseline has parsed.");
        auto database = GetTraceDbConnect(file);
        if (database == nullptr) {
            ServerLog::Error("Failed to get baseline database when updating start time. cardId:", baselineInfo.cardId);
            return;
        }
        // 已解析的基线文件不会再走 Parse(cardId)，需把 SESSION 起点登记到 Baseline_ 标识上，
        // 避免 Memory/Timeline 用 cardId 取 offset 时回退到可能冲突的原始 rankId。
        database->UpdateStartTime(baselineInfo.cardId);
        return;
    }
    FullDb::FullDbParser::Instance().Parse(std::vector<std::string>{baselineInfo.cardId}, file);
}

void ProjectParserDb::FilterHostMap(std::map<std::string, HostInfo> &hostInfoMap, const std::string &filePath) {
    // filter files
    for (auto hostIt = hostInfoMap.begin(); hostIt != hostInfoMap.end();) {
        auto &ranksInfo = hostIt->second;
        for (auto it = ranksInfo.begin(); it != ranksInfo.end();) {
            if (it->first.find(filePath) == std::string::npos) {
                it = ranksInfo.erase(it);
            } else {
                it++;
            }
        }
        if (hostIt->second.empty()) {
            hostIt = hostInfoMap.erase(hostIt);
        } else {
            hostIt++;
        }
    }
}

void ProjectParserDb::ParseBaselineClusterInfo(
    const Global::ProjectExplorerInfo &projectInfos, BaselineInfo &baselineInfo) {
    std::vector<std::shared_ptr<ParseFileInfo>> clusterInfos = projectInfos.GetClusterInfos();
    if (clusterInfos.empty()) {
        auto cluster = std::make_shared<ParseFileInfo>();
        cluster->parseFilePath = projectInfos.fileName;
        cluster->type = ParseFileType::CLUSTER;
        cluster->clusterId = FileUtil::GetFileName(projectInfos.fileName);
        clusterInfos.emplace_back(cluster);
    }
    std::for_each(
        clusterInfos.begin(), clusterInfos.end(), [&baselineInfo](const std::shared_ptr<ParseFileInfo> &item) {
            // database先传空指针，等完成mstt解析之后再对该指针赋值
            ClusterFileParser clusterFileParser(
                item->parseFilePath, nullptr, item->clusterId + TimeUtil::Instance().NowStr());
            if (!clusterFileParser.ParserClusterOfDb()) {
                ServerLog::Warn("Failed to parse cluster db files");
            }
            baselineInfo.fileId = clusterFileParser.GetClusterDbPath();
        });
}

void ProjectParserDb::BuildProjectExploreInfo(ProjectExplorerInfo &info, const std::vector<std::string> &parsedFiles) {
    ProjectParserBase::BuildProjectExploreInfo(info, parsedFiles);
    std::for_each(parsedFiles.begin(), parsedFiles.end(),
        [&info](const auto &parsedFile) { ProjectParserDb::BuildProjectFromParseFile(info, parsedFile); });
}

void ProjectParserDb::BuildProjectFromParseFile(
    Dic::Module::Global::ProjectExplorerInfo &info, const std::string &parsedFile) {
    std::vector<std::string> parentFolders = GetParentFileList(info.fileName, parsedFile);
    // Db工程层次：project-cluster-host-rank
    auto parseFileInfoRank = std::make_shared<ParseFileInfo>();
    parseFileInfoRank->parseFilePath = parsedFile;
    parseFileInfoRank->type = ParseFileType::RANK;
    parseFileInfoRank->subId = parsedFile;
    parseFileInfoRank->curDirName = FileUtil::GetFileName(parsedFile);
    parseFileInfoRank->fileId = GetFileIdWithDb(parsedFile);
    parseFileInfoRank->projectType = info.projectType;
    // import single file
    if (FileUtil::IsRegularFile(parsedFile) && parseFileInfoRank->subId == info.fileName) {
        parseFileInfoRank->subId = FileUtil::GetFileName(parsedFile);
        info.AddSubParseFileInfo(info.fileName, ParseFileType::PROJECT, parseFileInfoRank);
        return;
    }
    // 设置cluster信息
    std::string cluster;
    std::string clusterPrefix;
    constexpr uint64_t clusterFolderCount = 2;
    if (parentFolders.size() >= clusterFolderCount && !IsMindFormsRankData(parentFolders)) {
        std::tie(cluster, clusterPrefix) = GetClusterInfo(parentFolders);
        if (info.GetSubParseFileInfo(clusterPrefix, ParseFileType::CLUSTER) == nullptr) {
            auto clusterInfo = std::make_shared<ParseFileInfo>();
            clusterInfo->subId = clusterPrefix;
            clusterInfo->type = ParseFileType::CLUSTER;
            clusterInfo->clusterId = FileUtil::GetFileName(cluster);
            clusterInfo->parseFilePath = clusterPrefix;
            clusterInfo->curDirName = FileUtil::GetFileName(cluster);
            clusterInfo->projectType = info.projectType;
            info.AddSubParseFileInfo(info.fileName, ParseFileType::PROJECT, clusterInfo);
        }
        parentFolders.erase(parentFolders.begin());
    }

    if (!clusterPrefix.empty()) {
        parseFileInfoRank->clusterId = FileUtil::GetFileName(cluster);
    } else {
        parseFileInfoRank->clusterId = FileUtil::GetFileName(info.fileName);
    }
    AddRankDeviceParseFileInfo(info, parseFileInfoRank);
}

void ProjectParserDb::ParseClusterInfo(
    const std::vector<Global::ProjectExplorerInfo> &projectInfos, bool isCluster, ProjectTypeEnum projectType) {
    auto clusterFilePath = Global::ProjectExplorerManager::GetClusterFilePath(projectInfos);
    if (clusterFilePath.empty()) {
        std::for_each(projectInfos.begin(), projectInfos.end(), [&clusterFilePath](const ProjectExplorerInfo &item) {
            auto cluster = std::make_shared<ParseFileInfo>();
            cluster->parseFilePath = item.fileName;
            cluster->type = ParseFileType::CLUSTER;
            cluster->clusterId = item.fileName;
            cluster->subParseFile = item.subParseFileInfo;
            clusterFilePath.emplace_back(cluster);
        });
    }
    auto clusterParse = [isCluster, projectType, this, &projectInfos](const std::shared_ptr<ParseFileInfo> &cluster) {
        ClusterParseThreadPoolExecutor::Instance().GetThreadPool()->AddTask(ClusterProcess,
            TraceIdManager::GetTraceId(), cluster, isCluster, projectType, dataPathToDbMap,
            projectInfos[0].projectName);
    };
    std::for_each(clusterFilePath.begin(), clusterFilePath.end(), clusterParse);
    Timeline::EventNotifyThreadPoolExecutor::Instance().GetThreadPool()->AddTask(
        ParsePostProcess, TraceIdManager::GetTraceId(), clusterFilePath);
}
// LCOV_EXCL_BR_STOP

std::string ProjectParserDb::GetFileIdWithDb(const std::string &filePath) {
    if (!FileUtil::IsFolder(filePath)) {
        return filePath;
    }
    std::vector<std::string> dbFiles = GetDbFilesInDir(filePath);
    if (dbFiles.empty()) {
        return filePath;
    }
    return dbFiles[0]; // 以找到的第一个文件为准
}

bool ProjectParserDb::IsThreadingAnalysisDbFile(const std::string &filePath) {
    if (FileUtil::IsFolder(filePath) || !StringUtil::EndWith(filePath, ".db")) {
        return false;
    }
    std::recursive_mutex databaseMutex;
    FullDb::DbTraceDataBase database(databaseMutex);
    return database.OpenDb(filePath, false) && database.IsThreadingAnalysisDatabase();
}

std::vector<std::string> ProjectParserDb::GetDbFilesInDir(const std::string &filePath) {
    std::vector<std::string> dbFiles;
    if (!FileUtil::IsFolder(filePath)) {
        const auto fileName = FileUtil::GetFileName(filePath);
        if (fileName == "platform.db") {
            return dbFiles;
        }
        dbFiles.emplace_back(filePath);
        static const std::regex msprofRegex(msprofDBReg);
        if (std::regex_match(fileName, msprofRegex)) {
            DataBaseManager::Instance().SetFileType(FileType::MS_PROF, filePath);
        } else if (std::regex_match(fileName, std::regex(npumonitorDBReg))) {
            DataBaseManager::Instance().SetFileType(FileType::PYTORCH, filePath);
        }
        DataBaseManager::Instance().SetDataType(DataType::DB, filePath);
        return dbFiles;
    }
    // 静态初始化，避免重复调用时正则编译开销
    static std::unordered_multimap<FileType, std::regex> dbRegex = {{FileType::PYTORCH, std::regex{pytorchDBReg}},
        {FileType::PYTORCH, std::regex{mindsporeDBReg}}, {FileType::MS_PROF, std::regex{msprofDBReg}}};
    for (const auto &pair : dbRegex) {
        FileType type = pair.first;
        auto &dbRegx = pair.second;
        std::vector<std::string> res = FileUtil::FindFilesWithFilter(filePath, dbRegx);
        if (!res.empty()) {
            std::for_each(res.begin(), res.end(), [&type](const auto &file) {
                DataBaseManager::Instance().SetDataType(DataType::DB, file);
                DataBaseManager::Instance().SetFileType(type, file);
            });
            return res;
        }
    }
    return {};
}
std::shared_ptr<FullDb::DbTraceDataBase> ProjectParserDb::GetTraceDbConnect(const std::string &fileId) {
    if (!Timeline::DataBaseManager::Instance().CreateTraceConnectionPool(fileId, fileId)) {
        ServerLog::Error("[ProjectParser] Failed to create connection pool. ", fileId);
    }
    auto db = Timeline::DataBaseManager::Instance().GetTraceDatabaseByFileId(fileId);
    if (db == nullptr) {
        ServerLog::Error("[ProjectParser] Failed to get connection.", fileId);
        return nullptr;
    }
    auto database = std::dynamic_pointer_cast<FullDb::DbTraceDataBase, Timeline::VirtualTraceDatabase>(db);
    if (database == nullptr) {
        ServerLog::Error(
            "[ProjectParser] Failed to convert virtual trace database to db trace database in getting report files.");
        return nullptr;
    }
    return database;
}
std::string ProjectParserDb::GetBaselineDbFile(const std::string &path) {
    std::vector<std::string> frameworkFiles = FileUtil::FindFilesWithFilter(path, std::regex(pytorchDBReg));
    if (frameworkFiles.empty()) {
        frameworkFiles = FileUtil::FindFilesWithFilter(path, std::regex(mindsporeDBReg));
    }
    std::vector<std::string> msprofFiles = FileUtil::FindFilesWithFilter(path, std::regex(msprofDBReg));
    if (frameworkFiles.empty() && msprofFiles.empty()) {
        return "";
    }
    std::string file;
    FileType fileType;
    if (!frameworkFiles.empty()) {
        fileType = FileType::PYTORCH;
        file = frameworkFiles[0];
    } else {
        fileType = FileType::MS_PROF;
        file = msprofFiles[0];
    }
    DataBaseManager::Instance().SetFileType(fileType, file);
    DataBaseManager::Instance().SetDataType(DataType::DB, file);
    return file;
}
void ProjectParserDb::SetRankDeviceMap(std::shared_ptr<ParseFileInfo> parseFileInfo,
    std::unordered_map<std::string, std::string> &rankDeviceMap, const std::string &deviceIdInMem,
    const std::string &rank) {
    if (parseFileInfo->type == DEVICE_CHIP) {
        rankDeviceMap.clear();
        rankDeviceMap[parseFileInfo->rankId] = parseFileInfo->deviceId;
        return;
    }
    if (rankDeviceMap.find(rank) != rankDeviceMap.end()) {
        parseFileInfo->deviceId = StringUtil::StrNumMax(rankDeviceMap[rank], parseFileInfo->deviceId);
    } else if (!deviceIdInMem.empty() && parseFileInfo->type != DEVICE_CHIP) {
        parseFileInfo->deviceId = StringUtil::StrNumMax(deviceIdInMem, parseFileInfo->deviceId);
    }
}

ProjectAnalyzeRegister<ProjectParserDb> pRegDB(ParserType::DB);
} // Module
} // Dic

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
#include <algorithm>
#include "ParamsParser.h"
#include "pch.h"
#include "SystemMemoryDatabase.h"
#include "SystemMemoryDatabaseDef.h"
#include "ProjectParserFactory.h"
#include "TimeUtil.h"
#include "ProjectExplorerManager.h"
#include "ProjectParserJson.h"
#include "MsprofFtraceImportService.h"
#include "NsysImportService.h"

namespace Dic::Module::Global {
namespace {
bool IsDerivedMsprofFtraceNode(const std::shared_ptr<ParseFileInfo> &file) {
    if (!file || file->projectType != static_cast<int64_t>(ProjectTypeEnum::DB_FTRACE) ||
        file->parseFilePath != file->fileId) {
        return false;
    }
    const std::string suffix = FullDb::MsprofFtraceImportService::ResourceId("");
    return file->fileId.size() > suffix.size() &&
        file->fileId.compare(file->fileId.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool IsDerivedFromNode(const std::shared_ptr<ParseFileInfo> &derived, const std::shared_ptr<ParseFileInfo> &source) {
    return IsDerivedMsprofFtraceNode(derived) && source && !IsDerivedMsprofFtraceNode(source) &&
        (derived->fileId == FullDb::MsprofFtraceImportService::ResourceId(source->fileId) ||
            FileUtil::IsSubDir(source->parseFilePath, derived->parseFilePath));
}

struct RemovedSources {
    std::set<std::string> ftrace;
    std::set<std::string> nsys;

    void Collect(const std::shared_ptr<ParseFileInfo> &file) {
        if (IsDerivedMsprofFtraceNode(file)) {
            ftrace.insert(file->fileId);
        } else if (file && file->projectType == static_cast<int64_t>(ProjectTypeEnum::NSYS_REP) &&
            file->type == ParseFileType::RANK && !file->fileId.empty()) {
            nsys.insert(file->fileId);
        }
    }

    // Called after commit, while no new project can add a reference.
    void Prune(ProjectExplorerManager &manager) {
        if (ftrace.empty() && nsys.empty()) {
            return;
        }
        for (const auto &project : manager.QueryProjectExplorer("", {})) {
            for (const auto &file : project.subParseFileInfo) {
                if (file) {
                    ftrace.erase(file->fileId);
                    nsys.erase(file->fileId);
                }
            }
        }
        for (const auto &fileId : nsys) {
            Timeline::NsysImportService::Instance().DeleteCache(fileId);
        }
    }
};

bool IsFtraceProfilingCompatible(ProjectTypeEnum importProjectType, const std::string &importFilePath,
    ProjectTypeEnum existedProjectType, const std::string &existedFilePath) {
    auto isFtraceData = [](ProjectTypeEnum projectType, const std::string &filePath) {
        if (projectType == ProjectTypeEnum::DB_FTRACE) {
            return true;
        }
        if (projectType != ProjectTypeEnum::TRACE && projectType != ProjectTypeEnum::TEXT_CLUSTER) {
            return false;
        }
        return ProjectParserJson::IsFtraceJsonData(filePath);
    };
    auto isProfilingData = [](ProjectTypeEnum projectType) {
        switch (projectType) {
        case ProjectTypeEnum::DB:
        case ProjectTypeEnum::DB_CLUSTER:
        case ProjectTypeEnum::DB_NPUMONITOR:
        case ProjectTypeEnum::TRACE:
        case ProjectTypeEnum::TEXT_CLUSTER:
            return true;
        default:
            return false;
        }
    };

    bool importIsFtrace = isFtraceData(importProjectType, importFilePath);
    bool existedIsFtrace = isFtraceData(existedProjectType, existedFilePath);
    if (!importIsFtrace && !existedIsFtrace) {
        return false;
    }
    if (importIsFtrace && existedIsFtrace) {
        return true;
    }
    return (importIsFtrace && isProfilingData(existedProjectType)) ||
        (existedIsFtrace && isProfilingData(importProjectType));
}
} // namespace

ProjectExplorerManager &ProjectExplorerManager::Instance() {
    static ProjectExplorerManager instance;
    return instance;
}

bool ProjectExplorerManager::UpdateProjectName(const std::string &oldProjectName, const std::string &newProjectName) {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return false;
    }
    if (!db->UpdateProjectName(oldProjectName, newProjectName)) {
        return false;
    }
    return true;
}

std::vector<ProjectExplorerInfo> ProjectExplorerManager::QueryProjectExplorer(
    const std::string &projectName, const std::vector<std::string> &dataPathList) {
    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return {};
    }
    std::vector<std::string> projectNameList;
    if (!projectName.empty()) {
        projectNameList.push_back(projectName);
    }
    std::vector<ProjectExplorerInfo> projectExplorerList =
        db->QueryProjectExplorerData(projectNameList, std::vector<std::string>());
    std::vector<int64_t> projectExplorerIdList;
    for (const auto &item : projectExplorerList) {
        projectExplorerIdList.push_back(item.id);
    }
    std::map<int64_t, std::vector<std::shared_ptr<ParseFileInfo>>> parseFileInfoMap =
        db->QueryParseFileInfo(projectExplorerIdList, dataPathList);
    std::vector<ProjectExplorerInfo> res;
    for (auto &item : projectExplorerList) {
        if (parseFileInfoMap.find(item.id) != parseFileInfoMap.end()) {
            RebuildParseFileInfo(item, parseFileInfoMap[item.id]);
            res.push_back(item);
        }
    }
    return res;
}

bool ProjectExplorerManager::SaveProjectExplorer(const ProjectExplorerInfo &projectExplorerInfo, bool isConflict) {
    return SaveProjectExplorers({projectExplorerInfo}, isConflict);
}

bool ProjectExplorerManager::SaveProjectExplorers(const std::vector<ProjectExplorerInfo> &projects, bool isConflict) {
    if (projects.empty() || projects.front().projectName.empty()) {
        return false;
    }
    // db初始化
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return false;
    }
    if (!db->StartTransaction()) {
        return false;
    }
    // 如果存在冲突，则需要清空老项目内容，如果处理失败，则事务回滚
    RemovedSources removed;
    if (isConflict) {
        const auto &name = projects.front().projectName;
        std::vector<int64_t> oldIds;
        for (const auto &old : QueryProjectExplorer(name, {})) {
            oldIds.push_back(old.id);
            for (const auto &file : old.subParseFileInfo) {
                removed.Collect(file);
            }
        }
        if ((!oldIds.empty() && !db->DeleteParsedFile(oldIds, {})) || !db->DeleteFileMenu({name}, {})) {
            db->RollbackTransaction();
            return false;
        }
    }

    // 将导入数据进行落盘，如果失败则回滚
    for (const auto &project : projects) {
        if (!SaveProjectExplorerToDb(project.projectName, project)) {
            db->RollbackTransaction();
            return false;
        }
    }
    // 提交事务
    if (!db->EndTransaction()) {
        db->RollbackTransaction();
        return false;
    }
    removed.Prune(*this);
    lock.unlock();
    for (const auto &fileId : removed.ftrace) {
        FullDb::MsprofFtraceImportService::Instance().Remove(fileId);
    }
    return true;
}

bool ProjectExplorerManager::SaveProjectExplorerToDb(
    const std::string &projectName, const ProjectExplorerInfo &projectExplorerInfo) {
    if (!db->InsertDuplicateUpdateProject(projectExplorerInfo)) {
        return false;
    }
    std::vector<ProjectExplorerInfo> projectExplorerInfoData =
        db->QueryProjectExplorerData(std::vector<std::string>{projectName}, std::vector<std::string>());
    if (projectExplorerInfoData.empty()) {
        return false;
    }
    std::unordered_map<std::string, int64_t> ukIdMap;
    for (const auto &item : projectExplorerInfoData) {
        if (item.projectType != projectExplorerInfo.projectType) {
            continue;
        }
        ukIdMap[item.projectName + item.fileName] = item.id;
    }

    std::vector<std::shared_ptr<ParseFileInfo>> parseFileInfos;
    std::string uk = projectExplorerInfo.projectName + projectExplorerInfo.fileName;
    if (ukIdMap.find(uk) == ukIdMap.end()) {
        return false;
    }
    int64_t id = ukIdMap[projectExplorerInfo.projectName + projectExplorerInfo.fileName];
    for (auto &item : projectExplorerInfo.fileInfoMap) {
        item.second->projectExplorerId = id;
        parseFileInfos.push_back(item.second);
    }
    return db->InsertDuplicateUpdateParsedFile(parseFileInfos);
}

bool ProjectExplorerManager::InitSystemMemoryDb() {
    if (!db) {
        if (systemMemoryDbPath.empty()) {
            InitSystemMemoryDbPath(Server::ParamsParser::Instance().GetOption().logPath);
        }
        db = std::make_unique<SystemMemoryDatabase>(mutex);
    }
    // 如果db已经打开，则直接返回
    if (db->IsOpen()) {
        return true;
    }
    // 打开db
    if (!db->OpenDb(systemMemoryDbPath, false)) {
        return false;
    }
    // 判断db是否发生版本变更，如果是，则进行数据表删除操作
    if (db->IsDatabaseVersionChange() && !db->DropAllTable()) {
        return false;
    }
    // db配置并创建表
    if (db->SetConfig() && db->CreateTable() && db->SetDataBaseVersion()) {
        return true;
    }
    return false;
}

bool ProjectExplorerManager::DeleteProjectAndFilePath(
    const std::string &projectName, const std::vector<std::string> &filePathList) {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (projectName.empty() && filePathList.empty()) {
        return true;
    }
    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return false;
    }

    // 获取项目下所有内容
    std::vector<ProjectExplorerInfo> infos = QueryProjectExplorer(projectName, std::vector<std::string>());
    if (infos.empty()) {
        return true;
    }
    std::vector<int64_t> projectIdList;
    std::vector<int64_t> needDeleteImportFileList;
    std::vector<int64_t> needDeleteParseFileIdList;
    RemovedSources removed;
    for (auto &project : infos) {
        projectIdList.push_back(project.id);
        std::set<int64_t> selectedIds;
        std::vector<std::shared_ptr<ParseFileInfo>> selectedSources;
        for (const auto &item : project.subParseFileInfo) {
            if (filePathList.empty() ||
                std::find(filePathList.begin(), filePathList.end(), item->parseFilePath) != filePathList.end()) {
                if (IsDerivedMsprofFtraceNode(item)) {
                    // A logical resource is a leaf even when its identity resembles a source subdirectory.
                    selectedIds.insert(item->id);
                } else {
                    const auto deleteList = project.GetFileIdsToDelete(item);
                    selectedIds.insert(deleteList.begin(), deleteList.end());
                    selectedSources.push_back(item);
                }
            }
        }
        for (const auto &item : project.subParseFileInfo) {
            if (std::any_of(selectedSources.begin(), selectedSources.end(),
                    [&item](const auto &source) { return IsDerivedFromNode(item, source); })) {
                selectedIds.insert(item->id);
            }
        }
        const bool isNeedDeleteImportData =
            std::all_of(project.subParseFileInfo.begin(), project.subParseFileInfo.end(),
                [&selectedIds](const auto &item) { return selectedIds.count(item->id) != 0; });
        if (isNeedDeleteImportData) {
            needDeleteImportFileList.push_back(project.id);
        }
        needDeleteParseFileIdList.insert(needDeleteParseFileIdList.end(), selectedIds.begin(), selectedIds.end());
        for (const auto &item : project.subParseFileInfo) {
            if (selectedIds.count(item->id) != 0) {
                removed.Collect(item);
            }
        }
    }

    // An unmatched logical path must not become an unqualified delete of every parsed file in the project.
    if (!filePathList.empty() && needDeleteParseFileIdList.empty()) {
        return true;
    }
    if (!db->StartTransaction()) {
        return false;
    }
    if ((!needDeleteImportFileList.empty() && !db->DeleteFileMenu({projectName}, needDeleteImportFileList)) ||
        !db->DeleteParsedFile(projectIdList, needDeleteParseFileIdList) || !db->EndTransaction()) {
        db->RollbackTransaction();
        return false;
    }
    removed.Prune(*this);
    lock.unlock();
    for (const auto &fileId : removed.ftrace) {
        FullDb::MsprofFtraceImportService::Instance().Remove(fileId);
    }
    return true;
}

ProjectErrorType ProjectExplorerManager::CheckProjectConflict(
    const std::string &projectName, const std::string &filePath) {
    if (projectName.empty() || filePath.empty()) {
        return ProjectErrorType::OTHER;
    }

    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return ProjectErrorType::OTHER;
    }
    std::vector<ProjectExplorerInfo> infos =
        db->QueryProjectExplorerData(std::vector<std::string>{projectName}, std::vector<std::string>());

    // 校验是否导入的数据是否是历史导入过的
    std::set<std::string> curFilePathList;
    for (const auto &item : infos) {
        curFilePathList.insert(item.fileName);
    }
    if (curFilePathList.count(filePath) != 0) {
        return ProjectErrorType::TRANSFER_PROJECT;
    }
    if (infos.empty()) {
        return ProjectErrorType::NO_ERRORS;
    }
    // Existing import compatibility rules compare against the first file. A mixed Nsight
    // project must check every source so a report cannot bridge incompatible Ascend types.
    const auto importTypes = ParserFactory::GetImportTypes(filePath);
    std::vector<ProjectTypeEnum> projectTypes;
    for (const auto type : importTypes) {
        projectTypes.push_back(ParserFactory::GetProjectParser(type)->GetProjectType(filePath));
    }
    const bool mixedReport =
        std::find(importTypes.begin(), importTypes.end(), ParserType::NSYS_REP) != importTypes.end() ||
        std::any_of(infos.begin(), infos.end(),
            [](const auto &entry) { return entry.projectType == static_cast<int>(ProjectTypeEnum::NSYS_REP); });
    const size_t sourcesToCheck = mixedReport ? infos.size() : 1;
    for (size_t index = 0; index < sourcesToCheck; ++index) {
        const auto &existing = infos[index];
        if (existing.projectType < static_cast<int>(ProjectTypeEnum::DB) ||
            existing.projectType > static_cast<int>(ProjectTypeEnum::OTHER)) {
            Server::ServerLog::Error("Invalid stored project type: ", existing.projectType);
            return ProjectErrorType::OTHER;
        }
        if (existing.importType == "drag") {
            return ProjectErrorType::PROJECT_NAME_CONFLICT;
        }
        const auto existingType = static_cast<ProjectTypeEnum>(existing.projectType);
        if (std::any_of(projectTypes.begin(), projectTypes.end(), [&](ProjectTypeEnum type) {
                return isFileConflict(type, existingType) && !IsNsysTimelineCompatible(type, existingType) &&
                    !IsFtraceProfilingCompatible(type, filePath, existingType, existing.fileName);
            })) {
            return ProjectErrorType::PROJECT_NAME_CONFLICT;
        }
    }
    return ProjectErrorType::NO_ERRORS;
}

void ProjectExplorerManager::UpdateProjectDbPath(
    const std::string &projectName, const std::map<std::string, std::vector<std::string>> &dataPathToDbMap) {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (projectName.empty()) {
        return;
    }
    if (!InitSystemMemoryDb()) {
        Server::ServerLog::Error("Failed to open database. path:", systemMemoryDbPath);
        return;
    }
    db->StartTransaction();
    for (auto &it : dataPathToDbMap) {
        std::string dbPathStr = StringUtil::join(it.second, ",");
        db->UpdateProjectDbPath(projectName, it.first, dbPathStr);
    }
    db->EndTransaction();
}

void ProjectExplorerManager::InitSystemMemoryDbPath(const std::string &filePath) {
    std::string path = FileUtil::SplicePath(filePath, "system_memory.db");
#ifdef _WIN32
    systemMemoryDbPath = path;
#else
    systemMemoryDbPath = path;
#endif
}

bool ProjectExplorerManager::IsClusterData(const std::string &projectName) {
    if (projectName.empty()) {
        return false;
    }
    const auto projects = QueryProjectExplorer(projectName, {});
    return std::any_of(projects.begin(), projects.end(), [](const auto &project) {
        const auto type = static_cast<ProjectTypeEnum>(project.projectType);
        return type == ProjectTypeEnum::TEXT_CLUSTER || type == ProjectTypeEnum::DB_CLUSTER;
    });
}

bool ProjectExplorerManager::ClearProjectExplorer(const std::vector<std::string> &projectNameList) {
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (db == nullptr) {
        Server::ServerLog::Warn("System db not init!");
        return true;
    }
    RemovedSources removed;
    std::vector<int64_t> projectIdList;
    for (const auto &project : QueryProjectExplorer("", {})) {
        if (!projectNameList.empty()) {
            if (std::find(projectNameList.begin(), projectNameList.end(), project.projectName) ==
                projectNameList.end()) {
                continue;
            }
            projectIdList.push_back(project.id);
        }
        for (const auto &file : project.subParseFileInfo) {
            removed.Collect(file);
        }
    }
    // An empty ID filter means all rows in DeleteParsedFile.
    if (!projectNameList.empty() && projectIdList.empty()) {
        return db->DeleteFileMenu(projectNameList, {});
    }
    if (!db->StartTransaction()) {
        return false;
    }

    // 删除两个表中对应的数据
    if (db->DeleteFileMenu(projectNameList, {}) && db->DeleteParsedFile(projectIdList, {})) {
        // 删除成功，提交事务
        if (!db->EndTransaction()) {
            db->RollbackTransaction();
            Server::ServerLog::Error("Fail to commit project explorer cleanup.");
            return false;
        }
        removed.Prune(*this);
        lock.unlock();
        auto &ftrace = FullDb::MsprofFtraceImportService::Instance();
        if (projectNameList.empty()) {
            ftrace.Reset();
        } else {
            for (const auto &fileId : removed.ftrace) {
                ftrace.Remove(fileId);
            }
        }
        Server::ServerLog::Info("Success to clear project explorer.");
        return true;
    }
    // 如果出现其中一个表删除失败的清空，则进行事务回滚
    db->RollbackTransaction();
    Server::ServerLog::Error("Fail to clear project explorer.");
    return false;
}

ProjectTypeEnum ProjectExplorerManager::GetProjectType(const std::vector<ProjectExplorerInfo> &projectInfo) {
    // 外层保证入参不为空
    std::set<ProjectTypeEnum> projectTypeSet;
    for (const auto &item : projectInfo) {
        if (item.projectType < static_cast<int>(ProjectTypeEnum::DB) ||
            item.projectType > static_cast<int>(ProjectTypeEnum::OTHER)) {
            Server::ServerLog::Warn("Ignore project type. project type is: ", std::to_string(item.projectType));
            continue;
        }
        projectTypeSet.insert(static_cast<ProjectTypeEnum>(item.projectType));
    }

    if (projectTypeSet.size() == 1) {
        return *projectTypeSet.begin();
    }

    std::set<ProjectTypeEnum> dbProjectTypeSet = {ProjectTypeEnum::DB_CLUSTER, ProjectTypeEnum::DB};
    std::set<ProjectTypeEnum> dbTypeDifference;
    std::set_difference(dbProjectTypeSet.begin(), dbProjectTypeSet.end(), projectTypeSet.begin(), projectTypeSet.end(),
        std::inserter(dbTypeDifference, dbTypeDifference.begin()));
    if (dbTypeDifference.empty()) {
        return ProjectTypeEnum::DB_CLUSTER;
    }

    std::set<ProjectTypeEnum> textProjectTypeSet = {ProjectTypeEnum::TEXT_CLUSTER, ProjectTypeEnum::TRACE};
    std::set<ProjectTypeEnum> textTypeDifference;
    std::set_difference(textProjectTypeSet.begin(), textProjectTypeSet.end(), projectTypeSet.begin(),
        projectTypeSet.end(), std::inserter(textTypeDifference, textTypeDifference.begin()));
    if (dbTypeDifference.empty()) {
        return ProjectTypeEnum::TEXT_CLUSTER;
    }
    return *projectTypeSet.begin();
}

std::vector<std::shared_ptr<ParseFileInfo>> ProjectExplorerManager::GetClusterFilePath(
    const std::vector<ProjectExplorerInfo> &projectInfo) {
    std::vector<std::shared_ptr<ParseFileInfo>> res;
    for (const auto &item : projectInfo) {
        if (item.projectType == static_cast<int>(ProjectTypeEnum::TEXT_CLUSTER) ||
            item.projectType == static_cast<int>(ProjectTypeEnum::DB_CLUSTER)) {
            auto clusters = item.GetClusterInfos();
            std::copy(clusters.begin(), clusters.end(), std::back_inserter(res));
        }
    }
    return res;
}

void ProjectExplorerManager::RebuildParseFileInfo(
    ProjectExplorerInfo &projectInfo, std::vector<std::shared_ptr<ParseFileInfo>> &parseFileInfos) {
    if (parseFileInfos.empty()) {
        return;
    }
    std::sort(parseFileInfos.begin(), parseFileInfos.end(),
        [](const auto &lh, const auto &rh) { return lh->type < rh->type; });
    std::for_each(parseFileInfos.begin(), parseFileInfos.end(), [&projectInfo](const auto &fileInfo) {
        if (projectInfo.projectType == static_cast<int>(ProjectTypeEnum::NSYS_REP) &&
            fileInfo->type == ParseFileType::RANK &&
            projectInfo.GetSubParseFileInfo(projectInfo.fileName, ParseFileType::PROJECT)) {
            fileInfo->curDirName = fileInfo->subId;
            projectInfo.AddSubParseFileInfo(projectInfo.fileName, ParseFileType::PROJECT, fileInfo);
            return;
        }
        fileInfo->curDirName =
            IsDerivedMsprofFtraceNode(fileInfo) ? "Ftrace" : FileUtil::GetFileName(fileInfo->parseFilePath);
        projectInfo.AddSubParseFileInfo(fileInfo);
    });
}

bool ProjectExplorerManager::IsTextMultiCluster(const std::string &projectName) {
    if (projectName.empty()) {
        return false;
    }
    const auto projects = QueryProjectExplorer(projectName, {});
    return std::any_of(projects.begin(), projects.end(), [](const auto &project) {
        return project.projectType == static_cast<int>(ProjectTypeEnum::TEXT_CLUSTER) &&
            project.GetClusterInfos().size() > 1;
    });
}

bool ProjectExplorerManager::UpdateParseFileInfo(
    const std::string &projectName, const std::vector<std::shared_ptr<ParseFileInfo>> &parseFileInfo) {
    if (projectName.empty() || parseFileInfo.empty()) {
        return false;
    }
    if (db == nullptr) {
        return false;
    }
    return db->InsertDuplicateUpdateParsedFile(parseFileInfo);
}
}

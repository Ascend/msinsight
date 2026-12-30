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
#include "FileUtil.h"
#include "pch.h"
#include <algorithm>
#include <queue>
#include "WsSessionManager.h"
#include "ProjectExplorerManager.h"
#include "CheckProjectValidHandler.h"

namespace Dic {
namespace Module {
using namespace Dic::Server;
using namespace Global;

namespace {
constexpr long long CSV_SIZE = 2ULL * 1024 * 1024 * 1024;
constexpr long long JSON_AND_BIN_SIZE = 10ULL * 1024 * 1024 * 1024;
constexpr uint64_t PATH_COUNT_LIMIT = 1000000; // 遍历路径数和待校验队列长度上限
std::unordered_map<std::string, long long> FILE_MAX_SIZE = {{".csv", CSV_SIZE}, {".json", JSON_AND_BIN_SIZE},
    {".bin", JSON_AND_BIN_SIZE}, {".db", JSON_AND_BIN_SIZE}, {NSYS_REPORT_SUFFIX, JSON_AND_BIN_SIZE}};

struct PathCheckQueueItem {
    std::string path;
    int layer = 0;
};

void AddCheckError(std::vector<ProjectCheckBody::ErrorDetail> &errors, ProjectErrorType error, const std::string &path,
    const std::string &message, int layer) {
    errors.emplace_back(ProjectCheckBody::ErrorDetail{
        .layer = layer,
        .error = static_cast<int>(error),
        .path = path,
        .message = message.empty() ? "Project path check failed." : message,
    });
}

void UpdatePrimaryError(ProjectErrorType &error, const std::vector<ProjectCheckBody::ErrorDetail> &errors) {
    if (error != ProjectErrorType::NO_ERRORS || errors.empty()) {
        return;
    }
    const auto blockingError = std::find_if(errors.begin(), errors.end(), [](const auto &detail) {
        const auto type = static_cast<ProjectErrorType>(detail.error);
        return type == ProjectErrorType::IS_UNSAFE_PATH || type == ProjectErrorType::FILE_NOT_EXISTS ||
            type == ProjectErrorType::FILE_TOO_DEEP || type == ProjectErrorType::TOO_MANY_PATHS;
    });
    const auto &primaryError = blockingError == errors.end() ? errors.front() : *blockingError;
    error = static_cast<ProjectErrorType>(primaryError.error);
}

std::string GetFileExtension(const std::string &filePath) {
    std::string fileName = FileUtil::GetFileName(filePath);
    if (FileUtil::HasNsysReportSuffix(fileName)) {
        return NSYS_REPORT_SUFFIX;
    }
    if (fileName.empty() || fileName == "." || fileName == "..") {
        return "";
    }
    auto dotPos = fileName.find_last_of('.');
    if (dotPos == std::string::npos || dotPos == 0) {
        return "";
    }
    return fileName.substr(dotPos);
}
}

bool Dic::Module::CheckProjectValidHandler::HandleRequest(std::unique_ptr<Request> requestPtr) {
    auto &request = dynamic_cast<ProjectCheckValidRequest &>(*requestPtr.get());
    std::unique_ptr<ProjectCheckValidResponse> responsePtr = std::make_unique<ProjectCheckValidResponse>();
    ProjectCheckValidResponse &response = *responsePtr;
    SetBaseResponse(request, response);
    ProjectErrorType error = ProjectErrorType::NO_ERRORS;
    std::vector<ProjectCheckBody::ErrorDetail> errors;
    CheckRequestParamsValid(request.params, error, errors);
    response.body.error = error;
    response.body.result = static_cast<int>(error);
    response.body.errorDetail = std::move(errors);
    SendResponse(std::move(responsePtr), true);
    return true;
}

bool Dic::Module::CheckProjectValidHandler::CheckRequestParamsValid(
    ProjectCheckParams &params, ProjectErrorType &error, std::vector<ProjectCheckBody::ErrorDetail> &errors) {
    std::string errorMsg;
    if (params.dataPath.empty()) {
        error = ProjectErrorType::FILE_NOT_EXISTS;
        AddCheckError(errors, error, "", "File not exist.", 0);
        return false;
    }
    if (!CheckPathByBfs(params.dataPath, error, errors)) {
        return false;
    }
    if (!params.ConvertToRealPath(errorMsg)) {
        error = ProjectErrorType::FILE_NOT_EXISTS;
        AddCheckError(errors, error, params.dataPath.empty() ? "" : params.dataPath.front(), errorMsg, 0);
        return false;
    }
    error = ProjectExplorerManager::Instance().CheckProjectConflict(params.projectName, params.dataPath[0]);
    if (error != ProjectErrorType::NO_ERRORS) {
        return false;
    }
    return true;
}

bool Dic::Module::CheckProjectValidHandler::CheckProjectFile(const std::string &filePath, ProjectErrorType &error,
    std::vector<ProjectCheckBody::ErrorDetail> &errors, int layer) {
    std::string extension = GetFileExtension(filePath);
    if (FILE_MAX_SIZE.count(extension) == 0) {
        return true;
    }
    if (!CheckFileSize(filePath, extension)) {
        error = ProjectErrorType::EXISTING_LARGE_FILES;
        AddCheckError(errors, error, filePath, "The file size exceeds the limit.", layer);
        return false;
    }
    if (!FileUtil::CheckFilePathLength(filePath)) {
        error = ProjectErrorType::EXCEEDS_MXIMUN_LENGTH;
        AddCheckError(errors, error, filePath, "The file path length exceeds the limit.", layer);
        return false;
    }
    return true;
}

bool Dic::Module::CheckProjectValidHandler::CheckFileSize(const std::string &filePath, const std::string &extension) {
    if (FileUtil::GetFileSize(filePath.c_str()) > FILE_MAX_SIZE[extension]) {
        return false;
    }
    return true;
}
bool CheckProjectValidHandler::CheckPathSafety(
    const std::string &path, ProjectErrorType &error, std::vector<ProjectCheckBody::ErrorDetail> &errors, int layer) {
    auto checkResult = FileUtil::IsFolder(path) ? FileUtil::CheckPathSecurity(path)
                                                : FileUtil::CheckPathSecurity(path, CHECK_FILE_READ);
    if (!checkResult) {
        error = ProjectErrorType::IS_UNSAFE_PATH;
        AddCheckError(errors, error, path, checkResult.errMsg, layer);
        return false;
    }
    if (FileUtil::IsFolder(path)) {
        return true;
    }
    if (!FileUtil::IsRegularFile(path)) {
        error = ProjectErrorType::IS_NOT_REGULAR_FILE;
        AddCheckError(errors, error, path, "The path is not a regular file.", layer);
        return false;
    }
    return true;
}

bool EnqueuePath(std::queue<PathCheckQueueItem> &pending, const std::string &path, int layer) {
    if (pending.size() >= PATH_COUNT_LIMIT) {
        return false;
    }
    pending.push({path, layer});
    return true;
}

bool EnqueueSubPaths(const PathCheckQueueItem &item, std::queue<PathCheckQueueItem> &pending,
    std::vector<ProjectCheckBody::ErrorDetail> &errors) {
    std::vector<std::string> folders;
    std::vector<std::string> files;
    if (!FileUtil::FindFolders(item.path, folders, files, false)) {
        AddCheckError(errors, ProjectErrorType::IS_UNSAFE_PATH, item.path, "Open directory failed.", item.layer);
        return true;
    }
    std::vector<std::string> subPaths;
    subPaths.reserve(folders.size() + files.size());
    for (const auto &folder : folders) {
        subPaths.emplace_back(FileUtil::SplicePath(item.path, folder));
    }
    for (const auto &file : files) {
        subPaths.emplace_back(FileUtil::SplicePath(item.path, file));
    }
    std::sort(subPaths.begin(), subPaths.end());
    for (const auto &subPath : subPaths) {
        if (!EnqueuePath(pending, subPath, item.layer + 1)) {
            return false;
        }
    }
    return true;
}

bool CheckProjectValidHandler::CheckPathByBfs(const std::vector<std::string> &paths, ProjectErrorType &error,
    std::vector<ProjectCheckBody::ErrorDetail> &errors) {
    std::queue<PathCheckQueueItem> pending;
    bool canContinue = true;
    for (const auto &path : paths) {
        canContinue = EnqueuePath(pending, path, 0);
        if (!canContinue) {
            break;
        }
    }
    uint64_t fileCount = 0;
    while (!pending.empty() && canContinue) {
        auto item = pending.front();
        pending.pop();
        if (++fileCount > PATH_COUNT_LIMIT) {
            canContinue = false;
            break;
        }
        ProjectErrorType itemError = ProjectErrorType::NO_ERRORS;
        if (!CheckPathSafety(item.path, itemError, errors, item.layer)) {
            continue;
        }
        if (FileUtil::IsFilePathExist(item.path) && !CheckProjectFile(item.path, itemError, errors, item.layer)) {
            continue;
        }
        if (FileUtil::IsFolder(item.path)) {
            if (item.layer > FileUtil::MAX_DIRECTORY_SCAN_DEPTH) {
                const std::string message =
                    "Directory nesting exceeds " + std::to_string(FileUtil::MAX_DIRECTORY_SCAN_DEPTH) + " levels.";
                AddCheckError(errors, ProjectErrorType::FILE_TOO_DEEP, item.path, message, item.layer);
                continue;
            }
            canContinue = EnqueueSubPaths(item, pending, errors);
        }
    }
    if (!canContinue) {
        const std::string importPath = paths.size() == 1 ? paths.front() : "";
        const std::string message =
            "The number of files and folders in this import exceeds " + std::to_string(PATH_COUNT_LIMIT) + ".";
        error = ProjectErrorType::TOO_MANY_PATHS;
        AddCheckError(errors, error, importPath, message, 0);
    }
    UpdatePrimaryError(error, errors);
    return errors.empty();
}
}
}

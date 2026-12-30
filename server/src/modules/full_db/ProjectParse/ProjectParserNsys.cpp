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

#include "ProjectParserNsys.h"
#include <algorithm>
#include <array>
#include <filesystem>
#include <regex>
#include <set>
#include "EventNotifyThreadPoolExecutor.h"
#include "HashUtil.h"
#include "NsysImportService.h"
#include "ParamsParser.h"
#include "ProjectAnalyze.h"

namespace Dic::Module {
using namespace Timeline;
namespace {
constexpr std::string_view REPORT_HEADER = "NVIDIA Tegra Profiler Report ";

std::string SourceKey(const std::string &path) { return HashUtil::CalculateSha256(FileUtil::GetRealPath(path)); }

}

bool ProjectParserNsys::IsReportFile(const std::string &path) {
    return FileUtil::HasNsysReportSuffix(FileUtil::GetFileName(path)) && FileUtil::IsRegularFile(path);
}

std::vector<std::string> ProjectParserNsys::FindReports(const std::string &path) {
    if (!FileUtil::IsFolder(path)) {
        return IsReportFile(path) ? std::vector<std::string>{path} : std::vector<std::string>{};
    }
    static const std::regex reportName(R"(.*\.nsys-rep)", std::regex::icase);
    auto reports = FileUtil::FindAllFilesByRegex(path, reportName);
    std::sort(reports.begin(), reports.end());
    return reports;
}

std::vector<std::string> ProjectParserNsys::GetParseFileByImportFile(const std::string &path, std::string &error) {
    auto reports = FindReports(path);
    if (reports.empty()) {
        error = "No Nsight Systems reports found in " + path;
    }
    for (const auto &report : reports) {
        std::array<char, REPORT_HEADER.size()> buffer{};
        auto input = FileUtil::OpenRead(report, std::ios::binary);
        if (!input.read(buffer.data(), buffer.size()) ||
            std::string_view(buffer.data(), buffer.size()) != REPORT_HEADER) {
            error = "Invalid Nsight Systems report header: " + report;
            return {};
        }
    }
    return reports;
}

void ProjectParserNsys::BuildProjectExploreInfo(ProjectExplorerInfo &project, const std::vector<std::string> &files) {
    ProjectParserBase::BuildProjectExploreInfo(project, files);
    const auto root = std::filesystem::u8path(project.fileName);
    for (const auto &path : files) {
        const std::string key = SourceKey(path);
        auto info = std::make_shared<ParseFileInfo>();
        info->type = ParseFileType::RANK;
        info->rankId = "nsys:" + key;
        const auto logRoot = std::filesystem::u8path(Server::ParamsParser::Instance().GetOption().logPath);
        info->fileId = std::filesystem::absolute(logRoot / ("nsys-" + key + ".db")).lexically_normal().u8string();
        info->parseFilePath = path;
        const auto source = std::filesystem::u8path(path);
        info->subId =
            source == root ? source.filename().u8string() : source.lexically_relative(root).generic_u8string();
        info->curDirName = info->subId;
        info->projectType = project.projectType;
        project.AddSubParseFileInfo(project.fileName, ParseFileType::PROJECT, info);
    }
}

bool ProjectParserNsys::Prepare(const std::vector<ProjectExplorerInfo> &projects, bool reuseRunning) {
    auto &jobs = pending.emplace();
    std::set<std::string> ranks;
    for (const auto &project : projects) {
        for (const auto &info : project.subParseFileInfo) {
            if (!info || info->type != ParseFileType::RANK || !ranks.insert(info->rankId).second) {
                continue;
            }
            auto job =
                NsysImportService::Instance().Prepare(info->parseFilePath, info->rankId, info->fileId, reuseRunning);
            if (!job) {
                pending.reset();
                ModuleRequestHandler::SetRequestContextError(
                    {.code = static_cast<int>(Dic::Common::ErrorCode::IMPORT_FILE_OTHER_TYPE),
                        .message = "Cannot start Nsight report import: " + info->parseFilePath});
                return false;
            }
            jobs.push_back(std::move(job));
        }
    }
    return true;
}

void ProjectParserNsys::Parser(
    const std::vector<ProjectExplorerInfo> &projects, ImportActionRequest &request, ImportActionResponse &response) {
    ModuleRequestHandler::SetBaseResponse(request, response);
    response.command = Protocol::REQ_RES_IMPORT_ACTION;
    response.moduleName = MODULE_TIMELINE;
    if (!pending && !Prepare(projects, true)) {
        ModuleRequestHandler::SetResponseResult(response, false);
        return;
    }
    for (const auto &job : *pending) {
        NsysImportService::Instance().Start(*job);
    }
    pending.reset();
    for (const auto &project : projects) {
        MergeFileTree(response.body.projectFileTree, project.projectFileTree);
        for (const auto &info : project.subParseFileInfo) {
            if (!info || info->type != ParseFileType::RANK ||
                std::any_of(response.body.result.begin(), response.body.result.end(),
                    [&info](const auto &action) { return action.rankId == info->rankId; })) {
                continue;
            }
            SetBaseActionOfResponse(
                response, info->rankId, info->fileId, info->parseFilePath, {info->parseFilePath}, project.projectType);
            response.body.result.back().cardName = info->curDirName;
        }
    }
    ModuleRequestHandler::SetResponseResult(response, true);
    EventNotifyThreadPoolExecutor::Instance().GetThreadPool()->AddTask(
        SendAllParseSuccess, TraceIdManager::GetTraceId(), importCompletion);
}

ProjectAnalyzeRegister<ProjectParserNsys> registerNsys(ParserType::NSYS_REP);
}

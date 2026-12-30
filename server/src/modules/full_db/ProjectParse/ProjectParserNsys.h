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

#ifndef PROFILER_SERVER_PROJECT_PARSER_NSYS_H
#define PROFILER_SERVER_PROJECT_PARSER_NSYS_H

#include <optional>
#include "ProjectParserFactory.h"
#include "NsysImportService.h"

namespace Dic::Module {
class ProjectParserNsys final : public ProjectParserBase {
  public:
    void Parser(const std::vector<Global::ProjectExplorerInfo> &projects, ImportActionRequest &request,
        ImportActionResponse &response) override;
    ProjectTypeEnum GetProjectType(const std::string &) override { return ProjectTypeEnum::NSYS_REP; }
    std::vector<std::string> GetParseFileByImportFile(const std::string &path, std::string &error) override;

    static bool IsReportFile(const std::string &path);
    static std::vector<std::string> FindReports(const std::string &path);
    static void BuildProjectExploreInfo(ProjectExplorerInfo &project, const std::vector<std::string> &files);
    bool Prepare(const std::vector<Global::ProjectExplorerInfo> &projects, bool reuseRunning);

  private:
    std::optional<std::vector<std::unique_ptr<Timeline::NsysImportService::PreparedImport>>> pending;
};
}
#endif

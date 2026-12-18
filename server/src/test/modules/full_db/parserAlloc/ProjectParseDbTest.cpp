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
#include <gtest/gtest.h>
#include <chrono>
#include <vector>
#include "ProjectParserFactory.h"
#include "ProjectParserDb.h"
#include "DataBaseManager.h"
#include "DbPlatformDataBase.h"
#include "FileUtil.h"
#include "RankLaneMergeCoordinator.h"
#include "../../../DatabaseTestCaseMockUtil.h"
using namespace Dic::Module;
using namespace Dic::Module::Global;
using namespace Dic::Global::PROFILER::MockUtil;

class ProjectParserDbTest : public testing::Test {
  protected:
    void SetUp() override {
        FullDb::DataBaseManager::Instance().Clear();
        Timeline::DataBaseManager::Instance().Clear();
    }

    class ProjectParserDbTestHelper : public ProjectParserDb {
      public:
        void SetRankDeviceMapHelper(std::shared_ptr<ParseFileInfo> parseFileInfo,
            std::unordered_map<std::string, std::string> &rankDeviceMap, const std::string &deviceIdInMem,
            const std::string &rank) {
            SetRankDeviceMap(parseFileInfo, rankDeviceMap, deviceIdInMem, rank);
        }

        void SetHostInfoHelper(
            std::map<std::string, HostInfo> &hostInfoMap, ImportActionResponse &response, int64_t projectType) {
            SetHostInfo(hostInfoMap, response, projectType);
        }

        std::vector<std::string> GetDbFilesInDirHelper(const std::string &filePath) {
            return GetDbFilesInDir(filePath);
        }
    };
    std::string GetMultiDeviceTestDataPath() {
        std::string current = Dic::FileUtil::GetCurrPath();
        auto pos = current.find("server");
        return Dic::FileUtil::SplicePath(
            current.substr(0, pos + 6), "src", "test", "test_data", "multiDevice", "msprof_db");
    }

    void DataPrepare() {
        std::string path = GetMultiDeviceTestDataPath();
        std::string profDir = FileUtil::SplicePath(path, "PROF_000001_20250722180243900_BNJAGJGRKECIQHIA");
        for (int i = 0; i < 4; i++) {
            fs::create_directories(FileUtil::SplicePath(profDir, "device_" + std::to_string(i)));
        }
        RenameFixture(FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "ascend_pytorch_profiler.dat"),
            FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "ascend_pytorch_profiler.db"));
        RenameFixture(FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "analysis.dat"),
            FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "analysis.db"));
    }
    static void RenameFixture(const std::string &from, const std::string &to) {
        std::error_code error;
        if (fs::exists(from, error)) {
            fs::rename(from, to, error);
        }
    }
    void RestoreMultiDeviceFixtures() {
        std::string path = GetMultiDeviceTestDataPath();
        RenameFixture(FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "ascend_pytorch_profiler.db"),
            FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "ascend_pytorch_profiler.dat"));
        RenameFixture(FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "analysis.db"),
            FileUtil::SplicePath(path, "ASCEND_PROFILER_OUTPUT", "analysis.dat"));
    }
    void TearDown() override {
        FullDb::DataBaseManager::Instance().Clear();
        Timeline::DataBaseManager::Instance().Clear();
        Timeline::RankLaneMergeCoordinator::Instance().Reset();
        for (const auto &path : temporaryFiles_) {
            std::error_code error;
            fs::remove_all(path, error);
        }
        RestoreMultiDeviceFixtures();
    }

    class DbParserTestHelper : public ProjectParserDb {
      public:
        std::map<std::string, HostInfo> GetReportFileTestHelper(const std::vector<ProjectExplorerInfo> &projectInfos) {
            return GetReportFiles(projectInfos);
        }
    };

    void CreateDatabase(const fs::path &path, const std::string &sql) {
        sqlite3 *database = nullptr;
        ASSERT_EQ(sqlite3_open(path.string().c_str(), &database), SQLITE_OK);
        const auto result = sqlite3_exec(database, sql.c_str(), nullptr, nullptr, nullptr);
        ASSERT_EQ(sqlite3_close(database), SQLITE_OK);
        ASSERT_EQ(result, SQLITE_OK);
    }

    fs::path CreatePlatformDatabase(const std::string &name) {
        const fs::path path = fs::temp_directory_path() / name;
        temporaryFiles_.push_back(path);
        std::error_code error;
        fs::remove(path, error);
        sqlite3 *database = nullptr;
        EXPECT_EQ(sqlite3_open(path.string().c_str(), &database), SQLITE_OK);
        DatabaseTestCaseMockUtil::CreateTable(database,
            "CREATE TABLE NUMA_TITLES_NAMES (name TEXT, description TEXT, summary_flag INTEGER, "
            "measurement_unit TEXT, unique_id INTEGER);"
            "CREATE TABLE NUMA_LEVELS_HIERARCHY_NAMES (title0_id INTEGER, title1_id INTEGER, title2_id INTEGER);"
            "CREATE TABLE NUMA_METRICS (ts INTEGER, value REAL, levels_id INTEGER);"
            "CREATE TABLE NUMA_SCALING_VALUES (id INTEGER PRIMARY KEY, level_id INTEGER, max_value REAL);");
        EXPECT_EQ(sqlite3_close(database), SQLITE_OK);
        auto &manager = Timeline::DataBaseManager::Instance();
        manager.SetDataType(Timeline::DataType::DB, path.string());
        EXPECT_TRUE(manager.CreateTraceConnectionPool(path.string(), path.string()));
        return path;
    }

    ImportActionResponse SetHostInfo(const fs::path &path) {
        std::map<std::string, HostInfo> hosts = {{"msprof0_", {{path.string(), {"-1"}}}}};
        ImportActionResponse response;
        ProjectParserDbTestHelper().SetHostInfoHelper(hosts, response, static_cast<int64_t>(ProjectTypeEnum::DB));
        return response;
    }

    std::vector<fs::path> temporaryFiles_;
};

TEST_F(ProjectParserDbTest, SingleFileImportPreservesDatabasePath) {
    const fs::path directory = fs::temp_directory_path() /
        ("msinsight-single-db-import-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    ASSERT_TRUE(fs::create_directory(directory));
    temporaryFiles_.push_back(directory);
    const fs::path databasePath = directory / "ascend_pytorch_profiler.db";
    sqlite3 *database = nullptr;
    ASSERT_EQ(sqlite3_open(databasePath.string().c_str(), &database), SQLITE_OK);
    ASSERT_EQ(sqlite3_close(database), SQLITE_OK);

    ProjectParserDbTestHelper parser;
    std::string error;
    const auto files = parser.GetParseFileByImportFile(databasePath.string(), error);
    ASSERT_EQ(files.size(), 1U);
    EXPECT_EQ(files.front(), databasePath.string());
    EXPECT_TRUE(error.empty());
    EXPECT_EQ(parser.GetDbFilesInDirHelper(files.front()), files);

    ProjectExplorerInfo project;
    project.fileName = databasePath.string();
    project.projectName = "single-db-import";
    project.projectType = static_cast<int64_t>(ProjectTypeEnum::DB);
    parser.BuildProjectExploreInfo(project, files);
    ASSERT_EQ(project.subParseFileInfo.size(), 1U);
    EXPECT_EQ(project.subParseFileInfo.front()->parseFilePath, databasePath.string());
    EXPECT_EQ(project.subParseFileInfo.front()->fileId, databasePath.string());

    const auto directories = parser.GetParseFileByImportFile(directory.string(), error);
    ASSERT_EQ(directories.size(), 1U);
    EXPECT_EQ(directories.front(), directory.string());
    EXPECT_EQ(parser.GetDbFilesInDirHelper(directories.front()), files);
}

TEST_F(ProjectParserDbTest, MsprofUsesDeviceIdFromItsOwnDatabase) {
    const fs::path directory = fs::temp_directory_path() /
        ("msinsight-msprof-devices-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    ASSERT_TRUE(fs::create_directory(directory));
    temporaryFiles_.push_back(directory);
    const std::map<std::string, std::string> devicesByFolder = {{"PROF_a", "7"}, {"PROF_b", "0"}};
    for (const auto &[folder, deviceId] : devicesByFolder) {
        const fs::path profilerDir = directory / folder;
        ASSERT_TRUE(fs::create_directories(profilerDir / ("device_" + deviceId)));
        const std::string sql = "CREATE TABLE NPU_INFO(id INTEGER); INSERT INTO NPU_INFO VALUES (" + deviceId + ");";
        ASSERT_NO_FATAL_FAILURE(CreateDatabase(profilerDir / ("msprof_" + deviceId + ".db"), sql));
    }

    DbParserTestHelper parser;
    ProjectExplorerInfo project;
    project.fileName = directory.string();
    project.projectType = static_cast<int64_t>(ProjectTypeEnum::DB);
    std::string error;
    const auto files = parser.GetParseFileByImportFile(project.fileName, error);
    ASSERT_EQ(files.size(), 2U);
    parser.BuildProjectExploreInfo(project, files);
    ASSERT_EQ(project.subParseFileInfo.size(), 2U);
    for (const auto &info : project.subParseFileInfo) {
        const auto expected = devicesByFolder.find(FileUtil::GetFileName(info->parseFilePath));
        ASSERT_NE(expected, devicesByFolder.end());
        EXPECT_EQ(info->deviceId, expected->second);
        // Simulate the device ID stored by an older version when reopening a project.
        info->deviceId = "9";
    }

    auto &manager = Timeline::DataBaseManager::Instance();
    const auto hosts = parser.GetReportFileTestHelper({project});
    ASSERT_EQ(hosts.size(), 1U);
    const auto &[host, reports] = *hosts.begin();
    ASSERT_EQ(reports.size(), 2U);
    for (const auto &[fileId, ranks] : reports) {
        ASSERT_EQ(ranks.size(), 1U);
        const auto &deviceId = ranks.front();
        SCOPED_TRACE(deviceId);
        const auto rankId = host + deviceId;
        EXPECT_EQ(manager.FindDeviceIdByFileIdAndRankId(fileId, rankId), deviceId);
        auto database = std::dynamic_pointer_cast<FullDb::DbTraceDataBase>(manager.GetTraceDatabaseByFileId(fileId));
        ASSERT_NE(database, nullptr);
        EXPECT_EQ(database->GetDeviceId(rankId), deviceId);
    }
}

TEST_F(ProjectParserDbTest, MsprofSplitsMultiDeviceReportBesideSingleDeviceReport) {
    const fs::path directory = fs::temp_directory_path() /
        ("msinsight-msprof-mixed-devices-" +
            std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    ASSERT_TRUE(fs::create_directories(directory / "PROF_a"));
    temporaryFiles_.push_back(directory);
    ASSERT_TRUE(fs::create_directory(directory / "PROF_b"));
    const auto folders = FileUtil::GetSubDirs(directory.string());
    ASSERT_EQ(folders.size(), 2U);
    const auto singleDeviceDir = directory / folders[0];
    const auto multiDeviceDir = directory / folders[1];
    ASSERT_TRUE(fs::create_directory(singleDeviceDir / "device_7"));
    ASSERT_TRUE(fs::create_directory(multiDeviceDir / "device_0"));
    ASSERT_TRUE(fs::create_directory(multiDeviceDir / "device_1"));
    ASSERT_NO_FATAL_FAILURE(CreateDatabase(
        singleDeviceDir / "msprof_7.db", "CREATE TABLE NPU_INFO(id INTEGER); INSERT INTO NPU_INFO VALUES (7);"));
    ASSERT_NO_FATAL_FAILURE(CreateDatabase(
        multiDeviceDir / "msprof_1.db", "CREATE TABLE NPU_INFO(id INTEGER); INSERT INTO NPU_INFO VALUES (0), (1);"));
    ASSERT_NO_FATAL_FAILURE(CreateDatabase(multiDeviceDir / "analysis.db",
        "CREATE TABLE StepTraceTime(deviceId INTEGER); INSERT INTO StepTraceTime VALUES (0), (1);"));

    ProjectParserDb parser;
    ProjectExplorerInfo project;
    project.fileName = directory.string();
    project.projectType = static_cast<int64_t>(ProjectTypeEnum::DB);
    std::string error;
    const auto files = parser.GetParseFileByImportFile(project.fileName, error);
    ASSERT_TRUE(error.empty());
    ASSERT_EQ(files.size(), 2U);
    parser.BuildProjectExploreInfo(project, files);

    ASSERT_EQ(project.subParseFileInfo.size(), 3U);
    std::set<std::string> multiDeviceIds;
    for (const auto &info : project.subParseFileInfo) {
        const auto folder = FileUtil::GetFileName(info->parseFilePath);
        if (folder == folders[0]) {
            EXPECT_EQ(info->type, ParseFileType::RANK);
            EXPECT_EQ(info->deviceId, "7");
        } else {
            EXPECT_EQ(folder, folders[1]);
            EXPECT_EQ(info->type, ParseFileType::DEVICE_CHIP);
            multiDeviceIds.insert(info->deviceId);
        }
    }
    const std::set<std::string> expectedDeviceIds = {"0", "1"};
    EXPECT_EQ(multiDeviceIds, expectedDeviceIds);
}

TEST_F(ProjectParserDbTest, SingleMsprofFileRestoresDeviceMappingAfterReset) {
    const fs::path directory = fs::temp_directory_path() /
        ("msinsight-single-msprof-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    ASSERT_TRUE(fs::create_directory(directory));
    temporaryFiles_.push_back(directory);
    const auto fileId = (directory / "msprof_1.db").string();
    ASSERT_NO_FATAL_FAILURE(
        CreateDatabase(fileId, "CREATE TABLE NPU_INFO(id INTEGER); INSERT INTO NPU_INFO VALUES (0), (7);"));

    DbParserTestHelper parser;
    ProjectExplorerInfo project;
    project.fileName = fileId;
    project.projectType = static_cast<int64_t>(ProjectTypeEnum::DB);
    std::string error;
    const auto files = parser.GetParseFileByImportFile(fileId, error);
    ASSERT_TRUE(error.empty());
    ASSERT_EQ(files, std::vector<std::string>{fileId});
    parser.BuildProjectExploreInfo(project, files);
    ASSERT_EQ(project.subParseFileInfo.size(), 1U);
    ASSERT_EQ(parser.GetReportFileTestHelper({project}).size(), 1U);
    ASSERT_FALSE(project.subParseFileInfo.front()->deviceId.empty());

    auto &manager = Timeline::DataBaseManager::Instance();
    manager.Clear();
    Timeline::RankLaneMergeCoordinator::Instance().Reset();

    const auto hosts = parser.GetReportFileTestHelper({project});
    ASSERT_EQ(hosts.size(), 1U);
    const auto &host = hosts.begin()->first;
    EXPECT_EQ(manager.GetFileType(fileId), Timeline::FileType::MS_PROF);
    EXPECT_EQ(manager.FindDeviceIdByFileIdAndRankId(fileId, host + "0"), "0");
    EXPECT_EQ(manager.FindDeviceIdByFileIdAndRankId(fileId, host + "7"), "7");
}

TEST_F(ProjectParserDbTest, multiDeivce) {
    std::string path = GetMultiDeviceTestDataPath();
    DataPrepare();
    ProjectExplorerInfo projectInfo;
    projectInfo.projectName = "multiDeviceTest";
    projectInfo.projectType = static_cast<int64_t>(Dic::ProjectTypeEnum::DB);
    DbParserTestHelper parser;
    std::string error;
    auto parseFileList = parser.GetParseFileByImportFile(path, error);
    EXPECT_EQ(parseFileList.size(), 1); // expect 1
    ProjectParserDb::BuildProjectExploreInfo(projectInfo, parseFileList);
    EXPECT_EQ(projectInfo.subParseFileInfo.size(), 4); // expect 4
    auto isAllDevice = std::all_of(projectInfo.subParseFileInfo.begin(), projectInfo.subParseFileInfo.end(),
        [](const auto &info) { return info->type == ParseFileType::DEVICE_CHIP; });
    EXPECT_EQ(isAllDevice, true);
    std::vector<ProjectExplorerInfo> vec;
    vec.push_back(projectInfo);
    parser.GetReportFileTestHelper(vec);
    std::set<std::string> expectDeviceIds = {"0", "1", "2", "3"};
    std::set<std::string> deviceIds;
    std::for_each(projectInfo.subParseFileInfo.begin(), projectInfo.subParseFileInfo.end(),
        [&expectDeviceIds, &deviceIds](const auto &info) {
            EXPECT_EQ(expectDeviceIds.count(info->deviceId), 1); // expect 1
            deviceIds.insert(info->deviceId);
        });
    EXPECT_EQ(expectDeviceIds, deviceIds);
}

TEST_F(ProjectParserDbTest, parse_baseline_info_emty_cluster) {
    ProjectExplorerInfo project;
    project.fileInfoMap.emplace("test", std::make_shared<ParseFileInfo>());
    BaselineInfo baselineInfo;
    baselineInfo.isCluster = true;
    ProjectParserDb dbParser;
    EXPECT_NO_THROW(dbParser.ParserBaseline(project, baselineInfo));
}

TEST_F(ProjectParserDbTest, set_rank_device_map_multi_device) {
    ProjectParserDbTestHelper dbParser;
    auto fileInfo = std::make_shared<ParseFileInfo>();
    fileInfo->type = DEVICE_CHIP;
    fileInfo->rankId = "test_rankId";
    fileInfo->deviceId = "test_deviceId";
    std::unordered_map<std::string, std::string> rankDeviceMap;
    dbParser.SetRankDeviceMapHelper(fileInfo, rankDeviceMap, "", "");
    EXPECT_EQ(rankDeviceMap[fileInfo->rankId], fileInfo->deviceId);
}

TEST_F(ProjectParserDbTest, SetHostInfoAddsPlatformCardForMergedDatabase) {
    const auto merged = CreatePlatformDatabase("msinsight_merged_platform_timeline_test.db");
    const auto mergedResponse = SetHostInfo(merged);
    ASSERT_EQ(mergedResponse.body.result.size(), 2);
    EXPECT_EQ(mergedResponse.body.result[1].cardName, "Platform Metrics");
    EXPECT_EQ(mergedResponse.body.result[1].rankId, FullDb::BuildEmbeddedPlatformRankId("msprof0_-1"));
    EXPECT_EQ(mergedResponse.body.result[1].fileId, merged.string());
}

TEST_F(ProjectParserDbTest, GetDbFilesInDirIgnoresStandalonePlatformDatabase) {
    const fs::path directory = fs::temp_directory_path() / "msinsight-platform-discovery-test";
    temporaryFiles_.push_back(directory);
    fs::create_directories(directory);
    const fs::path merged = directory / "ascend_pytorch_profiler.db";
    const fs::path standalone = directory / "platform.db";
    sqlite3 *database = nullptr;
    ASSERT_EQ(sqlite3_open(merged.string().c_str(), &database), SQLITE_OK);
    ASSERT_EQ(sqlite3_close(database), SQLITE_OK);
    ASSERT_EQ(sqlite3_open(standalone.string().c_str(), &database), SQLITE_OK);
    ASSERT_EQ(sqlite3_close(database), SQLITE_OK);

    const auto files = ProjectParserDbTestHelper().GetDbFilesInDirHelper(directory.string());
    ASSERT_EQ(files.size(), 1U);
    EXPECT_EQ(files.front(), merged.string());
    EXPECT_TRUE(ProjectParserDbTestHelper().GetDbFilesInDirHelper(standalone.string()).empty());
}

TEST_F(ProjectParserDbTest, SetHostInfoEmitsOneActionForSameLogicalRank) {
    ProjectParserDbTestHelper parser;
    std::map<std::string, HostInfo> hostInfoMap = {{"host", {{"z.db", {"0"}}, {"a.db", {"0"}}, {"b.db", {"1"}}}}};
    ImportActionResponse response;

    parser.SetHostInfoHelper(hostInfoMap, response, static_cast<int64_t>(ProjectTypeEnum::DB));

    ASSERT_EQ(response.body.result.size(), 2U);
    EXPECT_EQ(response.body.result[0].rankId, "host0");
    EXPECT_EQ(response.body.result[0].fileId, "a.db");
    EXPECT_EQ(response.body.result[1].rankId, "host1");
    EXPECT_EQ(hostInfoMap["host"]["z.db"][0], "host0");
    EXPECT_EQ(hostInfoMap["host"]["a.db"][0], "host0");
}

TEST_F(ProjectParserDbTest, SetHostInfoEmitsOnePlatformActionForSameLogicalRank) {
    const auto first = CreatePlatformDatabase("msinsight-platform-source-a.db");
    const auto second = CreatePlatformDatabase("msinsight-platform-source-b.db");
    ProjectParserDbTestHelper parser;
    std::map<std::string, HostInfo> hostInfoMap = {
        {"host", {{second.string(), {"0"}}, {first.string(), {"0"}}}},
    };
    ImportActionResponse response;

    parser.SetHostInfoHelper(hostInfoMap, response, static_cast<int64_t>(ProjectTypeEnum::DB));

    ASSERT_EQ(response.body.result.size(), 2U);
    EXPECT_EQ(response.body.result[0].rankId, "host0");
    EXPECT_EQ(response.body.result[1].rankId, FullDb::BuildEmbeddedPlatformRankId("host0"));
    EXPECT_EQ(response.body.result[1].fileId, first.string());
}

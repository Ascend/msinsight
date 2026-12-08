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
#include <mockcpp/mockcpp.hpp>
#ifdef _WIN32
#include <windows.h>
#else
#include <cstdlib>
#include <sys/stat.h>
#include <utime.h>
#endif
#include <filesystem>
#include <fstream>
#include <memory>
#include "ProtocolDefs.h"
#include "GlobalProtocolRequest.h"
#include "CancelBaselineHandler.h"
#include "FilesGetHandler.h"
#define private public
#include "CheckProjectValidHandler.h"
#undef private
#include "ClearProjectExplorerHandler.h"
#include "DeleteProjectExplorerInfoHandler.h"
#include "GetModuleConfigHandler.h"
#include "HeartCheckHandler.h"
#include "UpdateProjectExplorerInfoHandler.h"

#include "WsSession.h"
#include "ServerDefs.h"
#include "TestSuit.h"
#include "WsSessionManager.h"
#include "WsSessionImpl.h"
#include "FileUtil.h"
#include "utils/Utf8TestUtil.h"
#include "GlobalProtocolResponse.h"
#include "WsSessionManager.h"

using namespace Dic::Server;
using namespace Dic::Module::Global;
using namespace Dic::Module;
using namespace Dic::Protocol;
class GlobalHandlerTest : public ::testing::Test {
  public:
    static void SetUpTestCase() {}
    static void TearDownTestCase() {}

  protected:
    inline static std::string testDataDir = TestSuit::GetTestDataFile();
};

TEST_F(GlobalHandlerTest, TestCancelBaselineHandler) {
    std::unique_ptr<Request> requestPtr = std::make_unique<BaselineCancelRequest>();
    CancelBaselineHandler cancelBaselineHandler;
    ASSERT_TRUE(cancelBaselineHandler.HandleRequest(std::move(requestPtr)));
}

TEST_F(GlobalHandlerTest, TestCheckProjectValidHandler) {
    auto requestPtr = std::make_unique<ProjectCheckValidRequest>();
    requestPtr->params.projectName = "";
    std::string path = Dic::FileUtil::SplicePath(testDataDir, "test_rank_0");
    requestPtr->params.dataPath = {path};
    CheckProjectValidHandler checkProjectValidHandler;
    ASSERT_TRUE(checkProjectValidHandler.HandleRequest(std::move(requestPtr)));
}

#ifndef _WIN32
TEST_F(GlobalHandlerTest, TestCheckProjectValidHandlerCollectsPathSecurityErrorsByLayer) {
    const std::string deleteFolderPath = Dic::FileUtil::SplicePath(
        Dic::FileUtil::GetCurrPath(), "../../../../test/data/check_project_valid_security_test");
    const std::string nestedFolderPath = Dic::FileUtil::SplicePath(deleteFolderPath, "nested");
    const std::string removeCommand = "rm -rf " + deleteFolderPath;
    system(removeCommand.c_str());
    const std::string mkdirCommand = "mkdir -p " + nestedFolderPath;
    system(mkdirCommand.c_str());

    const std::string safeFile = Dic::FileUtil::SplicePath(deleteFolderPath, "trace_view.json");
    const std::string firstLayerInvalidFile = Dic::FileUtil::SplicePath(deleteFolderPath, "bad\nfile.json");
    const std::string secondLayerInvalidFile = Dic::FileUtil::SplicePath(nestedFolderPath, "bad\tfile.json");
    std::ofstream outfile;
    outfile.open(safeFile, std::ios::out | std::ios::trunc);
    outfile.close();
    outfile.open(firstLayerInvalidFile, std::ios::out | std::ios::trunc);
    outfile.close();
    outfile.open(secondLayerInvalidFile, std::ios::out | std::ios::trunc);
    outfile.close();

    ProjectCheckParams params;
    params.projectName = "test";
    params.dataPath = {deleteFolderPath};
    ProjectErrorType error = ProjectErrorType::NO_ERRORS;
    std::vector<ProjectCheckBody::ErrorDetail> errors;

    EXPECT_FALSE(CheckProjectValidHandler::CheckRequestParamsValid(params, error, errors));
    ASSERT_EQ(2, errors.size());
    EXPECT_EQ(ProjectErrorType::IS_UNSAFE_PATH, error);
    EXPECT_EQ(1, errors[0].layer);
    EXPECT_EQ(2, errors[1].layer);
    EXPECT_EQ(static_cast<int>(ProjectErrorType::IS_UNSAFE_PATH), errors[0].error);
    EXPECT_EQ(firstLayerInvalidFile, errors[0].path);
    EXPECT_EQ(secondLayerInvalidFile, errors[1].path);

    system(removeCommand.c_str());
}
#endif

#ifdef _WIN32
TEST_F(GlobalHandlerTest, CheckProjectValidHandlerTraversesWindowsLongPath) {
    char tempPath[MAX_PATH] = {0};
    ASSERT_GT(GetTempPathA(MAX_PATH, tempPath), 0U);
    std::string rootPath = Dic::FileUtil::SplicePath(tempPath,
        "CheckProjectLongPath_" + std::to_string(GetCurrentProcessId()) + "_" + std::to_string(GetTickCount()));
    ASSERT_NE(CreateDirectoryW(Dic::FileUtil::ConvertToLongPathW(rootPath).c_str(), nullptr), 0);

    std::vector<std::string> dirs = {rootPath};
    std::string currentPath = rootPath;
    for (int depth = 0; depth < Dic::FileUtil::MAX_DIRECTORY_SCAN_DEPTH; ++depth) {
        currentPath = Dic::FileUtil::SplicePath(currentPath, "long_path_segment_0123456789abcdef");
        ASSERT_NE(CreateDirectoryW(Dic::FileUtil::ConvertToLongPathW(currentPath).c_str(), nullptr), 0);
        dirs.emplace_back(currentPath);
    }

    std::string filePath = Dic::FileUtil::SplicePath(currentPath, "trace_view.json");
    EXPECT_GT(filePath.size(), MAX_PATH + 20U);
    HANDLE hFile = CreateFileW(Dic::FileUtil::ConvertToLongPathW(filePath).c_str(), GENERIC_WRITE, 0, nullptr,
        CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    ASSERT_NE(hFile, INVALID_HANDLE_VALUE);
    CloseHandle(hFile);

    ProjectErrorType error = ProjectErrorType::NO_ERRORS;
    std::vector<ProjectCheckBody::ErrorDetail> errors;
    EXPECT_TRUE(CheckProjectValidHandler::CheckPathByBfs({rootPath}, error, errors));
    EXPECT_EQ(ProjectErrorType::NO_ERRORS, error);
    EXPECT_TRUE(errors.empty());

    const std::string tooDeepPath = Dic::FileUtil::SplicePath(currentPath, "too_deep");
    ASSERT_NE(CreateDirectoryW(Dic::FileUtil::ConvertToLongPathW(tooDeepPath).c_str(), nullptr), 0);
    dirs.emplace_back(tooDeepPath);

    error = ProjectErrorType::NO_ERRORS;
    errors.clear();
    EXPECT_FALSE(CheckProjectValidHandler::CheckPathByBfs({rootPath}, error, errors));
    EXPECT_EQ(ProjectErrorType::FILE_TOO_DEEP, error);
    EXPECT_EQ(1U, errors.size());
    if (!errors.empty()) {
        EXPECT_EQ(static_cast<int>(ProjectErrorType::FILE_TOO_DEEP), errors.front().error);
        EXPECT_EQ(Dic::FileUtil::MAX_DIRECTORY_SCAN_DEPTH + 1, errors.front().layer);
        EXPECT_EQ(tooDeepPath, errors.front().path);
    }

    EXPECT_NE(DeleteFileW(Dic::FileUtil::ConvertToLongPathW(filePath).c_str()), 0);
    for (auto iter = dirs.rbegin(); iter != dirs.rend(); ++iter) {
        EXPECT_NE(RemoveDirectoryW(Dic::FileUtil::ConvertToLongPathW(*iter).c_str()), 0);
    }
}
#endif

TEST_F(GlobalHandlerTest, CheckProjectValidHandlerPrioritizesBlockingErrorsOverWarnings) {
    Dic::Test::Utf8TempDirectory directory;
    const std::string largeFile = directory.Path("large.csv");
    ASSERT_TRUE(Dic::Test::Utf8TempDirectory::Write(largeFile, "data"));
    std::string deepDirectory = directory.Path();
    for (int depth = 0; depth <= Dic::FileUtil::MAX_DIRECTORY_SCAN_DEPTH; ++depth) {
        deepDirectory = Dic::FileUtil::SplicePath(deepDirectory, "nested");
        ASSERT_TRUE(std::filesystem::create_directory(Dic::Test::Utf8TempDirectory::NativePath(deepDirectory)));
    }

    constexpr long long largeCsvSize = 2LL * 1024 * 1024 * 1024 + 1;
    MOCKER(Dic::FileUtil::GetFileSize).stubs().will(returnValue(largeCsvSize));

    ProjectErrorType error = ProjectErrorType::NO_ERRORS;
    std::vector<ProjectCheckBody::ErrorDetail> errors;
    EXPECT_FALSE(CheckProjectValidHandler::CheckPathByBfs({largeFile}, error, errors));
    EXPECT_EQ(ProjectErrorType::EXISTING_LARGE_FILES, error);
    EXPECT_EQ(1U, errors.size());

    error = ProjectErrorType::NO_ERRORS;
    errors.clear();
    EXPECT_FALSE(CheckProjectValidHandler::CheckPathByBfs({directory.Path()}, error, errors));
    GlobalMockObject::reset();

    EXPECT_EQ(ProjectErrorType::FILE_TOO_DEEP, error);
    ASSERT_EQ(2U, errors.size());
    EXPECT_EQ(static_cast<int>(ProjectErrorType::EXISTING_LARGE_FILES), errors[0].error);
    EXPECT_EQ(largeFile, errors[0].path);
    EXPECT_EQ(static_cast<int>(ProjectErrorType::FILE_TOO_DEEP), errors[1].error);
    EXPECT_EQ(deepDirectory, errors[1].path);
}

TEST_F(GlobalHandlerTest, TestDeleteProjectExplorerHandler) {
    auto requestPtr = std::make_unique<ProjectExplorerInfoDeleteRequest>();
    requestPtr->params.projectName = "";
    std::string path = Dic::FileUtil::SplicePath(testDataDir, "test_rank_0");
    requestPtr->params.dataPath = {path};
    DeleteProjectExplorerInfoHandler deleteProjectExplorerInfoHandler;
    ASSERT_TRUE(deleteProjectExplorerInfoHandler.HandleRequest(std::move(requestPtr)));
}

TEST_F(GlobalHandlerTest, TestFilesNotExistGetHandler) {
    auto requestPtr = std::make_unique<FilesGetRequest>();
    requestPtr->params.path = "";
    FilesGetHandler filesGetHandler;
    ASSERT_TRUE(filesGetHandler.HandleRequest(std::move(requestPtr)));
}

TEST_F(GlobalHandlerTest, TestCheckfilesGetHandler) {
    auto requestPtr = std::make_unique<FilesGetRequest>();
    std::string path = Dic::FileUtil::SplicePath(testDataDir, "test_rank_0");
    requestPtr->params.path = path;
    FilesGetHandler filesGetHandler;
    ASSERT_TRUE(filesGetHandler.HandleRequest(std::move(requestPtr)));
}

class CapturingWsSession : public Dic::Server::WsSession {
  public:
    std::unique_ptr<Dic::Protocol::Response> response;
    void Start() override {}
    Status GetStatus() const override { return Status::STARTED; }
    void OnResponse(std::unique_ptr<Dic::Protocol::Response> responsePtr) override {
        response = std::move(responsePtr);
    }
    void SendBaseResponse(std::unique_ptr<Dic::Protocol::Response> responsePtr) override {
        response = std::move(responsePtr);
    }
    void OnEvent(std::unique_ptr<Dic::Protocol::Event> eventPtr) override { (void)eventPtr; }
    void SetStatus(Status) override {}
    void WaitForExit(int) override {}
};

bool SetHandlerMtimeSec(const std::string &path, int64_t unixSeconds) {
#ifdef _WIN32
    HANDLE handle = CreateFileA(path.c_str(), FILE_WRITE_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
        OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (handle == INVALID_HANDLE_VALUE) {
        return false;
    }
    constexpr uint64_t kEpochDiff = 116444736000000000ULL;
    ULARGE_INTEGER ull;
    ull.QuadPart = static_cast<uint64_t>(unixSeconds) * 10000000ULL + kEpochDiff;
    FILETIME ft;
    ft.dwLowDateTime = ull.LowPart;
    ft.dwHighDateTime = ull.HighPart;
    const BOOL ok = SetFileTime(handle, nullptr, nullptr, &ft);
    CloseHandle(handle);
    return ok != 0;
#else
    struct utimbuf times {};
    times.actime = static_cast<time_t>(unixSeconds);
    times.modtime = static_cast<time_t>(unixSeconds);
    return utime(path.c_str(), &times) == 0;
#endif
}

TEST_F(GlobalHandlerTest, TestFilesGetHandlerSortByMtime) {
#ifdef _WIN32
    char tempPath[MAX_PATH] = {0};
    ASSERT_GT(GetTempPathA(MAX_PATH, tempPath), 0U);
    const std::string root = Dic::FileUtil::SplicePath(tempPath,
        "msinsight_handler_mtime_" + std::to_string(GetCurrentProcessId()) + "_" + std::to_string(GetTickCount()));
    ASSERT_NE(CreateDirectoryA(root.c_str(), nullptr), 0);
#else
    char tmpl[] = "/tmp/msinsight_handler_mtime_XXXXXX";
    char *created = mkdtemp(tmpl);
    ASSERT_NE(created, nullptr);
    const std::string root = created;
#endif
    const std::string older = Dic::FileUtil::SplicePath(root, "a_older.json");
    const std::string newer = Dic::FileUtil::SplicePath(root, "z_newer.json");
    {
        std::ofstream ofs(older);
        ofs << "old";
    }
    {
        std::ofstream ofs(newer);
        ofs << "new";
    }
    ASSERT_TRUE(SetHandlerMtimeSec(older, 1700000000));
    ASSERT_TRUE(SetHandlerMtimeSec(newer, 1700000900));

    auto capturing = std::make_shared<CapturingWsSession>();
    WsSessionManager::Instance().RemoveSession();
    WsSessionManager::Instance().AddSession(capturing);
    struct SessionGuard {
        ~SessionGuard() { WsSessionManager::Instance().RemoveSession(); }
    } sessionGuard;
    (void)sessionGuard;

    auto requestPtr = std::make_unique<FilesGetRequest>();
    requestPtr->params.path = root;
    requestPtr->params.sortBy = "mtime";
    requestPtr->params.order = "desc";
    FilesGetHandler filesGetHandler;
    ASSERT_TRUE(filesGetHandler.HandleRequest(std::move(requestPtr)));

    auto *filesResponse = dynamic_cast<FilesGetResponse *>(capturing->response.get());
    ASSERT_NE(filesResponse, nullptr);
    ASSERT_EQ(filesResponse->body.childrenFiles.size(), 2U);
    EXPECT_EQ(filesResponse->body.childrenFiles[0]->name, "z_newer.json");
    EXPECT_EQ(filesResponse->body.childrenFiles[1]->name, "a_older.json");
    EXPECT_GT(filesResponse->body.childrenFiles[0]->mtime, filesResponse->body.childrenFiles[1]->mtime);

    std::remove(older.c_str());
    std::remove(newer.c_str());
#ifdef _WIN32
    RemoveDirectoryA(root.c_str());
#else
    rmdir(root.c_str());
#endif
}

TEST_F(GlobalHandlerTest, TestHandleRequest) {
    auto requestPtr = std::make_unique<HeartCheckRequest>();
    HeartCheckHandler heartCheckHandler;
    ASSERT_TRUE(heartCheckHandler.HandleRequest(std::move(requestPtr)));
}

TEST_F(GlobalHandlerTest, TestUpdateProjectExplorerInfoHandler) {
    auto requestPtr = std::make_unique<ProjectExplorerInfoUpdateRequest>();
    requestPtr->params.newProjectName = "";
    requestPtr->params.oldProjectName = "";
    UpdateProjectExplorerInfoHandler updateProjectExplorerInfoHandler;
    ASSERT_FALSE(updateProjectExplorerInfoHandler.HandleRequest(std::move(requestPtr)));
}

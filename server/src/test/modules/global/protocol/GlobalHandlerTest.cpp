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
#include <unistd.h>
#include <utime.h>
#endif
#include <filesystem>
#include <fstream>
#include <memory>
#include <optional>
#include <utility>
#include "ProtocolDefs.h"
#include "GlobalProtocolRequest.h"
#include "CancelBaselineHandler.h"
#include "FilesGetHandler.h"
#include "CheckProjectValidHandler.h"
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

namespace {
std::optional<ProjectCheckBody> CheckProjectPaths(std::vector<std::string> paths, std::string projectName = {});
}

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
TEST_F(GlobalHandlerTest, NsightReportSizeLimitIgnoresExtensionCase) {
    for (const std::string suffix : {".nsys-rep", ".NSYS-REP", ".NsYs-ReP"}) {
        std::string path = (std::filesystem::temp_directory_path() / ("nsys-size-XXXXXX" + suffix)).string();
        const int fd = mkstemps(path.data(), static_cast<int>(suffix.size()));
        ASSERT_GE(fd, 0);
        // A sparse file exercises the exact preflight limit without writing GiBs of test data.
        const int resized = ftruncate(fd, Dic::MAX_FILE_SIZE_10G + 1);
        close(fd);

        const auto result = CheckProjectPaths({path});
        EXPECT_EQ(unlink(path.c_str()), 0);
        ASSERT_EQ(resized, 0);
        ASSERT_TRUE(result.has_value()) << suffix;
        EXPECT_EQ(result->error, ProjectErrorType::EXISTING_LARGE_FILES) << suffix;
    }
}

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

    const auto result = CheckProjectPaths({deleteFolderPath}, "test");
    system(removeCommand.c_str());
    ASSERT_TRUE(result.has_value());
    const auto &errors = result->errorDetail;
    ASSERT_EQ(2, errors.size());
    EXPECT_EQ(ProjectErrorType::IS_UNSAFE_PATH, result->error);
    EXPECT_EQ(1, errors[0].layer);
    EXPECT_EQ(2, errors[1].layer);
    EXPECT_EQ(static_cast<int>(ProjectErrorType::IS_UNSAFE_PATH), errors[0].error);
    EXPECT_EQ(firstLayerInvalidFile, errors[0].path);
    EXPECT_EQ(secondLayerInvalidFile, errors[1].path);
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

    // An empty project name reaches the conflict check without opening a project database.
    const auto validPath = CheckProjectPaths({rootPath});

    const std::string tooDeepPath = Dic::FileUtil::SplicePath(currentPath, "too_deep");
    ASSERT_NE(CreateDirectoryW(Dic::FileUtil::ConvertToLongPathW(tooDeepPath).c_str(), nullptr), 0);
    dirs.emplace_back(tooDeepPath);

    const auto deepPath = CheckProjectPaths({rootPath});

    EXPECT_NE(DeleteFileW(Dic::FileUtil::ConvertToLongPathW(filePath).c_str()), 0);
    for (auto iter = dirs.rbegin(); iter != dirs.rend(); ++iter) {
        EXPECT_NE(RemoveDirectoryW(Dic::FileUtil::ConvertToLongPathW(*iter).c_str()), 0);
    }

    ASSERT_TRUE(validPath.has_value());
    EXPECT_EQ(ProjectErrorType::OTHER, validPath->error);
    EXPECT_TRUE(validPath->errorDetail.empty());
    ASSERT_TRUE(deepPath.has_value());
    EXPECT_EQ(ProjectErrorType::FILE_TOO_DEEP, deepPath->error);
    ASSERT_EQ(1U, deepPath->errorDetail.size());
    const auto &detail = deepPath->errorDetail.front();
    EXPECT_EQ(static_cast<int>(ProjectErrorType::FILE_TOO_DEEP), detail.error);
    EXPECT_EQ(Dic::FileUtil::MAX_DIRECTORY_SCAN_DEPTH + 1, detail.layer);
    EXPECT_EQ(tooDeepPath, detail.path);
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
#ifdef MSINSIGHT_MACOS_UT
    // APFS supports sparse files. Exercise the real size check without patching executable code.
    std::filesystem::resize_file(Dic::Test::Utf8TempDirectory::NativePath(largeFile), largeCsvSize);
#else
    MOCKER(Dic::FileUtil::GetFileSize).stubs().will(returnValue(largeCsvSize));
#endif

    const auto warningOnly = CheckProjectPaths({largeFile});
    const auto warningAndError = CheckProjectPaths({directory.Path()});
#ifndef MSINSIGHT_MACOS_UT
    GlobalMockObject::reset();
#endif

    ASSERT_TRUE(warningOnly.has_value());
    EXPECT_EQ(ProjectErrorType::EXISTING_LARGE_FILES, warningOnly->error);
    EXPECT_EQ(1U, warningOnly->errorDetail.size());

    ASSERT_TRUE(warningAndError.has_value());
    EXPECT_EQ(ProjectErrorType::FILE_TOO_DEEP, warningAndError->error);
    const auto &errors = warningAndError->errorDetail;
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

namespace {
std::optional<ProjectCheckBody> CheckProjectPaths(std::vector<std::string> paths, std::string projectName) {
    auto &manager = WsSessionManager::Instance();
    if (manager.GetSessionPtr() != nullptr) {
        ADD_FAILURE() << "Expected no active session before checking project paths";
        return std::nullopt;
    }
    auto capture = std::make_shared<CapturingWsSession>();
    manager.AddSession(capture);
    struct SessionGuard {
        ~SessionGuard() { WsSessionManager::Instance().RemoveSession(); }
    } sessionGuard;

    auto request = std::make_unique<ProjectCheckValidRequest>();
    request->params.projectName = std::move(projectName);
    request->params.dataPath = std::move(paths);
    CheckProjectValidHandler handler;
    EXPECT_TRUE(handler.HandleRequest(std::move(request)));
    auto *response = dynamic_cast<ProjectCheckValidResponse *>(capture->response.get());
    if (response == nullptr) {
        ADD_FAILURE() << "Expected a project check response";
        return std::nullopt;
    }
    return std::move(response->body);
}
} // namespace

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
#ifdef MSINSIGHT_MACOS_UT
    const std::string root = std::filesystem::canonical(created).string();
#else
    const std::string root = created;
#endif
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

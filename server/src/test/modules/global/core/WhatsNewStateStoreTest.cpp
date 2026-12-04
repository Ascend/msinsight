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

#include <gtest/gtest.h>
#include <atomic>
#include <chrono>
#include <fstream>
#include <thread>
#include <vector>
#include "WhatsNewStateStore.h"
#include "document.h"
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace {
namespace fs = std::filesystem;
using namespace Dic::Module::Global;

std::string TestArgument(const std::string &key) {
    for (const auto &argument : ::testing::internal::GetArgvs()) {
        if (argument.compare(0, key.size(), key) == 0) {
            return argument.substr(key.size());
        }
    }
    return {};
}

class ChildProcess {
  public:
    ChildProcess(const fs::path &home, const std::string &version, bool signalReady = false) {
        const auto executable = fs::absolute(fs::u8path(::testing::internal::GetArgvs().front()));
        const std::string rootArgument = "--whats-new-test-home=" + home.u8string();
        const std::string versionArgument = "--whats-new-test-version=" + version;
        const std::string markerArgument = "--whats-new-test-marker=" + std::string(signalReady ? "yes" : "no");
        const char *filter = "--gtest_filter=WhatsNewStateStoreProcessTest.DISABLED_MergeWorker";
#ifdef _WIN32
        std::wstring command = L"\"" + executable.native() + L"\" " + fs::u8path(filter).native() +
            L" --gtest_also_run_disabled_tests \"" + fs::u8path(rootArgument).native() + L"\" " +
            fs::u8path(versionArgument).native() + L" " + fs::u8path(markerArgument).native();
        STARTUPINFOW startup{};
        startup.cb = sizeof(startup);
        PROCESS_INFORMATION process{};
        if (CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr,
                &startup, &process)) {
            handle = process.hProcess;
            CloseHandle(process.hThread);
        }
#else
        const std::string program = executable.string();
        pid = fork();
        if (pid == 0) {
            execl(program.c_str(), program.c_str(), filter, "--gtest_also_run_disabled_tests", rootArgument.c_str(),
                versionArgument.c_str(), markerArgument.c_str(), static_cast<char *>(nullptr));
            _exit(127);
        }
#endif
    }
    ~ChildProcess() {
#ifdef _WIN32
        if (handle != nullptr) {
            CloseHandle(handle);
        }
#endif
    }
    ChildProcess(const ChildProcess &) = delete;
    ChildProcess &operator=(const ChildProcess &) = delete;
    bool IsRunning() {
#ifdef _WIN32
        return handle != nullptr && WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
#else
        if (pid <= 0 || finished) {
            return false;
        }
        const auto result = waitpid(pid, &status, WNOHANG);
        finished = result == pid;
        return result == 0;
#endif
    }
    bool Wait() {
#ifdef _WIN32
        DWORD code = 1;
        return handle != nullptr && WaitForSingleObject(handle, 15000) == WAIT_OBJECT_0 &&
            GetExitCodeProcess(handle, &code) && code == 0;
#else
        if (pid <= 0) {
            return false;
        }
        if (!finished && waitpid(pid, &status, 0) != pid) {
            return false;
        }
        finished = true;
        return WIFEXITED(status) && WEXITSTATUS(status) == 0;
#endif
    }

  private:
#ifdef _WIN32
    HANDLE handle = nullptr;
#else
    pid_t pid = -1;
    bool finished = false;
    int status = 0;
#endif
};

class WhatsNewStateStoreTest : public ::testing::Test {
  protected:
    fs::path home;
    fs::path directory;
    fs::path stateFile;
    void SetUp() override {
        static std::atomic<unsigned int> sequence{0};
        const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
        home = fs::temp_directory_path() /
            ("msinsight-whats-new-" + std::to_string(stamp) + "-" + std::to_string(sequence++));
        ASSERT_TRUE(fs::create_directory(home));
#ifndef _WIN32
        ASSERT_EQ(chmod(home.c_str(), S_IRWXU), 0);
#endif
        directory = home / ".mindstudio_insight" / "onboarding";
        stateFile = directory / "whats-new.json";
    }
    void TearDown() override {
        std::error_code error;
        if (fs::is_regular_file(stateFile, error)) {
            fs::permissions(stateFile, fs::perms::owner_all, fs::perm_options::add, error);
        }
        fs::remove_all(home, error);
    }
    void Seed(const std::string &content) {
        ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
        std::ofstream output(stateFile, std::ios::binary);
        output.write(content.data(), static_cast<std::streamsize>(content.size()));
        ASSERT_TRUE(output.good());
    }
    std::string Read() {
        std::ifstream input(stateFile, std::ios::binary);
        return std::string(std::istreambuf_iterator<char>(input), {});
    }
    void ExpectVersion(const WhatsNewStoreResult &result, const std::string &version) {
        EXPECT_EQ(result.error, WhatsNewStoreError::NONE);
        EXPECT_EQ(result.state, WhatsNewState::READY);
        ASSERT_TRUE(result.highestShownVersion.has_value());
        EXPECT_EQ(*result.highestShownVersion, version);
    }
};

TEST_F(WhatsNewStateStoreTest, MissingDoesNotCreateStateOrMarkSeen) {
    const auto result = WhatsNewStateStore(home).Get();
    EXPECT_EQ(result.error, WhatsNewStoreError::NONE);
    EXPECT_EQ(result.state, WhatsNewState::MISSING);
    EXPECT_FALSE(result.highestShownVersion.has_value());
    EXPECT_FALSE(fs::exists(stateFile));
    EXPECT_TRUE(fs::is_regular_file(directory / "whats-new.lock"));
}

TEST_F(WhatsNewStateStoreTest, PersistsAcrossStoreInstancesAndNeverDowngrades) {
    WhatsNewStateStore first(home);
    ExpectVersion(first.Merge("26.9.0"), "26.9.0");
    WhatsNewStateStore second(home);
    ExpectVersion(second.Get(), "26.9.0");
    ExpectVersion(second.Merge("26.10.0"), "26.10.0");
    const auto bytes = Read();
    ExpectVersion(first.Merge("26.2.100"), "26.10.0");
    ExpectVersion(first.Merge("26.10.0"), "26.10.0");
    EXPECT_EQ(Read(), bytes);
    EXPECT_EQ(bytes, R"({"schemaVersion":1,"highestShownVersion":"26.10.0"})");
}

TEST_F(WhatsNewStateStoreTest, SupportsUserHomeWithUnicodeAndSpaces) {
    const auto userHome = home / fs::u8path("\xe7\x94\xa8\xe6\x88\xb7 with spaces");
    ASSERT_TRUE(fs::create_directory(userHome));
    ExpectVersion(WhatsNewStateStore(userHome).Merge("26.3.0"), "26.3.0");
    ExpectVersion(WhatsNewStateStore(userHome).Get(), "26.3.0");
    EXPECT_TRUE(fs::is_regular_file(userHome / ".mindstudio_insight" / "onboarding" / "whats-new.json"));
}

TEST_F(WhatsNewStateStoreTest, NumericComparisonDoesNotOverflowOrCapVersionLength) {
    const std::string huge(100, '9');
    const std::string larger = "1" + std::string(100, '0');
    WhatsNewStateStore store(home);
    ExpectVersion(store.Merge("26." + huge + ".0"), "26." + huge + ".0");
    ExpectVersion(store.Merge("26." + larger + ".0"), "26." + larger + ".0");
    ExpectVersion(store.Merge("25." + larger + ".99999"), "26." + larger + ".0");
    ExpectVersion(store.Merge(larger + ".0.0"), larger + ".0.0");
}

TEST_F(WhatsNewStateStoreTest, RejectsNonCanonicalInputsWithoutTouchingDisk) {
    const std::vector<std::string> invalid = {"", "26.3", "26.3.0.1", "V26.3.0", "26.3.0.beta", "26.3.0.B100",
        "026.3.0", "26.03.0", "26.3.00", "26..0", "26.3.", "-1.3.0", "+1.3.0", "26.3.0 ", "../26.3.0", "26.3.0\n",
        std::string("26.3.0\0x", 8)};
    WhatsNewStateStore store(home);
    for (const auto &version : invalid) {
        EXPECT_EQ(store.Merge(version).error, WhatsNewStoreError::INVALID_PARAMS);
        EXPECT_FALSE(fs::exists(directory));
    }
    ExpectVersion(store.Merge("0.0.0"), "0.0.0");
}

TEST_F(WhatsNewStateStoreTest, InvalidJsonIsReportedWithoutRepairUntilMerge) {
    const std::string broken = "{broken";
    Seed(broken);
    const auto result = WhatsNewStateStore(home).Get();
    EXPECT_EQ(result.error, WhatsNewStoreError::NONE);
    EXPECT_EQ(result.state, WhatsNewState::INVALID);
    EXPECT_FALSE(result.highestShownVersion.has_value());
    EXPECT_EQ(Read(), broken);
    ExpectVersion(WhatsNewStateStore(home).Merge("26.3.0"), "26.3.0");
}

TEST_F(WhatsNewStateStoreTest, EmbeddedNullDoesNotHideTrailingBytes) {
    Seed(std::string(R"({"schemaVersion":1,"highestShownVersion":"26.3.0"})") + '\0' + "trailing");
    EXPECT_EQ(WhatsNewStateStore(home).Get().state, WhatsNewState::INVALID);
    ExpectVersion(WhatsNewStateStore(home).Merge("26.2.0"), "26.2.0");
}

TEST_F(WhatsNewStateStoreTest, DeeplyNestedInvalidVersionDoesNotOverflowTheParserStack) {
    const size_t depth = 100000;
    Seed(R"({"schemaVersion":1,"highestShownVersion":)" + std::string(depth, '[') + "null" + std::string(depth, ']') +
        "}");
    EXPECT_EQ(WhatsNewStateStore(home).Get().state, WhatsNewState::INVALID);
    ExpectVersion(WhatsNewStateStore(home).Merge("26.3.0"), "26.3.0");
}

TEST_F(WhatsNewStateStoreTest, OversizedPersistedStateIsIoErrorAndNeverRepaired) {
    const std::string bytes =
        R"({"schemaVersion":1,"highestShownVersion":")" + std::string(1024 * 1024, '9') + R"(.0.0"})";
    Seed(bytes);
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("26.3.0").error, WhatsNewStoreError::IO);
    EXPECT_EQ(Read(), bytes);
}

TEST_F(WhatsNewStateStoreTest, OversizedWriteIsIoErrorAndPreservesPreviousState) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.3.0"})");
    const auto bytes = Read();
    const std::string large = std::string(1024 * 1024, '9') + ".0.0";
    ASSERT_TRUE(WhatsNewStateStore::IsCanonicalVersion(large));
    EXPECT_EQ(WhatsNewStateStore(home).Merge(large).error, WhatsNewStoreError::IO);
    EXPECT_EQ(Read(), bytes);
}

TEST_F(WhatsNewStateStoreTest, InvalidV1VersionCanBeRepaired) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.3.0.beta"})");
    EXPECT_EQ(WhatsNewStateStore(home).Get().state, WhatsNewState::INVALID);
    ExpectVersion(WhatsNewStateStore(home).Merge("26.2.0"), "26.2.0");
}

TEST_F(WhatsNewStateStoreTest, MissingV1VersionCanBeRepaired) {
    Seed(R"({"schemaVersion":1})");
    EXPECT_EQ(WhatsNewStateStore(home).Get().state, WhatsNewState::INVALID);
    ExpectVersion(WhatsNewStateStore(home).Merge("26.2.0"), "26.2.0");
}

TEST_F(WhatsNewStateStoreTest, AmbiguousV1VersionIsInvalid) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.2.0","highestShownVersion":"26.3.0"})");
    EXPECT_EQ(WhatsNewStateStore(home).Get().state, WhatsNewState::INVALID);
}

TEST_F(WhatsNewStateStoreTest, UnsupportedSchemaIsNeverOverwritten) {
    const std::vector<std::string> unknown = {R"({"schemaVersion":2,"highestShownVersion":"99.0.0"})",
        R"({"schemaVersion":"1","highestShownVersion":"99.0.0"})", R"({"highestShownVersion":"99.0.0"})",
        R"({"schemaVersion":1,"schemaVersion":2,"highestShownVersion":"99.0.0"})", "[]", "null", R"("unknown")"};
    ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
    for (const auto &bytes : unknown) {
        std::ofstream(stateFile, std::ios::binary) << bytes;
        EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::UNKNOWN_SCHEMA);
        EXPECT_EQ(WhatsNewStateStore(home).Merge("100.0.0").error, WhatsNewStoreError::UNKNOWN_SCHEMA);
        EXPECT_EQ(Read(), bytes);
    }
}

TEST_F(WhatsNewStateStoreTest, NonRegularStateIsIoErrorNotMissingOrInvalid) {
    ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
    ASSERT_TRUE(fs::create_directory(stateFile));
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("26.3.0").error, WhatsNewStoreError::IO);
    EXPECT_TRUE(fs::is_directory(stateFile));
}

TEST_F(WhatsNewStateStoreTest, NonRegularLockIsIoError) {
    fs::create_directories(directory);
    fs::create_directory(directory / "whats-new.lock");
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("26.3.0").error, WhatsNewStoreError::IO);
    EXPECT_FALSE(fs::exists(stateFile));
}

TEST_F(WhatsNewStateStoreTest, HardLinkedStateIsNeverReadOrOverwritten) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.3.0"})");
    fs::create_hard_link(stateFile, home / "other.json");
    const auto bytes = Read();
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    EXPECT_EQ(Read(), bytes);
}

TEST_F(WhatsNewStateStoreTest, SymlinkedProductDirectoryIsRejected) {
    const auto target = home / "elsewhere";
    fs::create_directory(target);
    std::error_code error;
    fs::create_directory_symlink(target, home / ".mindstudio_insight", error);
    if (error) {
        GTEST_SKIP() << "Creating symlinks is not permitted on this test host.";
    }
    EXPECT_EQ(WhatsNewStateStore(home).Merge("26.3.0").error, WhatsNewStoreError::IO);
    EXPECT_FALSE(fs::exists(target / "onboarding"));
}

TEST_F(WhatsNewStateStoreTest, SymlinkedStateIsRejected) {
    Seed("{broken");
    const auto target = home / "other.json";
    fs::rename(stateFile, target);
    std::error_code error;
    fs::create_symlink(target, stateFile, error);
    if (error) {
        GTEST_SKIP() << "Creating symlinks is not permitted on this test host.";
    }
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("26.3.0").error, WhatsNewStoreError::IO);
    EXPECT_EQ(fs::file_size(target), 7);
}

TEST_F(WhatsNewStateStoreTest, StaleTemporaryFileDoesNotBlockMerge) {
    ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
    std::ofstream(directory / ".whats-new.stale.tmp") << "stale";
    ExpectVersion(WhatsNewStateStore(home).Merge("26.3.0"), "26.3.0");
    size_t files = 0;
    for (const auto &entry : fs::directory_iterator(directory)) {
        ++files;
        EXPECT_NE(entry.path().filename(), ".whats-new.json.tmp");
    }
    EXPECT_EQ(files, 3);
    EXPECT_EQ(fs::file_size(directory / ".whats-new.stale.tmp"), 5);
}

TEST(WhatsNewStateVersionTest, SharedFrontendBackendComparisonVectors) {
    const auto testRoot = fs::path(__FILE__).parent_path().parent_path().parent_path().parent_path();
    std::ifstream input(testRoot / "test_data" / "whats_new" / "versions.json", std::ios::binary);
    ASSERT_TRUE(input.good());
    const std::string content(std::istreambuf_iterator<char>(input), {});
    rapidjson::Document vectors;
    vectors.Parse(content.data(), content.size());
    ASSERT_FALSE(vectors.HasParseError());
    ASSERT_TRUE(vectors.IsArray());
    ASSERT_GE(vectors.Size(), 8);
    for (const auto &vector : vectors.GetArray()) {
        ASSERT_TRUE(vector.IsObject());
        ASSERT_TRUE(vector.HasMember("left"));
        ASSERT_TRUE(vector.HasMember("right"));
        ASSERT_TRUE(vector.HasMember("order"));
        ASSERT_TRUE(vector["left"].IsString());
        ASSERT_TRUE(vector["right"].IsString());
        ASSERT_TRUE(vector["order"].IsInt());
        const std::string left = vector["left"].GetString();
        const std::string right = vector["right"].GetString();
        const int order = vector["order"].GetInt();
        EXPECT_EQ(WhatsNewStateStore::CompareVersions(left, right), order) << left << " versus " << right;
        EXPECT_EQ(WhatsNewStateStore::CompareVersions(right, left), -order);
    }
}

TEST_F(WhatsNewStateStoreTest, ConcurrentProcessesMergeTheMaximum) {
    ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
    std::vector<std::unique_ptr<ChildProcess>> children;
    for (const auto &version : {"26.9.0", "26.10.0", "27.0.0", "26.99.999", "27.0.100", "0.0.0"}) {
        children.push_back(std::make_unique<ChildProcess>(home, version));
    }
    for (auto &child : children) {
        EXPECT_TRUE(child->Wait());
    }
    ExpectVersion(WhatsNewStateStore(home).Get(), "27.0.100");
}

TEST_F(WhatsNewStateStoreTest, ConcurrentThreadsAlsoUseIndependentSystemLocks) {
    ASSERT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::NONE);
    std::vector<std::thread> threads;
    std::atomic<unsigned int> failures{0};
    for (unsigned int i = 0; i < 12; ++i) {
        threads.emplace_back([&, i]() {
            if (WhatsNewStateStore(home).Merge("26.3." + std::to_string(i)).error != WhatsNewStoreError::NONE) {
                ++failures;
            }
        });
    }
    for (auto &thread : threads) {
        thread.join();
    }
    EXPECT_EQ(failures.load(), 0);
    ExpectVersion(WhatsNewStateStore(home).Get(), "26.3.11");
}

TEST_F(WhatsNewStateStoreTest, NativeLockBlocksAnotherProcessUntilReleased) {
    ExpectVersion(WhatsNewStateStore(home).Merge("26.2.0"), "26.2.0");
    const auto lockFile = directory / "whats-new.lock";
#ifdef _WIN32
    HANDLE handle = CreateFileW(lockFile.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        nullptr, OPEN_EXISTING, 0, nullptr);
    ASSERT_NE(handle, INVALID_HANDLE_VALUE);
    OVERLAPPED overlapped{};
    ASSERT_TRUE(LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped));
#else
    int handle = open(lockFile.c_str(), O_RDWR | O_CLOEXEC);
    ASSERT_GE(handle, 0);
    ASSERT_EQ(flock(handle, LOCK_EX), 0);
#endif
    ChildProcess child(home, "27.0.0", true);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    while (!fs::exists(home / "worker-ready") && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    EXPECT_TRUE(fs::exists(home / "worker-ready"));
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    EXPECT_TRUE(child.IsRunning());
    EXPECT_NE(Read().find("26.2.0"), std::string::npos);
#ifdef _WIN32
    EXPECT_TRUE(UnlockFileEx(handle, 0, 1, 0, &overlapped));
    CloseHandle(handle);
#else
    EXPECT_EQ(flock(handle, LOCK_UN), 0);
    close(handle);
#endif
    EXPECT_TRUE(child.Wait());
    ExpectVersion(WhatsNewStateStore(home).Get(), "27.0.0");
}

TEST_F(WhatsNewStateStoreTest, ContendedSystemLockHasABoundedWaitAndPreservesState) {
    ExpectVersion(WhatsNewStateStore(home).Merge("26.2.0"), "26.2.0");
    const auto bytes = Read();
    const auto lockFile = directory / "whats-new.lock";
#ifdef _WIN32
    HANDLE handle = CreateFileW(lockFile.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        nullptr, OPEN_EXISTING, 0, nullptr);
    ASSERT_NE(handle, INVALID_HANDLE_VALUE);
    OVERLAPPED overlapped{};
    ASSERT_TRUE(LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped));
#else
    int handle = open(lockFile.c_str(), O_RDWR | O_CLOEXEC);
    ASSERT_GE(handle, 0);
    ASSERT_EQ(flock(handle, LOCK_EX), 0);
#endif
    const auto start = std::chrono::steady_clock::now();
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    EXPECT_GE(elapsed, std::chrono::milliseconds(1400));
    EXPECT_LT(elapsed, std::chrono::milliseconds(2500));
    EXPECT_EQ(Read(), bytes);
#ifdef _WIN32
    EXPECT_TRUE(UnlockFileEx(handle, 0, 1, 0, &overlapped));
    CloseHandle(handle);
#else
    EXPECT_EQ(flock(handle, LOCK_UN), 0);
    close(handle);
#endif
    ExpectVersion(WhatsNewStateStore(home).Merge("27.0.0"), "27.0.0");
}

#ifdef _WIN32
TEST_F(WhatsNewStateStoreTest, DeleteSharingReaderDoesNotBlockAtomicReplace) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.3.0"})");
    HANDLE reader = CreateFileW(stateFile.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, 0, nullptr);
    ASSERT_NE(reader, INVALID_HANDLE_VALUE);
    ExpectVersion(WhatsNewStateStore(home).Merge("27.0.0"), "27.0.0");
    char buffer[128]{};
    DWORD count = 0;
    EXPECT_TRUE(::ReadFile(reader, buffer, sizeof(buffer), &count, nullptr));
    EXPECT_NE(std::string(buffer, count).find("26.3.0"), std::string::npos);
    CloseHandle(reader);
    ExpectVersion(WhatsNewStateStore(home).Get(), "27.0.0");
}

TEST_F(WhatsNewStateStoreTest, ReadSharingFailureDoesNotMasqueradeAsMissing) {
    Seed(R"({"schemaVersion":1,"highestShownVersion":"26.3.0"})");
    const auto bytes = Read();
    HANDLE handle = CreateFileW(stateFile.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    ASSERT_NE(handle, INVALID_HANDLE_VALUE);
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    CloseHandle(handle);
    EXPECT_EQ(Read(), bytes);
}

TEST_F(WhatsNewStateStoreTest, FailedAtomicReplacePreservesBytesAndCleansTemp) {
    Seed("{broken");
    HANDLE handle = CreateFileW(
        stateFile.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
    ASSERT_NE(handle, INVALID_HANDLE_VALUE);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    CloseHandle(handle);
    EXPECT_EQ(Read(), "{broken");
    EXPECT_EQ(std::distance(fs::directory_iterator(directory), fs::directory_iterator{}), 2);
}
#else
TEST_F(WhatsNewStateStoreTest, WorldWritableStateIsRejectedInStrictMode) {
    if (geteuid() == 0) {
        GTEST_SKIP() << "The project permits root to bypass ownership and mode checks.";
    }
    Seed("{broken");
    ASSERT_EQ(chmod(stateFile.c_str(), 0666), 0);
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    EXPECT_EQ(Read(), "{broken");
}

TEST_F(WhatsNewStateStoreTest, UnreadableStateIsNotOverwritten) {
    if (geteuid() == 0) {
        GTEST_SKIP() << "Root can read files regardless of mode bits.";
    }
    Seed("{broken");
    ASSERT_EQ(chmod(stateFile.c_str(), 0), 0);
    EXPECT_EQ(WhatsNewStateStore(home).Get().error, WhatsNewStoreError::IO);
    EXPECT_EQ(WhatsNewStateStore(home).Merge("27.0.0").error, WhatsNewStoreError::IO);
    ASSERT_EQ(chmod(stateFile.c_str(), 0600), 0);
    EXPECT_EQ(Read(), "{broken");
}
#endif

TEST(WhatsNewStateStoreProcessTest, DISABLED_MergeWorker) {
    const auto root = TestArgument("--whats-new-test-home=");
    const auto version = TestArgument("--whats-new-test-version=");
    ASSERT_FALSE(root.empty());
    ASSERT_TRUE(WhatsNewStateStore::IsCanonicalVersion(version));
    if (TestArgument("--whats-new-test-marker=") == "yes") {
        std::ofstream(fs::u8path(root) / "worker-ready") << "ready";
    }
    WhatsNewStateStore store(fs::u8path(root));
    for (size_t i = 0; i < 8; ++i) {
        const auto result = store.Merge(version);
        ASSERT_EQ(result.error, WhatsNewStoreError::NONE);
        ASSERT_EQ(result.state, WhatsNewState::READY);
    }
}
} // namespace

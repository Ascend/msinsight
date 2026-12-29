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

#include "TestSuit.h"
#include <filesystem>
#ifdef _WIN32
#include "TrackInfoManager.h"
#include <chrono>
#include <thread>
#endif
#if defined(__MINGW32__) && defined(__GLIBCXX__)
#include <cxxabi.h>
#endif

using namespace Dic::Module::Timeline;
using namespace Dic::Module::Summary;
using namespace Dic::Module::Memory;
using namespace Dic;

namespace {
class ServerLogTestEnvironment : public ::testing::Environment {
  public:
    void SetUp() override {
#if defined(__MINGW32__) && defined(__GLIBCXX__)
        // Initialize MinGW's TLS destructor registry after main starts, before test workers use emulated TLS.
        ASSERT_EQ(__cxxabiv1::__cxa_thread_atexit([](void *){}, nullptr, nullptr), 0);
#endif
        const ParamsOption &option = ParamsParser::Instance().GetOption();
#ifdef _WIN32
        ServerLog::Initialize(
            option.logPath.empty() ? "." : option.logPath, option.logSize, option.logLevel, to_string(option.wsPort));
#else
        ServerLog::Initialize(option.logPath, option.logSize, option.logLevel, to_string(option.wsPort));
#endif
    }
};

// 在其他测试以不同级别创建日志实例前，先完成进程级日志初始化
::testing::Environment *const serverLogTestEnvironment =
    ::testing::AddGlobalTestEnvironment(new ServerLogTestEnvironment);
} // namespace

std::string TestSuit::clusterPath;
std::string TestSuit::srcTestPath;
std::string TestSuit::rootTestPath;
std::string TestSuit::serverHome;
void TestSuit::SetUpTestSuite() {
    auto respotoryFactory = RepositoryFactory::Instance();
    auto dataEngine = DataEngine::Instance();
    dataEngine->SetRepositoryFactory(respotoryFactory);
    auto renderEngine = RenderEngine::Instance();
    renderEngine->SetDataEngineInterface(dataEngine);
    const ParamsOption &option = ParamsParser::Instance().GetOption();
    ServerLog::Initialize(option.logPath, option.logSize, option.logLevel, to_string(option.wsPort));
    std::string testData = DtFramework::GetTestDataDirPath(Dic::DT::Framework::TestPathType::SRC_TEST_DATA);
    std::string refPath0 = FileUtil::SplicePath(testData, "test_rank_0", "ASCEND_PROFILER_OUTPUT");
    std::string refPath1 = FileUtil::SplicePath(testData, "test_rank_1", "ASCEND_PROFILER_OUTPUT");
    std::string dbPath0 = FileUtil::SplicePath(refPath0, "mindstudio_insight_data.db");
    std::string dbPath1 = FileUtil::SplicePath(refPath1, "mindstudio_insight_data.db");
    // DeleteParseFiles stops parsers but does not delete parsed databases. A
    // previous interrupted run can otherwise reuse kernels with stale device IDs.
    // Close singleton-owned connections before touching this fixture's files.
    KernelParse::Instance().Reset();
    DataBaseManager::Instance().Clear();
#ifdef _WIN32
    // MinGW runs other parser fixtures first; this import expects fresh track IDs.
    TrackInfoManager::Instance().Reset();
#endif
    for (const auto &path : {dbPath0, dbPath1}) {
        for (const auto &suffix : {"", "-wal", "-shm"}) {
            std::filesystem::remove(path + suffix);
        }
    }
    DataBaseManager::Instance().SetDataType(DataType::TEXT, dbPath0);
    DataBaseManager::Instance().SetFileType(FileType::PYTORCH, dbPath0);
    DataBaseManager::Instance().SetDataType(DataType::TEXT, dbPath1);
    DataBaseManager::Instance().SetFileType(FileType::PYTORCH, dbPath1);
    DataBaseManager::Instance().CreateTraceConnectionPool("0", dbPath0);
    DataBaseManager::Instance().CreateTraceConnectionPool("1", dbPath1);
    DataBaseManager::Instance().UpdateRankIdToDeviceId(dbPath0, "0", "0");
    DataBaseManager::Instance().UpdateRankIdToDeviceId(dbPath1, "1", "1");
    JsonFileParserManager::GetTraceFileParser().Parse(
        {FileUtil::SplicePath(refPath0, "trace_view.json")}, "0", "", dbPath0);
    WaitParseEnd({"0"});
    JsonFileParserManager::GetTraceFileParser().Parse(
        {FileUtil::SplicePath(refPath1, "trace_view.json")}, "1", "", dbPath1);
    WaitParseEnd({"1"});
    KernelParse::Instance().Parse({dbPath0, "0", refPath0});
    KernelParse::Instance().Parse({dbPath1, "1", refPath1});
    WaitParseEnd({KERNEL_PREFIX + "0", KERNEL_PREFIX + "1"});
    MemoryParse::Instance().Parse({dbPath0, "0", refPath0});
    MemoryParse::Instance().Parse({dbPath1, "1", refPath1});
    WaitParseEnd({MEMORY_PREFIX + "0", MEMORY_PREFIX + "1"});

    clusterPath = FileUtil::SplicePath(testData, "cluster_analysis_output");
    ClusterFileParser clusterFileParser(clusterPath, nullptr, COMPARE + TimeUtil::Instance().NowStr());
    clusterFileParser.ParseClusterFiles();
    clusterFileParser.ParseClusterStep2Files();
    WaitParseEnd({"0", "1", KERNEL_PREFIX + "0", KERNEL_PREFIX + "1", MEMORY_PREFIX + "0", MEMORY_PREFIX + "1"});
}

void TestSuit::WaitParseEnd(std::vector<std::string> statusList) {
    while (true) {
        size_t i = 0;
        for (const auto &tmp : statusList) {
            if (ParserStatusManager::Instance().GetParserStatus(tmp) != ParserStatus::FINISH) {
                break;
            } else {
                i++;
            }
        }
        if (i < statusList.size()) {
            continue;
        } else {
            Dic::Server::ServerLog::Info("parse end");
            return;
        }
    }
}

#ifdef _WIN32
bool TestSuit::WaitForAllParsers() {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(120);
    std::string pending;
    while (!ParserStatusManager::Instance().IsAllFinished(pending)) {
        if (std::chrono::steady_clock::now() >= deadline) {
            ADD_FAILURE() << "Parser still running: " << pending;
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    return true;
}
#endif

void TestSuit::TearDownTestSuite() {
    KernelParse::Instance().Reset();
    TraceFileParser::DeleteParseFiles({"0", "1"});
    DataBaseManager::Instance().EraseClusterDb(COMPARE);
    std::string testData = DtFramework::GetTestDataDirPath(Dic::DT::Framework::TestPathType::SRC_TEST_DATA);
    std::string clusterDbPath = FileUtil::SplicePath(testData, "cluster.db");
    if (std::remove(clusterDbPath.c_str()) != 0) {
        Dic::Server::ServerLog::Info("Delete file failed");
    } else {
        Dic::Server::ServerLog::Info("Delete file success");
    }
}

int TestSuit::Main(int argc, char **argv) {
    ::testing::InitGoogleTest(&argc, argv);
    return RUN_ALL_TESTS();
}

std::shared_ptr<RenderEngine> TestSuit::GetRenderEngine() {
    auto respotoryFactory = RepositoryFactory::Instance();
    auto dataEngine = DataEngine::Instance();
    dataEngine->SetRepositoryFactory(respotoryFactory);
    auto renderEngine = RenderEngine::Instance();
    renderEngine->SetDataEngineInterface(dataEngine);
    return renderEngine;
}

std::string TestSuit::GetServerHome() {
    if (serverHome.empty()) {
        std::string srcTestData = DtFramework::GetTestDataDirPath(Dic::DT::Framework::TestPathType::SRC_TEST_DATA);
        serverHome = srcTestData.substr(0, srcTestData.find("server") + 6);
    }
    return serverHome;
}

std::string TestSuit::GetSrcTestPath() {
    if (srcTestPath.empty()) {
        std::string srcTestData = DtFramework::GetTestDataDirPath(Dic::DT::Framework::TestPathType::SRC_TEST_DATA);
        srcTestPath = srcTestData.substr(0, srcTestData.rfind("test_data"));
    }
    return srcTestPath;
}

std::string TestSuit::GetRootTestPath() {
    if (rootTestPath.empty()) {
        rootTestPath = DtFramework::GetTestDataDirPath(Dic::DT::Framework::TestPathType::ROOT_TEST);
    }
    return rootTestPath;
}

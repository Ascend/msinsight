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
#include "pch.h"
#include "ParserStatusManager.h"
#include "DataBaseManager.h"
#include "TraceTime.h"
#include "DbTraceDataBase.h"
#include "DbMemoryDataBase.h"
#include "DbSummaryDataBase.h"
#include "DbPlatformDataBase.h"
#include "ClusterParseThreadPoolExecutor.h"
#include "BaselineManager.h"
#include "CollectionTimeService.h"
#include "TrackInfoManager.h"
#include "CacheManager.h"
#include "ParseUnitManager.h"
#include "OperatorDepthPersistenceService.h"
#include "FullDbParser.h"
#include "ProtocolManager.h"
#include "MsprofFtraceImportService.h"

namespace Dic::Module::FullDb {
using namespace Dic::Server;
using namespace Dic::Protocol;

FullDbParser &FullDbParser::Instance() {
    static FullDbParser instance;
    return instance;
}

FullDbParser::FullDbParser() { threadPool = std::make_unique<ThreadPool>(maxThreadNum); }

FullDbParser::~FullDbParser() { threadPool->ShutDown(); }

bool FullDbParser::Parse(const std::vector<std::string> &rankIds, const std::string &fileId) {
    ServerLog::Info("start db parse.");
    for (auto id : rankIds) {
        Timeline::ParserStatusManager::Instance().SetParserStatus(id, Timeline::ParserStatus::INIT);
    }
    auto &instance = FullDbParser::Instance();
    instance.threadPool->AddTask(InitOpenDb, TraceIdManager::GetTraceId(), fileId, rankIds);
    return true;
}

void FullDbParser::Reset() {
    MsprofFtraceImportService::Instance().Reset(true);
    ServerLog::Info("Reset. wait task completed.");
    Timeline::ParserStatusManager::Instance().SetAllTerminateStatus();
    threadPool->Reset();
    ClusterParseThreadPoolExecutor::Instance().GetThreadPool()->Reset();
    ServerLog::Info("Task completed.");
    auto connList = Timeline::DataBaseManager::Instance().GetAllTraceDatabase();
    for (auto &conn : connList) {
        conn->Stop();
    }
    TrackInfoManager::Instance().Reset();
    CacheManager::Instance().ClearAll();
    DataBaseManager::Instance().ClearClusterDb();
    Timeline::DataBaseManager::Instance().Clear();
    Timeline::TraceTime::Instance().Reset();
    FileParser::Reset();
    Timeline::ParserStatusManager::Instance().ClearAllParserStatus();
    FullDb::DbMemoryDataBase::Reset();
    FullDb::DbSummaryDataBase::Reset();
    FullDb::DbTraceDataBase::Reset();
    FullDb::DbPlatformDataBase::Reset();
    ServerLog::Info("End Reset trace Parser");
    CollectionTimeService::Instance().Reset();
}

// 此方法为私有方法，调用前需保证不会出现空指针的情况
std::shared_ptr<DbTraceDataBase> FullDbParser::GetTraceDatabase(const std::string &filePath) {
    auto db = Timeline::DataBaseManager::Instance().GetTraceDatabaseByRankId(filePath);
    return std::dynamic_pointer_cast<DbTraceDataBase, Timeline::VirtualTraceDatabase>(db);
}

void FullDbParser::InitOpenDb(const std::string &filePath, const std::vector<std::string> &rankIds) {
    ParserStatusManager::Instance().WaitStartParse();
    if (MsprofFtraceImportService::Instance().HasSource(filePath)) {
        MsprofFtraceImportService::Instance().Schedule(filePath);
    }
    auto start = std::chrono::high_resolution_clock::now();

    std::string dbId = (rankIds.size() > 0 && Global::BaselineManager::Instance().IsBaselineRankId(rankIds[0]))
        ? rankIds[0]
        : filePath;
    auto database = std::dynamic_pointer_cast<DbTraceDataBase, Timeline::VirtualTraceDatabase>(
        Timeline::DataBaseManager::Instance().GetTraceDatabaseByFileId(dbId));
    if (database == nullptr) {
        ServerLog::Error("Failed to get database connection in init open db.");
        return;
    }
    if (database->IsThreadingAnalysisDatabase() && !database->HasStandardTimelineData()) {
        for (const auto &rankId : rankIds) {
            database->UpdateStartTime(rankId);
            Timeline::ParserStatusManager::Instance().SetParserStatus(rankId, Timeline::ParserStatus::FINISH_ALL);
            ParserCallBack(rankId, filePath, true);
        }
        ServerLog::Info("Threading analysis database parse completed.");
        return;
    }
    std::string embeddedPlatformRankId;
    if (!rankIds.empty() && HasPlatformTimelineData(database)) {
        embeddedPlatformRankId = BuildEmbeddedPlatformRankId(rankIds.front());
        if (!InitPlatform(embeddedPlatformRankId, filePath)) {
            ServerLog::Error("Failed to initialize embedded Platform Metrics from Insight database.");
            for (const auto &rankId : rankIds) {
                Timeline::ParserStatusManager::Instance().SetParserStatus(rankId, Timeline::ParserStatus::TERMINATE);
                ParserCallBack(rankId, filePath, false, "Failed to initialize embedded Platform Metrics.");
            }
            Timeline::ParserStatusManager::Instance().SetParserStatus(
                embeddedPlatformRankId, Timeline::ParserStatus::TERMINATE);
            ParserCallBack(embeddedPlatformRankId, filePath, false, "Failed to initialize embedded Platform Metrics.");
            return;
        }
    }
    if (!database->AddCommunicationOpDeviceIdColumnIfNotExists()) {
        ServerLog::Error("Failed to initialize deviceId column for COMMUNICATION_OP table.");
        return;
    }
    database->AddHelperColumnsAndSetStatus();
    // 旧库的 CONNECTION_CATEGORY 可能已完成，会跳过后续分类解析单元。
    // 在 parse/success 前一次性补建 Graph 分类，避免前端先读到缺失类别并缓存该结果。
    if (database->CheckValueFromStatusInfoTable(CONNECTION_UNIT, FINISH_STATUS) &&
        !database->InitHostToDeviceGraphConnectionCats()) {
        ServerLog::Warn("Failed to upgrade Graph connection categories; existing categories remain available.");
    }
    auto &threadPool = FullDbParser::Instance().threadPool;
    std::shared_ptr<std::vector<std::future<bool>>> futures = std::make_shared<std::vector<std::future<bool>>>();
    FileType type = DataBaseManager::Instance().GetFileTypeByRankId(rankIds[0]);
    for (const auto &item : rankIds) {
        database->UpdateStartTime(item);
    }
    database->InitStringsCache();
    BuildProfilingInitTask(futures, dbId, threadPool);
    // EndParseTask中会等待所有future执行完成，然后发送parse/success事件，最后在执行一些需要异步完成的解析任务
    threadPool->AddTask(
        EndParseTask, TraceIdManager::GetTraceId(), rankIds, filePath, futures, start, embeddedPlatformRankId);

    // Init Memory
    if (type == FileType::MS_PROF && !database->CheckTableDataInvalid(TABLE_OPERATOR_MEMORY)) {
        for (const auto &rankId : rankIds) {
            FullDb::DbMemoryDataBase::ParserEnd(rankId, false, dbId);
            FullDb::DbMemoryDataBase::ParseCallBack(rankId, filePath, false, "");
        }
        ServerLog::Error("There is no Memory Data in this db file");
    } else {
        InitMemory(rankIds, filePath);
    }

    // Init Operator
    if (!database->CheckTableDataInvalid(TABLE_COMPUTE_TASK_INFO) &&
        !database->CheckTableDataInvalid(TABLE_COMMUNICATION_OP)) {
        for (const auto &rankId : rankIds) {
            FullDb::DbSummaryDataBase::ParserEnd(rankId, filePath, false, "");
        }
        ServerLog::Error("There is no operator data in this db file");
    } else {
        InitSummary(rankIds, filePath);
    }
}
void FullDbParser::BuildProfilingInitTask(
    std::shared_ptr<std::vector<std::future<bool>>> &futures, std::string &dbId, std::unique_ptr<ThreadPool> &pool) {
    futures->emplace_back(pool->AddTask(
        [dbId]() {
            std::shared_ptr<DbTraceDataBase> database = GetTraceDatabase(dbId);
            if (!database) {
                return false;
            }
            database->InitMetaDataInfo();
            return true;
        },
        TraceIdManager::GetTraceId()));
    futures->emplace_back(pool->AddTask(
        [dbId]() {
            std::shared_ptr<DbTraceDataBase> database = GetTraceDatabase(dbId);
            return database != nullptr &&
                Timeline::OperatorDepthPersistenceService::CalculateAndPersistDbDepth(*database, dbId);
        },
        TraceIdManager::GetTraceId()));
}

void FullDbParser::EndParseTask(const std::vector<std::string> &rankIds, const std::string &filePath,
    const std::shared_ptr<std::vector<std::future<bool>>> &futures,
    std::chrono::time_point<std::chrono::high_resolution_clock> start, const std::string &embeddedPlatformRankId) {
    bool initSuccess = true;
    for (auto &future : *futures) {
        try {
            if (!future.get()) {
                initSuccess = false;
            }
        } catch (const std::exception &error) {
            ServerLog::Error("Full DB profiling initialization failed: ", error.what());
            initSuccess = false;
        } catch (...) {
            ServerLog::Error("Full DB profiling initialization failed due to an unknown error.");
            initSuccess = false;
        }
    }
    std::string dbId = (rankIds.size() > 0 && Global::BaselineManager::Instance().IsBaselineRankId(rankIds[0]))
        ? rankIds[0]
        : filePath;
    if (!initSuccess) {
        for (const auto &rankId : rankIds) {
            Timeline::ParserStatusManager::Instance().SetParserStatus(rankId, Timeline::ParserStatus::TERMINATE);
            ParserCallBack(rankId, filePath, false, "Failed to initialize Full DB metadata or persist operator depth.");
        }
        if (!embeddedPlatformRankId.empty()) {
            Timeline::ParserStatusManager::Instance().SetParserStatus(
                embeddedPlatformRankId, Timeline::ParserStatus::TERMINATE);
            ParserCallBack(embeddedPlatformRankId, filePath, false,
                "Failed to initialize Full DB metadata or persist operator depth.");
        }
        return;
    }

    auto end = std::chrono::high_resolution_clock::now();
    ServerLog::Info("Parse completed.",
        " Cost time(ms): ", std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count());
    bool versionSuccess = true;
    for (const auto &rankId : rankIds) {
        auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rankId);
        if (db == nullptr || !db->SetDataBaseVersion()) {
            ServerLog::Error("Failed to mark Full DB parse version complete. rankId: ", rankId);
            versionSuccess = false;
            break;
        }
    }
    if (!versionSuccess) {
        for (const auto &rankId : rankIds) {
            Timeline::ParserStatusManager::Instance().SetParserStatus(rankId, Timeline::ParserStatus::TERMINATE);
            ParserCallBack(rankId, filePath, false, "Failed to mark Full DB parse version complete.");
        }
        if (!embeddedPlatformRankId.empty()) {
            Timeline::ParserStatusManager::Instance().SetParserStatus(
                embeddedPlatformRankId, Timeline::ParserStatus::TERMINATE);
            ParserCallBack(embeddedPlatformRankId, filePath, false, "Failed to mark Full DB parse version complete.");
        }
        return;
    }
    for (const auto &rankId : rankIds) {
        Timeline::ParserStatusManager::Instance().SetParserStatus(rankId, Timeline::ParserStatus::FINISH_ALL);
        ParserCallBack(rankId, filePath, true);
    }
    if (!embeddedPlatformRankId.empty()) {
        Timeline::ParserStatusManager::Instance().SetParserStatus(
            embeddedPlatformRankId, Timeline::ParserStatus::FINISH_ALL);
        ParserCallBack(embeddedPlatformRankId, filePath, true);
    }
    // 保证下面任务的执行在发送了parse/success之后
    ParseUnitManager::Instance().ExecuteUnitList({dbId}, DB_STATUS_LIST);
}

void FullDbParser::ParserCallBack(
    std::string rankId, const std::string &fileId, bool result, const std::string &message) {
    auto &instance = FullDbParser::Instance();
    if (instance.parseEndCallback != nullptr) {
        instance.parseEndCallback(rankId, fileId, result, message);
    }
}

void FullDbParser::InitSummary(const std::vector<std::string> &rankIds, const std::string &path) {
    for (const std::string &id : rankIds) {
        bool result = false;
        auto summeryDatabase = std::dynamic_pointer_cast<FullDb::DbSummaryDataBase, Summary::VirtualSummaryDataBase>(
            Timeline::DataBaseManager::Instance().CreateSummaryDatabase(id, path));
        if (summeryDatabase != nullptr && summeryDatabase->OpenDb(path, false)) {
            result = true;
        } else {
            ServerLog::Error("Failed to connect or open SummeryDatabase.");
        }
        if (!Global::BaselineManager::Instance().IsBaselineRankId(id)) {
            FullDb::DbSummaryDataBase::ParserEnd(id, path, result, "");
        }
    }
    ServerLog::Info("Init Summary finish");
}

void FullDbParser::InitMemory(const std::vector<std::string> &rankIds, const std::string &path) {
    for (const std::string &id : rankIds) {
        bool result = false;
        auto memoryDatabase = std::dynamic_pointer_cast<FullDb::DbMemoryDataBase, Memory::VirtualMemoryDataBase>(
            Timeline::DataBaseManager::Instance().CreateMemoryDataBase(id, path));
        if (memoryDatabase->IsOpen() || memoryDatabase->OpenDb(path, false)) {
            FullDb::DbMemoryDataBase::ParserEnd(id, true, path);
            result = true;
        } else {
            FullDb::DbMemoryDataBase::ParserEnd(id, false, path);
            ServerLog::Error("Failed to connect or open memoryDatabase.");
        }
        if (!Global::BaselineManager::Instance().IsBaselineRankId(id)) {
            FullDb::DbMemoryDataBase::ParseCallBack(id, path, result, "");
        }
    }
    ServerLog::Info("Init Memory finish");
}

bool FullDbParser::InitPlatform(const std::string &rankId, const std::string &path) {
    auto platformDatabase = std::dynamic_pointer_cast<FullDb::DbPlatformDataBase, Platform::VirtualPlatformDataBase>(
        Timeline::DataBaseManager::Instance().CreatePlatformDataBase(rankId, path));
    if (platformDatabase == nullptr) {
        ServerLog::Error("[Platform] Failed to create database for rankId: ", rankId);
        return false;
    }
    if (!platformDatabase->IsOpen() && !platformDatabase->OpenDb(path, false)) {
        ServerLog::Error("[Platform] Failed to open database for rankId: ", rankId);
        return false;
    }
    ServerLog::Info("[Platform] Database opened successfully for rankId: ", rankId);
    return true;
}

bool FullDbParser::Parse(const std::vector<std::string> &fileIds, const std::string &filePath,
    const std::string &selectedFolder, const std::string &fileId) {
    return false;
}
}

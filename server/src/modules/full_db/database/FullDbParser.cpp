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
#include "ImportArtifactStore.h"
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
    instance.threadPool->AddTask(
        InitOpenDb, TraceIdManager::GetTraceId(), fileId, rankIds, backgroundGeneration.load());
    return true;
}

void FullDbParser::Reset() {
    CancelBackground();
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

void FullDbParser::InitOpenDb(
    const std::string &filePath, const std::vector<std::string> &rankIds, uint64_t generation) {
    if (rankIds.empty() ||
        !ParserStatusManager::Instance().WaitStartParse([generation] { return Cancelled(generation); })) {
        return;
    }
    if (MsprofFtraceImportService::Instance().HasSource(filePath)) {
        MsprofFtraceImportService::Instance().Schedule(filePath);
    }
    auto start = std::chrono::high_resolution_clock::now();

    std::string dbId =
        Global::BaselineManager::Instance().IsBaselineRankId(rankIds.front()) ? rankIds.front() : filePath;
    if (Cancelled(generation)) {
        return;
    }
    auto database = std::dynamic_pointer_cast<DbTraceDataBase, Timeline::VirtualTraceDatabase>(
        Timeline::DataBaseManager::Instance().GetTraceDatabaseByFileId(dbId));
    if (database == nullptr) {
        ServerLog::Error("Failed to get database connection in init open db.");
        return;
    }
    if (database->IsThreadingAnalysisDatabase() && !database->HasStandardTimelineData()) {
        for (const auto &rankId : rankIds) {
            database->UpdateStartTime(rankId);
        }
        Publish(rankIds, "", filePath, generation);
        ServerLog::Info("Threading analysis database parse completed.");
        return;
    }
    std::string embeddedPlatformRankId;
    if (Cancelled(generation)) {
        return;
    }
    if (HasPlatformTimelineData(database)) {
        embeddedPlatformRankId = BuildEmbeddedPlatformRankId(rankIds.front());
        if (!InitPlatform(embeddedPlatformRankId, filePath)) {
            ServerLog::Error("Failed to initialize embedded Platform Metrics from Insight database.");
            Publish(rankIds, embeddedPlatformRankId, filePath, generation,
                "Failed to initialize embedded Platform Metrics.");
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
    auto futures = std::make_shared<std::vector<std::future<bool>>>();
    FileType type = DataBaseManager::Instance().GetFileTypeByRankId(rankIds[0]);
    for (const auto &item : rankIds) {
        database->UpdateStartTime(item);
    }
    database->InitStringsCache();
    if (Cancelled(generation)) {
        return;
    }
    BuildProfilingInitTask(futures, dbId, threadPool, generation);
    if (Cancelled(generation)) {
        return;
    }
    // EndParseTask中会等待所有future执行完成，然后发送parse/success事件，最后在执行一些需要异步完成的解析任务
    threadPool->AddTask(EndParseTask, TraceIdManager::GetTraceId(), rankIds, filePath, futures, start,
        embeddedPlatformRankId, generation);

    // Init Memory
    if (type == FileType::MS_PROF && !database->CheckTableDataInvalid(TABLE_OPERATOR_MEMORY)) {
        for (const auto &rankId : rankIds) {
            if (Cancelled(generation)) {
                return;
            }
            FullDb::DbMemoryDataBase::ParserEnd(rankId, false, dbId);
            FullDb::DbMemoryDataBase::ParseCallBack(rankId, filePath, false, "");
        }
        ServerLog::Error("There is no Memory Data in this db file");
    } else {
        InitMemory(rankIds, filePath, generation);
    }

    // Init Operator
    if (!database->CheckTableDataInvalid(TABLE_COMPUTE_TASK_INFO) &&
        !database->CheckTableDataInvalid(TABLE_COMMUNICATION_OP)) {
        for (const auto &rankId : rankIds) {
            if (Cancelled(generation)) {
                return;
            }
            FullDb::DbSummaryDataBase::ParserEnd(rankId, filePath, false, "");
        }
        ServerLog::Error("There is no operator data in this db file");
    } else {
        InitSummary(rankIds, filePath, generation);
    }
}
void FullDbParser::BuildProfilingInitTask(std::shared_ptr<std::vector<std::future<bool>>> &futures, std::string &dbId,
    std::unique_ptr<ThreadPool> &pool, uint64_t generation) {
    futures->emplace_back(pool->AddTask(
        [dbId, generation]() {
            if (Cancelled(generation)) {
                return false;
            }
            std::shared_ptr<DbTraceDataBase> database = GetTraceDatabase(dbId);
            if (!database || Cancelled(generation)) {
                return false;
            }
            database->InitMetaDataInfo();
            return true;
        },
        TraceIdManager::GetTraceId()));
    futures->emplace_back(pool->AddTask(
        [dbId, generation]() {
            if (Cancelled(generation)) {
                return false;
            }
            std::shared_ptr<DbTraceDataBase> database = GetTraceDatabase(dbId);
            return database != nullptr && !Cancelled(generation) &&
                Timeline::OperatorDepthPersistenceService::CalculateAndPersistDbDepth(*database, dbId);
        },
        TraceIdManager::GetTraceId()));
}

void FullDbParser::EndParseTask(const std::vector<std::string> &rankIds, const std::string &filePath,
    const std::shared_ptr<std::vector<std::future<bool>>> &futures,
    std::chrono::time_point<std::chrono::high_resolution_clock> start, const std::string &embeddedPlatformRankId,
    uint64_t generation) {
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
    if (Cancelled(generation)) {
        return;
    }
    if (!initSuccess) {
        Publish(rankIds, embeddedPlatformRankId, filePath, generation,
            "Failed to initialize Full DB metadata or persist operator depth.");
        return;
    }
    auto end = std::chrono::high_resolution_clock::now();
    ServerLog::Info("Parse completed.",
        " Cost time(ms): ", std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count());
    for (const auto &rankId : rankIds) {
        if (Cancelled(generation)) {
            return;
        }
        auto db = DataBaseManager::Instance().GetTraceDatabaseByRankId(rankId);
        if (!db || !db->IsOpen() || (db->IsDatabaseVersionChange() && !Timeline::DbSidecar::DerivedWrite(*db, [&]() {
                return db->SetDataBaseVersion();
            }))) {
            ServerLog::Error("Failed to mark Full DB parse version complete. rankId: ", rankId);
            Publish(rankIds, embeddedPlatformRankId, filePath, generation,
                "Failed to mark Full DB parse version complete.");
            return;
        }
    }
    Publish(rankIds, embeddedPlatformRankId, filePath, generation);
    if (!Cancelled(generation)) {
        ParseUnitManager::Instance().ExecuteUnitList(
            {dbId, true, [generation] { return Cancelled(generation); }}, DB_STATUS_LIST);
    }
}

void FullDbParser::Publish(const std::vector<std::string> &ranks, const std::string &platform, const std::string &path,
    uint64_t generation, const std::string &error) {
    const auto notify = [&](const std::string &rank) {
        if (Cancelled(generation)) {
            return;
        }
        Timeline::ParserStatusManager::Instance().SetParserStatus(
            rank, error.empty() ? Timeline::ParserStatus::FINISH_ALL : Timeline::ParserStatus::TERMINATE);
        if (!Cancelled(generation)) {
            ParserCallBack(rank, path, error.empty(), error);
        }
    };
    for (const auto &rank : ranks) {
        notify(rank);
    }
    if (!platform.empty()) {
        notify(platform);
    }
}

void FullDbParser::ParserCallBack(
    std::string rankId, const std::string &fileId, bool result, const std::string &message) {
    auto &instance = FullDbParser::Instance();
    if (instance.parseEndCallback != nullptr) {
        instance.parseEndCallback(rankId, fileId, result, message);
    }
}

void FullDbParser::InitSummary(const std::vector<std::string> &rankIds, const std::string &path, uint64_t generation) {
    for (const std::string &id : rankIds) {
        if (Cancelled(generation)) {
            return;
        }
        bool result = false;
        auto summeryDatabase = std::dynamic_pointer_cast<FullDb::DbSummaryDataBase, Summary::VirtualSummaryDataBase>(
            Timeline::DataBaseManager::Instance().CreateSummaryDatabase(id, path));
        if (summeryDatabase != nullptr && summeryDatabase->OpenDb(path, false)) {
            result = true;
        } else {
            ServerLog::Error("Failed to connect or open SummeryDatabase.");
        }
        if (!Cancelled(generation) && !Global::BaselineManager::Instance().IsBaselineRankId(id)) {
            FullDb::DbSummaryDataBase::ParserEnd(id, path, result, "");
        }
    }
    ServerLog::Info("Init Summary finish");
}

void FullDbParser::InitMemory(const std::vector<std::string> &rankIds, const std::string &path, uint64_t generation) {
    for (const std::string &id : rankIds) {
        if (Cancelled(generation)) {
            return;
        }
        bool result = false;
        auto memoryDatabase = std::dynamic_pointer_cast<FullDb::DbMemoryDataBase, Memory::VirtualMemoryDataBase>(
            Timeline::DataBaseManager::Instance().CreateMemoryDataBase(id, path));
        result = memoryDatabase && (memoryDatabase->IsOpen() || memoryDatabase->OpenDb(path, false));
        if (Cancelled(generation)) {
            return;
        }
        FullDb::DbMemoryDataBase::ParserEnd(id, result, path);
        if (!Cancelled(generation) && !Global::BaselineManager::Instance().IsBaselineRankId(id)) {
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

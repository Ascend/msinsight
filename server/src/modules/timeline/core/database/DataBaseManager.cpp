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
#include "ServerLog.h"
#include "TextMemoryDataBase.h"
#include "DbTraceDataBase.h"
#include "DbMemoryDataBase.h"
#include "DbSummaryDataBase.h"
#include "DbPlatformDataBase.h"
#include "DbClusterDataBase.h"
#include "BaselineManager.h"
#include "TrackInfoManager.h"
#include "DataBaseManager.h"
#include "SearchSliceCacheManager.h"
#include "MemSnapshotStateCache.h"
#include "RankLaneMergeCoordinator.h"
#include "MsprofFtraceImportService.h"
#include "NsysImportService.h"

// clang-format off
namespace Dic {
namespace Module {
namespace Timeline {
using namespace Dic::Server;
using namespace FullDb;
DataBaseManager &DataBaseManager::Instance()
{
    static DataBaseManager instance;
    return instance;
}

bool DataBaseManager::CreateTraceConnectionPool(const std::string &rankId, const std::string &dbPath)
{
    const static unsigned int CPU_CORE_COUNT = SystemUtil::GetCpuCoreCount();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    databasePathSet.emplace(dbPath);
    SetRankIdFileIdMapping(rankId, dbPath);
    DataType curDataType = GetDataType(dbPath);
    std::string fileId = dbPath;
    if (traceDatabaseMap.count(fileId) == 0) {
        auto dbMutex = GetDbMutexHandle(fileId);
        std::shared_ptr<DBConnectionPool<VirtualTraceDatabase>> conn;
        switch (curDataType) {
            case DataType::DB:
                conn = std::make_shared<DBConnectionPool<VirtualTraceDatabase>>(dbPath,
                    [dbMutex]() { return new FullDb::DbTraceDataBase(*dbMutex); });
                break;
            case DataType::TEXT:
            default:
                conn = std::make_shared<DBConnectionPool<VirtualTraceDatabase>>(dbPath,
                    [dbMutex]() { return new TextTraceDatabase(*dbMutex); }
                );
                break;
        }
        conn->SetMaxActiveCount(CPU_CORE_COUNT);
        traceDatabaseMap.emplace(fileId, std::move(conn));
        return true;
    }
    ServerLog::Error("The file id has a connection. id:", fileId, ", old path:",
        traceDatabaseMap.at(fileId)->GetDbPath(), ", new path:", dbPath);
    return false;
}

std::shared_ptr<VirtualTraceDatabase> DataBaseManager::GetTraceDatabaseByRankId(const std::string &rankId)
{
    return GetTraceDatabase(rankId, {});
}

bool DataBaseManager::CreateDerivedTraceConnectionPool(
    const std::string &fileId, const std::string &dbPath, bool sharedMemory)
{
    const static unsigned int CPU_CORE_COUNT = SystemUtil::GetCpuCoreCount();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    databasePathSet.emplace(dbPath);
    if (traceDatabaseMap.count(fileId) != 0) {
        return false;
    }
    auto dbMutex = GetDbMutexHandle(fileId);
    auto conn = std::make_shared<DBConnectionPool<VirtualTraceDatabase>>(dbPath,
        [dbMutex]() { return new FullDb::DbTraceDataBase(*dbMutex); }, sharedMemory);
    conn->SetMaxActiveCount(CPU_CORE_COUNT);
    traceDatabaseMap.emplace(fileId, std::move(conn));
    return true;
}

ProjectTypeEnum DataBaseManager::GetDerivedSourceType(const std::string &rankId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    const auto it = derivedSourceTypes.find(rankId);
    return it == derivedSourceTypes.end() ? ProjectTypeEnum::OTHER : it->second;
}

bool DataBaseManager::PublishDerivedTextTraceConnectionPool(
    const std::string &fileId, const std::string &rankId, const std::string &dbPath,
    const std::shared_ptr<void> &lease, ProjectTypeEnum sourceType)
{
    if (fileId.empty() || rankId.empty() || dbPath.empty()) {
        return false;
    }
    std::shared_ptr<DBConnectionPool<VirtualTraceDatabase>> previous;
    {
        std::unique_lock<std::recursive_mutex> lock(mutex);
        auto dbMutex = GetDbMutexHandle(fileId);
        auto pool = std::make_shared<DBConnectionPool<VirtualTraceDatabase>>(dbPath,
            [dbMutex, lease]() {
                // Hold the cache's read lease until the pool and its connections are released.
                static_cast<void>(lease);
                return new TextTraceDatabase(*dbMutex);
            });
        auto connection = pool->GetConnection();
        if (!connection) {
            return false;
        }
        connection.reset();
        auto found = traceDatabaseMap.find(fileId);
        if (found != traceDatabaseMap.end()) {
            previous = std::move(found->second);
            found->second = std::move(pool);
        } else {
            traceDatabaseMap.emplace(fileId, std::move(pool));
        }
        dataTypeMap[fileId] = DataType::TEXT;
        derivedTextFileIds.insert(fileId);
        databasePathSet.emplace(fileId);
        SetRankIdFileIdMapping(rankId, fileId);
        derivedSourceTypes[rankId] = sourceType;
    }
    // A pool waits for leased connections in its destructor. Do not hold the manager lock here.
    previous.reset();
    return true;
}

bool DataBaseManager::AliasDerivedTextTraceConnectionPool(
    const std::string &aliasFileId, const std::string &aliasRankId, const std::string &existingFileId)
{
    if (aliasFileId.empty() || aliasRankId.empty() || aliasFileId == existingFileId) {
        return false;
    }
    std::shared_ptr<DBConnectionPool<VirtualTraceDatabase>> previous;
    {
        std::unique_lock<std::recursive_mutex> lock(mutex);
        auto existing = traceDatabaseMap.find(existingFileId);
        if (existing == traceDatabaseMap.end() || GetDataType(existingFileId) != DataType::TEXT) {
            return false;
        }
        auto alias = traceDatabaseMap.find(aliasFileId);
        if (alias != traceDatabaseMap.end()) {
            previous = std::move(alias->second);
            alias->second = existing->second;
        } else {
            traceDatabaseMap.emplace(aliasFileId, existing->second);
        }
        dataTypeMap[aliasFileId] = DataType::TEXT;
        derivedTextFileIds.insert(aliasFileId);
        databasePathSet.emplace(aliasFileId);
        SetRankIdFileIdMapping(aliasRankId, aliasFileId);
    }
    previous.reset();
    return true;
}

std::shared_ptr<VirtualTraceDatabase> DataBaseManager::GetTraceDatabaseByFileId(const std::string &fileId)
{
    return GetTraceDatabase({}, fileId);
}

std::shared_ptr<VirtualTraceDatabase> DataBaseManager::GetTraceDatabase(
    const std::string &rankId, const std::string &dbPath, std::string *derivedFileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (derivedFileId != nullptr) {
        derivedFileId->clear();
    }
    const std::string sourceId = dbPath.empty() && !rankId.empty() ? GetFileIdByRankId(rankId) : dbPath;
    const std::string &fileId = sourceId.empty() ? rankId : sourceId;
    auto it = traceDatabaseMap.find(fileId);
    if (it == traceDatabaseMap.end() && dbFilePathMap.count(fileId) != 0) {
        it = traceDatabaseMap.find(dbFilePathMap[fileId]);
    }
    if (it == traceDatabaseMap.end()) {
        const std::string normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(fileId);
        it = std::find_if(traceDatabaseMap.begin(), traceDatabaseMap.end(), [&normalizedFileId](const auto &item) {
            return RankLaneMergeCoordinator::NormalizeSourceFileId(item.first) == normalizedFileId;
        });
        if (it != traceDatabaseMap.end()) {
            ServerLog::Warn("Resolved trace database by normalized fileId. requested:", fileId,
                ", actual:", it->first);
        }
    }
    if (it == traceDatabaseMap.end()) {
        ServerLog::Error("Can't find connection pool. fileId:", fileId);
        return nullptr;
    }
    if (derivedFileId != nullptr && derivedTextFileIds.count(it->first) != 0) {
        *derivedFileId = it->first;
    }
    // 打开连接可能等待同源写锁，先释放管理器锁，避免阻塞其他数据源。
    auto pool = it->second;
    lock.unlock();
    return pool->GetConnection();
}

std::weak_ptr<void> DataBaseManager::GetTraceDatabasePoolToken(const std::string &fileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    auto found = traceDatabaseMap.find(fileId);
    if (found == traceDatabaseMap.end() && dbFilePathMap.count(fileId) != 0) {
        found = traceDatabaseMap.find(dbFilePathMap[fileId]);
    }
    if (found == traceDatabaseMap.end()) {
        const auto normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(fileId);
        found = std::find_if(traceDatabaseMap.begin(), traceDatabaseMap.end(), [&normalizedFileId](const auto &entry) {
            return RankLaneMergeCoordinator::NormalizeSourceFileId(entry.first) == normalizedFileId;
        });
    }
    return found == traceDatabaseMap.end() ? std::weak_ptr<void>{} : std::weak_ptr<void>{found->second};
}

std::string DataBaseManager::GetRankIdByFileId(const std::string &fileId)
{
    return fileIdToRankIdMap[fileId];
}

std::shared_ptr<Summary::VirtualSummaryDataBase> DataBaseManager::GetSummaryDatabaseByRankId(
    const std::string &rankId, bool logIfMissing)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<std::string> ids;
    std::shared_ptr<Summary::VirtualSummaryDataBase> db = nullptr;
    std::string fileId = GetFileIdByRankId(rankId);
    return GetSummaryDataBaseByFileId(fileId, logIfMissing);
}

std::shared_ptr<Summary::VirtualSummaryDataBase> DataBaseManager::GetSummaryDataBaseByFileId(
    const std::string &fileId, bool logIfMissing)
{
    std::unique_lock lock(mutex);
    auto it = summaryDatabaseMap.find(fileId);
    if (it == summaryDatabaseMap.end() && dbFilePathMap.count(fileId) != 0) {
        it = summaryDatabaseMap.find(dbFilePathMap[fileId]);
    }
    if (it == summaryDatabaseMap.end()) {
        if (logIfMissing) {
            ServerLog::Error("Can't find summary database. FileId=%", fileId);
        }
        return nullptr;
    }
    return it->second;
}

std::shared_ptr<Summary::VirtualSummaryDataBase> DataBaseManager::CreateSummaryDatabase(const std::string &rankId,
                                                                                        const std::string &dbPath)
{
    std::unique_lock lock(mutex);
    databasePathSet.emplace(dbPath);
    DataType curDataType = GetDataType(dbPath);
    std::string fileId = dbPath;
    SetRankIdFileIdMapping(rankId, fileId);
    if (summaryDatabaseMap.count(fileId) == 0) {
        std::recursive_mutex &dbMutex = GetDbMutex(fileId);
        if (curDataType == DataType::TEXT) {
            summaryDatabaseMap.emplace(fileId, std::make_shared<Summary::TextSummaryDataBase>(dbMutex));
        } else if (curDataType == DataType::DB) {
            summaryDatabaseMap.emplace(fileId, std::make_shared<FullDb::DbSummaryDataBase>(dbMutex));
        }
    }
    return summaryDatabaseMap[fileId];
}

std::shared_ptr<Memory::VirtualMemoryDataBase> DataBaseManager::CreateMemoryDataBase(const std::string &rankId,
                                                                                     const std::string &dbPath)
{
    std::unique_lock lock(mutex);
    databasePathSet.emplace(dbPath);
    DataType curDataType = GetDataType(dbPath);
    std::string fileId = dbPath;
    SetRankIdFileIdMapping(rankId, fileId);
    if (memoryDatabaseMap.count(fileId) == 0) {
        std::recursive_mutex &dbMutex = GetDbMutex(fileId);
        switch (curDataType) {
            case DataType::DB:
                memoryDatabaseMap.emplace(fileId, std::make_unique<FullDb::DbMemoryDataBase>(dbMutex));
                break;
            case DataType::TEXT:
            default:
                memoryDatabaseMap.emplace(fileId, std::make_unique<Memory::TextMemoryDataBase>(dbMutex));
                break;
        }
    }
    auto res = memoryDatabaseMap[fileId];
    if (!res->IsOpen()) {
        res->SetDbPath(dbPath);
    }
    return memoryDatabaseMap[fileId];
}

std::shared_ptr<Memory::VirtualMemoryDataBase> DataBaseManager::GetMemoryDatabaseByRankId(const std::string &rankId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::string fileId = GetFileIdByRankId(rankId);
    return GetMemoryDatabaseByFileId(fileId);
}

std::shared_ptr<Memory::VirtualMemoryDataBase> DataBaseManager::GetMemoryDatabaseByFileId(const std::string &fileId)
{
    std::unique_lock lock(mutex);
    auto it = memoryDatabaseMap.find(fileId);
    if (it == memoryDatabaseMap.end() && dbFilePathMap.count(fileId) != 0) {
        it = memoryDatabaseMap.find(dbFilePathMap[fileId]);
    }
    if (it == memoryDatabaseMap.end()) {
        ServerLog::Error("Can't find memory database. FileId:", fileId);
        return nullptr;
    }
    return it->second;
}

void DataBaseManager::ReleaseDatabaseByRankId(const std::string &rankId)
{
    std::string fileId = GetFileIdByRankId(rankId);
    return ReleaseDatabaseByFileId(fileId);
}

void DataBaseManager::ReleaseDatabaseByFileId(const std::string &fileId)
{
    // Call before taking the manager lock: child cancellation may wait for a worker/leased connection.
    FullDb::MsprofFtraceImportService::Instance().OnDatabaseReleased(fileId);
    std::shared_ptr<DBConnectionPool<VirtualTraceDatabase>> tracePool;
    std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>> communicationDetailPool;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const std::string normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(fileId);
    std::string rankId;
    auto rankMapping = fileIdToRankIdMap.find(fileId);
    if (rankMapping == fileIdToRankIdMap.end()) {
        rankMapping = fileIdToRankIdMap.find(normalizedFileId);
    }
    if (rankMapping != fileIdToRankIdMap.end()) {
        rankId = rankMapping->second;
    }
    auto traceDataBase = traceDatabaseMap.find(fileId);
    if (traceDataBase != traceDatabaseMap.end()) {
        tracePool = std::move(traceDataBase->second);
        traceDatabaseMap.erase(traceDataBase);
    }
    auto communicationDetailDatabase = communicationDetailDatabaseMap.find(fileId);
    if (communicationDetailDatabase != communicationDetailDatabaseMap.end()) {
        communicationDetailPool = std::move(communicationDetailDatabase->second);
        communicationDetailDatabaseMap.erase(communicationDetailDatabase);
    }
    communicationDetailSourceModeMap.erase(fileId);
    auto memory = memoryDatabaseMap.find(fileId);
    if (memory != memoryDatabaseMap.end()) {
        memoryDatabaseMap.erase(memory);
    }
    auto summary = summaryDatabaseMap.find(fileId);
    if (summary != summaryDatabaseMap.end()) {
        summaryDatabaseMap.erase(summary);
    }
    Dic::Module::MemSnapshot::MemSnapshotStateCache::ClearData(fileId);
    // 清理对应的缓存
    if (!rankId.empty()) {
        SearchSliceCacheManager::Instance().clear(rankId);
        auto sources = rankId2SourceFileIdsMap.find(rankId);
        if (sources != rankId2SourceFileIdsMap.end()) {
            sources->second.erase(normalizedFileId);
            if (sources->second.empty()) {
                rankId2SourceFileIdsMap.erase(sources);
                rankId2FileIdMap.erase(rankId);
                derivedSourceTypes.erase(rankId);
            } else if (rankId2FileIdMap[rankId] == fileId || rankId2FileIdMap[rankId] == normalizedFileId) {
                rankId2FileIdMap[rankId] = sources->second.begin()->second;
            }
        }
        rankIdToDeviceIdMap.erase(fileId + rankId);
        rankIdToDeviceIdMap.erase(normalizedFileId + rankId);
        RankLaneMergeCoordinator::Instance().RemoveSource(rankId, fileId);
    }
    fileIdToRankIdMap.erase(fileId);
    fileIdToRankIdMap.erase(normalizedFileId);
    if (derivedTextFileIds.erase(fileId) != 0) {
        dataTypeMap.erase(fileId);
        fileTypeMap.erase(fileId);
        databasePathSet.erase(fileId);
        // Derived pools retain their shared mutex until the last alias/query has finished.
        dbMutexMap.erase(fileId);
    }
    lock.unlock();
    tracePool.reset();
    communicationDetailPool.reset();
}

bool DataBaseManager::HasRankId(DatabaseType type, const std::string &rankId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::string fileId = GetFileIdByRankId(rankId);
    bool result = false;
    switch (type) {
        case DatabaseType::TRACE:
            result = traceDatabaseMap.find(fileId) != traceDatabaseMap.end();
            break;
        case DatabaseType::SUMMARY:
            result = summaryDatabaseMap.find(fileId) != summaryDatabaseMap.end();
            break;
        case DatabaseType::MEMORY:
            result = memoryDatabaseMap.find(fileId) != memoryDatabaseMap.end();
            break;
        default:
            break;
    }
    return result;
}

std::vector<DBConnectionPool<VirtualTraceDatabase> *> DataBaseManager::GetAllTraceDatabase()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<DBConnectionPool<VirtualTraceDatabase> *> traceDatabases;
    for (auto &traceDatabase : traceDatabaseMap) {
        traceDatabases.emplace_back(traceDatabase.second.get());
    }
    return traceDatabases;
}

std::vector<Memory::VirtualMemoryDataBase *> DataBaseManager::GetAllMemoryDatabase()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<Memory::VirtualMemoryDataBase *> databases;
    for (auto &databaseMap : memoryDatabaseMap) {
        databases.emplace_back(databaseMap.second.get());
    }
    return databases;
}

std::vector<Summary::VirtualSummaryDataBase *> DataBaseManager::GetAllSummaryDatabase()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<Summary::VirtualSummaryDataBase *> databases;
    for (auto &databaseMap : summaryDatabaseMap) {
        databases.emplace_back(databaseMap.second.get());
    }
    return databases;
}


std::shared_ptr<Platform::VirtualPlatformDataBase> DataBaseManager::CreatePlatformDataBase(const std::string &rankId,
                                        const std::string &dbPath)
{
    std::unique_lock lock(mutex);
    std::string fileId = dbPath;
    databasePathSet.emplace(dbPath);
    // Platform 可以是同一 Insight 主库上的逻辑数据源，只新增正向别名，避免覆盖 Trace 的 fileId -> rankId 映射。
    auto rankMapping = rankId2FileIdMap.find(rankId);
    if (rankMapping == rankId2FileIdMap.end() ||
        RankLaneMergeCoordinator::NormalizeSourceFileId(fileId) <
            RankLaneMergeCoordinator::NormalizeSourceFileId(rankMapping->second)) {
        rankId2FileIdMap[rankId] = fileId;
    }
    if (fileIdToRankIdMap.count(fileId) == 0) {
        fileIdToRankIdMap[fileId] = rankId;
    }

    if (platformDatabaseMap.count(fileId) == 0) {
        std::recursive_mutex &dbMutex = GetDbMutex(fileId);

        platformDatabaseMap.emplace(
            fileId,
            std::make_unique<FullDb::DbPlatformDataBase>(dbMutex)
        );
    }

    ServerLog::Info("[Platform] Database created for rankId: ", rankId, fileId);
    return platformDatabaseMap[fileId];
}

std::shared_ptr<Platform::VirtualPlatformDataBase> DataBaseManager::GetPlatformDatabaseByRankId(const std::string &rankId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::string fileId = GetFileIdByRankId(rankId);
    auto it = platformDatabaseMap.find(fileId);
    if (it == platformDatabaseMap.end() && dbFilePathMap.count(fileId) != 0) {
        it = platformDatabaseMap.find(dbFilePathMap[fileId]);
    }
    if (it == platformDatabaseMap.end()) {
        ServerLog::Error("Can't find platform database. FileId:", fileId);
        return nullptr;
    }
    return it->second;
}

std::vector<Platform::VirtualPlatformDataBase *> DataBaseManager::GetAllPlatformDatabase()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<Platform::VirtualPlatformDataBase *> databases;
    for (auto &databaseMap : platformDatabaseMap) {
        databases.emplace_back(databaseMap.second.get());
    }
    return databases;
}

void DataBaseManager::Clear()
{
    NsysImportService::Instance().Reset();
    FullDb::MsprofFtraceImportService::Instance().Reset(true);
    std::vector<std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>>> communicationDetailPools;
    std::vector<std::shared_ptr<FullDb::MemSnapshotDatabase>> memSnapshotDatabases;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    traceDatabaseMap.clear();
    derivedTextFileIds.clear();
    memoryDatabaseMap.clear();
    summaryDatabaseMap.clear();
    platformDatabaseMap.clear();
    clusterDatabaseMap.clear();
    for (auto &item : communicationDetailDatabaseMap) {
        communicationDetailPools.emplace_back(std::move(item.second));
    }
    communicationDetailDatabaseMap.clear();
    communicationDetailSourceModeMap.clear();
    clusterProject2DbPathMap.clear();
    dbMutexMap.clear();
    dbFilePathMap.clear();
    host2DbPath.clear();
    databasePathSet.clear();
    memScopeDatabaseMap.clear();
    for (auto &item : memSnapshotDatabaseMap) {
        memSnapshotDatabases.emplace_back(std::move(item.second));
    }
    memSnapshotDatabaseMap.clear();
    rankId2FileIdMap.clear();
    derivedSourceTypes.clear();
    rankId2SourceFileIdsMap.clear();
    fileIdToRankIdMap.clear();
    dataTypeMap.clear();
    fileTypeMap.clear();
    rankIdToDeviceIdMap.clear();
    // 清理所有缓存
    SearchSliceCacheManager::Instance().clearAll();
    lock.unlock();
    communicationDetailPools.clear();
    memSnapshotDatabases.clear();
}

void DataBaseManager::Clear(DatabaseType type)
{
    if (type == DatabaseType::TRACE) {
        NsysImportService::Instance().Reset();
        FullDb::MsprofFtraceImportService::Instance().Reset(true);
    }
    std::vector<std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>>> communicationDetailPools;
    std::vector<std::shared_ptr<FullDb::MemSnapshotDatabase>> memSnapshotDatabases;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    switch (type) {
        case DatabaseType::TRACE:
            traceDatabaseMap.clear();
            derivedTextFileIds.clear();
            rankId2FileIdMap.clear();
            derivedSourceTypes.clear();
            rankId2SourceFileIdsMap.clear();
            fileIdToRankIdMap.clear();
            for (auto &item : communicationDetailDatabaseMap) {
                communicationDetailPools.emplace_back(std::move(item.second));
            }
            communicationDetailDatabaseMap.clear();
            communicationDetailSourceModeMap.clear();
            break;
        case DatabaseType::SUMMARY:
            summaryDatabaseMap.clear();
            break;
        case DatabaseType::MEMORY:
            memoryDatabaseMap.clear();
            break;
        case DatabaseType::MEM_SCOPE:
            memScopeDatabaseMap.clear();
            break;
        case DatabaseType::MEM_SNAPSHOT:
            for (auto &item : memSnapshotDatabaseMap) {
                memSnapshotDatabases.emplace_back(std::move(item.second));
                dbMutexMap.erase(item.first);
            }
            memSnapshotDatabaseMap.clear();
            break;
        case DatabaseType::PLATFORM:
            platformDatabaseMap.clear();
            break;
        default:
            break;
    }
    lock.unlock();
    communicationDetailPools.clear();
    // 仍被请求持有的数据库由最后一个 shared_ptr 负责关闭，避免查询过程中关闭连接。
    memSnapshotDatabases.clear();
}

void DataBaseManager::EraseClusterDb(const std::string &uniqueKey)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (clusterDatabaseMap.count(uniqueKey) != 0) {
        clusterDatabaseMap.erase(clusterDatabaseMap.find(uniqueKey));
        // erase clusterProject2DbPathMap on value of uniqueKey
        auto it = std::find_if(clusterProject2DbPathMap.begin(), clusterProject2DbPathMap.end(),
            [&uniqueKey](const auto &pair) {
            return pair.second == uniqueKey;
            });
        if (it != clusterProject2DbPathMap.end()) {
            clusterProject2DbPathMap.erase(it);
        }
    }
}

void DataBaseManager::ClearClusterDb()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    clusterDatabaseMap.clear();
    clusterProject2DbPathMap.clear();
}

/**
 * 使用连接池时，需传入db文件路径, 此处设置project->db路径映射，是为了兼容旧有GetClusterDatabase通过project路径调用数据库连接的逻辑
 * @param projectPath 导入项目文件路径
 * @param dbPath 集群db文件路径，用作唯一键
 */
void DataBaseManager::SetClusterProjectDbPathMapping(const std::string &projectPath, const std::string &dbPath)
{
    clusterProject2DbPathMap[projectPath] = dbPath;
}

/**
 * 创建集群db连接池（如果连接池已存在, 则清除重新创建）
 * @param projectPath 导入项目文件路径
 * @param dbPath 集群db文件路径，用作唯一键
 * @param type 数据类型，DB or TEXT
 * @return
 */
void DataBaseManager::CreateClusterConnectionPool(const std::string &projectPath, const std::string &dbPath,
                                                  DataType type)
{
    const static unsigned int CPU_CORE_COUNT = SystemUtil::GetCpuCoreCount();
    std::unique_lock<std::recursive_mutex> lock(mutex);
    // 如果连接池已存在, 则清除重新创建
    if (clusterDatabaseMap.count(dbPath) != 0) {
        EraseClusterDb(dbPath);
    }
    SetClusterProjectDbPathMapping(projectPath, dbPath);
    auto dbMutex = GetDbMutexHandle(dbPath);
    std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>> conn;
    switch (type) {
        case DataType::DB:
            conn = std::make_shared<DBConnectionPool<VirtualClusterDatabase>>(dbPath,
                [dbMutex]() { return new FullDb::DbClusterDataBase(*dbMutex); });
            break;
        case DataType::TEXT:
        default:
            conn = std::make_shared<DBConnectionPool<VirtualClusterDatabase>>(dbPath,
                [dbMutex]() { return new TextClusterDatabase(*dbMutex); }
            );
            break;
    }
    conn->SetMaxActiveCount(CPU_CORE_COUNT);
    clusterDatabaseMap.emplace(dbPath, std::move(conn));
}

/**
 * 根据唯一键获取集群db（会返回空指针，如不存在会返回空指针，外层需做好空指针校验）
 *
 * @param projectPath 导入项目文件路径
 * @return
 */
std::shared_ptr<VirtualClusterDatabase> DataBaseManager::GetClusterDatabase(const std::string &projectPath)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::string uniqueKey = clusterProject2DbPathMap[projectPath];
    auto it = clusterDatabaseMap.find(uniqueKey);
    if (it == clusterDatabaseMap.end()) {
        return nullptr;
    }
    auto ptr = it->second->GetConnection();
    return ptr;
}

bool DataBaseManager::HasClusterDatabase(const std::string &projectPath)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const auto pathIt = clusterProject2DbPathMap.find(projectPath);
    if (pathIt == clusterProject2DbPathMap.end()) {
        return false;
    }
    return clusterDatabaseMap.count(pathIt->second) != 0;
}

bool DataBaseManager::CreateCommunicationDetailConnectionPool(const std::string &fileId, const std::string &dbPath,
    CommunicationDetailSourceMode sourceMode, bool requireTraceDatabase)
{
    const static unsigned int CPU_CORE_COUNT = SystemUtil::GetCpuCoreCount();
    std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>> oldPool;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (requireTraceDatabase && traceDatabaseMap.count(fileId) == 0) {
        return false;
    }
    const auto databaseIt = communicationDetailDatabaseMap.find(fileId);
    const auto sourceModeIt = communicationDetailSourceModeMap.find(fileId);
    if (databaseIt != communicationDetailDatabaseMap.end() &&
        sourceModeIt != communicationDetailSourceModeMap.end() && sourceModeIt->second == sourceMode &&
        databaseIt->second->GetDbPath() == dbPath) {
        return true;
    }
    if (databaseIt != communicationDetailDatabaseMap.end()) {
        oldPool = std::move(databaseIt->second);
        communicationDetailDatabaseMap.erase(databaseIt);
    }
    communicationDetailSourceModeMap.erase(fileId);
    const auto dbMutex = GetDbMutexHandle(dbPath);
    auto conn = std::make_shared<DBConnectionPool<VirtualClusterDatabase>>(dbPath,
        [dbMutex]() { return new FullDb::DbClusterDataBase(*dbMutex); });
    conn->SetMaxActiveCount(CPU_CORE_COUNT);
    communicationDetailDatabaseMap.emplace(fileId, std::move(conn));
    communicationDetailSourceModeMap[fileId] = sourceMode;
    lock.unlock();
    oldPool.reset();
    return true;
}

std::optional<CommunicationDetailDatabaseHandle> DataBaseManager::GetCommunicationDetailDatabaseHandleByFileId(
    const std::string &fileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    const auto databaseIt = communicationDetailDatabaseMap.find(fileId);
    const auto sourceModeIt = communicationDetailSourceModeMap.find(fileId);
    if (databaseIt == communicationDetailDatabaseMap.end() ||
        sourceModeIt == communicationDetailSourceModeMap.end()) {
        return std::nullopt;
    }
    return CommunicationDetailDatabaseHandle{databaseIt->second, sourceModeIt->second};
}

std::vector<std::shared_ptr<VirtualClusterDatabase>> DataBaseManager::GetAllClusterDatabase()
{
    std::vector<std::shared_ptr<VirtualClusterDatabase>> res;
    for (auto& [key, value]: clusterDatabaseMap) {
        (void)(key);
        res.push_back(value->GetConnection());
    }
    return res;
}

std::vector<std::string> DataBaseManager::GetAllRankId()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<std::string> traceFileId;
    for (auto &traceDatabase : traceDatabaseMap) {
        traceFileId.emplace_back(fileIdToRankIdMap[traceDatabase.first]);
    }
    return traceFileId;
}

std::string DataBaseManager::GetDbPathByRankId(const std::string &rankId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::string fileId = GetFileIdByRankId(rankId);
    auto it = traceDatabaseMap.find(fileId);
    if (it == traceDatabaseMap.end()) {
        ServerLog::Error("Can't find db path for rank: %", rankId);
        return "";
    }
    return it->second->GetDbPath();
}

std::shared_ptr<VirtualTraceDatabase> DataBaseManager::GetTraceDatabaseWithOutHost(const std::string &rankId)
{
    std::vector<std::string> ids;
    for (const auto &hostInfo : host2DbPath) {
        ids.push_back(StringUtil::ReplaceFirst(hostInfo.first, "Host", rankId));
    }
    std::shared_ptr<VirtualTraceDatabase> database;
    for (const auto &id : ids) {
        database = GetTraceDatabaseByRankId(id);
        if (database != nullptr) {
            break;
        }
    }
    return database;
}

std::recursive_mutex &DataBaseManager::GetDbMutex(const std::string &fileId)
{
    return *GetDbMutexHandle(fileId);
}

std::shared_ptr<std::recursive_mutex> DataBaseManager::GetDbMutexHandle(const std::string &fileId)
{
    auto &dbMutex = dbMutexMap[fileId];
    if (dbMutex == nullptr) {
        dbMutex = std::make_shared<std::recursive_mutex>();
    }
    return dbMutex;
}

DataType DataBaseManager::GetDataType(const std::string &fileId)
{
    if (fileId.empty()) {
        Server::ServerLog::Error("Failed to get data type: fileId is empty.");
    }
    if (dataTypeMap.find(fileId) == dataTypeMap.end()) {
        return DataType::TEXT;
    }
    return dataTypeMap[fileId];
}
void DataBaseManager::SetDataType(DataType type, const std::string &fileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    dataTypeMap[fileId] = type;
}

FileType DataBaseManager::GetFileType(const std::string &fileId)
{
    if (fileTypeMap.find(fileId) == fileTypeMap.end()) {
        return FileType::PYTORCH;
    }
    return fileTypeMap[fileId];
}

FileType DataBaseManager::GetFileTypeByRankId(const std::string &rankId)
{
    auto fileId = GetFileIdByRankId(rankId);
    return GetFileType(fileId);
}
void DataBaseManager::SetFileType(FileType type, const std::string &fileId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    fileTypeMap[fileId] = type;
}

void DataBaseManager::SetDbPathMapping(const std::string &rankId, const std::string &dbPath,
                                       const std::string &hostId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    rankId2FileIdMap[rankId] = dbPath;
    dbFilePathMap[rankId] = dbPath;
    host2DbPath[hostId].push_back(dbPath);
}

bool DataBaseManager::ResetBaseline(bool force)
{
    std::shared_ptr<DBConnectionPool<VirtualTraceDatabase>> tracePool;
    std::string releasedBaseline;
    std::shared_ptr<DBConnectionPool<VirtualClusterDatabase>> communicationDetailPool;
    std::unique_lock<std::recursive_mutex> lock(mutex);
    for (const auto &item : memoryBaselineDatabaseMap) {
        if (item.second != nullptr) {
            item.second->CloseDb();
        }
    }
    memoryBaselineDatabaseMap.clear();
    for (auto &item : summaryBaselineDatabaseMap) {
        if (item.second != nullptr) {
            item.second->CloseDb();
        }
    }
    summaryBaselineDatabaseMap.clear();
    auto baselineRankId = BaselineManager::Instance().GetBaselineId();
    if (force) {
        auto baseFileId = GetFileIdByRankId(baselineRankId);
        releasedBaseline = baseFileId;
        auto trace = traceDatabaseMap.find(baseFileId);
        if (trace != traceDatabaseMap.end()) {
            tracePool = std::move(trace->second);
            traceDatabaseMap.erase(trace);
        }
        auto communicationDetailDatabase = communicationDetailDatabaseMap.find(baseFileId);
        if (communicationDetailDatabase != communicationDetailDatabaseMap.end()) {
            communicationDetailPool = std::move(communicationDetailDatabase->second);
            communicationDetailDatabaseMap.erase(communicationDetailDatabase);
        }
        communicationDetailSourceModeMap.erase(baseFileId);
        rankId2FileIdMap.erase(baselineRankId);
        fileIdToRankIdMap.erase(baseFileId);
        databasePathSet.erase(baseFileId);
    }
    lock.unlock();
    tracePool.reset();
    if (!releasedBaseline.empty()) {
        FullDb::MsprofFtraceImportService::Instance().OnDatabaseReleased(releasedBaseline);
    }
    communicationDetailPool.reset();
    return true;
}

bool DataBaseManager::IsContainDatabasePath(const std::string &databasePath)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    return (databasePathSet.count(databasePath) > 0);
}

std::shared_ptr<FullDb::MemScopeDatabase> DataBaseManager::GetMemScopeDatabase(const std::string &fileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (fileId.empty() && !memScopeDatabaseMap.empty()) {
        return memScopeDatabaseMap.begin()->second;
    }
    // 未找到时默认创建新db
    if (memScopeDatabaseMap.find(fileId) == memScopeDatabaseMap.end()) {
        std::recursive_mutex &dbMutex = GetDbMutex(fileId);
        memScopeDatabaseMap.emplace(fileId, std::make_unique<FullDb::MemScopeDatabase>(dbMutex));
    }
    return memScopeDatabaseMap[fileId];
}

std::shared_ptr<FullDb::MemSnapshotDatabase> DataBaseManager::GetMemSnapshotDatabase(const std::string& fileId)
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (fileId.empty() && !memSnapshotDatabaseMap.empty()) {
        return memSnapshotDatabaseMap.begin()->second;
    }
    // 未找到时默认创建新实例
    if (memSnapshotDatabaseMap.find(fileId) == memSnapshotDatabaseMap.end()) {
        auto dbMutex = GetDbMutexHandle(fileId);
        memSnapshotDatabaseMap.emplace(fileId, std::make_unique<FullDb::MemSnapshotDatabase>(std::move(dbMutex)));
    }
    return memSnapshotDatabaseMap[fileId];
}

std::vector<FullDb::MemScopeDatabase*> DataBaseManager::GetAllMemScopeDatabase()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    std::vector<FullDb::MemScopeDatabase*> memScopeDatabases;
    memScopeDatabases.reserve(memScopeDatabaseMap.size());
    for (auto& database : memScopeDatabaseMap) { memScopeDatabases.emplace_back(database.second.get()); }
    return memScopeDatabases;
}

std::string DataBaseManager::GetAnyTraceDatabaseId()
{
    std::unique_lock<std::recursive_mutex> lock(mutex);
    if (traceDatabaseMap.empty()) {
        return "";
    }
    return traceDatabaseMap.begin()->first;
}
void DataBaseManager::SetRankIdFileIdMapping(const std::string &rankId, const std::string &fileId)
{
    RegisterRankSource(rankId, fileId);
    rankId2FileIdMap[rankId] = fileId;
    fileIdToRankIdMap[fileId] = rankId;
}

void DataBaseManager::RegisterRankSource(const std::string &rankId, const std::string &fileId)
{
    if (rankId.empty() || fileId.empty()) {
        return;
    }
    std::lock_guard<std::recursive_mutex> lock(mutex);
    const auto normalizedFileId = RankLaneMergeCoordinator::NormalizeSourceFileId(fileId);
    rankId2SourceFileIdsMap[rankId].try_emplace(normalizedFileId, fileId);
    fileIdToRankIdMap[fileId] = rankId;
    fileIdToRankIdMap[normalizedFileId] = rankId;
}

void DataBaseManager::SetRepresentativeSource(const std::string &rankId, const std::string &fileId)
{
    if (rankId.empty() || fileId.empty()) {
        return;
    }
    std::lock_guard<std::recursive_mutex> lock(mutex);
    if (FullDb::IsEmbeddedPlatformRankId(rankId)) {
        rankId2FileIdMap[rankId] = fileId;
        return;
    }
    RegisterRankSource(rankId, fileId);
    rankId2FileIdMap[rankId] = fileId;
}

std::vector<std::string> DataBaseManager::GetSourceFileIdsByRankId(const std::string &rankId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    std::vector<std::string> result;
    auto sources = rankId2SourceFileIdsMap.find(rankId);
    if (sources == rankId2SourceFileIdsMap.end()) {
        return result;
    }
    for (const auto &[normalizedFileId, originalFileId] : sources->second) {
        (void)normalizedFileId;
        result.emplace_back(originalFileId);
    }
    return result;
}
std::string DataBaseManager::GetFileIdByRankId(const std::string &rankId) const
{
    if (rankId2FileIdMap.find(rankId) == rankId2FileIdMap.end()) {
        return "";
    }
    return rankId2FileIdMap.at(rankId);
}
void DataBaseManager::UpdateRankIdToDeviceId(const std::string &fileId,
                                             const std::string &rankId,
                                             const std::string &deviceId)
{
    if (fileId.empty() || rankId.empty()) {
        return;
    }
    std::string deviceIdTmp = deviceId;
    if (deviceId.empty()) {
        if (auto pos = rankId.find("Baseline_"); pos != std::string::npos) {
            deviceIdTmp = rankId.substr(pos + strlen("Baseline_"));
        }
    }
    rankIdToDeviceIdMap[fileId + rankId] = deviceIdTmp;
}

std::string DataBaseManager::GetDeviceIdFromRankId(const std::string &rankId, bool logIfMissing)
{
    std::string fileId = GetFileIdByRankId(rankId);
    if (logIfMissing) {
        return GetDeviceIdByFileIdAndRankId(fileId, rankId);
    }
    return FindDeviceIdByFileIdAndRankId(fileId, rankId);
}

std::string DataBaseManager::GetDeviceIdByFileIdAndRankId(
    const std::string &fileId, const std::string &rankId)
{
    const std::string deviceId = FindDeviceIdByFileIdAndRankId(fileId, rankId);
    if (deviceId.empty()) {
        ServerLog::Warn("Don't find deviceId in rankIdToDeviceIdMap");
    }
    return deviceId;
}

std::string DataBaseManager::FindDeviceIdByFileIdAndRankId(
    const std::string &fileId, const std::string &rankId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    const auto device = rankIdToDeviceIdMap.find(fileId + rankId);
    return device == rankIdToDeviceIdMap.end() ? "" : device->second;
}

void DataBaseManager::RemoveRankIdToDeviceId(const std::string &fileId, const std::string &rankId)
{
    std::lock_guard<std::recursive_mutex> lock(mutex);
    rankIdToDeviceIdMap.erase(fileId + rankId);
}

std::shared_ptr<Summary::VirtualSummaryDataBase> DataBaseManager::GetSummaryDatabaseWithCluster(
    const std::string &cluster, const std::string &rankId)
{
    auto clusterId = FileUtil::GetFileName(cluster);
    auto rankIdWithHost = TrackInfoManager::Instance().GetRankInCluster(clusterId, rankId);
    return GetSummaryDatabaseByRankId(rankIdWithHost);
}

std::shared_ptr<VirtualTraceDatabase> DataBaseManager::GetTraceDatabaseInCluster(
    const std::string &clusterPath, const std::string &rankId)
{
    auto clusterId = FileUtil::GetFileName(clusterPath);
    auto rankIdWithHost = TrackInfoManager::Instance().GetRankInCluster(clusterId, rankId);
    return GetTraceDatabaseByRankId(rankIdWithHost);
}
DataType DataBaseManager::GetDataTypeByRank(const std::string &rankId)
{
    auto fileId = GetFileIdByRankId(rankId);
    return dataTypeMap[fileId];
}
} // end of namespace Timeline
} // end of namespace Module
} // end of namespace Dic
// clang-format on

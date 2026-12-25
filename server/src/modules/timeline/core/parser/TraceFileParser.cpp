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
#include "DataBaseManager.h"
#include "EventParser.h"
#include "ParserStatusManager.h"
#include "TraceTime.h"
#include "ClusterParseThreadPoolExecutor.h"
#include "EventNotifyThreadPoolExecutor.h"
#include "CacheManager.h"
#include "TrackInfoManager.h"
#include "BaselineManager.h"
#include "TraceFileParser.h"
#include "CommonDefs.h"
#include "OperatorDepthPersistenceService.h"
#include "ImportSourceFingerprint.h"
#include "ImportArtifactStore.h"
#include <algorithm>
#include <stdexcept>

#include "ParseUnitManager.h"

// clang-format off
namespace Dic {
namespace Module {
namespace Timeline {
using namespace Dic::Server;
namespace {
struct FinishRank {
    const std::string &rank;
    bool success = false;
    ~FinishRank() { ParserStatusManager::Instance().CompleteParse(rank, success); }
};
}

bool TraceFileParser::Parse(const std::vector<std::string> &filePathArr,
                            const std::string &rankId,
                            const std::string &selectedFolder,
                            const std::string &fileId)
{
    ServerLog::Info("start parse. file id:", fileId);
    ParserStatusManager::Instance().SetParserStatus(rankId, ParserStatus::INIT);
    auto preTask = [this, filePathArr, rankId = std::string(rankId), fileId = std::string(fileId)]()
    {
        PreParseTask(filePathArr, rankId, fileId);
    };
    threadPool_->AddTask(preTask, TraceIdManager::GetTraceId());
    return true;
}

void TraceFileParser::PreParseTask(const std::vector<std::string> &filePathArr,
                                   const std::string &rankId,
                                   const std::string &fileId)
{
    ParserStatusManager::Instance().WaitStartParse();
    if (!InitParser(filePathArr, rankId, fileId)) {
        auto msg = "Failed to initialize timeline database. Keep the existing database and see logs in " +
                   ServerLog::GetCurrentLogPath();
#if defined(__linux__) || defined(__APPLE__)
        msg += FILE_DESCRIPTOR_RUN_OUT_MESSAGE;
#endif
        ParseEndCallBack(rankId, fileId, false, msg);
        ParserStatusManager::Instance().CompleteParse(rankId, false);
    }
}

bool TraceFileParser::CheckInitParser(const std::string &fileId)
{
    if (!ParserStatusManager::Instance().SetRunningStatus(fileId)) {
        ServerLog::Info("Pre task skip this file.");
        return false;
    }
    return true;
}

bool TraceFileParser::InitParser(const std::vector<std::string> &filePathArr,
                                 const std::string &rankId,
                                 const std::string &fileId)
{
    if (!CheckInitParser(rankId)) {
        return false;
    }
    if (filePathArr.empty()) {
        return false;
    }
    auto db = DataBaseManager::Instance().GetTraceDatabaseByFileId(fileId);
    if (db == nullptr) {
        ServerLog::Error("Failed to get connection. rankId:", rankId, ", fileId:", fileId,
            ", file count:", filePathArr.size());
        return false;
    }
    auto database = std::dynamic_pointer_cast<TextTraceDatabase, VirtualTraceDatabase>(db);
    if (database == nullptr) {
        ServerLog::Error("Failed to open trace database. rankId:", rankId, ", fileId:", fileId);
        return false;
    }
    const auto name = FileUtil::GetFileName(filePathArr.front());
    const bool external = name == "profiler.db" || name == "ms_service_parsed.db" ||
        RegexUtil::RegexMatch(name, ftraceDbReg).has_value();
    std::string statusInfo = external ? "" : ComputeStatusInfoFromPathArr(filePathArr);
    const bool finished = !statusInfo.empty() && database->HasFinishedParseLastTime(statusInfo);
    if (external || (finished && !Global::BaselineManager::Instance().IsBaselineRankId(rankId))) {
        if (!database->CreateIndex(external)) {
            return false;
        }
        if (!PersistOperatorDepth(database, rankId)) {
            ServerLog::Error("Failed to persist operator depth for existing Text database. rankId:", rankId);
            ParseEndCallBack(rankId, fileId, false, "Failed to calculate and persist operator depth.");
            ParserStatusManager::Instance().CompleteParse(rankId, false);
            return true;
        }
        uint64_t min = UINT64_MAX;
        uint64_t max = 0;
        if (!database->QueryExtremumTimestamp(min, max)) {
            return false;
        }
        FinishRank finish{rankId};
        auto threadMap = database->QueryAllThreadMap();
        auto &status = ParserStatusManager::Instance();
        if (status.GetParserStatus(rankId) != ParserStatus::RUNNING) { return true; }
        TrackInfoManager::Instance().UpdateTrackIdMap(rankId, threadMap);
        Timeline::TraceTime::Instance().UpdateTime(min, 0);
        Timeline::TraceTime::Instance().UpdateCardTimeDuration(rankId, min, max);
        finish.success = true;
        ParseEndCallBack(rankId, fileId, true, "");
        if (status.GetParserStatus(rankId) != ParserStatus::RUNNING) { return true; }
        NotifyParseCompletionUnits(database, rankId, fileId);
        // FIX: 修复单 JSON 单 DeviceId 文件导入时，无法从文件路径知道 rankId deviceId 映射的问题，再次更新 rankIdToDeviceIdMap
        if (DataBaseManager::Instance().GetDeviceIdFromRankId(rankId).empty()) {
            UpdateRankIdDeviceIdMapByProcessData(database, rankId);
        }
        return true;
    }
    if (statusInfo.empty() || !database->DropTable() || !database->CreateTable()) {
        ServerLog::Error("Failed to init trace database. rankId:", rankId, ", fileId:", fileId);
        return false;
    }
    auto pipeline = std::make_shared<NativeTextImportPipeline>(database, rankId, [rankId]() {
        return ParserStatusManager::Instance().GetParserStatus(rankId) != ParserStatus::RUNNING;
    });
    // 由任务持有流水线，重置时即使收尾任务被移出队列，也能在连接池停止前归还连接。
    InitFileProcess(filePathArr, rankId, {std::move(pipeline), std::move(statusInfo)});
    return true;
}

std::string TraceFileParser::ComputeStatusInfoFromPathArr(const std::vector<std::string> &filePathArr)
{
    return ComputeImportSourceFingerprint(filePathArr);
}

void TraceFileParser::InitFileProcess(const std::vector<std::string> &filePathArr, const std::string &rankId,
                                      ImportBuild build)
{
    auto start = std::chrono::high_resolution_clock::now();
    std::shared_ptr<std::vector<std::future<void>>> futures = std::make_shared<std::vector<std::future<void>>>();
    auto orderedPaths = filePathArr;
    std::sort(orderedPaths.begin(), orderedPaths.end());
    std::vector<std::vector<std::pair<int64_t, int64_t>>> partitions;
    uint64_t totalSize = 0;
    for (const auto &filePath : orderedPaths) {
        auto splitFile = SplitFile(filePath);
        if (splitFile.empty()) {
            ParseEndCallBack(rankId, "", false, "Failed to split file: " + filePath);
            ParserStatusManager::Instance().CompleteParse(rankId, false);
            return;
        }
        totalSize += FileUtil::GetFileSize(filePath.c_str());
        partitions.emplace_back(std::move(splitFile));
    }
    const auto progress = std::make_shared<FileProgress>(0, totalSize);
    size_t fragmentCount = 0;
    for (const auto &partition : partitions) { fragmentCount += partition.size(); }
    if (!build.pipeline->ConfigureFragments(fragmentCount)) {
        ParseEndCallBack(rankId, "", false, "Failed to initialize native timeline writer.");
        ParserStatusManager::Instance().CompleteParse(rankId, false);
        return;
    }
    size_t fragment = 0;
    for (size_t source = 0; source < orderedPaths.size(); ++source) {
        const auto &filePath = orderedPaths[source];
        ServerLog::Info("Start parse. rank id:", rankId, ". path:", filePath);
        for (const auto &pos : partitions[source]) {
            auto task = [this, filePath, rankId, pos, fragment, pipeline = build.pipeline, progress]()
            {
                ParseTask(filePath, rankId, pos, fragment, pipeline, *progress);
            };
            auto future = threadPool_->AddTask(std::move(task), TraceIdManager::GetTraceId());
            futures->emplace_back(std::move(future));
            ++fragment;
        }
    }
    auto endTask = [this, rankId, filePathArr, futures, start, build = std::move(build)]()
    {
        EndParseTask(rankId, filePathArr, futures, start, build);
    };
    threadPool_->AddTask(endTask, TraceIdManager::GetTraceId());
}

void TraceFileParser::ParseTask(const std::string &filePath, const std::string &rankId,
    std::pair<int64_t, int64_t> pos, size_t fragment, const std::shared_ptr<NativeTextImportPipeline> &pipeline,
    FileProgress &progress)
{
    struct FragmentCompletion {
        NativeTextImportPipeline &pipeline;
        size_t fragment;
        bool success = false;
        ~FragmentCompletion() { pipeline.EndFragment(fragment, success); }
    } completion{*pipeline, fragment};
    if (ParserStatusManager::Instance().GetParserStatus(rankId) != ParserStatus::RUNNING) {
        ServerLog::Info("Parse task skip this file. ID:", rankId);
        return;
    }
    if (!pipeline->WaitForDecoderWindow(fragment)) {
        return;
    }
    EventParser eventParser(filePath, rankId, nullptr);
    bool rejected = false;
    eventParser.SetNativeImportSink([&](NativeImportBatch &&batch) {
        rejected = !pipeline->Submit(fragment, std::move(batch));
        return !rejected;
    });
    if (!eventParser.Parse(pos.first, pos.second)) {
        // A stopped writer rejects other fragments too. Keep the originating decoder's error.
        if (rejected) { return; }
        throw std::runtime_error(eventParser.GetError());
    }
    completion.success = true;
    if (pos.second <= pos.first) { return; }
    decltype(parseProgressCallback) notify;
    uint64_t parsedSize;
    int percentage;
    {
        std::lock_guard<std::mutex> lock(callbackMutex);
        progress.AddToParsedSize(static_cast<uint64_t>(pos.second - pos.first));
        parsedSize = progress.GetParsedSize();
        percentage = progress.GetProgressPercentage();
        notify = parseProgressCallback;
    }
    if (notify) {
        notify(rankId, parsedSize, progress.GetTotalSize(), percentage);
    }
}

void TraceFileParser::EndParseTask(const std::string &rankId, const std::vector<std::string> &filePathArr,
                                   std::shared_ptr<std::vector<std::future<void>>> futures,
                                   std::chrono::time_point<std::chrono::high_resolution_clock> start,
                                   const ImportBuild &build)
{
    ServerLog::Info("Wait parse completed. ID:", rankId);
    std::string failure;
    for (auto &future : *futures) {
        try {
            future.get();
        } catch (const std::exception &error) {
            if (failure.empty()) { failure = error.what(); }
        } catch (...) {
            if (failure.empty()) { failure = "Unknown failure while parsing timeline fragment."; }
        }
    }
    auto &status = ParserStatusManager::Instance();
    const auto running = [&]() { return status.GetParserStatus(rankId) == ParserStatus::RUNNING; };
    if (!running() || !failure.empty()) {
        build.pipeline->Abort();
    }
    // Finish joins the writer before a cancelled rank can be released by remote/delete.
    const bool committed = build.pipeline->Finish([&]() {
        return running() && !build.fingerprint.empty() && build.fingerprint == ComputeStatusInfoFromPathArr(filePathArr);
    }, build.fingerprint);
    FinishRank finish{rankId};
    if (!running()) { return; }
    if (!committed || !failure.empty()) {
        ParseEndCallBack(rankId, "", false,
            failure.empty() ? "Failed to build timeline artifact or input changed during import." : failure);
        return;
    }
    ServerLog::Info("Native import completed. ID:", rankId, " cost(ms): ",
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::high_resolution_clock::now() - start).count());
    const auto &statistics = build.pipeline->GetStatistics();
    ServerLog::Info("Native JSON facts committed. slices:", statistics.slices,
        ", changedDepths:", statistics.changedDepths, ", numericRuns:", statistics.numericRuns,
        ", firstInsertCompletedFragments:", statistics.firstInsertCompletedFragments,
        ", fragments:", statistics.fragments, ", peakQueuedBytes:", statistics.peakQueuedBytes,
        ", groupedCompatibilityPath:", statistics.groupedCompatibilityPath);
    ServerLog::Info("Native JSON construction wall timings (overlapping, not T_usable). rankId:", rankId,
        ", factStreamWallMs:", statistics.factStreamWallMs, ", writerWorkMs:", statistics.writerWorkMs,
        ", depthPrepareMs:", statistics.depthPrepareMs, ", depthApplyMs:", statistics.depthApplyMs,
        ", finalizeMs:", statistics.finalizeMs, ", FULLCommitMs:", statistics.fullCommitMs,
        ", nativeWriterWallMs:", statistics.nativeWriterWallMs,
        ", firstBatchInsertCompleteMs:", statistics.firstBatchInsertCompleteMs);
    auto database = std::dynamic_pointer_cast<TextTraceDatabase>(
        DataBaseManager::Instance().GetTraceDatabaseByRankId(rankId));
    if (!database) {
        ParseEndCallBack(rankId, "", false, "Failed to get timeline database.");
        return;
    }
    // 索引和空行清理完成后再发布。
    if (!PostParse(database, rankId)) {
        ParseEndCallBack(rankId, database->GetDbPath(), false, "Failed to post-process timeline data.");
        return;
    }
    if (!running()) { return; }
    if (!PersistOperatorDepth(database, rankId)) {
        ServerLog::Error("Failed to persist operator depth after Text parse. rankId:", rankId);
        ParseEndCallBack(
            rankId, database->GetDbPath(), false, "Failed to calculate and persist operator depth.");
        return;
    }
    std::string statusInfo = ComputeStatusInfoFromPathArr(filePathArr);
    if (!running() || statusInfo.empty() ||
        (!build.fingerprint.empty() && statusInfo != build.fingerprint) ||
        !database->UpdateParseStatus(statusInfo)) {
        ParseEndCallBack(rankId, database->GetDbPath(), false, "Failed to publish timeline artifact.");
        return;
    }
    std::string fileId = DataBaseManager::Instance().GetFileIdByRankId(rankId);
    ServerLog::Info("Update depth completed. ID:", rankId);
    if (!running()) { return; }
    NotifyParseCompletionUnits(database, rankId, fileId);
    if (!running()) { return; }
    finish.success = true;
    ParseEndCallBack(rankId, database->GetDbPath(), true, "");
}

void TraceFileParser::UpdateRankIdDeviceIdMapByProcessData(std::shared_ptr<TextTraceDatabase> db,
                                                           const std::string &rankId)
{
    // FIX: 修复单 JSON 文件导入 deviceId 使用的 rankId(即文件名)，在查询时转成 int 由于非数字所以默认为 0 的问题
    // 有的单 JSON 文件 process 上 label 写的是 `NPU {number}`。这个情况下 deviceId 应该是 number。
    // 因此需要更新 DataBaseManager 中的 rankIdToDeviceIdMap [key: fileId + rankId , value: deviceId] 映射表
    // 1. 获取 process 列表
    const std::vector<Process> processes = db->QueryAllProcess();
    if (processes.empty()) {
        Server::ServerLog::Warn("No found processes");
        return;
    }
    // 2. 获取 label 中的 number 的集合
    std::unordered_set<std::string> uniqueNumbers;
    for (const auto& process : processes) {
        const std::string& label = process.label;
        if (StringUtil::StartWith(label, "NPU ")) {
            if (std::all_of(label.begin() + 4, label.end(), ::isdigit)) {
                // 提取数字部分并转换为整数
                std::string number = label.substr(4);
                uniqueNumbers.insert(number);
            }
            continue;
        }
        if (label == "NPU" || label == "") { // 对于 "NPU" label或者缺少label字段的数据，默认设置为 0
            uniqueNumbers.insert("0");
        }
    }
    // 3. 只处理 number 集合为 1 的情况：更新 DataBaseManager 中的 rankIdToDeviceIdMap
    if (uniqueNumbers.size() == 1) {
        const std::string deviceId = *uniqueNumbers.begin();
        const std::string fileId = DataBaseManager::Instance().GetFileIdByRankId(rankId);
        DataBaseManager::Instance().UpdateRankIdToDeviceId(fileId, rankId, deviceId);
    }
}

bool TraceFileParser::PostParse(std::shared_ptr<TextTraceDatabase> db, const std::string &rankId)
{
    // FIX: 修复单 JSON 单 DeviceId 文件导入时，无法从文件路径知道 rankId deviceId 映射的问题，再次更新 rankIdToDeviceIdMap
    if (DataBaseManager::Instance().GetDeviceIdFromRankId(rankId).empty()) {
        UpdateRankIdDeviceIdMapByProcessData(db, rankId);
    }
    return true; // do nothing
}

bool TraceFileParser::PersistOperatorDepth(std::shared_ptr<TextTraceDatabase> db, const std::string &rankId)
{
    return db != nullptr && OperatorDepthPersistenceService::CalculateAndPersistTextDepth(*db, rankId);
}

void TraceFileParser::NotifyParseCompletionUnits(
    std::shared_ptr<TextTraceDatabase> db, const std::string &rankId, const std::string &fileId)
{
    const std::vector<std::string> taskStatusList = {CONNECTION_UNIT, WAIT_TIME_UNIT, OVERLAP_ANALYSIS_UNIT};
    for (const auto &item : taskStatusList) {
        db->UpdateValueIntoStatusInfoTable(item, FINISH_STATUS);
        ProjectParserBase::SendUnitFinishNotify(fileId, true, item);
    }
    ParseUnitManager::Instance().ExecuteUnitList({rankId}, FTRACE_STATUS_LIST);
}

void TraceFileParser::ParseEndCallBack(const std::string &rankId,
                                       const std::string &fileId,
                                       bool result,
                                       const std::string &message)
{
    auto oldStatus = ParserStatusManager::Instance().GetParserStatus(rankId);
    if (oldStatus != ParserStatus::TERMINATE) {
        InvokeEndCallback(rankId, fileId, result, message);
    }
}

int64_t TraceFileParser::GetTrackId(const std::string &fileId, const std::string &pid, const std::string &tid)
{
    std::unique_lock<std::mutex> lock(trackMutex);
    auto item = std::make_pair(pid, tid);
    if (trackIdMap[fileId].count(item) > 0) {
        return trackIdMap[fileId].at(item);
    }
    if (trackId == UINT64_MAX) {
        trackId = 0;
    }
    trackIdMap[fileId].emplace(item, ++trackId);
    return trackId;
}

void TraceFileParser::Reset()
{
    ServerLog::Info("Reset. wait task completed.");
    ParserStatusManager::Instance().SetAllTerminateStatus();
    threadPool_->Reset();
    ClusterParseThreadPoolExecutor::Instance().GetThreadPool()->Reset();
    EventNotifyThreadPoolExecutor::Instance().GetThreadPool()->Reset();
    ServerLog::Info("Task completed.");
    auto connList = DataBaseManager::Instance().GetAllTraceDatabase();
    for (auto &conn : connList) {
        conn->Stop();
    }
    DataBaseManager::Instance().ClearClusterDb();
    trackIdMap.clear();
    TrackInfoManager::Instance().Reset();
    trackId = 0;
    DataBaseManager::Instance().Clear();
    TraceTime::Instance().Reset();
    FileParser::Reset();
    ParserStatusManager::Instance().ClearAllParserStatus();
    CacheManager::Instance().ClearAll();
    ServerLog::Info("End Reset trace Parser");
}

void TraceFileParser::DeleteParseFiles(const std::vector<std::string> &rankIds)
{
    for (const auto &rankId : rankIds) {
        auto status = ParserStatusManager::Instance().SetTerminateStatus(rankId);
        auto kernelStatus = ParserStatusManager::Instance().SetTerminateStatus(KERNEL_PREFIX + rankId);
        auto memoryStatus = ParserStatusManager::Instance().SetTerminateStatus(MEMORY_PREFIX + rankId);
        ServerLog::Info("Before delete file. id:", rankId, ", status:", static_cast<int>(status),
            ", kernelStatus:", static_cast<int>(kernelStatus), ", memoryStatus:", static_cast<int>(memoryStatus));
    }
    ParserStatusManager::Instance().WaitAllFinished(rankIds);
    for (const auto &rankId : rankIds) {
        auto oldStatus = ParserStatusManager::Instance().GetParserStatus(rankId);
        ServerLog::Info("Clear cache. id:", rankId, ", status:", static_cast<int>(oldStatus));
        CacheManager::Instance().ClearCacheByRankId(rankId);
    }
}


} // end of namespace Timeline
} // end of namespace Module
} // end of namespace Dic
// clang-format on

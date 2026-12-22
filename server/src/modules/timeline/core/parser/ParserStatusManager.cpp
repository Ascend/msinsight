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
#include "ConstantDefs.h"
#include "ParserStatusManager.h"

namespace Dic {
namespace Module {
namespace Timeline {

ParserStatusManager &ParserStatusManager::Instance() {
    static ParserStatusManager instance;
    return instance;
}

void ParserStatusManager::SetParserStatus(const std::string &fileId, ParserStatus status) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap.erase(fileId);
    const auto it = statusMap.find(fileId);
    if (it != statusMap.end() && it->second.status->load() == status) {
        return;
    }
    auto next = std::make_shared<std::atomic<ParserStatus>>(status);
    // 新任务不能重新激活仍持有旧句柄的解码线程。
    if (it != statusMap.end()) {
        it->second.status->store(ParserStatus::UN_KNOW);
    }
    statusMap.insert_or_assign(fileId, RankState{std::move(next)});
}

void ParserStatusManager::ClearParserStatus(const std::string &fileId) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap.erase(fileId);
    auto it = statusMap.find(fileId);
    if (it != statusMap.end()) {
        it->second.status->store(ParserStatus::UN_KNOW);
        statusMap.erase(it);
    }
}

void ParserStatusManager::ClearAllParserStatus() {
    std::unique_lock lock(mutex);
    resetting = false;
    pendingRankAndFilePathMap.clear();
    for (auto &entry : statusMap) {
        entry.second.status->store(ParserStatus::UN_KNOW);
    }
    statusMap.clear();
    clusterStatusMap.clear();
}

ParserStatus ParserStatusManager::GetParserStatus(const std::string &fileId) {
    std::shared_lock lock(mutex);
    const auto it = statusMap.find(fileId);
    return it == statusMap.end() ? ParserStatus::UN_KNOW : it->second.status->load();
}

std::shared_ptr<const std::atomic<ParserStatus>> ParserStatusManager::GetStatusHandle(const std::string &fileId) {
    std::shared_lock lock(mutex);
    const auto it = statusMap.find(fileId);
    return it == statusMap.end() ? nullptr : it->second.status;
}

void ParserStatusManager::EraseClusterParserStatusByKeyWord(const std::string &keyWord) {
    std::unique_lock lock(mutex);
    for (auto it = clusterStatusMap.begin(); it != clusterStatusMap.end();) {
        if (it->first.find(keyWord) != std::string::npos) {
            // erase返回下一个迭代器，因此直接赋值给it
            it = clusterStatusMap.erase(it);
        } else {
            it++;
        }
    }
}

bool ParserStatusManager::IsClusterParserFinalState(const std::string &uniqueKey) {
    std::shared_lock lock(mutex);
    const auto it = clusterStatusMap.find(uniqueKey);
    return it == clusterStatusMap.end() || it->second == ParserStatus::FINISH ||
        it->second == ParserStatus::FINISH_ALL || it->second == ParserStatus::TERMINATE;
}

bool ParserStatusManager::SetRunningStatus(const std::string &fileId) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap.erase(fileId);
    const auto it = statusMap.find(fileId);
    if (it == statusMap.end() || it->second.status->load() != ParserStatus::INIT) {
        return false;
    }
    it->second.status->store(ParserStatus::RUNNING);
    return true;
}

bool ParserStatusManager::SetFinishStatus(const std::string &fileId) { return CompleteParse(fileId, true); }

bool ParserStatusManager::CompleteParse(const std::string &fileId, bool success) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap.erase(fileId);
    const auto it = statusMap.find(fileId);
    if (it == statusMap.end()) {
        return false;
    }
    auto &rank = it->second;
    const auto status = rank.status->load();
    if (rank.failed) {
        return false;
    }
    if (status != ParserStatus::RUNNING && status != ParserStatus::TERMINATE) {
        return false;
    }
    // A cancellation request becomes FINISH only after the worker acknowledges it.
    rank.failed = !success && status == ParserStatus::RUNNING;
    rank.status->store(rank.failed ? ParserStatus::TERMINATE : ParserStatus::FINISH);
    parseCv.notify_all();
    return true;
}

ParserStatus ParserStatusManager::SetTerminateStatus(const std::string &fileId) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap.erase(fileId);
    const auto it = statusMap.find(fileId);
    if (it == statusMap.end()) {
        return ParserStatus::UN_KNOW;
    }
    const auto oldStatus = it->second.status->load();
    if (oldStatus != ParserStatus::FINISH && oldStatus != ParserStatus::FINISH_ALL) {
        it->second.status->store(ParserStatus::TERMINATE);
    }
    return oldStatus;
}

void ParserStatusManager::SetAllTerminateStatus() {
    std::unique_lock lock(mutex);
    resetting = true;
    // 集群第二阶段可能被线程池移出队列，通知线程不能继续等待它置 FINISH。
    for (auto &[key, status] : clusterStatusMap) {
        if (status == ParserStatus::INIT || status == ParserStatus::RUNNING) {
            status = ParserStatus::TERMINATE;
        }
    }
    parseCv.notify_all();
    pendingRankAndFilePathMap.clear();
    for (auto &statu : statusMap) {
        const auto status = statu.second.status->load();
        if (status != ParserStatus::FINISH && status != ParserStatus::FINISH_ALL) {
            statu.second.status->store(ParserStatus::TERMINATE);
        }
    }
}

bool ParserStatusManager::WaitForReset(std::chrono::milliseconds timeout) {
    std::unique_lock lock(mutex);
    return parseCv.wait_for(lock, timeout, [this] { return resetting; });
}

bool ParserStatusManager::IsResetting() {
    std::shared_lock lock(mutex);
    return resetting;
}

bool ParserStatusManager::SetClusterParseStatus(const std::string &uniqueKey, ParserStatus parserStatus) {
    std::unique_lock lock(mutex);
    if (parserStatus == ParserStatus::INIT) {
        return clusterStatusMap.emplace(uniqueKey, parserStatus).second;
    }
    const auto it = clusterStatusMap.find(uniqueKey);
    if (it == clusterStatusMap.end()) {
        return false;
    }
    switch (parserStatus) {
    case ParserStatus::RUNNING:
        if (it->second != ParserStatus::INIT) {
            return false;
        }
        break;
    case ParserStatus::FINISH:
    case ParserStatus::FINISH_ALL:
    case ParserStatus::TERMINATE:
        if (it->second != ParserStatus::INIT && it->second != ParserStatus::RUNNING) {
            return false;
        }
        break;
    default:
        return false;
    }
    it->second = parserStatus;
    return true;
}

bool ParserStatusManager::IsAllFinished(std::string &notFinishTask) {
    std::shared_lock lock(mutex);
    for (const auto &item : pendingRankAndFilePathMap) {
        if (!std::empty(item.second.second)) {
            notFinishTask = item.second.second[0];
            return false;
        }
    }
    for (const auto &item : statusMap) {
        const auto status = item.second.status->load();
        if (status == ParserStatus::INIT || status == ParserStatus::RUNNING) {
            notFinishTask = item.first;
            return false;
        }
    }
    for (const auto &item : clusterStatusMap) {
        if (item.second == ParserStatus::INIT || item.second == ParserStatus::RUNNING) {
            notFinishTask = item.first;
            return false;
        }
    }
    return true;
}

bool ParserStatusManager::IsFinished(const std::string &fileId) {
    std::shared_lock lock(mutex);
    return IsFinishedLocked(fileId);
}

bool ParserStatusManager::IsFinishedLocked(const std::string &fileId, bool allowFailure) const {
    const auto it = statusMap.find(fileId);
    if (it == statusMap.end() || (allowFailure && it->second.failed)) {
        return true;
    }
    const auto status = it->second.status->load();
    return status == ParserStatus::FINISH || status == ParserStatus::FINISH_ALL;
}

bool ParserStatusManager::IsKernelAndMemoryFinished(const std::string &fileId) {
    std::shared_lock lock(mutex);
    return IsKernelAndMemoryFinishedLocked(fileId);
}

bool ParserStatusManager::IsKernelAndMemoryFinishedLocked(const std::string &fileId, bool allowFailure) const {
    return IsFinishedLocked(fileId, allowFailure) && IsFinishedLocked(KERNEL_PREFIX + fileId) &&
        IsFinishedLocked(MEMORY_PREFIX + fileId);
}

void ParserStatusManager::WaitAllFinished(const std::vector<std::string> &fileIds) {
    std::unique_lock lock(mutex);
    auto func = [this](const std::string &fileId) { return !IsKernelAndMemoryFinishedLocked(fileId, true); };
    while (std::any_of(fileIds.begin(), fileIds.end(), func)) {
        parseCv.wait_for(lock, std::chrono::seconds(2)); // 最长等待时间2秒
    }
}

void ParserStatusManager::SetPendingStatus(
    const std::string &fileId, const std::pair<ProjectTypeEnum, std::vector<std::string>> &filePathPair) {
    std::unique_lock lock(mutex);
    pendingRankAndFilePathMap[fileId] = filePathPair;
}

std::pair<ProjectTypeEnum, std::vector<std::string>> ParserStatusManager::QueryPendingFilePath(
    const std::string &fileId) {
    std::unique_lock lock(mutex);
    return pendingRankAndFilePathMap[fileId];
}
void ParserStatusManager::WaitStartParse() {
    std::unique_lock lock(importMutex);
    importResCv.wait(lock, [this] { return importRes.load(); });
}
bool ParserStatusManager::WaitStartParse(const std::function<bool()> &cancelled) {
    std::unique_lock lock(importMutex);
    while (!importRes.load() && !cancelled()) {
        importResCv.wait_for(lock, std::chrono::milliseconds(50));
    }
    return !cancelled();
}
void ParserStatusManager::NotifyStartParse() {
    std::lock_guard lock(importMutex);
    importResCv.notify_all();
    importRes.store(true);
}
void ParserStatusManager::ResetParse() {
    std::lock_guard lock(importMutex);
    importRes.store(false);
}
} // end of namespace Timeline
} // end of namespace Module
} // end of namespace Dic

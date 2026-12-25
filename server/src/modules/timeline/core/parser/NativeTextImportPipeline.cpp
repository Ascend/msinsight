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

#include "NativeTextImportPipeline.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <filesystem>
#include <limits>
#include <map>
#include <queue>
#include <set>
#include <stdexcept>
#include <tuple>
#include "ConstantDefs.h"
#include "FileUtil.h"
#include "ImportArtifactStore.h"
#include "TextModelIdSummary.h"
#include "ImportNumericSorter.h"
#include "ImportMemoryBudget.h"
#include "OperatorDepthCalculator.h"
#include "TextTraceDatabase.h"
#include "TrackInfoManager.h"
#if defined(_WIN32) && !defined(NOMINMAX)
#define NOMINMAX
#endif

namespace Dic::Module::Timeline {
namespace {
using Clock = std::chrono::steady_clock;
double ElapsedMs(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}
struct WorkTimer {
    double &value;
    Clock::time_point start = Clock::now();
    ~WorkTimer() { value += ElapsedMs(start); }
};
struct NumericSlice {
    uint64_t id = 0;
    uint64_t track = 0;
    int64_t timestamp = 0;
    int64_t end = 0;
    uint32_t kind = 0;
    uint32_t insertedDepth = 0;
};
// 预测只用于减少回填，哈希冲突、迟到分组和乱序事件在提交前精确校正。
struct LaneHint {
    uint64_t track = 0;
    int64_t lastStart = 0;
    std::array<int64_t, 16> ends{};

    uint32_t Predict(const Trace::Slice &slice) {
        const auto start = std::max<int64_t>(0, slice.ts);
        if (track != slice.trackId || start < lastStart) {
            track = slice.trackId;
            ends.fill(0);
        }
        lastStart = start;
        for (uint32_t depth = 0; depth < ends.size(); ++depth) {
            if (ends[depth] <= start) {
                ends[depth] = std::max(start, slice.end);
                return depth;
            }
        }
        return 0;
    }
};
struct NumericOrder {
    bool operator()(const NumericSlice &a, const NumericSlice &b) const {
        return std::tie(a.track, a.kind, a.timestamp, a.id) < std::tie(b.track, b.kind, b.timestamp, b.id);
    }
};
struct Correction {
    uint64_t id = 0;
    uint32_t depth = 0;
};
struct CorrectionOrder {
    bool operator()(const Correction &a, const Correction &b) const { return a.id < b.id; }
};
using NumericSorter = ImportNumericSorter<NumericSlice, NumericOrder>;
using CorrectionSorter = ImportNumericSorter<Correction, CorrectionOrder>;

bool CanTrackFlowCoverage(TextTraceDatabase &database) {
    // 已有行或触发器写入不在轨道映射内，此时仍需 SQL 清理。
    auto query =
        database.CreatPreparedStatement("SELECT NOT EXISTS(SELECT 1 FROM flow) "
                                        "AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger') "
                                        "AND NOT EXISTS(SELECT 1 FROM sqlite_temp_master WHERE type='trigger')");
    auto row = query ? query->ExecuteQuery() : nullptr;
    return row && row->Next() && row->GetInt32(0) == 1;
}

bool UsesDefaultCache(TextTraceDatabase &database) {
    auto policy = database.CreatPreparedStatement("PRAGMA cache_size");
    auto row = policy ? policy->ExecuteQuery() : nullptr;
    return row && row->Next() && row->GetInt64(0) == -2000;
}

bool WithWriterCache(TextTraceDatabase &database, uint64_t kib, const std::function<bool()> &work) {
    if (!kib) {
        return work();
    }
    // 仅调整默认缓存，建索引前还原，避免影响排序缓冲大小。
    const std::string restore = "PRAGMA cache_size=-2000";
    if (!database.ExecSql("PRAGMA cache_size=-" + std::to_string(kib))) {
        return false;
    }
    bool ok;
    try {
        ok = work();
    } catch (...) {
        database.ExecSql(restore);
        throw;
    }
    return database.ExecSql(restore) && ok;
}
}

struct NativeTextImportPipeline::State {
    Clock::time_point started = Clock::now();
    ImportMemoryBudget budget;
    std::string directory;
    std::unique_ptr<NumericSorter> numbers;
    std::unique_ptr<CorrectionSorter> corrections;
    std::array<std::array<LaneHint, 256>, 2> hints{};
    struct PendingSlice {
        Trace::Slice *slice;
        uint64_t id;
    };
    std::vector<PendingSlice> pending;

    bool PredictBatch() {
        // 只对引用排序，写入与模型候选仍按来源顺序处理。
        const auto earlier = [](const PendingSlice &a, const PendingSlice &b) {
            return std::tie(a.slice->ts, a.id) < std::tie(b.slice->ts, b.id);
        };
        if (!std::is_sorted(pending.begin(), pending.end(), earlier)) {
            std::sort(pending.begin(), pending.end(), earlier);
        }
        for (const auto &item : pending) {
            auto &slice = *item.slice;
            const uint32_t kind = slice.cat && *slice.cat == "python_function";
            auto &lanes = hints[kind];
            slice.depth = lanes[slice.trackId % lanes.size()].Predict(slice);
            if (!numbers->Append({item.id, slice.trackId, slice.ts, slice.end, kind, *slice.depth})) {
                return false;
            }
        }
        pending.clear();
        return true;
    }
    std::map<std::pair<uint64_t, uint32_t>, uint64_t> summaries;
    std::set<std::string> processes;
    struct TrackFacts {
        bool hasSlice = false;
        bool hasFlow = false;
    };
    std::map<uint64_t, TrackFacts> tracks;
    bool trackFlowCoverage = false;
    std::map<std::string, std::map<std::string, uint64_t>> trackIds;
    int64_t minimum = INT64_MAX;
    int64_t maximum = INT64_MIN;
    bool hasGroups = false;
    TextModelIdSummary modelIds;

    State(const std::string &dbPath, size_t requested, bool defaultCache, bool prefetch)
        : budget(ImportMemoryBudget::Headroom(), requested, defaultCache, prefetch) {
        static std::atomic<uint64_t> serial{0};
        directory = dbPath + ".native-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) +
            "-" + std::to_string(serial++);
        std::error_code error;
        if (!std::filesystem::create_directory(
                std::filesystem::u8path(FileUtil::ConvertToLongPath(directory)), error)) {
            throw std::runtime_error("Failed to create numeric import scratch directory.");
        }
        auto open = [this](const std::string &name, const char *mode) {
            return FileUtil::OpenCFile(FileUtil::SplicePath(directory, name), mode);
        };
        auto remove = [this](const std::string &name) {
            std::error_code ignored;
            std::filesystem::remove(
                std::filesystem::u8path(FileUtil::ConvertToLongPath(FileUtil::SplicePath(directory, name))), ignored);
        };
        numbers = std::make_unique<NumericSorter>(budget.numericBytes, "slices", open, remove);
        corrections = std::make_unique<CorrectionSorter>(
            std::max<uint64_t>(1, budget.numericBytes / 2), "corrections", open, remove);
    }
    ~State() {
        numbers.reset();
        corrections.reset();
        std::error_code ignored;
        // 只清理本次创建的临时目录。
        std::filesystem::remove_all(std::filesystem::u8path(FileUtil::ConvertToLongPath(directory)), ignored);
    }
    void Observe(int64_t start, int64_t end) {
        minimum = std::min(minimum, start);
        maximum = std::max(maximum, end);
    }
};

NativeTextImportPipeline::NativeTextImportPipeline(std::shared_ptr<TextTraceDatabase> database, std::string rankId,
    std::function<bool()> cancelled, size_t numericBudget, size_t queueBudget)
    : database(std::move(database)), rankId(std::move(rankId)), cancelled(std::move(cancelled)),
      numericBudget(numericBudget), queueBudget(std::max(size_t(2), queueBudget)) {}

NativeTextImportPipeline::~NativeTextImportPipeline() {
    Abort();
    if (writer.joinable()) {
        writer.join();
    }
}

bool NativeTextImportPipeline::ConfigureFragments(size_t count) {
    std::lock_guard<std::mutex> lock(mutex);
    if (configured || aborted || database == nullptr || count == 0) {
        return false;
    }
    fragments.resize(count);
    configured = true;
    statistics.fragments = count;
    writer = std::thread([this]() { Body(); });
    return true;
}

bool NativeTextImportPipeline::Submit(size_t fragment, NativeImportBatch &&batch) {
    if (batch.events.empty()) {
        return true;
    }
    batch.CollectModelCandidates(); // 生产路径由解码器预先收集，可重复调用。
    const auto bytes = batch.Bytes();
    if (bytes > queueBudget && batch.events.size() != 1) {
        Abort();
        return false; // 无效批次直接失败，避免无限等待。
    }
    std::unique_lock<std::mutex> lock(mutex);
    if (!configured || fragment >= fragments.size() || fragments[fragment].done || fragment < current) {
        return false;
    }
    while (!aborted && !sealed && !cancelled()) {
        const size_t used = queuedBytes + inflightBytes;
        // 仅预取下一个分片，并为当前分片保留空间。
        const size_t futureLimit = queueBudget / 2 + prefetchBytes;
        const size_t budget = fragment == current ? queueBudget + prefetchBytes
                                                  : (fragment == current + 1 ? futureLimit : queueBudget / 4);
        const bool fits = bytes <= budget && used <= budget - bytes;
        // 合法批次可能超过队列的一半，后续批次必须让当前分片先推进。
        const bool oversizedHead = fragment == current && bytes > queueBudget / 2 &&
            fragments[current].batches.empty() && inflightBytes == 0 && queuedBytes <= futureLimit;
        if (fits || oversizedHead) {
            fragments[fragment].batches.emplace_back(std::move(batch));
            queuedBytes += bytes;
            statistics.peakQueuedBytes = std::max(statistics.peakQueuedBytes, queuedBytes + inflightBytes);
            if (fragment == current && fragments[fragment].batches.size() == 1) {
                batchReady.notify_one();
            }
            return true;
        }
        spaceAvailable.wait_for(lock, std::chrono::milliseconds(20));
    }
    return false;
}

bool NativeTextImportPipeline::WaitForDecoderWindow(size_t fragment) {
    std::unique_lock<std::mutex> lock(mutex);
    if (!configured || fragment >= fragments.size()) {
        return false;
    }
    while (!aborted && !sealed && !cancelled()) {
        if (fragment < current) {
            return false;
        }
        if (fragment - current < DECODER_WINDOW) {
            return true;
        }
        windowAdvanced.wait_for(lock, std::chrono::milliseconds(20));
    }
    return false;
}

void NativeTextImportPipeline::WakeAll() {
    batchReady.notify_one();
    spaceAvailable.notify_all();
    windowAdvanced.notify_all();
}

void NativeTextImportPipeline::EndFragment(size_t fragment, bool success) {
    std::lock_guard<std::mutex> lock(mutex);
    if (!configured || fragment >= fragments.size() || fragments[fragment].done || !success) {
        aborted = true;
    } else {
        fragments[fragment].done = true;
    }
    if (aborted) {
        WakeAll();
    } else if (fragment == current) {
        batchReady.notify_one();
    }
}

void NativeTextImportPipeline::Abort() {
    std::lock_guard<std::mutex> lock(mutex);
    aborted = true;
    WakeAll();
}

bool NativeTextImportPipeline::Finish(std::function<bool()> validation, const std::string &fingerprint) {
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!configured || sealed) {
            return false;
        }
        validateSource = std::move(validation);
        sourceFingerprint = fingerprint;
        sealed = true;
        // 封口后不会有新提交，分片未完成时回滚，避免等待线程挂起。
        if (std::any_of(fragments.begin(), fragments.end(), [](const Fragment &f) { return !f.done; })) {
            aborted = true;
        }
        WakeAll();
    }
    if (writer.joinable()) {
        writer.join();
    }
    return succeeded;
}

bool NativeTextImportPipeline::IsCancelled() { return aborted.load() || cancelled(); }

void NativeTextImportPipeline::Body() noexcept {
    try {
        succeeded = database->RunWithNativeImportStatementCache(
            [&]() {
                const bool prefetch = fragments.size() > 1 && queueBudget == defaultQueueBudget;
                state = std::make_unique<State>(
                    database->GetDbPath(), numericBudget, UsesDefaultCache(*database), prefetch);
                if (state->budget.prefetchBytes) {
                    std::lock_guard<std::mutex> lock(mutex);
                    prefetchBytes = state->budget.prefetchBytes;
                    spaceAvailable.notify_all();
                }
                auto policy = database->CreatPreparedStatement("PRAGMA synchronous");
                auto row = policy == nullptr ? nullptr : policy->ExecuteQuery();
                if (row == nullptr || !row->Next()) {
                    return false;
                }
                const int synchronous = row->GetInt32(0);
                row.reset();
                policy.reset();
                if (!database->ExecSql("PRAGMA synchronous=FULL")) {
                    return false;
                }
                bool transaction = database->StartImmediateTransaction();
                bool ok = false;
                try {
                    ok = transaction && database->InitStmt();
                    state->trackFlowCoverage = ok && CanTrackFlowCoverage(*database);
                    ok = ok && WithWriterCache(*database, state->budget.cacheKiB, [&]() {
                        bool written;
                        {
                            WorkTimer timer{statistics.factStreamWallMs};
                            written = WriteBatches() && !IsCancelled() && database->CommitData();
                            database->ClearNativeImportStatementCache();
                        }
                        return written && ComputeDepths();
                    });
                    ok = ok && Finalize() && !IsCancelled() && validateSource && validateSource();
                    if (ok) {
                        WorkTimer timer{statistics.fullCommitMs};
                        ok = database->EndTransaction();
                    }
                } catch (...) {
                    ok = false;
                }
                if (transaction && !ok) {
                    database->RollbackTransaction();
                    database->DiscardPendingImportData();
                }
                const bool restored = database->ExecSql("PRAGMA synchronous=" + std::to_string(synchronous));
                statistics.nativeWriterWallMs = ElapsedMs(state->started);
                state.reset();
                return ok && restored;
            },
            statistics.irregularStatements);
    } catch (...) {
        succeeded = false;
    }
    if (!succeeded) {
        Abort();
        state.reset();
        Server::ServerLog::Error("Native JSON import failed; completion was not published. rankId:", rankId);
    }
}

bool NativeTextImportPipeline::WriteBatches() {
    for (;;) {
        NativeImportBatch batch;
        {
            std::unique_lock<std::mutex> lock(mutex);
            while (!aborted && !cancelled()) {
                if (current == fragments.size()) {
                    if (sealed) {
                        return true;
                    }
                } else if (!fragments[current].batches.empty()) {
                    batch = std::move(fragments[current].batches.front());
                    fragments[current].batches.pop_front();
                    inflightBytes = batch.Bytes();
                    queuedBytes -= inflightBytes;
                    break;
                } else if (fragments[current].done) {
                    ++current;
                    windowAdvanced.notify_all();
                    spaceAvailable.notify_all(); // 新队首可使用预留空间。
                    continue;
                }
                batchReady.wait_for(lock, std::chrono::milliseconds(20));
            }
            if (aborted || cancelled()) {
                return false;
            }
        }
        if (!WriteBatch(batch)) {
            return false;
        }
        {
            std::lock_guard<std::mutex> lock(mutex);
            inflightBytes = 0;
            spaceAvailable.notify_all();
        }
    }
}

uint64_t NativeTextImportPipeline::ResolveTrack(const std::string &pid, const std::string &tid) {
    const auto process = state->trackIds.find(pid);
    if (process != state->trackIds.end()) {
        const auto thread = process->second.find(tid);
        if (thread != process->second.end()) {
            return thread->second;
        }
    }
    const uint64_t track = TrackInfoManager::Instance().GetTrackId(rankId, pid, tid);
    state->trackIds[pid].emplace(tid, track);
    return track;
}

bool NativeTextImportPipeline::WriteBatch(NativeImportBatch &batch) {
    WorkTimer timer{statistics.writerWorkMs};
    if (IsCancelled()) {
        return false;
    }
    // 所有同步绑定清空前由批次持有事件。
    std::vector<std::reference_wrapper<const Trace::Slice>> slices;
    State::TrackFacts *lastSliceTrack = nullptr;
    slices.reserve(batch.events.size());
    std::vector<Trace::Flow> flows;
    std::vector<Trace::Counter> counters;
    statistics.modelCandidateCount += batch.modelCandidates.size();
    size_t eventIndex = 0;
    size_t candidateIndex = 0;
    for (auto &value : batch.events) {
        const bool modelCandidate =
            candidateIndex < batch.modelCandidates.size() && batch.modelCandidates[candidateIndex] == eventIndex;
        if (modelCandidate) {
            ++candidateIndex;
        }
        ++eventIndex;
        const bool success = std::visit(
            [&](auto &event) {
                using T = std::decay_t<decltype(event)>;
                if constexpr (std::is_same_v<T, Trace::MetaData>) {
                    if (event.name == "process_name") {
                        return database->UpdateProcessName(event);
                    }
                    if (event.name == "process_labels") {
                        return database->UpdateProcessLabel(event);
                    }
                    if (event.name == "process_sort_index") {
                        return database->UpdateProcessSortIndex(event);
                    }
                    if (event.name == "thread_name" || event.name == "thread_sort_index") {
                        event.trackId = ResolveTrack(event.pid, event.tid);
                        return event.name == "thread_name" ? database->UpdateThreadName(event)
                                                           : database->UpdateThreadSortIndex(event);
                    }
                    return true; // 沿用原解析器行为，忽略未知元数据。
                } else {
                    // 即使穿插其他事件，借用的切片仍由当前批次持有。
                    const auto *previous = slices.empty() ? nullptr : &slices.back().get();
                    const bool known = previous && previous->pid == event.pid && previous->tid == event.tid;
                    auto *track = lastSliceTrack;
                    if (known) {
                        event.trackId = previous->trackId;
                    } else {
                        event.trackId = ResolveTrack(event.pid, event.tid);
                        if (state->processes.insert(event.pid).second) {
                            Trace::ProcessEvent process;
                            process.pid = event.pid;
                            process.processName = event.pid;
                            if (!database->AddSimulationProcessCache(std::move(process))) {
                                return false;
                            }
                        }
                        auto [it, firstEvent] = state->tracks.try_emplace(event.trackId);
                        track = &it->second;
                        if (firstEvent) {
                            Trace::ThreadEvent thread;
                            thread.trackId = event.trackId;
                            thread.pid = event.pid;
                            thread.tid = event.tid;
                            thread.threadName = event.tid;
                            if (!database->AddSimulationThreadCache(std::move(thread))) {
                                return false;
                            }
                        }
                    }
                    if constexpr (std::is_same_v<T, Trace::Slice>) {
                        lastSliceTrack = track;
                        track->hasSlice = true;
                        if (statistics.slices == static_cast<uint64_t>(INT64_MAX)) {
                            return false;
                        }
                        const uint64_t id = ++statistics.slices;
                        // 复用候选缓冲存放切片索引，避免复制事件及参数。
                        if (modelCandidate) {
                            batch.modelCandidates[candidateIndex - 1] = slices.size();
                        }
                        if (!event.groupId.empty() && !state->hasGroups) {
                            state->hasGroups = true;
                            state->pending.clear();
                            statistics.numericRuns = state->numbers->SpillRuns();
                            state->numbers.reset(); // 分组路径读取最终事实表中的数值和分组列。
                        }
                        state->Observe(event.ts, event.end);
                        event.depth = 0;
                        if (state->numbers) {
                            state->pending.push_back({&event, id});
                        }
                        slices.emplace_back(event);
                    } else if constexpr (std::is_same_v<T, Trace::Flow>) {
                        track->hasFlow = true;
                        flows.emplace_back(std::move(event));
                    } else {
                        state->Observe(event.ts, event.ts);
                        counters.emplace_back(std::move(event));
                    }
                    return true;
                }
            },
            value);
        if (!success) {
            return false;
        }
    }
    if (!state->pending.empty() && !state->PredictBatch()) {
        return false;
    }
    for (const size_t index : batch.modelCandidates) {
        const auto &slice = slices[index].get();
        state->modelIds.Observe(slice.trackId, *slice.args);
    }
    if (!slices.empty()) {
        if (!database->InsertNativeSlices(slices)) {
            return false;
        }
        if (statistics.firstInsertCompletedFragments == UINT64_MAX) {
            std::lock_guard<std::mutex> lock(mutex);
            statistics.firstInsertCompletedFragments = std::count_if(
                fragments.begin(), fragments.end(), [](const Fragment &fragment) { return fragment.done; });
            statistics.firstBatchInsertCompleteMs = ElapsedMs(state->started);
        }
        written.fetch_add(slices.size());
    }
    const bool persisted = (flows.empty() || database->InsertFlowList(flows)) &&
        (counters.empty() || database->InsertCounterList(counters));
    // 将自动析构耗时纳入统计，保持原清理顺序。
    return persisted;
}

bool NativeTextImportPipeline::ComputeDepths() {
    const auto prepareStart = Clock::now();
    statistics.groupedCompatibilityPath = state->hasGroups;
    if (state->hasGroups) {
        if (!ComputeGroupedDepths()) {
            return false;
        }
    } else {
        using Busy = std::pair<uint64_t, uint32_t>;
        std::priority_queue<Busy, std::vector<Busy>, std::greater<Busy>> busy;
        // 同一深度只会处于占用或空闲状态，无需重复判重。
        std::priority_queue<uint32_t, std::vector<uint32_t>, std::greater<uint32_t>> reusable;
        std::optional<std::pair<uint64_t, uint32_t>> lane;
        uint64_t nextDepth = 0;
        uint64_t visited = 0;
        const bool ok = state->numbers->ForEach([&](const NumericSlice &slice) {
            if ((visited++ % 1024 == 0) && IsCancelled()) {
                return false;
            }
            const auto currentLane = std::make_pair(slice.track, slice.kind);
            if (!lane || *lane != currentLane) {
                if (lane) {
                    state->summaries[*lane] = nextDepth;
                }
                lane = currentLane;
                nextDepth = 0;
                busy = {};
                reusable = {};
            }
            const auto start = static_cast<uint64_t>(std::max(int64_t(0), slice.timestamp));
            const auto end = static_cast<uint64_t>(std::max({int64_t(0), slice.timestamp, slice.end}));
            while (!busy.empty() && busy.top().first <= start) {
                reusable.push(busy.top().second);
                busy.pop();
            }
            uint32_t depth;
            if (reusable.empty()) {
                if (nextDepth > UINT32_MAX) {
                    return false;
                }
                depth = static_cast<uint32_t>(nextDepth++);
            } else {
                depth = reusable.top();
                reusable.pop();
            }
            busy.emplace(end, depth);
            return depth == slice.insertedDepth || state->corrections->Append({slice.id, depth});
        });
        if (!ok) {
            return false;
        }
        if (lane) {
            state->summaries[*lane] = nextDepth;
        }
    }
    if (state->numbers) {
        statistics.numericRuns = state->numbers->SpillRuns();
        state->numbers.reset();
    }
    statistics.depthPrepareMs = ElapsedMs(prepareStart);
    WorkTimer applyTimer{statistics.depthApplyMs};
    auto update = database->CreatPreparedStatement("UPDATE slice SET depth=? WHERE id=? AND depth<>?");
    if (update == nullptr) {
        return false;
    }
    const bool applied = state->corrections->ForEach([&](const Correction &correction) {
        if ((statistics.changedDepths % 1024 == 0) && IsCancelled()) {
            return false;
        }
        update->Reset();
        if (!update->Execute(correction.depth, correction.id, correction.depth)) {
            return false;
        }
        ++statistics.changedDepths;
        return true;
    });
    state->corrections.reset();
    return applied;
}

bool NativeTextImportPipeline::ComputeGroupedDepths() {
    // 分组路径只读取必要的数值和分组字段，沿用原区间语义。
    auto query = database->CreatPreparedStatement(
        "SELECT track_id,CASE WHEN cat='python_function' THEN 1 ELSE 0 END,"
        "id,MAX(timestamp,0),MAX(end_time,timestamp,0),COALESCE(group_id,''),depth FROM slice "
        "ORDER BY track_id,2,timestamp,id");
    auto rows = query == nullptr ? nullptr : query->ExecuteQuery();
    if (rows == nullptr) {
        return false;
    }
    std::optional<std::pair<uint64_t, uint32_t>> lane;
    std::vector<SliceDomain> slices;
    std::vector<uint32_t> inserted;
    auto flush = [&]() {
        if (!lane) {
            return true;
        }
        state->summaries[*lane] = OperatorDepthCalculator::AssignDepths(slices);
        for (size_t i = 0; i < slices.size(); ++i) {
            const auto &slice = slices[i];
            if (IsCancelled() || (slice.depth != inserted[i] && !state->corrections->Append({slice.id, slice.depth}))) {
                return false;
            }
        }
        inserted.clear();
        slices.clear();
        return true;
    };
    while (rows->Next()) {
        if (IsCancelled()) {
            return false;
        }
        const auto nextLane = std::make_pair(rows->GetUint64(0), rows->GetUint32(1));
        if (lane && *lane != nextLane && !flush()) {
            return false;
        }
        lane = nextLane;
        SliceDomain slice;
        slice.id = rows->GetUint64(2);
        slice.timestamp = rows->GetUint64(3);
        slice.endTime = rows->GetUint64(4);
        slice.groupId = rows->GetString(5);
        inserted.push_back(rows->GetUint32(6));
        slices.emplace_back(std::move(slice));
    }
    return rows->GetErrorCode() == SQLITE_DONE && flush();
}

bool NativeTextImportPipeline::Finalize() {
    WorkTimer timer{statistics.finalizeMs};
    // 连线可能先于切片到达，全部写入后再按轨道检查。
    const bool allFlowsCovered = state->trackFlowCoverage &&
        std::all_of(state->tracks.begin(), state->tracks.end(),
            [](const auto &entry) { return !entry.second.hasFlow || entry.second.hasSlice; });
    if (IsCancelled() || !database->CreateNativeImportIndexes() || !database->DeleteEmptyThread() ||
        (!allFlowsCovered && !database->DeleteEmptyFlow()) ||
        // 完成检查会补建辅助表，需在发布摘要前完成，避免使缓存失效。
        !database->CreateTraceTaskSummaryTable() || !database->CreateTraceIrqDetailTable() ||
        !database->ExecSql(
            "CREATE TABLE INSIGHT_IMPORT_TEXT_DEPTH(track_id INTEGER,kind INTEGER,maxDepth INTEGER,PRIMARY "
            "KEY(track_id,kind));"
            "CREATE TABLE INSIGHT_IMPORT_TEXT_TIME(totalMinTimestamp INTEGER,totalMaxTimestamp INTEGER)")) {
        return false;
    }
    auto summary = database->CreatPreparedStatement("INSERT INTO INSIGHT_IMPORT_TEXT_DEPTH VALUES(?,?,?)");
    if (summary == nullptr) {
        return false;
    }
    for (const auto &[lane, depth] : state->summaries) {
        summary->Reset();
        if (!summary->Execute(lane.first, lane.second, depth)) {
            return false;
        }
    }
    auto time = database->CreatPreparedStatement("INSERT INTO INSIGHT_IMPORT_TEXT_TIME VALUES(?,?)");
    if (!(time != nullptr &&
            time->Execute(state->minimum == INT64_MAX ? int64_t(0) : state->minimum,
                state->maximum == INT64_MIN ? int64_t(0) : state->maximum) &&
            ImportArtifactStore::AcknowledgeDepth(*database) &&
            database->UpdateValueIntoStatusInfoTable(OPERATOR_DEPTH, FINISH_STATUS))) {
        return false;
    }
    statistics.modelParsedCandidates = state->modelIds.ParsedCandidates();
    // 提交前复核指纹，完成标记匹配后才允许读取摘要。
    std::map<std::string, std::string> models;
    if (!sourceFingerprint.empty() && state->modelIds.Resolve(*database, models)) {
        if (!ImportArtifactStore::PublishTextModelIds(*database, sourceFingerprint, models)) {
            return false;
        }
        statistics.modelSummaryPublished = true;
    }
    return true;
}
}

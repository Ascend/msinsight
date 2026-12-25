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

#ifndef DIC_NATIVE_TEXT_IMPORT_PIPELINE_H
#define DIC_NATIVE_TEXT_IMPORT_PIPELINE_H

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include "NativeImportBatch.h"
#include "NativeImportStatementCache.h"

namespace Dic::Module::Timeline {
class TextTraceDatabase;
struct NativeTextImportStatistics {
    uint64_t slices = 0;
    uint64_t changedDepths = 0;
    uint64_t numericRuns = 0;
    uint64_t firstInsertCompletedFragments = UINT64_MAX;
    size_t fragments = 0;
    size_t peakQueuedBytes = 0;
    bool groupedCompatibilityPath = false;
    double factStreamWallMs = 0; // 包含队列等待，与解码时间重叠
    double writerWorkMs = 0; // 批次转换和写入的耗时
    double depthPrepareMs = 0;
    double depthApplyMs = 0;
    double finalizeMs = 0;
    double fullCommitMs = 0;
    double nativeWriterWallMs = 0; // 不含源文件分片和完成通知
    double firstBatchInsertCompleteMs = -1;
    uint64_t modelCandidateCount = 0;
    uint64_t modelParsedCandidates = 0;
    bool modelSummaryPublished = false;
    NativeStatementCacheStatistics irregularStatements;
};

// 解码线程移交批次，唯一写线程按来源顺序分配标识并写入 SQLite。
class NativeTextImportPipeline {
    static constexpr size_t defaultQueueBudget = 32 * 1024 * 1024;

  public:
    NativeTextImportPipeline(std::shared_ptr<TextTraceDatabase> database, std::string rankId,
        std::function<bool()> cancelled, size_t numericBudget = 256 * 1024 * 1024,
        size_t queueBudget = defaultQueueBudget);
    ~NativeTextImportPipeline();
    NativeTextImportPipeline(const NativeTextImportPipeline &) = delete;
    NativeTextImportPipeline &operator=(const NativeTextImportPipeline &) = delete;
    bool ConfigureFragments(size_t count);
    bool WaitForDecoderWindow(size_t fragment);
    bool Submit(size_t fragment, NativeImportBatch &&batch);
    void EndFragment(size_t fragment, bool success);
    void Abort();
    bool Finish(std::function<bool()> validateSource, const std::string &sourceFingerprint = "");
    uint64_t WrittenSliceCount() const { return written.load(); }
    const NativeTextImportStatistics &GetStatistics() const { return statistics; } // 等待写线程结束后读取

  private:
    struct Fragment {
        std::deque<NativeImportBatch> batches;
        bool done = false;
    };
    struct State;
    std::unique_ptr<State> state;
    std::shared_ptr<TextTraceDatabase> database;
    std::string rankId;
    std::function<bool()> cancelled;
    std::function<bool()> validateSource;
    std::string sourceFingerprint;
    const size_t numericBudget;
    const size_t queueBudget;
    size_t prefetchBytes = 0; // 写线程消费前，在锁内发布。
    static constexpr size_t DECODER_WINDOW = 4;
    std::mutex mutex;
    std::condition_variable batchReady;
    std::condition_variable spaceAvailable;
    std::condition_variable windowAdvanced;
    std::vector<Fragment> fragments;
    size_t current = 0;
    size_t queuedBytes = 0;
    size_t inflightBytes = 0;
    bool configured = false;
    bool sealed = false;
    std::atomic<bool> aborted{false};
    bool succeeded = false;
    std::thread writer;
    std::atomic<uint64_t> written{0};
    NativeTextImportStatistics statistics;

    bool IsCancelled();
    void WakeAll();
    void Body() noexcept;
    bool WriteBatches();
    bool WriteBatch(NativeImportBatch &batch);
    uint64_t ResolveTrack(const std::string &pid, const std::string &tid);
    bool ComputeDepths();
    bool ComputeGroupedDepths();
    bool Finalize();
};
}
#endif

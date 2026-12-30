/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#ifndef MINDSTUDIO_INSIGHT_NSYS_IMPORT_SERVICE_H
#define MINDSTUDIO_INSIGHT_NSYS_IMPORT_SERVICE_H

#include <condition_variable>
#include <functional>
#include <future>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

namespace Dic::Module::Timeline {

class NsysImportService {
    struct Work;
    using Queue = std::list<std::shared_ptr<Work>>;

  public:
    static NsysImportService &Instance();

    // Duplicate in-flight requests share the same result. An empty result means success.
    using Progress = std::function<void(unsigned int)>;
    struct PreparedImport {
        PreparedImport() = default;
        PreparedImport(const PreparedImport &) = delete;
        PreparedImport &operator=(const PreparedImport &) = delete;

      private:
        friend class NsysImportService;
        std::string rankId;
        Queue entry;
        std::shared_future<std::string> result;
    };
    // Prepared imports only enter the worker queue when Start commits them.
    std::unique_ptr<PreparedImport> Prepare(const std::string &source, const std::string &rankId,
        const std::string &fileId, bool reuseRunning, const Progress &progress = {});
    std::shared_future<std::string> Start(PreparedImport &pending);
    std::shared_future<std::string> Import(
        const std::string &source, const std::string &rankId, const std::string &fileId, const Progress &progress = {});

    bool Remove(const std::string &rankId);
    void Reset();
    void DeleteCache(const std::string &fileId);

  private:
    NsysImportService();
    ~NsysImportService();
    void RunQueue();
    void Stop(const std::string &rankId, Work &job);
    std::mutex mutex;
    std::map<std::string, std::shared_ptr<Work>> jobs;
    std::mutex queueMutex;
    std::condition_variable wakeWorker;
    Queue queue;
    bool stopping = false;
    std::thread worker;
};
} // namespace Dic::Module::Timeline
#endif

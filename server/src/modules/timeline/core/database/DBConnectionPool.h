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

#ifndef PROFILER_SERVER_DBCONNECTIONPOOL_H
#define PROFILER_SERVER_DBCONNECTIONPOOL_H

#include <condition_variable>
#include <functional>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include "ServerLog.h"

namespace Dic::Module::Timeline {
using namespace Dic::Server;
template <typename T> class DBConnectionPool : public std::enable_shared_from_this<DBConnectionPool<T>> {
  public:
    explicit DBConnectionPool(std::string dbPath, std::function<T *()> call, bool sharedMemory = false);

    ~DBConnectionPool();

    DBConnectionPool(const DBConnectionPool &) = delete;

    DBConnectionPool &operator=(const DBConnectionPool &) = delete;

    DBConnectionPool(DBConnectionPool &&) = delete;

    DBConnectionPool &operator=(DBConnectionPool &&) = delete;

    std::shared_ptr<T> GetConnection();

    void SetMaxActiveCount(unsigned int count);

    std::string GetDbPath() const;

    void Stop();

  private:
    std::function<T *()> databaseCreateCall;
    mutable std::mutex mutex;
    bool opening = false;
    std::condition_variable cv;
    std::string path;
    bool sharedMemory;
    bool valid = true;
    unsigned int maxActiveConnections = 30;
    int maxRetryAttempts = 3;
    int maxWaitTime = 2; // seconds
    std::deque<T *> idlePool;
    std::deque<T *> activePool;

    T *CreatConnection();

    void ReleaseConnection(T *conn);
};

template <typename T>
DBConnectionPool<T>::DBConnectionPool(std::string dbPath, std::function<T *()> call, bool sharedMemory)
    : databaseCreateCall(std::move(call)), path(std::move(dbPath)), sharedMemory(sharedMemory) {}

template <typename T> DBConnectionPool<T>::~DBConnectionPool() {
    try {
        Stop();
    } catch (const std::exception &) {
        // do nothing
    }
}

template <typename T> std::shared_ptr<T> DBConnectionPool<T>::GetConnection() {
    std::unique_lock<std::mutex> lock(mutex);
    cv.wait(lock, [this] { return !valid || !idlePool.empty() || !opening; });
    if (!valid) {
        return nullptr;
    }
    if (idlePool.empty() && activePool.size() >= maxActiveConnections) {
        if (!cv.wait_for(lock, std::chrono::seconds(maxWaitTime), [this] { return !valid || !idlePool.empty(); }) ||
            !valid) {
            ServerLog::Warn("No idle trace connection available.");
            return nullptr;
        }
    }
    T *conn = nullptr;
    if (!idlePool.empty()) {
        conn = idlePool.front();
        idlePool.pop_front();
    } else {
        // 预留连接名额，打开数据库期间允许其他线程归还和复用空闲连接。
        opening = true;
        lock.unlock();
        std::unique_ptr<T> created;
        try {
            created.reset(CreatConnection());
        } catch (...) {
            lock.lock();
            opening = false;
            cv.notify_all();
            throw;
        }
        lock.lock();
        opening = false;
        cv.notify_all();
        if (!valid || !created) {
            return nullptr;
        }
        activePool.emplace_back(created.get());
        conn = created.release();
    }
    lock.unlock();
    // 查询期间连接池可能从管理器移除，租约需持有连接池直到归还连接。
    return std::shared_ptr<T>(conn, [this, owner = this->weak_from_this().lock()](T *leased) mutable {
        ReleaseConnection(leased);
        owner.reset();
    });
}

template <typename T> void DBConnectionPool<T>::SetMaxActiveCount(unsigned int count) {
    std::lock_guard<std::mutex> lock(mutex);
    maxActiveConnections = std::max(maxActiveConnections, count);
}

template <typename T> std::string DBConnectionPool<T>::GetDbPath() const {
    std::lock_guard<std::mutex> lock(mutex);
    return path;
}

template <typename T> void DBConnectionPool<T>::Stop() {
    std::unique_lock<std::mutex> lock(mutex);
    if (!valid) {
        return;
    }
    valid = false;
    cv.notify_all();
    cv.wait(lock, [this] { return !opening && idlePool.size() == activePool.size(); });
    for (auto conn : activePool) {
        delete conn;
    }
    idlePool.clear();
    activePool.clear();
    path = "";
}

template <typename T> T *DBConnectionPool<T>::CreatConnection() {
    int retryCount = 0;
    while (retryCount < maxRetryAttempts) {
        std::unique_ptr<T> conn(databaseCreateCall());
        const bool opened = sharedMemory ? conn->OpenSharedMemoryDb(path) : conn->OpenDb(path, false);
        if (!opened) {
            retryCount++;
            continue;
        }
        return conn.release();
    }
    ServerLog::Error("Failed create connect. path:", path, ", retry count:", retryCount);
    return nullptr;
}

template <typename T> void DBConnectionPool<T>::ReleaseConnection(T *conn) {
    std::unique_lock<std::mutex> lock(mutex);
    idlePool.emplace_back(conn);
    if (valid) {
        cv.notify_one();
    } else {
        ServerLog::Info("Release connection. idle pool size:", idlePool.size());
        cv.notify_all();
    }
}
} // Timeline::Module::Dic

#endif // PROFILER_SERVER_DBCONNECTIONPOOL_H

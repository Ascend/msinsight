/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include "NsysImportService.h"
#include <algorithm>
#include <filesystem>
#include <optional>
#include <stdexcept>
#include <system_error>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#endif
#include "ConstantDefs.h"
#include "DataBaseManager.h"
#include "HashUtil.h"
#include "NsysTraceDbWriter.h"
#include "OperatorDepthPersistenceService.h"
#include "ParserStatusManager.h"
#include "ProjectParserFactory.h"
#include "SearchSliceCacheManager.h"
#include "SliceCacheManager.h"
#include "TraceIdManager.h"
#include "TraceTime.h"
#include "TrackInfoManager.h"

namespace Dic::Module::Timeline {
namespace {
namespace fs = std::filesystem;
using Server::ServerLog;
using Progress = NsysImportService::Progress;
constexpr char NSYS_CACHE_SCHEMA_VERSION[] = "nsys-db-v11";
constexpr uint64_t CACHE_LIMIT = 20ULL << 30;
constexpr char DB_NAME[] = "timeline.db";
constexpr char LOCK_NAME[] = ".in_use.lock";

fs::path NativePath(const std::string &name) {
#ifdef _WIN32
    // A short logical file name can still produce a generation path beyond MAX_PATH.
    return FileUtil::ConvertToLongPathW(fs::u8path(name).make_preferred().u8string());
#else
    return fs::u8path(name);
#endif
}

// MinGW stat cannot read extended-length paths on all drives. Do not follow reparse points
// while enumerating or deleting cache generations.
fs::file_status CacheStatus(const fs::path &path) {
#ifdef _WIN32
    const auto attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) {
        const auto error = GetLastError();
        if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) {
            throw std::system_error(error, std::system_category(), "Cannot inspect Nsight cache");
        }
        return fs::file_status(fs::file_type::not_found);
    }
    if (attributes & FILE_ATTRIBUTE_REPARSE_POINT) {
        return fs::file_status(fs::file_type::symlink);
    }
    return fs::file_status((attributes & FILE_ATTRIBUTE_DIRECTORY) ? fs::file_type::directory : fs::file_type::regular);
#else
    return fs::symlink_status(path);
#endif
}

void CreateCacheRoot(const fs::path &root) {
#ifdef _WIN32
    std::vector<fs::path> missing;
    for (auto path = root; path.has_relative_path() && !fs::exists(CacheStatus(path)); path = path.parent_path()) {
        missing.push_back(path);
    }
    for (auto it = missing.rbegin(); it != missing.rend(); ++it) {
        if (!CreateDirectoryW(it->c_str(), nullptr)) {
            const auto error = GetLastError();
            if (error != ERROR_ALREADY_EXISTS || !fs::is_directory(CacheStatus(*it))) {
                throw std::system_error(error, std::system_category(), "Cannot create Nsight cache directory");
            }
        }
    }
#else
    fs::create_directories(root);
#endif
    if (!fs::is_directory(CacheStatus(root))) {
        throw std::runtime_error("Invalid Nsight cache directory.");
    }
}

bool RemoveCacheEntry(const fs::path &path, bool directory = false) {
#ifdef _WIN32
    return directory ? RemoveDirectoryW(path.c_str()) != 0
                     : DeleteFileW(path.c_str()) != 0 || GetLastError() == ERROR_FILE_NOT_FOUND;
#else
    std::error_code ec;
    const bool removed = fs::remove(path, ec);
    return !ec && (!directory || removed);
#endif
}

auto SourceStamp(const std::string &source) {
#ifdef _WIN32
    WIN32_FILE_ATTRIBUTE_DATA data{};
    if (!GetFileAttributesExW(FileUtil::ConvertToLongPathW(source).c_str(), GetFileExInfoStandard, &data)) {
        throw std::runtime_error("Cannot access the Nsight report.");
    }
    return std::make_pair((uint64_t{data.ftLastWriteTime.dwHighDateTime} << 32) | data.ftLastWriteTime.dwLowDateTime,
        (uint64_t{data.nFileSizeHigh} << 32) | data.nFileSizeLow);
#else
    const auto path = fs::u8path(source);
    return std::make_pair(fs::last_write_time(path), fs::file_size(path));
#endif
}

// The catalog lock serializes name/lease acquisition with rename and removal.
// Generation locks last for the entire build or connection pool lifetime.
enum class LockMode { Catalog, Reader, TryExclusive };
class FileLock {
  public:
    FileLock(const fs::path &path, LockMode mode) {
#ifdef _WIN32
        handle = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
            OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        OVERLAPPED range{};
        DWORD flags = mode == LockMode::Reader ? 0 : LOCKFILE_EXCLUSIVE_LOCK;
        if (mode == LockMode::TryExclusive) {
            flags |= LOCKFILE_FAIL_IMMEDIATELY;
        }
        locked = handle != INVALID_HANDLE_VALUE && LockFileEx(handle, flags, 0, 1, 0, &range);
#else
        handle = open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
        int flags = mode == LockMode::Reader ? LOCK_SH : LOCK_EX;
        locked = handle >= 0 && flock(handle, flags | (mode == LockMode::TryExclusive ? LOCK_NB : 0)) == 0;
#endif
        if (!locked && mode != LockMode::TryExclusive) {
            Close();
            throw std::runtime_error("Cannot lock the Nsight cache. Check permissions and free disk space.");
        }
    }
    FileLock(const FileLock &) = delete;
    FileLock &operator=(const FileLock &) = delete;
    ~FileLock() { Close(); }
    bool Locked() const { return locked; }
#ifdef _WIN32
    void Touch() const {
        FILETIME now{};
        GetSystemTimeAsFileTime(&now);
        SetFileTime(handle, nullptr, nullptr, &now);
    }
#endif

  private:
    bool locked = false;
#ifdef _WIN32
    HANDLE handle = INVALID_HANDLE_VALUE;
    void Close() {
        if (handle != INVALID_HANDLE_VALUE) {
            OVERLAPPED range{};
            if (locked) {
                UnlockFileEx(handle, 0, 1, 0, &range);
            }
            CloseHandle(handle);
        }
    }
#else
    int handle = -1;
    void Close() {
        if (handle >= 0) {
            close(handle);
        }
    }
#endif
};

std::string SourcePrefix(const std::string &fileId) { return HashUtil::CalculateSha256(fileId).substr(0, 16) + "-"; }

fs::path Root(const std::string &fileId) { return NativePath(fileId).parent_path() / "nsys_cache"; }

bool IsGeneration(std::string name) {
    if (StringUtil::EndWith(name, ".tmp")) {
        name.resize(name.size() - 4);
    }
    constexpr size_t length = 16 + 1 + 24;
    if (name.size() < length || name[16] != '-' ||
        (name.size() > length &&
            (name[length] != '-' || name.size() == length + 1 ||
                name.find_first_not_of("0123456789", length + 1) != std::string::npos))) {
        return false;
    }
    name.resize(length);
    name.erase(16, 1);
    return name.find_first_not_of("0123456789abcdef") == std::string::npos;
}

std::vector<fs::path> Generations(const fs::path &root) {
    // FileUtil uses the wide-character directory API on Windows, including extended paths.
    std::vector<std::string> folders, files;
    FileUtil::FindFolders(root.u8string(), folders, files, false);
    std::vector<fs::path> paths;
    for (const auto &name : folders) {
        auto path = root / fs::u8path(name);
        if (IsGeneration(name) && fs::is_directory(CacheStatus(path))) {
            paths.emplace_back(std::move(path));
        }
    }
    return paths;
}

// Called with the catalog held. Never recurse into arbitrary directories.
bool RemoveUnused(const fs::path &dir) {
    {
        FileLock lease(dir / LOCK_NAME, LockMode::TryExclusive);
        if (!lease.Locked()) {
            return false;
        }
        for (const auto *file : {DB_NAME, "timeline.db-wal", "timeline.db-shm", "timeline.db-journal"}) {
            if (!RemoveCacheEntry(dir / file)) {
                return false;
            }
        }
    }
    return RemoveCacheEntry(dir / LOCK_NAME) && RemoveCacheEntry(dir, true);
}

void Collect(const std::string &fileId, const fs::path &keep = {}) {
    try {
        const auto root = Root(fileId);
        if (!fs::is_directory(CacheStatus(root))) {
            return;
        }
        FileLock catalog(root / ".catalog.lock", LockMode::Catalog);
        std::multimap<decltype(SourceStamp(fileId).first), std::pair<fs::path, uint64_t>> lru;
        uint64_t size = 0;
        const std::string prefix = SourcePrefix(fileId);
        for (const auto &path : Generations(root)) {
            const auto name = path.filename().u8string();
            const bool staging = StringUtil::EndWith(name, ".tmp");
            if (path != keep && (staging || name.compare(0, prefix.size(), prefix) == 0) && RemoveUnused(path)) {
                continue;
            }
            if (!keep.empty() && !staging && fs::is_regular_file(CacheStatus(path / DB_NAME))) {
                const auto bytes = FileUtil::GetFileSize((path / DB_NAME).u8string().c_str());
                size += bytes;
                if (path != keep) {
#ifdef _WIN32
                    const auto lastUsed = SourceStamp((path / LOCK_NAME).u8string()).first;
#else
                    const auto lastUsed = fs::last_write_time(path);
#endif
                    lru.emplace(lastUsed, std::make_pair(path, bytes));
                }
            }
        }
        for (const auto &item : lru) {
            if (size <= CACHE_LIMIT) {
                break;
            }
            if (RemoveUnused(item.second.first)) {
                size -= item.second.second;
            }
        }
    } catch (const std::exception &e) {
        ServerLog::Warn("Nsight cache cleanup failed: ", e.what());
    }
}

struct Staging {
    fs::path path;
    std::shared_ptr<FileLock> lease;
    ~Staging() {
        if (path.empty()) {
            return;
        }
        try {
            FileLock catalog(path.parent_path() / ".catalog.lock", LockMode::Catalog);
            lease.reset();
            RemoveUnused(path);
        } catch (const std::exception &e) {
            ServerLog::Warn("Nsight staging cleanup failed: ", e.what());
        }
    }
};

bool Cancelled(const std::string &rankId) {
    return ParserStatusManager::Instance().GetParserStatus(rankId) == ParserStatus::TERMINATE;
}

void CheckCancellation(sqlite3 *db, const std::string &rankId) {
    sqlite3_progress_handler(
        db, 10000, [](void *rank) { return Cancelled(*static_cast<const std::string *>(rank)) ? 1 : 0; },
        const_cast<std::string *>(&rankId));
}

// Check user_version read-only, before TextTraceDatabase::OpenDb could reset a mismatched schema.
bool Complete(const fs::path &dir, const std::string &fingerprint, const std::string &rankId) {
    const auto file = dir / DB_NAME;
    if (!fs::is_regular_file(CacheStatus(file))) {
        return false;
    }
    sqlite3 *raw = nullptr;
    int rc = sqlite3_open_v2(file.u8string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, sqlite3_close);
    if (rc != SQLITE_OK) {
        return false;
    }
    CheckCancellation(raw, rankId);
    sqlite3_stmt *stmt = nullptr;
    constexpr char sql[] =
        "SELECT 1 FROM pragma_user_version WHERE CAST(user_version AS TEXT)=?1 "
        "AND (SELECT value FROM status_info WHERE key='Timeline files parsing status')=?2 "
        "AND (SELECT value FROM status_info WHERE key='nsys_slice_count')=CAST((SELECT count(*) FROM slice) AS TEXT) "
        "AND (SELECT value FROM status_info WHERE key='nsys_flow_count')=CAST((SELECT count(*) FROM flow) AS TEXT) "
        "AND (SELECT value FROM status_info WHERE key='nsys_flow_count')%2=0 "
        "AND EXISTS(SELECT 1 FROM slice) AND EXISTS(SELECT is_profiler_thread FROM nsys_track_meta) "
        "AND EXISTS(SELECT 1 FROM nsys_details) "
        "AND EXISTS(SELECT 1 FROM sqlite_master WHERE name='nsys_strings') "
        "AND (SELECT count(*) FROM pragma_table_info('nsys_gpu_projection') "
        "WHERE name IN ('context_pid','domain_id','host_slice_id','gpu_start','gpu_end'))=5 "
        "AND (SELECT count(*) FROM pragma_table_info('nsys_gpu_projection_domain') "
        "WHERE name IN ('context_pid','domain_id','sample_id','max_duration'))=4";
    if (sqlite3_prepare_v2(raw, sql, -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
    std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> query(stmt, sqlite3_finalize);
    sqlite3_bind_text(stmt, 1, Database::GetCompileDataBaseVersion().c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, fingerprint.c_str(), -1, SQLITE_STATIC);
    return sqlite3_step(stmt) == SQLITE_ROW;
}

class BuildingDb : public TextTraceDatabase {
  public:
    using TextTraceDatabase::TextTraceDatabase;
    void AllowCancellation(const std::string &rank) { CheckCancellation(db, rank); }
    std::string WriteError(const std::string &error) const {
        if (db != nullptr && sqlite3_errcode(db) == SQLITE_FULL) {
            return "Disk full while writing the Nsight Timeline cache.";
        }
        return error.empty() ? "Cannot write the Nsight Timeline cache. Check free disk space." : error;
    }
};

struct ImportJob {
    std::string source;
    std::string rankId;
    std::string fileId;
    Progress progress;
    decltype(SourceStamp(source)) stamp = SourceStamp(source);
    std::string fingerprint{};
    std::shared_ptr<FileLock> lease{};
    fs::path generation{};

    // Database::OpenDb checks the ordinary path and adds the Windows long-path prefix internally.
    std::string DatabasePath(const fs::path &dir) const {
        return (fs::u8path(fileId).parent_path() / "nsys_cache" / dir.filename() / DB_NAME).make_preferred().u8string();
    }

    void CheckSource() const {
        if (Cancelled(rankId)) {
            throw std::runtime_error("Nsight import cancelled.");
        }
        if (SourceStamp(source) != stamp) {
            throw std::runtime_error("The Nsight report changed during import. Please import it again.");
        }
    }

    void Build(const fs::path &dir) const {
        std::recursive_mutex sqlMutex;
        BuildingDb db(sqlMutex);
        if (!db.OpenDb(DatabasePath(dir), false)) {
            throw std::runtime_error("Cannot create the Nsight Timeline cache. Check permissions and free disk space.");
        }
        db.AllowCancellation(rankId);
        std::string error;
        if (!NsysTraceDbWriter::Write(
                source, db, [&] { return Cancelled(rankId); }, error,
                [&](unsigned percent) { progress(5 + percent * 85 / 100); })) {
            throw std::runtime_error(db.WriteError(error));
        }
        CheckSource();
        progress(90);
        if (!OperatorDepthPersistenceService::CalculateAndPersistTextDepth(db, rankId, TextDepthLayout::Plain) ||
            !db.UpdateValueIntoStatusInfoTable(CONNECTION_UNIT, FINISH_STATUS) || !db.UpdateParseStatus(fingerprint)) {
            throw std::runtime_error(db.WriteError({}));
        }
    }

    bool Reuse(const fs::path &root, const std::string &name) {
        for (const auto &path : Generations(root)) {
            const auto candidate = path.filename().u8string();
            if (candidate.compare(0, name.size(), name) != 0 || StringUtil::EndWith(candidate, ".tmp")) {
                continue;
            }
            auto reader = std::make_shared<FileLock>(path / LOCK_NAME, LockMode::Reader);
            if (Complete(path, fingerprint, rankId)) {
                generation = path;
                lease = std::move(reader);
                return true;
            }
        }
        return false;
    }

    void Prepare() {
        const auto salt = std::string(NSYS_CACHE_SCHEMA_VERSION) + "|" + Database::GetCompileDataBaseVersion() + "|";
        fingerprint = HashUtil::CalculateFileSha256(source, salt, [&] { return Cancelled(rankId); });
        progress(5);
        CheckSource();
        if (fingerprint.size() != 64) {
            throw std::runtime_error("Cannot read the Nsight report.");
        }
        const auto root = Root(fileId);
        CreateCacheRoot(root);
        const auto name = SourcePrefix(fileId) + fingerprint.substr(0, 24);
        Staging staging;
        {
            FileLock catalog(root / ".catalog.lock", LockMode::Catalog);
            if (Reuse(root, name)) {
                return;
            }
            // A crashed writer may have left the disk full. Never reclaim an active writer's directory.
            for (const auto &path : Generations(root)) {
                const auto candidate = path.filename().u8string();
                if (StringUtil::EndWith(candidate, ".tmp")) {
                    RemoveUnused(path);
                }
            }
            for (unsigned i = 0; staging.path.empty(); ++i) {
                auto dir = root / (name + "-" + std::to_string(i) + ".tmp");
                if (!fs::exists(CacheStatus(dir)) && fs::create_directory(dir)) {
                    staging.path = std::move(dir);
                }
            }
#ifndef _WIN32
            fs::permissions(staging.path, fs::perms::owner_all);
#endif
            staging.lease = std::make_shared<FileLock>(staging.path / LOCK_NAME, LockMode::Reader);
        }
        Build(staging.path);
        progress(95);
        if (!Complete(staging.path, fingerprint, rankId)) {
            throw std::runtime_error("Invalid Nsight cache version, slice or flow counts.");
        }
        FileLock catalog(root / ".catalog.lock", LockMode::Catalog);
        // A second instance may have published the same fingerprint during the build.
        if (Reuse(root, name)) {
            return;
        }
        generation = root / name;
        for (unsigned i = 1; fs::exists(CacheStatus(generation)); ++i) {
            generation = root / (name + "-" + std::to_string(i));
        }
        CheckSource();
        staging.lease.reset();
        fs::rename(staging.path, generation);
        staging.path.clear();
        lease = std::make_shared<FileLock>(generation / LOCK_NAME, LockMode::Reader);
    }

    void Publish() {
        uint64_t min = UINT64_MAX;
        uint64_t max = 0;
        const auto path = DatabasePath(generation);
        std::map<uint64_t, std::pair<std::string, std::string>> threads;
        {
            std::recursive_mutex sqlMutex;
            BuildingDb db(sqlMutex);
            if (!db.OpenDb(path, false)) {
                throw std::runtime_error("Cannot open the completed Nsight cache.");
            }
            db.AllowCancellation(rankId);
            threads = db.QueryAllThreadMap();
            if (threads.empty() || !db.QueryExtremumTimestamp(min, max) || min > max) {
                throw std::runtime_error("Cannot read Nsight timeline tracks or timestamps.");
            }
        }
        CheckSource();
        if (!DataBaseManager::Instance().PublishDerivedTextTraceConnectionPool(
                fileId, rankId, path, lease, ProjectTypeEnum::NSYS_REP)) {
            throw std::runtime_error("Cannot publish the completed Nsight cache.");
        }
        SliceCacheManager::Instance().InvalidateSliceSource(fileId, rankId);
        SearchSliceCacheManager::Instance().clear(rankId);
        auto &trackInfo = TrackInfoManager::Instance();
        trackInfo.RemoveFile(rankId, rankId);
        RankInfo info;
        info.rankId = rankId;
        info.rankName = FileUtil::GetFileName(source);
        trackInfo.SetRankListByFileId(fileId, info);
        trackInfo.UpdateTrackIdMap(rankId, threads);
        TraceTime::Instance().RegisterRelativeCard(rankId, min, max);
#ifdef _WIN32
        lease->Touch();
#else
        std::error_code ec;
        fs::last_write_time(generation, fs::file_time_type::clock::now(), ec);
#endif
        Collect(fileId, generation);
    }
};

std::string Run(const std::string &source, const std::string &rankId, const std::string &fileId, Progress progress) {
    auto &status = ParserStatusManager::Instance();
    auto cancelled = [&] { return Cancelled(rankId); };
    if (!status.WaitStartParse(cancelled) || !status.SetRunningStatus(rankId)) {
        status.SetFinishStatus(rankId);
        return "Nsight import cancelled.";
    }
    struct FinishOnExit {
        const std::string &rank;
        ~FinishOnExit() { ParserStatusManager::Instance().SetFinishStatus(rank); }
    } finish{rankId};
    std::string error;
    try {
        ImportJob job{fs::u8path(source).make_preferred().u8string(), rankId, fileId, progress};
        job.CheckSource();
        job.Prepare();
        job.Publish();
    } catch (const std::exception &e) {
        error = e.what();
        ServerLog::Error("Nsight import failed: ", error);
    }
    if (!cancelled()) {
        if (error.empty()) {
            try {
                progress(100);
            } catch (const std::exception &e) {
                ServerLog::Warn("Nsight progress notification failed: ", e.what());
            }
        }
        ProjectParserBase::ParseEndCallBack(rankId, fileId, error.empty(), error);
        if (error.empty()) {
            ProjectParserBase::SendUnitFinishNotify(fileId, true, CONNECTION_UNIT);
        }
    }
    return error;
}
} // namespace

struct NsysImportService::Work {
    Work(std::string id, std::function<std::string(bool)> action) : fileId(std::move(id)), task(std::move(action)) {}

    std::string fileId;
    std::packaged_task<std::string(bool)> task;
    std::shared_future<std::string> result = task.get_future().share();
    std::optional<Queue::iterator> position; // guarded by queueMutex
};

NsysImportService &NsysImportService::Instance() {
    static NsysImportService instance;
    return instance;
}

NsysImportService::NsysImportService() {
    // Managers used by an active publication must outlive the worker at shutdown.
    (void)ParserStatusManager::Instance();
    (void)DataBaseManager::Instance();
    (void)SearchSliceCacheManager::Instance();
    (void)SliceCacheManager::Instance();
    (void)TrackInfoManager::Instance();
    (void)TraceTime::Instance();
}

NsysImportService::~NsysImportService() {
    for (const auto &job : jobs) {
        ParserStatusManager::Instance().SetTerminateStatus(job.first);
    }
    {
        std::lock_guard<std::mutex> lock(queueMutex);
        stopping = true;
    }
    wakeWorker.notify_one();
    if (worker.joinable()) {
        worker.join();
    }
}

void NsysImportService::RunQueue() {
    for (;;) {
        std::unique_lock<std::mutex> lock(queueMutex);
        wakeWorker.wait(lock, [this] { return stopping || !queue.empty(); });
        if (queue.empty()) {
            return;
        }
        auto work = std::move(queue.front());
        work->position.reset();
        queue.pop_front();
        lock.unlock();
        work->task(true);
    }
}

std::unique_ptr<NsysImportService::PreparedImport> NsysImportService::Prepare(const std::string &source,
    const std::string &rankId, const std::string &fileId, bool reuseRunning, const Progress &progress) {
    if (source.empty() || rankId.empty() || fileId.empty()) {
        return {};
    }
    auto pending = std::make_unique<PreparedImport>();
    pending->rankId = rankId;
    std::lock_guard<std::mutex> lock(mutex);
    auto job = jobs.find(rankId);
    if (reuseRunning && job != jobs.end() &&
        job->second->result.wait_for(std::chrono::seconds(0)) != std::future_status::ready) {
        pending->result = job->second->result;
        return pending;
    }
    try {
        if (!worker.joinable()) {
            // The cache builder is memory-intensive, so only one report is active at a time.
            worker = std::thread(&NsysImportService::RunQueue, this);
        }
    } catch (const std::system_error &e) {
        ServerLog::Error("Cannot schedule Nsight import: ", e.what());
        return {};
    }
    auto work = std::make_shared<Work>(fileId, [=, traceId = TraceIdManager::GetTraceId()](bool start) {
        if (!start) {
            ParserStatusManager::Instance().SetFinishStatus(rankId);
            return std::string("Nsight import cancelled.");
        }
        TraceIdManager::SetTraceId(traceId);
        unsigned last = 0;
        return Run(source, rankId, fileId, [&](unsigned percent) {
            if (percent <= last) {
                return;
            }
            last = percent;
            if (progress) {
                progress(percent);
            } else {
                ProjectParserBase::ParseProgressCallBack(rankId, 0, 0, static_cast<int>(percent));
            }
        });
    });
    pending->result = work->result;
    pending->entry.push_back(std::move(work));
    return pending;
}

std::shared_future<std::string> NsysImportService::Start(PreparedImport &pending) {
    std::lock_guard<std::mutex> lock(mutex);
    if (pending.entry.empty()) {
        return pending.result;
    }
    auto [job, inserted] = jobs.try_emplace(pending.rankId);
    if (!inserted && job->second->result.wait_for(std::chrono::seconds(0)) != std::future_status::ready) {
        pending.entry.clear();
        pending.result = job->second->result;
        return pending.result;
    }
    try {
        ParserStatusManager::Instance().SetParserStatus(pending.rankId, ParserStatus::INIT);
    } catch (...) {
        if (inserted) {
            jobs.erase(job);
        }
        throw;
    }
    job->second = pending.entry.front();
    {
        std::lock_guard<std::mutex> queueLock(queueMutex);
        job->second->position = pending.entry.begin();
        // Preflight allocated the node before the import was committed.
        queue.splice(queue.end(), pending.entry);
    }
    wakeWorker.notify_one();
    return pending.result;
}

std::shared_future<std::string> NsysImportService::Import(
    const std::string &source, const std::string &rankId, const std::string &fileId, const Progress &progress) {
    auto pending = Prepare(source, rankId, fileId, true, progress);
    return pending ? Start(*pending) : std::shared_future<std::string>{};
}

// The worker never takes the service mutex. Drain it before releasing a pool or changing its rank mapping.
void NsysImportService::Stop(const std::string &rankId, Work &job) {
    auto &status = ParserStatusManager::Instance();
    status.SetTerminateStatus(rankId);
    {
        std::lock_guard<std::mutex> lock(queueMutex);
        if (job.position) {
            queue.erase(*job.position);
            job.position.reset();
            job.task(false);
        }
    }
    job.result.wait();
    DataBaseManager::Instance().ReleaseDatabaseByFileId(job.fileId);
    SliceCacheManager::Instance().InvalidateSliceSource(job.fileId, rankId);
    TrackInfoManager::Instance().RemoveFile(job.fileId, rankId);
    TrackInfoManager::Instance().RemoveFile(rankId, rankId);
    TraceTime::Instance().RemoveCard(rankId);
    status.ClearParserStatus(rankId);
}

bool NsysImportService::Remove(const std::string &rankId) {
    std::lock_guard<std::mutex> lock(mutex);
    auto job = jobs.find(rankId);
    if (job == jobs.end()) {
        return false;
    }
    Stop(job->first, *job->second);
    jobs.erase(job);
    return true;
}

void NsysImportService::Reset() {
    std::lock_guard<std::mutex> lock(mutex);
    for (const auto &job : jobs) {
        ParserStatusManager::Instance().SetTerminateStatus(job.first);
    }
    for (auto &job : jobs) {
        Stop(job.first, *job.second);
    }
    jobs.clear();
}

void NsysImportService::DeleteCache(const std::string &fileId) {
    std::lock_guard<std::mutex> lock(mutex);
    auto job = std::find_if(jobs.begin(), jobs.end(), [&](const auto &item) { return item.second->fileId == fileId; });
    if (job != jobs.end()) {
        Stop(job->first, *job->second);
        jobs.erase(job);
    }
    Collect(fileId);
}
} // namespace Dic::Module::Timeline

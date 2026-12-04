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

#include "WhatsNewStateStore.h"
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <limits>
#include <thread>
#include <vector>
#include "document.h"
#include "stringbuffer.h"
#include "writer.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <userenv.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <pwd.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace Dic::Module::Global {
namespace {
constexpr char STATE_FILE[] = "whats-new.json";
constexpr char LOCK_FILE[] = "whats-new.lock";
constexpr auto LOCK_TIMEOUT = std::chrono::milliseconds(1500);
// A persisted-state I/O budget, not a limit on the release compiler's numeric version grammar.
constexpr size_t MAX_STATE_BYTES = 1024 * 1024;
constexpr size_t VERSION_PARTS = 3;
using Path = std::filesystem::path;

WhatsNewStoreResult Failure(WhatsNewStoreError error = WhatsNewStoreError::IO) {
    return {WhatsNewState::MISSING, std::nullopt, error};
}

std::array<std::string_view, VERSION_PARTS> VersionParts(std::string_view version) {
    std::array<std::string_view, VERSION_PARTS> parts;
    for (auto &part : parts) {
        const size_t end = version.find('.');
        part = version.substr(0, end);
        version = end == std::string_view::npos ? std::string_view{} : version.substr(end + 1);
    }
    return parts;
}

int CompareNumericVersions(std::string_view left, std::string_view right) {
    const auto leftParts = VersionParts(left);
    const auto rightParts = VersionParts(right);
    for (size_t i = 0; i < VERSION_PARTS; ++i) {
        auto leftPart = leftParts[i];
        auto rightPart = rightParts[i];
        while (leftPart.size() > 1 && leftPart.front() == '0') {
            leftPart.remove_prefix(1);
        }
        while (rightPart.size() > 1 && rightPart.front() == '0') {
            rightPart.remove_prefix(1);
        }
        if (leftPart.size() != rightPart.size()) {
            return leftPart.size() > rightPart.size() ? 1 : -1;
        }
        if (leftPart != rightPart) {
            return leftPart > rightPart ? 1 : -1;
        }
    }
    return 0;
}

#ifdef _WIN32
using NativeFile = HANDLE;
const NativeFile INVALID_FILE = INVALID_HANDLE_VALUE;
#else
using NativeFile = int;
constexpr NativeFile INVALID_FILE = -1;
#endif

class FileHandle {
  public:
    explicit FileHandle(NativeFile value = INVALID_FILE) : value(value) {}
    ~FileHandle() { Close(); }
    FileHandle(const FileHandle &) = delete;
    FileHandle &operator=(const FileHandle &) = delete;
    NativeFile Get() const { return value; }
    bool Close() {
        if (value == INVALID_FILE) {
            return true;
        }
        const auto previous = value;
        value = INVALID_FILE;
#ifdef _WIN32
        return CloseHandle(previous) != 0;
#else
        return close(previous) == 0;
#endif
    }
    void Reset(NativeFile next) {
        Close();
        value = next;
    }

  private:
    NativeFile value;
};

bool SafeHandle(NativeFile file, bool directory) {
#ifdef _WIN32
    BY_HANDLE_FILE_INFORMATION info{};
    return file != INVALID_FILE && GetFileInformationByHandle(file, &info) &&
        !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
        !!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory && (directory || info.nNumberOfLinks == 1);
#else
    struct stat info{};
    if (file == INVALID_FILE || fstat(file, &info) != 0 ||
        (directory ? !S_ISDIR(info.st_mode) : !S_ISREG(info.st_mode))) {
        return false;
    }
    // Match the project's owner/world-write policy, including the root-user exception.
    return (directory || info.st_nlink == 1) &&
        (geteuid() == 0 || (info.st_uid == geteuid() && !(info.st_mode & S_IWOTH)));
#endif
}

Path UserHome() {
#ifdef _WIN32
    HANDLE tokenValue = INVALID_FILE;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &tokenValue)) {
        return {};
    }
    FileHandle token(tokenValue);
    DWORD length = 0;
    GetUserProfileDirectoryW(token.Get(), nullptr, &length);
    if (length == 0) {
        return {};
    }
    std::vector<wchar_t> buffer(length);
    if (!GetUserProfileDirectoryW(token.Get(), buffer.data(), &length)) {
        return {};
    }
    return Path(buffer.data());
#else
    long suggested = sysconf(_SC_GETPW_R_SIZE_MAX);
    std::vector<char> buffer(suggested > 0 ? static_cast<size_t>(suggested) : 16384);
    struct passwd entry{};
    struct passwd *result = nullptr;
    int error;
    while ((error = getpwuid_r(geteuid(), &entry, buffer.data(), buffer.size(), &result)) == ERANGE) {
        buffer.resize(buffer.size() * 2);
    }
    if (error != 0 || result == nullptr || entry.pw_dir == nullptr) {
        return {};
    }
    return Path(entry.pw_dir);
#endif
}

class StoreDirectory {
  public:
    bool Open(const Path &home) {
        if (home.empty() || !home.is_absolute()) {
            return false;
        }
#ifdef _WIN32
        path = home;
        if (!OpenDirectory(homeHandle, false)) {
            return false;
        }
        path /= ".mindstudio_insight";
        if (!OpenDirectory(productHandle, true)) {
            return false;
        }
        path /= "onboarding";
        return OpenDirectory(directoryHandle, true);
#else
        FileHandle current(open(home.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!SafeHandle(current.Get(), true)) {
            return false;
        }
        for (const char *child : {".mindstudio_insight", "onboarding"}) {
            const bool created = mkdirat(current.Get(), child, S_IRWXU) == 0;
            if ((!created && errno != EEXIST) || (created && fsync(current.Get()) != 0)) {
                return false;
            }
            NativeFile next = openat(current.Get(), child, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            current.Reset(next);
            if (!SafeHandle(current.Get(), true)) {
                return false;
            }
        }
        directoryHandle.Reset(fcntl(current.Get(), F_DUPFD_CLOEXEC, 0));
        return directoryHandle.Get() != INVALID_FILE;
#endif
    }

    NativeFile OpenFile(const char *name, bool create, bool exclusive = false) const {
#ifdef _WIN32
        const DWORD disposition = exclusive ? CREATE_NEW : (create ? OPEN_ALWAYS : OPEN_EXISTING);
        const DWORD sharing = FILE_SHARE_READ | FILE_SHARE_WRITE | (create ? 0 : FILE_SHARE_DELETE);
        return CreateFileW((path / name).c_str(), create ? GENERIC_READ | GENERIC_WRITE : GENERIC_READ, sharing,
            nullptr, disposition, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
#else
        int flags = (create ? O_RDWR | O_CREAT : O_RDONLY) | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK;
        if (exclusive) {
            flags |= O_EXCL;
        }
        return openat(directoryHandle.Get(), name, flags, S_IRUSR | S_IWUSR);
#endif
    }

    bool Replace(const char *temp) const {
#ifdef _WIN32
        const auto source = path / temp;
        const auto target = path / STATE_FILE;
        // ReplaceFile preserves delete-sharing readers; MoveFileEx(REPLACE_EXISTING) can reject them.
        if (ReplaceFileW(target.c_str(), source.c_str(), nullptr, 0, nullptr, nullptr)) {
            return true;
        }
        if (GetLastError() != ERROR_FILE_NOT_FOUND) {
            return false;
        }
        // The missing-file case must not overwrite a destination created outside our lock.
        return MoveFileExW(source.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH) != 0;
#else
        return renameat(directoryHandle.Get(), temp, directoryHandle.Get(), STATE_FILE) == 0 &&
            fsync(directoryHandle.Get()) == 0;
#endif
    }

    void Remove(const char *name) const {
#ifdef _WIN32
        DeleteFileW((path / name).c_str());
#else
        unlinkat(directoryHandle.Get(), name, 0);
#endif
    }

  private:
    FileHandle directoryHandle;
#ifdef _WIN32
    Path path;
    // Denying delete sharing pins all owned directories while accessing their children.
    FileHandle homeHandle;
    FileHandle productHandle;
    bool OpenDirectory(FileHandle &handle, bool create) {
        if (create && !CreateDirectoryW(path.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) {
            return false;
        }
        handle.Reset(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        return SafeHandle(handle.Get(), true);
    }
#endif
};

class StateFileLock {
  public:
    bool Acquire(const StoreDirectory &directory) {
        handle.Reset(directory.OpenFile(LOCK_FILE, true));
        if (!SafeHandle(handle.Get(), false)) {
            return false;
        }
        const auto deadline = std::chrono::steady_clock::now() + LOCK_TIMEOUT;
        do {
#ifdef _WIN32
            OVERLAPPED overlapped{};
            if (LockFileEx(handle.Get(), LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped)) {
                return true;
            }
            if (GetLastError() != ERROR_LOCK_VIOLATION) {
                return false;
            }
#else
            if (flock(handle.Get(), LOCK_EX | LOCK_NB) == 0) {
                return true;
            }
            if (errno != EINTR && errno != EWOULDBLOCK && errno != EAGAIN) {
                return false;
            }
#endif
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        } while (std::chrono::steady_clock::now() < deadline);
        return false;
    }

  private:
    // Closing the OS handle releases the lock, including on process exit/crash.
    FileHandle handle;
};

bool MissingFile() {
#ifdef _WIN32
    return GetLastError() == ERROR_FILE_NOT_FOUND;
#else
    return errno == ENOENT;
#endif
}

bool ReadFile(NativeFile file, std::string &content) {
#ifdef _WIN32
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file, &size) || size.QuadPart < 0 ||
        static_cast<unsigned long long>(size.QuadPart) > MAX_STATE_BYTES) {
        return false;
    }
#else
    struct stat info{};
    if (fstat(file, &info) != 0 || info.st_size < 0 ||
        static_cast<unsigned long long>(info.st_size) > MAX_STATE_BYTES) {
        return false;
    }
#endif
    std::array<char, 4096> buffer{};
    for (;;) {
#ifdef _WIN32
        DWORD count = 0;
        if (!::ReadFile(file, buffer.data(), static_cast<DWORD>(buffer.size()), &count, nullptr)) {
            return false;
        }
#else
        const ssize_t count = read(file, buffer.data(), buffer.size());
        if (count < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
#endif
        if (count == 0) {
            return true;
        }
        if (static_cast<size_t>(count) > MAX_STATE_BYTES - content.size()) {
            return false;
        }
        content.append(buffer.data(), static_cast<size_t>(count));
    }
}

WhatsNewStoreResult ReadState(const StoreDirectory &directory) {
    FileHandle file(directory.OpenFile(STATE_FILE, false));
    if (file.Get() == INVALID_FILE) {
        return MissingFile() ? WhatsNewStoreResult{} : Failure();
    }
    std::string content;
    if (!SafeHandle(file.Get(), false) || !ReadFile(file.Get(), content)) {
        return Failure();
    }
    if (content.find('\0') != std::string::npos) {
        return {WhatsNewState::INVALID, std::nullopt, WhatsNewStoreError::NONE};
    }
    rapidjson::Document json;
    json.Parse<rapidjson::kParseValidateEncodingFlag | rapidjson::kParseIterativeFlag>(content.data(), content.size());
    if (json.HasParseError()) {
        return {WhatsNewState::INVALID, std::nullopt, WhatsNewStoreError::NONE};
    }
    if (!json.IsObject()) {
        return Failure(WhatsNewStoreError::UNKNOWN_SCHEMA);
    }
    // Ambiguous schema declarations must never be repaired by an older installation.
    size_t schemaCount = 0;
    size_t versionCount = 0;
    for (auto member = json.MemberBegin(); member != json.MemberEnd(); ++member) {
        const std::string_view key(member->name.GetString(), member->name.GetStringLength());
        schemaCount += key == "schemaVersion";
        versionCount += key == "highestShownVersion";
    }
    if (schemaCount != 1 || !json["schemaVersion"].IsInt() || json["schemaVersion"].GetInt() != 1) {
        return Failure(WhatsNewStoreError::UNKNOWN_SCHEMA);
    }
    if (versionCount != 1 || !json["highestShownVersion"].IsString()) {
        return {WhatsNewState::INVALID, std::nullopt, WhatsNewStoreError::NONE};
    }
    const auto &value = json["highestShownVersion"];
    std::string version(value.GetString(), value.GetStringLength());
    if (!WhatsNewStateStore::IsCanonicalVersion(version)) {
        return {WhatsNewState::INVALID, std::nullopt, WhatsNewStoreError::NONE};
    }
    return {WhatsNewState::READY, std::move(version), WhatsNewStoreError::NONE};
}

bool WriteFileAndSync(NativeFile file, const std::string &content) {
    size_t offset = 0;
    while (offset < content.size()) {
#ifdef _WIN32
        DWORD count = 0;
        const auto length = static_cast<DWORD>(
            std::min(content.size() - offset, static_cast<size_t>(std::numeric_limits<DWORD>::max())));
        if (!WriteFile(file, content.data() + offset, length, &count, nullptr) || count == 0) {
            return false;
        }
#else
        const ssize_t count = write(file, content.data() + offset, content.size() - offset);
        if (count < 0 && errno == EINTR) {
            continue;
        }
        if (count <= 0) {
            return false;
        }
#endif
        offset += static_cast<size_t>(count);
    }
#ifdef _WIN32
    return FlushFileBuffers(file) != 0;
#else
    return fsync(file) == 0;
#endif
}

bool WriteState(const StoreDirectory &directory, const std::string &version) {
    // The fixed filename is never opened for truncation, even when repairing invalid JSON.
    if (version.size() > MAX_STATE_BYTES) {
        return false;
    }
    rapidjson::StringBuffer buffer;
    rapidjson::Writer<rapidjson::StringBuffer> writer(buffer);
    writer.StartObject();
    writer.Key("schemaVersion");
    writer.Int(1);
    writer.Key("highestShownVersion");
    writer.String(version.data(), static_cast<rapidjson::SizeType>(version.size()));
    writer.EndObject();
    if (buffer.GetSize() > MAX_STATE_BYTES) {
        return false;
    }
    static std::atomic<uint64_t> sequence{0};
#ifdef _WIN32
    const auto processId = GetCurrentProcessId();
#else
    const auto processId = getpid();
#endif
    for (size_t attempt = 0; attempt < 64; ++attempt) {
        const std::string name =
            ".whats-new." + std::to_string(processId) + "." + std::to_string(sequence.fetch_add(1)) + ".tmp";
        FileHandle temp(directory.OpenFile(name.c_str(), true, true));
        if (temp.Get() == INVALID_FILE) {
#ifdef _WIN32
            if (GetLastError() == ERROR_FILE_EXISTS || GetLastError() == ERROR_ALREADY_EXISTS) {
#else
            if (errno == EEXIST) {
#endif
                continue;
            }
            return false;
        }
        const bool written = SafeHandle(temp.Get(), false) && WriteFileAndSync(temp.Get(), buffer.GetString());
        const bool closed = temp.Close();
        const bool replaced = written && closed && directory.Replace(name.c_str());
        if (!replaced) {
            directory.Remove(name.c_str());
        }
        return replaced;
    }
    return false;
}
} // namespace

WhatsNewStateStore::WhatsNewStateStore() : home(UserHome()) {}

WhatsNewStateStore::WhatsNewStateStore(Path home) : home(std::move(home)) {}

bool WhatsNewStateStore::IsCanonicalVersion(std::string_view version) {
    size_t count = 0;
    while (!version.empty()) {
        const size_t end = version.find('.');
        const auto part = version.substr(0, end);
        if (part.empty() || (part.size() > 1 && part.front() == '0') ||
            !std::all_of(part.begin(), part.end(), [](char digit) { return digit >= '0' && digit <= '9'; })) {
            return false;
        }
        ++count;
        if (end == std::string_view::npos) {
            return count == VERSION_PARTS;
        }
        version.remove_prefix(end + 1);
    }
    return false;
}

int WhatsNewStateStore::CompareVersions(std::string_view left, std::string_view right) {
    return CompareNumericVersions(left, right);
}

const char *WhatsNewStateStore::ErrorMessage(WhatsNewStoreError error) {
    switch (error) {
    case WhatsNewStoreError::NONE:
        return "";
    case WhatsNewStoreError::IO:
        return "What's New state storage is unavailable.";
    case WhatsNewStoreError::UNKNOWN_SCHEMA:
        return "What's New state schema is unsupported.";
    case WhatsNewStoreError::INVALID_PARAMS:
        return "Invalid What's New state parameters.";
    }
    return "What's New state storage is unavailable.";
}

WhatsNewStoreResult WhatsNewStateStore::Get() const { return Access(std::nullopt); }

WhatsNewStoreResult WhatsNewStateStore::Merge(const std::string &version) const {
    if (!IsCanonicalVersion(version)) {
        return Failure(WhatsNewStoreError::INVALID_PARAMS);
    }
    return Access(version);
}

WhatsNewStoreResult WhatsNewStateStore::Access(const std::optional<std::string> &version) const {
    try {
        StoreDirectory directory;
        StateFileLock lock;
        if (!directory.Open(home) || !lock.Acquire(directory)) {
            return Failure();
        }
        auto state = ReadState(directory);
        if (state.error != WhatsNewStoreError::NONE || !version.has_value()) {
            return state;
        }
        if (state.state == WhatsNewState::READY && CompareVersions(*version, *state.highestShownVersion) <= 0) {
            return state;
        }
        if (!WriteState(directory, *version)) {
            return Failure();
        }
        return {WhatsNewState::READY, version, WhatsNewStoreError::NONE};
    } catch (const std::exception &) {
        return Failure();
    }
}
} // namespace Dic::Module::Global

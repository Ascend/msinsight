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

#ifndef DIC_WHATS_NEW_STATE_STORE_H
#define DIC_WHATS_NEW_STATE_STORE_H

#include <filesystem>
#include <optional>
#include <string>
#include <string_view>

namespace Dic::Module::Global {
enum class WhatsNewState { MISSING, INVALID, READY };
enum class WhatsNewStoreError { NONE, IO, UNKNOWN_SCHEMA, INVALID_PARAMS };

struct WhatsNewStoreResult {
    WhatsNewState state = WhatsNewState::MISSING;
    std::optional<std::string> highestShownVersion;
    WhatsNewStoreError error = WhatsNewStoreError::NONE;
};

class WhatsNewStateStore {
  public:
    WhatsNewStateStore();
    // The injected home is for tests only; callers cannot choose a path over the protocol.
    explicit WhatsNewStateStore(std::filesystem::path home);
    WhatsNewStoreResult Get() const;
    WhatsNewStoreResult Merge(const std::string &version) const;
    static bool IsCanonicalVersion(std::string_view version);
    // Compare three numeric components without integer conversion; leading zeroes compare equally.
    static int CompareVersions(std::string_view left, std::string_view right);
    static const char *ErrorMessage(WhatsNewStoreError error);

  private:
    std::filesystem::path home;
    WhatsNewStoreResult Access(const std::optional<std::string> &version) const;
};
} // namespace Dic::Module::Global

#endif // DIC_WHATS_NEW_STATE_STORE_H

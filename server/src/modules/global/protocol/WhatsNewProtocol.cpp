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

#include "WhatsNewProtocol.h"
#include <string_view>

namespace Dic::Protocol {
namespace {
bool SetStateRequestBaseInfo(Request &request, const json_t &json) {
    const auto matches = [&](const char *key, std::string_view expected) {
        return json.HasMember(key) && json[key].IsString() &&
            std::string_view(json[key].GetString(), json[key].GetStringLength()) == expected;
    };
    if (!json.IsObject() || !json.HasMember("id") || !json["id"].IsUint() || !matches("type", "request") ||
        !matches("moduleName", MODULE_GLOBAL) || !matches("command", request.command) || !json.HasMember("params")) {
        return false;
    }
    request.id = json["id"].GetUint();
    request.type = ProtocolMessage::Type::REQUEST;
    request.moduleName = MODULE_GLOBAL;
    if (json.HasMember("resultCallbackId")) {
        if (!json["resultCallbackId"].IsInt()) {
            return false;
        }
        request.resultCallbackId = json["resultCallbackId"].GetInt();
    }
    return true;
}
} // namespace

std::unique_ptr<Request> WhatsNewStateGetRequest::FromJson(const json_t &json, std::string &error) {
    auto request = std::make_unique<WhatsNewStateGetRequest>();
    if (!SetStateRequestBaseInfo(*request, json)) {
        error = "Invalid What's New request envelope.";
        return nullptr;
    }
    request->validParams = json["params"].IsObject() && json["params"].MemberCount() == 0;
    return request;
}

std::unique_ptr<Request> WhatsNewStateMergeRequest::FromJson(const json_t &json, std::string &error) {
    auto request = std::make_unique<WhatsNewStateMergeRequest>();
    if (!SetStateRequestBaseInfo(*request, json)) {
        error = "Invalid What's New request envelope.";
        return nullptr;
    }
    const auto &params = json["params"];
    if (params.IsObject() && params.MemberCount() == 1 && params.HasMember("version") && params["version"].IsString()) {
        const auto &value = params["version"];
        std::string version(value.GetString(), value.GetStringLength());
        if (Module::Global::WhatsNewStateStore::IsCanonicalVersion(version)) {
            request->version = std::move(version);
        }
    }
    return request;
}

std::optional<document_t> WhatsNewStateResponse::ToJson() const {
    document_t json(kObjectType);
    ProtocolUtil::SetResponseJsonBaseInfo(*this, json);
    if (!result) {
        return std::optional<document_t>{std::move(json)};
    }
    auto &allocator = json.GetAllocator();
    const char *state = "missing";
    switch (body.state) {
    case Module::Global::WhatsNewState::MISSING:
        break;
    case Module::Global::WhatsNewState::INVALID:
        state = "invalid";
        break;
    case Module::Global::WhatsNewState::READY:
        state = "ready";
        break;
    }
    json_t value(kObjectType);
    value.AddMember("state", json_t().SetString(state, allocator), allocator);
    json_t version(kNullType);
    if (body.highestShownVersion.has_value()) {
        version.SetString(body.highestShownVersion->data(),
            static_cast<rapidjson::SizeType>(body.highestShownVersion->size()), allocator);
    }
    value.AddMember("highestShownVersion", version, allocator);
    json.AddMember("body", value, allocator);
    return std::optional<document_t>{std::move(json)};
}
} // namespace Dic::Protocol

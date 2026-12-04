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

#include <gtest/gtest.h>
#include "WhatsNewProtocol.h"

namespace {
using namespace Dic;
using namespace Dic::Protocol;
using namespace Dic::Module::Global;

document_t Envelope(const std::string &command, const std::string &params) {
    document_t json;
    const std::string content =
        R"({"id":71,"type":"request","moduleName":"global","command":")" + command + R"(","params":)" + params + "}";
    json.Parse(content.data(), content.size());
    return json;
}

TEST(WhatsNewProtocolTest, GetAcceptsEmptyParamsAndPreservesRequestIdentity) {
    auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, "{}");
    std::string error;
    auto base = WhatsNewStateGetRequest::FromJson(json, error);
    ASSERT_NE(base, nullptr);
    const auto *request = dynamic_cast<WhatsNewStateGetRequest *>(base.get());
    ASSERT_NE(request, nullptr);
    EXPECT_TRUE(request->validParams);
    EXPECT_EQ(request->id, 71U);
    EXPECT_EQ(request->command, REQ_RES_WHATS_NEW_STATE_GET);
    EXPECT_EQ(request->moduleName, "global");
    EXPECT_TRUE(error.empty());
}

TEST(WhatsNewProtocolTest, OptionalCallbackIsParsedWithoutDereferencingAnEmptyOptional) {
    auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, "{}");
    json.AddMember("resultCallbackId", 9, json.GetAllocator());
    std::string error;
    auto request = WhatsNewStateGetRequest::FromJson(json, error);
    ASSERT_NE(request, nullptr);
    ASSERT_TRUE(request->resultCallbackId.has_value());
    EXPECT_EQ(*request->resultCallbackId, 9);
}

TEST(WhatsNewProtocolTest, RejectsIncorrectEnvelopeFieldTypesAndEmbeddedNulls) {
    for (const auto *replacement : {R"("71")", "-1", "1.5"}) {
        auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, "{}");
        document_t value;
        value.Parse(replacement);
        json["id"].CopyFrom(value, json.GetAllocator());
        std::string error;
        EXPECT_EQ(WhatsNewStateGetRequest::FromJson(json, error), nullptr);
    }
    for (const auto *field : {"type", "moduleName", "command"}) {
        auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, "{}");
        std::string invalid = json[field].GetString();
        invalid.push_back('\0');
        invalid += "trailing";
        json[field].SetString(invalid.data(), static_cast<rapidjson::SizeType>(invalid.size()), json.GetAllocator());
        std::string error;
        EXPECT_EQ(WhatsNewStateGetRequest::FromJson(json, error), nullptr);
    }
    auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, "{}");
    json.AddMember("resultCallbackId", true, json.GetAllocator());
    std::string error;
    EXPECT_EQ(WhatsNewStateGetRequest::FromJson(json, error), nullptr);
}

TEST(WhatsNewProtocolTest, GetRejectsBusinessAndPathParameters) {
    for (const auto &params : {R"({"path":"elsewhere"})", R"({"projectName":"project"})", "[]", "1"}) {
        auto json = Envelope(REQ_RES_WHATS_NEW_STATE_GET, params);
        std::string error;
        auto base = WhatsNewStateGetRequest::FromJson(json, error);
        ASSERT_NE(base, nullptr);
        const auto *request = dynamic_cast<WhatsNewStateGetRequest *>(base.get());
        ASSERT_NE(request, nullptr);
        // Preserve the typed request so the handler can send a normal error response.
        EXPECT_FALSE(request->validParams);
    }
}

TEST(WhatsNewProtocolTest, MergeAcceptsCanonicalVersionWithoutArtificialLengthLimit) {
    for (const auto &version :
        {"26.3.0", "0.0.0", "999999999999999999999999999999999999999999999999999999999999999999999.2.0"}) {
        auto json = Envelope(REQ_RES_WHATS_NEW_STATE_MERGE, std::string(R"({"version":")") + version + R"("})");
        std::string error;
        auto base = WhatsNewStateMergeRequest::FromJson(json, error);
        ASSERT_NE(base, nullptr);
        const auto *request = dynamic_cast<WhatsNewStateMergeRequest *>(base.get());
        ASSERT_NE(request, nullptr);
        ASSERT_TRUE(request->version.has_value());
        EXPECT_EQ(*request->version, version);
        EXPECT_EQ(request->id, 71);
    }
}

TEST(WhatsNewProtocolTest, MergeRejectsNonCanonicalVersionsAndAdditionalParameters) {
    for (const auto &params : {"{}", "[]", R"({"version":123})", R"({"version":"26.3"})", R"({"version":"V26.3.0"})",
             R"({"version":"26.3.0.beta"})", R"({"version":"026.3.0"})", R"({"version":"26.3.0","path":"elsewhere"})",
             R"({"version":"26.3.0","projectName":"x"})", R"({"version":"26.3.0","version":"27.0.0"})",
             R"({"version":"26.3.0\u0000x"})"}) {
        auto json = Envelope(REQ_RES_WHATS_NEW_STATE_MERGE, params);
        std::string error;
        auto base = WhatsNewStateMergeRequest::FromJson(json, error);
        ASSERT_NE(base, nullptr);
        const auto *request = dynamic_cast<WhatsNewStateMergeRequest *>(base.get());
        ASSERT_NE(request, nullptr);
        EXPECT_FALSE(request->version.has_value()) << params;
    }
}

TEST(WhatsNewProtocolTest, InvalidEnvelopeDoesNotReadArbitraryParams) {
    document_t json;
    json.SetArray();
    std::string error;
    EXPECT_EQ(WhatsNewStateMergeRequest::FromJson(json, error), nullptr);
    EXPECT_EQ(error, "Invalid What's New request envelope.");
}

TEST(WhatsNewProtocolTest, ReadyResponseHasExactlyTheAgreedBody) {
    WhatsNewStateResponse response(REQ_RES_WHATS_NEW_STATE_MERGE);
    response.result = true;
    response.requestId = 71;
    response.moduleName = "global";
    response.body = {WhatsNewState::READY, "26.3.0", WhatsNewStoreError::NONE};
    const auto json = response.ToJson();
    ASSERT_TRUE(json.has_value());
    EXPECT_EQ((*json)["requestId"].GetUint(), 71);
    EXPECT_TRUE((*json)["result"].GetBool());
    EXPECT_STREQ((*json)["command"].GetString(), "whatsNew/state/merge");
    const auto &body = (*json)["body"];
    EXPECT_EQ(body.MemberCount(), 2);
    EXPECT_STREQ(body["state"].GetString(), "ready");
    EXPECT_STREQ(body["highestShownVersion"].GetString(), "26.3.0");
}

TEST(WhatsNewProtocolTest, MissingAndInvalidResponsesHaveExplicitNullVersion) {
    for (const auto state : {WhatsNewState::MISSING, WhatsNewState::INVALID}) {
        WhatsNewStateResponse response(REQ_RES_WHATS_NEW_STATE_GET);
        response.result = true;
        response.body.state = state;
        const auto json = response.ToJson();
        ASSERT_TRUE(json.has_value());
        const auto &body = (*json)["body"];
        EXPECT_EQ(body.MemberCount(), 2);
        EXPECT_TRUE(body["highestShownVersion"].IsNull());
        EXPECT_STREQ(body["state"].GetString(), state == WhatsNewState::MISSING ? "missing" : "invalid");
    }
}

TEST(WhatsNewProtocolTest, FailureIsANormalSanitizedErrorNotASuccessfulMissingState) {
    for (const auto error :
        {WhatsNewStoreError::IO, WhatsNewStoreError::UNKNOWN_SCHEMA, WhatsNewStoreError::INVALID_PARAMS}) {
        WhatsNewStateResponse response(REQ_RES_WHATS_NEW_STATE_GET);
        response.result = false;
        response.error = ErrorMessage{9999, WhatsNewStateStore::ErrorMessage(error)};
        const auto json = response.ToJson();
        ASSERT_TRUE(json.has_value());
        EXPECT_FALSE((*json)["result"].GetBool());
        EXPECT_FALSE(json->HasMember("body"));
        ASSERT_TRUE(json->HasMember("error"));
        EXPECT_STREQ((*json)["error"]["message"].GetString(), WhatsNewStateStore::ErrorMessage(error));
    }
}
} // namespace

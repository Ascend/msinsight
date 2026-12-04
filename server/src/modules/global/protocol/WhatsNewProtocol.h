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

#ifndef DIC_WHATS_NEW_PROTOCOL_H
#define DIC_WHATS_NEW_PROTOCOL_H

#include "ProtocolUtil.h"
#include "ProtocolDefs.h"
#include "WhatsNewStateStore.h"

namespace Dic::Protocol {
struct WhatsNewStateGetRequest : public Request {
    WhatsNewStateGetRequest() : Request(REQ_RES_WHATS_NEW_STATE_GET) {}
    bool validParams = false;
    static std::unique_ptr<Request> FromJson(const json_t &json, std::string &error);
};

struct WhatsNewStateMergeRequest : public Request {
    WhatsNewStateMergeRequest() : Request(REQ_RES_WHATS_NEW_STATE_MERGE) {}
    std::optional<std::string> version;
    static std::unique_ptr<Request> FromJson(const json_t &json, std::string &error);
};

struct WhatsNewStateResponse : public JsonResponse {
    explicit WhatsNewStateResponse(const std::string &command) : JsonResponse(command) {}
    Module::Global::WhatsNewStoreResult body;
    std::optional<document_t> ToJson() const override;
};
} // namespace Dic::Protocol

#endif // DIC_WHATS_NEW_PROTOCOL_H

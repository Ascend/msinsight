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

#include "WhatsNewStateHandler.h"
#include "WhatsNewProtocol.h"

namespace Dic::Module::Global {
bool WhatsNewStateHandler::HandleRequest(std::unique_ptr<Protocol::Request> request) {
    auto response = std::make_unique<Protocol::WhatsNewStateResponse>(request->command);
    SetBaseResponse(*request, *response);
    response->body.error = WhatsNewStoreError::INVALID_PARAMS;
    if (const auto *get = dynamic_cast<const Protocol::WhatsNewStateGetRequest *>(request.get())) {
        if (get->validParams) {
            response->body = store.Get();
        }
    } else if (const auto *merge = dynamic_cast<const Protocol::WhatsNewStateMergeRequest *>(request.get())) {
        if (merge->version.has_value()) {
            response->body = store.Merge(*merge->version);
        }
    }
    const auto error = response->body.error;
    SendResponse(std::move(response), error == WhatsNewStoreError::NONE, WhatsNewStateStore::ErrorMessage(error));
    return error == WhatsNewStoreError::NONE;
}
} // namespace Dic::Module::Global

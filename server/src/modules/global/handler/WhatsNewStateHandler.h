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

#ifndef DIC_WHATS_NEW_STATE_HANDLER_H
#define DIC_WHATS_NEW_STATE_HANDLER_H

#include "GlobalHandler.h"
#include "WhatsNewStateStore.h"

namespace Dic::Module::Global {
class WhatsNewStateHandler : public GlobalHandler {
  public:
    explicit WhatsNewStateHandler(const std::string &requestCommand) { command = requestCommand; }
    bool HandleRequest(std::unique_ptr<Protocol::Request> request) override;

  private:
    WhatsNewStateStore store;
};
} // namespace Dic::Module::Global

#endif // DIC_WHATS_NEW_STATE_HANDLER_H

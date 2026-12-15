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
import type { MemoryContext } from '../common/shared/state/MemoryContext';
import type { MemScopeState } from './MemScopeState';
// Structural view of the compatibility session: common state plus this feature's fields only.
export interface MemScopeContext extends MemoryContext, MemScopeState {

}

// The previous thread's options can still be visible before React starts the next request.
export const createFunctionContextKey = (session: MemScopeContext): string => JSON.stringify([
    session.fileHash, session.module, session.deviceId, session.eventType, session.threadId, session.allowTrim,
]);

export const isFunctionDataReady = (session: MemScopeContext): boolean =>
    !session.loadingFunc && session.loadedFuncContextKey === createFunctionContextKey(session);

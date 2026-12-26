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

export const WORKSPACE_GUTTER_PARAM = 'workspaceGutter';
export const WORKSPACE_GUTTER_ATTRIBUTE = 'data-workspace-gutter';

export function hasWorkspaceGutter(): boolean {
    if (window.parent === window) return false;
    if (new URLSearchParams(window.location.search).get(WORKSPACE_GUTTER_PARAM) === '1') return true;
    // VS Code writes module HTML into a same-origin about:blank iframe.
    return window.frameElement?.parentElement?.hasAttribute(WORKSPACE_GUTTER_ATTRIBUTE) === true;
}

// 模块默认保留右内边距，只有框架提供分栏间距时才移除。
export function syncWorkspaceGutter(event: MessageEvent): void {
    const external = event.data?.body?.externalGutter;
    if (event.source !== window.parent || typeof external !== 'boolean') return;
    document.documentElement.style.setProperty('--mi-workspace-padding-right', external ? '0px' : '');
}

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

import React, { type ReactNode } from 'react';
import { hasWorkspaceGutter } from '../../utils/workspaceGutter';

interface LayoutProps {
    children: ReactNode;
    padding?: number | string;
}
export const Layout: React.FC<LayoutProps> = ({ padding, children }): JSX.Element => {
    return (
        <div className={hasWorkspaceGutter() ? 'mi-page-viewport embedded' : 'mi-page-viewport'}>
            <div className="mi-page">
                <div className="mi-page-content" style={{ padding }}>
                    {children}
                </div>
            </div>
        </div>
    );
};

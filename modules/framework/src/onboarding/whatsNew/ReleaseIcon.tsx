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
import React from 'react';

const paths = {
    close: 'm5 5 14 14M19 5 5 19',
    windowClose: 'm3.5 3.5 9 9m0-9-9 9',
    dockClose: 'm4 4 8 8m0-8-8 8',
    minimize: 'M2 10h2a2 2 0 0 1 2 2v2m5-9L7 9m0-3v3h3',
    expand: 'M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7',
    plus: 'M3 12h18M12 3v18',
    minus: 'M3 12h18',
    external: 'M7 3H3v10h10V9M9 2h5v5m0-5L7 9',
    locate: 'M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3',
    play: 'M8 4v16l12-8z',
    pause: 'M7 5h3v14H7zm7 0h3v14h-3z',
    sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
    muted: 'M4 9v6h4l5 4V5L8 9zm13 1 4 4m0-4-4 4',
    rocket: 'M12 2.5c-2.9 2.5-4.7 5.5-4.7 8.7v5.6h9.4v-5.6c0-3.2-1.8-6.2-4.7-8.7zM7.3 12.5c-2.4 1.5-3.8 3.6-4 6h4m9.4-6c2.4 1.5 3.8 3.6 4 6h-4M9.5 19.5c.4 1.2 1.3 2 2.5 2.5 1.2-.5 2.1-1.3 2.5-2.5',
};

export function ReleaseIcon({ name }: { name: keyof typeof paths }): JSX.Element {
    const compactViewBox = name === 'windowClose' || name === 'dockClose' || name === 'minimize' || name === 'external';
    const filled = name === 'play' || name === 'pause';
    const strokeWidth = name === 'sound' || name === 'muted' ? 1.7 : 1.8;
    return <svg viewBox={compactViewBox ? '0 0 16 16' : '0 0 24 24'} aria-hidden="true"
        fill={filled ? 'currentColor' : 'none'} stroke={filled ? 'none' : 'currentColor'}
        strokeWidth={filled ? undefined : strokeWidth} strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[name]} />
        {name === 'minimize' && <rect x="2" y="2" width="12" height="12" rx="2" />}
        {name === 'locate' && <circle cx="12" cy="12" r="5.5" />}
        {name === 'rocket' && <circle cx="12" cy="10" r="1.25" />}
    </svg>;
}

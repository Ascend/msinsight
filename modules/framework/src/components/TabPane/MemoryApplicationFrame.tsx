/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React from 'react';
import { getMemoryApplicationSrc, type MemoryApplicationName } from '../../moduleConfig';

interface Props {
    application: MemoryApplicationName;
    visible: boolean;
    attributes?: React.IframeHTMLAttributes<HTMLIFrameElement>;
    onLoad: React.ReactEventHandler<HTMLIFrameElement>;
}

export const MemoryApplicationFrame = ({ application, visible, attributes, onLoad }: Props): React.ReactElement =>
    <iframe {...attributes} key={application} id={application} name={application}
        title={application} style={{ display: visible ? 'block' : 'none' }} data-memory-application={application}
        onLoad={onLoad} src={getMemoryApplicationSrc(application)} />;

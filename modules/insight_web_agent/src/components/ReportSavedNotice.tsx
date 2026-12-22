/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React, { useEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { CheckCircleFilled, CloseOutlined, FolderOpenOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { revealReport } from '../bridge/reportSave';
import { showMessage } from './feedback/showMessage';

const Notice = styled.span`
    position: absolute; top: calc(100% + 8px); right: 20px; z-index: 1;
    display: grid; grid-template-columns: 18px minmax(0, 1fr) 24px; gap: 4px 10px;
    width: min(336px, calc(100% - 40px)); padding: 14px 12px 14px 16px;
    border: 1px solid ${p => p.theme.borderColor}; border-radius: 10px;
    background: ${p => p.theme.bgColorLight}; box-shadow: ${p => p.theme.boxShadowLight};
    color: ${p => p.theme.textColorPrimary}; font-size: 13px; line-height: 22px;
    .saved-icon { align-self: center; font-size: 17px; color: ${p => p.theme.successColor}; }
    .saved-name { grid-column: 2 / -1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
        color: ${p => p.theme.textColorSecondary}; font-size: 12px; line-height: 18px; }
    .saved-dismiss { display: grid; place-items: center; height: 24px; border: 0; padding: 0;
        background: transparent; color: ${p => p.theme.textColorSecondary}; }
    .saved-dismiss:hover { background: ${p => p.theme.bgColor}; color: ${p => p.theme.textColorPrimary}; }
    .saved-folder { grid-column: 2 / -1; justify-self: start; display: inline-flex; align-items: center;
        gap: 6px; margin-top: 6px; line-height: 16px; color: ${p => p.theme.primaryColor}; }
    .saved-folder .anticon { font-size: 14px; }
`;

export const ReportSavedNotice = ({ path, onDismiss }: { path: string; onDismiss: () => void }): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const remaining = useRef(8000);
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const paused = hovered || focused;
    const filename = path.slice(path.lastIndexOf(path.startsWith('/') ? '/' : '\\') + 1);

    useEffect(() => {
        if (paused) return undefined;
        const started = performance.now();
        const timer = window.setTimeout(onDismiss, remaining.current);
        return () => {
            window.clearTimeout(timer);
            remaining.current -= performance.now() - started;
        };
    }, [paused, onDismiss]);

    const openFolder = (): void => {
        try {
            revealReport(path);
        } catch {
            showMessage('error', t('reportOpenFolderFailed', { path }));
        }
        onDismiss();
    };

    return <Notice role="status" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyDown={event => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                onDismiss();
            }
        }}>
        <CheckCircleFilled className="saved-icon" aria-hidden="true" />
        <strong>{t('reportExportSaved')}</strong>
        <button className="saved-dismiss" type="button" aria-label={t('dismiss')} onClick={onDismiss}>
            <CloseOutlined aria-hidden="true" />
        </button>
        <bdi className="saved-name" title={path}>{filename}</bdi>
        <button className="saved-folder" type="button" onClick={openFolder}>
            <FolderOpenOutlined aria-hidden="true" />{t('reportOpenFolder')}
        </button>
    </Notice>;
};

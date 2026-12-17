/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { useTheme } from '@emotion/react';
import { useTranslation } from 'react-i18next';
import { Dropdown } from 'antd';
import { copyToClipboard, isMac } from '@insight/lib/utils';
import { requestHostOpenLink } from '../../connection';
import { showMessage } from '../feedback/showMessage';
import './LinkContextMenu.css';

interface LinkContextMenuProps {
    url: string;
    kind: 'citation' | 'web';
    children: React.ReactElement;
    onOpenChange?: (open: boolean) => void;
}

export function LinkContextMenu({ url, kind, children, onOpenChange }: LinkContextMenuProps): JSX.Element {
    const { t } = useTranslation('insightWebAgent');
    const { mode } = useTheme();
    const menuClass = `bot-link-menu${isMac ? ' bot-link-menu-mac' : ''}${mode === 'dark' ? ' bot-link-menu-dark' : ''}`;
    return <Dropdown trigger={['contextMenu']} onOpenChange={onOpenChange} overlayClassName={menuClass} menu={{
        items: [
            { key: 'open', label: t('openInExternalBrowser') },
            { key: 'copy', label: t('copyLinkAddress') },
        ],
        onClick: ({ key }) => {
            // Ant Design does not emit onOpenChange when an item closes the menu.
            onOpenChange?.(false);
            if (key === 'copy') void copyToClipboard(url);
            if (key !== 'open') return;
            const request = requestHostOpenLink(url, kind);
            if (!request) {
                window.open(url, '_blank', 'noopener,noreferrer');
                return;
            }
            // A host rejection must never fall back to unvalidated browser navigation.
            void request.then(accepted => {
                if (!accepted) showMessage('error', t('linkOpenFailed'));
            });
        },
    }}>
        {children}
    </Dropdown>;
}

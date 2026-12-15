import React from 'react';
import styled from '@emotion/styled';
import { ExclamationCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

const Notice = styled.div`
    min-width: 0; padding: 6px 2px; color: ${p => p.theme.textColorSecondary};
    > div { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    button { border: 0; background: transparent; color: ${p => p.theme.primaryColor}; padding: 3px 5px; cursor: pointer; }
    button:hover { text-decoration: underline; }
    details { margin-top: 4px; font-size: 12px; overflow-wrap: anywhere; white-space: pre-line; }
    summary { cursor: pointer; }
`;

export const InlineRetry = ({ label, reason, retry }: { label: string; reason?: string; retry: () => void }): React.ReactElement => {
    const { t } = useTranslation('leaks');
    return <Notice>
        <div><ExclamationCircleOutlined /><span role="alert">{label}</span>
            <button type="button" onClick={retry}><ReloadOutlined /> {t('snapshotComparison.refresh')}</button></div>
        {reason && <details><summary>{t('snapshotComparison.errorDetails')}</summary>{reason}</details>}
    </Notice>;
};

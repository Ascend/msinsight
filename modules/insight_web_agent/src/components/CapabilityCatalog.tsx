/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import styled from '@emotion/styled';
import { Modal } from 'antd';
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AvailableCapability } from '../types';

const Catalog = styled.div(({ theme }) => ({
    color: theme.textColorPrimary,
    maxHeight: '60vh',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
    'h3, code': { color: theme.textColorPrimary },
    'h3': { fontSize: 14, margin: '16px 0 4px' },
    'ul': { margin: 0, padding: 0, listStyle: 'none' },
    'li': { padding: '10px 0', borderTop: `1px solid ${theme.borderColor}` },
    'p': { margin: '4px 0 0', color: theme.textColorSecondary },
    'code': { fontSize: 13, fontWeight: 600 },
}));

interface CatalogProps {
    capabilities: AvailableCapability[];
    onClose: () => void;
}

const descriptions = new Map([
    ['msinsight', 'capabilityPage'],
    ['create_action', 'capabilityCreateAction'],
    ['rag_retrieve', 'capabilityRetrieve'],
    ['publish_report', 'capabilityReport'],
    ['list_imported_data', 'capabilityImportedData'],
    ['get_view_data_mapping', 'capabilityViewDataMapping'],
    ['query_imported_sqlite', 'capabilityQueryImportedSqlite'],
    ['read_imported_file', 'capabilityReadImportedFile'],
    ['pt_snap', 'capabilitySnapshot'],
    ['msprof-mcp', 'capabilityMsprof'],
]);

export const CapabilityCatalog = ({ capabilities, onClose }: CatalogProps): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    const groups = [
        { kind: 'tool', label: t('capabilityBuiltinTools') },
        { kind: 'cli', label: t('capabilityCli') },
        { kind: 'mcp', label: t('capabilityBuiltinMcp') },
    ];

    return <Modal footer={null} onCancel={onClose} open title={t('capabilityCenter')} width={620}>
        <Catalog>
            {groups.map(({ kind, label }) => {
                const items = capabilities.filter(item => (item.kind ?? 'tool') === kind);
                return <section key={kind} aria-label={label}>
                    <h3>{label}</h3>
                    {items.length === 0 && <p>{t('noAvailableCapabilities')}</p>}
                    <ul>
                        {items.map(item => {
                            const key = descriptions.get(item.name);
                            const description = key ? t(key) : item.description;
                            return <li key={item.name}>
                                <code>{item.name}</code>
                                {description && <p>{description}</p>}
                            </li>;
                        })}
                    </ul>
                </section>;
            })}
        </Catalog>
    </Modal>;
};

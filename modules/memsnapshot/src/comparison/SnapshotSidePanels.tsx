import React from 'react';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { ComparisonSplit } from './ComparisonSplit';
import { SnapshotRoleBadge } from './SnapshotChartCard';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

const Panel = styled.section`
    container: snapshot-side / inline-size;
    min-width: 0;
    padding: 6px 8px;
    @media (max-width: 1000px) { padding: 3px 4px; }
    border: 1px solid ${props => props.theme.borderColorLighter};
    border-radius: 6px;

    > header {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px 10px;
        margin-bottom: 10px;
        padding-bottom: 8px;
        border-bottom: 1px solid ${props => props.theme.borderColor};
    }
`;

export const SnapshotSidePanels = ({ a, b, render, inlineIdentity = false }: {
    a: SnapshotComparisonSide;
    b: SnapshotComparisonSide;
    inlineIdentity?: boolean;
    render: (side: SnapshotComparisonSide, identity?: React.ReactElement) => React.ReactNode;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const panel = (side: SnapshotComparisonSide): React.ReactElement => (
        <Panel data-detail-column aria-label={`${t(side.role === 'A' ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate')} · ${side.path}`} key={JSON.stringify([side.path, side.source?.revision, side.deviceId])}>
            {inlineIdentity
                ? render(side, <SnapshotRoleBadge role={side.role} />)
                : <>
                    <header>
                        <SnapshotRoleBadge role={side.role} />
                    </header>
                    {render(side)}
                </>}
        </Panel>
    );
    return <ComparisonSplit label={t('snapshotComparison.resizeInspectionColumns')} left={panel(a)} right={panel(b)} />;
};

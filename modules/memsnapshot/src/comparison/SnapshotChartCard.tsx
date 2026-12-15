import React from 'react';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

export const sourceAccent = (role: 'A' | 'B'): string => role === 'A' ? '#4f91df' : '#a278d2';

const Card = styled.section`
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 6px 8px;
    @media (max-width: 1000px) { padding: 3px 4px; }
    border: 1px solid ${props => props.theme.borderColorLighter};
    border-radius: 6px;
    &[data-picking] {
        --pick-accent: ${p => p.theme.mode === 'light' ? '#2469ba' : '#88baff'};
        background-color: ${p => p.theme.mode === 'light' ? 'rgba(26, 43, 66, .09)' : 'rgba(0, 0, 0, .24)'};
        [data-lifecycle-canvas] { background-color: ${p => p.theme.mode === 'light' ? p.theme.backgroundColor : p.theme.bgColorCommon}; }
    }
    &[data-picking][data-snapshot-role="B"] { --pick-accent: ${p => p.theme.mode === 'light' ? '#7846b5' : '#cdabff'}; }
`;

const ChartArea = styled.div`
    display: grid;
    place-items: center;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    flex: 1;
    min-width: 0;
    min-height: 0;
    container-type: size;
`;

const Role = styled.span<{ $role: 'A' | 'B' }>`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 600;
    color: ${props => props.theme.textColorPrimary};

    &::before {
        content: '';
        width: 7px;
        height: 7px;
        border-radius: ${props => props.$role === 'A' ? '2px' : '50%'};
        background: ${props => sourceAccent(props.$role)};
    }
`;

const Header = styled.header`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    .chart-identity { display: inline-flex; align-items: center; gap: 8px; margin-inline-end: auto; }
    .window-tag { padding: 1px 6px; border-radius: 4px; font-size: 11px; white-space: nowrap;
        color: ${p => p.theme.textColorSecondary}; background: ${p => p.theme.bgColorLight};
        border: 1px solid ${p => p.theme.borderColorLighter}; font-variant-numeric: tabular-nums; }
`;

export const SnapshotRoleBadge = ({ role }: Pick<SnapshotComparisonSide, 'role'>): React.ReactElement => {
    const { t } = useTranslation('leaks');
    const baseline = role === 'A';
    const name = t(baseline ? 'snapshotComparison.baseline' : 'snapshotComparison.candidate');
    return <Role $role={role}>{name}</Role>;
};

export const SnapshotChartCard = ({ side, label, control, children, picking }: {
    side: Pick<SnapshotComparisonSide, 'role' | 'slice' | 'slices'>;
    label: string;
    control?: React.ReactNode;
    picking?: boolean;
    children: React.ReactNode;
}): React.ReactElement => {
    const { t } = useTranslation('leaks');
    return <Card aria-label={label} data-snapshot-role={side.role} data-picking={picking ? true : undefined}>
        <Header data-testid="snapshotChartHeader">
            <div className="chart-identity"><SnapshotRoleBadge role={side.role} />
                {side.slices.length > 1 && side.slice && <span className="window-tag">{t('snapshotWindow')} {side.slice.index + 1}</span>}
            </div>{control}
        </Header>
        <ChartArea>{children}</ChartArea>
    </Card>;
};

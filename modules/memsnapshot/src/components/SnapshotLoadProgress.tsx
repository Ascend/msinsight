import React from 'react';
import styled from '@emotion/styled';
import { Spin } from 'antd';

const OverallParseStatus = styled.div`
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 8px;
    padding: 6px 9px;
    border: 1px solid ${(props): string => props.theme.borderColor};
    border-radius: 8px;
    background: ${(props): string => props.theme.bgColorLight};
    color: ${(props): string => props.theme.textColorPrimary};
    font-size: 11px;
    &[data-compact="true"] { border: 0; background: transparent; padding: 2px 0; gap: 5px; }
    &[data-compact="true"] > [role="progressbar"] { min-width: 24px; }
`;
const WindowProgressTrack = styled.span`
    flex: 1;
    min-width: 52px;
    height: 3px;
    overflow: hidden;
    border-radius: 999px;
    background: ${(props): string => props.theme.borderColor};
`;
const WindowProgressValue = styled.span<{
    percent: number;
}>`
    display: block;
    width: ${props => props.percent}%;
    height: 100%;
    border-radius: inherit;
    background: ${(props): string => props.theme.primaryColor};
    transition: width 0.2s ease;
`;
const WindowProgressPercent = styled.span`
    min-width: 28px;
    color: ${(props): string => props.theme.primaryColor};
    font-variant-numeric: tabular-nums;
    text-align: right;
`;

export const SnapshotLoadProgress = ({ label, percent, compact }: { label: string; percent: number; compact?: boolean }): React.ReactElement =>
    <OverallParseStatus data-compact={compact}>
        {!compact && <><Spin size="small" /><span title={label}>{label}</span></>}
        <WindowProgressTrack role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <WindowProgressValue percent={percent} />
        </WindowProgressTrack>
        <WindowProgressPercent>{percent}%</WindowProgressPercent>
    </OverallParseStatus>;

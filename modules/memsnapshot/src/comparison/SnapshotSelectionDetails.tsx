import React from 'react';
import styled from '@emotion/styled';
import { SliceDetail } from '../components/BottomTab';
import { DetailCard, DetailFieldList, DetailPanel, DetailTabsWrapper } from '../common/shared/components/DetailStyles';
import { SnapshotSidePanels } from './SnapshotSidePanels';
import type { SnapshotComparisonSide } from './useSnapshotComparisonSide';

const Layout = styled.div`
    min-height: 0;
    min-width: 0;
    height: 100%;
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    overflow: hidden;
    [data-comparison-split] {
        min-height: 0;
        grid-auto-rows: minmax(0, 1fr);
        > div:not([role="separator"]) { min-height: 0; grid-template-rows: minmax(0, 1fr); overflow: hidden; }
    }
    --object-surface: ${props => props.theme.mode === 'light' ? props.theme.backgroundColor : props.theme.bgColorCommon};
    [data-detail-column] {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
        padding: 6px;
        background: ${props => props.theme.bgColorLight};
    }
    ${DetailCard} { border: 0; border-radius: 0; background: transparent; padding: 2px 0; }
    ${DetailFieldList} { gap: 2px; }
    ${DetailPanel} { height: auto; }
    ${DetailTabsWrapper} {
        flex: 1;
        height: auto;
        .ant-tabs-nav-wrap { overflow-x: auto; scrollbar-width: none; }
        .ant-tabs-nav-wrap::-webkit-scrollbar { display: none; }
        .ant-tabs-extra-content:has(.detail-tab-scroll) { position: static; padding: 0; }
        .detail-tab-scroll {
            position: absolute; bottom: 0; z-index: 2; margin: 0; height: 5px; padding: 0;
            appearance: none; border: 0; background: transparent; cursor: default;
            opacity: 0; pointer-events: none;
            &::-webkit-slider-thumb {
                appearance: none; height: 4px; width: var(--thumb-width); border-radius: 3px;
                background: ${props => props.theme.textColorSecondary};
            }
            &::-moz-range-thumb {
                height: 4px; width: var(--thumb-width); border: 0; border-radius: 3px;
                background: ${props => props.theme.textColorSecondary};
            }
        }
        .ant-tabs-nav:hover .detail-tab-scroll, .detail-tab-scroll:focus-visible {
            opacity: .75; pointer-events: auto;
        }
        .ant-tabs-nav-wrap::before, .ant-tabs-nav-wrap::after, .ant-tabs-nav-operations { display: none; }
        .ant-tabs-nav-list { transform: none !important; }
        .ant-tabs-extra-content { padding-inline: 4px 8px; }
        > .ant-tabs > .ant-tabs-nav { margin: 0; }
        > .ant-tabs > .ant-tabs-nav::before { border-color: ${props => props.theme.borderColorLighter}; }
        > .ant-tabs > .ant-tabs-content-holder {
            min-height: 0;
            overflow: hidden;
            background: var(--object-surface);
            border: 1px solid ${props => props.theme.borderColorLighter};
            border-top: 0;
        }
        .ant-tabs-card > .ant-tabs-nav .ant-tabs-tab {
            border: 1px solid transparent;
            background: transparent;
        }
        .ant-tabs-card > .ant-tabs-nav .ant-tabs-tab-active {
            border-color: ${props => props.theme.borderColorLighter};
            border-bottom-color: var(--object-surface);
            border-radius: 3px 3px 0 0;
            background: var(--object-surface);
            box-shadow: inset 0 2px ${props => props.theme.primaryColor};
            font-weight: 600;
        }
        > .ant-tabs > .ant-tabs-content-holder > .ant-tabs-content,
        > .ant-tabs > .ant-tabs-content-holder > .ant-tabs-content > .ant-tabs-tabpane {
            height: 100%;
            min-height: 0;
        }
        > .ant-tabs > .ant-tabs-content-holder > .ant-tabs-content > .ant-tabs-tabpane {
            box-sizing: border-box;
            padding: 6px 8px;
            overflow: auto;
            overscroll-behavior: contain;
        }
    }
`;

export const SnapshotSelectionDetails = ({ a, b, onNavigate }: {
    a: SnapshotComparisonSide;
    b: SnapshotComparisonSide;
    onNavigate: (side: SnapshotComparisonSide, type: 'block' | 'event' | 'state', eventId?: number) => void;
}): React.ReactElement => <Layout>
    <SnapshotSidePanels a={a} b={b} inlineIdentity render={(side, identity) => side.session
        ? <SliceDetail identity={identity} key={side.deviceId} session={side.session}
            detailContextKey={JSON.stringify([side.path, side.source?.revision, side.deviceId, side.slice?.index])}
            onNavigateSelection={(view, eventId) => onNavigate(side, view, eventId)} onSelectEvent={side.selectEvent} />
        : identity} />
</Layout>;

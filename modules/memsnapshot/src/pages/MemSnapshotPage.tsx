/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
import React, { useEffect, useState } from 'react';
import { InlineRetry } from '../components/InlineRetry';
import { ComparisonSelect } from '../comparison/ComparisonSelect';
import { ArrowLeftOutlined, FileAddOutlined, FileOutlined, SwapOutlined } from '@ant-design/icons';
import { SnapshotLoadProgress } from '../components/SnapshotLoadProgress';
import SnapshotPairPreview from '../comparison/SnapshotPairPreview';
import { SnapshotRoleBadge } from '../comparison/SnapshotChartCard';
import { normalizeSnapshotPath } from '../comparison/queries';
import connector from '../common/application/connector';
import { observer } from 'mobx-react';
import type { MemSnapshotContext as Session } from '../state/MemSnapshotContext';
import MemoryStack from '../components/MemoryStack';
import { BottomTab } from '../components/BottomTab';
import useBlockWorkerMessage from '../common/shared/workers/useBlockWorkerMessage';
import useStateWorkerMessage from '../workers/useStateWorkerMessage';
import { LeaksPage, ContentArea } from '../common/shared/components/PageLayout';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import OpfsFallbackNotice, { useOpfsFallbackPromptVisible } from '../components/OpfsFallbackNotice';
import { ensureOpfsOrWaitForFallbackApproval } from '../components/opfsFallback';
import { shouldProbeMemSnapshotOpfs, shouldShowMemSnapshotParseOverlay, shouldShowMemSnapshotParseProgress } from '../components/opfsFallbackVisibility';
import { runInAction } from 'mobx';
const WindowToolbar = styled.div`
    position: relative;
    display: flex;
    flex: 0 0 auto;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    container-type: inline-size;
    margin-bottom: 6px;
    padding: 3px 4px;
    color: ${(props): string => props.theme.textColorSecondary};

    &[data-comparison] {
        gap: 8px;
        overflow: hidden;
        padding: 6px 4px;
        border: 0;
        border-radius: 8px;
        --control-surface: ${props => props.theme.mode === 'light' ? '#fff' : 'transparent'};
        background: transparent;
        box-shadow: none;

        && .ant-select .ant-select-selector {
            background: transparent;
            border-color: transparent;
            border-radius: 16px;
            color: ${props => props.theme.textColorPrimary};
        }
        && .ant-select-arrow { color: ${props => props.theme.textColorSecondary}; }
        && .ant-select-disabled .ant-select-selector { color: ${props => props.theme.textColorDisabled}; }
        && .ant-select-focused .ant-select-selector { border-color: ${props => props.theme.primaryColor}; }
    }
`;
const SingleSnapshotRow = styled.div`
    --control-surface: ${p => p.theme.mode === 'light' ? '#fff' : p.theme.bgColorCommon};
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 8px;
    color: ${p => p.theme.textColorPrimary};

    .snapshot-file, > button, &&&& .ant-select-selector {
        box-sizing: border-box;
        height: 28px;
        border: 1px solid ${p => p.theme.borderColorLighter};
        border-radius: 999px;
        background: var(--control-surface);
    }
    .snapshot-file {
        display: flex; align-items: center; min-width: 0; gap: 6px;
        padding-inline: 9px;
        font-size: 13px; font-weight: 600;
    }
    .snapshot-file .anticon { color: ${p => p.theme.textColorSecondary}; }
    .filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ant-select { flex: 0 0 min(10em, 55%); min-width: 0; }
    &&&& .ant-select-selector { align-items: center; padding-inline-start: 9px; }
    &&&& .ant-select:focus-within .ant-select-selector { border-color: ${p => p.theme.primaryColor}; }
    > button { flex: none; margin-inline-start: auto; color: ${p => p.theme.textColorPrimary}; }
    @container (max-width: 480px) {
        gap: 5px;
        > button { width: 28px; padding: 0; }
        .import-label { display: none; }
    }
    @container (max-width: 240px) {
        .snapshot-file .anticon { display: none; }
        .snapshot-file { padding-inline: 4px; }
    }
`;
const PairHeader = styled.div`
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) minmax(0, 1.15fr) auto;
    align-items: center;
    gap: 10px clamp(16px, 1.8vw, 30px);
    > button { border: 1px solid ${p => p.theme.borderColor}; background: var(--control-surface); }
    @container (max-width: 1000px) {
        grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) auto;
        gap: 3px;
        > button { width: 26px; height: 26px; padding: 0; }
        > button .back-label { display: none; }
        > div { min-width: 0; }
    }

`;
const ToolbarAction = styled.button`
    display: inline-flex;
    align-items: center;
    justify-self: start;
    justify-content: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: ${p => p.theme.textColorSecondary};
    cursor: pointer;
    .anticon { font-size: 16px; }
    &:enabled:hover { background: ${p => p.theme.borderColorLight}; color: ${p => p.theme.primaryColor}; }
    &:focus-visible { outline: 2px solid ${p => p.theme.primaryColor}; }
    &:disabled { color: ${p => p.theme.textColorDisabled}; cursor: default; }
`;
const SourceField = styled.div`
    display: flex;
    flex-wrap: nowrap;
    background: var(--control-surface);
    border: 1px solid ${p => p.theme.borderColor};
    border-radius: 999px;
    padding: 1px 9px;
    &:focus-within { border-color: ${p => p.theme.primaryColor}; }
    @container (max-width: 1100px) { border-radius: 16px; }
    gap: 2px 8px;
    min-width: 0;
    align-items: center;
    .source-pill {
        flex: 1 1 0;
        display: flex; align-items: center; gap: 4px; min-width: 0; height: 30px;

        > span { flex: none; }
    }
    > [data-file] > button { flex: none; }
    > [data-scope] {
        max-width: 100%;
        > [data-compact=true] { width: 124px; max-width: 100%; }
        min-width: 0;
        .ant-select { font-size: 12px; }
        && .ant-select .ant-select-selector { border-radius: 4px; border-color: transparent; background: transparent; box-shadow: none; }
        && .ant-select:not(.ant-select-disabled):is(:hover, :focus-within) .ant-select-selector { background: ${p => p.theme.bgColor}; border-color: ${p => p.theme.borderColorLighter}; }
    }
    .scope-settings {
        display: grid; place-items: center; width: 26px; height: 26px; padding: 0;
        cursor: pointer; color: ${p => p.theme.textColorSecondary}; background: transparent; border: 0;
    }
    .scope-settings:is(:hover, :focus-visible) { color: ${p => p.theme.primaryColor}; }
    @container (max-width: 1000px) {
        padding: 0 3px; gap: 2px; border-radius: 6px; flex-wrap: nowrap;
        [data-scope] { flex: none; }
        [data-scope] > [data-compact=true] { width: 62px; }
        .source-pill > span { flex-shrink: 0; }
        .source-pill { height: 24px; }
    }
    .source-pill > strong, [data-file] { min-width: 0; flex: 1; }
    .source-pill > strong { color: ${props => props.theme.textColorPrimary}; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    [data-file] { display: flex; align-items: center; }
    [data-file] button { width: 26px; height: 26px; padding: 0; }
    [data-file] > .ant-select { min-width: 0; flex: 1; }

`;
const FileOption = styled.span`
    display: grid; min-width: 0; line-height: 1.5;
    strong, small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { font-weight: 550; }
    small { color: ${p => p.theme.textColorSecondary}; font-size: 11px; font-weight: 400; }
`;
const CommandGroup = styled.div`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    [role="group"] { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border: 1px solid ${p => p.theme.borderColor}; border-radius: 999px; background: var(--control-surface); }
    [role="group"] button { width: 28px; height: 28px; padding: 5px; border-radius: 50%; }
    [role="group"] button[aria-pressed="true"] { color: ${p => p.theme.textColorPrimary}; background: ${p => p.theme.borderColorLight}; }
    button {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        padding: 4px 8px; border: 0; border-radius: 3px;
        background: transparent; color: ${p => p.theme.textColorSecondary}; cursor: pointer;
    }
    button[aria-pressed="true"], button:hover { background: ${p => p.theme.bgColor}; color: ${p => p.theme.primaryColor}; }
    button:focus-visible { outline: 2px solid ${p => p.theme.primaryColor}; }
`;

const StandaloneOverallParse = styled.div`
    margin-bottom: 12px;
`;
const ParseLoadingMask = styled.div`
    position: absolute;
    inset: 16px;
    z-index: 14;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--mi-bg-color);
`;
const ParseLoadingPanel = styled.div`
    width: min(520px, calc(100% - 48px));
    padding: 24px;
    border: 1px solid ${(props): string => props.theme.borderColor};
    border-radius: 12px;
    background: ${(props): string => props.theme.bgColorCommon};
    box-shadow: ${(props): string => props.theme.boxShadow};
    color: ${(props): string => props.theme.textColorPrimary};
`;
const ParseLoadingHead = styled.div`
    margin-bottom: 12px;
`;
const ParseLoadingTitle = styled.div`
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 500;
`;
const ParseLoadingSpinner = styled.span`
    width: 14px;
    height: 14px;
    border: 2px solid ${(props): string => props.theme.borderColor};
    border-top-color: ${(props): string => props.theme.primaryColor};
    border-radius: 50%;
    animation: parse-loading-spin 0.8s linear infinite;

    @keyframes parse-loading-spin {
        to {
            transform: rotate(360deg);
        }
    }
`;
const ParseLoadingFile = styled.div`
    margin-top: 4px;
    color: ${(props): string => props.theme.textColorSecondary};
    line-height: 1.5;
    word-break: break-all;
`;
const ParseLoadingProgress = styled.div`
    flex: 1;
    width: 100%;
    height: 4px;
    overflow: hidden;
    border-radius: 999px;
    background: ${(props): string => props.theme.borderColor};
`;
const ParseLoadingProgressRow = styled.div`
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
`;
const ParseLoadingProgressInner = styled.div<{
    percent: number;
}>`
    width: ${(props): number => props.percent}%;
    height: 100%;
    border-radius: inherit;
    background: ${(props): string => props.theme.primaryColor};
    transition: width 0.2s ease;
`;
const ParseLoadingPercent = styled.div`
    min-width: 36px;
    color: ${(props): string => props.theme.primaryColor};
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-align: right;
`;
const getFileName = (filePath: string): string => {
    const normalizedPath = filePath.replace(/\\/g, '/');
    return normalizedPath.split('/').pop() ?? filePath;
};
const MemSnapshotPage = observer((props: {
    session: Session;
}) => {
    const { session } = props;
    const { t } = useTranslation('leaks');
    const [baselineSelection, setBaselineSelection] = useState<{ path: string; deviceId: string; windowIndex: number }>();
    useBlockWorkerMessage(session);
    useStateWorkerMessage(session);
    const activeDeviceId = session.deviceId || Object.keys(session.snapshotSlices)[0] || '';
    const deviceSlices = session.snapshotSlices[activeDeviceId];
    const windowOptions = deviceSlices?.slices.map(slice => ({
        value: slice.index,
        label: `${t('snapshotWindow')} ${slice.index + 1}${slice.ready ? '' : ` (${t('pending')})`}`,
        disabled: !slice.ready,
    })) ?? [];
    const hasReadyWindow = Object.values(session.snapshotSlices).some(device => (device?.readySlices?.length ?? 0) > 0);
    const opfsPromptVisible = useOpfsFallbackPromptVisible();
    const showParseProgress = shouldShowMemSnapshotParseProgress(session.memSnapshotParseLoading, opfsPromptVisible);
    const parseOverlayVisible = shouldShowMemSnapshotParseOverlay(session.memSnapshotParseLoading, hasReadyWindow, opfsPromptVisible);
    useEffect(() => {
        if (!shouldProbeMemSnapshotOpfs(session.module, session.memSnapshotParseLoading, hasReadyWindow)) {
            return;
        }
        void ensureOpfsOrWaitForFallbackApproval(session);
    }, [session.module, session.memSnapshotParseLoading, hasReadyWindow]);
    const [layout, setLayout] = useState('columns');
    const [baselineControls, setBaselineControls] = useState<HTMLDivElement | null>(null);
    const [candidateControls, setCandidateControls] = useState<HTMLDivElement | null>(null);
    const pair = session.comparisonImport;
    const currentPath = normalizeSnapshotPath(session.dbPath);
    const pairMatches = pair !== undefined && normalizeSnapshotPath(pair.baselinePath) === currentPath;
    const baselinePath = pairMatches ? pair.baselinePath : session.dbPath;
    const baseline = session.comparisonSources.find(source =>
        normalizeSnapshotPath(source.path) === normalizeSnapshotPath(baselinePath));
    const candidate = pairMatches
        ? session.comparisonSources.find(source => normalizeSnapshotPath(source.path) === normalizeSnapshotPath(pair.candidatePath))
        : undefined;
    const [lastReady, setLastReady] = useState<{ baseline: string; candidate: string }>();
    useEffect(() => {
        if (!pairMatches) setLastReady(undefined);
        else if (candidate?.path) setLastReady({ baseline: currentPath, candidate: candidate.path });
    }, [pairMatches, candidate?.path, currentPath, pair?.candidatePath]);
    const candidates = session.comparisonSources.filter(source => normalizeSnapshotPath(source.path) !== currentPath);
    const pending = pairMatches && pair.status === 'loading' && !candidate?.path;
    const failed = pairMatches && pair.status === 'error' && !candidate?.path;
    const fallback = failed && lastReady?.baseline === currentPath && candidates.some(source => source.path === lastReady.candidate)
        ? lastReady.candidate
        : undefined;
    const displayedCandidate = candidate?.path ?? fallback;
    const showWindowToolbar = windowOptions.length > 0 || pairMatches;
    useEffect(() => {
        connector.send({ event: 'getParseStatus', body: { requests: ['memSnapshotComparisonSources'] } });
    }, [session.dbPath, session.memSnapshotParseLoading, pair?.candidatePath]);

    const openComparisonPicker = (): void => {
        if (!baseline) return;
        if (!pairMatches) {
            setBaselineSelection({ path: baseline.path, deviceId: activeDeviceId, windowIndex: session.selectedSliceIndex });
        }
        connector.send({ event: 'openSnapshotComparisonImport', body: {} });
    };
    const overallParseProgress = showParseProgress
        ? <SnapshotLoadProgress compact={pairMatches} label={t('overallParsing')} percent={session.memSnapshotParseProgress} />
        : <></>;
    return <LeaksPage data-comparing={pairMatches || undefined}>
        {showWindowToolbar
            ? <WindowToolbar data-comparison={pairMatches || undefined}>
                {pairMatches
                    ? <PairHeader aria-label={t('snapshotComparison.title')}>
                        <ToolbarAction type="button" aria-label={t('snapshotComparison.closePair')} onClick={() => {
                            runInAction(() => { session.comparisonImport = undefined; });
                            connector.send({ event: 'closeSnapshotComparison', body: {} });
                        }}><ArrowLeftOutlined /><span className="back-label">{t('snapshotComparison.closePair')}</span></ToolbarAction>
                        <SourceField><div className="source-pill"><span><SnapshotRoleBadge role="A" /></span>
                            <strong title={baselinePath}>{getFileName(baselinePath)}</strong></div>
                        <div data-scope>{showParseProgress ? overallParseProgress : <div ref={setBaselineControls} />}</div>
                        </SourceField>
                        <SourceField><div className="source-pill"><span><SnapshotRoleBadge role="B" /></span>
                            <div data-file>
                                <ComparisonSelect<string> size="small" showSearch aria-label={t('snapshotComparison.candidate')} disabled={pending}
                                    dropdownMatchSelectWidth={false} dropdownStyle={{ minWidth: 'min(18rem, 90vw)', maxWidth: 'min(32rem, 90vw)' }}
                                    value={pending ? undefined : displayedCandidate} placeholder={getFileName(pair.candidatePath)} optionLabelProp="title"
                                    options={candidates.map(({ path }) => ({
                                        value: path,
                                        title: getFileName(path),
                                        label: <FileOption title={path}><strong>{getFileName(path)}</strong><small>{path}</small></FileOption>,
                                    }))}
                                    filterOption={(input, option) => String(option?.value).toLowerCase().includes(input.toLowerCase())}
                                    onChange={(path: string) => runInAction(() => {
                                        session.comparisonImport = { baselinePath, candidatePath: path, status: 'ready' };
                                    })} />
                                <ToolbarAction type="button" aria-label={t('snapshotComparison.importCandidate')} title={t('snapshotComparison.importCandidate')} onClick={openComparisonPicker} disabled={!baseline || pending}><FileAddOutlined /></ToolbarAction>
                            </div>
                        </div>
                        <div data-scope>{pending
                            ? <SnapshotLoadProgress compact label={t('overallParsing')} percent={pair.progress ?? 0} />
                            : <div ref={setCandidateControls} />}</div>
                        </SourceField>
                        <CommandGroup>
                            <div role="group" aria-label={t('snapshotComparison.layout')}>
                                {['columns', 'rows'].map(mode => <button key={mode} type="button" aria-pressed={layout === mode}
                                    aria-label={t(`snapshotComparison.layout_${mode}`)} title={t(`snapshotComparison.layout_${mode}`)}
                                    onClick={() => setLayout(mode)}><svg aria-hidden="true" width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor">
                                        <rect x="1.5" y="2" width="13" height="12" rx="0.7" />
                                        <path d={mode === 'columns' ? 'M8 2v12' : 'M1.5 8h13'} />
                                    </svg></button>)}
                            </div>

                        </CommandGroup>
                    </PairHeader>
                    : <SingleSnapshotRow>
                        <div className="snapshot-file" title={session.dbPath}>
                            <FileOutlined aria-hidden="true" /><span className="filename">{getFileName(session.dbPath)}</span>
                        </div>
                        {windowOptions.length > 0 && <ComparisonSelect<number> id="select-snapshot-window" size="small" dropdownMatchSelectWidth={false}
                            aria-label={t('snapshotWindow')} value={session.selectedSliceIndex >= 0 ? session.selectedSliceIndex : undefined}
                            placeholder={t('snapshotWindow')} options={windowOptions}
                            onChange={index => {
                                if (deviceSlices?.slices.some(slice => slice.index === index && slice.ready)) {
                                    runInAction(() => { session.selectedSliceIndex = index; });
                                }
                            }} />}
                        <ToolbarAction type="button" disabled={!baseline} onClick={openComparisonPicker}
                            aria-label={t('snapshotComparison.title')} title={t('snapshotComparison.title')}>
                            <SwapOutlined /><span className="import-label">{t('snapshotComparison.title')}</span>
                        </ToolbarAction>
                    </SingleSnapshotRow>}
                {failed && <InlineRetry label={`${t('snapshotComparison.importError')} · ${getFileName(pair.candidatePath)}`} reason={pair.reason} retry={openComparisonPicker} />}
                {showParseProgress && !pairMatches ? overallParseProgress : <></>}
            </WindowToolbar>
            : showParseProgress && hasReadyWindow
                ? <StandaloneOverallParse>{overallParseProgress}</StandaloneOverallParse>
                : <></>}
        {pairMatches
            ? <SnapshotPairPreview columns={layout === 'columns'} baselineControls={baselineControls} candidateControls={candidateControls} session={session} baselinePath={baselinePath} candidatePath={displayedCandidate ?? pair.candidatePath}
                baselineDevice={baselineSelection?.path === pair.baselinePath ? baselineSelection.deviceId : undefined}
                baselineWindow={baselineSelection?.path === pair.baselinePath ? baselineSelection.windowIndex : undefined}
            />
            : <ContentArea><MemoryStack session={session} /></ContentArea>}
        {!pairMatches && <BottomTab session={session}/>}
        {!pairMatches && parseOverlayVisible
            ? <ParseLoadingMask data-testid="snapshot-parse-overlay">
                <ParseLoadingPanel>
                    <ParseLoadingHead>
                        <div>
                            <ParseLoadingTitle>
                                <ParseLoadingSpinner />
                                {t('overallParsing')}
                            </ParseLoadingTitle>
                            <ParseLoadingFile>{getFileName(session.memSnapshotParseFileId)}</ParseLoadingFile>
                        </div>
                    </ParseLoadingHead>
                    <ParseLoadingProgressRow>
                        <ParseLoadingProgress>
                            <ParseLoadingProgressInner percent={session.memSnapshotParseProgress}/>
                        </ParseLoadingProgress>
                        <ParseLoadingPercent>{`${session.memSnapshotParseProgress}%`}</ParseLoadingPercent>
                    </ParseLoadingProgressRow>
                </ParseLoadingPanel>
            </ParseLoadingMask>
            : <></>}
        <OpfsFallbackNotice />
    </LeaksPage>;
});
export default MemSnapshotPage;

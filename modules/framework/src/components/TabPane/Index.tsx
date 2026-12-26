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
import { MemoryApplicationFrame } from './MemoryApplicationFrame';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react';
import type { Scene, Session } from '@/entity/session';
import { type MenuProps, message, Menu, Tooltip } from 'antd';
import { Button } from '@insight/lib/components';
import { safeJSONParse, WORKSPACE_GUTTER_ATTRIBUTE, WORKSPACE_GUTTER_PARAM } from '@insight/lib/utils';

import {
    type ModuleConfig,
    modulesConfig,
    getSelectableModules,
    getMemoryApplicationName,
    isMemoryApplication,
    ON_CHIP_MEMORY_MODULE_NAME,
    NUMA_MODULE_NAME,
} from '@/moduleConfig';
import styled from '@emotion/styled';
import { SessionAction } from '@/utils/enum';
import { useTranslation } from 'react-i18next';
import { getModuleConfig, requestWhatsNewState } from '@/utils/Request';
import { updateSession } from '@/connection/notificationHandler';
import connector from '@/connection';
import { getModuleFrames } from '@/connection/targetWindow';
import {
    onDivLoad,
    isVscodePluginEnvironment,
    isVscodeEnv,
} from '@/vscode-adapter';
import { WindowMessageDebugger } from './WindowMessageDebugger';
import { ACP_SESSION_GAP, ACP_SESSION_MIN_WIDTH, WebAgentSessionPanel } from './WebAgentSessionPanel';
import { OnboardingRuntime } from '@/onboarding/OnboardingRuntime';
import { createWhatsNewStorage } from '@/onboarding/whatsNew/storage';
import { SelectionHub } from '@/agent/SelectionHub';
import { frontendAgentCommandController } from '@/agent/frontendAgentCommandController';
import { useSwitchModuleCommand } from './useSwitchModuleCommand';
import { useWorkspaceInput } from './useWorkspaceInput';
import { reportTabKey } from '@insight/lib/AgentReport';
import { AgentReportFrame } from './AgentReportFrame';
import { ReportActionPanel, type ReportRequest } from './ReportActionPanel';
import { useReportTabs } from './useReportTabs';

const MODULE_FRAME_MIN_WIDTH = 360;
const whatsNewStorage = createWhatsNewStorage(input => requestWhatsNewState(input));

const Container = styled.div`
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    .ant-menu{
        height: 36px;
        background: ${(props): string => props.theme.contentBackgroundColor};
    }
    .ant-menu-item{
        height: 32px;
        line-height: 32px;
        font-weight: bold;
        color: ${(props): string => props.theme.textColorPrimary};
    }
    .ant-menu-item-selected{
        color: ${(props): string => props.theme.primaryColor};
        &:after {
            border-bottom: 1px solid ${(props): string => props.theme.primaryColor};
        }
    }
    .tab-body {
        column-gap: ${ACP_SESSION_GAP}px;
        flex-grow: 1;
        height: calc(100% - 40px);
        background: ${(props): string => props.theme.bgColorDark};
        > * {
            height: 100%;
        }
        display: flex;
        min-height: 0;
    }
    .module-frame-area {
        flex: 1 1 auto;
        min-width: ${MODULE_FRAME_MIN_WIDTH}px;
        height: 100%;
    }
    .tab-toolbar {
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-right: 0;
        background: ${(props): string => props.theme.bgColor};
    }
    .tab-toolbar .ant-menu {
        flex: 1 1 auto;
        min-width: 0;
        border-bottom: 0;
    }
    .report-tab-label { display: inline-flex; align-items: center; gap: 8px; max-width: 220px; vertical-align: middle; }
    .report-tab-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .report-tab-close { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 4px; line-height: 20px; }
    .report-tab-close:hover { color: ${(props): string => props.theme.primaryColor}; }
    .report-tab-close:focus-visible { outline: 2px solid currentColor; border-radius: 3px; }
    .tab-toolbar-actions {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        /* This row shares its right edge with the absolutely positioned ToolBox. */
        margin-right: max(240px, calc(200px + var(--workspace-status-text-width)));
        gap: 8px;
    }
    .acp-session-panel {
        width: 100%;
        height: calc(100% - 16px);
        margin-top: 16px;
        border-radius: 5px;
    }
    .acp-session-wrapper {
        position: relative;
        flex: 0 0 auto;
        min-width: ${ACP_SESSION_MIN_WIDTH}px;
        max-width: calc(100% - ${MODULE_FRAME_MIN_WIDTH + ACP_SESSION_GAP}px);
        height: 100%;
    }
    iframe {
        width: 100%;
        height: 100%;
        border: 0;
        color-scheme: light;
        background: transparent;
    }
`;

export function updateDataScene(data: Record<string, any>): void {
    const scenceInfo = {
        isCluster: data.isCluster ?? false,
        isReset: data.reset ?? false,
        isIpynb: data.isIpynb ?? false,
        isBinary: data.isBinary ?? false,
        hasCachelineRecords: data.hasCachelineRecords ?? false,
        isOnlyTraceJson: data.isOnlyTraceJson ?? false,
        instrVersion: data.instrVersion ?? -1,
        isLeaks: data.isLeaks ?? false,
        isTriton: data.isTriton ?? false,
        isIE: data.isIE ?? false,
        isRL: false,
        isHybridParse: data.isCluster && data.isIE,
        isFullDb: data.isFullDb ?? false,
        hasNumaData: data.hasNumaData ?? false,
    };
    updateSession(scenceInfo);
}

function getActive(session: Session, scene: Scene, activeModule: string, availableModules: ModuleConfig[]): string {
    const moduleNameList = availableModules.map(config => config.name);
    if (!moduleNameList.includes(activeModule)) {
        return moduleNameList[0];
    } else {
        return activeModule;
    }
}

function isAvailable(moduleConfig: ModuleConfig, scene: Scene, dataCompose: Record<string, boolean>): boolean {
    // 根据包含某种数据，控制页签显隐
    const composeList = Object.keys(dataCompose);
    for (const name of composeList) {
        if (dataCompose[name] && Boolean((moduleConfig as any)[name])) {
            return true;
        }
    }
    return Boolean(moduleConfig[`is${scene}`]);
}

export function getAvailableModules(
    configs: ModuleConfig[],
    scene: Scene,
    dataCompose: Record<string, boolean>,
    module: string = '',
    selectedFilePath: string = '',
): ModuleConfig[] {
    const application = getMemoryApplicationName(module, selectedFilePath);
    const availableModules = configs.filter(config =>
        (isAvailable(config, scene, dataCompose) || (config.name === 'MemSnapshot' && /\.(pkl|pickle)$/i.test(selectedFilePath))) &&
        (!isMemoryApplication(config.name) || config.name === application));
    // 保持其他页签的原始顺序，并将 NUMA 页签统一放到最后。
    return [
        ...availableModules.filter(config => config.name !== NUMA_MODULE_NAME),
        ...availableModules.filter(config => config.name === NUMA_MODULE_NAME),
    ];
}

// 校验插件地址
function isAllowedIframeSrc(src: string | undefined | null): boolean {
    if (!src) return false;

    const cleanSrc = src.trim();

    // 禁止外部域名 / 协议跳转
    if (/^(https?:)?\/\//i.test(cleanSrc)) return false;

    // 禁止危险协议
    if (/^(javascript|data|vbscript|file|mailto):/i.test(cleanSrc)) return false;

    // 禁止目录穿越
    if (cleanSrc.includes('..')) return false;

    // 匹配白名单路径前缀
    return cleanSrc.startsWith('./plugins/');
}

const getModuleFrameId = (frame: HTMLIFrameElement): string => frame.id !== ''
    ? frame.id
    : frame.name !== '' ? frame.name : frame.parentElement?.id ?? '';

function moduleFrameSrc({ attributes: { src }, workspaceGutter }: ModuleConfig): string | undefined {
    if (!src || !workspaceGutter) return src;
    const url = new URL(src, document.baseURI);
    url.searchParams.set(WORKSPACE_GUTTER_PARAM, '1');
    return url.href;
}

interface TabPaneProps {
    onCloseSessionPanel: () => void;
    onOpenSessionPanel: () => void;
    session: Session;
    showSessionPanel: boolean;
}

const Index = observer(({ onCloseSessionPanel, onOpenSessionPanel, session, showSessionPanel }: TabPaneProps) => {
    const { t } = useTranslation('framework', { keyPrefix: 'tabs' });
    const { t: reportT } = useTranslation('insightWebAgent');
    const [selectionHub] = useState(() => new SelectionHub());
    const [scene, setScene] = useState<Scene>('Default');
    const [dataCompose, setDataCompose] = useState<Record<string, boolean>>({});
    const [selectedModule, setActiveModule] = useState('Timeline');
    const [reportRequest, setReportRequest] = useState<ReportRequest>();
    // Scope report targets to a loaded data source without exposing file paths.
    const sourceToken = useMemo(() => crypto.randomUUID?.() ?? null, [
        session.activeDataSource, session.activeDataSource.selectedFilePath, session.activeDataSource.projectName,
        session.clusterPageInfo?.selectedClusterPath, session.memSnapshotParseAttempt,
    ]);
    const reportSourceId = !session.loading && (session.activeDataSource.projectName || session.activeDataSource.selectedFilePath)
        ? sourceToken
        : null;
    const [showWindowMessageDebugger, setShowWindowMessageDebugger] = useState(false);
    const [mergedModulesConfig, setMergedModulesConfig] = useState(modulesConfig);
    const iframeLoadHandlersRef = useRef<Map<HTMLIFrameElement, () => void>>(new Map());
    const moduleFramesRef = useRef(new Map<string, HTMLIFrameElement>());
    const sessionPanelVisibleRef = useRef(showSessionPanel);
    const moduleBridgeCleanupRef = useRef(new Map<string, () => void>());
    const tabBodyRef = useRef<HTMLDivElement>(null);

    const activeSessionRef = useRef(session);
    activeSessionRef.current = session;
    const memoryApplication = session.isLeaks || /\.(pkl|pickle)$/i.test(session.activeDataSource.selectedFilePath)
        ? getMemoryApplicationName(session.module, session.activeDataSource.selectedFilePath)
        : undefined;
    const activeModule = selectedModule.startsWith('report:') ? selectedModule : memoryApplication ?? selectedModule;
    const availableModules = useMemo(() => getAvailableModules(mergedModulesConfig, scene, dataCompose,
        session.module, session.activeDataSource.selectedFilePath)
    , [scene, dataCompose, mergedModulesConfig, session.module, session.activeDataSource.selectedFilePath]);
    useWorkspaceInput(frontendAgentCommandController.workspaceControl, tabBodyRef, activeModule, availableModules);
    useEffect(() => selectionHub.connect(session, activeModule, onOpenSessionPanel), [selectionHub, session, activeModule, onOpenSessionPanel]);
    const isTriton = useMemo(() => availableModules.some(module => module.isTriton && module.name === ON_CHIP_MEMORY_MODULE_NAME)
        , [availableModules]);
    const getIcon = (tabTitle: string): React.ReactElement => {
        return <Tooltip mouseEnterDelay={1} title={
            tabTitle === 'Timeline'
                ? <div style={{ padding: '1rem' }}>
                    <div>{t('TimelineSystemTooltip')}</div>
                    <div style={{ marginTop: '2rem' }}>{t('TimelineOperatorTooltip')}</div>
                    <div style={{ marginTop: '2rem' }}>{t('TimelineServiceTooltip')}</div>
                </div>
                : <div style={{ padding: '1rem' }}>{t(`${tabTitle}Tooltip`)}</div>
        }>
            <span>{t(tabTitle, { defaultValue: tabTitle })}</span>
        </Tooltip>;
    };
    // Menu, command validation and observation share the exact same selectable set;
    // iframe rendering still uses availableModules and keeps the existing lifecycle.
    const selectableModules = useMemo(() => getSelectableModules(availableModules), [availableModules]);
    const selectableModuleIds = useMemo(() => selectableModules.map(module => module.name), [selectableModules]);
    const locateReleaseModule = (name: string): boolean => {
        if (!selectableModuleIds.includes(name)) return false;
        setActiveModule(name);
        onOpenSessionPanel();
        return true;
    };
    const { reports, openReport, closeReport } = useReportTabs({ activeModule, setActiveModule, moduleIds: selectableModuleIds });
    const allSelectableModules = useMemo(() => [...selectableModules, ...reports.map((report): ModuleConfig => ({
        name: reportTabKey(report), requestName: 'report', attributes: {},
    }))], [selectableModules, reports]);
    const allSelectableIds = useMemo(() => allSelectableModules.map((module) => module.name), [allSelectableModules]);
    useSwitchModuleCommand(frontendAgentCommandController, activeModule, allSelectableIds, setActiveModule);
    const items: MenuProps['items'] = useMemo(() => [...selectableModules.map(config => ({
        label: <span data-whats-new-module={config.name}>{getIcon(config.name)}</span>,
        key: config.name,
    })), ...reports.map((report) => ({
        key: reportTabKey(report),
        label: <span className="report-tab-label">
            <span className="report-tab-title" title={report.title}>{report.title}</span>
            <button type="button" className="report-tab-close" aria-label={reportT('reportCloseTab', { title: report.title })}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); closeReport(report.artifactId); }}>×</button>
        </span>,
    }))], [selectableModules, reports, closeReport, t, reportT]);
    const onClick: MenuProps['onClick'] = e => {
        if (e.domEvent.nativeEvent.isTrusted) frontendAgentCommandController.userSelectedModule(e.key);
        setReportRequest(undefined);
        setActiveModule(e.key);
    };

    useEffect(() => {
        return () => {
            moduleBridgeCleanupRef.current.forEach((cleanup) => cleanup());
            moduleBridgeCleanupRef.current.clear();
            moduleFramesRef.current.clear();
        };
    }, []);

    useEffect(() => {
        if (activeModule.startsWith('report:')) return;
        connector.send({
            event: 'moduleActive',
            to: activeModule,
            body: {
                moduleName: activeModule,
            },
        });
    }, [activeModule]);

    useEffect(() => {
        const fetchModuleConfigData = async (): Promise<void> => {
            try {
                const { configs }: any = await getModuleConfig();
                const pluginModulesConfig: ModuleConfig[] = [];
                (configs as string[]).forEach(item => {
                    const config: ModuleConfig = { name: '', requestName: '', attributes: {} };
                    Object.assign(config, safeJSONParse(item));
                    if (isAllowedIframeSrc(config.attributes.src)) {
                        pluginModulesConfig.push(config);
                    }
                });

                setMergedModulesConfig(prevConfig => ([
                    ...prevConfig,
                    ...pluginModulesConfig,
                ]));
            } catch (error) {
                message.error('Plugin load error');
            }
        };

        if (session.defaultConnected) {
            fetchModuleConfigData();
        }
    }, [session.defaultConnected]);

    useEffect(() => {
        // 删除工程的场景：不改变页签
        if (session.isBinary === null && session.isCluster === null) {
            setDataCompose(previous => ({ ...previous, hasNumaData: session.hasNumaData }));
            return;
        }
        setScene(session.scene);
        setDataCompose({
            hasCachelineRecords: session.hasCachelineRecords,
            isRL: session.isRL,
            isFullDb: session.isFullDb,
            hasNumaData: session.hasNumaData,
        });
    }, [session.isBinary, session.isCluster, session.hasCachelineRecords, session.isOnlyTraceJson, session.isIE, session.isLeaks, session.isTriton, session.isRL, session.isHybridParse, session.isFullDb, session.hasNumaData]);

    // 展开时由 column-gap 留白，收起时留白回到模块内部。保持 iframe 地址不变，保留选区和筛选状态。
    useLayoutEffect(() => {
        if (sessionPanelVisibleRef.current === showSessionPanel) return;
        sessionPanelVisibleRef.current = showSessionPanel;
        for (const { name, workspaceGutter } of availableModules) {
            if (workspaceGutter && moduleFramesRef.current.has(name)) {
                connector.send({ event: 'workspace/gutter', to: name, body: { externalGutter: showSessionPanel } });
            }
        }
    }, [showSessionPanel, availableModules]);

    // 添加监听新的页签加载后发送当前工程
    useEffect(() => {
        const syncModuleFrames = (): void => {
            const currentFrames = new Map(getModuleFrames()
                .map(frame => [getModuleFrameId(frame), frame] as const)
                .filter(([moduleId]) => moduleId !== ''));

            // Bridge 绑定具体 iframe Window；先注销已移除或被同 ID 新 iframe 替换的旧实例。
            moduleFramesRef.current.forEach((registeredFrame, moduleId) => {
                if (currentFrames.get(moduleId) === registeredFrame) return;
                // Map.get(moduleId) 返回注册 bridge 时保存的 cleanup 函数，?.() 立即调用它以释放旧 bridge 和未完成请求。
                moduleBridgeCleanupRef.current.get(moduleId)?.();
                moduleBridgeCleanupRef.current.delete(moduleId);
                moduleFramesRef.current.delete(moduleId);
                const loadHandler = iframeLoadHandlersRef.current.get(registeredFrame);
                if (loadHandler) registeredFrame.removeEventListener('load', loadHandler);
                iframeLoadHandlersRef.current.delete(registeredFrame);
            });

            const sendBody = {
                event: 'frame/loaded',
                body: {
                    memSnapshotParseAttempt: session.memSnapshotParseAttempt,
                    memSnapshotParseFailure: session.memSnapshotParseFailure,
                    selectedFileType: session.activeDataSource.selectedFileType,
                    selectedFilePath: session.activeDataSource.selectedFilePath,
                    selectedProjectName: session.activeDataSource.projectName,
                    pageInfo: {
                        cluster: session.clusterPageInfo,
                        timeline: session.timelinePageInfo,
                    },
                },
            };
            // 再为新增或替换后的真实 DOM 实例注册 bridge，同一实例不重复注册。
            currentFrames.forEach((frame, moduleId) => {
                const onLoadHandler = (): void => {
                    const currentSession = activeSessionRef.current;
                    connector.send({
                        ...sendBody,
                        body: {
                            ...sendBody.body,
                            externalGutter: sessionPanelVisibleRef.current,
                            selectedFileType: currentSession.activeDataSource.selectedFileType,
                            selectedFilePath: currentSession.activeDataSource.selectedFilePath,
                            selectedProjectName: currentSession.activeDataSource.projectName,
                            memSnapshotParseAttempt: currentSession.memSnapshotParseAttempt,
                            memSnapshotParseFailure: currentSession.memSnapshotParseFailure,
                            pageInfo: {
                                cluster: currentSession.clusterPageInfo,
                                timeline: currentSession.timelinePageInfo,
                            },
                        },
                        to: moduleId,
                    });
                };
                if (moduleFramesRef.current.get(moduleId) === frame) {
                    if (!iframeLoadHandlersRef.current.has(frame)) {
                        iframeLoadHandlersRef.current.set(frame, onLoadHandler);
                        frame.addEventListener('load', onLoadHandler);
                    }
                    return;
                }
                // Map.get(moduleId) 返回旧 bridge 的 cleanup 函数；注册新实例前调用它，避免同 moduleId 的两个 bridge 同时存活。
                moduleBridgeCleanupRef.current.get(moduleId)?.();
                moduleFramesRef.current.set(moduleId, frame);
                const detachCommands = frontendAgentCommandController.attachModuleFrame(moduleId, frame);
                const detachSelections = selectionHub.attachModule(frame);
                moduleBridgeCleanupRef.current.set(moduleId, () => {
                    detachSelections();
                    detachCommands?.();
                });
                iframeLoadHandlersRef.current.set(frame, onLoadHandler);
                frame.addEventListener('load', onLoadHandler);
            });
        };

        syncModuleFrames();
        const observer = new MutationObserver(syncModuleFrames);
        observer.observe(document.body, { childList: true, subtree: true });
        return (): void => {
            observer.disconnect();
            iframeLoadHandlersRef.current.forEach((handler, frame) => {
                frame.removeEventListener('load', handler);
            });
            iframeLoadHandlersRef.current.clear();
        };
    }, [availableModules, session, selectionHub]);

    useEffect(() => {
        setActiveModule((current) => current.startsWith('report:') ? current : getActive(session, scene, current, availableModules));
    }, [scene, availableModules]);
    useEffect(() => {
        const { type, value } = session.actionListener;
        const visibleModuleNames = memoryApplication ? [memoryApplication] : mergedModulesConfig.map(module => module.name);
        if (type === SessionAction.SWITCH_ACTIVE_MODULE && visibleModuleNames.includes(value)) {
            setActiveModule(value);
        }
    }, [session.actionListener]);

    useEffect(() => {
        if (isTriton) {
            setActiveModule(ON_CHIP_MEMORY_MODULE_NAME);
        }
    }, [isTriton]);
    return <Container>
        <div className="tab-toolbar">
            <Menu onClick={onClick} selectedKeys={[activeModule]} mode="horizontal" items={items} />
            <div className="tab-toolbar-actions">
                {process.env.NODE_ENV === 'development'
                    ? <Button size="small" onClick={() => setShowWindowMessageDebugger(true)}>
                        Window Messages
                    </Button>
                    : null}
            </div>
        </div>
        {reportRequest && reports.includes(reportRequest.report) && <ReportActionPanel
            key={reportRequest.key} request={reportRequest} activeModule={activeModule} sourceId={reportSourceId}
            onDismiss={() => setReportRequest(undefined)}
            onReturn={() => {
                setReportRequest(undefined);
                setActiveModule(reportTabKey(reportRequest.report));
            }} />}
        <div className="tab-body" ref={tabBodyRef}>
            <div className="module-frame-area">{availableModules.map(moduleConfig => (
                isMemoryApplication(moduleConfig.name)
                    ? <MemoryApplicationFrame key={moduleConfig.name} application={moduleConfig.name}
                        attributes={moduleConfig.attributes} visible={activeModule === moduleConfig.name}
                        onLoad={() => undefined} />
                    : (isVscodeEnv() && isVscodePluginEnvironment())
                        ? <div
                            {...moduleConfig.attributes}
                            {...(moduleConfig.workspaceGutter ? { [WORKSPACE_GUTTER_ATTRIBUTE]: '' } : {})}
                            key={`frame-${moduleConfig.name}`}
                            id={moduleConfig.name}
                            style={{ display: activeModule === moduleConfig.name ? 'block' : 'none' }}
                            ref={(devRef) => {
                                if (devRef) {
                                    onDivLoad(moduleConfig.name);
                                }
                            }}
                        />
                        : <iframe
                            {...moduleConfig.attributes}
                            src={moduleFrameSrc(moduleConfig)}
                            key={`frame-${moduleConfig.name}`}
                            id={moduleConfig.name}
                            name={moduleConfig.name}
                            style={{ display: activeModule === moduleConfig.name ? 'block' : 'none' }}
                        />
            ))}
            {reports.map((report) => <AgentReportFrame key={report.artifactId} report={report}
                onRevision={() => setReportRequest(current => current?.report === report ? undefined : current)}
                onAction={(binding, revision) => setReportRequest({ ...binding, revision, report, key: crypto.randomUUID() })}
                active={activeModule === reportTabKey(report)} onClose={() => closeReport(report.artifactId)} />)}
            </div>
            <WebAgentSessionPanel
                selectionHub={selectionHub}
                activeModule={activeModule}
                availableModules={allSelectableModules}
                moduleFrameMinWidth={MODULE_FRAME_MIN_WIDTH}
                onRequestClose={onCloseSessionPanel}
                onOpenReport={openReport}
                reportSourceId={reportSourceId}
                session={session}
                show={showSessionPanel}
                tabBodyRef={tabBodyRef}
            />
        </div>
        {process.env.NODE_ENV === 'development'
            ? <WindowMessageDebugger open={showWindowMessageDebugger} onClose={() => setShowWindowMessageDebugger(false)} />
            : null}
        <OnboardingRuntime storage={whatsNewStorage} onSwitchModule={locateReleaseModule} onOpenAssistant={onOpenSessionPanel} />
    </Container>;
});

export default Index;

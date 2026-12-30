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
import { clusterNavigation, navigationContext } from '@/cluster/navigation';
import { ClusterApplicationFrame } from './ClusterApplicationFrame';
import { clusterView, isClusterApplication, isModernClusterEnabled, modernClusterSource } from '@/cluster/viewVersion';
import { isInClusterCompare } from '@/utils/Compare';
import { sendTheme, sendLanguage } from '@/connection/sendNotification';
import { MemoryApplicationFrame } from './MemoryApplicationFrame';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react';
import type { Scene, Session } from '@/entity/session';
import { type MenuProps, message, Menu, Tooltip } from 'antd';
import { safeJSONParse } from '@insight/lib/utils';

import {
    type ModuleConfig,
    modulesConfig,
    getMemoryApplicationName,
    isMemoryApplication,
    ON_CHIP_MEMORY_MODULE_NAME,
    NUMA_MODULE_NAME,
} from '@/moduleConfig';
import styled from '@emotion/styled';
import { SessionAction } from '@/utils/enum';
import { hasOnlyNsysReports } from '../../utils/nsysReports';
import { useTranslation } from 'react-i18next';
import { getModuleConfig } from '@/utils/Request';
import { updateSession } from '@/connection/notificationHandler';
import connector from '@/connection';
import {
    onDivLoad,
    isVscodePluginEnvironment,
    isVscodeEnv,
} from '@/vscode-adapter';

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
        flex-grow: 1;
        height: calc(100% - 40px);
        background: ${(props): string => props.theme.bgColorDark};
        > * {
            height: 100%;
        }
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

const Index = observer(({ session, onActiveModuleChange }: { session: Session; onActiveModuleChange?: (module: string) => void }) => {
    const { t } = useTranslation('framework', { keyPrefix: 'tabs' });
    const version = clusterView.versionFor(session);
    const [scene, setScene] = useState<Scene>('Default');
    const [dataCompose, setDataCompose] = useState<Record<string, boolean>>({});
    const [selectedModule, setActiveModule] = useState('Timeline');
    const [mergedModulesConfig, setMergedModulesConfig] = useState(modulesConfig);
    const iframeLoadHandlersRef = useRef<Map<HTMLIFrameElement, () => void>>(new Map());

    const timelineOnly = hasOnlyNsysReports(session.activeDataSource.children ?? []);
    const availableModules = useMemo(() => timelineOnly
        ? mergedModulesConfig.filter(config => config.name === 'Timeline')
        : getAvailableModules(mergedModulesConfig, scene, dataCompose, session.module, session.activeDataSource.selectedFilePath)
    , [timelineOnly, scene, dataCompose, mergedModulesConfig, session.module, session.activeDataSource.selectedFilePath]);
    const memoryApplication = availableModules.find(config => isMemoryApplication(config.name))?.name;
    // Memory data has one visible entry; hidden modules cannot override its activation.
    const activeModule = timelineOnly ? 'Timeline' : memoryApplication ?? selectedModule;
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
    const items: MenuProps['items'] = useMemo(() => {
        const modules = availableModules.map(config => ({
            label: getIcon(config.name),
            key: config.name,
        }));
        if (memoryApplication) {
            return modules.filter(module => module.key === memoryApplication);
        }
        if (isTriton) {
            return modules.filter(module => module.key === ON_CHIP_MEMORY_MODULE_NAME);
        }
        return modules;
    }, [availableModules, memoryApplication, isTriton, t]);
    const onClick: MenuProps['onClick'] = e => {
        setActiveModule(e.key);
    };

    useEffect(() => { onActiveModuleChange?.(activeModule); }, [activeModule, onActiveModuleChange]);

    useEffect(() => {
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

    // 添加监听新的页签加载后发送当前工程
    useEffect(() => {
        const frames = document.querySelectorAll<HTMLIFrameElement>('iframe:not([data-memory-application]):not([data-cluster-application])');

        Array.from(frames).forEach((frame) => {
            // 设置 onload 监听器等待 iframe 加载完成
            // 如果之前已经有监听器，先清除
            if (iframeLoadHandlersRef.current.has(frame)) {
                frame.onload = null; // 清除已存在的监听器
            }
            // 创建并绑定新的监听器
            const onLoadHandler = (): void => {
                const sendBody = {
                    event: 'frame/loaded',
                    body: {
                        selectedFileType: session.activeDataSource.selectedFileType,
                        selectedFilePath: session.activeDataSource.selectedFilePath,
                        selectedProjectName: session.activeDataSource.projectName,
                        pageInfo: {
                            cluster: session.clusterPageInfo,
                            timeline: session.timelinePageInfo,
                        },
                    },
                };
                connector.send({
                    ...sendBody,
                    to: frame.id,
                });
            };
            // 保存监听器用于后续清除
            iframeLoadHandlersRef.current.set(frame, onLoadHandler);
            frame.onload = onLoadHandler;
        });
        return (): void => {
            iframeLoadHandlersRef.current.forEach((handler, frame) => {
                frame.onload = null; // 移除监听器
            });
            iframeLoadHandlersRef.current.clear(); // 清空 map
        };
    }, [availableModules, session]);

    useEffect(() => {
        const newActiveModule = getActive(session, scene, activeModule, availableModules);
        setActiveModule(newActiveModule);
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
        <Menu onClick={onClick} selectedKeys={[activeModule]} mode="horizontal" items={items} />
        <div className="tab-body">
            {availableModules.map((moduleConfig) => {
                if (isClusterApplication(moduleConfig.name) && isModernClusterEnabled()) {
                    return <ClusterApplicationFrame key={`${moduleConfig.name}-${version}`} name={moduleConfig.name}
                        modern={version === 'modern'} visible={activeModule === moduleConfig.name}
                        src={version === 'modern' ? modernClusterSource(moduleConfig.name) : moduleConfig.attributes.src}
                        onReady={(ready) => {
                            connector.send({
                                event: 'frame/loaded',
                                to: moduleConfig.name,
                                body: {
                                    selectedProjectName: session.activeDataSource.projectName,
                                    selectedFileType: session.activeDataSource.selectedFileType,
                                    selectedFilePath: session.activeDataSource.selectedFilePath,
                                    pageInfo: { cluster: session.clusterPageInfo, timeline: session.timelinePageInfo },
                                },
                            });
                            connector.send({ event: 'clusterBaselineToggle', to: moduleConfig.name, body: { status: isInClusterCompare() } });
                            sendTheme(moduleConfig.name); sendLanguage(moduleConfig.name);
                            if (ready) {
                                const intent = clusterNavigation.mounted(moduleConfig.name, navigationContext(session.activeDataSource.projectName, session.clusterPageInfo.selectedClusterPath));
                                if (intent) { connector.send({ to: moduleConfig.name, event: intent.event, body: intent.body }); }
                            }
                        }} />;
                }
                return isMemoryApplication(moduleConfig.name)
                    ? <MemoryApplicationFrame key={moduleConfig.name} application={moduleConfig.name}
                        visible={activeModule === moduleConfig.name}
                        attributes={moduleConfig.attributes}
                        onLoad={() => {
                            connector.send({
                                event: 'frame/loaded',
                                to: moduleConfig.name,
                                body: {
                                    selectedFileType: session.activeDataSource.selectedFileType,
                                    selectedFilePath: session.activeDataSource.selectedFilePath,
                                    selectedProjectName: session.activeDataSource.projectName,
                                    pageInfo: { cluster: session.clusterPageInfo, timeline: session.timelinePageInfo },
                                },
                            });
                        }} />
                    : (isVscodeEnv() && isVscodePluginEnvironment())
                        ? (
                            <div
                                {...moduleConfig.attributes}

                                key={`frame-${moduleConfig.name}`}
                                id={moduleConfig.name}
                                style={{ display: activeModule === moduleConfig.name ? 'block' : 'none' }}
                                ref={(devRef) => {
                                    if (devRef) {
                                        onDivLoad(moduleConfig.name);
                                    }
                                }}
                            />
                        )
                        : (
                            <iframe
                                {...moduleConfig.attributes}
                                key={`frame-${moduleConfig.name}`}
                                id={moduleConfig.name}
                                name={moduleConfig.name}
                                style={{ display: activeModule === moduleConfig.name ? 'block' : 'none' }}
                            />
                        );
            })}
        </div>
    </Container>;
});

export default Index;

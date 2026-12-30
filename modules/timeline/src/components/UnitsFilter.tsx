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
import { useTheme } from '@emotion/react';
import styled from '@emotion/styled';
import { Tooltip, Select } from '@insight/lib/components';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react';
import React, { useEffect, useRef, useState } from 'react';
import { FilterIcon, HelpIcon } from '@insight/lib/icon';
import type { Session } from '../entity/session';
import { CustomButton } from './base/StyledButton';
import type { InsightUnit } from '../entity/insight';
import type { CardMetaData, CounterMetaData, MetaDataInnerBase } from '../entity/data';
import { PMU_GROUP_NAME } from '../entity/pmuCounter';
import { isGpuCard, NSYS_GPU } from '../utils/cardCapabilities';
import { getCounterLaneDisplayName } from '../insight/units/counterUnit';
import { useTranslation } from 'react-i18next';

const CustomDiv = styled.div`
    display: flex;
    align-items: center;
    border-radius: 2px;
    padding: 0 8px;
    .chooseResult {
        display: flex;
        margin-bottom: 0;
        list-style: none;
        padding: 0;
        li {
            display: flex;
            align-items: center;
            height: 24px;
            padding-right: 8px;
            font-size: 14px;
            white-space: nowrap;
            color: ${(props): string => props.theme.deviceProcessContentFontColor};
            background: ${(props): string => props.theme.multiSelectBgColor};
            border-radius: 12px;
            margin: 0 5px;
            .icon {
                width: 12px;
                height: 12px;
                margin-left: 5px;
                fill: ${(props): string => props.theme.buttonColor.enableClickColor};
            }
            & > div {
                padding-left: 8px;
            }
            .ant-select {
                color: ${(props): string => props.theme.deviceProcessContentFontColor};
                .ant-select-selector {
                    height: 24px;
                    border: none;
                    padding: 0 5px;
                    background-color: transparent;
                    .ant-select-selection-search input {
                        height: 24px;
                    }
                    .ant-select-selection-item {
                        display: flex;
                        align-items: center;
                        height: 24px;
                        padding-right: 0;
                    }
                }
                // select禁用的时候颜色不变
                &.ant-select-disabled .ant-select-selector {
                    color: ${(props): string => props.theme.deviceProcessContentFontColor};
                }
                // 去掉下拉三角按钮
                .ant-select-arrow {
                    display: none;
                }
                .ant-select-dropdown {
                    width: 200px!important;
                    border-radius: 16px;
                    left: -7px !important;
                    background: ${(props): string => props.theme.deviceProcessBackgroundColor};
                    .rc-virtual-list-holder-inner {
                        & > div {
                            border-radius: 10px;
                            color: ${(props): string => props.theme.filterColor};
                        }
                        .ant-select-item-option-active {
                            color: ${(props): string => props.theme.filterColor} !important;
                            background-color: ${(props): string => props.theme.filterSelectActiveBgColor} !important;
                        }
                    }
                }
            }
        }
    }
    .searchResult {
        color: ${(props): string => props.theme.svgBackgroundColor};
        font-size: 12px;
        white-space: nowrap;
    }
`;

const FixedTooltipWrapper = styled.div`
    position: absolute;
    top: 15px;
    right: 24px;
`;

export interface UnitFilterOption {
    label: string;
    value: string;
}

interface UnitFilterNodeContext {
    unit: InsightUnit;
    key: string;
    path: string[];
    isFilterable: boolean;
    isNsys: boolean;
}

const FILTERABLE_UNIT_NAMES = new Set(['Label', 'Process', 'Thread', 'Counter', 'LLC Cache', 'Thread State']);
const THREAD_NAME_UNIT_NAMES = new Set(['Thread', 'Counter', 'LLC Cache', 'Thread State']);
const MAX_FILTER_DEPTH = 100;

export const normalizeUnitFilterName = (name = ''): string => name.replace(/\(\d{0,12}\)/, '').trim();

export const getUnitFilterName = (unit: InsightUnit): string => {
    const metadata = unit.metadata as MetaDataInnerBase;
    // CPU labels only organize PMU events; filtering an event applies to every logical CPU.
    if (metadata.metaType === 'PMU_COUNTER' && metadata.pmu !== undefined) {
        if (metadata.pmu.kind === 'group') { return PMU_GROUP_NAME; }
        if (metadata.pmu.kind === 'cpu') { return ''; }
        if (metadata.pmu.kind === 'event') { return normalizeUnitFilterName(metadata.pmu.eventName ?? metadata.threadName); }
    }
    if (THREAD_NAME_UNIT_NAMES.has(unit.name)) {
        return normalizeUnitFilterName(metadata.threadName);
    }
    return normalizeUnitFilterName(metadata.processName);
};

const isPmuCpuLane = (unit: InsightUnit): boolean => {
    const metadata = unit.metadata as MetaDataInnerBase;
    return metadata.metaType === 'PMU_COUNTER' && metadata.pmu?.kind === 'cpu';
};

// Hidden, merged-away and multi-device-hidden lanes are not rendered, so they must not be
// offered as filter options or take part in filtering.
const isUnitHidden = (unit: InsightUnit): boolean => {
    const { isUnitVisible, isMerged, isMultiDeviceHidden } = unit as Partial<InsightUnit>;
    return isUnitVisible === false || isMerged === true || isMultiDeviceHidden === true;
};

// Keep the logical key based on the normalized filter name, but show the same text the lane
// renders (ordinary counters append their unit to the name, e.g. "Bandwidth (B/s)").
const getUnitFilterLabelName = (unit: InsightUnit, filterName: string): string => {
    if (unit.name === 'Counter' && filterName !== '') {
        const metadata = unit.metadata as CounterMetaData;
        if (metadata.metaType !== 'PMU_COUNTER' && Array.isArray(metadata.dataType)) {
            return getCounterLaneDisplayName(metadata);
        }
    }
    return filterName;
};

const getNsysUnitFilterName = (unit: InsightUnit): string => {
    if (unit.metadata.metaType === NSYS_GPU) { return 'CUDA Hardware'; }
    return unit.metadata.nsysTrackKind === 'cuda_api' ? 'CUDA API' : '';
};

const getCardContext = (unit: InsightUnit): UnitFilterNodeContext => ({
    unit, key: '', path: [], isFilterable: false, isNsys: isGpuCard(unit),
});

const getChildContexts = (parent: UnitFilterNodeContext): UnitFilterNodeContext[] => {
    const { key: parentKey, path: parentPath, isNsys } = parent;
    const children = parent.unit.children ?? [];
    const siblingOccurrences = new Map<string, number>();
    return children.filter(unit => !isUnitHidden(unit) && !(isNsys && unit.name === 'Empty')).map(unit => {
        if (isNsys) {
            // A report shares each CUDA category across all processes and devices, independently of profiling paths.
            const category = getNsysUnitFilterName(unit);
            return { unit, key: 'nsys:' + category, path: [category], isFilterable: category !== '', isNsys };
        }
        const filterName = getUnitFilterName(unit);
        if (filterName === '' && isPmuCpuLane(unit)) {
            // PMU CPU lanes only organize events; keep them transparent so an event shares one
            // logical key across every CPU.
            return { unit, isNsys, key: parentKey, path: parentPath, isFilterable: false };
        }
        const segmentBase = filterName === ''
            ? `${unit.name}:~`
            : `${unit.name}:${encodeURIComponent(filterName)}`;
        const occurrence = siblingOccurrences.get(segmentBase) ?? 0;
        siblingOccurrences.set(segmentBase, occurrence + 1);
        const segment = `${segmentBase}:${occurrence}`;
        return {
            unit,
            isNsys,
            key: parentKey === '' ? segment : `${parentKey}/${segment}`,
            // Anonymous lanes stay out of labels but keep a private segment so that sibling
            // branches with the same visible names never share a logical key.
            path: filterName === '' ? parentPath : [...parentPath, getUnitFilterLabelName(unit, filterName)],
            isFilterable: filterName !== '' && FILTERABLE_UNIT_NAMES.has(unit.name),
        };
    });
};

const expandUnit = (unit: InsightUnit): void => {
    // Lanes without children that cannot be collapsed have no way to be collapsed again once
    // marked expanded, which also disables dragging them in UnitInfo.
    if (!unit.children?.length && (!unit.collapsible || unit.collapseAction === undefined)) {
        return;
    }
    if (unit.collapsible && !unit.isExpanded) {
        delete unit.onceExpand;
        unit.collapseAction?.(unit);
    }
    unit.isExpanded = true;
};

const displayUnitTree = (unit: InsightUnit, loopIndex = 0): void => {
    const MaxLoop = 100;
    if (loopIndex > MaxLoop) {
        return;
    }
    unit.isDisplay = true;
    unit.children?.forEach(child => {
        displayUnitTree(child, loopIndex + 1);
    });
};

/**
 * 开始过滤会话中的单位和卡片。
 * @param session - 当前会话对象。
 * @param cardSelection - 选中的卡片名称数组。
 * @param unitSelection - 选中的单位名称数组。
 */
export const startFilter = (session: Session, cardSelection: string[], unitSelection: string[]): void => {
    runInAction(() => {
        const selectedCards: InsightUnit[] = [];
        for (const card of session.units) {
            if (cardSelection.length > 0 && !cardSelection.includes((card.metadata as CardMetaData).cardName)) {
                card.isDisplay = false;
                continue;
            }
            displayUnitTree(card);
            selectedCards.push(card);
        }
        if (unitSelection.length > 0) {
            doUnitsFilter(selectedCards, unitSelection);
        }
        if (cardSelection.length > 0 || unitSelection.length > 0) {
            session.singleLinkLine = {};
        }
    });
};

/**
 * 执行单位过滤，根据选中的单位名称显示或隐藏单位。
 * @param flattenUnits - 扁平化的单位数组。
 * @param selectValues - 选中的单位名称数组。
 */
export const doUnitsFilter = (flattenUnits: InsightUnit[], selectValues: string[]): void => {
    const selectedKeys = new Set(selectValues);
    runInAction(() => {
        flattenUnits.forEach(unit => {
            // Cards already excluded by the card filter must not be traversed, otherwise their
            // collapsed lanes would be expanded as a side effect of filtering another card.
            if (!unit.isDisplay || isUnitHidden(unit)) {
                return;
            }
            let hasMatchUnit = false;
            getChildContexts(getCardContext(unit)).forEach(context => {
                hasMatchUnit = filterUnitTree(context, selectedKeys, 0) || hasMatchUnit;
            });
            unit.isDisplay = hasMatchUnit;
            if (hasMatchUnit) {
                expandUnit(unit);
            }
        });
    });
};

const filterUnitTree = (
    context: UnitFilterNodeContext,
    selectedKeys: Set<string>,
    depth: number,
    isAncestorSelected = false,
): boolean => {
    const { unit, key, isFilterable } = context;
    if (depth > MAX_FILTER_DEPTH) {
        unit.isDisplay = isAncestorSelected;
        return false;
    }
    // Structural lanes (e.g. PMU CPUs) inherit their parent's key. Only a lane that owns a
    // filter option may be treated as an explicit match, otherwise selecting the parent would
    // expand every structural lane such as all CPUs.
    if (isFilterable && selectedKeys.has(key)) {
        // A selected parent keeps its whole subtree visible. Keep walking the subtree so that
        // other explicitly selected lanes below it also expand their collapsed ancestors.
        displayUnitTree(unit);
        expandUnit(unit);
        getChildContexts(context).forEach(childContext => {
            filterUnitTree(childContext, selectedKeys, depth + 1, true);
        });
        return true;
    }

    let hasMatchUnit = false;
    getChildContexts(context).forEach(childContext => {
        hasMatchUnit = filterUnitTree(childContext, selectedKeys, depth + 1, isAncestorSelected) || hasMatchUnit;
    });
    unit.isDisplay = isAncestorSelected || hasMatchUnit;
    if (hasMatchUnit) {
        expandUnit(unit);
    }
    return hasMatchUnit;
};

export const useApplyUnitFilters = (session: Session, cards: string[], units: string[], unitCount: number): void => {
    const wasFiltering = useRef(false);
    useEffect(() => {
        const isFiltering = cards.length > 0 || units.length > 0;
        if (isFiltering || wasFiltering.current) {
            startFilter(session, cards, units);
        }
        wasFiltering.current = isFiltering;
    }, [session, cards, units, unitCount]);
};

// Count visible nodes during collection so appended lanes reapply active filters even when the option keys stay the same.
const collectUnitOptions = (
    parent: UnitFilterNodeContext,
    optionMap: Map<string, UnitFilterOption>,
    depth = 0,
): number => {
    if (depth > MAX_FILTER_DEPTH) {
        return 0;
    }
    let count = 0;
    getChildContexts(parent).forEach(context => {
        const { key, path, isFilterable } = context;
        if (isFilterable && !optionMap.has(key)) {
            optionMap.set(key, { label: path.join(' / '), value: key });
        }
        count += 1 + collectUnitOptions(context, optionMap, depth + 1);
    });
    return count;
};

const distinguishDuplicateLabels = (options: UnitFilterOption[]): UnitFilterOption[] => {
    const labelCounts = options.reduce<Map<string, number>>((counts, option) => {
        counts.set(option.label, (counts.get(option.label) ?? 0) + 1);
        return counts;
    }, new Map());
    const labelIndexes = new Map<string, number>();
    return options.map(option => {
        if ((labelCounts.get(option.label) ?? 0) < 2) {
            return option;
        }
        const index = (labelIndexes.get(option.label) ?? 0) + 1;
        labelIndexes.set(option.label, index);
        return { ...option, label: `${option.label} [${index}]` };
    });
};

export const getUnitsFilterOptions = (session: Session): {
    cardOptions: UnitFilterOption[];
    unitOptions: UnitFilterOption[];
    unitCount: number;
} => {
    let unitCount = 0;
    const cardOptions: UnitFilterOption[] = [];
    const cardNames = new Set<string>();
    const unitOptionMap = new Map<string, UnitFilterOption>();
    session.units.forEach(cardUnit => {
        // Skip hidden cards together with their exclusive lanes so they never show up as
        // options that would render an empty timeline when selected.
        if (isUnitHidden(cardUnit)) {
            return;
        }
        const cardName = (cardUnit.metadata as CardMetaData).cardName ?? '';
        if (cardName !== '' && !cardNames.has(cardName)) {
            cardNames.add(cardName);
            cardOptions.push({ label: cardName, value: cardName });
        }
        // Card is deliberately excluded so the same logical lane key works across ranks.
        unitCount += 1 + collectUnitOptions(getCardContext(cardUnit), unitOptionMap);
    });
    return {
        cardOptions,
        unitCount,
        unitOptions: distinguishDuplicateLabels([...unitOptionMap.values()]),
    };
};

export const filterOptionByLabel = (input: string, option?: { label?: unknown }): boolean =>
    typeof option?.label === 'string' && option.label.toLowerCase().includes(input.toLowerCase());

/**
 * 移除已失效的选项值（如取消合并后的合并泳道），没有变化时返回原数组引用。
 */
export const pruneSelectionByOptions = (selection: string[], options: UnitFilterOption[]): string[] => {
    if (selection.length === 0) {
        return selection;
    }
    const availableValues = new Set(options.map(option => option.value));
    const validSelection = selection.filter(value => availableValues.has(value));
    return validSelection.length === selection.length ? selection : validSelection;
};

/**
 * 渲染分类搜索内容组件。
 * @param session - 包含单元的会话对象。
 * @returns JSX元素
 */
const CategorySearchContent = (session: Session): JSX.Element => {
    const theme = useTheme();
    const { cardOptions, unitOptions, unitCount } = getUnitsFilterOptions(session);
    const [cardSelection, setCardSelection] = useState<string[]>([]);
    const [unitSelection, setUnitSelection] = useState<string[]>([]);
    const { t } = useTranslation();
    const optionsKey = JSON.stringify([
        cardOptions.map(option => option.value),
        unitOptions.map(option => option.value),
    ]);

    // 切换项目时 session.projectName 改变，触发 selectValue 重置
    useEffect(() => {
        setCardSelection([]);
        setUnitSelection([]);
    }, [session.projectName]);

    useApplyUnitFilters(session, cardSelection, unitSelection, unitCount);

    useEffect(() => {
        if (session.units.length === 0) {
            setCardSelection([]);
            setUnitSelection([]);
        }
    }, [session.units.length]);

    // 隐藏泳道、合并或取消合并会改变可选项，及时移除已失效的选择并重新应用筛选。
    useEffect(() => {
        const latest = getUnitsFilterOptions(session);
        setCardSelection(prev => pruneSelectionByOptions(prev, latest.cardOptions));
        setUnitSelection(prev => pruneSelectionByOptions(prev, latest.unitOptions));
    }, [session, optionsKey]);

    return (
        <CustomDiv theme={theme}>
            <div style={ { margin: '8px' } }>
                <div style={ { marginBottom: '8px' } }>{ t('Card Filter', { ns: 'timeline' }) }</div>
                <Select
                    id={ 'select-card-filter-content' }
                    mode="multiple"
                    allowClear
                    showSearch
                    filterOption={ filterOptionByLabel }
                    placeholder={ t('Please select card', { ns: 'timeline' }) }
                    options={ cardOptions }
                    width={ 280 }
                    value={ cardSelection }
                    onChange={ (val: string[]) => setCardSelection(val) }
                >
                </Select>
                <div
                    style={ { marginBottom: '8px', marginTop: '16px' } }>{ t('Units Filter', { ns: 'timeline' }) }</div>
                <Select
                    id={ 'select-unit-filter-content' }
                    mode="multiple"
                    allowClear
                    showSearch
                    filterOption={ filterOptionByLabel }
                    placeholder={ t('Please select unit', { ns: 'timeline' }) }
                    options={ unitOptions }
                    width={ 280 }
                    value={ unitSelection }
                    onChange={ (val: string[]) => setUnitSelection(val) }
                >
                </Select>
            </div>
            <FixedTooltipWrapper>
                <Tooltip placement="bottom" title={t('Filter ToolTip', { ns: 'timeline' })}>
                    <HelpIcon style={{ cursor: 'pointer' }} height={20} width={20} />
                </Tooltip>
            </FixedTooltipWrapper>
        </CustomDiv>
    );
};

/**
 * UnitsFilter组件是一个用于过滤的按钮组件，它使用了observer来观察状态变化。
 * @param {Object} props - 组件的属性
 * @param {Session} props.session - 会话信息
 * @returns {JSX.Element | null} 返回一个JSX元素或null
 */
export const UnitsFilter = observer(({ session }: { session: Session}): JSX.Element | null => {
    // 定义一个状态来控制按钮的强调和暂停效果
    const [customButtonProps, updateCustomButtonProps] = useState({
        isEmphasize: false,
        isSuspend: false,
    });

    /**
     * tooltip显隐控制悬浮效果的函数
     * @param {boolean} visible - tooltip是否可见
     */
    const onTooltipVisibleChange = (visible: boolean): void => {
        // 更新按钮的暂停状态
        updateCustomButtonProps({ ...customButtonProps, isSuspend: visible });

        // 设置一个定时器，用于更新所有输入框的maxlength属性
        setTimeout(() => {
            const inputs = document.querySelectorAll('input');
            inputs.forEach(input => {
                input.setAttribute('maxlength', '200');
            });
        });
    };

    // 创建一个引用，用于指向HTMLButtonElement
    const ref = useRef<HTMLButtonElement>(null);

    // 使用useTranslation钩子来获取翻译函数
    const { t } = useTranslation();

    // 返回一个带有tooltip的自定义按钮组件
    return (
        <Tooltip overlayStyle={{ maxWidth: 1000 }}
            overlayInnerStyle={{ borderRadius: 2 }}
            title={CategorySearchContent(session)}
            trigger="click"
            onOpenChange={onTooltipVisibleChange}
            overlayClassName="insight-category-search-overlay"
            align={{ offset: [-8, 3] }}
            zIndex={1040}
        >
            <CustomButton data-testid={'tool-filter'} tooltip={t('tooltip:filter')} icon={FilterIcon as any} { ...customButtonProps } ref={ref}/>
        </Tooltip>
    );
});

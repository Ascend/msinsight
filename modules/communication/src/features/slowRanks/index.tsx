/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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
import React from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button, MITooltipHelp, Tooltip } from '@insight/lib/components';
import { ResizeTable as Table } from '@insight/lib/resize';
import type { SlowRank, SlowRanks as Data } from '../../domain/types';
import type { Highlight } from '../operatorTimeline';
import { SlowRankPanel, SlowRankTitle, SlowRankDescription, SlowRankTable } from './styles';

const milliseconds = (value: number): string => (value / 1000).toFixed(6);
type OnHighlight = (target: Highlight) => void;

function OperatorTable({ rank, fastRankId, onHighlight }: { rank: SlowRank; fastRankId: string; onHighlight: OnHighlight }): JSX.Element {
    const { t, i18n } = useTranslation('communication', { keyPrefix: 'slowRankList' });
    const title = (label: string, help: string): JSX.Element => <Tooltip title={t(`ExpandedTable.tooltip.${help}`)}><span>{t(label)} ⓘ</span></Tooltip>;
    const rows = rank.opList.map((op, index) => ({ ...op, topK: `Top ${index + 1}` }));
    return <Table size="small" rowKey="topK" dataSource={rows} scroll={{ x: 1000 }} pagination={{
        pageSize: 5,
        hideOnSinglePage: true,
        showSizeChanger: false,
        showQuickJumper: false,
        showTotal: total => i18n.t('PaginationTotal', { total }),
    }} columns={[
        { title: t('Index'), dataIndex: 'topK', width: 80 },
        { title: t('Operator Name'), dataIndex: 'name', ellipsis: true },
        { title: title('Elapse Time Difference(ms)', 'ElapseTimeDifference'), dataIndex: 'diffTime', render: milliseconds },
        { title: title('Elapse Time on Current Rank(ms)', 'ElapseTimeOnCurrentRank'), dataIndex: 'elapseTime', render: milliseconds },
        { title: title('Elapse Time on Fastest Rank(ms)', 'ElapseTimeOnFastestRank'), dataIndex: 'maxTime', render: milliseconds },
        {
            title: t('Action'),
            key: 'action',
            width: 180,
            render: (_, op) => <Button type="link" onClick={() => onHighlight({
                rankId: rank.rankId,
                fastRankId,
                name: op.name,
                startTime: op.startTime / 1000,
                fastStartTime: op.maxStartTime / 1000,
            })}>{t('Find in Communication')}</Button>,
        },
    ]} />;
}

export function SlowRanks({ data, onHighlight }: { data: Data; onHighlight: OnHighlight }): JSX.Element {
    const { t } = useTranslation('communication');
    const title = (label: string, help: string): JSX.Element => <Tooltip title={t(`slowRankList.RankTable.tooltip.${help}`)}><span>{t(`slowRankList.${label}`)} ⓘ</span></Tooltip>;
    if (!data.hasAdvice) { return <></>; }
    return <SlowRankPanel>
        <SlowRankTitle aria-label={t('Advice')}>
            {t('Advice')} <MITooltipHelp title={t('slowRankList.TitleTooltip', { joinArrays: '\n\n' })} />
        </SlowRankTitle>
        <SlowRankDescription>{data.data.length
            ? <Trans t={t} i18nKey="modern.slowRankAdvice" values={{ fastRankId: data.fastRankId, fastTotalElapseTime: milliseconds(data.fastTotalElapseTime) }}
                components={{ strong: <strong /> }} />
            : t('slowRankList.NoSlowRankDesc')}</SlowRankDescription>
        {data.data.length > 0 && <SlowRankTable><Table size="small" rowKey="rankId" dataSource={data.data} pagination={false} expandable={{
            rowExpandable: rank => rank.opList.length > 0,
            expandedRowRender: rank => <OperatorTable rank={rank} fastRankId={data.fastRankId} onHighlight={onHighlight} />,
        }} columns={[
            { title: t('slowRankList.Rank ID'), dataIndex: 'rankId', width: '20%' },
            { title: title('Elapse Time Difference(ms)', 'ElapseTimeDifference'), dataIndex: 'totalDiffTime', render: milliseconds },
            { title: title('Elapse Time(ms)', 'ElapseTime'), dataIndex: 'totalElapseTime', render: milliseconds },
        ]} /></SlowRankTable>}
    </SlowRankPanel>;
}

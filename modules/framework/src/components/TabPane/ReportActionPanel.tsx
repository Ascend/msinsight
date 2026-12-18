/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Modal, Radio } from 'antd';
import styled from '@emotion/styled';
import { useTranslation } from 'react-i18next';
import { reportTabKey, type AgentReportReference, type ReportBinding } from '@insight/lib/AgentReport';
import { frontendAgentCommandController as controller } from '../../agent/frontendAgentCommandController';
import { planReportAction, ReportNavigationError, runReportAction } from './reportNavigation';

export interface ReportRequest extends ReportBinding {
    key: string;
    report: AgentReportReference;
    revision: AgentReportReference;
}

const ApprovalModal = styled(Modal)`
    .ant-modal-footer { padding-block: 12px; }
`;

const Preview = styled.div`
    display: grid;
    gap: 12px;
    overflow-wrap: anywhere;
    .ant-radio-group { display: grid; gap: 8px; }
    .steps { padding: 10px 12px; max-height: 34vh; overflow: auto; background: ${p => p.theme.bgColorDark}; }
    code { display: block; white-space: pre-wrap; }
    code + code { margin-top: 8px; }
`;

const Status = styled.div`
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 12px;
    background: ${p => p.theme.bgColorLight};
    color: ${p => p.theme.textColorPrimary};
    padding: 6px 12px;
    border-bottom: 1px solid ${p => p.theme.borderColor};
    font-size: 12px;
    span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    span[role="alert"] { color: ${p => p.theme.dangerColor}; }
    button { cursor: pointer; border: 0; background: transparent; color: ${p => p.theme.primaryColor}; white-space: nowrap; }
    button:last-child { margin-left: auto; }
`;

interface Props {
    request: ReportRequest;
    sourceId: string | null;
    activeModule: string;
    onDismiss: () => void;
    onReturn: () => void;
}

export function ReportActionPanel({ request, sourceId, activeModule, onDismiss, onReturn }: Props): JSX.Element {
    const { t, i18n } = useTranslation('insightWebAgent');
    const { t: tabName } = useTranslation('framework', { keyPrefix: 'tabs' });
    const [index, setIndex] = useState(0);
    const [status, setStatus] = useState<'confirm' | 'running' | 'requested' | 'completed' | 'unconfirmed' | 'failed'>('confirm');
    const [error, setError] = useState<string>();
    const execution = useRef<AbortController>();
    const action = request.actions[index];
    const label = (item: typeof action): string => i18n.language.startsWith('en') && item.labelEn ? item.labelEn : item.label;
    const plan = useMemo(() => planReportAction(action, controller), [action]);
    const atReport = activeModule === reportTabKey(request.report);
    const stale = sourceId !== request.sourceId;
    const toTimeline = action.command === 'Communication.locateInTimeline';
    const destination = toTimeline ? `${tabName('Communication')} → ${tabName('Timeline')}` : tabName(plan.moduleId);

    useLayoutEffect(() => () => { execution.current?.abort(); }, []);
    useLayoutEffect(() => {
        if (stale && status === 'running') {
            execution.current?.abort();
            setError(t('reportActionStale'));
            setStatus('failed');
        }
        if (!atReport && (status === 'confirm' || (activeModule !== plan.moduleId && !(toTimeline && activeModule === 'Timeline')))) {
            onDismiss();
        }
    }, [activeModule, atReport, plan.moduleId, stale, status, toTimeline, onDismiss, t]);

    const approve = async (): Promise<void> => {
        if (execution.current !== undefined || stale || !atReport) return;
        const operation = new AbortController();
        execution.current = operation;
        setStatus('running');
        try {
            const result = await runReportAction(controller, plan, request.sourceId, operation.signal);
            if (!operation.signal.aborted) setStatus(result);
        } catch (reason) {
            if (operation.signal.aborted) return;
            setError(reason instanceof ReportNavigationError
                ? t(reason.message)
                : t('actionFailed', { error: reason instanceof Error ? reason.message : String(reason) }));
            setStatus('failed');
        }
    };

    if (!stale && status === 'confirm') {
        return <ApprovalModal open title={t('actionApprovalTitle')} okText={t('actionApprove')} cancelText={t('cancel')}
            onOk={() => { void approve(); }} onCancel={onDismiss} maskClosable={false}>
            <Preview>
                <strong>{request.revision.title} · V{request.revision.version}</strong>
                {request.actions.length === 1
                    ? <span>{label(action)}</span>
                    : <Radio.Group value={index} onChange={event => setIndex(event.target.value)}>
                        {request.actions.map((item, i) => <Radio key={item.id} value={i}>{label(item)}</Radio>)}
                    </Radio.Group>}
                <div>{t('reportActionDestination', { destination })}</div>
                <div>{t(`reportActionDescriptions.${action.command}`)}</div>
                <div className="steps" aria-label={t('actionDetails')}>
                    {plan.steps.map(step => <code key={step.command}>{step.command} {JSON.stringify(step.args)}</code>)}
                </div>
            </Preview>
        </ApprovalModal>;
    }
    const messages = {
        confirm: '',
        running: t('actionExecuting'),
        requested: t('reportActionRequested'),
        completed: t('actionSucceeded'),
        unconfirmed: t('reportActionUnconfirmed'),
        failed: error ?? t('reportActionUnavailable'),
    };
    const feedback = stale ? t('reportActionStale') : messages[status];
    const description = label(action) + ' · ' + feedback;
    return <Status>
        {!atReport && <button type="button" title={request.revision.title} onClick={onReturn}>← {t('reportActionReturn')}</button>}
        <span role={stale || status === 'failed' || status === 'unconfirmed' ? 'alert' : 'status'} title={description}>{description}</span>
        <button type="button" onClick={onDismiss} aria-label={t('reportActionDismiss')}>✕</button>
    </Status>;
}

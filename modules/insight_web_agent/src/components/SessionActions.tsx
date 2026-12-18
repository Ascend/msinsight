/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchSessionActions } from '../api';
import type { ActionItem, SessionItem } from '../types';
import { MessageAction } from './ActionBlock';

// Coalesce markers mounted together, including repeated references in the same streamed answer.
const createResolver = (agent: string, sessionId: string) => {
    const pending = new Map<string, Array<(item: ActionItem | 'failed' | null) => void>>();
    const flush = async (): Promise<void> => {
        const batch = new Map(pending);
        pending.clear();
        const ids = [...batch.keys()];
        for (let i = 0; i < ids.length; i += 100) {
            const keys = ids.slice(i, i + 100);
            try {
                const result = await fetchSessionActions(agent, sessionId, keys);
                if (!Array.isArray(result?.actions) || result.actions.some(item => typeof item?.actionId !== 'string')) {
                    throw new Error('Invalid session actions response');
                }
                const records = new Map(result.actions.map(item => [item.actionId, item]));
                for (const key of keys) batch.get(key)?.forEach(resolve => resolve(records.get(key) ?? null));
            } catch {
                for (const key of keys) batch.get(key)?.forEach(resolve => resolve('failed'));
            }
        }
    };
    return (id: string): Promise<ActionItem | 'failed' | null> => new Promise(resolve => {
        if (!pending.size) queueMicrotask(() => { void flush(); });
        const listeners = pending.get(id) ?? [];
        listeners.push(resolve);
        pending.set(id, listeners);
    });
};

const Resolver = React.createContext<ReturnType<typeof createResolver> | undefined>(undefined);
const SessionBinding = React.createContext<SessionItem | undefined>(undefined);

export const SessionActions = ({ agent, sessionId, session, children }: React.PropsWithChildren<{
    agent?: string; sessionId?: string; session?: SessionItem;
}>): JSX.Element => {
    const resolve = useMemo(() => agent && sessionId ? createResolver(agent, sessionId) : undefined, [agent, sessionId]);
    return <Resolver.Provider key={JSON.stringify([agent, sessionId])} value={resolve}>
        <SessionBinding.Provider value={session}>{children}</SessionBinding.Provider>
    </Resolver.Provider>;
};

export const LegacyAction = ({ action, sourceId }: { action: ActionItem; sourceId?: string }): JSX.Element => {
    const session = useContext(SessionBinding);
    if (session?.projectName && session.projectPath) {
        const bound = { ...action, projectName: session.projectName, projectPath: session.projectPath };
        return <MessageAction action={bound} stored />;
    }
    return <MessageAction action={action} sourceId={sourceId} />;
};

export const ActionReference = ({ id }: { id: string }): JSX.Element => {
    const resolve = useContext(Resolver);
    const { t } = useTranslation('insightWebAgent');
    const [action, setAction] = useState<ActionItem | 'failed' | null>();
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!resolve) return;
        let current = true;
        setAction(undefined);
        void resolve(id).then(item => { if (current) setAction(item); });
        return () => { current = false; };
    }, [id, resolve, attempt]);
    if (!resolve || action === null) return <span>{t('actionMissing')}</span>;
    if (action === 'failed') return <button type="button" className="action-trigger" onClick={() => setAttempt(value => value + 1)}>
        {t('actionLoadRetry')}
    </button>;
    if (!action) return <span>{t('actionLoading')}</span>;
    return <MessageAction action={action} stored />;
};

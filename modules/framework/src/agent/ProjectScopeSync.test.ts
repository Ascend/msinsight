/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { SelectionHub } from './SelectionHub';
import { SELECTION_CHANNEL } from '@insight/lib/selection/channel';
import { ProjectScopeSync, type ScopeReceipt, type ScopeSession } from './ProjectScopeSync';
import { multiSelectionSource, snapshotIfChanged, selectionSource } from '@insight/lib/selection/selection';
import type { ProjectScope, SelectionContext, UiSelection } from '@insight/lib/selection/types';

function currentContext(sync: ProjectScopeSync): SelectionContext {
    const context = sync.context;
    if (!context) throw new Error('Missing project context');
    return context;
}

function session(): ScopeSession {
    const dataSources = ['A', 'B'].map(projectName => ({
        projectName, projectPath: ['/data/' + projectName], children: [], remote: 'localhost', port: 9000,
    }));
    return {
        dataSources,
        activeDataSource: { ...dataSources[0], selectedFileType: 'PROJECT', selectedFilePath: '' },
        projectImports: new Map(),
        parseCompleted: true,
        loading: false,
        isFullDb: true,
        isCompareStatus: false,
    } as unknown as ScopeSession;
}

const acknowledge = async (scope: ProjectScope): Promise<ScopeReceipt> => ({ version: scope.scopeVersion });

test('tab/project focus leaves original target live; reimport and eviction do not', () => {
    const sync = new ProjectScopeSync(acknowledge);
    const host = session();
    sync.update(host, 'Timeline');
    const initial = currentContext(sync);
    const source = selectionSource(initial);
    const key = source.targets[0].projectKey;
    const item: UiSelection = {
        id: 'a',
        source,
        module: 'timeline',
        viewKey: 'timeline.slice',
        title: 'A',
        scope: { mode: 'point' },
        evidenceState: 'live',
    };
    host.activeDataSource = { ...host.activeDataSource, ...host.dataSources[1] };
    sync.update(host, 'Memory');
    expect(snapshotIfChanged(item, currentContext(sync), initial.compareRevision)).toBe(item);
    host.projectImports.set('A', 2);
    sync.update(host, 'Memory');
    const snapshot = snapshotIfChanged(item, currentContext(sync), initial.compareRevision);
    expect(snapshot.evidenceState).toBe('snapshot');
    expect(snapshotIfChanged(snapshot, initial, initial.compareRevision)).toBe(snapshot);
    expect(sync.findScopeInfoByKey(key)?.generation).not.toBe(source.targets[0].generation);
    host.dataSources = host.dataSources.slice(1);
    sync.update(host, 'Memory');
    expect(sync.findScopeInfoByKey(key)).toBeUndefined();
});

test('changing the baseline rank invalidates the capture even if project keys stay the same', () => {
    const sync = new ProjectScopeSync(acknowledge);
    const host = session();
    Object.assign(host, {
        isCompareStatus: true,
        compareSet: {
            baseline: { projectName: 'B', rankId: '0' }, comparison: { projectName: 'A', rankId: '1' },
        },
    });
    sync.update(host, 'Operator');
    const before = currentContext(sync);
    expect(selectionSource(before, { role: 'baseline' }).targets[0].projectKey).toBe(before.ambient.baselineProjectKey);
    const targets = [{ role: 'baseline', rankId: 'same' }, { role: 'comparison', rankId: 'same' }] as const;
    const source = multiSelectionSource(before, targets, 'compare');
    expect(source.targets.map(t => t.projectKey)).toEqual([before.ambient.baselineProjectKey, before.comparisonProjectKey]);
    expect(source.parseState).toBe('unknown');
    expect(() => selectionSource(before, { role: 'baseline', projectKey: before.comparisonProjectKey })).toThrow('changed');
    host.compareSet.baseline.rankId = '2';
    sync.update(host, 'Operator');
    expect(currentContext(sync).compareRevision).toBeGreaterThan(before.compareRevision);
});

test('a parsed ordinary TEXT folder needs neither trace-only mode nor a full rank map', async () => {
    const host = session();
    const post = jest.fn(acknowledge);
    const sync = new ProjectScopeSync(post);
    host.isFullDb = host.isOnlyTraceJson = host.isBinary = false;
    host.activeDataSource.selectedRankId = 'rank0';
    host.statisticDbPaths = { rank0: '/data/A/rank0.db', rank1: '/data/A/rank1.db' };
    sync.update(host, 'Timeline');
    await sync.sync();
    const project = post.mock.calls[0][0].projects[0];
    expect(project.dataFormat).toBe('text');
    expect(Object.keys(project.cardDbMap ?? {})).toEqual(['rank0']);
    host.isHybridParse = true;
    sync.update(host, 'Timeline');
    expect(selectionSource(currentContext(sync)).dataFormat).toBe('mixed');
});

test('replacing a ready card changes generation; pending state never publishes the old binding', async () => {
    const host = session();
    const post = jest.fn(acknowledge);
    const sync = new ProjectScopeSync(post);
    host.statisticDbPaths = { r0: '/original.db' };
    sync.update(host, 'Statistic');
    const before = selectionSource(currentContext(sync));
    await sync.sync();
    expect(post.mock.calls[0][0].projects[0].cardDbMap?.r0).toEqual([{ dbPath: '/original.db', unverified: false }]);
    host.loading = true;
    sync.update(host, 'Statistic');
    await sync.sync();
    expect(post.mock.calls[1][0].projects[0].cardDbMap).toBeUndefined();
    host.statisticDbPaths = { r0: '/replacement.db' };
    host.loading = false;
    sync.update(host, 'Statistic');
    expect(selectionSource(currentContext(sync)).targets[0].generation).not.toBe(before.targets[0].generation);
});

test('routing rejects an old document, wrong source, cross-origin sender and retired draft', () => {
    const hub = new SelectionHub();
    const open = jest.fn();
    const disconnect = hub.connect(session(), 'Timeline', open);
    const createFrame = (): HTMLIFrameElement => {
        const frame = document.createElement('iframe');
        frame.src = '/workspace';
        return document.body.appendChild(frame);
    };
    const bot = createFrame();
    const tab = createFrame();
    const botWindow = bot.contentWindow;
    const tabWindow = tab.contentWindow;
    if (!botWindow || !tabWindow) throw new Error('Missing frame window');
    const toBot = jest.spyOn(botWindow, 'postMessage').mockImplementation(() => {});
    const toTab = jest.spyOn(tabWindow, 'postMessage').mockImplementation(() => {});
    const detachBot = hub.attachBot(bot);
    const detachTab = hub.attachModule(tab);
    function inbound(source: Window, data: object, origin = window.location.origin): void {
        window.dispatchEvent(new MessageEvent('message', { source, origin, data: { ...data, channel: SELECTION_CHANNEL } }));
    }
    try {
        const hello = toBot.mock.calls.find(([m]) => m.event === 'hello')?.[0];
        if (!hello) throw new Error('Missing hello');
        const draft = { event: 'draft', generation: hello.generation, draftId: 'draft', previous: '' };
        inbound(botWindow, draft);
        const context = toTab.mock.calls[toTab.mock.calls.length - 1][0];
        const item: UiSelection = {
            id: 'x',
            title: 'slice',
            module: 'timeline',
            viewKey: 'timeline.slice',
            source: selectionSource(context.context),
            scope: { mode: 'point' },
            evidenceState: 'live',
        };
        const request = {
            event: 'insert',
            generation: context.generation,
            draftId: 'draft',
            scopeVersion: context.context.scopeVersion,
            items: [item],
        };
        inbound(window, request);
        inbound(tabWindow, request, 'https://wrong.test');
        expect(open).not.toHaveBeenCalled();
        inbound(tabWindow, request);
        expect(open).toHaveBeenCalledTimes(1);
        tab.dispatchEvent(new Event('load'));
        inbound(tabWindow, request);
        inbound(botWindow, { ...draft, draftId: 'next', previous: 'draft' });
        const latest = toTab.mock.calls[toTab.mock.calls.length - 1][0];
        inbound(tabWindow, { ...request, generation: latest.generation });
        expect(open).toHaveBeenCalledTimes(1);
        inbound(tabWindow, { ...request, generation: latest.generation, draftId: 'next' });
        expect(open).toHaveBeenCalledTimes(2);
    } finally {
        detachTab();
        detachBot();
        disconnect();
        tab.remove();
        bot.remove();
    }
});

test('a large import keeps all distinct roots and other live projects', async () => {
    globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
    const { createProjectScopeStore } = jest.requireActual('../../../insight_web_agent/server/services/analysis/projectScopeStore.mjs');
    const store = createProjectScopeStore();
    const host = session();
    const files = Array.from({ length: 4097 }, (_, i) => `/data/A/${i}.db`);
    host.dataSources[0].projectPath = [...files, files[0]];
    const sync = new ProjectScopeSync(async scope => {
        expect(scope.projects[0].roots).toEqual(files);
        const [first, second] = scope.projects;
        const projects = [{ ...first, roots: [...first.roots, files[0]] }, second];
        return { version: store.update({ ...scope, projects }).scopeVersion };
    });
    sync.update(host, 'Timeline');
    expect(await sync.sync()).toBe(true);
    expect(store.snapshot().projects[0].roots).toEqual(files);
    expect(store.snapshot().projects[1].roots).toEqual(['/data/B']);
});

test('two windows can alternate complete scopes without reviving retired selections', async () => {
    globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
    const { createProjectScopeStore } = jest.requireActual('../../../insight_web_agent/server/services/analysis/projectScopeStore.mjs');
    const store = createProjectScopeStore();
    const publish = jest.fn(async (scope: ProjectScope): Promise<ScopeReceipt> => {
        try {
            return { version: store.update(scope).scopeVersion };
        } catch (error) {
            const conflict = error as { status: number; scopeVersion: number; retired?: Record<string, number> };
            expect(conflict.status).toBe(409);
            return { stale: true, serverVersion: conflict.scopeVersion, retired: conflict.retired };
        }
    });
    const recovered = jest.fn();
    const a = new ProjectScopeSync(publish, recovered);
    const b = new ProjectScopeSync(publish);
    const first = session();
    first.dataSources = first.dataSources.slice(0, 1);
    const second = session();
    second.dataSources = second.dataSources.slice(1);
    second.activeDataSource = { ...second.activeDataSource, ...second.dataSources[0] };
    a.update(first, 'Timeline');
    expect(await a.sync()).toBe(true);
    const old = currentContext(a);
    const target = selectionSource(old).targets[0];
    b.update(second, 'Memory');
    expect(await b.sync()).toBe(true);
    expect(store.get(target)).toBeUndefined();
    expect(await a.sync(true)).toBe(true);
    expect(recovered).toHaveBeenCalledTimes(1);
    const next = selectionSource(currentContext(a)).targets[0];
    expect(next.generation).toBeGreaterThan(target.generation);
    expect(store.get(next).projectName).toBe('A');
    expect(store.get(target)).toBeUndefined();
    expect(old.projects[0].generation).toBe(target.generation);
    expect(a.update(first, 'Timeline')).toBe(false);
    expect(await b.sync(true)).toBe(true);
    expect(store.get(next)).toBeUndefined();
});

test('a superseded conflict cannot spend the newest snapshot recovery attempt', async () => {
    const host = session();
    let release!: (receipt: ScopeReceipt) => void;
    const post = jest.fn(acknowledge).mockImplementationOnce(() => new Promise<ScopeReceipt>(resolve => { release = resolve; }));
    const sync = new ProjectScopeSync(post);
    sync.update(host, 'Timeline');
    const pending = sync.sync();
    const serverVersion = currentContext(sync).scopeVersion + 100;
    host.parseCompleted = false;
    sync.update(host, 'Timeline');
    post.mockResolvedValueOnce({ stale: true, serverVersion });
    release({ stale: true, serverVersion });
    expect(await pending).toBe(true);
    expect(post).toHaveBeenCalledTimes(3);
    expect(post.mock.calls[2][0].scopeVersion).toBeGreaterThan(serverVersion);
    expect(post.mock.calls[2][0].projects[0].parseState).toBe('pending');
    post.mockResolvedValue({ stale: true, serverVersion });
    expect(await sync.sync(true)).toBe(false);
    expect(post).toHaveBeenCalledTimes(5);
});

test('coalesces in-flight updates, acknowledges exact versions and recovers a version-only conflict', async () => {
    const host = session();
    let release!: (receipt: ScopeReceipt) => void;
    const post = jest.fn(acknowledge).mockImplementationOnce(() => new Promise<ScopeReceipt>(resolve => { release = resolve; }));
    const sync = new ProjectScopeSync(post);
    sync.update(host, 'Timeline');
    const first = sync.sync();
    host.parseCompleted = false;
    sync.update(host, 'Timeline');
    expect(sync.sync()).toBe(first);
    release({ version: post.mock.calls[0][0].scopeVersion });
    expect(await first).toBe(true);
    expect(post.mock.calls[1][0].scopeVersion).toBeGreaterThan(post.mock.calls[0][0].scopeVersion);
    await sync.sync();
    expect(post).toHaveBeenCalledTimes(2);
    post.mockResolvedValueOnce({ version: 0 });
    expect(await sync.sync(true)).toBe(false);
    const serverAhead = post.mock.calls[2][0].scopeVersion + 100;
    post.mockResolvedValueOnce({ stale: true, serverVersion: serverAhead });
    expect(await sync.sync(true)).toBe(true);
    expect(post.mock.calls[4][0].scopeVersion).toBeGreaterThan(serverAhead);
    expect(post).toHaveBeenCalledTimes(5);
});

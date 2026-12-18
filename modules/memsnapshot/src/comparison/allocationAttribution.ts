/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio Insight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

interface AttributionInput {
    key: string;
    baseline: boolean;
    candidate: boolean;
}

interface FunctionIdentity {
    identity: string;
    origin: string;
    line: string;
    qualified: boolean;
}

interface FunctionSite extends FunctionIdentity { context?: FunctionIdentity }

interface CallerEvidence { origins: Set<string>; lines: Set<string> }

// Only strip a recognized Python installation root. A basename or arbitrary
// common path suffix cannot establish that two project modules are identical.
const moduleIdentity = (filename: string): string => {
    const installed = /(?:^|\/)(?:site-packages|dist-packages)\/(.+)$/.exec(filename);
    return installed && !installed[1].split('/').includes('..') ? `package:${installed[1]}` : `source:${filename}`;
};

export const isAllocationWrapper = (filename: string, name: string): boolean => {
    const path = filename.replace(/\\/g, '/');
    return (/(?:^|\/)(?:site-packages|dist-packages)\/torch\/utils\/_contextlib\.py$/.test(path) &&
        /(?:^|\.)decorate_context$/.test(name)) ||
        (/(?:^|\/)(?:site-packages|dist-packages)\/torch\/nn\/modules\/module\.py$/.test(path) &&
        /(?:^|\.)(?:_call_impl|_wrapped_call_impl)$/.test(name)) ||
        (/(?:^|\/)(?:site-packages|dist-packages)\/torch_npu\/contrib\/transfer_to_npu\.py$/.test(path) &&
        /(?:^|\.)decorated$/.test(name));
};

const pythonFile = (frame: string[]): boolean => frame.length === 3 && /\.pyw?$/i.test(frame[0]);
const pythonFrame = (frame: string[]): boolean => pythonFile(frame) &&
    Number.isSafeInteger(Number(frame[1])) && Number(frame[1]) > 0;
const anonymous = (name: string): boolean => /(?:^|\.)<[^>]+>$/.test(name);
const identity = (frame: string[]): string => JSON.stringify([moduleIdentity(frame[0]), frame[2]]);

const functionSite = (key: string): FunctionSite | undefined => {
    if (!key) return undefined;
    // Keys are produced locally by stackKey, not received as arbitrary JSON.
    const frames = JSON.parse(key) as string[][];
    for (let index = frames.length - 1; index >= 0; index--) {
        const frame = frames[index];
        if (!pythonFile(frame) || isAllocationWrapper(frame[0], frame[2])) continue;
        // Do not silently attribute an anonymous allocation to its outer caller.
        if (!pythonFrame(frame) || anonymous(frame[2])) return undefined;
        const site: FunctionSite = { identity: identity(frame), origin: frame[0], line: frame[1], qualified: frame[2].includes('.') };
        for (let caller = index - 1; caller >= 0; caller--) {
            const context = frames[caller];
            if (!pythonFile(context) || isAllocationWrapper(context[0], context[2])) continue;
            // Unknown/anonymous callers are evidence barriers, not wrappers.
            // Recursion likewise cannot supply an independent function identity.
            if (!pythonFrame(context) || anonymous(context[2])) break;
            const contextIdentity = identity(context);
            if (contextIdentity !== site.identity) {
                site.context = { identity: contextIdentity, origin: context[0], line: context[1], qualified: context[2].includes('.') };
            }
            break;
        }
        return site;
    }
    return undefined;
};

// Frame names can be unqualified (e.g. two classes both report "forward").
// Different observed locations therefore require unambiguous caller evidence,
// rather than blindly collapsing every occurrence of a module/name pair.
export const allocationAttributionKeys = (entries: AttributionInput[]): string[] => {
    const keys = entries.map(entry => entry.key);
    const sites = entries.map(entry => functionSite(entry.key));
    const callers = new Map<string, Record<'baseline' | 'candidate', CallerEvidence>>();
    sites.forEach((site, index) => {
        const context = site?.context;
        if (!context) return;
        const evidence = callers.get(context.identity) ?? {
            baseline: { origins: new Set<string>(), lines: new Set<string>() },
            candidate: { origins: new Set<string>(), lines: new Set<string>() },
        };
        for (const side of ['baseline', 'candidate'] as const) {
            if (!entries[index][side]) continue;
            evidence[side].origins.add(context.origin);
            evidence[side].lines.add(context.line);
        }
        callers.set(context.identity, evidence);
    });
    const contextKey = (index: number, side: 'baseline' | 'candidate'): string | undefined => {
        const context = sites[index]?.context;
        if (!context || !entries[index][side]) return undefined;
        const evidence = callers.get(context.identity)?.[side];
        return evidence?.origins.size === 1 && (context.qualified || evidence.lines.size === 1) ? context.identity : undefined;
    };
    const buckets = new Map<string, number[]>();
    sites.forEach((site, index) => {
        if (!site) return;
        const bucket = buckets.get(site.identity) ?? [];
        bucket.push(index);
        buckets.set(site.identity, bucket);
    });
    const values = (indices: number[], side: 'baseline' | 'candidate', field: 'origin' | 'line'): Set<string> =>
        new Set(indices.filter(index => entries[index][side]).flatMap(index => {
            const value = sites[index]?.[field];
            return value === undefined ? [] : [value];
        }));
    for (const [functionIdentity, indices] of buckets) {
        const originsA = values(indices, 'baseline', 'origin');
        const originsB = values(indices, 'candidate', 'origin');
        // Multiple installations of the same package within one side are not
        // interchangeable merely because their installation prefixes differ.
        if (originsA.size > 1 || originsB.size > 1) continue;
        const linesA = values(indices, 'baseline', 'line');
        const linesB = values(indices, 'candidate', 'line');
        const contextsA = new Set(indices.map(index => contextKey(index, 'baseline')).filter(Boolean));
        const contextsB = new Set(indices.map(index => contextKey(index, 'candidate')).filter(Boolean));
        const sharedContext = [...contextsA].some(context => contextsB.has(context));
        const sameLine = linesA.size === 1 && linesB.size === 1 && [...linesA][0] === [...linesB][0];
        const qualified = indices.every(index => sites[index]?.qualified);
        const oneLocation = linesA.size <= 1 && linesB.size <= 1;
        const singleSide = !originsA.size || !originsB.size;
        if (qualified || (oneLocation && (singleSide || sameLine || sharedContext))) {
            for (const index of indices) keys[index] = `function:${functionIdentity}`;
            continue;
        }
        const contexts = new Map<string, number[]>();
        for (const index of indices) {
            const a = contextKey(index, 'baseline');
            const b = contextKey(index, 'candidate');
            // Keep an exact cross-side stack together if either side's context
            // is ambiguous; it must not be reassigned using only the other side.
            if ((entries[index].baseline && !a) || (entries[index].candidate && !b)) continue;
            const context = a ?? b;
            if (!context) continue;
            const members = contexts.get(context) ?? [];
            members.push(index);
            contexts.set(context, members);
        }
        const beforeMatches = new Map<string, Set<string>>();
        const afterMatches = new Map<string, Set<string>>();
        const mappings = new Map<string, { before: string; after: string; contexts: string[] }>();
        const recordMapping = (before: string, after: string, context?: string): void => {
            const targets = beforeMatches.get(before) ?? new Set<string>();
            targets.add(after);
            beforeMatches.set(before, targets);
            const sources = afterMatches.get(after) ?? new Set<string>();
            sources.add(before);
            afterMatches.set(after, sources);
            const token = JSON.stringify([before, after]);
            const mapping = mappings.get(token) ?? { before, after, contexts: [] };
            if (context) mapping.contexts.push(context);
            mappings.set(token, mapping);
        };
        const byLine = { baseline: new Map<string, number[]>(), candidate: new Map<string, number[]>() };
        for (const index of indices) {
            const line = sites[index]?.line;
            if (!line) continue;
            // Exact evidence anchors the mapping even when no usable caller
            // exists. A different context must not contradict that anchor.
            if (entries[index].baseline && entries[index].candidate) recordMapping(line, line);
            for (const side of ['baseline', 'candidate'] as const) {
                if (!entries[index][side]) continue;
                const members = byLine[side].get(line) ?? [];
                members.push(index);
                byLine[side].set(line, members);
            }
        }
        for (const [context, members] of contexts) {
            const a = values(members, 'baseline', 'line');
            const b = values(members, 'candidate', 'line');
            if (a.size !== 1 || b.size !== 1) continue;
            recordMapping([...a][0], [...b][0], context);
        }
        for (const mapping of mappings.values()) {
            // Local caller matches are insufficient if they collectively map
            // one observed function location to several distinct counterparts.
            if (!mapping.contexts.length || beforeMatches.get(mapping.before)?.size !== 1 || afterMatches.get(mapping.after)?.size !== 1) continue;
            const context = mapping.contexts.reduce((first, next) => next < first ? next : first);
            const key = `context:${JSON.stringify([functionIdentity, context])}`;
            const assign = (members: number[]): void => {
                for (const index of members) {
                    const line = sites[index]?.line;
                    if ((entries[index].baseline && line !== mapping.before) || (entries[index].candidate && line !== mapping.after)) continue;
                    keys[index] = key;
                }
            };
            assign(byLine.baseline.get(mapping.before) ?? []);
            assign(byLine.candidate.get(mapping.after) ?? []);
        }
    }
    return keys;
};

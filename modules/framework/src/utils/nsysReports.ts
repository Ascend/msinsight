/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { ProjectType } from './enum';
import { normalizeFilePath } from './filePath';
import type { Project } from '../centralServer/websocket/defs';

interface SourceNode {
    projectType?: ProjectType;
    children?: SourceNode[];
}

/** Project and host nodes wrap the actual source ranks. */
export function hasOnlyNsysReports(nodes: SourceNode[]): boolean {
    return nodes.length > 0 && nodes.every(node => node.children?.length
        ? hasOnlyNsysReports(node.children)
        : node.projectType === ProjectType.NSYS_REP);
}

export function hasNsysReport(nodes: SourceNode[]): boolean {
    return nodes.some(node => node.projectType === ProjectType.NSYS_REP || hasNsysReport(node.children ?? []));
}

/** A flat cluster's completion events use its original import path, regardless of which report was added first. */
export function getProfilingImportRoot(project: Project): string | undefined {
    const source = project.children.find(node => node.projectType === ProjectType.DB_CLUSTER || node.projectType === ProjectType.TEXT_CLUSTER) ??
        project.children.find(node => node.projectType === ProjectType.DB || node.projectType === ProjectType.TRACE);
    if (!source?.path) { return undefined; }
    const path = normalizeFilePath(source.path);
    let match: string | undefined;
    for (const root of project.projectPath ?? []) {
        const normalized = normalizeFilePath(root);
        if (root && (path === normalized || path.startsWith(`${normalized}/`)) &&
            (match === undefined || normalized.length > normalizeFilePath(match).length)) {
            match = root;
        }
    }
    return match;
}

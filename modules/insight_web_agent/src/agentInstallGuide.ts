/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { resolveAgentKind } from './agentBrand';

const GUIDE_REF = 'msinsight2.0';
const GUIDES = {
    opencode: { name: 'OpenCode', file: 'opencode.md' },
    codex: { name: 'Codex', file: 'codex.md' },
    claude: { name: 'Claude Code', file: 'claude-code.md' },
    trae: { name: 'Trae', file: 'trae.md' },
};

export interface AgentInstallGuide {
    name: string;
    requiresAdapter: boolean;
    guideUrl: string;
    rawUrl: string;
}

export const resolveAgentInstallGuide = (name: string, language: string): AgentInstallGuide | undefined => {
    const kind = resolveAgentKind({ name });
    if (!kind || kind === 'insight') return undefined;
    const guide = GUIDES[kind];
    const locale = /^zh/i.test(language) ? 'zh' : 'en';
    const path = `${GUIDE_REF}/docs/${locale}/install_guide/agents/${guide.file}`;
    return {
        name: guide.name,
        requiresAdapter: kind === 'claude' || kind === 'codex',
        guideUrl: `https://gitcode.com/Ascend/msinsight/blob/${path}`,
        rawUrl: `https://raw.gitcode.com/Ascend/msinsight/raw/${path}`,
    };
};

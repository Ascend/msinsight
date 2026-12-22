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
const MAX_TERM_LENGTH = 500;
const MAX_TERM_LINES = 5;

const excluded = 'input,textarea,select,canvas,[contenteditable],[role=menu],[data-no-selection],.insight-selection-popup,' +
    'button,a,[role=button],.ant-btn,.ant-pagination,.ant-empty,.ant-select-selection-placeholder';
const sensitive = '[data-stack],[data-path],[data-file-path],[data-call-stack],[data-testid="callStackLine"],.call-stack,.callStack,.python-stack,.stack-trace,.file-path,.filePath,.sensitive-path';
const citations = '.rag-citation-anchor,.rag-citation-badge,.rag-citation-popup,.rag-citation-card,.bot-link-menu';
const cells = 'td,[role=gridcell]';

const amount = /[+-]?(?:\d+(?:,\d{3})*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/.source;
const timeUnit = /hours?|hr|min|ms|[uµμ]s|ns|h|s|小时|分钟|毫秒|微秒|纳秒|秒/.source;
const unit = /%|[kmgt]?i?b(?:ytes?)?|[kmgtp]?(?:flops|ops|hz)|fps|cycles?|x|字节/.source;
const quantity = String.raw`${amount}\s*(?:${timeUnit}|${unit})(?:\s*\/\s*(?:s|秒))?`;
const numberWithUnit = new RegExp(String.raw`^(?:Δ\s*)?(?:${amount}|${quantity}|\(\s*${quantity}\s*\))$`, 'i');
const compoundTime = new RegExp(String.raw`^(?:Δ\s*)?(?:[+-]?\d+(?:\.\d+)?\s*(?:${timeUnit})\s*){2,}$`, 'i');
const semanticText = /[a-z\u3400-\u9fff]/i;
const quantities = new RegExp(`${quantity}(?![a-z])`, 'gi');
const standaloneAmounts = new RegExp(`(?<![a-z0-9])${amount}(?![a-z0-9])`, 'gi');
const shape = /^[[(]?\s*\d+(?:\s*[x×,:/~–-]\s*\d+)+\s*[\])]?(?:\s*(?:ms|[uµμ]s|ns|s))?$/i;
const timestamp = /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}[T ]?)?\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|(?:UTC|GMT)?[+-]\d{2}:?\d{2}|UTC|GMT|CST)?$/i;
const chineseDate = /^\d{4}年\d{1,2}月\d{1,2}日(?:\s*\d{1,2}:\d{2}(?::\d{2})?)?$/;
const identifier = /^(?:0x[\da-f]+|nan|[+-]?infinity|n\/a|null|process\s+\d+)$/i;
const instance = /^(?:[\w.-]+\s+)?(?:rank|card|pid|tid|device|stream|thread|step|core|socket|node|ie)[_\s-]*#?\d+$/i;
const host = /^[\w-]+(?:\.[\w-]+)+_\d+$/;
const group = /^\(\s*\d+(?:\s*,\s*\d+)*\s*\):[\w-]+$/;
const core = /^(?:[\w-]+\.)?(?:vec|cube|ai)?core\d+(?:\.(?:vec|cube|ai)?core\d+)*$/i;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const hash = /^(?=.*\d)(?=.*[a-f])[\da-f]{8,}$/i;
const path = /(?:^|[\s"'([=:,;：，。；、！？（【“‘])(?:(?:[a-z]:[\\/]|\\\\[^\\]+\\|\/[^/\s]+\/|(?:\.{1,2}|~)[\\/])\S|\/(?:tmp|home|etc|var|usr|opt|root|proc|sys|dev|bin|sbin|mnt)(?=$|[\s/"'()=:,;!?.\]：，。；、！？）】”’]))|(?:https?|ftp|file):\/\/\S/i;
const file = /(?:^|[\s"'([\\/=:,;：，。；、！？（【“‘])[\w.\u3400-\u9fff-]+\.(?:pyi?|c|cc|cpp|cxx|h|hpp|cu|cuh|java|[cm]?jsx?|tsx?|so|dll|db|sqlite3?|json|csv|bin|log|txt|pkl|pickle|ya?ml)(?::\d+){0,2}(?=$|[\s"'()=:,;!?\]：，。；、！？）】”’]|\.(?:\s|$))/i;
const stack = /(?:^|[\s:：])File\s+["'].+["'],\s*line\s+\d+/i;
const secretAssignment = /(?:^|[\s,{;"'()[\]：，。；、！？（）【】“‘])(?:authorization|password|passwd|api[\s_-]?key|access[\s_-]?token|secret[\s_-]?key)["']?\s*[:=]\s*\S/i;
const ui = /^(?:第\s*\d+\s*页|共\s*\d+\s*条|\d+\s*条\s*\/\s*页|跳至|页|请选择|暂无数据|未采集到数据|no data|none|查看更多|点击.*查看.*|请点击.*|ctrl\s*\+\s*滚轮)$/i;

const noise = [
    numberWithUnit, compoundTime, shape, timestamp, chineseDate,
    identifier, instance, host, group, core, uuid, hash, path, file, stack, secretAssignment, ui,
];

// The endpoints alone miss embedded controls and intervening cells in a drag selection.
export function allowedTextRange(range: Range, bot: boolean): boolean {
    const node = range.commonAncestorContainer;
    const parent = node instanceof Element ? node : node.parentElement;
    const blocked = excluded + ',' + (bot ? citations : sensitive);
    if (!parent || parent.closest(blocked)) return false;
    if (node.nodeType === Node.TEXT_NODE) return true;
    return !Array.from(parent.querySelectorAll(blocked)).some(element => range.intersectsNode(element));
}

export function isTerm(text: string, range?: Range): boolean {
    const value = text.trim();
    if (!value || text.length > MAX_TERM_LENGTH) return false;
    const lines = value.split(/\r\n?|\n/);
    if (lines.length > MAX_TERM_LINES) return false;
    if (range) {
        if (!allowedTextRange(range, false)) return false;
        const root = range.commonAncestorContainer;
        if (/\d/.test(value) && root instanceof Element && !root.closest(cells)) {
            const selected = Array.from(root.querySelectorAll(cells)).filter(cell => range.intersectsNode(cell));
            if (selected.length > 1) return false;
        }
    }
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (noise.some(pattern => pattern.test(line))) return false;
        if (/\d/.test(line) && !semanticText.test(line.replace(quantities, '').replace(standaloneAmounts, ''))) return false;
    }
    return semanticText.test(value);
}

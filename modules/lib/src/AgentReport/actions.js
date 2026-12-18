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
// Shared by the Node publisher, the trusted viewer and the workspace. Keep the
// report vocabulary smaller than the agent's general command catalog.
const text = value => typeof value === 'string' && value.trim().length > 0 &&
    value.length <= 512 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
const index = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const scopeKeys = ['iterationId', 'baselineIterationId', 'stage', 'pgName', 'groupIdHash', 'baselineGroupIdHash', 'operatorName'];
const validScope = value => record(value) && Object.keys(value).length === scopeKeys.length &&
    scopeKeys.every(key => Object.hasOwn(value, key) && (value[key] === null || text(value[key])));
exports.COMMUNICATION_SCOPE_SCHEMA = {
    type: 'object', additionalProperties: false, required: scopeKeys,
    description: 'Copy the entire observe.module.scope from the verified slow-rank advice, including null fields.',
    properties: Object.fromEntries(scopeKeys.map(key => [key, { type: ['string', 'null'], minLength: 1, maxLength: 512 }])),
};
exports.matchesCommunicationScope = (expected, current) => validScope(expected) && validScope(current) &&
    scopeKeys.every(key => expected[key] === current[key]);
const fields = {
    rankId: text, operatorName: text, deviceId: text, eventType: text,
    scope: validScope,
    blockId: index, eventId: index, sliceIndex: index, threadId: index,
    functions: value => Array.isArray(value) && value.length > 0 && value.length <= 50 &&
        value.every(text) && new Set(value).size === value.length,
    tab: value => value === 'sliceDetail' || value === 'systemView',
};

// Required command arguments, required context, optional context.
const rules = {
    'Communication.highlightSlowRank': [['rankId', 'operatorName', 'scope']],
    'Communication.locateInTimeline': [['rankId', 'operatorName', 'scope']],
    'MemScope.lifecycleGraph.selectBlock': [['blockId'], ['deviceId'], ['eventType']],
    'MemScope.context.selectThread': [['threadId'], ['deviceId'], ['eventType']],
    'MemScope.context.setFunctionFilter': [['functions'], ['deviceId'], ['eventType', 'threadId']],
    'MemScope.context.selectDevice': [['deviceId']],
    'MemScope.bottomDrawer.selectTab': [['tab'], ['deviceId']],
    'MemSnapshot.lifecycleGraph.selectBlock': [['blockId'], ['deviceId', 'sliceIndex'], ['eventType']],
    'MemSnapshot.memoryPool.selectEvent': [['eventId'], ['deviceId'], ['eventType']],
    'MemSnapshot.context.selectDevice': [['deviceId']],
    'MemSnapshot.context.selectSlice': [['sliceIndex'], ['deviceId']],
    'MemSnapshot.bottomDrawer.selectTab': [['tab'], ['deviceId'], ['sliceIndex']],
};
const matches = (value, required = [], optional = []) => record(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => (required.includes(key) || optional.includes(key)) && fields[key](value[key]));

const validAction = action => {
    if (!record(action) || Object.keys(action).some(key => !['id', 'label', 'labelEn', 'command', 'args', 'context'].includes(key)) ||
        typeof action.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(action.id) ||
        !text(action.label) || action.label.length > 120 ||
        (action.labelEn !== undefined && (!text(action.labelEn) || action.labelEn.length > 120)) ||
        typeof action.command !== 'string' || !Object.hasOwn(rules, action.command)) return false;
    const [args, required, optional] = rules[action.command];
    return matches(action.args, args) &&
        (required ? matches(action.context, required, optional) : action.context == null);
};

exports.REPORT_COMMANDS = Object.keys(rules);
exports.isReportBinding = (value, limit = 100) => record(value) &&
    typeof value.sourceId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.sourceId) &&
    Array.isArray(value.actions) && value.actions.length > 0 && value.actions.length <= limit &&
    value.actions.every(validAction) && new Set(value.actions.map(action => action.id)).size === value.actions.length;

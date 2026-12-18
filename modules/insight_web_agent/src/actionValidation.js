/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
const Ajv = require('ajv');

const ajv = new Ajv({ strict: false, ownProperties: true });
const failure = (code, path, message) => ({ valid: false, code, path, message });
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

// Definitions come exclusively from Framework help. Never compile a model-supplied schema.
const checkArgs = (schema, args) => {
    if (!isObject(schema)) return failure('COMMAND_UNAVAILABLE', 'command', 'Missing command schema.');
    const validate = ajv.compile(schema);
    try {
        if (validate(args)) return undefined;
        const error = validate.errors[0];
        const field = error.params.missingProperty ?? error.params.additionalProperty;
        const path = 'args' + error.instancePath.replaceAll('/', '.') + (field ? `.${field}` : '');
        return failure('INVALID_ARGUMENT', path, `${path} ${error.message}`);
    } finally {
        ajv.removeSchema(schema);
    }
};

const resolveTimelineTarget = (candidate, slowCard, inactive, timeline) => {
    const { args, targetRank } = candidate;
    const labels = [candidate.label, candidate.labelEn].join('\n');
    const mentions = Array.from(labels.matchAll(/\brank\s*[:#：_-]?\s*(\d+)\b/gi), match => match[1]);
    const rank = targetRank ?? mentions[0];
    if (!slowCard && rank === undefined) return { args };
    if (typeof rank !== 'string' || !/^\d+$/.test(rank) || mentions.some(value => value !== rank)) {
        return failure('INVALID_ARGUMENT', 'targetRank', 'Specify one targetRank matching the button label.');
    }
    if (args.isMatchExact !== true || args.cardId === 'ALL') {
        return failure('INVALID_ARGUMENT', 'args', 'Use an exact operator name and a single card for rank-specific navigation.');
    }
    // An inactive Timeline is checked again after switching, before dispatch.
    if (inactive) return { targetRank: rank, args };
    const cards = timeline?.rankCards ?? [];
    const matches = cards.filter(card => card.rank === rank);
    if (matches.length !== 1 || cards.filter(card => card.cardId === matches[0].cardId).length !== 1) {
        return failure('TARGET_UNAVAILABLE', 'targetRank', `Cannot uniquely resolve Rank ${rank} in Timeline.`);
    }
    const { cardId } = matches[0];
    if (!cardId || cardId === 'ALL' || (args.cardId !== undefined && args.cardId !== cardId)) {
        return failure('INVALID_ARGUMENT', 'args.cardId', `The card does not match Rank ${rank}.`);
    }
    return { targetRank: rank, args: Object.assign({}, args, { cardId }) };
};

exports.validateAction = async (candidate, read, expectedSource, slowCard = false) => {
    const { command, args } = candidate ?? {};
    if (typeof command !== 'string' || !command.trim()) return failure('INVALID_ARGUMENT', 'command', 'Provide a command name.');
    if (!isObject(args)) return failure('INVALID_ARGUMENT', 'args', 'args must be an object.');
    const { command: definition } = await read('help', { command });
    if (definition?.name !== command || !definition.title || !definition.description) {
        return failure('COMMAND_UNAVAILABLE', 'command', 'Use help to choose a registered command.');
    }
    if (definition.uiEffect !== 'workspace') {
        return failure('COMMAND_NOT_ALLOWED', 'command', 'Only workspace commands can be offered as actions.');
    }
    const invalid = checkArgs(definition.inputSchema, args);
    if (invalid) return invalid;
    const { app, module: activeModule } = await read('observe', {});
    if (command === 'framework.switchModule') {
        if (!app?.availableModules?.includes(args.moduleId)) {
            return failure('TARGET_UNAVAILABLE', 'args.moduleId', 'Choose an available module from observe.app.availableModules.');
        }
    } else if (!app?.reportSourceId || (expectedSource !== undefined && app.reportSourceId !== expectedSource)) {
        return failure('CONTEXT_UNAVAILABLE', 'sourceId', 'The data source is unavailable or has changed.');
    }
    if (!definition.requiresModuleSwitch && command === 'MemScope.lifecycleGraph.selectBlock') {
        const result = await read('MemScope.lifecycleGraph.queryBlocks', { blockId: args.blockId, sortBy: 'size', limit: 1 });
        const latest = await read('observe', {});
        if (latest.app?.reportSourceId !== app.reportSourceId) {
            return failure('CONTEXT_UNAVAILABLE', 'sourceId', 'The data source changed during validation.');
        }
        if (!result.blocks?.some(block => block.id === args.blockId)) {
            return failure('TARGET_UNAVAILABLE', 'args.blockId', 'Block not found. Query blocks again.');
        }
    }
    const action = { command, args, label: definition.title, description: definition.description };
    if (command === 'Timeline.selectSlice') {
        const target = resolveTimelineTarget(candidate, slowCard, definition.requiresModuleSwitch, activeModule);
        if (target.valid === false) return target;
        Object.assign(action, target);
    }
    return { valid: true, action, sourceId: app.reportSourceId };
};

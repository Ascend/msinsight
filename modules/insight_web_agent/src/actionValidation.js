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

exports.validateAction = async (candidate, read, expectedSource) => {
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
    const { app } = await read('observe', {});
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
    if (definition.requiresModuleSwitch) {
        return { valid: true, action, requiresModuleSwitch: true, moduleId: definition.moduleId };
    }
    return { valid: true, action };
};

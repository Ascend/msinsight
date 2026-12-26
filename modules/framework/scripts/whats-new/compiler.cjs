/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const YAML = require('yaml');
const { classifyWhatsNewLink, extractMarkdownLinks, guideTargetKey } = require('../../src/onboarding/whatsNew/inlineMarkdown.cjs');

const contentRoot = path.resolve(__dirname, '../../src/onboarding/whatsNew/content');
const currentDirectory = 'current';
const contentVersion = /^[Vv]?\d+\.\d+\.\d+(?:\.beta)?$/;
const stripVersionPrefix = (version) => version.replace(/^[Vv]/, '');
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp']);
const videoExtensions = new Set(['.mp4', '.webm']);
const maxVideoMiB = 16;
const maxVideoBytes = maxVideoMiB * 1024 * 1024;

const fail = (at, message) => { throw new Error(`${at}: ${message}`); };
const string = (value, at) => typeof value === 'string' && value.trim() ? value : fail(at, 'expected a non-empty string');
const boolean = (value, at) => typeof value === 'boolean' ? value : fail(at, 'expected true or false');
const list = (item, min = 1) => (value, at) => {
    if (!Array.isArray(value) || value.length < min) fail(at, `expected a list with at least ${min} items`);
    return value.map((entry, index) => item(entry, `${at}[${index + 1}]`));
};
const optional = (parse) => (value, at) => value === undefined ? undefined : parse(value, at);
const shape = (fields) => (value, at) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(at, 'expected a mapping');
    for (const key of Object.keys(value)) {
        if (!Object.hasOwn(fields, key)) fail(`${at}.${key}`, 'unknown field');
    }
    return Object.fromEntries(Object.entries(fields).flatMap(([key, parse]) => {
        const parsed = parse(Object.hasOwn(value, key) ? value[key] : undefined, `${at}.${key}`);
        return parsed === undefined ? [] : [[key, parsed]];
    }));
};

function compileRelease(source, { directoryName, file, resolveAsset }) {
    let raw;
    try {
        const doc = YAML.parseDocument(source, { version: '1.2' });
        if (doc.errors.length) throw doc.errors[0];
        raw = doc.toJS({ maxAliasCount: 0 });
    } catch (error) {
        throw new Error(`${file}: ${error.message}`, { cause: error });
    }
    const links = [];
    const link = (value, at) => {
        const href = string(value, at);
        const target = classifyWhatsNewLink(href);
        if (target.kind === 'invalid') fail(at, `invalid link ${href}`);
        if (target.kind === 'external' && !URL.canParse(target.url)) fail(at, `invalid URL ${href}`);
        links.push({ href, at, target });
        return href;
    };
    const text = (value, at) => {
        const result = string(value, at);
        extractMarkdownLinks(result).forEach(({ href }) => link(href, at));
        return result;
    };
    const translated = shape({ zh: text, en: text });
    const guideCopy = shape({ zh: string, en: string });
    const guide = shape({ title: optional(guideCopy), text: guideCopy });
    const parseGuides = (value, at) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) fail(at, 'expected a mapping of jump targets to guides');
        const guides = new Map();
        for (const [href, copy] of Object.entries(value)) {
            const target = guideTargetKey(classifyWhatsNewLink(href));
            const field = `${at}[${href}]`;
            if (!target) fail(field, 'expected a supported module or assistant jump target');
            if (guides.has(target)) fail(field, `duplicate guide for ${target}`);
            guides.set(target, guide(copy, field));
        }
        return Object.fromEntries(guides);
    };
    const asset = (extensions) => (value, at) => {
        const src = string(value, at);
        const parts = src.split('/');
        if (parts.length < 2 || parts[0] !== 'assets' ||
            parts.some((part) => !part || part === '.' || part === '..' || /[\\:*?"<>|#%!]/.test(part) ||
                Array.from(part).some(char => char.charCodeAt(0) < 32))) {
            fail(at, 'use a relative file path inside assets/');
        }
        if (!extensions.has(path.extname(src).toLowerCase())) fail(at, `unsupported file extension for ${src}`);
        return resolveAsset(src, at);
    };
    const block = (type, fields) => (value, at) => ({ type, ...shape(fields)(value, at) });
    const templates = new Map([
        ['paragraph', block('paragraph', { text: translated })],
        ['subheading', block('subheading', { text: translated })],
        ['minorHeading', block('minorHeading', { text: translated })],
        ['bullets', block('bullets', { items: list(translated) })],
        ['image', block('image', {
            src: asset(imageExtensions), srcEn: optional(asset(imageExtensions)), alt: optional(translated), caption: optional(translated),
        })],
        ['video', block('video', {
            src: asset(videoExtensions),
            poster: optional(asset(imageExtensions)),
            caption: optional(translated),
            autoPlay: optional(boolean),
            controls: optional(boolean),
            loop: optional(boolean),
            muted: optional(boolean),
        })],
    ]);
    const parseBlock = (value, at) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) fail(at, 'expected a template mapping');
        const { template, ...fields } = value;
        const parse = templates.get(template);
        if (!parse) fail(`${at}.template`, `unknown template ${String(template)}; choose ${[...templates.keys()].join(', ')}`);
        const parsed = parse(fields, at);
        if (parsed.type === 'video' && parsed.controls === false && parsed.autoPlay !== true) {
            fail(at, 'keep controls enabled or set autoPlay: true so the video can play');
        }
        return parsed;
    };
    const anchors = new Set();
    const entry = (fields) => (value, at) => {
        const id = string(value?.id, `${at}.id`);
        at = `${at} (${id})`;
        if (!/^[a-z][a-z0-9-]*$/.test(id) || id.startsWith('wn-')) {
            fail(`${at}.id`, 'use a lowercase id, such as memory-peak, not a reserved anchor');
        }
        if (anchors.has(id)) fail(`${at}.id`, `duplicate group or chapter id ${id}`);
        anchors.add(id);
        return shape({ id: string, title: translated, navTitle: optional(translated), ...fields })(value, at);
    };
    const parseSection = entry({ blocks: list(parseBlock) });
    const version = (value, at) => {
        const configured = string(value, at);
        if (!contentVersion.test(configured)) fail(at, 'expected a version such as 26.2.2 or V26.2.2.beta');
        if (directoryName !== currentDirectory && stripVersionPrefix(configured) !== stripVersionPrefix(directoryName)) {
            fail(at, `expected the version from directory name ${directoryName}`);
        }
        return configured;
    };
    const result = shape({
        version,
        groups: list(entry({ intro: optional(translated), sections: list(parseSection) })),
        guides: optional(parseGuides),
    })(raw, file);
    for (const { href, at, target } of links) {
        if (target.kind === 'section' && !anchors.has(target.sectionId)) {
            fail(at, `link ${href} points to a missing group or chapter`);
        }
    }
    return result;
}

function loadCatalog({ root = contentRoot, watchDir = () => {}, watchFile = () => {}, media = (_, src) => src } = {}) {
    watchDir(root);
    const directories = fs.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && (entry.name === currentDirectory || contentVersion.test(entry.name)))
        .map(({ name }) => name).sort();
    if (directories.length > 1) {
        fail(root, `keep at most one current release directory (current or version name), found ${directories.join(', ')}`);
    }
    return directories.map((directoryName) => {
        const dir = path.join(root, directoryName);
        const file = path.join(dir, 'release.yml');
        watchDir(dir);
        watchFile(file);
        if (!fs.existsSync(file)) fail(file, 'missing release.yml');
        return compileRelease(fs.readFileSync(file, 'utf8'), {
            directoryName,
            file,
            resolveAsset(src, at) {
                const fullPath = path.join(dir, src);
                watchFile(fullPath);
                const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
                if (!stat?.isFile()) fail(at, `missing asset ${src}`);
                const logicalRoot = fs.realpathSync(dir);
                const actual = path.relative(logicalRoot, fs.realpathSync(fullPath)).split(path.sep).join('/');
                if (actual !== src) fail(at, `asset ${src} must match the actual file and stay inside the release directory`);
                if (videoExtensions.has(path.extname(src).toLowerCase()) && stat.size > maxVideoBytes) {
                    fail(at, `video ${src} exceeds ${maxVideoMiB} MiB; shorten or compress it before publishing`);
                }
                return media(fullPath, src);
            },
        });
    });
}

module.exports = { compileRelease, loadCatalog };

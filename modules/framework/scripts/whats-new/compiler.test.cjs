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
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { compileRelease, loadCatalog } = require('./compiler.cjs');

const release = `
version: 26.2.2.beta
groups:
  - id: updates
    title: { zh: Updates, en: Updates }
    sections:
      - id: example
        title: { zh: Example, en: Example }
        blocks:
          - template: paragraph
            text: { zh: '[Updates](#updates)', en: '[Updates](#updates)' }
`;

function withRelease(t, source = release) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whats-new-'));
    const current = path.join(root, 'current');
    const file = path.join(current, 'release.yml');
    fs.mkdirSync(current);
    fs.writeFileSync(file, source);
    t.after(() => {
        fs.unlinkSync(file);
        fs.rmdirSync(current);
        fs.rmdirSync(root);
    });
    return root;
}

test('loads the configured display version and links to an existing group', (t) => {
    const [content] = loadCatalog({ root: withRelease(t) });
    assert.equal(content.version, '26.2.2.beta');
    assert.equal(content.groups[0].id, 'updates');
});

test('allows an empty content directory but requires release.yml once a release directory exists', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whats-new-template-'));
    const current = path.join(root, 'current');
    const active = path.join(current, 'release.yml');
    t.after(() => {
        if (fs.existsSync(active)) fs.unlinkSync(active);
        if (fs.existsSync(current)) fs.rmdirSync(current);
        fs.rmdirSync(root);
    });
    const watched = [];
    assert.deepEqual(loadCatalog({ root }), []);
    fs.mkdirSync(current);
    assert.throws(() => loadCatalog({ root, watchFile: (file) => watched.push(file) }), /missing release\.yml/);
    assert.ok(watched.includes(active));
    fs.writeFileSync(active, release);
    assert.equal(loadCatalog({ root })[0].version, '26.2.2.beta');
});

test('the publication template illustrates all supported blocks and jump targets', () => {
    const file = path.resolve(__dirname, '../../src/onboarding/whatsNew/templates/release.template.yml');
    const input = fs.readFileSync(file, 'utf8');
    const compile = (source) => compileRelease(source, { directoryName: 'current', file, resolveAsset: (src) => src });
    assert.throws(() => compile(input), /expected a version/);
    const content = compile(input.replace('<version>', 'V99.0.0.beta'));
    assert.deepEqual(content.groups[0].sections[0].blocks.map(({ type }) => type),
        ['paragraph', 'subheading', 'minorHeading', 'bullets', 'image', 'video']);
    assert.deepEqual(Object.keys(content.guides), [
        'insight://module/Timeline', 'insight://assistant/settings', 'insight://assistant/new-chat', 'insight://assistant/history',
    ]);
});

test('preserves the case of an optional version prefix', (t) => {
    for (const prefix of ['V', 'v']) {
        const version = `${prefix}26.2.2.beta`;
        const root = withRelease(t, release.replace('26.2.2.beta', version));
        assert.equal(loadCatalog({ root })[0].version, version);
    }
});

test('rejects a missing chapter link', (t) => {
    const root = withRelease(t, release.replaceAll('#updates', '#missing'));
    assert.throws(() => loadCatalog({ root }), /#missing.*missing group or chapter/);
});

test('requires a manual or automatic playback entry for video blocks', () => {
    const video = (autoPlay) => release + `          - template: video
            src: assets/demo.mp4
            controls: false
${autoPlay === undefined ? '' : `            autoPlay: ${autoPlay}\n`}`;
    const compile = source => compileRelease(source, { directoryName: 'current', file: 'release.yml', resolveAsset: src => src });
    assert.throws(() => compile(video(false)), /controls.*autoPlay/);
    assert.throws(() => compile(video()), /controls.*autoPlay/);
    assert.doesNotThrow(() => compile(video(true)));
});

test('accepts uppercase media and rejects video assets above the publication limit', (t) => {
    const source = release + `          - template: video
            src: assets/demo.MP4
          - template: image
            src: assets/poster.JPG
`;
    const root = withRelease(t, source);
    const assets = path.join(root, 'current', 'assets');
    fs.mkdirSync(assets);
    const video = path.join(assets, 'demo.MP4');
    const poster = path.join(assets, 'poster.JPG');
    fs.writeFileSync(video, '');
    fs.writeFileSync(poster, '');
    try {
        fs.truncateSync(video, 16 * 1024 * 1024);
        const blocks = loadCatalog({ root })[0].groups[0].sections[0].blocks;
        assert.deepEqual(blocks.slice(1).map(block => block.src), ['assets/demo.MP4', 'assets/poster.JPG']);
        fs.truncateSync(video, 16 * 1024 * 1024 + 1);
        assert.throws(() => loadCatalog({ root }), /demo\.MP4.*16 MiB/);
    } finally {
        fs.unlinkSync(video);
        fs.unlinkSync(poster);
        fs.rmdirSync(assets);
    }
});

test('rejects missing media and unsafe paths', (t) => {
    const image = (src) => release + `          - template: image\n            src: ${src}\n`;
    const missing = withRelease(t, image('assets/missing.png'));
    const unsafe = withRelease(t, image('assets/../outside.png'));
    const control = withRelease(t, image('"assets/control\\x01.png"'));
    assert.throws(() => loadCatalog({ root: missing }), /missing asset assets\/missing\.png/);
    for (const root of [unsafe, control]) {
        assert.throws(() => loadCatalog({ root }), /use a relative file path inside assets/);
    }
});

test('rejects Webpack loader separators in asset names and directories but allows fullwidth punctuation', () => {
    const compile = src => compileRelease(release + `          - template: image\n            src: ${src}\n`, {
        directoryName: 'current', file: 'release.yml', resolveAsset: value => value,
    });
    for (const src of ['assets/demo!.png', 'assets/demo!/image.png']) {
        assert.throws(() => compile(src), /use a relative file path inside assets/);
    }
    assert.doesNotThrow(() => compile('assets/demo！.png'));
    assert.doesNotThrow(() => compile('assets/demo.png'));
});

test('rejects obsolete fields and templates', (t) => {
    const oldMetadata = withRelease(t, release + 'highlights: []\n');
    const oldTemplate = withRelease(t, release.replace('template: paragraph', 'template: cards'));
    assert.throws(() => loadCatalog({ root: oldMetadata }), /highlights: unknown field/);
    assert.throws(() => loadCatalog({ root: oldTemplate }), /unknown template cards/);
});

test('rejects more than one release directory', (t) => {
    const root = withRelease(t);
    const second = path.join(root, '26.2.1');
    fs.mkdirSync(second);
    try {
        assert.throws(() => loadCatalog({ root }), /keep at most one current release directory/);
    } finally {
        fs.rmdirSync(second);
    }
});

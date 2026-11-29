'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { PNG } = require('pngjs');
const Resource = require('../src/ResourceManager.js');
const Assets = require('../src/utils/AssetFiles.js');
const writeAtomic = require('../src/utils/FsAtomic.js');
const audio = require('./helpers/ironmoon-audio.cjs');
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-resource-import-'));
    t.after(() => {
        assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const png = new PNG({ width: 2, height: 2 });
    png.data.fill(255);
    const original = PNG.sync.write(png);
    png.data[0] = 0;
    const changed = PNG.sync.write(png);
    const options = { fs, path, assetFiles: Assets, projectRoot: root,
        folder: Resource.folderDefinitions().find(folder => folder.id === 'pictures'),
        sourceName: '图.png', sourceBytes: original, subfolder: '章节', system: {}, writeAtomic };
    const first = Resource.importBytes(options);
    return { root, options, original, changed, target: first.destination };
}
test('truncated and CRC-corrupt PNGs cannot replace a valid image or create an import', t => {
    const f = fixture(t);
    const collision = Resource.importBytes({ ...f.options, sourceBytes: f.changed });
    const corrupt = Buffer.from(f.changed); corrupt[corrupt.length - 1] ^= 1;
    for (const bytes of [f.original.subarray(0, 8), f.original.subarray(0, 35), corrupt]) {
        assert.throws(() => Resource.importBytes({ ...f.options, sourceBytes: bytes,
            replaceRecords: collision.existing }), /无法完整解码/);
        assert.deepEqual(fs.readFileSync(f.target), f.original);
        assert.throws(() => Resource.importBytes({ ...f.options, sourceName: '坏.png', sourceBytes: bytes }), /无法完整解码/);
    }
    assert.equal(fs.existsSync(path.join(f.root, '.ironmoon')), false);
});
test('successful replacements retain durable original bytes and a readable recovery mapping', t => {
    const f = fixture(t);
    const collision = Resource.importBytes({ ...f.options, sourceBytes: f.changed });
    const result = Resource.importBytes({ ...f.options, sourceBytes: f.changed, replaceRecords: collision.existing });
    assert.deepEqual(fs.readFileSync(f.target), f.changed);
    const manifest = JSON.parse(fs.readFileSync(path.join(result.recoveryDirectory, 'restore.json')));
    assert.equal(manifest.entries[0].original, 'img/pictures/章节/图.png');
    assert.deepEqual(fs.readFileSync(path.join(result.recoveryDirectory, manifest.entries[0].file)), f.original);
    assert.equal(fs.readdirSync(path.dirname(f.target)).some(name => name.endsWith('.bak')), false);
});
for (const operation of ['copyFileSync', 'fsyncSync']) {
    test(`failed recovery ${operation} leaves the original resource untouched`, t => {
        const f = fixture(t);
        const collision = Resource.importBytes({ ...f.options, sourceBytes: f.changed });
        const failing = new Proxy(fs, { get: (target, key) => key === operation
            ? () => { throw new Error('backup failed'); } : target[key] });
        assert.throws(() => Resource.importBytes({ ...f.options, fs: failing, sourceBytes: f.changed,
            replaceRecords: collision.existing }), /backup failed/);
        assert.deepEqual(fs.readFileSync(f.target), f.original);
    });
}
test('a failed replacement write rolls the live file back after preserving its recovery copy', t => {
    const f = fixture(t);
    const collision = Resource.importBytes({ ...f.options, sourceBytes: f.changed });
    assert.throws(() => Resource.importBytes({ ...f.options, sourceBytes: f.changed,
        replaceRecords: collision.existing, writeAtomic() { throw new Error('disk full'); } }), /disk full/);
    assert.deepEqual(fs.readFileSync(f.target), f.original);
});
test('audio extensions share the extensionless Defold identity before any file is replaced',
    { skip: !audio.available }, t => {
    const f = fixture(t);
    for (const category of ['bgm', 'bgs', 'me', 'se']) {
        const options = { ...f.options, folder: Resource.folderDefinitions().find(folder => folder.id === category),
            sourceName: 'rain.wav', sourceBytes: audio.wav(), subfolder: '天气', validateAudio: audio.validate };
        const first = Resource.importBytes(options);
        const collision = Resource.importBytes({ ...options, sourceName: 'rain.ogg', sourceBytes: audio.ogg() });
        assert.equal(collision.collision, true);
        assert.equal(collision.logicalName, '天气/rain');
        assert.deepEqual(fs.readFileSync(first.destination), options.sourceBytes);
        assert.equal(fs.existsSync(path.join(path.dirname(first.destination), 'rain.ogg')), false);
        assert.equal(Resource.importBytes({ ...options, subfolder: '其他', sourceName: 'rain.ogg',
            sourceBytes: audio.ogg() }).collision, false);
    }
});
test('an explicitly approved cross-format replacement keeps a recoverable copy of the old audio',
    { skip: !audio.available }, t => {
    const f = fixture(t), options = { ...f.options,
        folder: Resource.folderDefinitions().find(folder => folder.id === 'bgs'),
        sourceName: 'rain.wav', sourceBytes: audio.wav(), subfolder: '', validateAudio: audio.validate };
    const first = Resource.importBytes(options);
    const changed = { ...options, sourceName: 'rain.ogg', sourceBytes: audio.ogg() };
    const collision = Resource.importBytes(changed);
    const result = Resource.importBytes({ ...changed, replaceRecords: collision.existing });
    assert.equal(fs.existsSync(first.destination), false);
    assert.deepEqual(fs.readFileSync(result.destination), changed.sourceBytes);
    const manifest = JSON.parse(fs.readFileSync(path.join(result.recoveryDirectory, 'restore.json')));
    assert.deepEqual(fs.readFileSync(path.join(result.recoveryDirectory, manifest.entries[0].file)), options.sourceBytes);
});

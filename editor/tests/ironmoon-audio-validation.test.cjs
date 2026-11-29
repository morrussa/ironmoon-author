'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const Resource = require('../src/ResourceManager.js');
const Assets = require('../src/utils/AssetFiles.js');
const atomic = require('../src/utils/FsAtomic.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const audio = require('./helpers/ironmoon-audio.cjs');

test('the audio gate rejects broken inputs before replacements, backups or new files',
    { skip: !audio.available }, t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-audio-validation-'));
        t.after(() => {
            assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
            fs.rmSync(root, { recursive: true, force: true });
        });
        const options = { fs, path, assetFiles: Assets, projectRoot: root, writeAtomic: atomic,
            folder: Resource.folderDefinitions().find(value => value.id === 'se'),
            sourceName: 'valid.wav', sourceBytes: audio.wav(), validateAudio: audio.validate };
        const first = Resource.importBytes(options);
        for (const bytes of [Buffer.from('RIFF0000WAVE'), audio.wav().subarray(0, 50), audio.wav(24)]) {
            assert.throws(() => Resource.importBytes({ ...options, sourceBytes: bytes }), /WAV|音频/);
            assert.deepEqual(fs.readFileSync(first.destination), audio.wav());
            assert.throws(() => Resource.importBytes({ ...options, sourceName: 'new.wav',
                sourceBytes: bytes }), /WAV|音频/);
        }
        assert.equal(fs.existsSync(path.join(root, '.ironmoon')), false);
        assert.equal(fs.existsSync(path.join(root, 'audio/se/new.wav')), false);
        assert.throws(() => Resource.importBytes({ ...options, sourceName: 'bad.ogg',
            sourceBytes: Buffer.from('OggS') }), /OGG|音频/);
    });

test('the byte preflight uses the connected game validator without maps, shell or visible helper windows', () => {
    const calls = [], bytes = audio.wav();
    const result = Bridge.validateAudio('author', '.wav', bytes, {
        config: { defoldRoot: path.resolve('game') },
        execFileSync: (...args) => {
            calls.push(args);
            return '{"version":1,"valid":true,"duration":0.01}';
        },
    });
    assert.equal(result.valid, true);
    assert.ok(calls[0][1].includes('--check-audio'));
    assert.equal(calls[0][2].shell, false);
    assert.equal(calls[0][2].windowsHide, true);
    assert.deepEqual(calls[0][2].input, bytes);
});

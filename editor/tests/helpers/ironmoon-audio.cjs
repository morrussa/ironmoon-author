'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Bridge = require('../../src/ironmoon/DefoldBridge.js');
const gameRoot = require('./scene-game.cjs').root;
const available = fs.existsSync(path.join(gameRoot, 'tools/reactor_media.py'));
let vorbis;

function wav(bits = 16) {
    const frames = 80, width = bits / 8, data = Buffer.alloc(44 + frames * width);
    data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(8000, 24); data.writeUInt32LE(8000 * width, 28);
    data.writeUInt16LE(width, 32); data.writeUInt16LE(bits, 34);
    data.write('data', 36); data.writeUInt32LE(frames * width, 40);
    if (bits === 8) data.fill(128, 44);
    return data;
}
function ogg() {
    if (!vorbis) {
        const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
            'anullsrc=r=8000:cl=mono', '-t', '0.02', '-c:a', 'libvorbis', '-f', 'ogg', 'pipe:1'],
            { windowsHide: true, timeout: 15000 });
        if (result.status !== 0) throw result.error || new Error(result.stderr.toString());
        vorbis = result.stdout;
    }
    return vorbis;
}
function validate(bytes, extension) {
    return Bridge.validateAudio('', extension, bytes, { config: { defoldRoot: gameRoot } });
}
module.exports = { available, gameRoot, wav, ogg, validate };

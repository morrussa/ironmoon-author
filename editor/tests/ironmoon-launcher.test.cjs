const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');

test('the interactive launcher requests a visible editor without relying on QA show hooks', () => {
    const launcher = fs.readFileSync(path.join(__dirname, '../../Start-IronmoonEditor.ps1'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
    assert.match(launcher, /-WindowStyle Normal -PassThru/);
    assert.doesNotMatch(launcher, /-WindowStyle Hidden/);
    assert.doesNotMatch(launcher, /\$env:IRONMOON_EDITOR_QA_PROJECT\s*=/);
    assert.equal(manifest.window.show, true);
});

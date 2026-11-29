const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Safety = require('../src/ironmoon/ProjectSafety.js');

for (const contents of ['{ broken', 'null', '{"version":2,"files":[]}', JSON.stringify({
    version: 2, files: { '../outside.json': {} }, bases: { '../outside.json': null },
})]) {
    test(`invalid optional recovery preserves saved project: ${contents}`, async t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-invalid-draft-'));
        t.after(() => {
            delete globalThis.RRDialog;
            assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
            fs.rmSync(root, { recursive: true, force: true });
        });
        fs.mkdirSync(path.join(root, 'data'));
        const author = path.join(root, 'data/Map001.json');
        fs.writeFileSync(author, '{"name":"saved"}');
        fs.writeFileSync(path.join(Safety.folder(root), 'recovery.json'), contents);
        const messages = [];
        globalThis.RRDialog = { alert: async text => messages.push(text),
            confirm: async () => { throw new Error('Invalid recovery must never be offered'); } };
        assert.equal(await Safety.offerRecovery(root), false);
        assert.equal(fs.readFileSync(author, 'utf8'), '{"name":"saved"}');
        const archived = fs.readdirSync(path.join(root, '.ironmoon')).find(name => name.startsWith('invalid-draft-'));
        assert.equal(fs.readFileSync(path.join(root, '.ironmoon', archived), 'utf8'), contents);
        assert.equal(messages.length, 1);
        fs.writeFileSync(path.join(root, '.ironmoon/transaction.json'), '{ broken');
        assert.throws(() => Safety.recover(root), SyntaxError, 'unfinished saves must still fail closed');
    });
}

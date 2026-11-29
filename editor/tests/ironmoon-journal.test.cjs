const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const atomic = require('../src/utils/FsAtomic.js');
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-journal-'));
    fs.mkdirSync(path.join(root, 'data'));
    globalThis.IronmoonProjectSafety = Safety;
    t.after(() => {
        Safety.active = null; delete globalThis.IronmoonProjectSafety;
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    return root;
}
test('journal bytes grow linearly with distinct before-images', t => {
    const root = fixture(t), payload = JSON.stringify({ text: 'x'.repeat(65536) });
    for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(root, `data/Row${i}.json`), payload);
    const tx = Safety.begin(root), opened = new Map();
    const open = fs.openSync, close = fs.closeSync, write = fs.writeFileSync;
    let bytes = 0;
    fs.openSync = function(file, ...args) { const fd = open.call(this, file, ...args); opened.set(fd, String(file)); return fd; };
    fs.closeSync = function(fd) { opened.delete(fd); return close.call(this, fd); };
    fs.writeFileSync = function(file, data, ...args) {
        const name = typeof file === 'number' ? opened.get(file) : String(file);
        if (name?.includes('transaction.json')) bytes += Buffer.byteLength(data);
        return write.call(this, file, data, ...args);
    };
    try {
        for (let i = 0; i < 16; i++) atomic(fs, path.join(root, `data/Row${i}.json`), '{"next":true}');
        atomic(fs, path.join(root, 'data/Row0.json'), '{"next":"again"}');
    } finally { fs.openSync = open; fs.closeSync = close; fs.writeFileSync = write; }
    const originalBytes = Buffer.byteLength(payload) * 16;
    assert.ok(bytes < originalBytes * 1.5, `${bytes} journal bytes for ${originalBytes} before-image bytes`);
    assert.equal(Safety.readJournal(fs.readFileSync(tx.file, 'utf8')).records.length, 16);
    Safety.end(tx, false);
    for (let i = 0; i < 16; i++) assert.equal(fs.readFileSync(path.join(root, `data/Row${i}.json`), 'utf8'), payload);
});
test('a killed append keeps preceding records recoverable and ignores only the incomplete tail', t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json');
    fs.writeFileSync(file, '{"old":true}');
    const tx = Safety.begin(root);
    atomic(fs, file, '{"new":true}');
    fs.appendFileSync(tx.file, '{"file":"data/Next.json","previous":');
    Safety.active = null;
    assert.equal(Safety.recover(root), true);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}');
    assert.equal(fs.existsSync(path.join(root, 'data/Next.json')), false);
});
test('corrupt committed journal lines fail closed and old v1 journals remain readable', t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json');
    fs.writeFileSync(file, '{"new":true}');
    const journal = path.join(Safety.folder(root), 'transaction.json');
    fs.writeFileSync(journal, '{"version":2,"format":"jsonl"}\n{ broken }\n');
    assert.throws(() => Safety.recover(root), SyntaxError);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"new":true}');
    fs.writeFileSync(journal, JSON.stringify({ version: 1, records: [
        { file: 'data/Map001.json', previous: Buffer.from('{"old":true}').toString('base64') },
    ] }));
    assert.equal(Safety.recover(root), true);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}');
});
test('retention bounds only new successful backups and preserves legacy and conflict drafts', t => {
    const root = fixture(t), folder = Safety.folder(root), file = path.join(root, 'data/Map001.json');
    fs.writeFileSync(file, '{}');
    fs.writeFileSync(path.join(folder, 'backup-legacy.json'), 'legacy');
    fs.writeFileSync(path.join(folder, 'conflicting-draft-keep.json'), 'draft');
    for (let i = 0; i < 4; i++) {
        const tx = Safety.begin(root);
        atomic(fs, file, JSON.stringify({ i }));
        Safety.end(tx, true);
    }
    Safety.pruneBackups(root, 2, 1024 * 1024);
    assert.equal(fs.readdirSync(folder).filter(name => name.startsWith('backup-v2-')).length, 2);
    Safety.pruneBackups(root, 2, 1);
    assert.equal(fs.readdirSync(folder).filter(name => name.startsWith('backup-v2-')).length, 1);
    assert.equal(fs.readFileSync(path.join(folder, 'backup-legacy.json'), 'utf8'), 'legacy');
    assert.equal(fs.readFileSync(path.join(folder, 'conflicting-draft-keep.json'), 'utf8'), 'draft');
});

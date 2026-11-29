const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const atomic = require('../src/utils/FsAtomic.js');
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-source-versions-'));
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'ironmoon.project.json'), '{"version":1,"id":"test"}');
    fs.writeFileSync(path.join(root, 'project.rpgreactor'), '{"name":"test"}');
    const map = path.join(root, 'data/Map001.json'), infos = path.join(root, 'data/MapInfos.json');
    fs.writeFileSync(map, '{"name":"original"}');
    fs.writeFileSync(infos, '[null,{"id":1}]');
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    Safety.trackSources(root);
    t.after(() => {
        Safety.active = null; Safety.sources = null;
        delete globalThis.IronmoonProjectSafety; delete globalThis.IronmoonDefoldBridge;
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { root, map, infos };
}
test('normal atomic save rejects an external map change instead of overwriting it', t => {
    const { map } = fixture(t);
    fs.writeFileSync(map, '{"name":"AI edit"}');
    assert.throws(() => atomic(fs, map, '{"name":"old editor draft"}'), /Map001.json/);
    assert.equal(fs.readFileSync(map, 'utf8'), '{"name":"AI edit"}');
});
test('source tracking never reads retired rules and rejects external shared files or new maps', t => {
    const { root, infos } = fixture(t);
    fs.writeFileSync(path.join(root, 'data/Skills.json'), '{ broken and unconsumed');
    Safety.assertSources(root);
    fs.writeFileSync(infos, '[null,{"id":1},{"id":2}]');
    assert.throws(() => Safety.begin(root), /MapInfos.json/);
    Safety.trackSources(root);
    fs.writeFileSync(path.join(root, 'data/Map002.json'), '{}');
    assert.throws(() => Safety.begin(root), /Map002.json/);
});
test('own saves, new files and acknowledged deletion advance accepted versions', t => {
    const { root, map } = fixture(t);
    const tx = Safety.begin(root);
    atomic(fs, map, '{"name":"first save"}');
    atomic(fs, map, '{"name":"second save"}');
    const added = path.join(root, 'data/Map002.json');
    atomic(fs, added, '{}');
    Safety.end(tx, true);
    Safety.assertSources(root);
    Safety.beforeMutation(added); fs.unlinkSync(added); Safety.afterDelete(added);
    Safety.assertSources(root);
    assert.equal(fs.readFileSync(map, 'utf8'), '{"name":"second save"}');
});
test('rollback restores source versions so retry does not conflict with the editor itself', t => {
    const { root, map } = fixture(t);
    const tx = Safety.begin(root);
    atomic(fs, map, '{"name":"failed save"}');
    Safety.end(tx, false);
    Safety.assertSources(root);
    atomic(fs, map, '{"name":"retry"}');
    Safety.assertSources(root);
});
test('a crash journal cannot restore over a later external edit', t => {
    const { root, map } = fixture(t);
    const tx = Safety.begin(root);
    atomic(fs, map, '{"name":"interrupted save"}');
    Safety.active = null; Safety.sources = null;
    fs.writeFileSync(map, '{"name":"new external edit"}');
    assert.throws(() => Safety.recover(root), /Map001.json/);
    assert.ok(fs.existsSync(tx.file));
    assert.equal(fs.readFileSync(map, 'utf8'), '{"name":"new external edit"}');
});
test('normal SaveAll stops before writes and keeps both the external file and a versioned draft', async t => {
    const { root, map, infos } = fixture(t), alerts = [];
    const Controller = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8')
        + '\nProjectController', { require, process, console, IronmoonDefoldBridge: Bridge, IronmoonProjectSafety: Safety });
    const controller = Object.assign(Object.create(Controller.prototype), {
        currentProject: { path: root }, projectLoaded: true,
        verifyProjectOwnership() {}, captureProjectOwnership() {}, isProjectDirty: () => false,
        databaseManager: { dataFiles: [], savedState: {}, getDirtyKeys: () => [] },
        tilemapManager: {
            currentMap: { id: 1 }, isMapDirty: () => true,
            getPersistedMapData: () => ({ name: 'unsaved Chinese 草稿' }),
        },
        _saveAll: async () => { throw new Error('Must not begin writes'); },
        _alertSaveProblem: async message => alerts.push(message),
    });
    fs.writeFileSync(infos, '[null,{"id":1},{"id":2}]');
    fs.writeFileSync(map, '{"name":"external"}');
    assert.equal(await controller.saveAll(), false);
    assert.equal(fs.readFileSync(map, 'utf8'), '{"name":"external"}');
    assert.ok(JSON.parse(fs.readFileSync(infos)).some(entry => entry?.id === 2));
    const draft = JSON.parse(fs.readFileSync(path.join(root, '.ironmoon/recovery.json')));
    assert.equal(draft.files['data/Map001.json'].name, 'unsaved Chinese 草稿');
    assert.equal(draft.bases['data/Map001.json'], Safety.digest('{"name":"original"}'));
    assert.ok(alerts.some(message => message.includes('MapInfos.json')));
});
test('an external edit during a save blocks its commit without restoring over that edit', t => {
    const { root, map } = fixture(t), tx = Safety.begin(root);
    atomic(fs, map, '{"name":"editor write"}');
    fs.writeFileSync(map, '{"name":"external during save"}');
    assert.throws(() => Safety.end(tx, true), /Map001.json/);
    assert.equal(fs.readFileSync(map, 'utf8'), '{"name":"external during save"}');
    assert.ok(fs.existsSync(tx.file));
});

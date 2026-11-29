const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Safety = require('../src/ironmoon/ProjectSafety.js'), atomic = require('../src/utils/FsAtomic.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const quiet = { log() {}, debug() {}, error() {} };
function fixture(t, referenced = false, failure = false) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-map-delete-'));
    fs.mkdirSync(path.join(root, 'data'));
    const maps = [null, { id: 1, name: 'Door', parentId: 0 }, { id: 2, name: 'Destination', parentId: 0 },
        { id: 3, name: 'Other', parentId: 0 }];
    for (let id = 1; id <= 3; id++) fs.writeFileSync(path.join(root, 'data', `Map00${id}.json`),
        JSON.stringify({ events: [null, { id: 1, name: 'Entrance', pages: [{ list:
            id === 1 && referenced ? [{ code: 201, parameters: [0,2,1,1,0,0] }] : [] }] }] }));
    fs.writeFileSync(path.join(root, 'data/MapInfos.json'), JSON.stringify(maps));
    fs.writeFileSync(path.join(root, 'project.rpgreactor'), '{"name":"Test"}');
    const alerts = [];
    const load = (name, file) => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8') + '\n' + name,
        { require, console: quiet, nw: {}, RRJson: JSON, IronmoonProjectSafety: Safety, IronmoonDefoldBridge: Bridge,
            window: { RRWriteFileAtomicSync: atomic }, localStorage: { getItem: () => null },
            RRDialog: { confirm: async () => true, alert: async message => alerts.push(message) } });
    const Manager = load('ProjectManager', 'ProjectManager.js');
    const manager = Object.assign(Object.create(Manager.prototype), { fs, path });
    const original = manager.saveMapInfos;
    if (failure) manager.saveMapInfos = () => false;
    const Controller = load('ProjectController', 'ProjectController.js');
    const pc = Object.assign(Object.create(Controller.prototype), {
        currentProject: { path: root, maps }, databaseManager: { data: {} }, projectManager: manager,
        ironmoonStatus: { export: 'current' }, _ironmoonValidation: 4,
        tilemapManager: { currentMap: { id: 1 } }, _t: s => s, _tt: s => s,
        renderMapsList() {}, renderQuickAccessList() {}, getLastMapStorageKey: () => 'test',
        repairInvalidSystemMapReferences: async () => false, clearVehicleStartsOn: async () => {}
    });
    global.IronmoonProjectSafety = Safety; Safety.trackSources(root);
    t.after(() => { Safety.active = null; Safety.sources = null; delete global.IronmoonProjectSafety;
        fs.rmSync(root, { recursive: true, force: true }); });
    return { root, pc, alerts };
}
test('a referenced map cannot be deleted and the caller is identified', async t => {
    const f = fixture(t, true);
    await f.pc.deleteMap(2);
    assert.match(f.alerts[0], /Door.*Entrance.*Map 2/s);
    assert.ok(fs.existsSync(path.join(f.root, 'data/Map002.json')));
    assert.ok(f.pc.currentProject.maps[2]);
});
test('deleted map is recoverable and its number remains reserved after reopening', async t => {
    const f = fixture(t);
    const before = fs.readFileSync(path.join(f.root, 'data/Map002.json'));
    await f.pc.deleteMap(2);
    assert.equal(f.alerts.length, 0);
    assert.equal(fs.existsSync(path.join(f.root, 'data/Map002.json')), false);
    const archive = fs.readdirSync(path.join(f.root, '.ironmoon')).find(name => name.startsWith('deleted-maps-'));
    assert.deepEqual(fs.readFileSync(path.join(f.root, '.ironmoon', archive, 'Map002.json')), before);
    const stored = JSON.parse(fs.readFileSync(path.join(f.root, 'project.rpgreactor')));
    assert.deepEqual(stored.retiredMapIds, [2]);
    assert.equal(f.pc.ironmoonStatus.export, 'unknown');
    assert.equal(f.pc._ironmoonValidation, 5);
    f.pc.currentProject = { ...stored, path: f.root, maps: JSON.parse(fs.readFileSync(path.join(f.root, 'data/MapInfos.json'))) };
    assert.equal(f.pc.getNextAvailableMapId(), 4);
});
test('metadata failure retains map file, map list and unretired number', async t => {
    const f = fixture(t, false, true);
    const before = fs.readFileSync(path.join(f.root, 'project.rpgreactor'));
    await f.pc.deleteMap(2);
    assert.ok(f.pc.currentProject.maps[2]);
    assert.ok(fs.existsSync(path.join(f.root, 'data/Map002.json')));
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'project.rpgreactor')), before);
    assert.equal(f.pc.currentProject.retiredMapIds, undefined);
    assert.equal(Safety.active, null);
    assert.equal(f.pc.ironmoonStatus.export, 'current', 'a rolled-back operation did not change the saved source');
});

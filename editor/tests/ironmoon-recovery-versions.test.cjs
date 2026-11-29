const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const atomic = require('../src/utils/FsAtomic.js');
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-recovery-version-'));
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'ironmoon.project.json'), '{"version":1,"id":"test"}');
    const file = path.join(root, 'data/Map001.json');
    fs.writeFileSync(file, '{"name":"original"}');
    const alerts = [];
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    globalThis.RRDialog = { confirm: async () => true, alert: async message => alerts.push(message) };
    const source = fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8');
    const Controller = vm.runInNewContext(source + '\nProjectController', {
        require, process, console, IronmoonDefoldBridge: Bridge, IronmoonProjectSafety: Safety,
    });
    const map = { id: 1, name: 'original' };
    const controller = Object.assign(Object.create(Controller.prototype), {
        currentProject: { path: root }, projectLoaded: true,
        uiManager: { promptUnsavedChanges: async () => 'save' },
        verifyProjectOwnership() {}, captureProjectOwnership() {},
        isProjectDirty: () => false, captureProjectSavedState() {}, updateWindowTitle() {},
        databaseManager: { dataFiles: [], savedState: {}, getDirtyKeys: () => [], saveAllData: async () => true },
        projectManager: { saveProject: async () => true },
        tilemapManager: {
            currentMap: map, savedMapState: 'original',
            isMapDirty() { return map.name !== this.savedMapState; },
            getPersistedMapData: () => ({ name: map.name }),
            saveMap() { atomic(fs, file, JSON.stringify({ name: map.name })); this.savedMapState = map.name; return true; },
        },
        _alertSaveProblem: async message => alerts.push(message),
    });
    const validate = Bridge.validate;
    Bridge.validate = async () => true;
    t.after(() => {
        Bridge.validate = validate; Safety.active = null;
        delete globalThis.IronmoonProjectSafety; delete globalThis.IronmoonDefoldBridge; delete globalThis.RRDialog;
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { root, file, controller, map, alerts };
}
test('map-switch Save replaces sampled older work and clears its recovery record', async t => {
    const { root, file, controller, map } = fixture(t);
    map.name = 'sampled';
    Safety.snapshot(controller);
    map.name = 'newer saved';
    assert.equal(await controller.confirmUnsavedChanges('map'), true);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'newer saved');
    assert.equal(await Safety.offerRecovery(root), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'newer saved');
});
test('map-switch Save checks ownership and rolls back on a later database failure', async t => {
    const { file, controller, map } = fixture(t);
    map.name = 'changed';
    let checked = false;
    controller.verifyProjectOwnership = () => { checked = true; throw new Error('lock lost'); };
    assert.equal(await controller.confirmUnsavedChanges('map'), false);
    assert.ok(checked);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'original');
    controller.verifyProjectOwnership = () => {};
    controller.databaseManager.saveAllData = async () => false;
    assert.equal(await controller.confirmUnsavedChanges('map'), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'original');
    assert.equal(controller.tilemapManager.savedMapState, 'original');
});
test('newer disk data or a deleted map is never overwritten by a recovery snapshot', async t => {
    const { root, file, controller, map, alerts } = fixture(t);
    map.name = 'draft';
    Safety.snapshot(controller);
    fs.writeFileSync(file, '{"name":"external save"}');
    assert.equal(await Safety.offerRecovery(root), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'external save');
    assert.ok(alerts.some(message => message.includes('Map001.json')));
    controller._ironmoonRecoveryBases = {};
    Safety.snapshot(controller);
    fs.unlinkSync(file);
    assert.equal(await Safety.offerRecovery(root), false);
    assert.equal(fs.existsSync(file), false);
});
test('a disk change while the recovery prompt is open is checked again', async t => {
    const { root, file, controller, map } = fixture(t);
    map.name = 'draft';
    Safety.snapshot(controller);
    globalThis.RRDialog.confirm = async () => { fs.writeFileSync(file, '{"name":"newer"}'); return true; };
    assert.equal(await Safety.offerRecovery(root), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'newer');
});
test('older snapshots without base fingerprints are retained without restoring', async t => {
    const { root, file } = fixture(t);
    Safety.writeInternal(path.join(Safety.folder(root), 'recovery.json'),
        { version: 1, files: { 'data/Map001.json': { name: 'old draft' } } });
    assert.equal(await Safety.offerRecovery(root), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).name, 'original');
    assert.ok(fs.readdirSync(path.join(root, '.ironmoon')).some(name => name.startsWith('unversioned-draft-')));
});

const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Picker = require('../src/event/SwitchVariablePicker.js');
const source = fs.readFileSync(path.join(__dirname, '../src/DatabaseManager.js'), 'utf8');
const quiet = { log() {}, debug() {}, error() {} };

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-switch-capacity-'));
    fs.mkdirSync(path.join(root, 'data'));
    const saved = { switches: ['', 'One', '', 'Referenced'], variables: ['', 'One'], gameTitle: 'Saved' };
    fs.writeFileSync(path.join(root, 'data/System.json'), JSON.stringify(saved));
    const ui = { _dataSnapshot: JSON.stringify({ system: saved }) };
    const Database = vm.runInNewContext(source + '\nDatabaseManager', {
        require, console: quiet, window: { reactor: { databaseEditorUI: ui } }
    });
    const db = Object.assign(new Database(), { fs, path });
    db.data.system = JSON.parse(JSON.stringify(saved));
    db.data.system.gameTitle = 'Unapplied';
    const alerts = [];
    const PickerClass = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/SwitchVariablePicker.js'), 'utf8')
        + '\nSwitchVariablePicker', { require, console: quiet,
        RRDialog: { alert: async text => alerts.push(text), confirm: async () => true } });
    const controller = { currentProject: { path: root, maps: [] } };
    const picker = Object.assign(new PickerClass(db, controller), { updateModalContent() {} });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, db, ui, picker, alerts, controller };
}

test('capacity write failure leaves names, memory and cancel baseline intact', async t => {
    const f = fixture(t), before = JSON.stringify(f.db.data.system), baseline = f.ui._dataSnapshot;
    f.db._writeFileAtomic = () => { throw Error('disk full'); };
    assert.equal(await f.picker.setMaxCount(8), false);
    assert.equal(JSON.stringify(f.db.data.system), before);
    assert.equal(f.ui._dataSnapshot, baseline);
    assert.equal(f.alerts.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'data/System.json'))).switches.length, 4);
});

test('capacity save does not commit unrelated system drafts', async t => {
    const f = fixture(t);
    assert.equal(await f.picker.setMaxCount(8), true);
    const saved = JSON.parse(fs.readFileSync(path.join(f.root, 'data/System.json')));
    assert.equal(saved.switches.length, 9);
    assert.equal(saved.gameTitle, 'Saved');
    assert.equal(f.db.data.system.gameTitle, 'Unapplied');
    assert.equal(JSON.parse(f.ui._dataSnapshot).system.gameTitle, 'Saved');
});

test('shrinking refuses page conditions and route switch references above the new limit', async t => {
    const f = fixture(t);
    f.controller.tilemapManager = { currentMap: { events: [null, { id: 1, name: 'Door', pages: [{
        conditions: { switch1Valid: true, switch1Id: 3 }, list: [],
        moveRoute: { list: [{ code: 27, parameters: [3] }] }
    }] }] } };
    assert.equal(await f.picker.setMaxCount(1), false);
    assert.match(f.alerts[0], /Door.*#3/s);
    assert.equal(f.db.data.system.switches.length, 4);
});

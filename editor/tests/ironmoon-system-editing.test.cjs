'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module');
const Content = require('../src/ironmoon/ContentEditor.js');
const quiet = { log() {}, debug() {}, warn() {}, error() {} };
function load(file, name, globals) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name,
        { require: createRequire(absolute), console: quiet, ...globals });
}
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-system-editing-'));
    fs.mkdirSync(path.join(root, 'data'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const system = { startMapId: 1, startX: 1, startY: 1, startDirection: 2,
        partyMembers: [1], switches: ['', 'Door', 'Reward'], variables: ['', 'Ticks'] };
    const file = path.join(root, 'data/System.json');
    fs.writeFileSync(file, JSON.stringify(system));
    const ui = { _dataSnapshot: JSON.stringify({ system }) };
    const window = { reactor: { databaseEditorUI: ui } };
    const Database = load('DatabaseManager.js', 'DatabaseManager', { window });
    const db = Object.assign(new Database(), { fs, path, projectPath: root });
    db.data.system = structuredClone(system); db.data.system.partyMembers = [2];
    const alerts = [], notices = [];
    const Manager = load('EventManager.js', 'EventManager', { window,
        RRDialog: { alert: async text => alerts.push(text) } });
    const controller = { getCurrentProject: () => ({ path: root }),
        uiManager: { showMapNote: text => notices.push(text) } };
    let renders = 0;
    const manager = Object.assign(Object.create(Manager.prototype), {
        projectController: controller, databaseManager: db, currentMap: { id: 2, width: 12, height: 10 },
        renderStartingPositions() { renders++; },
    });
    return { db, manager, alerts, notices, ui, file, renders: () => renders };
}
test('a starting-position save changes only its fields and adopts only those cancel baselines', async t => {
    const f = fixture(t);
    assert.equal(await f.manager.setStartingPosition(3, 4, 'player'), true);
    const saved = JSON.parse(fs.readFileSync(f.file));
    assert.deepEqual(saved.partyMembers, [1]);
    assert.equal(saved.startMapId, 2);
    assert.equal(saved.startX, 3);
    assert.deepEqual(f.db.data.system.partyMembers, [2]);
    const baseline = JSON.parse(f.ui._dataSnapshot).system;
    assert.equal(baseline.startX, 3);
    assert.deepEqual(baseline.partyMembers, [1]);
    assert.equal(await f.manager.setPlayerStartDirection(6), true);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).startDirection, 6);
});
test('failed position and direction writes preserve memory, disk, baseline and marker', async t => {
    const f = fixture(t), before = JSON.stringify(f.db.data.system);
    const fileBefore = fs.readFileSync(f.file, 'utf8'), baseline = f.ui._dataSnapshot;
    f.db._writeFileAtomic = () => { throw new Error('disk failure'); };
    assert.equal(await f.manager.setStartingPosition(3, 4, 'player'), false);
    assert.equal(await f.manager.setPlayerStartDirection(6), false);
    assert.equal(JSON.stringify(f.db.data.system), before);
    assert.equal(fs.readFileSync(f.file, 'utf8'), fileBefore);
    assert.equal(f.ui._dataSnapshot, baseline);
    assert.equal(f.renders(), 0);
    assert.equal(f.notices.length, 0);
    assert.equal(f.alerts.length, 2);
});
test('invalid and retired starting positions cannot change System', async t => {
    const f = fixture(t), before = fs.readFileSync(f.file, 'utf8');
    for (const [x, y, kind] of [[12, 1, 'player'], [1, -1, 'player'], [1, 1, 'ship']])
        assert.equal(await f.manager.setStartingPosition(x, y, kind), false);
    assert.equal(await f.manager.setPlayerStartDirection(0), false);
    assert.equal(fs.readFileSync(f.file, 'utf8'), before);
});
test('legacy name controls cannot rename or truncate a declared world state',async t=>{
    const f=fixture(t),before=fs.readFileSync(f.file,'utf8');
    f.db.data.system.ironmoonWorld={version:1,states:[{id:'door',kind:'switch',number:1,name:'Door'}]};
    assert.equal(await f.db.saveSystemNames(path.dirname(path.dirname(f.file)),'switches',['','Other']),false);
    assert.equal(fs.readFileSync(f.file,'utf8'),before);
    assert.match(f.db.lastSystemError,/世界定义/);
});
test('party selection shows names, preserves invalid old values and rejects duplicate or missing actors visibly', t => {
    const original = global.document;
    const feedback = { setAttribute() {}, textContent: '' };
    global.document = { createElement: () => feedback };
    t.after(() => { global.document = original; });
    const system = { partyMembers: [1, 2] }, controls = [];
    const editor = new Content({ databaseManager: { data: { actors: [null, { id: 1, name: 'Hero' }, { id: 2, name: 'Friend' }] } } });
    editor.field = (_form, label, value, write, options) => {
        const control = { label, value, write, options: options.choices.map(([id, text]) => ({ value: String(id), text })) };
        controls.push(control); return control;
    };
    editor.partyFields({ append() {} }, system);
    assert.match(controls[0].options[0].text, /Hero/);
    assert.equal(controls[1].write('1'), false);
    assert.deepEqual(system.partyMembers, [1, 2]);
    assert.match(feedback.textContent, /不同/);
    assert.equal(controls[1].value, '2');
    assert.equal(controls[1].write('999'), false);
    assert.equal(controls[1].write('0'), true);
    assert.deepEqual(system.partyMembers, [1]);
});
test('names are edited at a fixed selected ID and failed writes do not replace the names array', async t => {
    const f = fixture(t), before = JSON.stringify(f.db.data.system.switches);
    f.db._writeFileAtomic = () => { throw new Error('full'); };
    assert.equal(await f.db.saveSystemNames(path.dirname(path.dirname(f.file)), 'switches', ['', 'Renamed', 'Reward']), false);
    assert.equal(JSON.stringify(f.db.data.system.switches), before);
});

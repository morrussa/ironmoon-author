const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const load = (file, name, context = {}) => vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../src', file), 'utf8') + '\n' + name,
    { require, console, nw: {}, RRJson: JSON, ...context });

function fixture(t, cancelled = false) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-save-as-'));
    const source = path.join(root, 'Source');
    fs.mkdirSync(path.join(source, 'data'), { recursive: true });
    fs.writeFileSync(path.join(source, 'project.rpgreactor'), '{"name":"Source"}');
    fs.writeFileSync(path.join(source, 'data/Map001.json'), '{"width":2,"height":2,"events":[null]}');
    fs.writeFileSync(path.join(source, 'data/System.json'), '{"startX":0}');
    const Manager = load('ProjectManager.js', 'ProjectManager');
    const manager = Object.assign(Object.create(Manager.prototype), { fs, path, _t: s => s });
    const Controller = load('ProjectController.js', 'ProjectController', {
        document: { body: { style: {} } }, RRDirectoryPicker: { pick: async () => root },
        RRDialog: { alert: async () => {} }
    });
    let saves = 0, opened = null, hidden = false;
    const map = { width: 2, height: 2, data: Array(24).fill(7), events: [null] };
    const draft = { id: 1, name: '未应用的对白', ironmoonId: 'stable', pages: [] };
    const controller = Object.assign(Object.create(Controller.prototype), {
        projectLoaded: true, currentProject: { name: 'Source', path: source, maps: [null, { id: 1, name: 'Draft name' }] },
        tilemapManager: { currentMap: { id: 1 }, getPersistedMapData: () => map },
        databaseManager: { dataFiles: [['system', 'System.json']], data: { system: { startX: 3 } } },
        eventManager: { eventEditor: { hasUncommittedChanges: () => true, currentEvent: draft,
            needsInitialCommit: true, _hideEditor: () => { hidden = true; } } },
        projectManager: manager, _tt: s => s,
        uiManager: { showNewProjectDialog: async () => cancelled ? null : { name: 'Copy' } },
        saveAll: async () => { saves++; return true; },
        confirmUnsavedChanges: async () => { throw Error('Save As must not ask to save the source'); },
        openProjectAtPath: async value => { opened = value; }
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, source, controller, manager, draft, saves: () => saves, opened: () => opened, hidden: () => hidden };
}

test('Save As copies current tiles, database and unapplied event text without changing source files', async t => {
    const f = fixture(t);
    const sourceBefore = fs.readFileSync(path.join(f.source, 'data/Map001.json'));
    await f.controller.saveProjectAs();
    assert.equal(f.saves(), 0);
    assert.deepEqual(fs.readFileSync(path.join(f.source, 'data/Map001.json')), sourceBefore);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.source, 'data/System.json'))).startX, 0);
    const target = path.join(f.root, 'Copy');
    const copy = JSON.parse(fs.readFileSync(path.join(target, 'data/Map001.json')));
    assert.equal(copy.events[1].name, '未应用的对白');
    assert.equal(copy.events[1].ironmoonId, 'stable');
    assert.equal(copy.data[0], 7);
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'data/System.json'))).startX, 3);
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'project.rpgreactor'))).name, 'Copy');
    assert.equal(f.opened(), target);
    assert.equal(f.hidden(), true);
});

test('cancelling Save As neither saves the source nor closes the event draft', async t => {
    const f = fixture(t, true);
    await f.controller.saveProjectAs();
    assert.equal(f.saves(), 0);
    assert.equal(f.opened(), null);
    assert.equal(f.hidden(), false);
    assert.equal(fs.existsSync(path.join(f.root, 'Copy')), false);
});

test('changes arriving during a copy stop publication and leave the source editor open', async t => {
    const f = fixture(t), original = f.manager.writeJson;
    f.manager.writeJson = function(file, data) {
        original.call(this, file, data);
        f.draft.name = 'newer draft';
    };
    await f.controller.saveProjectAs();
    assert.equal(fs.existsSync(path.join(f.root, 'Copy')), false);
    assert.equal(f.opened(), null);
    assert.equal(f.hidden(), false);
    assert.equal(f.draft.name, 'newer draft');
});

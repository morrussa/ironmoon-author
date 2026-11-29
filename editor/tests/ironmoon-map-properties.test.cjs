const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const atomic = require('../src/utils/FsAtomic.js');
const changes = require('../src/utils/JsonChanges.js');
const History = require('../src/utils/MapHistory.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const clone = value => JSON.parse(JSON.stringify(value));
const quiet = { log() {}, debug() {}, warn() {}, error() {} };

function fixture(t, failure) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-map-properties-'));
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root,'ironmoon.project.json'),JSON.stringify(require('./helpers/scene-game.cjs').config));
    const map = { id: 1, width: 3, height: 3, tilesetId: 1, data: Array(54).fill(0), events: [null] };
    const other = { width: 3, height: 3, events: [null, { id: 1, pages: [{ list: [
        { code: 201, parameters: [0, 1, 1, 1, 0, 0] }
    ] }] }] };
    const infos = [null, { id: 1, name: 'Original', parentId: 0 }, { id: 2, name: 'Other', parentId: 0 }];
    const system = { startMapId: 1, startX: 1, startY: 1 };
    for (const [name, data] of Object.entries({ 'Map001.json': map, 'Map002.json': other,
        'MapInfos.json': infos, 'System.json': system, 'CommonEvents.json': [null] })) {
        fs.writeFileSync(path.join(root, 'data', name), JSON.stringify(data));
    }
    const before = Object.fromEntries(fs.readdirSync(path.join(root, 'data')).map(name =>
        [name, fs.readFileSync(path.join(root, 'data', name), 'utf8')]));
    const inputs = {
        'map-width-input': { value: '5' }, 'map-height-input': { value: '5' },
        'map-note-textarea': { value: '' }, 'map-name-input': { value: 'Resized' },
        'map-display-name-input': { value: '' }, 'map-tileset-select': { value: '1' },
        'map-encounter-steps-input': { value: '30' }, 'map-autoplay-bgm-checkbox': { checked: false },
        'map-autoplay-bgs-checkbox': { checked: false }, 'map-parallax-image-select': { value: '' }
    };
    const databaseEditor = { _dataSnapshot: 'draft baseline', _snapshotTakes: 1,
        takeDatabaseSnapshot() { this._dataSnapshot = 'saved'; this._snapshotTakes++; } };
    const Controller = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8')
        + '\nProjectController', { require, console: quiet, nw: {}, IronmoonProjectSafety: Safety,
        IronmoonDefoldBridge: Bridge, RRJson: JSON, RRJsonChanges: changes,
        document: { getElementById: id => inputs[id], querySelectorAll: () => [] },
        window: { reactor: { databaseEditorUI: databaseEditor }, RRWriteFileAtomicSync: atomic },
        RRDialog: { confirm: async () => true, alert: async () => {} } });
    let failed = false, refreshed = 0;
    const write = (fs, file, text) => {
        if (!failed && path.basename(file) === failure) { failed = true; throw Error('injected disk failure'); }
        atomic(fs, file, text);
    };
    const data = { system: clone(system), commonEvents: [null], mapInfos: infos };
    const controller = Object.assign(Object.create(Controller.prototype), {
        projectLoaded: true, currentProject: { path: root, maps: infos }, currentEditingMap: map,
        isCreatingNewMap: false, savedMapInfosState: JSON.stringify(infos), savedProjectState: 'project saved',
        mapEditor: { undoStack: ['paint'], redoStack: ['paint redo'], clearUndoHistory() { this.undoStack = []; this.redoStack = []; } },
        eventManager: { currentMap: map, undoStack: ['event'], redoStack: [],
            clearUndoHistory() { this.undoStack = []; this.redoStack = []; } },
        tilemapManager: { currentMap: map, savedMapState: 'map saved', savedSidecarState: 'sidecar saved',
            isMapDirty: () => false, captureSavedMapState() { this.savedMapState = 'changed'; } },
        databaseManager: { data, savedState: { system: 'saved system' }, mutationGeneration: 0,
            async saveAllData() { write(fs, path.join(root, 'data/System.json'), JSON.stringify(data.system)); return true; } },
        projectManager: { saveMapInfos(projectPath, maps) {
            write(fs, path.join(projectPath, 'data/MapInfos.json'), JSON.stringify(maps)); return true;
        } },
        getSelectedMapResizeAnchor: () => 'bottom-right', mapElevation: () => null,
        _writeFileAtomic: write, _tt: s => s, _t: s => s, renderMapsList() {},
        _alertSaveProblem: async () => {}, refreshMapPropertiesView: () => { refreshed++; }
    });
    globalThis.IronmoonProjectSafety = Safety;
    Safety.trackSources(root);
    t.after(() => {
        Safety.active = null; Safety.sources = null;
        delete globalThis.IronmoonProjectSafety;
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { root, before, controller, inputs, databaseEditor, refreshed: () => refreshed };
}

for (const file of ['Map002.json', 'System.json', 'Map001.json', 'MapInfos.json']) {
    test(`map properties restore files, drafts and history after ${file} fails`, async t => {
        const f = fixture(t, file);
        assert.equal(await f.controller.saveMapProperties(), false);
        for (const [name, text] of Object.entries(f.before)) {
            assert.equal(fs.readFileSync(path.join(f.root, 'data', name), 'utf8'), text, name);
        }
        assert.equal(f.controller.currentEditingMap.width, 3);
        assert.equal(f.controller.databaseManager.data.system.startX, 1);
        assert.deepEqual(f.controller.mapEditor.undoStack, ['paint']);
        assert.deepEqual(f.controller.eventManager.undoStack, ['event']);
        assert.equal(f.controller.tilemapManager.savedMapState, 'map saved');
        assert.equal(f.databaseEditor._dataSnapshot, 'draft baseline');
        assert.equal(f.refreshed(), 0);
        assert.equal(Safety.active, null);
        assert.doesNotThrow(() => Safety.assertSources(f.root));
    });
}

test('map properties commit all coordinates before reloading the viewport', async t => {
    const f = fixture(t);
    assert.equal(await f.controller.saveMapProperties(), true);
    const read = name => JSON.parse(fs.readFileSync(path.join(f.root, 'data', name)));
    assert.equal(read('Map001.json').width, 5);
    assert.equal(read('Map002.json').events[1].pages[0].list[0].parameters[2], 3);
    assert.equal(read('System.json').startX, 3);
    assert.equal(read('MapInfos.json')[1].name, 'Resized');
    assert.equal(f.refreshed(), 1);
    assert.equal(Safety.active, null);
});

test('resize saves foreign-map locations unchanged and relocates a known return to this map', async t => {
    const f = fixture(t), pc = f.controller, map = pc.currentEditingMap;
    const row = (code, ...parameters) => ({code, indent: 0, parameters});
    map.events[1] = {id: 1, name: 'Traveller', x: 1, y: 1, pages: [{list: [
        row(203, -1, 0, 1, 1, 0), row(201, 0, 2, 1, 1, 2, 0),
        row(203, -1, 0, 2, 2, 0), row(201, 0, 1, 1, 1, 2, 0),
        row(203, -1, 0, 1, 1, 0),
    ]}]};
    assert.equal(await pc.saveMapProperties(), true);
    const disk = JSON.parse(fs.readFileSync(path.join(f.root, 'data/Map001.json')));
    assert.deepEqual([0, 2, 4].map(i => disk.events[1].pages[0].list[i].parameters.slice(2, 4)),
        [[3, 3], [2, 2], [3, 3]]);
    assert.equal(pc.undoMapProperties(), true);
    assert.deepEqual([0, 2, 4].map(i => map.events[1].pages[0].list[i].parameters.slice(2, 4)),
        [[1, 1], [2, 2], [1, 1]]);
    assert.equal(pc.redoMapProperties(), true);
    assert.equal(map.events[1].pages[0].list[2].parameters[2], 2);
});

test('resize preserves uncertain locations after calls, branches and transfer loops', async t => {
    const f = fixture(t), pc = f.controller;
    const location = () => ({code: 203, indent: 0, parameters: [-1, 0, 1, 1, 0]});
    for (const prefix of [
        [{code: 117, indent: 0, parameters: [1]}],
        [{code: 201, indent: 0, parameters: [1, 1, 2, 3, 0, 0]}],
        [{code: 111, indent: 0, parameters: [0, 1, 0]},
         {code: 201, indent: 1, parameters: [0, 2, 1, 1, 2, 0]}, {code: 412, indent: 0, parameters: []}],
        [{code: 112, indent: 0, parameters: []}, {...location(), indent: 1},
         {code: 201, indent: 1, parameters: [0, 2, 1, 1, 2, 0]}, {code: 413, indent: 0, parameters: []}],
    ]) {
        const commands = [...prefix, location()], unresolved = [];
        const event = {id: 1, pages: [{list: commands}]};
        assert.equal(await pc.shiftEventLocationCommands([event], 2, 2, 1, unresolved), 0);
        assert.equal(commands.at(-1).parameters[2], 1);
        assert.ok(unresolved.length);
    }
});

test('resize shifts local camera pans with landmarks but preserves foreign and uncertain camera points', async t => {
    const f = fixture(t), pc = f.controller;
    const row = (code, ...parameters) => ({code, indent: 0, parameters});
    const camera = () => row(357, 'Ironmoon', 'camera', '', {mode: 'pan', x: '4', y: '5', zoom: '2'});
    const list = [
        camera(), row(203, -1, 0, 4, 5, 0), row(201, 0, 2, 1, 1, 2, 0), camera(),
        row(117, 1), camera(), row(201, 0, 1, 1, 1, 2, 0), camera(),
    ];
    const event = {id: 1, name: 'Landmark', pages: [{list}]}, unresolved = [];
    assert.equal(await pc.shiftEventLocationCommands([event], 3, 2, 1, unresolved), 3);
    assert.deepEqual([0, 3, 5, 7].map(i => [list[i].parameters[3].x, list[i].parameters[3].y]),
        [['7', '7'], ['4', '5'], ['4', '5'], ['7', '7']]);
    assert.deepEqual(list[1].parameters.slice(2, 4), [7, 7]);
    assert.equal(list[0].parameters[3].zoom, '2');
    assert.equal(unresolved.length, 1);
});

test('resize follows a known common return instead of treating every call as an unknown map', async t => {
    const f = fixture(t), pc = f.controller;
    pc.databaseManager.data.commonEvents = [null,{id:1,list:[
        {code:201,indent:0,parameters:[0,1,1,1,2,0]}, {code:0,indent:0,parameters:[]}]}];
    const list = [
        {code:201,indent:0,parameters:[0,2,1,1,2,0]},
        {code:117,indent:0,parameters:[1]},
        {code:203,indent:0,parameters:[-1,0,1,1,0]}, {code:0,indent:0,parameters:[]}];
    const unresolved = [];
    assert.equal(await pc.shiftEventLocationCommands([{id:1,pages:[{list}]}],2,3,1,unresolved),1);
    assert.deepEqual(list[2].parameters.slice(2,4),[3,4]);
    assert.deepEqual(unresolved,[]);
});

test('resize saves camera points and undo/redo restores them with the same transaction', async t => {
    const f = fixture(t), pc = f.controller;
    pc.currentEditingMap.events[1] = {id: 1, x: 1, y: 1, pages: [{list: [
        {code: 357, indent: 0, parameters: ['Ironmoon', 'camera', '', {mode: 'pan', x: '1', y: '1'}]},
    ]}]};
    assert.equal(await pc.saveMapProperties(), true);
    const saved = JSON.parse(fs.readFileSync(path.join(f.root, 'data/Map001.json')));
    assert.equal(saved.events[1].pages[0].list[0].parameters[3].x, '3');
    assert.equal(pc.undoMapProperties(), true);
    assert.equal(pc.currentEditingMap.events[1].pages[0].list[0].parameters[3].x, '1');
    assert.equal(pc.redoMapProperties(), true);
    assert.equal(pc.currentEditingMap.events[1].pages[0].list[0].parameters[3].x, '3');
});

test('resize undo restores geometry, event coordinates and entrances before the older paint history', async t => {
    const f = fixture(t), pc = f.controller, map = pc.tilemapManager.currentMap;
    map.events[2] = { id: 2, x: 2, y: 2, pages: [] };
    pc.mapEditor.undoStack = [Array(54).fill(0)];
    map.data[0] = 7;
    pc.mapPropertiesUndo = []; pc.mapPropertiesRedo = [];
    const history = new History();
    history.register('properties', { object: pc, undoKey: 'mapPropertiesUndo', redoKey: 'mapPropertiesRedo',
        methods: { undo: 'undoMapProperties', redo: 'redoMapProperties', canUndo: null, canRedo: null } });
    assert.equal(await pc.saveMapProperties(), true);
    assert.equal(map.width, 5);
    assert.equal(map.events[2].x, 4);
    assert.equal(pc.mapEditor.undoStack.length, 1);
    assert.equal(history.undo(), true);
    assert.equal(map.width, 3);
    assert.equal(map.data.length, 54);
    assert.equal(map.data[0], 7, 'unsaved painting from before resize is retained');
    assert.equal(map.events[2].x, 2);
    const other = JSON.parse(fs.readFileSync(path.join(f.root, 'data/Map002.json')));
    assert.equal(other.events[1].pages[0].list[0].parameters[2], 1);
    assert.equal(pc.mapEditor.undoStack.length, 1);
    assert.equal(history.redo(), true);
    assert.equal(map.width, 5);
    assert.equal(map.events[2].x, 4);
});

test('painting after resize does not discard paint history from before resize', async t => {
    const f = fixture(t), pc = f.controller, map = pc.tilemapManager.currentMap;
    const MapEditor = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/MapEditor.js'), 'utf8')
        + '\nMapEditor', { console: quiet, window: {} });
    const painter = Object.assign(Object.create(MapEditor.prototype), {
        undoStack: [], redoStack: [], maxUndoSteps: 50, tilemapManager: pc.tilemapManager,
        notifyUndoStateChange() {}, notifyMapEdited() {}, redrawTilesChangedFrom() {}
    });
    pc.mapEditor = painter;
    const history = new History();
    painter.mapHistory = history;
    history.register('tiles', { object: painter });
    pc.mapPropertiesUndo = []; pc.mapPropertiesRedo = [];
    history.register('mapProperties', { object: pc, undoKey: 'mapPropertiesUndo', redoKey: 'mapPropertiesRedo',
        methods: { undo: 'undoMapProperties', redo: 'redoMapProperties', canUndo: null, canRedo: null } });
    painter.saveState();
    map.data[0] = 7;
    assert.equal(await pc.saveMapProperties(), true);
    painter.saveState();
    map.data[0] = 8;
    assert.equal(history.undo(), true);
    assert.equal(painter.undoStack.length, 1);
    assert.equal(history.undo(), true);
    assert.equal(map.width, 3);
    assert.equal(map.data[0], 7);
    assert.equal(history.undo(), true);
    assert.equal(map.data[0], 0);
    assert.equal(history.redo(), true);
    assert.equal(history.redo(), true);
    assert.equal(history.redo(), true);
    assert.equal(map.width, 5);
    assert.equal(map.data[0], 8);
});

test('resize undo leaves unrelated later database fields intact', async t => {
    const f = fixture(t), pc = f.controller;
    await pc.saveMapProperties();
    pc.databaseManager.data.system.gameTitle = 'Later title';
    const file = path.join(f.root, 'data/System.json');
    const system = JSON.parse(fs.readFileSync(file));
    system.gameTitle = 'Later title';
    atomic(fs, file, JSON.stringify(system));
    assert.equal(pc.undoMapProperties(), true);
    assert.equal(pc.databaseManager.data.system.gameTitle, 'Later title');
    assert.equal(JSON.parse(fs.readFileSync(file)).gameTitle, 'Later title');
});

test('undoing a crop restores removed events and tiles', async t => {
    const f = fixture(t), pc = f.controller, map = pc.tilemapManager.currentMap;
    map.events[2] = { id: 2, x: 2, y: 2, pages: [] };
    map.data[8] = 42;
    f.inputs['map-width-input'].value = '2';
    f.inputs['map-height-input'].value = '2';
    pc.getSelectedMapResizeAnchor = () => 'top-left';
    assert.equal(await pc.saveMapProperties(), true);
    assert.equal(map.events[2], null);
    assert.equal(pc.undoMapProperties(), true);
    assert.equal(map.width, 3);
    assert.equal(map.events[2].x, 2);
    assert.equal(map.data[8], 42);
});

test('crop protects references from surviving events, common calls and unapplied drafts before writing', async t => {
    const f = fixture(t), pc = f.controller, map = pc.currentEditingMap;
    const row = (code, ...parameters) => ({code, indent: 0, parameters});
    const caller = {id: 2, name: 'Caller', x: 1, y: 1, pages: [{list: []}]};
    map.events = [null, {id: 1, ironmoonId: 'npc:target', x: 2, y: 2, pages: []}, caller];
    f.inputs['map-width-input'].value = '2';
    f.inputs['map-height-input'].value = '2';
    pc.getSelectedMapResizeAnchor = () => 'top-left';
    for (const list of [
        [row(203, 1, 0, 0, 0, 0)],
        [row(357, 'Ironmoon', 'camera', '', {mode: 'focus', target: 'npc:target'})],
        [row(117, 1)],
    ]) {
        map.events[2].pages[0].list = list;
        pc.databaseManager.data.commonEvents = [null, {id: 1, list: [row(205, 1, {list: []})]}];
        assert.equal(await pc.saveMapProperties(), false);
        assert.equal(map.width, 3);
        assert.ok(map.events[1]);
        assert.equal(pc.mapPropertiesUndo?.length || 0, 0);
        assert.equal(fs.readFileSync(path.join(f.root, 'data/Map001.json'), 'utf8'), f.before['Map001.json']);
    }
    map.events[2].pages[0].list = [];
    pc.eventManager.eventEditor = {isOpen: () => true,
        currentEvent: {...caller, pages: [{list: [row(203, 1, 0, 0, 0, 0)]}]}};
    assert.equal(await pc.saveMapProperties(), false);
    pc.eventManager.eventEditor = null;
    pc.databaseManager.data.commonEvents[1].trigger = 2;
    assert.equal(await pc.saveMapProperties(), false, 'Automatic common event remains reachable');
    pc.databaseManager.data.commonEvents[1].trigger = 0;
    map.events[2].x = 2; map.events[2].pages[0].list = [row(203, 1, 0, 0, 0, 0)];
    assert.equal(await pc.saveMapProperties(), true, 'Both the target and its only caller are cropped');
    assert.equal(map.events[1], null);
    assert.equal(map.events[2], null);
    assert.equal(pc.undoMapProperties(), true);
    assert.ok(map.events[1] && map.events[2]);
});

test('undo conflict preserves the complete change and its history entry', async t => {
    const f = fixture(t), pc = f.controller;
    await pc.saveMapProperties();
    pc.databaseManager.data.system.startX = 4;
    assert.equal(pc.undoMapProperties(), false);
    assert.equal(pc.tilemapManager.currentMap.width, 5);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'data/Map001.json'))).width, 5);
    assert.equal(pc.mapPropertiesUndo.length, 1);
});

test('resize saves only coordinates and preserves unrelated database drafts and Cancel', async t => {
    const f = fixture(t), pc = f.controller, db = pc.databaseManager;
    const common = [null, { id: 1, name: 'Saved text', list: [{ code: 201, parameters: [0, 1, 1, 1, 0, 0] }] }];
    atomic(fs, path.join(f.root, 'data/CommonEvents.json'), JSON.stringify(common));
    db.data.commonEvents = clone(common);
    f.databaseEditor._dataSnapshot = JSON.stringify(db.data);
    db.data.commonEvents[1].name = 'Unapplied text';
    db.data.system.gameTitle = 'Unapplied title';
    db.data.actors = [null, { id: 1, note: 'Unapplied actor note' }];
    db.saveAllData = async () => { throw Error('Resize must not save the whole database'); };
    assert.equal(await pc.saveMapProperties(), true);
    const saved = JSON.parse(fs.readFileSync(path.join(f.root, 'data/CommonEvents.json')));
    assert.equal(saved[1].name, 'Saved text');
    assert.equal(saved[1].list[0].parameters[2], 3);
    assert.equal(db.data.commonEvents[1].name, 'Unapplied text');
    assert.equal(db.data.commonEvents[1].list[0].parameters[2], 3);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'data/System.json'))).gameTitle, undefined);
    assert.equal(db.data.system.gameTitle, 'Unapplied title');
    const cancel = JSON.parse(f.databaseEditor._dataSnapshot);
    assert.equal(cancel.commonEvents[1].name, 'Saved text');
    assert.equal(cancel.commonEvents[1].list[0].parameters[2], 3);
    assert.equal(pc.undoMapProperties(), true);
    assert.equal(db.data.commonEvents[1].name, 'Unapplied text');
    assert.equal(db.data.commonEvents[1].list[0].parameters[2], 1);
    assert.equal(JSON.parse(f.databaseEditor._dataSnapshot).commonEvents[1].name, 'Saved text');
    assert.equal(JSON.parse(f.databaseEditor._dataSnapshot).commonEvents[1].list[0].parameters[2], 1);
});

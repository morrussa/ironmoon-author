'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const atomic = require('../src/utils/FsAtomic.js');
const Picker = require('../src/utils/DirectoryPicker.js');
const clone = value => JSON.parse(JSON.stringify(value));
const quiet = { debug() {}, log() {}, warn() {}, error() {} };
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-editor-'));
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'ironmoon.project.json'), JSON.stringify(require('./helpers/scene-game.cjs').config));
    fs.writeFileSync(path.join(root, 'data/MapInfos.json'), '[null,{"id":1},{"id":2}]');
    for (const id of [1, 2]) fs.writeFileSync(path.join(root, `data/Map00${id}.json`), '{"events":[null]}');
    t.after(() => {
        Safety.active = null;
        delete globalThis.IronmoonProjectSafety;
        delete globalThis.IronmoonDefoldBridge;
        delete globalThis.RRDialog;
        fs.rmSync(root, { recursive: true, force: true });
    });
    return root;
}
function load(file, name, globals = {}) {
    return vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8') + '\n' + name,
        { console: quiet, require, process, IronmoonDefoldBridge: Bridge, ...globals });
}
function event(id = 1) { return { id, name: 'NPC', x: 1, y: 1, pages: [{ list: [] }] }; }
function managerFor(map, root) {
    const Manager = load('EventManager.js', 'EventManager');
    return Object.assign(Object.create(Manager.prototype), {
        currentMap: map, projectController: { currentProject: { path: root } },
        canPlaceEvent: () => true, saveState() {}, renderEvents() {}, selectEvent() {},
        _setEventModels() {}, _setEventPlacement() {}, updateEditingHighlight() {},
    });
}

test('Apply, Save, edit, Apply, Save keeps the same event and page identity', t => {
    const root = fixture(t), map = { id: 1, width: 10, height: 10, events: [null] };
    const modal = { style: { display: 'none' } }, content = {};
    const document = { getElementById: id => id === 'event-editor-modal' ? modal : id === 'event-editor-content' ? content : null };
    const Manager = load('EventManager.js', 'EventManager', { document });
    const Editor = load('event/EventEditor.js', 'EventEditor');
    const manager = managerFor(map, root);
    Object.setPrototypeOf(manager, Manager.prototype);
    manager.eventEditor = Object.assign(Object.create(Editor.prototype), {
        isOpen: () => false, _readPositionFields() {}, _eventZ: () => 0,
        _sizeState: () => '', _writePendingModels() {},
        showEventEditor(container, source, options) {
            this.sourceEvent = source;
            this.currentEvent = clone(source);
            this.cancelBaseline = clone(source);
            this.pendingModels = this.pendingModelsBaseline = [];
            this.pendingZ = 0; this.pendingSizeBaseline = '';
            this.needsInitialCommit = options.isNew;
            this.onCommit = options.onCommit; this.onAfterCommit = options.onAfterCommit;
        },
    });
    const source = event();
    manager.editEvent(source, { isNew: true, map });
    manager.eventEditor.applyChanges();
    Bridge.ensureIdentities(map);
    const first = [source.ironmoonId, source.pages[0].ironmoonId];
    manager.eventEditor.currentEvent.name = '中文编辑';
    manager.eventEditor.applyChanges();
    Bridge.ensureIdentities(map);
    assert.deepEqual([source.ironmoonId, source.pages[0].ironmoonId], first);
});

test('cross-map copy gets new identities and leaves the clipboard source unchanged', async t => {
    const root = fixture(t), original = Bridge.initializeEvent(event());
    const map = { id: 2, width: 10, height: 10, events: [null] }, manager = managerFor(map, root);
    manager.clipboard = original;
    await manager.pasteEvent(2, 2);
    const pasted = map.events.filter(Boolean)[0];
    assert.notEqual(pasted.ironmoonId, original.ironmoonId);
    assert.notEqual(pasted.pages[0].ironmoonId, original.pages[0].ironmoonId);
    Bridge.ensureIdentities(map);
});

test('cut identity is consumed once; restoring a source prevents a second move', async t => {
    const root = fixture(t), original = Bridge.initializeEvent(event());
    const map = { id: 2, width: 10, height: 10, events: [null] }, manager = managerFor(map, root);
    manager.clipboard = original;
    manager._ironmoonCut = { event: original, project: root };
    await manager.pasteEvent(2, 2);
    assert.equal(map.events[1].ironmoonId, original.ironmoonId);
    manager.clipboard = original;
    await manager.pasteEvent(3, 3);
    assert.notEqual(map.events[2].ironmoonId, original.ironmoonId);
});

test('same-map cut reserves and preserves its numeric identity, including undo and redo', async t => {
    const root = fixture(t), original = Bridge.initializeEvent(event(3));
    const caller = event(2);
    caller.pages[0].list = [{ code: 205, parameters: [3, { list: [{ code: 0 }] }] }];
    const map = { id: 1, width: 10, height: 10, events: [null, null, caller, original] };
    const manager = managerFor(map, root);
    const Manager = Object.getPrototypeOf(manager).constructor;
    Object.assign(manager, { undoStack: [], redoStack: [], maxUndoSteps: 50,
        saveState: Manager.prototype.saveState, notifyUndoStateChange() {},
        _vehicleStartsSnapshot: () => [], _restoreVehicleStarts() {} });
    manager.cutEvent(original);
    assert.equal(manager.getNextEventId(), 1);
    map.events[1] = event(1);
    assert.equal(manager.getNextEventId(), 4, 'cut number cannot be taken by a new event');
    await manager.pasteEvent(5, 5);
    assert.equal(map.events[3].ironmoonId, original.ironmoonId);
    assert.equal(map.events[2].pages[0].list[0].parameters[0], 3);
    manager.undo();
    assert.equal(map.events[3], null);
    manager.undo();
    assert.equal(map.events[3].x, original.x);
    manager.redo();
    manager.redo();
    assert.equal(map.events[3].x, 5);
    assert.equal(map.events[3].ironmoonId, original.ironmoonId);
});

test('cross-map move refuses inbound and outbound local references, and recognizes self references', async t => {
    const root = fixture(t), moving = Bridge.initializeEvent(event(3)), caller = event(2);
    caller.pages[0].list = [{ code: 111, parameters: [6, 3, 2] }];
    fs.writeFileSync(path.join(root, 'data/Map001.json'), JSON.stringify({ events: [null, caller] }));
    await assert.rejects(() => Bridge.checkCrossMapMove(root, 1, moving), /本地引用/);
    fs.writeFileSync(path.join(root, 'data/Map001.json'), JSON.stringify({ events: [null] }));
    moving.pages[0].list = [{ code: 203, parameters: [3, 2, 2, 0, 0] }];
    await assert.rejects(() => Bridge.checkCrossMapMove(root, 1, moving), /本地引用/);
    moving.pages[0].list = [{ code: 205, parameters: [3, { list: [{ code: 0 }] }] }];
    await assert.doesNotReject(() => Bridge.checkCrossMapMove(root, 1, moving));
});

test('loading legacy IDs agrees with the importer and duplicate saves fail without renumbering', t => {
    const root = fixture(t), map = { id: 1, events: [null, event()] };
    Bridge.initializeMap(map, root);
    assert.equal(map.events[1].ironmoonId, 'reactor_test_1:event_1');
    assert.equal(map.events[1].pages[0].ironmoonId, 'page_1');
    map.events.push({ ...clone(map.events[1]), id: 2 });
    const before = JSON.stringify(map);
    assert.throws(() => Bridge.ensureIdentities(map), /duplicate/i);
    assert.equal(JSON.stringify(map), before);
});

test('a discarded cut of a legacy event is pasted as a copy, not a duplicate identity', async t => {
    const root = fixture(t), source = event();
    fs.writeFileSync(path.join(root, 'data/Map001.json'), JSON.stringify({ events: [null, source] }));
    const cut = clone(source);
    Bridge.initializeEvent(cut, 'reactor_test_1:event_1');
    const map = { id: 2, width: 10, height: 10, events: [null] }, manager = managerFor(map, root);
    manager.clipboard = cut;
    manager._ironmoonCut = { event: cut, project: root };
    await manager.pasteEvent(2, 2);
    assert.notEqual(map.events[1].ironmoonId, cut.ironmoonId);
});

test('copying a whole map assigns distinct event and page identities before writing', async t => {
    const root = fixture(t), original = Bridge.initializeEvent(event());
    original.pages[0].list = [{ code: 357, indent: 0, parameters: ['Ironmoon', 'camera', '',
        { mode: 'focus', target: original.ironmoonId }] },
        { code: 201, indent: 0, parameters: [0, 1, 1, 1, 2, 0] }, { code: 0, indent: 0, parameters: [] }];
    const Controller = load('ProjectController.js', 'ProjectController', { nw: {},
        ReactorClipboard: { read: async () => ({ payload: { sourceProjectPath: root, mapId: 1, mapData: {
            width: 4, height: 4, tilesetId: 1, data: Array(96).fill(0), events: [null, original],
        } } }) } });
    const controller = Object.assign(Object.create(Controller.prototype), {
        currentProject: { path: root, maps: [null, { id: 1, name: 'Source' }] },
        ironmoonStatus: { export: 'current' }, _ironmoonValidation: 4,
        databaseManager: { data: {}, getTileset: () => ({ id: 1 }) },
        projectManager: { saveMapInfos: () => true },
        mapDimensionError: () => '', getNextAvailableMapId: () => 3,
        getMapInsertPlacement: () => ({ parentId: 0, order: 3 }),
        recalculateMapOrder() {}, renderMapsList() {}, bumpVersionId() {},
    });
    await controller.pasteMap(1);
    const copied = JSON.parse(fs.readFileSync(path.join(root, 'data/Map003.json'))).events[1];
    assert.notEqual(copied.ironmoonId, original.ironmoonId);
    assert.notEqual(copied.pages[0].ironmoonId, original.pages[0].ironmoonId);
    assert.equal(copied.pages[0].list[0].parameters[3].target, copied.ironmoonId);
    assert.equal(copied.pages[0].list[1].parameters[1], 3);
    assert.equal(original.pages[0].list[1].parameters[1], 1);
    assert.equal(controller.ironmoonStatus.export, 'unknown');
    assert.equal(controller._ironmoonValidation, 5, 'an in-flight old export comparison is retired');
    assert.equal(controller.savedMapInfosState, JSON.stringify(controller.currentProject.maps));
});

test('Ironmoon command picker offers supported entry commands but leaves ordinary projects intact', t => {
    const root = fixture(t);
    const controller = { currentProject: { path: root }, ironmoonProfile: { commands: [101, 102, 357] } };
    const PickerClass = load('event/EventCommandPicker.js', 'EventCommandPicker', { window: { reactor: { projectController: controller } } });
    const picker = new PickerClass();
    assert.equal(picker._available({ code: 101 }), true);
    assert.equal(picker._available({ code: 355 }), false);
    assert.equal(picker._available({ code: 357, reactor: 'StartMapBattle' }), false);
    const offered = Object.values(picker.commandData).flatMap(tab => tab.columns.flatMap(column =>
        column.sections.flatMap(section => section.commands))).filter(command => picker._available(command));
    assert.ok(offered.some(command => command.code === 356 && command.name === '游戏与演出操作'));
    assert.ok(!offered.some(command => command.name === 'Script' || command.reactor));
    controller.currentProject = null;
    assert.equal(picker._available({ code: 355 }), true);
});

test('save rollback restores every recorded file, including removing a newly created file', t => {
    const root = fixture(t);
    globalThis.IronmoonProjectSafety = Safety;
    const map = path.join(root, 'data/Map001.json'), original = fs.readFileSync(map);
    const added = path.join(root, 'data/New.json'), tx = Safety.begin(root);
    atomic(fs, map, '{"events":[]}');
    atomic(fs, added, '{}');
    Safety.end(tx, false);
    assert.deepEqual(fs.readFileSync(map), original);
    assert.equal(fs.existsSync(added), false);
    assert.equal(fs.existsSync(path.join(root, '.ironmoon/transaction.json')), false);
});

test('process death during a save leaves a recoverable journal', t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json');
    const before = fs.readFileSync(file);
    const script = `const S=require(process.argv[1]);globalThis.IronmoonProjectSafety=S;
        const fs=require('fs'),p=require('path');S.begin(process.argv[2]);
        S.io().atomic(fs,p.join(process.argv[2],'data/Map001.json'),'{"changed":true}');
        process.exit(23);`;
    const child = spawnSync(process.execPath, ['-e', script, require.resolve('../src/ironmoon/ProjectSafety.js'), root]);
    assert.equal(child.status, 23);
    assert.notDeepEqual(fs.readFileSync(file), before);
    assert.equal(Safety.recover(root), true);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(Safety.recover(root), false);
});

test('a commit-marker failure rolls back and leaves a retryable journal', t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json'), before = fs.readFileSync(file);
    globalThis.IronmoonProjectSafety = Safety;
    const tx = Safety.begin(root);
    atomic(fs, file, '{"changed":true}');
    const original = Safety.archive;
    Safety.archive = () => { throw new Error('injected locked archive'); };
    try { assert.throws(() => Safety.end(tx, true), /locked/); }
    finally { Safety.archive = original; }
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(Safety.recover(root), true);
});

test('actual SaveAll restores written files and retains edits after a database failure', async t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json'), before = fs.readFileSync(file);
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    const Controller = load('ProjectController.js', 'ProjectController', { IronmoonProjectSafety: Safety });
    const controller = Object.assign(Object.create(Controller.prototype), {
        projectLoaded: true, currentProject: { path: root },
        verifyProjectOwnership() {}, captureProjectOwnership() {}, isProjectDirty: () => false,
        tilemapManager: {
            currentMap: { id: 1 }, savedMapState: 'old', savedSidecarState: null,
            isMapDirty: () => true, getPersistedMapData: () => ({ events: [] }),
            saveMap() { atomic(fs, file, '{"events":[]}'); this.savedMapState = 'new'; return true; },
        },
        databaseManager: { savedState: {}, dataFiles: [], getDirtyKeys: () => [], saveAllData: async () => false },
        _alertSaveProblem: async () => {},
    });
    assert.equal(await controller.saveAll(), false);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(controller.tilemapManager.savedMapState, 'old');
});

test('malformed recovery paths fail before any author data changes', t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json'), before = fs.readFileSync(file);
    assert.throws(() => Safety.restore(root, { version: 1, records: [
        { file: 'data/Map001.json', previous: Buffer.from('{}').toString('base64') },
        { file: '../outside.json', previous: null },
    ] }), /Unsafe/);
    assert.deepEqual(fs.readFileSync(file), before);
});

test('unapplied Chinese event text is recoverable without changing the live author file', async t => {
    const root = fixture(t), file = path.join(root, 'data/Map001.json'), before = fs.readFileSync(file);
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    const draft = Bridge.initializeEvent(event());
    draft.name = '未应用的中文草稿';
    Safety.snapshot({
        projectLoaded: true, currentProject: { path: root },
        verifyProjectOwnership() {}, captureProjectOwnership() {},
        isProjectDirty: () => false,
        tilemapManager: { currentMap: { id: 1 }, isMapDirty: () => false, getPersistedMapData: () => ({ events: [null] }) },
        eventManager: { eventEditor: { currentEvent: draft, hasUncommittedChanges: () => true } },
        databaseManager: { dataFiles: [], getDirtyKeys: () => [] },
    });
    assert.deepEqual(fs.readFileSync(file), before);
    globalThis.RRDialog = { confirm: async () => true };
    assert.equal(await Safety.offerRecovery(root), true);
    assert.equal(JSON.parse(fs.readFileSync(file)).events[1].name, draft.name);
    assert.ok(fs.readdirSync(path.join(root, '.ironmoon')).some(name => name.startsWith('backup-')));
});

test('native folder dialog passes Unicode paths as data and distinguishes cancel from failure', async () => {
    const calls = [];
    const spawn = (...args) => {
        calls.push(args);
        const child = new EventEmitter();
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        queueMicrotask(() => { child.stdout.emit('data', Buffer.from('"D:\\\\地图"')); child.emit('close', 0); });
        return child;
    };
    assert.equal(await Picker.pick('D:\\地图 $();', { platform: 'win32', spawn, throwErrors: true }), 'D:\\地图');
    assert.equal(calls[0][2].shell, false);
    assert.equal(calls[0][2].env.RR_PICK_DIRECTORY_INITIAL, 'D:\\地图 $();');
    assert.ok(!calls[0][1].some(arg => arg.includes('$()')));
    assert.equal(await Picker.pick('', { platform: 'win32', throwErrors: true,
        spawn() { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
            queueMicrotask(() => { child.stdout.emit('data', Buffer.from('null')); child.emit('close', 0); }); return child; } }), '');
    // A crashed helper must reject rather than falling back to nwdirectory.
    await assert.rejects(Picker.pick('', { platform: 'win32', throwErrors: true,
        spawn() { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
            queueMicrotask(() => { child.stderr.emit('data', Buffer.from('helper failed')); child.emit('close', 1); }); return child; } }), /helper failed/);
});

test('recovery of a pending new event never overwrites an event that took its numeric slot', t => {
    const root = fixture(t);
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    const draft = Bridge.initializeEvent(event()), inserted = Bridge.initializeEvent(event());
    draft.name = 'New draft'; inserted.name = 'Pasted while drafting';
    Safety.snapshot({
        projectLoaded: true, currentProject: { path: root },
        verifyProjectOwnership() {}, captureProjectOwnership() {}, isProjectDirty: () => false,
        tilemapManager: { currentMap: { id: 1 }, isMapDirty: () => true,
            getPersistedMapData: () => ({ events: [null, inserted] }) },
        eventManager: { eventEditor: { currentEvent: draft, needsInitialCommit: true, hasUncommittedChanges: () => true } },
        databaseManager: { dataFiles: [], getDirtyKeys: () => [] },
    });
    const map = JSON.parse(fs.readFileSync(path.join(root, '.ironmoon/recovery.json'))).files['data/Map001.json'];
    assert.equal(map.events[1].ironmoonId, inserted.ironmoonId);
    assert.equal(map.events[2].ironmoonId, draft.ironmoonId);
    assert.equal(map.events[2].id, 2);
});

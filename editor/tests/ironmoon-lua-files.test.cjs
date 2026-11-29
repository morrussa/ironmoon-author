'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module');
const AuthorFiles = require('../src/ironmoon/AuthorFiles.js');
const Safety = require('../src/ironmoon/ProjectSafety.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Json = require('../src/utils/JsonFiles.js');
const changes = require('../src/utils/JsonChanges.js');
const ProjectManager = require('../src/ProjectManager.js');
const NewProject = require('../src/ironmoon/NewProject.js');
require('../src/ironmoon/Authoring.js');
const quiet = { log() {}, debug() {}, warn() {}, error() {} };
const clone = value => JSON.parse(JSON.stringify(value));

// No global adapter in these classic-script contexts: exercise the CommonJS
// fallback used by existing loader tests as well as the normal browser global.
function load(file, name, globals = {}) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name, {
        require: createRequire(absolute), console: quiet, process, nw: {},
        RRJson: Json, RRJsonChanges: changes, IronmoonProjectSafety: Safety, ...globals
    }, { filename: absolute });
}
const Database = load('DatabaseManager.js', 'DatabaseManager');
const Tilemap = load('TilemapManager.js', 'TilemapManager');
const maps = () => [null, { id: 1, name: '入口', parentId: 0, order: 1 },
    { id: 2, name: '返程', parentId: 0, order: 2 }];
const mapData = () => ({
    width: 2, height: 2, tilesetId: 1, data: Array(24).fill(0), events: [null],
    note: '保留手写字段\n"对白" \\ 路径', custom: { empty: [], optional: null, enabled: false }
});

async function fixture(t, lua = true) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-lua-files-'));
    const root = path.join(base, '作者工程'), game = path.join(base, 'game');
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(game, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(game, 'game.project'), '[project]\ntitle = QA\n');
    fs.writeFileSync(path.join(game, 'tools/run_reactor_map.ps1'), '# Isolated fixture only\n');
    const originals = new Map(['IronmoonProjectSafety', 'IronmoonDefoldBridge', 'RRDialog'].map(key => [key, globalThis[key]]));
    Safety.active = null; Safety.sources = null; Safety.internal = false;
    globalThis.IronmoonProjectSafety = Safety;
    globalThis.IronmoonDefoldBridge = Bridge;
    const alerts = [];
    globalThis.RRDialog = { confirm: async () => true, alert: async message => alerts.push(message) };
    t.after(() => {
        Safety.active = null; Safety.sources = null; Safety.internal = false;
        AuthorFiles.cache?.clear();
        for (const [key, value] of originals) {
            if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
        }
        assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
        fs.rmSync(base, { recursive: true, force: true });
    });
    if (lua) fs.writeFileSync(path.join(root, 'ironmoon.project.lua'), 'return {}\n');
    const physical = name => AuthorFiles.resolve(path.join(root, name), fs, path);
    const read = name => AuthorFiles.read(fs, path.join(root, name));
    const write = (name, data) => AuthorFiles.writeAtomic(fs, path.join(root, name), JSON.stringify(data), 'utf8');
    write('ironmoon.project.json', { version: 1, id: 'fixture', qaNamespace: 'lua_files_qa',
        defoldRoot: '../game', output: 'maps/reactor_generated', authoringMode: 'overworld' });
    write('project.rpgreactor', { name: '作者工程', engine: 'Ironmoon Reactor' });
    write('data/MapInfos.json', maps());
    write('data/Map001.json', mapData());
    write('data/Map002.json', mapData());
    write('data/System.json', { gameTitle: 'Saved', versionId: 1, startMapId: 1, startX: 0, startY: 0,
        switches: ['', '门'], variables: ['', '计数'], partyMembers: [1] });
    for (const name of ['Actors', 'Items', 'Weapons', 'Armors', 'Troops', 'CommonEvents']) write(`data/${name}.json`, [null]);
    write('data/Tilesets.json', [null, { id: 1, name: 'Blank', tilesetNames: [], flags: [0] }]);
    const manager = Object.assign(new ProjectManager(), { fs, path, getEngineVersion: () => 'test' });
    const project = await manager.loadProject(root);
    assert.ok(project, manager.lastLoadError?.message);
    const db = Object.assign(new Database(), { fs, path });
    assert.equal(await db.loadAllData(root), true);
    const tilemap = Object.assign(Object.create(Tilemap.prototype), {
        fs, path, projectPath: root, databaseManager: db, _mapLoadGeneration: 0,
        unreadableMapSidecars: new Set(),
        async commitLoadedMap(data) { this.currentMap = data; this.captureSavedMapState(); return true; }
    });
    assert.equal(await tilemap.loadMap(1), true, tilemap.lastLoadError);
    const Controller = load('ProjectController.js', 'ProjectController', {
        IronmoonDefoldBridge: Bridge,
        localStorage: { getItem: () => null, setItem() {} },
        RRDialog: globalThis.RRDialog,
    });
    const controller = Object.assign(Object.create(Controller.prototype), {
        projectLoaded: true, currentProject: project, databaseManager: db, projectManager: manager,
        tilemapManager: tilemap, currentEditingMap: tilemap.currentMap,
        _t: text => text, _tt: text => text, _alertSaveProblem: async message => alerts.push(message),
        renderMapsList() {}, renderQuickAccessList() {}, refreshMapPropertiesView() {},
        verifyProjectOwnership() {}, captureProjectOwnership() {},
        uiManager: { showMapNote() {} }, getLastMapStorageKey: () => 'lua_files_qa',
    });
    db.data.mapInfos = project.maps;
    controller.captureProjectSavedState();
    return { base, root, game, manager, db, tilemap, controller, physical, read, write, alerts };
}

for (const lua of [false, true]) {
    test(`${lua ? 'Lua' : 'legacy JSON'} project opens, edits, saves and reopens without changing its format`, async t => {
        const f = await fixture(t, lua);
        const configBefore = fs.readFileSync(f.physical('ironmoon.project.json'));
        f.tilemap.currentMap.data[2] = 99;
        f.tilemap.currentMap.events[1] = { id: 1, name: '新对白', pages: [{ list: [
            { code: 401, indent: 0, parameters: ['你好\n再见'] }, { code: 0, indent: 0, parameters: [] }
        ] }] };
        f.db.data.commonEvents = [null, { id: 1, name: '公共事件', list: [{ code: 0, indent: 0, parameters: [] }] }];
        f.db.data.system.gameTitle = '未提交的标题';
        Safety.trackSources(f.root);
        assert.equal(f.tilemap.saveMap(), true);
        assert.equal(await f.db.saveSystemFields(f.root, { startX: 1 }), true);
        assert.equal(f.read('data/System.json').gameTitle, 'Saved', 'partial save must not commit unrelated drafts');
        assert.equal(await f.db.saveAllData(f.root), true);
        assert.equal(await f.manager.saveProject(f.controller.currentProject), true);
        Safety.assertSources(f.root);
        const reopened = await f.manager.loadProject(f.root);
        assert.equal(reopened.maps[2].name, '返程');
        const db = Object.assign(new Database(), { fs, path });
        assert.equal(await db.loadAllData(f.root), true);
        assert.equal(db.data.commonEvents[1].name, '公共事件');
        assert.equal(db.data.system.gameTitle, '未提交的标题');
        assert.equal(await f.tilemap.loadMap(1), true);
        assert.equal(f.tilemap.currentMap.data[2], 99);
        assert.equal(f.tilemap.currentMap.events[1].pages[0].list[0].parameters[0], '你好\n再见');
        assert.deepEqual(clone(f.tilemap.currentMap.custom), mapData().custom);
        assert.deepEqual(fs.readFileSync(f.physical('ironmoon.project.json')), configBefore);
        assert.ok(fs.readdirSync(path.join(f.root, 'data')).every(name => name.endsWith(lua ? '.lua' : '.json')));
        assert.equal(fs.existsSync(path.join(f.root, lua ? 'project.rpgreactor' : 'project.lua')), false);
        const before = fs.readFileSync(f.physical('data/System.json'));
        assert.equal(await db.saveAllData(f.root), true);
        assert.deepEqual(fs.readFileSync(f.physical('data/System.json')), before, 'unchanged saves do not rewrite every Lua file');
    });
}

test('new projects create Lua author files by default through the storage adapter', async t => {
    const f = await fixture(t, false), target = path.join(f.base, '新工程');
    assert.equal(await NewProject.create(f.manager, target, '新工程', f.game), true);
    assert.ok(fs.existsSync(path.join(target, 'project.lua')));
    assert.ok(fs.existsSync(path.join(target, 'ironmoon.project.lua')));
    assert.equal(fs.existsSync(path.join(target, 'project.rpgreactor')), false);
    assert.equal(fs.existsSync(path.join(target, 'ironmoon.project.json')), false);
    assert.ok(fs.readdirSync(path.join(target, 'data')).every(name => name.endsWith('.lua')));
    const project = await f.manager.loadProject(target);
    assert.equal(project.name, '新工程');
    assert.equal(project.maps[1].id, 1);
    assert.equal(AuthorFiles.read(fs, path.join(target, 'data/Map001.json')).data.length, 20 * 13 * 6);
});

test('Lua transactions use physical filenames and restore exact source bytes, including comments', async t => {
    const f = await fixture(t), file = f.physical('data/Map001.json');
    const original = Buffer.from('-- 手写注释，回滚必须保留\r\n' + fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, original);
    Safety.trackSources(f.root);
    const tx = Safety.begin(f.root);
    f.write('data/Map001.json', { ...mapData(), note: 'failed save' });
    f.write('data/Map003.json', mapData());
    assert.deepEqual(tx.records.map(record => record.file), ['data/Map001.lua', 'data/Map003.lua']);
    Safety.end(tx, false);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(fs.existsSync(f.physical('data/Map003.json')), false);
    Safety.assertSources(f.root);
    const interrupted = Safety.begin(f.root);
    f.write('data/Map001.json', { ...mapData(), note: 'interrupted' });
    Safety.active = null; Safety.sources = null;
    assert.equal(Safety.recover(f.root), true);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(fs.existsSync(interrupted.file), false);
    Safety.trackSources(f.root);
    fs.appendFileSync(file, '\n-- external change\n');
    assert.throws(() => f.write('data/Map001.json', mapData()), /Map001\.lua/);
    assert.match(fs.readFileSync(file, 'utf8'), /external change/);
});

test('Lua drafts use physical paths, recover unapplied events, and refuse stale versions', async t => {
    const f = await fixture(t), pc = f.controller;
    Safety.trackSources(f.root);
    pc.eventManager = { eventEditor: { hasUncommittedChanges: () => true,
        currentEvent: { id: 1, name: '恢复的事件', pages: [] }, needsInitialCommit: true } };
    f.db.data.commonEvents = [null, { id: 1, name: '恢复的公共事件', list: [] }];
    Safety.snapshot(pc);
    const recovery = path.join(f.root, '.ironmoon/recovery.json');
    const snapshot = JSON.parse(fs.readFileSync(recovery));
    assert.ok(Object.keys(snapshot.files).every(name => name.endsWith('.lua')));
    assert.ok(snapshot.bases['data/Map001.lua']);
    assert.equal(await Safety.offerRecovery(f.root), true);
    assert.equal(f.read('data/Map001.json').events[1].name, '恢复的事件');
    assert.equal(f.read('data/CommonEvents.json')[1].name, '恢复的公共事件');
    Safety.snapshot(pc);
    const physical = f.physical('data/Map001.json');
    fs.appendFileSync(physical, '\n-- changed outside the editor\n');
    const external = fs.readFileSync(physical);
    assert.equal(await Safety.offerRecovery(f.root), false);
    assert.deepEqual(fs.readFileSync(physical), external);
    assert.ok(f.alerts.some(message => message.includes('Map001.lua')));
});

test('Lua Save As copies current data and event drafts, preserves source and rewrites the game link', async t => {
    const f = await fixture(t), target = path.join(f.base, 'copies', 'Copy');
    fs.mkdirSync(path.dirname(target));
    const original = fs.readFileSync(f.physical('data/Map001.json'));
    f.controller.eventManager = { eventEditor: { hasUncommittedChanges: () => true,
        currentEvent: { id: 1, name: '副本中的草稿', pages: [] }, needsInitialCommit: true } };
    f.db.data.system.gameTitle = '副本标题';
    const files = f.controller.captureProjectCopyFiles();
    assert.ok(Object.keys(files).every(name => name.endsWith('.lua')));
    await f.manager.copyProjectTo(f.root, target, 'Copy', { files });
    assert.deepEqual(fs.readFileSync(f.physical('data/Map001.json')), original);
    assert.equal(AuthorFiles.read(fs, path.join(target, 'project.rpgreactor')).name, 'Copy');
    assert.equal(AuthorFiles.read(fs, path.join(target, 'data/Map001.json')).events[1].name, '副本中的草稿');
    assert.equal(AuthorFiles.read(fs, path.join(target, 'data/System.json')).gameTitle, '副本标题');
    assert.equal(Bridge.readConfig(target).defoldRoot, f.game);
    assert.equal(fs.existsSync(path.join(target, 'data/Map001.json')), false);
    assert.ok(await f.manager.loadProject(target));
});

test('Lua map creation, orphan reservation, reference checks and deletion retain recoverable source', async t => {
    const f = await fixture(t), pc = f.controller;
    assert.equal(pc.getNextAvailableMapId(), 3);
    assert.equal(pc.writeMapDataFile({ ...mapData(), id: 3 }), true);
    assert.equal(pc.getNextAvailableMapId(), 4, 'a saved orphan cannot be overwritten');
    f.write('data/CommonEvents.json', [null, { id: 1, name: '返程入口', list: [
        { code: 201, indent: 0, parameters: [0, 2, 1, 1, 0, 0] }
    ] }]);
    assert.ok(pc.mapDeletionReferences([2]).some(hit => hit.includes('返程入口')));
    assert.equal(pc.scanProjectForMapReferences(2).sources[0].kind, 'commonEvents');
    pc.saveResizedDatabaseCoordinates(2, 1, 1, true);
    assert.deepEqual(f.read('data/CommonEvents.json')[1].list[0].parameters.slice(2, 4), [2, 2]);
    f.write('data/CommonEvents.json', [null]);
    const original = fs.readFileSync(f.physical('data/Map002.json'));
    Safety.trackSources(f.root);
    pc.repairInvalidSystemMapReferences = async () => false;
    pc.clearVehicleStartsOn = async () => {};
    await pc.deleteMap(2);
    assert.deepEqual(f.alerts, []);
    assert.equal(fs.existsSync(f.physical('data/Map002.json')), false);
    assert.deepEqual(f.read('project.rpgreactor').retiredMapIds, [2]);
    const archive = fs.readdirSync(path.join(f.root, '.ironmoon')).find(name => name.startsWith('deleted-maps-'));
    assert.deepEqual(fs.readFileSync(path.join(f.root, '.ironmoon', archive, 'Map002.lua')), original);
    Safety.assertSources(f.root);
    pc.currentProject = await f.manager.loadProject(f.root);
    assert.equal(pc.getNextAvailableMapId(), 4);
});

test('Lua map property undo and redo read parsed before-values without losing later fields', async t => {
    const f = await fixture(t), pc = f.controller;
    const state = pc.captureMapPropertiesState();
    Safety.trackSources(f.root);
    const tx = Safety.begin(f.root, { captureValues: true });
    pc.tilemapManager.currentMap.width = 3;
    pc.tilemapManager.currentMap.data = Array(36).fill(0);
    pc.currentProject.maps[1].name = 'Changed';
    assert.equal(pc.writeMapDataFile(pc.tilemapManager.currentMap), true);
    assert.equal(f.manager.saveMapInfos(f.root, pc.currentProject.maps), true);
    const entry = pc.mapPropertiesChange(state, tx);
    Safety.end(tx, true);
    assert.ok(entry.files.every(file => file.file.endsWith('.lua')));
    f.write('data/Map001.json', { ...f.read('data/Map001.json'), anotherField: 'later' });
    pc.mapPropertiesUndo = [entry];
    pc.mapPropertiesRedo = [];
    assert.equal(pc.undoMapProperties(), true);
    assert.equal(f.read('data/Map001.json').width, 2);
    assert.equal(f.read('data/Map001.json').anotherField, 'later');
    assert.equal(f.read('data/MapInfos.json')[1].name, '入口');
    assert.equal(pc.redoMapProperties(), true);
    assert.equal(f.read('data/Map001.json').width, 3);
    assert.equal(f.read('data/MapInfos.json')[1].name, 'Changed');
    Safety.assertSources(f.root);
});

test('Lua map clipboard copies unopened maps and sidecars; failed paste removes only its new files', async t => {
    const f = await fixture(t), pc = f.controller;
    let payload;
    const Controller = load('ProjectController.js', 'ProjectController', {
        IronmoonDefoldBridge: Bridge, RRDialog: globalThis.RRDialog,
        ReactorClipboard: { write: async (_kind, value) => { payload = value; }, read: async () => ({ payload }) }
    });
    Object.setPrototypeOf(pc, Controller.prototype);
    f.write('data/Map002.r3d.json', { customRetiredData: { height: 7 } });
    const original = fs.readFileSync(f.physical('data/Map002.r3d.json'));
    await pc.copyMap(2);
    assert.equal(payload.mapData.reactor3d.customRetiredData.height, 7);
    Safety.trackSources(f.root);
    await pc.pasteMap(2);
    assert.deepEqual(f.alerts, []);
    assert.ok(pc.currentProject.maps[3]);
    assert.equal(f.read('data/Map003.r3d.json').customRetiredData.height, 7);
    assert.deepEqual(fs.readFileSync(f.physical('data/Map002.r3d.json')), original);
    assert.equal(fs.existsSync(path.join(f.root, 'data/Map003.json')), false);
    f.manager.saveMapInfos = () => false;
    await pc.pasteMap(2);
    assert.equal(fs.existsSync(f.physical('data/Map004.json')), false);
    assert.equal(fs.existsSync(f.physical('data/Map004.r3d.json')), false);
    assert.equal(pc.currentProject.maps[4], undefined);
    assert.ok(pc.currentProject.maps[3]);
    Safety.assertSources(f.root);
});

test('Lua editor names round-trip and corrupt source cannot be overwritten by a database save', async t => {
    const f = await fixture(t), names = require('../src/utils/EditorNames.js');
    f.db.editorNamesModule = () => names;
    f.db.data.editorNames = names.set(names.create(), 'actors', 1, '作者标签');
    assert.equal(await f.db.saveEditorNames(f.root), true);
    assert.equal((await f.db.loadEditorNames(f.root)).actors['1'], '作者标签');
    const file = f.physical('data/Database.names.json');
    assert.ok(file.endsWith('.lua'));
    fs.writeFileSync(file, 'return {broken =\n');
    await f.db.loadEditorNames(f.root);
    assert.ok(f.db.editorNamesLoadError);
    const broken = fs.readFileSync(file);
    assert.equal(await f.db.saveEditorNames(f.root), false);
    assert.deepEqual(fs.readFileSync(file), broken);
});

test('Lua System is used by nested reference readers and encrypted asset preview', async t => {
    const f = await fixture(t);
    f.write('data/CommonEvents.json', [null, { id: 1, name: 'saved reference', trigger: 1, switchId: 8, list: [] }]);
    const Picker = load('event/SwitchVariablePicker.js', 'SwitchVariablePicker');
    const picker = Object.assign(Object.create(Picker.prototype), {
        type: 'switch', databaseManager: f.db, projectController: f.controller
    });
    assert.ok(picker.referencesAbove(2).some(text => text.includes('saved reference') && text.includes('#8')));
    const assets = require('../src/utils/EncryptedAssets.js');
    const key = Buffer.from('d41d8cd98f00b204e9800998ecf8427e', 'hex');
    f.write('data/System.json', { ...f.read('data/System.json'), encryptionKey: key.toString('hex') });
    fs.mkdirSync(path.join(f.root, 'audio/se'), { recursive: true });
    const file = path.join(f.root, 'audio/se/preview.ogg_'), plain = Buffer.from('OggS0123456789abcdef0123456789');
    fs.writeFileSync(file, assets.encryptAssetBytes(plain, key));
    assert.deepEqual(Buffer.from(assets.encryptionKeyFor(f.root)), key);
    assert.deepEqual(Buffer.from(await assets.readAssetBytesAsync(file.replace(/_$/, ''))), plain);
});

test('new event and page producers save Lua routes that pass the real backend without null indent', async t => {
    const game = require('./helpers/scene-game.cjs').root;
    const f = await fixture(t), root = path.join(f.base, '新事件验证');
    assert.equal(await NewProject.create(f.manager, root, '新事件验证', game), true);
    f.controller.currentProject = await f.manager.loadProject(root);
    f.tilemap.projectPath = root;
    assert.equal(await f.db.loadAllData(root), true);
    assert.equal(await f.tilemap.loadMap(1), true);
    const Events = load('EventManager.js', 'EventManager', { IronmoonDefoldBridge: Bridge });
    const PageEditor = load('event/EventEditor.js', 'EventEditor', {
        IronmoonDefoldBridge: Bridge, document: { querySelector: () => null }
    });
    const events = Object.assign(Object.create(Events.prototype), {
        currentMap: f.tilemap.currentMap, projectController: f.controller, editEvent() {}
    });
    const add = event => {
        assert.ok(event);
        Bridge.initializeEvent(event);
        events.currentMap.events[event.id] = event;
        return event;
    };
    const ordinary = add(events.createNewEvent(2, 2));
    add(events.createNewEventWithTileset(3, 2, 1));
    add(events.makeQuickEvent(4, 2, '快捷事件', [events.makeDefaultEventPage()]));
    ordinary.name = '新建中文事件';
    Object.assign(Object.create(PageEditor.prototype), {
        currentEvent: ordinary, projectController: f.controller, recordPageChange() {}
    }).addNewPage();
    Bridge.ensureIdentities(events.currentMap);
    assert.equal(f.tilemap.saveMap(), true);
    const saved = AuthorFiles.read(fs, path.join(root, 'data/Map001.json'));
    for (const event of saved.events.filter(Boolean)) for (const page of event.pages) {
        assert.equal(Object.hasOwn(page.moveRoute.list[0], 'indent'), false);
        assert.equal(page.list[0].indent, 0);
    }
    assert.equal(fs.existsSync(path.join(root, 'data/Map001.json')), false);
    const validate = () => JSON.parse(require('child_process').execFileSync(
        process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
        [path.resolve(__dirname, '../../tools/backend_cli.lua'), '--game-root', game, '--request'],
        { input: JSON.stringify({ id: 1, method: 'validate', params: { project: root } }),
            encoding: 'utf8', windowsHide: true, shell: false, timeout: 20000 }));
    const result = validate();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.ok, true, JSON.stringify(result));
    // Executable nulls remain errors; fixing optional route metadata must not
    // silently convert arbitrary invalid command values into valid programs.
    events.currentMap.events[1].pages[0].moveRoute.list[0].parameters = [null];
    assert.equal(f.tilemap.saveMap(), true);
    const invalid = validate();
    assert.equal(invalid.ok, false, JSON.stringify(invalid));
    assert.match(invalid.error.message, /no null|lossless/i);
});

test('saving a named playtest preserves map version and unrelated System drafts', async t=>{
    const f=await fixture(t),before=f.read('data/System.json');
    f.db.data.system.gameTitle='Unrelated draft';
    const scenarios=[{id:'return-test',name:'回访',kind:'manual',map:1,values:[{kind:'switch',id:1,value:true}]}];
    assert.equal(await f.db.saveSystemFields(f.root,{ironmoonScenarios:scenarios}),true);
    const saved=f.read('data/System.json');
    assert.equal(saved.versionId,before.versionId);
    assert.equal(saved.gameTitle,before.gameTitle);
    assert.equal(f.db.data.system.gameTitle,'Unrelated draft');
    assert.deepEqual(saved.ironmoonScenarios,scenarios);
});

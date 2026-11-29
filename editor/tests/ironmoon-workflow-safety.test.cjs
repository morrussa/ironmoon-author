'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Authoring = require('../src/ironmoon/Authoring.js');
const Resource = require('../src/ResourceManager.js');
const Assets = require('../src/utils/AssetFiles.js');
const Picker = require('../src/event/SwitchVariablePicker.js');
const row = (code, parameters = [], indent = 0) => ({ code, parameters, indent });
const page = (id, text) => ({ ironmoonId: id, conditions: {}, image: {},
    list: [row(108, [text]), row(0)] });
const event = (id, list) => ({ id, ironmoonId: `npc_${id}`, name: `角色 ${id}`,
    pages: [{ ...page(`page_${id}`, ''), list }] });
const quiet = { log() {}, debug() {}, warn() {}, error() {} };
function load(file, name, globals = {}) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name,
        { require: createRequire(absolute), console: quiet, IronmoonDefoldBridge: Bridge,
            IronmoonAuthoring: Authoring, ...globals });
}
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-workflow-safety-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const write = (file, value) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), JSON.stringify(value));
    };
    write('ironmoon.project.json', require('./helpers/scene-game.cjs').config);
    write('data/MapInfos.json', [null, { id: 1 }, { id: 2 }]);
    write('data/Map001.json', { tilesetId: 1, events: [null] });
    write('data/Map002.json', { tilesetId: 2, events: [null, event(1, [row(126, [2, 0, 0, 1])])] });
    write('data/Tilesets.json', [null, { id: 1, tilesetNames: [] }, { id: 2, tilesetNames: [] }]);
    write('data/CommonEvents.json', [null]);
    const Database = load('DatabaseManager.js', 'DatabaseManager');
    const db = new Database();
    db.projectPath = root;
    db.data.tilesets = [null, { id: 1, name: '院子' }, { id: 2, name: '屋内' }];
    db.data.items = [null, { id: 1, name: '药' }, { id: 2, name: '钥匙' }];
    db.data.commonEvents = [null, { id: 1, name: '目标', list: [row(108, ['原正文']), row(0)] },
        { id: 2, name: '调用者', list: [row(117, [1]), row(0)] }];
    db.data.system = { partyMembers: [1] };
    const map = { id: 1, tilesetId: 1, events: [null] };
    const controller = { currentProject: { path: root, maps: [null, { id: 1 }, { id: 2 }] },
        databaseManager: db, tilemapManager: { currentMap: map } };
    db.projectController = controller;
    return { root, write, db, controller, map };
}

test('choice loss names nonempty branches, cancelled and stale confirmation preserve all commands', async () => {
    let answer = false, asked = '', during = () => {};
    const List = load('event/EventCommandList.js', 'EventCommandList', { RRDialog: {
        confirm: async text => { asked = text; during(); return answer; }
    } });
    const list = [row(102, [['接受', '拒绝'], -2, 0, 2, 0]), row(402, [0, '接受']),
        row(108, ['A'], 1), row(0, [], 1), row(402, [1, '拒绝']), row(108, ['B'], 1),
        row(0, [], 1), row(403), row(108, ['C'], 1), row(0, [], 1), row(404), row(0)];
    const replacement = [row(102, [['接受'], -1, 0, 2, 0]), row(402, [0, '接受']), row(0, [], 1), row(404)];
    const before = JSON.stringify(list);
    assert.equal(await List.confirmChoiceChange(list, 0, replacement), false);
    assert.equal(JSON.stringify(list), before);
    assert.match(asked, /拒绝/); assert.match(asked, /取消分支/);
    answer = true; during = () => list[2].parameters[0] = 'Changed during confirmation';
    assert.equal(await List.confirmChoiceChange(list, 0, replacement), false);
    during = () => {};
    assert.equal(await List.confirmChoiceChange(list, 0, replacement), true);
    List.replaceChoiceStructure(list, 0, replacement);
    assert.equal(list.find(command => command.code === 108).parameters[0], 'Changed during confirmation');
});

test('deletion and shrinking protect unopened-map, page, shop, party and encounter references', t => {
    const f = fixture(t);
    for (const [type, id] of [['tilesets', 2], ['items', 2], ['actors', 1], ['commonEvents', 1]]) {
        assert.equal(f.db.canRemoveEntries(type, [id]), false, type);
    }
    assert.equal(f.db.changeMaximum('items', 1, { name: '' }), false);
    assert.equal(f.db.data.items.length, 3);
    f.map.encounterList = [{ troopId: 4 }];
    f.map.events = [null, event(3, [row(302, [1, 7, 0, 0, false]), row(605, [2, 8, 0, 0])])];
    f.map.events[1].pages[0].conditions = { itemValid: true, itemId: 3 };
    for (const [type, id] of [['troops', 4], ['items', 3], ['weapons', 7], ['armors', 8]]) {
        assert.equal(f.db.canRemoveEntries(type, [id]), false, type);
    }
    f.write('data/Map002.json', '{broken');
    assert.equal(f.db.canRemoveEntries('items', [2]), false);
});

test('database paste cannot bypass references and cancelled multi-row overwrite preserves the whole array', async t => {
    const f = fixture(t), alerts = [];
    f.db.data.commonEvents.push({ id: 3, name: '其他调用者', list: [row(117, [1]), row(0)] });
    let confirm = false, confirmations = 0;
    const UI = load('DatabaseEditorUI.js', 'DatabaseEditorUI', { RRDialog: {
        alert: text => alerts.push(text), confirm: async () => { confirmations++; return confirm; }
    } });
    const editor = Object.assign(Object.create(UI.prototype), { currentProject: f.controller.currentProject,
        databaseManager: f.db, _t: x => x, setEditorName() {}, updateStatus() {}, showDatabaseDetail() {},
        readDatabaseEntryClipboard: async () => ({ sourceProjectPath: f.root, entries: [
            { name: '替换', list: [row(0)] }, { name: '替换二', list: [row(0)] }] }) });
    const paste = () => editor.pasteListEntries(f.db.data.commonEvents[1], f.db.data.commonEvents.filter(Boolean),
        'commonEvents', () => {}, { value: '' }, {});
    const before = JSON.stringify(f.db.data.commonEvents);
    await paste();
    assert.equal(JSON.stringify(f.db.data.commonEvents), before); assert.ok(alerts.length);
    f.db.data.commonEvents[2].list = [row(0)];
    f.db.data.commonEvents[3].list = [row(0)];
    const unreferenced = JSON.stringify(f.db.data.commonEvents);
    await paste();
    assert.equal(JSON.stringify(f.db.data.commonEvents), unreferenced); assert.equal(confirmations, 1);
    confirm = true; await paste();
    assert.equal(f.db.data.commonEvents[2].name, '替换二');
});

test('whole-map copying remaps stable targets and leaves the source and numeric local targets intact', async t => {
    const f = fixture(t);
    const source = { id:1, events: [null, event(1, [row(0)]), event(2, [
        row(357, ['Ironmoon', 'camera', '', { mode: 'focus', target: 'npc_1' }]),
        row(205, [1, { list: [] }])])] };
    const copy = structuredClone(source);
    await Bridge.copyMapEvents(copy,[],f.controller);
    assert.equal(copy.events[2].pages[0].list[0].parameters[3].target, copy.events[1].ironmoonId);
    assert.equal(copy.events[2].pages[0].list[1].parameters[0], 1);
    assert.equal(source.events[1].ironmoonId, 'npc_1');
    assert.notEqual(copy.events[1].pages[0].ironmoonId, source.events[1].pages[0].ironmoonId);
    const self = event(4, [row(205, [4, { list: [] }]),
        row(357, ['Ironmoon', 'camera', '', { target: 'npc_4', mode: 'focus' }])]);
    await Bridge.copyEvent(self, 8,f.controller,1);
    assert.equal(self.pages[0].list[0].parameters[0], 8);
    assert.equal(self.pages[0].list[1].parameters[3].target, self.ironmoonId);
    const shared = structuredClone(source);
    shared.events[2].pages[0].list.push(row(117, [1]));
    const before = JSON.stringify(shared);
    await assert.rejects(() => Bridge.copyMapEvents(shared, [{ id: 1, list: [
        row(357, ['Ironmoon', 'camera', '', { target: 'npc_1', mode: 'focus' }])] }],f.controller), /公共事件/);
    assert.equal(JSON.stringify(shared), before);
});

test('clipboard context refuses foreign project numbers and foreign NPCs, but allows ordinary text', t => {
    const f = fixture(t), same = Bridge.clipboardContext(f.controller);
    assert.throws(() => Bridge.checkClipboard({ project: 'Z:/another', map: 1 }, f.controller,
        [[row(126, [1, 0, 0, 1])]]), /跨工程/);
    assert.throws(() => Bridge.checkClipboard({ ...same, map: 2 }, f.controller,
        [[row(205, [1, { list: [] }])]]), /NPC/);
    assert.throws(() => Bridge.checkClipboard(null, f.controller, [[row(121, [1, 1, 0])]]), /跨工程/);
    Bridge.checkClipboard(same, f.controller, [[row(126, [1, 0, 0, 1])]]);
    Bridge.checkClipboard(null, f.controller, [[row(101, ['', 0, 0, 2, '']), row(401, ['普通对白']), row(230, [60])]]);
    assert.throws(() => Bridge.checkClipboard(null, f.controller, [[row(401, ['\\V[1]'])]]), /跨工程/);
});

test('escaped text references do not block clipboard, actor deletion or variable capacity', t => {
    const f = fixture(t);
    const literal = String.raw`\\V[101] \\N[7] \\P[3] \\G`;
    const active = String.raw`\\\v[101] \n[7] \P[3]`;
    assert.deepEqual(Bridge.messageReferences(literal), []);
    assert.deepEqual(Bridge.messageReferences(active), [
        {kind: 'V', id: 101}, {kind: 'N', id: 7}, {kind: 'P', id: 3},
    ]);
    Bridge.checkClipboard(null, f.controller, [[row(401, [literal])]]);
    assert.throws(() => Bridge.checkClipboard(null, f.controller, [[row(401, [active])]]), /跨工程/);
    f.map.events = [null, event(1, [row(401, [literal])])];
    const picker = new Picker(f.db, f.controller);
    picker.type = 'variable';
    assert.deepEqual(picker.referencesAbove(100), []);
    assert.deepEqual(Bridge.databaseReferences(f.controller, 'actors', [7]), []);
    f.map.events[1].pages[0].list[0].parameters[0] = active;
    assert.ok(picker.referencesAbove(100).some(at => at.includes('#101')));
    assert.ok(Bridge.databaseReferences(f.controller, 'actors', [7]).length);
});
test('resource deletion protects saved and draft uses; recovery never overwrites another file', t => {
    const f = fixture(t), folder = Resource.folderDefinitions().find(folder => folder.id === 'pictures');
    const directory = path.join(f.root, 'img/pictures/chapter'); fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, 'Scene.png'); fs.writeFileSync(file, Buffer.from('source art'));
    const record = () => Resource.listRecords(fs, path, Assets, f.root, folder)[0];
    f.write('data/Map002.json', { events: [null, event(1, [row(231, [1, 'chapter/Scene', 0])])] });
    const options = () => ({ fs, path, projectRoot: f.root, folder, record: record(), controller: f.controller });
    assert.throws(() => Resource.deleteRecord(options()), /资源仍被使用/);
    f.write('data/Map002.json', { events: [null] });
    const entry = Resource.deleteRecord(options());
    assert.equal(fs.existsSync(file), false); assert.equal(fs.readFileSync(entry.backup, 'utf8'), 'source art');
    Resource.restoreDeleted({ fs, path, projectRoot: f.root, entry });
    assert.equal(fs.readFileSync(file, 'utf8'), 'source art');
    fs.writeFileSync(file, 'new art');
    assert.throws(() => Resource.restoreDeleted({ fs, path, projectRoot: f.root, entry }), /EEXIST/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'new art');
});

test('failed recovery copy keeps the original resource', t => {
    const f = fixture(t), folder = Resource.folderDefinitions().find(folder => folder.id === 'pictures');
    fs.mkdirSync(path.join(f.root, 'img/pictures'), { recursive: true });
    const file = path.join(f.root, 'img/pictures/Keep.png'); fs.writeFileSync(file, 'original');
    const record = Resource.listRecords(fs, path, Assets, f.root, folder)[0];
    const failing = new Proxy(fs, { get: (target, key) => key === 'copyFileSync' ? () => { throw new Error('disk full'); } : target[key] });
    assert.throws(() => Resource.deleteRecord({ fs: failing, path, projectRoot: f.root, folder, record, controller: f.controller }), /disk full/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
    const flushFailure = new Proxy(fs, { get: (target, key) => key === 'fsyncSync'
        ? () => { throw new Error('flush failed'); } : target[key] });
    assert.throws(() => Resource.deleteRecord({ fs: flushFailure, path, projectRoot: f.root, folder, record, controller: f.controller }), /flush failed/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
});

test('page delete, clear, new and overwrite share reversible history without dropping other drafts', async () => {
    const Editor = load('event/EventEditor.js', 'EventEditor', {
        document: { querySelector: () => null }, RRDialog: { confirm: async () => true, alert() {} }
    });
    const a = page('a', '原文'), b = page('b', '第二页');
    const editor = Object.assign(Object.create(Editor.prototype), {
        currentEvent: { pages: [a, b] }, currentPageIndex: 1, pendingModels: [null, null],
        pasteUndoStack: [], pasteRedoStack: []
    });
    await editor.deleteCurrentPage();
    a.list[0].parameters[0] = '其他页的新正文';
    assert.equal(editor.stepPagePaste(false), true);
    assert.equal(editor.currentEvent.pages[1], b);
    assert.equal(a.list[0].parameters[0], '其他页的新正文');
    assert.equal(editor.stepPagePaste(true), true);
    assert.equal(editor.stepPagePaste(false), true);
    await editor.clearCurrentPage();
    assert.equal(editor.stepPagePaste(false), true); assert.equal(editor.currentEvent.pages[1], b);
    editor.addNewPage(); assert.equal(editor.currentEvent.pages.length, 3);
    assert.equal(editor.stepPagePaste(false), true); assert.equal(editor.currentEvent.pages.length, 2);
    assert.equal(editor.stepPagePaste(true), true); assert.equal(editor.currentEvent.pages.length, 3);
});

test('presentation target choices use NPC names while retaining unavailable legacy targets', t => {
    const f = fixture(t);
    f.map.events = [null, event(1, [row(0)])];
    f.map.events[1].pages[0].image = { tileId: 1 };
    const choices = Bridge.targetChoices(f.controller, 'missing_npc');
    assert.ok(choices.some(([value, label]) => value === 'npc_1' && label.includes('角色 1')));
    assert.ok(choices.some(([value, label]) => value === 'missing_npc' && label.includes('保留')));
    assert.ok(choices.some(([value]) => value === 'player'));
    assert.ok(choices.some(([value]) => value === 'this'));
});

test('database list undo/redo follows edits, survives page navigation, and uses Ctrl+Shift+Z as redo', async t => {
    const f = fixture(t);
    const { document, window, Element } = require('./helpers/card-dom.cjs').createDocument();
    Element.prototype.insertBefore = function(child, before) {
        if (child.parentNode) child.parentNode.removeChild(child);
        const index = this.childNodes.indexOf(before);
        child.parentNode = this;
        this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child);
        return child;
    };
    Element.prototype.scrollIntoView = function() {};
    document.body.innerHTML = '<div id="database-viewer" class="active"><h2 id="database-viewer-title"></h2>'
        + '<div id="database-list-panel"><div id="database-list"></div></div><div id="database-detail"></div></div>';
    const UI = load('DatabaseEditorUI.js', 'DatabaseEditorUI', {
        document, window, setTimeout, clearTimeout, RRDialog: { alert() {}, confirm: async () => true }
    });
    const editor = Object.assign(Object.create(UI.prototype), {
        databaseManager: f.db, currentProject: f.controller.currentProject, callbacks: {}, _listGeneration: 1,
        _t: key => key, _tt: text => text, cleanupDatabaseDetail() {}, setupDatabaseControls() {},
        showDatabaseDetail() {}, takeDatabaseSnapshot() {}, _selectEntryMarkup: () => '',
        presentDatabaseViewer() {}, openingDatabaseEntry: (_type, data) => data[0],
        databaseEntryLabels: entry => ({ primary: entry.name }), paintDatabaseListName() {}, applyListIcon() {},
        _keyFollowsDetailClick: () => false,
    });
    const open = type => editor.showDatabaseViewer(type, f.db.data[type].filter(Boolean), type);
    const key = (value, shift = false) => editor._listKeyHandler({
        key: value, shiftKey: shift, ctrlKey: true, target: document.getElementById('database-list'),
        preventDefault() {}, stopPropagation() {}
    });
    open('items');
    document.querySelector('.database-add-btn').onclick();
    await Promise.resolve();
    assert.equal(f.db.data.items.length, 4);
    f.db.data.items[1].name = '改后的药';
    editor._recordDatabaseHistory();
    await Promise.resolve();
    key('z');
    assert.equal(f.db.data.items[1].name, '药');
    assert.equal(f.db.data.items.length, 4);
    key('z', true);
    assert.equal(f.db.data.items[1].name, '改后的药');
    key('z'); key('z');
    assert.equal(f.db.data.items.length, 3);
    key('y');
    assert.equal(f.db.data.items.length, 4);
    open('commonEvents'); open('items');
    key('z', true);
    assert.equal(f.db.data.items[1].name, '改后的药');
});

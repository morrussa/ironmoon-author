'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Authoring = require('../src/ironmoon/Authoring.js');
const quiet = { log() {}, debug() {}, warn() {}, error() {} };
const row = (code, ...parameters) => ({ code, parameters, indent: 0 });
const event = (id, list = [row(0)]) => Bridge.initializeEvent({ id, name: `Event ${id}`, x: id, y: 1,
    pages: [{ conditions: {}, image: {}, list }] });
function load(file, name, globals = {}) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name,
        { require: createRequire(absolute), console: quiet, IronmoonDefoldBridge: Bridge,
            IronmoonAuthoring: Authoring, ...globals });
}
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-reference-'));
    fs.mkdirSync(path.join(root, 'data'));
    const write = (name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value));
    write('ironmoon.project.json', require('./helpers/scene-game.cjs').config);
    write('data/MapInfos.json', [null, { id: 1 }, { id: 2 }]);
    write('data/Map001.json', { events: [null] });
    write('data/Map002.json', { events: [null] });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const messages = [], dialog = { alert: (message) => messages.push(message) };
    const Manager = load('EventManager.js', 'EventManager', { RRDialog: dialog });
    const Database = load('DatabaseManager.js', 'DatabaseManager');
    const db = new Database(); db.projectPath = root;
    const map = { id: 1, width: 10, height: 10, events: [null] };
    let snapshots = 0;
    const controller = { currentProject: { path: root }, databaseManager: db, tilemapManager: { currentMap: map } };
    const manager = Object.assign(Object.create(Manager.prototype), {
        currentMap: map, databaseManager: db, projectController: controller,
        saveState() { snapshots++; }, renderEvents() {}, selectEvent() {}, canPlaceEvent: () => true,
        _setEventModels() {}, _setEventPlacement() {}, _eventModels() {}, _eventPlacement() {},
    });
    controller.eventManager = manager; db.projectController = controller;
    return { root, write, db, map, manager, controller, messages, snapshots: () => snapshots };
}

test('deleting a referenced NPC leaves the map and undo history unchanged', async t => {
    const f = fixture(t), target = event(1), caller = event(2, [row(205, 1, { list: [] })]);
    f.map.events = [null, target, caller];
    assert.equal(await f.manager.deleteEvent(target), false);
    assert.equal(f.map.events[1], target);
    assert.equal(f.snapshots(), 0);
    assert.match(f.messages[0], /Event 2/);
    caller.pages[0].list = [row(0)];
    assert.equal(await f.manager.deleteEvent(target), true);
    assert.equal(f.map.events[1], null);
});

test('reachable common events and unapplied drafts protect NPC references; unrelated maps do not', async t => {
    const f = fixture(t), target = event(1), caller = event(2, [row(117, 1)]);
    f.map.events = [null, target, caller];
    f.db.data.commonEvents = [null, { id: 1, trigger: 0, list: [row(117, 2)] },
        { id: 2, trigger: 0, list: [row(203, 1, 0, 0, 0, 0)] },
        { id: 3, trigger: 0, list: [row(205, 1, { list: [] })] }];
    assert.equal(await f.manager.deleteEvent(target), false);
    caller.pages[0].list = [row(0)];
    f.manager.eventEditor = { isOpen: () => true, currentEvent: event(2, [row(111, 6, 1, 2)]) };
    assert.equal(await f.manager.deleteEvent(target), false);
    f.manager.eventEditor = null;
    assert.equal(await f.manager.deleteEvent(target), true);
});

test('missing referenced IDs stay reserved after a cut ticket is lost', t => {
    const f = fixture(t), caller = event(2, [row(205, 1, { list: [] })]);
    f.map.events = [null, null, caller];
    assert.equal(f.manager.getNextEventId(), 3);
    caller.pages[0].list = [row(0)];
    assert.equal(f.manager.getNextEventId(), 1);
});

test('same-map cut can move a referenced NPC without renumbering', async t => {
    const f = fixture(t), target = event(1), caller = event(2, [row(205, 1, { list: [] })]);
    f.map.events = [null, target, caller];
    f.manager.cutEvent(target);
    assert.equal(f.map.events[1], null);
    await f.manager.pasteEvent(5, 5);
    assert.equal(f.map.events[1].ironmoonId, target.ironmoonId);
    assert.equal(f.map.events[2].pages[0].list[0].parameters[0], 1);
});

test('copy preserves a destination NPC number even when it equals the source event number', async t => {
    const f = fixture(t), source = event(1,[row(201,0,2,1,1,2,0),row(203,1,0,3,3,0),row(0)]);
    f.map.events = [null,source,event(2)];
    f.write('data/Map002.json',{events:[null,event(1),event(2),event(3)]});
    f.manager.clipboard = source;
    f.manager.clipboardContext = Bridge.clipboardContext(f.controller);
    await f.manager.pasteEvent(5,5);
    assert.equal(f.map.events[3].pages[0].list[1].parameters[0],1);
    assert.equal(source.pages[0].list[1].parameters[0],1);
});

test('deletion sees callers on other maps and common-event returns after transfer', async t => {
    const f = fixture(t), target = event(1);
    f.map.events = [null,target];
    f.write('data/Map002.json',{events:[null,event(2,[row(117,1),row(203,1,0,3,3,0),row(0)])]});
    f.db.data.commonEvents = [null,{id:1,list:[row(201,0,1,1,1,2,0),row(0)]}];
    assert.equal(await f.manager.deleteEvent(target),false);
    assert.match(f.messages[0],/地图 #2/);
    assert.equal(f.snapshots(),0);
});

test('ambiguous copy refuses to mutate identity, commands or history', async t => {
    const f = fixture(t);
    const source = event(1,[
        row(111,0,1,0), {...row(201,0,2,1,1,2,0),indent:1},
        row(412),row(203,1,0,3,3,0),row(0)]);
    const before = JSON.stringify(source);
    await assert.rejects(()=>Bridge.copyEvent(source,3,f.controller,1),/多张地图/);
    assert.equal(JSON.stringify(source),before);
    assert.equal(f.snapshots(),0);
});

test('copy analysis uses the clipboard snapshot rather than a different live event draft', async t => {
    const f = fixture(t);
    const source = event(1,[row(201,0,2,1,1,2,0),row(203,1,0,3,3,0),row(0)]);
    f.map.events = [null,source];
    f.manager.eventEditor = {isOpen:()=>true,currentEvent:event(1,[row(203,1,0,2,2,0),row(0)])};
    const copy = structuredClone(source);
    await Bridge.copyEvent(copy,3,f.controller,1);
    assert.equal(copy.pages[0].list[0].parameters[1],2);
    assert.equal(copy.pages[0].list[1].parameters[0],1);
    assert.equal(f.manager.eventEditor.currentEvent.pages[0].list[0].parameters[0],1);
});

test('variable transfers protect possible targets and changing a draft cancels a pending deletion', async t => {
    const f = fixture(t), target = event(1);
    f.map.events = [null,target];
    f.write('data/Map002.json',{events:[null,event(2,[row(201,1,1,2,3,0,0),row(203,1,0,3,3,0),row(0)])]});
    assert.equal(await f.manager.deleteEvent(target),false);
    f.write('data/Map002.json',{events:[null,event(2)]});
    const pending = f.manager.deleteEvent(target);
    target.name = 'Edited while checking';
    assert.equal(await pending,false);
    assert.equal(f.map.events[1],target);
    assert.match(f.messages.at(-1),/发生变化/);
});

test('missing numeric targets on other maps cannot be silently reused', t => {
    const f = fixture(t);
    f.write('data/Map002.json',{events:[null,event(2,[row(201,0,1,1,1,0,0),row(203,1,0,3,3,0),row(0)])]});
    assert.equal(f.manager.getNextEventId(),2);
});

test('common-event deletion checks unopened maps and nested common calls', t => {
    const f = fixture(t);
    f.db.data.commonEvents = [null, { id: 1, list: [row(0)] }, { id: 2, list: [row(117, 1)] }];
    assert.equal(f.db.canRemoveCommonEvents([1]), false);
    assert.match(f.db.lastReferenceError, /公共事件 #2/);
    assert.equal(f.db.canRemoveCommonEvents([1, 2]), true);
    f.write('data/Map002.json', { events: [null, event(1, [row(117, 1)])] });
    assert.equal(f.db.canRemoveCommonEvents([1, 2]), false);
    assert.match(f.db.lastReferenceError, /地图 #2/);
});

test('applied live map changes replace saved references; unapplied drafts also protect their calls', t => {
    const f = fixture(t);
    f.write('data/Map001.json', { events: [null, event(1, [row(117, 1)])] });
    f.db.data.commonEvents = [null, { id: 1, list: [row(0)] }];
    assert.equal(f.db.canRemoveCommonEvents([1]), true);
    f.manager.eventEditor = { isOpen: () => true, currentEvent: event(2, [row(117, 1)]) };
    assert.equal(f.db.canRemoveCommonEvents([1]), false);
});

test('clear and capacity reduction refuse referenced common events without partial mutation', t => {
    const f = fixture(t);
    const UI = load('DatabaseEditorUI.js', 'DatabaseEditorUI', { RRDialog: { alert: text => f.messages.push(text) } });
    const ui = Object.assign(Object.create(UI.prototype), { databaseManager: f.db,
        setEditorName() {}, _markDatabaseMutation() {} });
    f.db.data.commonEvents = [null, { id: 1, name: 'First', list: [row(117, 2)] },
        { id: 2, name: 'Second', list: [row(0)] }];
    const before = JSON.stringify(f.db.data.commonEvents);
    assert.equal(ui.clearDatabaseEntry('commonEvents', 2), null);
    assert.equal(f.db.changeMaximum('commonEvents', 1, Authoring.defaults().commonEvents), false);
    assert.equal(JSON.stringify(f.db.data.commonEvents), before);
    f.db.data.commonEvents[1].list = [row(0)];
    assert.equal(f.db.changeMaximum('commonEvents', 1, Authoring.defaults().commonEvents), true);
});

test('unreadable map references fail closed', t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.root, 'data/Map002.json'), '{broken');
    assert.equal(f.db.canRemoveCommonEvents([1]), false);
    assert.match(f.db.lastReferenceError, /无法检查/);
});

test('HP, SP and recovery commands protect actor references on saved maps, drafts and common events', t => {
    const f = fixture(t);
    f.db.data.actors = [null, {id: 1, name: 'Leader'}, {id: 2, name: 'Companion'}];
    f.db.data.system = {partyMembers: [1]};
    for (const command of [row(311, 0, 2, 1, 0, 10, false), row(312, 0, 2, 0, 0, 5), row(314, 0, 2)]) {
        f.write('data/Map002.json', {events: [null, event(1, [command])]});
        assert.equal(f.db.canRemoveEntries('actors', [2]), false);
        assert.match(f.db.lastReferenceError, /地图 #2.*actors #2/s);
        const before = JSON.stringify(f.db.data.actors);
        assert.equal(f.db.changeMaximum('actors', 1, Authoring.defaults().actors), false);
        assert.equal(JSON.stringify(f.db.data.actors), before);
        f.write('data/Map002.json', {events: [null]});
        f.manager.eventEditor = {isOpen: () => true, currentEvent: event(3, [command])};
        assert.equal(f.db.canRemoveEntries('actors', [2]), false);
        f.manager.eventEditor = null;
        f.db.data.commonEvents = [null, {id: 1, list: [command]}];
        assert.equal(f.db.canRemoveEntries('actors', [2]), false);
        assert.match(f.db.lastReferenceError, /公共事件 #1/);
        f.db.data.commonEvents = [null];
        assert.equal(f.db.canRemoveEntries('actors', [2]), true);
    }
});

test('variable actor selectors protect possible bindings while whole-party recovery has no actor-number dependency', t => {
    const f = fixture(t);
    f.db.data.system = {partyMembers: [1]};
    for (const code of [311, 312, 314]) {
        f.map.events = [null, event(2, [row(code, 1, 7, 0, 0, 5, false)])];
        assert.equal(f.db.canRemoveEntries('actors', [2, 3]), false);
        assert.match(f.db.lastReferenceError, /变量选择队员/);
        f.map.events[1].pages[0].list = [row(code, 0, 0, 0, 0, 5, false)];
        assert.equal(f.db.canRemoveEntries('actors', [2, 3]), true);
    }
});

test('actor resource clipboard keeps project bindings while allowing independent whole-party constants', t => {
    const f = fixture(t), same = Bridge.clipboardContext(f.controller), foreign = {project: 'Z:/different', map: 1};
    for (const code of [311, 312, 314]) {
        for (const parameters of [[0, 2, 0, 0, 5, false], [1, 7, 0, 0, 5, false]]) {
            assert.throws(() => Bridge.checkClipboard(foreign, f.controller, [[row(code, ...parameters)]]), /跨工程/);
            Bridge.checkClipboard(same, f.controller, [[row(code, ...parameters)]]);
        }
        Bridge.checkClipboard(foreign, f.controller, [[row(code, 0, 0, 0, 0, 5, false)]]);
    }
    for (const code of [311, 312]) {
        assert.throws(() => Bridge.checkClipboard(foreign, f.controller, [[row(code, 0, 0, 0, 1, 7, false)]]), /跨工程/);
    }
});

'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Json = require('../src/utils/JsonFiles.js');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const Tilemap = vm.runInNewContext(read('TilemapManager.js') + '\nTilemapManager', { RRJson: Json, console });
const Events = vm.runInNewContext(read('EventManager.js') + '\nEventManager', { console });

test('ordinary 2D saves leave legacy sidecar bytes and unknown author fields intact without loading 3D', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-retired-data-'));
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    fs.mkdirSync(path.join(root, 'data'));
    const legacy = '{ "version":1, "mode":"3d", "eventSize":{"1":[5,6]}, "eventZ":{"1":8}, "events":{"1":{"0":{"name":"author-model"}}}, "unknown":"原话" }\n';
    const sidecar = path.join(root, 'data/Map001.r3d.json');
    fs.writeFileSync(sidecar, legacy);
    const map = { id: 1, width: 4, height: 4, data: Array(96).fill(0),
        events: [null, { id: 1, name: 'NPC', x: 1, y: 1, pages: [{ image: {}, list: [{code:0,parameters:[]}] }] }],
        authorCustom: { keep: '原样' } };
    const tilemap = Object.assign(Object.create(Tilemap.prototype), {
        fs, path, projectPath: root, currentMap: map, unreadableMapSidecars: new Set(),
        _writeFileAtomic: (_fs, file, text) => fs.writeFileSync(file, text),
        bumpVersionId() {}
    });
    assert.equal(tilemap.loadMapSidecar(map), true);
    tilemap.captureSavedMapState();
    map.events[1].name = '改过名字';
    assert.equal(tilemap.saveMap(), true);
    assert.equal(fs.readFileSync(sidecar, 'utf8'), legacy);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'data/Map001.json')));
    assert.equal(saved.events[1].name, '改过名字');
    assert.equal(saved.authorCustom.keep, '原样');
    assert.equal(saved.reactor3d, undefined);
    const manager = Object.assign(Object.create(Events.prototype), { currentMap: map });
    assert.deepEqual(Array.from(manager._eventRect(map.events[1])), [1,1,1,1]);
    assert.equal(manager.getEventAt(3,3), undefined, 'Retired model bounds cannot capture a 2D tile click');
});

test('page edits and explicit commits do not consult pending model or elevation caches', () => {
    const Editor = vm.runInNewContext(read('event/EventEditor.js') + '\nEventEditor', {});
    const original = { id: 1, name: 'Before', x: 1, y: 1, pages: [], custom: 'keep' };
    const editor = Object.assign(Object.create(Editor.prototype), {
        sourceEvent: original, currentEvent: {...original,name:'After'}, cancelBaseline: {...original},
        _readPositionFields() {}, isOpen: () => true
    });
    Object.defineProperties(editor, {
        pendingModels: {get() { throw Error('Retired model drafts accessed'); }},
        pendingZ: {get() { throw Error('Retired elevation accessed'); }}
    });
    assert.equal(editor.hasUncommittedChanges(), true);
    assert.equal(editor.applyChanges(), true);
    assert.equal(original.name, 'After');
    assert.equal(original.custom, 'keep');
    assert.equal(editor.hasUncommittedChanges(), false);
});

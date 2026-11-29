const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

test('2D map switching preserves authored unknown fields without reopening retired view integrations', async () => {
    const stored = [], context = { console, localStorage: { setItem: (...args) => stored.push(args) } };
    const Controller = vm.runInNewContext(read('ProjectController.js') + '\nProjectController', context);
    const source = { id: 2, name: '作者地图', events: [null], custom: { keep: '原句' },
        reactor3d: { version: 1, eventPreviews: { 1: 0 } } };
    const before = JSON.stringify(source);
    const controller = Object.assign(Object.create(Controller.prototype), {
        _mapLoadRequest: 0, currentProject: { path: 'author' },
        tilemapManager: { currentMap: { id: 1 }, async loadMap() { this.currentMap = source; return true; } },
        confirmUnsavedChanges: async () => true, getLastMapStorageKey: () => 'last',
        highlightCurrentMap: id => assert.equal(id, 2), onMapLoaded() {},
        refreshMap3DView() { throw new Error('Retired view must not run'); },
    });
    assert.equal(await controller.loadMap(2), true);
    assert.deepEqual(stored, [['last', '2']]);
    assert.equal(JSON.stringify(source), before);
    const Tilemap = vm.runInNewContext(read('TilemapManager.js') + '\nTilemapManager', { console });
    const tilemap = Object.assign(Object.create(Tilemap.prototype), { currentMap: source });
    const persisted = tilemap.getPersistedMapData();
    assert.equal(persisted.custom.keep, '原句');
    assert.equal(tilemap.sidecarState(), JSON.stringify(source.reactor3d));
    assert.equal(JSON.stringify(source), before);
});

test('a cancelled or superseded map switch cannot claim the active map', async () => {
    const Controller = vm.runInNewContext(read('ProjectController.js') + '\nProjectController',
        { console, localStorage: { setItem() { throw new Error('Stale load wrote selection'); } } });
    let finish;
    const controller = Object.assign(Object.create(Controller.prototype), {
        _mapLoadRequest: 0,
        tilemapManager: { currentMap: { id: 1 }, loadMap: () => new Promise(resolve => { finish = resolve; }) },
        confirmUnsavedChanges: async () => false,
    });
    assert.equal(await controller.loadMap(2), false);
    assert.equal(finish, undefined);
    controller.confirmUnsavedChanges = async () => true;
    const pending = controller.loadMap(2);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await controller.loadMap(1), true);
    finish(true);
    assert.equal(await pending, false);
});

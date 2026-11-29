const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const quiet = { debug() {}, log() {}, warn() {}, error() {} };
const EventManager = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/EventManager.js'), 'utf8')
    + '\nEventManager', { console: quiet });
const TilemapManager = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/TilemapManager.js'), 'utf8')
    + '\nTilemapManager', { console: quiet });

function fixture(sidecar) {
    const event = { id: 1, pages: [{}, {}] };
    const map = { id: 1, width: 4, height: 4, data: [], events: [null, event] };
    if (sidecar) map.reactor3d = sidecar;
    const manager = Object.assign(Object.create(EventManager.prototype), {
        currentMap: map, renderEventPreviews() {}, renderEvents() {}, notifyUndoStateChange() {},
        undoStack: [], redoStack: [], maxUndoSteps: 50
    });
    const writes = [];
    const tilemap = Object.assign(Object.create(TilemapManager.prototype), {
        currentMap: map, savedMapState: null, fs: { existsSync: () => false }, path, projectPath: '/qa',
        unreadableMapSidecars: new Set(), _writeFileAtomic: (...args) => writes.push(args)
    });
    tilemap.captureSavedMapState();
    return { event, map, manager, tilemap, writes };
}

test('previewing and clearing an event never dirties or creates an author sidecar', () => {
    const f = fixture(), before = JSON.stringify(f.map);
    assert.equal(f.manager.setEventPreview(f.event, 1), true);
    assert.equal(EventManager.chosenPreviewPage(f.map, f.event), 1);
    assert.equal(JSON.stringify(f.map), before);
    assert.equal(f.tilemap.isMapDirty(), false);
    assert.equal(f.tilemap.saveMapSidecar(), true);
    assert.equal(f.writes.length, 0);
    f.manager.setEventPreview(f.event, null);
    assert.equal(EventManager.chosenPreviewPage(f.map, f.event), null);
    assert.equal(f.manager.setEventPreview(f.event, 9), false);
});

test('legacy preview preferences can be overridden without rewriting retired source data', () => {
    const f = fixture({ version: 1, eventPreviews: { 1: 0 }, untouched: 'author field' });
    const before = JSON.stringify(f.map.reactor3d);
    assert.equal(EventManager.chosenPreviewPage(f.map, f.event), 0);
    f.manager.setEventPreview(f.event, 1);
    assert.equal(EventManager.chosenPreviewPage(f.map, f.event), 1);
    assert.equal(JSON.stringify(f.map.reactor3d), before);
    assert.equal(f.tilemap.isMapDirty(), false);
});

test('event removal and undo keep view choices outside author data', () => {
    const f = fixture();
    f.manager.setEventPreview(f.event, 1);
    f.manager.deleteEvent(f.event);
    f.manager.undo();
    assert.equal(EventManager.chosenPreviewPage(f.map, f.map.events[1]), 1);
    assert.equal(f.map.reactor3d, undefined);
    assert.equal(f.tilemap.isMapDirty(), false);
});

test('position preview snapshots unsaved tiles, dimensions and events without reading or saving them', async () => {
    const f = fixture(), marks = [], tiles = [];
    f.map.width = 2; f.map.height = 1; f.map.tilesetId = 1;
    f.map.data = [7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    Object.assign(f.event, { x: 1, y: 0, name: 'Moved' });
    const before = JSON.stringify(f.map);
    Object.assign(f.tilemap, {
        TILE_SIZE: 32, databaseManager: { getTileset: () => ({ flags: [] }) },
        getZoomReference:()=>2,
        _authorPath() { throw Error('must not read saved map'); },
        async loadTilesetImagesForPreview() { f.event.x = 0; return []; },
        drawTileToCanvas(_ctx, tile, x, y) { tiles.push([tile, x, y]); }
    });
    const canvas = { getContext: () => ({ fillRect() {}, strokeRect() {}, strokeText() {},
        fillText: (...args) => marks.push(args) }) };
    assert.equal(await f.tilemap.renderMapToCanvas(1, canvas), true);
    assert.deepEqual([canvas.width, canvas.height], [64, 32]);
    assert.equal(canvas.mapZoomReference,2,'picker metadata uses the same game scale without resizing source pixels');
    assert.deepEqual(tiles, [[7, 0, 0]]);
    assert.deepEqual(marks, [['Moved', 48, 28]], 'async image load must not mix two map versions');
    f.event.x = 1;
    assert.equal(JSON.stringify(f.map), before);
    assert.equal(f.writes.length, 0);

    let readPath;
    f.tilemap._authorPath = file => file;
    f.tilemap.fs.existsSync = () => true;
    f.tilemap._readAuthorFile = file => { readPath = file; return { width: 1, height: 1, data: [], tilesetId: 1 }; };
    assert.equal(await f.tilemap.renderMapToCanvas(2, canvas), true);
    assert.equal(path.basename(readPath), 'Map002.json');
    assert.equal(canvas.width, 32);
});

test('toolbar zoom preserves the viewport centre and never changes author data', () => {
    const Manager = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/TilemapManager.js'), 'utf8') + '\nTilemapManager',
        {console:quiet, document:{getElementById:() => ({getBoundingClientRect:() => ({width:800,height:600})})},
            setTimeout:() => 1, clearTimeout() {}});
    const map = {id:1, width:20, height:13, data:[1,2]}, before = JSON.stringify(map);
    const manager = Object.assign(Object.create(Manager.prototype), {
        currentMap:map, container:{x:-100,y:-50,scale:{x:1}},
        pauseLazyLoading() {}, updateScrollbars() {}, applyViewportCrop() {},
        setViewportTransform(x,y,scale) { this.container.x=x;this.container.y=y;this.container.scale.x=scale; }
    });
    manager.setMapZoom(2);
    assert.equal((400-manager.container.x)/2, 500);
    assert.equal((300-manager.container.y)/2, 350);
    manager.setMapZoom(1);
    assert.deepEqual([manager.container.x,manager.container.y,manager.container.scale.x],[-100,-50,1]);
    assert.equal(JSON.stringify(map), before);
});

const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/TilemapManager.js'), 'utf8');

function fixture({ width = 12, height = 10, tileSize = 32, dpr = 1, observe = false } = {}) {
    const size = { width: 860, height: 400 }, handlers = {}, frames = new Map();
    let frameId = 0;
    const panel = {
        getBoundingClientRect: () => ({ ...size, left: 420, top: 350 }),
        querySelectorAll: () => [],
        addEventListener(type, fn) { handlers[type] = fn; },
        removeEventListener(type, fn) { if (handlers[type] === fn) delete handlers[type]; },
    };
    const context = { console, setTimeout: () => 0, clearTimeout() {},
        requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId; },
        cancelAnimationFrame: id => frames.delete(id),
        document: { getElementById: id => id === 'canvas-container' ? panel : null,
            addEventListener() {}, removeEventListener() {} },
        window: { devicePixelRatio: dpr,
            addEventListener(type, fn) { handlers[type] = fn; },
            removeEventListener(type, fn) { if (handlers[type] === fn) delete handlers[type]; } } };
    const observers = [];
    if (observe) context.ResizeObserver = class {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe() {}
        disconnect() { this.disconnected = true; }
    };
    const Manager = vm.runInNewContext(source + '\nTilemapManager', context);
    const container = () => ({ x: 0, y: 0, on() {}, scale: {
        x: 1, y: 1, set(x, y = x) { this.x = x; this.y = y; },
    } });
    const manager = Object.assign(Object.create(Manager.prototype), {
        currentMap: { id: 1, width, height }, container: container(),
        TILE_SIZE: tileSize, TILE_WIDTH: tileSize, TILE_HEIGHT: tileSize,
        initCustomScrollbars() {}, usesVirtualViewport: () => false,
        pauseLazyLoading() {}, resumeLazyLoading() {},
    });
    manager.app = { screen: { width: size.width, height: size.height }, canvas: { style: {} },
        renderer: { resize(w, h) { manager.app.screen = { width: w, height: h }; } } };
    manager.setupPanning();
    const flush = () => {
        for (let i = 0; frames.size && i < 10; i++) {
            const batch = [...frames.values()]; frames.clear();
            for (const fn of batch) fn();
        }
        assert.equal(frames.size, 0, 'viewport work must settle');
    };
    return { manager, size, panel, handlers, context, container, flush, observers, frames,
        resize(w, h) { Object.assign(size, { width: w, height: h }); handlers.resize(); flush(); },
        wheel(deltaY, x = 200, y = 150) {
            handlers.wheel({ deltaY, clientX: 420 + x, clientY: 350 + y, preventDefault() {} }); flush();
        } };
}

test('maximizing and restoring changes visible area without changing the chosen zoom', () => {
    for (const scale of [0.25, 0.5, 1, 2]) {
        const f = fixture();
        f.manager.container.scale.set(scale);
        f.resize(2140, 1040);
        assert.equal(f.manager.container.scale.x, scale);
        f.resize(860, 400);
        assert.equal(f.manager.container.scale.x, scale);
        assert.ok(f.manager.app.screen.width <= 860 && f.manager.app.screen.height <= 400);
    }
});

test('expanding a panel updates the canvas and coverage even without a window resize', () => {
    const f = fixture({ width: 100, height: 100, observe: true }), m = f.manager;
    m.container.scale.set(0.5);
    m.applyViewportCrop();
    let coverage = 0;
    m.ensureVirtualViewportCoverage = () => { coverage++; };
    Object.assign(f.size, { width: 860, height: 220 });
    f.observers[0].callback();
    f.observers[0].callback();
    f.flush();
    assert.equal(m.app.screen.height, 220);
    assert.equal(m.container.scale.x, 0.5);
    assert.equal(coverage, 1, 'layout notifications coalesce into one viewport refresh');
    Object.assign(f.size, { width: 900, height: 700 });
    f.observers[0].callback(); f.flush();
    assert.deepEqual(m.app.screen, { width: 900, height: 700 });
    Object.assign(f.size, { width: 0, height: 0 });
    f.observers[0].callback(); f.flush();
    assert.deepEqual(m.app.screen, { width: 900, height: 700 }, 'a hidden panel must not collapse the renderer');
});

test('cursor anchoring does not show scrollbars when the entire map is already visible', () => {
    const f = fixture(), m = f.manager;
    m.scrollbars = Object.fromEntries(['hScrollbar', 'vScrollbar', 'hThumb', 'vThumb', 'corner']
        .map(name => [name, { style: {} }]));
    f.wheel(120);
    assert.ok(m.container.x > 0 && m.container.y > 0, 'the cursor anchor is preserved');
    assert.equal(m.scrollbars.hScrollbar.style.display, 'none');
    assert.equal(m.scrollbars.vScrollbar.style.display, 'none');
    m.setViewportTransform(0, 0, 2);
    m.updateScrollbars();
    assert.equal(m.scrollbars.hScrollbar.style.display, 'none');
    assert.equal(m.scrollbars.vScrollbar.style.display, 'block', 'only the overflowing dimension scrolls');
});

test('closing a project releases its viewport listeners and queued wheel work', () => {
    const f = fixture({ observe: true }), m = f.manager;
    Object.assign(m, { textureCache: {}, a1AnimationCache: {}, _virtualChunkLayers: new Map(), layers: {} });
    m.container.destroy = () => {};
    m.app.stage = { removeChild() {} };
    m.viewportSize();
    f.handlers.wheel({ deltaY: -120, clientX: 600, clientY: 500, preventDefault() {} });
    f.handlers.resize();
    assert.ok(f.frames.size);
    m.destroy();
    f.flush();
    assert.equal(f.handlers.wheel, undefined);
    assert.equal(f.handlers.resize, undefined);
    assert.equal(f.observers[0].disconnected, true);
    assert.doesNotThrow(() => m.destroy(), 'cleanup is safe after the listeners have already gone');
});

test('wheel zoom uses reversible fixed steps down to 12.5%, independent of the panel and DPI', () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
        const f = fixture({ dpr });
        f.resize(2140, 1040);
        for (const expected of [0.75, 0.5, 0.25, 0.125, 0.125]) {
            f.wheel(120);
            assert.equal(f.manager.container.scale.x, expected);
        }
        for (const expected of [0.25, 0.5, 0.75, 1]) {
            f.wheel(-120);
            assert.equal(f.manager.container.scale.x, expected);
        }
        f.wheel(0);
        assert.equal(f.manager.container.scale.x, 1, 'a horizontal/zero wheel event must not zoom');
    }
});

test('a small map opens at source pixel scale even in a large window', async () => {
    const f = fixture(), m = f.manager;
    Object.assign(f.size, { width: 2140, height: 1040 });
    Object.assign(m, {
        _mapLoadGeneration: 1, textureCache: {}, a1AnimationCache: {},
        databaseManager: { getTileset: () => ({ id: 1 }) }, loadTilesetImages: async () => ({}),
        createTilemapContainer() { this.container = f.container(); },
        renderMap() {}, captureSavedMapState() {},
    });
    await m.commitLoadedMap({ id: 2, width: 12, height: 10, tilesetId: 1 }, 1);
    assert.equal(m.container.scale.x, 1);
    assert.deepEqual(m.app.screen, { width: 384, height: 320 });
});

test('wheel zoom keeps the pointed map pixel stationary below 100%', () => {
    const f = fixture(), m = f.manager;
    for (const expected of [0.75, 0.5, 0.25]) {
        const before = [(200 - m.container.x) / m.container.scale.x,
            (150 - m.container.y) / m.container.scale.y];
        f.wheel(120);
        assert.equal(m.container.scale.x, expected);
        assert.deepEqual([(200 - m.container.x) / expected, (150 - m.container.y) / expected], before);
    }
});

test('connected-game zoom labels, reset and steps use the game size without rescaling source data',()=>{
    const f=fixture({dpr:2}),m=f.manager,before=JSON.stringify(m.currentMap);
    m.getZoomReference=()=>2;
    assert.equal(m.zoomPercent(1),50);
    assert.equal(m.zoomPercent(2),100);
    assert.equal(m.minimumZoomScale(),0.25);
    assert.equal(m.maximumZoomScale(),10);
    for(const [direction,scale,percent] of [[-1,0.5,25],[-1,0.25,12.5],[1,0.5,25],[1,1,50],[1,1.5,75],[1,2,100]]){
        const x=(200-m.container.x)/m.container.scale.x,y=(150-m.container.y)/m.container.scale.y;
        f.wheel(direction<0?120:-120);
        assert.equal(m.container.scale.x,scale);assert.equal(m.zoomPercent(),percent);
        assert.equal((200-m.container.x)/scale,x);assert.equal((150-m.container.y)/scale,y);
    }
    m.setMapZoom(m.referenceZoomScale());assert.equal(m.container.scale.x,2);
    m.setMapZoom(50);assert.equal(m.container.scale.x,10);assert.equal(m.zoomPercent(),500);
    assert.equal(m.nextZoomScale(10,1),10);
    f.resize(1200,800);assert.equal(m.zoomPercent(),500);
    assert.equal(JSON.stringify(m.currentMap),before);
});

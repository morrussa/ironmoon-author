const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const source = name => fs.readFileSync(path.join(__dirname, '../src/utils', name), 'utf8');
const classes = () => {
    const values = new Set();
    return { add: name => values.add(name), remove: name => values.delete(name), contains: name => values.has(name) };
};
async function nativeWindow() {
    const timers = [], top = [], part = { textContent: 'Database', querySelector: () => part, setAttribute() {}, removeAttribute() {} };
    const panel = { style: { cssText: '' }, querySelector: () => part };
    const overlay = { style: { display: 'flex' }, classList: classes(), querySelector: () => panel };
    const doc = { readyState: 'complete', activeElement: {}, focused: false,
        hasFocus() { return this.focused; }, documentElement: { style: {}, classList: classes() },
        body: { style: {}, appendChild() {} }, createElement: () => ({ addEventListener() {}, dataset: {} }) };
    const main = Object.assign(new EventEmitter(), { x: 0, y: 0, width: 1280, height: 720 });
    const win = Object.assign(new EventEmitter(), {
        window: { document: doc }, width: 1000, height: 650, x: 0, y: 0,
        setMinimumSize() {}, moveTo() {}, resizeTo() {}, show() {}, hide() {}, minimize() {}, restore() {},
        close() {}, focus() {}, setAlwaysOnTop: value => top.push(value),
    });
    main.on('focus', () => { doc.focused = false; });
    win.on('focus', () => { doc.focused = true; });
    win.on('blur', () => { doc.focused = false; });
    const store = new Map();
    const world = {
        document: { getElementById: () => overlay, addEventListener() {}, activeElement: { id: 'map' } },
        localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
        nw: { Window: { get: () => main, open: (url, options, callback) => callback(win) },
            Screen: { Init() {}, screens: [{ work_area: { x: 0, y: 0, width: 1920, height: 1080 } }] } },
        RRPopoutBridge: { dressLike: () => Promise.resolve(), attach() {}, setAsleep() {} },
        setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {}, addEventListener() {},
    };
    world.window = world;
    vm.runInNewContext(source('DetachedWindow.js'), world);
    const api = world.RRDetachedWindow.create({
        overlayId: 'database', panelSelector: '.panel', titleSelector: '.title', page: 'database-panel.html',
        minWidth: 700, minHeight: 500, storageKey: 'web', popoutKey: 'native', poppedClass: 'popped',
        gripClass: 'grip', isOpen: node => node.style.display !== 'none',
    });
    api.open(overlay); await new Promise(resolve => setImmediate(resolve));
    for (const fn of timers.splice(0)) fn();
    assert.equal(api.isShown(), true, 'the native fixture completed stylesheet and geometry setup');
    return { api, main, win, doc, top, overlay };
}
test('native activation rather than a stale click owns keys; minimize and hide release them', async () => {
    const f = await nativeWindow();
    assert.equal(f.api.ownsKeys(), false);
    f.win.emit('focus');
    assert.equal(f.api.ownsKeys(), true, 'native activation needs no DOM click');
    f.main.emit('focus');
    assert.equal(f.api.ownsKeys(), false, 'main-window title-bar activation hands keys back');
    f.win.emit('focus'); f.win.emit('blur');
    assert.equal(f.api.ownsKeys(), false);
    f.win.emit('focus'); f.api.minimize();
    assert.equal(f.api.ownsKeys(), false, 'release is immediate even without a native blur event');
    f.api.open(f.overlay); f.win.emit('focus');
    assert.equal(f.api.ownsKeys(), true);
    f.api.hidePopout();
    assert.equal(f.api.ownsKeys(), false);
});
test('native focus changes never make ordinary tools desktop-topmost; an explicit pin still works', async () => {
    const f = await nativeWindow();
    f.main.emit('focus'); f.win.emit('focus'); f.win.emit('blur');
    assert.deepEqual(f.top, [false]);
    f.api.setPinned(true);
    assert.equal(f.top.at(-1), true);
    f.main.emit('focus');
    assert.equal(f.top.at(-1), true);
    f.api.setPinned(false);
    assert.equal(f.top.at(-1), false);
});
test('a native tool with a stale focus notification cannot own keys after its document loses focus', async () => {
    const f = await nativeWindow();
    f.win.emit('focus'); f.doc.focused = false;
    assert.equal(f.api.ownsKeys(), false);
});

function bridgeWindow() {
    const target = () => ({ addEventListener() {}, removeEventListener() {} });
    class Document {
        get activeElement() { return this._active; }
        getElementById() { return null; }
        querySelector() { return null; }
        querySelectorAll() { return []; }
    }
    const main = Object.assign(new Document(), target(), {
        _active: { id: 'map' }, body: { children: [], appendChild(node) { this.children.push(node); }, append() {} },
    });
    const child = { ...target(), focused: false, hasFocus() { return this.focused; },
        activeElement: { id: 'reference-field' }, body: { children: [], appendChild(node) { this.children.push(node); }, append() {} },
        getElementById() {}, querySelector() {}, querySelectorAll() { return []; } };
    const world = { ...target(), document: main }; world.window = world;
    vm.runInNewContext(source('PopoutBridge.js'), { window: world, document: main, Document, console });
    const view = { ...target(), document: child };
    world.RRPopoutBridge.attach(view);
    return { bridge: world.RRPopoutBridge, main, child, view };
}
test('an asynchronous dialog destination does not impersonate the actual input focus', async () => {
    const f = bridgeWindow();
    await f.bridge.inPopout(async () => {
        assert.equal(f.main.activeElement.id, 'map');
        f.main.body.appendChild({ dialog: 'explicit destination' });
        assert.equal(f.child.body.children.length, 1);
        f.child.focused = true;
        assert.equal(f.main.activeElement.id, 'reference-field');
        f.bridge.setAsleep(f.view, true);
        assert.equal(f.main.activeElement.id, 'map');
        f.main.body.appendChild({ dialog: 'main' });
        assert.equal(f.main.body.children.length, 1);
    }, f.view);
});

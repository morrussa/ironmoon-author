const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const Page = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/EventPageEditor.js'), 'utf8')
    + '\nEventPageEditor', { window: {}, rrEscapeHtml: value => String(value) });
const Authoring = require('../src/ironmoon/Authoring.js');
const Routes = require('../src/event/commands/SetMovementRouteEditor.js');
const os = require('node:os');

test('normal pages offer frame settings without unsupported mirror, flip or rotation controls', () => {
    const editor = Object.create(Page.prototype);
    const page = { image: { characterName: '$Actor', direction: 2, pattern: 1 } };
    const html = editor.imageTurnRow(page, 0, 'Down');
    assert.match(html, /image-dir-select/);
    assert.match(html, /image-pattern-select/);
    assert.doesNotMatch(html, /image-turn-mirror|image-turn-flip|image-turn-angle|image-clear-transform/);
});

test('legacy transforms are preserved and diagnosed until explicitly cleared in the draft', () => {
    const editor = Object.create(Page.prototype);
    const page = { image: {}, rrImage: { mirror: true, angle: 90, custom: 'keep' } };
    const before = JSON.stringify(page);
    assert.match(editor.imageTurnRow(page, 0, 'Down'), /unsupported image transform/);
    assert.equal(JSON.stringify(page), before);
    Page.clearImageTurn(page);
    assert.equal(page.rrImage, undefined);
    assert.equal(editor.imageTurnRow(page, 0, 'Down'), '');
});

test('route buttons exclude retired 3D/script operations and player-only target conflicts', () => {
    const editor = new Routes(null, null);
    const buttons = () => Object.values(editor._buttonDefs()).flat();
    assert.ok(buttons().every(button => !button.reactor && button.code < 45));
    assert.ok(!buttons().some(button => [30,31,32,33,34,39,40,41,43,44,45].includes(button.code)));
    assert.ok(!buttons().some(button => Authoring.capabilities().npc_route_commands.includes(button.code)));
    editor.characterId = 1;
    assert.ok(buttons().some(button => button.code === 42));
    for (let code = 20; code <= 26; code++) assert.ok(buttons().some(button => button.code === code));
});

test('changing unrelated event text never writes retired size or model data', () => {
    const Editor = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/EventEditor.js'), 'utf8')
        + '\nEventEditor', {});
    const source = { id: 1, name: 'Old', pages: [] }, current = { ...source, name: 'New' };
    const editor = Object.assign(Object.create(Editor.prototype), { sourceEvent: source, currentEvent: current,
        cancelBaseline: { ...source }, _readPositionFields() {}, _eventZ: () => 0, _sizeState: () => '',
        pendingSizeBaseline: '', pendingZ: 0, pendingModels: [], pendingModelsBaseline: [],
        _writePendingModels() { throw Error('Retired sidecar writer must not run'); } });
    assert.equal(editor._commitChanges(), true);
    assert.equal(source.name, 'New');
});

test('event position UI has only X and Y and no editable footprint', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/event/EventEditor.js'), 'utf8');
    const header = source.slice(source.indexOf('    createHeader(event) {'), source.indexOf('    createPageStrip(event) {'));
    assert.match(header, /id="event-position-x"/);
    assert.match(header, /id="event-position-y"/);
    assert.doesNotMatch(header, /id="event-position-z"|id="event-size-/);
});

test('ordinary map saves preserve unknown sidecar bytes instead of flattening or migrating them', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reactor-sidecar-preserve-'));
    fs.mkdirSync(path.join(root, 'data'));
    const file = path.join(root, 'data/Map001.r3d.json');
    const original = '{ "version": 1, "unknownAuthorData": {"keep": "原始数据"} }\r\n';
    fs.writeFileSync(file, original);
    fs.writeFileSync(path.join(root, 'data/System.json'), '{}');
    const Tilemap = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/TilemapManager.js'), 'utf8')
        + '\nTilemapManager', { require, console, RRJson: JSON });
    const map = { id: 1, width: 2, height: 2, data: Array(24).fill(0), events: [null],
        reactor3d: JSON.parse(original) };
    const tilemap = Object.assign(Object.create(Tilemap.prototype), {
        fs, path, projectPath: root, currentMap: map, unreadableMapSidecars: new Set(),
        _writeFileAtomic: (fs, file, value) => fs.writeFileSync(file, value)
    });
    tilemap.captureSavedMapState();
    map.data[0] = 1;
    assert.equal(tilemap.saveMap(), true);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
});

'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createRequire } = require('node:module');
const Authoring = require('../src/ironmoon/Authoring.js');
const quiet = { debug() {}, log() {}, warn() {}, error() {} };
function load(file, name, extra = {}) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name,
        { require: createRequire(absolute), console: quiet, IronmoonAuthoring: Authoring,
            window: {}, RRDialog: { alert() {} }, ...extra });
}
test('common call forms cannot create retired JavaScript calls or replace their source', () => {
    const alerts = [];
    const Editor = load('event/commands/CommonEventEditor.js', 'CommonEventEditor',
        { RRDialog: { alert: text => alerts.push(text) } });
    const editor = new Editor({ data: { commonEvents: [null, { id: 1, name: 'Call' }] } }, {});
    let written = 0;
    editor.callback = () => written++;
    editor.close = () => {};
    editor.save();
    assert.equal(written, 1);
    for (const config of [{targetType: 'mapEventPage', designation: 'direct'},
        {targetType: 'commonEvent', designation: 'variable'}]) {
        Object.assign(editor, config);
        assert.throws(() => editor.buildCommand(), /JavaScript/);
        editor.save();
        assert.equal(written, 1);
    }
    assert.equal(alerts.length, 2);
});
test('a missing common event cannot be inserted or silently replaced', () => {
    const Editor = load('event/commands/CommonEventEditor.js', 'CommonEventEditor');
    const db = { data: { commonEvents: [null] } }, editor = new Editor(db, {});
    let saved = false, closed = false;
    editor.callback = () => { saved = true; };
    editor.close = () => { closed = true; };
    editor.save();
    assert.equal(saved, false); assert.equal(closed, false);
    assert.equal(editor.commonEventId, 1);
    db.data.commonEvents[2] = { id: 2, name: 'Other' };
    assert.equal(editor.buildCommand(), null);
    editor.commonEventId = 2;
    editor.save(); assert.equal(saved, true);
});
test('quick doors and treasure play sounds with a supported event command before their route', () => {
    const Manager = load('EventManager.js', 'EventManager');
    const manager = Object.assign(Object.create(Manager.prototype), { currentMap: { events: [null] } });
    const se = { name: 'Door', volume: 90, pitch: 100, pan: 0 };
    for (const kind of ['door', 'treasure']) {
        const made = manager.buildQuickEvent(kind, 1, 1, { se, rewardKind: 'gold' });
        const list = made.pages[0].list;
        assert.equal(list[0].code, 250);
        assert.equal(list[0].parameters[0].name, 'Door');
        assert.equal(list[1].code, 205);
        assert.ok(list[1].parameters[1].list.every(command => Authoring.capabilities().route_commands.includes(command.code)));
        assert.equal(manager.buildQuickEvent(kind, 1, 1, {rewardKind:'gold'}).pages[0].list[0].code, 205);
    }
});
test('standard pictures keep native commands; legacy extensions cannot generate scripts or silently vanish', () => {
    for (const [file, name, code, properties] of [
        ['ShowPictureEditor', 'ShowPictureEditor', 231, { initialAngleEnabled: true }],
        ['MovePictureEditor', 'MovePictureEditor', 232, { durationSource: 'variable' }],
        ['ErasePictureEditor', 'ErasePictureEditor', 235, { eraseMode: 'all' }],
    ]) {
        const alerts = [];
        const Editor = load(`event/commands/${file}.js`, name, { RRDialog: { alert: text => alerts.push(text) } });
        const instance = new Editor({}, {});
        assert.equal(instance.buildCommand().code, code);
        Object.assign(instance, properties);
        let callback = false, closed = false;
        instance.callback = () => { callback = true; };
        instance.close = () => { closed = true; };
        instance.save();
        assert.equal(callback, false);
        assert.equal(closed, false);
        assert.equal(alerts.length, 1);
        for (const [key, value] of Object.entries(properties)) assert.equal(instance[key], value);
    }
});
test('picture choices offer supported values, preserve labelled legacy values and keep both origins', () => {
    const options = [{ value: 0, text: 'Normal' }, { value: 1, text: 'Additive' }, { value: 2, text: 'Multiply' }];
    assert.deepEqual(Authoring.pictureOptions('blendMode', options, 0).map(x => x.value), [0]);
    assert.deepEqual(Authoring.pictureOptions('blendMode', options, 2).map(x => x.value), [0, 2]);
    assert.match(Authoring.pictureOptions('blendMode', options, 2)[1].text, /旧值/);
    const origins = [{ value: 0, text: 'Top left' }, { value: 1, text: 'Center' }];
    assert.deepEqual(Authoring.pictureOptions('origin', origins, 0), origins);
});

test('picture quick positioning uses the Defold canvas and preserves legacy System settings', () => {
    const Picture = load('event/commands/ShowPictureEditor.js', 'ShowPictureEditor');
    const system = {advanced: {screenWidth: 816, screenHeight: 624}};
    const before = JSON.stringify(system);
    for (const controller of [{}, {ironmoonProfile: {capabilities: {version: 1}}},
        {ironmoonProfile: {capabilities: {screen_width: 1280, screen_height: 832}}}]) {
        const editor = new Picture({getSystem: () => system}, controller);
        const centre = editor.pointerToQuickCoordinates(320, 208, {left: 0, top: 0, width: 640, height: 416});
        assert.equal(centre.x, 640);
        assert.equal(centre.y, 416);
        Object.assign(editor, {origin: 1, x: centre.x, y: centre.y, pictureName: 'Test'});
        assert.deepEqual(Array.from(editor.buildCommand().parameters.slice(4, 6)), [640, 416]);
    }
    assert.equal(JSON.stringify(system), before);
    const editor = new Picture({}, {ironmoonProfile: {capabilities: {screen_width: 1600, screen_height: 900}}});
    assert.equal(editor.getGameResolution().width, 1600, 'Consume the active game profile');
});
test('unsupported choice layout cannot overwrite the original command', () => {
    const Choices = load('event/commands/ShowChoicesCommandEditor.js', 'ShowChoicesCommandEditor');
    const editor = new Choices({}, {});
    editor.choices = ['Yes', 'No'];
    assert.equal(editor.buildCommands()[0].code, 102);
    editor.positionType = 0;
    assert.equal(editor.buildCommands(), null);
    assert.equal(editor.positionType, 0);
    editor.positionType = 2; editor.background = 1;
    assert.equal(editor.buildCommands(), null);
});
test('removing a targeted choice refuses confirmation without changing cancel, default or branch indexes', async () => {
    const Choices = load('event/commands/ShowChoicesCommandEditor.js', 'ShowChoicesCommandEditor');
    const editor = new Choices({}, {});
    editor.choices = ['询问', '离开'];
    editor.cancelType = 1; editor.defaultType = 1;
    let saved = null, closed = false;
    editor.callback = commands => { saved = commands; };
    editor.close = () => { closed = true; };
    editor.choices[1] = '';
    await editor.save();
    assert.equal(saved, null); assert.equal(closed, false);
    assert.equal(editor.cancelType, 1); assert.equal(editor.defaultType, 1);
    editor.choices[1] = '暂时离开';
    await editor.save();
    assert.deepEqual(Array.from(saved[0].parameters.slice(1, 3)), [1, 1]);
    assert.equal(saved.find(row => row.code === 402 && row.parameters[0] === 1).parameters[1], '暂时离开');
    editor.cancelType = 5; assert.equal(editor.buildCommands(), null);
    editor.cancelType = -2; editor.defaultType = -1;
    assert.ok(editor.buildCommands().some(row => row.code === 403));
});
test('old face settings need explicit removal and cancelling leaves the source intact', () => {
    const Message = load('event/commands/MessageCommandEditor.js', 'MessageCommandEditor');
    const editor = Object.assign(Object.create(Message.prototype), {
        boxes: [{ header: { faceName: 'OldFace', faceIndex: 0, speakerName: 'Author' }, lines: ['Original line'] }],
        commitTextarea() {},
    });
    const before = JSON.stringify(editor.boxes);
    assert.equal(editor.buildCommands(), null);
    assert.equal(JSON.stringify(editor.boxes), before);
    editor.boxes[0].header.faceName = '';
    assert.equal(editor.buildCommands()[1].parameters[0], 'Original line');
});
test('message menus offer only native text substitutions and never fabricate an automatic face preview', () => {
    const Message = load('event/commands/MessageCommandEditor.js', 'MessageCommandEditor');
    const editor = Object.create(Message.prototype);
    const filter = editor._menuOptions().filterCodes;
    for (const code of ['\\V[n]', '\\N[n]', '\\P[n]', '\\G', '\\\\']) assert.equal(filter({ code }), true);
    for (const code of ['\\C[n]', '\\I[n]', '\\.', '\\|', '\\!']) assert.equal(filter({ code }), false);
    assert.equal(editor._menuOptions('namebox').filterCodes({ code: '\\V[n]' }), false);
    assert.equal(editor._previewFace({ faceName: '', faceMode: 'auto' }), null);
});
test('retired quick battle and vehicle starting positions have no context-menu entries', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/EventManager.js'), 'utf8');
    const menu = source.slice(source.indexOf('const menuItems = ['), source.indexOf('menuItems.forEach'));
    for (const key of ['quickEvent.battleStart', 'battleSetup.title', 'eventCtx.boat', 'eventCtx.ship', 'eventCtx.airship'])
        assert.ok(!menu.includes(key), key);
});
test('supported extra tileset sheets are reachable in the painting palette', () => {
    const Palette = load('TilesetPaletteViewer.js', 'TilesetPaletteViewer');
    const viewer = Object.assign(Object.create(Palette.prototype), { setupEventListeners() {} });
    const container = {};
    viewer.initializeUI(container);
    assert.match(container.innerHTML, /data-layer="F"/);
    assert.match(container.innerHTML, /data-layer="G"/);
});

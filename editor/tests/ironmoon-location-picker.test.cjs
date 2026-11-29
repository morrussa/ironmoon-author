'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createContext } = require('./helpers/mini-dom.cjs');
function fixture() {
    const picks = [], alerts = [];
    const context = createContext({ RRDialog: { alert: message => alerts.push(message) }, SwitchVariablePicker: class {
        constructor(db, controller) { this.db = db; this.controller = controller; }
        show(type, id, callback) { picks.push({ type, id, callback, db: this.db }); }
    } });
    const Editor = vm.runInNewContext(fs.readFileSync(
        path.join(__dirname, '../src/event/commands/SetEventLocationEditor.js'), 'utf8') + '\nSetEventLocationEditor', context);
    const variables = new Array(152).fill('');
    variables[101] = '回访次数';
    const db = { getSystem: () => ({ variables }) };
    const controller = { tilemapManager: { currentMap: {
        width: 20, height: 13,
        events: [null, { id: 1, name: '引导员' }, null, { id: 21, name: '守卫' }]
    } } };
    const editor = new Editor(db, controller);
    editor.renderContent = () => {};
    return { editor, picks, db, controller, alerts };
}
test('location and exchange selectors use real NPC IDs and names without a twenty-event limit', () => {
    const f = fixture();
    let selected;
    const select = f.editor.createCharacterSelect(21, value => { selected = value; });
    assert.deepEqual(select.children.map(option => option.value), ['-1', '0', '1', '21']);
    assert.match(select.children.at(-1).textContent, /守卫/);
    select.value = '1'; select.fire('change');
    assert.equal(selected, 1);
    const missing = f.editor.createCharacterSelect(99, () => {});
    assert.equal(missing.value, '99');
    assert.match(missing.children.at(-1).textContent, /Missing/);
});
test('direct positions use map dimensions and reject invalid values without changing the draft', () => {
    const f = fixture(), saved = [];
    let closed = false;
    f.editor.callback = command => saved.push(command);
    f.editor.close = () => { closed = true; };
    assert.equal(f.editor.coordinateLimit('width'), 19);
    assert.equal(f.editor.coordinateLimit('height'), 12);
    for (const [x, y] of [[20, 0], [0, 13], [-1, 0], [1.5, 0], [NaN, 0]]) {
        f.editor.x = x; f.editor.y = y;
        f.editor.save();
        assert.equal(saved.length, 0);
        assert.equal(closed, false);
        assert.equal(f.editor.x, x);
    }
    assert.equal(f.alerts.length, 5);
    f.editor.x = 19; f.editor.y = 12;
    f.editor.save();
    assert.deepEqual(Array.from(saved[0].parameters), [-1, 0, 19, 12, 0]);
});
test('common event positions are checked against their calling maps during conversion', () => {
    const f = fixture(), saved = [];
    f.editor.commonEvent = true;
    f.editor.x = 100; f.editor.y = 100;
    f.editor.callback = command => saved.push(command);
    f.editor.save();
    assert.equal(saved[0].parameters[2], 100);
    f.editor.commonEvent = false;
    f.editor.type = 1; f.editor.xVariable = 101; f.editor.yVariable = 151;
    f.editor.save();
    assert.deepEqual(Array.from(saved[1].parameters), [-1, 1, 101, 151, 0]);
});
test('position forms after transfers defer the map-specific bound without clamping author coordinates', () => {
    const f = fixture(), saved = [];
    f.editor.createModal = () => { f.editor.modal = {style: {}}; };
    f.editor.show({code: 203, parameters: [-1, 0, 30, 30, 0]}, command => saved.push(command), {dynamicMap: true});
    assert.equal(f.editor.coordinateLimit('width'), 127);
    f.editor.save();
    assert.deepEqual(Array.from(saved[0].parameters), [-1, 0, 30, 30, 0]);
    f.editor.show({code: 203, parameters: [-1, 0, 30, 30, 0]}, command => saved.push(command));
    f.editor.save();
    assert.equal(saved.length, 1);
    assert.equal(f.editor.x, 30);
});
test('position variables use the actual named picker and preserve IDs above 100', () => {
    const f = fixture();
    f.editor.type = 1;
    f.editor.xVariable = 101;
    const row = f.editor.createVariableInput('X Variable:', 101, value => { f.editor.xVariable = value; });
    const button = row.children[1];
    assert.match(button.textContent, /0101 回访次数/);
    button.click();
    assert.equal(f.picks[0].db, f.db);
    assert.equal(f.picks[0].id, 101);
    f.picks[0].callback(151);
    assert.equal(f.editor.buildCommand().parameters[2], 151);
    const missing = f.editor.createVariableInput('X', 300, () => {});
    assert.match(missing.children[1].textContent, /0300.*Missing/);
});
test('transfer and common callers never label destination numbers with source-map NPC names', () => {
    for (const mode of ['dynamicMap', 'commonEvent']) {
        const f = fixture();
        f.editor[mode] = true;
        let selected;
        const control = f.editor.createCharacterSelect(21, value => { selected = value; });
        assert.match(control.children[0].textContent, /执行地图/);
        assert.doesNotMatch(control.children[0].textContent, /守卫/);
        const input = control.children[1];
        input.value = '104'; input.fire('input');
        assert.equal(selected, 104);
        f.editor.characterId = NaN; f.editor.callback = () => assert.fail('invalid target saved');
        f.editor.save();
        assert.equal(f.alerts.length, 1);
    }
});
test('movement routes use explicit execution-map numbers after a transfer or from a common caller',()=>{
    const context=createContext({RRDialog:{alert() {}}});
    const Editor=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/event/commands/SetMovementRouteEditor.js'),'utf8')
        +'\nSetMovementRouteEditor',context);
    for(const mode of ['commonEvent','dynamicMap']){
        const e=new Editor({},{});e[mode]=true;e.characterId=7;
        const parent=context.document.createElement('div');e.renderCharacterDropdown(parent);
        assert.match(parent.children[0].textContent,/执行地图/);
        assert.equal(parent.children[1].value,7);
    }
});

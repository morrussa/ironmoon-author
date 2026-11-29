'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createContext } = require('./helpers/mini-dom.cjs');
function fixture() {
    const picks = [], alerts = [];
    const context = createContext({ SwitchVariablePicker: class {
        show(type, id, callback) { picks.push({ type, id, callback }); }
    }, RRDialog: { alert: text => alerts.push(text) } });
    const Editor = vm.runInNewContext(fs.readFileSync(
        path.join(__dirname, '../src/event/commands/TransferPlayerEditor.js'), 'utf8') + '\nTransferPlayerEditor', context);
    const names = new Array(160).fill('');
    names[101] = '目的地图'; names[102] = '目的地 X'; names[103] = '目的地 Y';
    const editor = new Editor({ getSystem: () => ({ variables: names }) },
        { tilemapManager: { currentMap: { id: 2 } } });
    editor.renderContent = () => {};
    editor.modal = { style: {} };
    return { editor, picks, alerts };
}
test('all three variable fields save the actual selected IDs and survive reopen', () => {
    const f = fixture(); let saved;
    f.editor.show({ code: 201, parameters: [1, 1, 2, 3, 8, 1] }, command => { saved = command; });
    assert.deepEqual([f.editor.mapId, f.editor.x, f.editor.y], [2, 0, 0]);
    for (let index = 0; index < 3; index++) {
        const row = f.editor.createVariableReference('Variable', index);
        row.children[1].click();
        assert.equal(f.picks[index].type, 'variable');
        assert.equal(f.picks[index].id, index + 1);
        f.picks[index].callback(101 + index);
        assert.match(f.editor.createVariableReference('Variable', index).children[1].textContent, /目的地/);
    }
    f.editor.save();
    assert.deepEqual(Array.from(saved.parameters), [1, 101, 102, 103, 8, 1]);
    f.editor.show(saved, () => {});
    assert.deepEqual(Array.from(f.editor.buildCommand().parameters), [1, 101, 102, 103, 8, 1]);
});
test('switching designation preserves each mode values, direction and fade', () => {
    const f = fixture();
    f.editor.show({ code: 201, parameters: [0, 2, 9, 7, 6, 2] }, () => {});
    const choose = value => {
        const select = f.editor.createDesignationSelector().children.at(-1);
        select.value = String(value); select.fire('change');
    };
    choose(1);
    f.editor.variableParams = [101, 102, 103];
    assert.deepEqual(Array.from(f.editor.buildCommand().parameters), [1, 101, 102, 103, 6, 2]);
    choose(0);
    assert.deepEqual(Array.from(f.editor.buildCommand().parameters), [0, 2, 9, 7, 6, 2]);
    choose(1);
    assert.deepEqual(Array.from(f.editor.buildCommand().parameters), [1, 101, 102, 103, 6, 2]);
});
test('unsupported old designation cannot silently become a direct transfer', () => {
    const f = fixture(); let saved = false;
    f.editor.show({ code: 201, parameters: [9, 1, 2, 3, 2, 0] }, () => { saved = true; });
    f.editor.save();
    assert.equal(saved, false);
    assert.equal(f.editor.modal.style.display, 'flex');
    assert.match(f.alerts[0], /未支持/);
});

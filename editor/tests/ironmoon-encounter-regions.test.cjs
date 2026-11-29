'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createContext } = require('./helpers/mini-dom.cjs');
function fixture() {
    const context = createContext();
    const list = context.document.createElement('div'), alerts = [];
    context.document.getElementById = id => id === 'map-encounters-list' ? list : { value: '20' };
    context.document.querySelectorAll = () => list.children;
    context.RRDialog = { alert: async text => alerts.push(text) };
    const Controller = vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8') + '\nProjectController', context);
    const controller = Object.assign(Object.create(Controller.prototype), {
        _t: text => text, _tt: text => text, databaseManager: { data: { troops: [null, { id: 1, name: 'Guard' }] } }
    });
    const add = regions => {
        controller.addEncounterRow({ troopId: 1, weight: 10, regionSet: regions });
        const row = list.children.at(-1);
        // This small DOM stores .type directly rather than reflecting attributes.
        row.querySelector = selector => row.children[selector === 'select' ? 0 : 1];
        return row.children[2];
    };
    return { controller, add, alerts };
}
test('reopening region zero stays restricted; Chinese commas and duplicates normalize without changing meaning', () => {
    const f = fixture(), range = f.add([0]);
    assert.equal(range._regionsRadio.checked, true);
    assert.equal(range._regionsInput.value, '0');
    assert.deepEqual(Array.from(f.controller.getEncounterListFromForm()[0].regionSet), [0]);
    range._regionsInput.value = '0， 2,255,2';
    assert.deepEqual(Array.from(f.controller.getEncounterListFromForm()[0].regionSet), [0, 2, 255]);
});
test('invalid region restrictions stop map saving and preserve the field for correction', async () => {
    const f = fixture(), range = f.add([2]);
    for (const invalid of ['', ' ', 'abc', '1x', '-1', '256', '2.5', '1,,2', '1,']) {
        range._regionsInput.value = invalid;
        assert.equal(await f.controller._saveMapProperties(), false, invalid);
        assert.equal(range._regionsInput.value, invalid);
        assert.match(f.alerts.at(-1), /第 1 项遇敌/);
    }
});
test('whole-map encounters stay explicit and switching modes keeps the typed restriction', () => {
    const f = fixture(), whole = f.add([]);
    assert.equal(whole._wholeMapRadio.checked, true);
    assert.deepEqual(Array.from(f.controller.getEncounterListFromForm()[0].regionSet), []);
    const range = f.add([0, 3]);
    range._wholeMapRadio.checked = true;
    range._wholeMapRadio.fire('change');
    assert.equal(range._regionsInput.value, '0,3');
});

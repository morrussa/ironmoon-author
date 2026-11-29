const test = require('node:test'), assert = require('node:assert/strict');
const Editor = require('../src/event/commands/ShopProcessingEditor.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
function fixture(price) {
    const entry = {id: 'heal', name: '治愈葡萄'};
    if (price !== undefined) entry.price = price;
    const database = {data: {items: [null, {id: 1, price: 999, note: '<ironmoon>{"ref":"heal"}</ironmoon>'}]}};
    const controller = {ironmoonProfile: {references: {items: [entry]}}};
    const editor = new Editor(database, controller);
    editor.goods = [{itemType: 0, itemId: 1, priceMode: 0, price: 0}];
    return {editor, database, controller};
}
test('standard prices come from the live game catalog, never old author database values', () => {
    assert.equal(fixture().editor.standardPrice({itemType: 0, itemId: 1}), null);
    assert.equal(fixture(25).editor.standardPrice({itemType: 0, itemId: 1}), 25);
    assert.equal(fixture(0).editor.standardPrice({itemType: 0, itemId: 1}), 0);
});
test('project bindings work without notes, while malformed or conflicting notes cannot supply a price', () => {
    const f = fixture(25);
    f.controller.ironmoonProfile.fixed_bindings = {items: {1: 'heal'}};
    f.database.data.items[1].note = '';
    assert.equal(f.editor.standardPrice(f.editor.goods[0]), 25);
    for (const note of ['<ironmoon>{bad}</ironmoon>', '<ironmoon>{"ref":"other"}</ironmoon>']) {
        f.database.data.items[1].note = note;
        assert.equal(f.editor.standardPrice(f.editor.goods[0]), null);
    }
});
test('an unpriced shop cannot Apply, but choosing an explicit custom zero remains valid', t => {
    const previous = globalThis.RRDialog, alerts = [];
    globalThis.RRDialog = {alert: message => alerts.push(message)};
    t.after(() => { globalThis.RRDialog = previous; });
    const f = fixture(), original = JSON.stringify(f.editor.goods), commands = [];
    let closed = false;
    f.editor.callback = value => commands.push(value);
    f.editor.close = () => { closed = true; };
    assert.equal(f.editor.save(), false);
    assert.equal(JSON.stringify(f.editor.goods), original);
    assert.equal(commands.length, 0);
    assert.equal(closed, false);
    assert.match(alerts[0], /自定义价/);
    f.editor.goods[0].priceMode = 1;
    assert.equal(f.editor.save(), true);
    assert.equal(commands[0][0].parameters[2], 1);
    assert.equal(commands[0][0].parameters[3], 0);
});
test('custom prices reject fractional, negative and overflowing values', () => {
    const f = fixture();
    f.editor.goods[0].priceMode = 1;
    for (const price of [-1, 0.5, 100000000, NaN]) {
        f.editor.goods[0].price = price;
        assert.ok(f.editor.priceIssue());
    }
});
test('reference refresh preserves a valid game price and refuses malformed price metadata', () => {
    const report = price => ({version: 1, references: Object.fromEntries(
        ['actors', 'items', 'weapons', 'armors', 'troops'].map(type =>
            [type, type === 'items' ? [{id: 'heal', name: '葡萄', price}] : []]))});
    assert.equal(Bridge.referenceCatalog(report(0)).items[0].price, 0);
    for (const price of [-1, '5', 0.5, 100000000]) assert.throws(() => Bridge.referenceCatalog(report(price)), /price/);
});

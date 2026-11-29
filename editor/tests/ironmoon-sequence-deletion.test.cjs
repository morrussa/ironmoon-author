const test = require('node:test'), assert = require('node:assert/strict');
const EventCommandList = require('../src/event/EventCommandList.js');
const row = (code, ...parameters) => ({code, indent: 0, parameters});
function fixture() {
    return {list: [
        row(357, 'Ironmoon', 'sequence_begin', '', {skippable: 'true'}),
        row(657, 'skippable = true'), row(230, 30),
        row(357, 'Ironmoon', 'sequence_end', '', {}), row(657, 'end'),
        row(121, 1, 1, 0), row(0),
    ]};
}
function editor(index) {
    return Object.assign(Object.create(EventCommandList.prototype), {
        selectedIndices: [index], refreshCommandList() {}
    });
}
for (const index of [0, 1, 3, 4]) {
    test(`deleting sequence marker or continuation ${index} removes the complete paired block`, () => {
        const page = fixture();
        editor(index).deleteCommands(page, 0);
        assert.deepEqual(page.list.map(command => command.code), [121, 0]);
    });
}
test('deleting a sequence body command leaves both markers intact', () => {
    const page = fixture();
    editor(2).deleteCommands(page, 0);
    assert.deepEqual(page.list.map(command => command.code), [357, 657, 357, 657, 121, 0]);
});
test('copying either marker includes its body and counterpart, but not later facts', () => {
    assert.deepEqual(editor(3).expandSelection(fixture()), [0, 1, 2, 3, 4]);
});
test('an orphan begin does not swallow unrelated later instructions', () => {
    const page = fixture();
    page.list.splice(3, 2);
    editor(0).deleteCommands(page, 0);
    assert.deepEqual(page.list.map(command => command.code), [230, 121, 0]);
});

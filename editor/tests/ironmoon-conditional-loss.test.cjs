'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createRequire } = require('node:module');
const row = (code, parameters = [], indent = 0) => ({ code, parameters, indent });
const source = () => [row(111, [0, 1, 0]), row(108, ['then'], 1), row(0, [], 1),
    row(411), row(108, ['else'], 1), row(0, [], 1), row(412), row(0)];
function load(file, name, globals) {
    const absolute = path.join(__dirname, '../src', file);
    return vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\n' + name, {
        require: createRequire(absolute), console, ...globals
    });
}
for (const host of ['map', 'common']) {
    test(`${host} conditions retain Else on cancellation, reject stale confirmation, and delete only when accepted`, async () => {
        let answer = false, during = () => {}, asked = 0;
        const globals = { window: {}, document: { getElementById: () => null },
            RRDialog: { confirm: async text => { assert.match(text, /否则.*1/); asked++; during(); return answer; } } };
        const List = load('event/EventCommandList.js', 'EventCommandList', globals);
        const Conditional = load('event/commands/ConditionalBranchEditor.js', 'ConditionalBranchEditor', globals);
        const form = new Conditional({}, {});
        form.modal = { style: {} };
        form.renderContent = () => {};
        const page = { list: source() }, before = JSON.stringify(page.list);
        let editor;
        if (host === 'map') {
            editor = Object.assign(Object.create(List.prototype), {
                currentPage: page, conditionalBranchEditor: form, refreshCommandList() {}
            });
        } else {
            const Common = load('database/DatabaseCommonEventEditor.js', 'DatabaseCommonEventEditor', {
                ...globals, EventCommandList: List, ConditionalBranchEditor: Conditional
            });
            editor = Object.assign(Object.create(Common.prototype), {
                getEditor: () => form, persistEvent() {}, parentEditor: { captureDetailContext: () => () => true }
            });
        }
        const open = () => editor.editCommand(0, page, 0);
        open(); form.createElse = false;
        await form.save();
        assert.equal(JSON.stringify(page.list), before);
        assert.equal(form.modal.style.display, 'flex');
        answer = true; during = () => { page.list[4].parameters[0] = 'changed during confirmation'; };
        await form.save();
        assert.equal(page.list[4].parameters[0], 'changed during confirmation');
        assert.equal(page.list.some(command => command.code === 411), true);
        during = () => {};
        open(); form.createElse = false;
        await form.save();
        assert.equal(page.list.some(command => command.code === 411), false);
        assert.equal(page.list.find(command => command.code === 108).parameters[0], 'then');
        assert.equal(asked, 3);
    });
}
test('an empty Else needs no deletion confirmation; a closed dialog cannot commit after an answer', async () => {
    let release, stored = 0, confirms = 0;
    const globals = { RRDialog: { confirm: async () => { confirms++; return true; } } };
    const List = load('event/EventCommandList.js', 'EventCommandList', globals);
    const empty = source(); empty.splice(4, 1);
    assert.equal(await List.confirmConditionalChange(empty, 0, [row(111), row(412)]), true);
    assert.equal(confirms, 0);
    const Conditional = load('event/commands/ConditionalBranchEditor.js', 'ConditionalBranchEditor', globals);
    const form = new Conditional({}, {});
    form.modal = { style: {} }; form.renderContent = () => {};
    form.show(row(111, [0, 1, 0]), () => stored++, { hasElse: true },
        { beforeStore: () => new Promise(resolve => { release = resolve; }) });
    form.createElse = false;
    const saving = form.save();
    form.close(); release(true);
    await saving;
    assert.equal(stored, 0);
});

'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/event/EventEditor.js'), 'utf8');
function editor(extra = {}) {
    const alerts = [];
    const Editor = vm.runInNewContext(source + '\nEventEditor', {
        require, console, document: { querySelector: () => null },
        RRDialog: { alert: text => alerts.push(text), confirm:async()=>true }, ...extra,
    });
    const page = (id, text) => ({ ironmoonId: id, list: [{ code: 108, parameters: [text] }, { code: 0 }] });
    const event = { pages: [page('a', 'Original'), page('b', 'Other page')] };
    const instance = Object.assign(Object.create(Editor.prototype), {
        currentEvent: event, currentPageIndex: 0, clipboard: page('a', 'Copied'),
        pendingModels: [null, null], pasteUndoStack: [], pasteRedoStack: [],
    });
    return { instance, event, page, alerts };
}
test('page overwrite undo and redo preserve other draft edits and command-list object histories', async () => {
    const { instance: e, event } = editor();
    const original = event.pages[0], originalList = original.list;
    await e.pasteEventPage(true);
    const pasted = event.pages[0];
    event.pages[1].list[0].parameters[0] = 'Unrelated new text';
    assert.equal(e.stepPagePaste(false), true);
    assert.equal(event.pages[0], original);
    assert.equal(event.pages[0].list, originalList);
    assert.equal(event.pages[1].list[0].parameters[0], 'Unrelated new text');
    assert.equal(e.stepPagePaste(true), true);
    assert.equal(event.pages[0], pasted);
    assert.equal(event.pages[1].list[0].parameters[0], 'Unrelated new text');
});
test('multiple overwrites can be undone in order; a new overwrite clears redo', async () => {
    const { instance: e, event, page } = editor();
    await e.pasteEventPage(true);
    e.clipboard = page('a', 'Second copy');
    await e.pasteEventPage(true);
    assert.equal(e.stepPagePaste(false), true);
    assert.equal(event.pages[0].list[0].parameters[0], 'Copied');
    assert.equal(e.stepPagePaste(false), true);
    assert.equal(event.pages[0].list[0].parameters[0], 'Original');
    await e.pasteEventPage(true);
    assert.equal(e.stepPagePaste(true), false);
});
test('undo refuses to erase edits subsequently made to the overwritten page', async () => {
    const { instance: e, event, alerts } = editor();
    await e.pasteEventPage(true);
    event.pages[0].list[0].parameters[0] = 'New authored text';
    assert.equal(e.stepPagePaste(false), false);
    assert.equal(event.pages[0].list[0].parameters[0], 'New authored text');
    assert.equal(alerts.length, 1);
});
test('clipboard delay cannot overwrite a different page selected while waiting', async () => {
    let release;
    const { instance: e, event, page } = editor({ ReactorClipboard: { read: () => new Promise(resolve => { release = resolve; }) } });
    const before = JSON.stringify(event);
    const pending = e.pasteEventPage(true);
    e.currentPageIndex = 1;
    release({ payload: { page: page('a', 'Copied') } });
    await pending;
    assert.equal(JSON.stringify(event), before);
    assert.equal(e.pasteUndoStack.length, 0);
});
test('standard paste inserts after current page with a fresh identity and undo restores order',async()=>{
    const {instance:e,event}=editor({IronmoonDefoldBridge:{isProject:()=>true,checkClipboard(){},freshId:()=> 'fresh_page'}});
    const first=event.pages[0],last=event.pages[1];
    await e.pasteEventPage();
    assert.equal(event.pages.length,3);assert.equal(event.pages[0],first);assert.equal(event.pages[2],last);
    assert.equal(event.pages[1].ironmoonId,'fresh_page');assert.equal(e.currentPageIndex,1);
    assert.equal(e.stepPagePaste(false),true);assert.equal(event.pages.length,2);assert.equal(event.pages[1],last);
    assert.equal(e.stepPagePaste(true),true);assert.equal(event.pages[1].ironmoonId,'fresh_page');
});

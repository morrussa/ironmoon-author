'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture() {
    const source = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
    let decide, open = true;
    const writes = [], prompts = [];
    const { EventManager, EventEditor } = vm.runInNewContext(
        `${source('EventManager.js')}\n${source('event/EventEditor.js')}\n({ EventManager, EventEditor });`, {
            console: { debug() {} },
            ReactorClipboard: { write: (...args) => writes.push(args) }
        });
    const event = { id: 7, name: 'Guard', pages: [{ list: [{ code: 401, parameters: ['old'] }] }] };
    const map = { id: 1, events: [event] };
    const manager = Object.assign(Object.create(EventManager.prototype), {
        currentMap: map, projectController: { currentProject: {} },
        clipboard: { id: 99 }, undoStack: [], redoStack: [], maxUndoSteps: 50,
        renderEvents() {}, notifyUndoStateChange() {}
    });
    const editor = manager.eventEditor = Object.assign(Object.create(EventEditor.prototype), {
        projectController: { uiManager: { promptUnsavedChanges: (name, options) => {
            prompts.push([name, options.saveLabel]);
            return new Promise(resolve => { decide = resolve; });
        } } },
        sourceEvent: event, currentEvent: JSON.parse(JSON.stringify(event)),
        _t: key => key, isOpen: () => open, hasUncommittedChanges: () => true,
        cancelChanges() { open = false; },
        applyChanges() {
            if (this.reject) return false;
            manager.saveState();
            Object.assign(event, JSON.parse(JSON.stringify(this.currentEvent)));
            return true;
        }
    });
    editor.currentEvent.pages[0].list[0].parameters[0] = 'draft';
    return { manager, editor, map, event, writes, prompts, decide: value => decide(value) };
}

test('cut copies applied dialogue and records it in the removal undo step', async () => {
    const f = fixture();
    const cutting = f.manager.cutEvent(f.event);
    assert.equal(f.prompts.length, 1);
    assert.equal(f.writes.length, 0);
    assert.equal(f.manager.undoStack.length, 0);
    f.decide('save');
    assert.equal(await cutting, true);
    assert.equal(f.map.events[0], null);
    assert.equal(f.manager.clipboard.pages[0].list[0].parameters[0], 'draft');
    assert.equal(f.manager.undoStack.at(-1).events[0].pages[0].list[0].parameters[0], 'draft');
});

test('cancel and invalid Apply leave the draft, event, clipboard and history untouched', async () => {
    for (const choice of ['cancel', 'save']) {
        const f = fixture(), clipboard = f.manager.clipboard;
        f.editor.reject = choice === 'save';
        const cutting = f.manager.cutEvent(f.event);
        f.decide(choice);
        assert.equal(await cutting, false);
        assert.equal(f.map.events[0], f.event);
        assert.equal(f.manager.clipboard, clipboard);
        assert.equal(f.writes.length, 0);
        assert.equal(f.manager.undoStack.length, 0);
        assert.equal(f.editor.isOpen(), true);
    }
});

test('only an explicit Discard cuts the committed version', async () => {
    const f = fixture(), cutting = f.manager.cutEvent(f.event);
    f.decide('discard');
    assert.equal(await cutting, true);
    assert.equal(f.manager.clipboard.pages[0].list[0].parameters[0], 'old');
});

test('a stale map, project, event slot or draft cannot be cut by a delayed prompt', async () => {
    for (const change of [
        f => { f.manager.currentMap = { events: [f.event] }; },
        f => { f.manager.projectController.currentProject = {}; },
        f => { f.map.events[0] = { ...f.event }; },
        f => { f.editor.currentEvent = { ...f.editor.currentEvent }; },
        f => { f.editor._autoTicket = 1; }
    ]) {
        const f = fixture(), clipboard = f.manager.clipboard;
        const cutting = f.manager.cutEvent(f.event);
        change(f);
        f.decide('save');
        assert.equal(await cutting, false);
        assert.equal(f.manager.clipboard, clipboard);
        assert.equal(f.manager.undoStack.length, 0);
        assert.equal(f.writes.length, 0);
    }
});

'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

function fixture() {
    const calls = [], modal = { ownerDocument: { activeElement: { blur: () => calls.push('blur') } } };
    let covered = false, open = true, commit = true;
    const context = { document: { getElementById: () => modal },
        EventCommandList: { coveredByDialog: value => { assert.equal(value, modal); return covered; } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8')
        + '\nthis.Controller = ProjectController;', context);
    const state = { map: 'original', draft: 'changed', disk: 'original' };
    const controller = Object.assign(Object.create(context.Controller.prototype), {
        eventManager: { eventEditor: { isOpen: () => open, applyChanges() {
            calls.push('apply'); if (!commit) return false;
            state.map = state.draft; return true;
        } } },
        _alertSaveProblem: async () => calls.push('notice'),
        saveAll: async () => { calls.push('save'); state.disk = state.map; return true; }
    });
    return { controller, calls, state, covered: value => { covered = value; },
        open: value => { open = value; }, commit: value => { commit = value; } };
}

test('explicit project save applies the live event before persisting it', async () => {
    const f = fixture();
    assert.equal(await f.controller.saveProject(), true);
    assert.deepEqual(f.calls, ['blur', 'apply', 'save']);
    assert.equal(f.state.disk, 'changed');
});

test('closed inspectors cannot overwrite a later map edit; rejected or covered drafts cannot claim saving', async () => {
    const f = fixture();
    f.open(false); f.state.map = 'later drag';
    assert.equal(await f.controller.saveProject(), true);
    assert.deepEqual(f.calls, ['save']);
    assert.equal(f.state.disk, 'later drag');
    f.open(true); f.covered(true); f.calls.length = 0;
    assert.equal(await f.controller.saveProject(), false);
    assert.deepEqual(f.calls, ['notice']);
    f.covered(false); f.commit(false); f.calls.length = 0;
    assert.equal(await f.controller.saveProject(), false);
    assert.deepEqual(f.calls, ['blur', 'apply']);
    assert.equal(f.state.disk, 'later drag');
});

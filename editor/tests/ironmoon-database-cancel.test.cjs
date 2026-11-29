const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

test('explicit database Cancel restores the last applied baseline while window close still asks', async () => {
    const buttons = Object.fromEntries(['cancel', 'close', 'ok', 'apply'].map(name => [`database-${name}-btn`, {}]));
    const Editor = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/DatabaseEditorUI.js'), 'utf8') + '\nDatabaseEditorUI', {
        document:{getElementById:id => buttons[id]}, window:{}, console
    });
    let questions = 0, closes = 0;
    const editor = Object.assign(Object.create(Editor.prototype), {
        databaseManager:{data:{commonEvents:[null,{name:'Applied'}]}}, currentProject:{path:'/qa'},
        callbacks:{showConfirm:async() => { questions++; return false; }},
        _tt:text => text, _markDatabaseMutation() {},
        closeDatabaseViewer() { closes++; }
    });
    editor.takeDatabaseSnapshot();
    editor.setupDatabaseControls();
    editor.databaseManager.data.commonEvents[1].name = 'Draft';
    buttons['database-close-btn'].onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(questions, 1); assert.equal(closes, 0);
    assert.equal(editor.databaseManager.data.commonEvents[1].name, 'Draft');
    buttons['database-cancel-btn'].onclick();
    assert.equal(questions, 1); assert.equal(closes, 1);
    assert.equal(editor.databaseManager.data.commonEvents[1].name, 'Applied');
    editor.takeDatabaseSnapshot();
    editor.databaseManager.data.commonEvents[1].name = 'Saving';
    editor._databaseSaveInFlight = true;
    buttons['database-cancel-btn'].onclick();
    assert.equal(closes, 1, 'cannot discard during an in-flight save');
});

const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

test('playtest saves once and delegates validation to the isolated import', async () => {
    const calls = [], project = { path: 'isolated-author' };
    const context = { console, window: { addEventListener() {} }, document: { addEventListener() {} },
        IronmoonDefoldBridge: { isProject: () => true,
            validate: () => { throw new Error('Redundant workspace validation'); },
            launch: (_manager, root, map) => { calls.push(['launch', root, map]); return true; } } };
    const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
    // Load just the class; the application's DOM bootstrap belongs to UI acceptance.
    vm.runInNewContext(source.split('// Initialize the application')[0] + '\nthis.App = RPGReactor;', context);
    const app = Object.create(context.App.prototype);
    app.projectController = { getCurrentProject: () => project, currentProject: project,
        tilemapManager: { currentMap: { id: 2 } },
        saveAll: async options => { calls.push(['save', options.validate]); return true; } };
    app.uiManager = { showMapNote() {} };
    app.playtestManager = {};
    await app.playtest();
    assert.deepEqual(calls, [['save', false], ['launch', project.path, 2]]);
});

test('ordinary saves retain validation while preview saves retain the save transaction', async () => {
    const calls = [];
    const context = { console, IronmoonAuthorFiles: {prepareSave:async()=>calls.push('prepare')},
        IronmoonDefoldBridge: { forController: () => true,
        validate: () => calls.push('validate') },
        IronmoonProjectSafety: { snapshot() {}, begin() { calls.push('begin'); return {}; },
            end(_tx, saved) { calls.push(['end', saved]); } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/ProjectController.js'), 'utf8')
        + '\nthis.Controller = ProjectController;', context);
    const controller = Object.assign(Object.create(context.Controller.prototype), {
        currentProject: { path: 'author' }, databaseManager: { savedState: {} },
        captureProjectOwnership() {}, verifyProjectOwnership() {},
        _saveAll: async () => { calls.push('save'); return true; },
    });
    assert.equal(await controller.saveAll(), true);
    assert.deepEqual(calls, ['prepare', 'begin', 'save', ['end', true], 'validate']);
    calls.length = 0;
    assert.equal(await controller.saveAll({ validate: false }), true);
    assert.deepEqual(calls, ['prepare', 'begin', 'save', ['end', true]]);
});

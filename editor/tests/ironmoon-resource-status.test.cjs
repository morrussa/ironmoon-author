'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const test = require('node:test');
const { createRequire } = require('node:module');
const { PNG } = require('pngjs');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Assets = require('../src/utils/AssetFiles.js');
const atomic = require('../src/utils/FsAtomic.js');

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-resource-status-'));
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'ironmoon.project.json'), '{"version":1,"id":"qa"}');
    for (const file of ['MapInfos', 'Tilesets', 'CommonEvents']) {
        fs.writeFileSync(path.join(root, 'data', file + '.json'), '[]');
    }
    const image = new PNG({ width: 2, height: 2 }); image.data.fill(255);
    const source = path.join(root, 'input.png'); fs.writeFileSync(source, PNG.sync.write(image));
    let input;
    const doc = { createElement() {
        input = { style: {}, files: [{ name: 'new.png', path: source }], listeners: {},
            addEventListener(name, callback) { this.listeners[name] = callback; }, remove() {}, click() {} };
        return input;
    }, body: { appendChild() {} } };
    const filename = path.join(__dirname, '../src/ResourceManager.js');
    const Resource = vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nResourceManager', {
        require: createRequire(filename), document: doc, Buffer, process,
        window: { RRWriteFileAtomicSync: atomic }, IronmoonDefoldBridge: Bridge,
    });
    const project = { path: root, maps: [] }, notes = [];
    const controller = {
        currentProject: project, ironmoonStatus: { export: 'current' }, _ironmoonValidation: 11,
        databaseManager: { data: { system: {}, tilesets: [], commonEvents: [] } },
        captureProjectOwnership: () => ({ projectPath: root }),
        verifyProjectOwnership() { assert.equal(this.currentProject, project); },
    };
    const manager = Object.assign(Object.create(Resource.prototype), {
        fs, path, assetFiles: Assets, projectController: controller, operationGeneration: 0,
        folder: Resource.folderDefinitions().find(value => value.id === 'pictures'),
        destination: { value: '' }, importButton: { disabled: false }, deleteButton: { disabled: false },
        project: () => project, refresh() {},
        text: value => value, countText: (_count, text) => text,
        setStatus: (message, error) => notes.push({ message, error }),
        uiManager: { showConfirm: async () => true },
    });
    return { root, source, controller, manager, Resource, notes, input: () => input };
}

test('successful resource import retires the displayed comparison and any older asynchronous validation', async t => {
    const f = fixture(t);
    f.manager.importFiles(); await f.input().listeners.change();
    assert.equal(f.controller.ironmoonStatus.export, 'unknown');
    assert.equal(f.controller._ironmoonValidation, 12);
    assert.equal(fs.existsSync(path.join(f.root, 'img/pictures/new.png')), true);
});

test('resource deletion and recovery invalidate export status only after successful file mutations', async t => {
    const f = fixture(t);
    f.Resource.importBytes({ fs, path, assetFiles: Assets, projectRoot: f.root, folder: f.manager.folder,
        sourceName: 'new.png', sourceBytes: fs.readFileSync(f.source), writeAtomic: atomic });
    const record = f.Resource.listRecords(fs, path, Assets, f.root, f.manager.folder)[0];
    f.manager.records = [record]; f.manager.selected = record;
    await f.manager.deleteSelected();
    assert.equal(f.controller.ironmoonStatus.export, 'unknown');
    assert.equal(f.controller._ironmoonValidation, 12);
    f.controller.ironmoonStatus = { export: 'current' };
    f.manager.restoreLastDeleted();
    assert.equal(f.controller.ironmoonStatus.export, 'unknown');
    assert.equal(f.controller._ironmoonValidation, 13);
    assert.equal(fs.existsSync(record.physicalAbsolutePath), true);
});

test('failed imports and stale ownership cannot invalidate another project or claim a write', async t => {
    const f = fixture(t);
    fs.writeFileSync(f.source, Buffer.from('broken PNG'));
    f.manager.importFiles(); await f.input().listeners.change();
    assert.equal(f.controller.ironmoonStatus.export, 'current');
    assert.equal(f.controller._ironmoonValidation, 11);
    assert.equal(f.notes.at(-1).error, true);
    f.controller.currentProject = { path: path.join(f.root, 'another') };
    f.manager.invalidateAuthorExport(f.root);
    assert.equal(f.controller.ironmoonStatus.export, 'current');
});

test('cancelled replacement leaves status current; approved replacement invalidates it', async t => {
    const f = fixture(t);
    f.manager.importFiles(); await f.input().listeners.change();
    f.controller.ironmoonStatus = { export: 'current' };
    f.manager.uiManager.showConfirm = async () => false;
    f.manager.importFiles(); await f.input().listeners.change();
    assert.equal(f.controller.ironmoonStatus.export, 'current');
    assert.equal(f.controller._ironmoonValidation, 12);
    f.manager.uiManager.showConfirm = async () => true;
    f.manager.importFiles(); await f.input().listeners.change();
    assert.equal(f.controller.ironmoonStatus.export, 'unknown');
    assert.equal(f.controller._ironmoonValidation, 13);
});

test('a resource write prevents an in-flight comparison from publishing its old current result', async t => {
    const f = fixture(t);
    let finish;
    class PendingBridge extends Bridge {
        static inspect() { return new Promise(resolve => { finish = resolve; }); }
    }
    const checking = PendingBridge.validate(f.controller);
    f.manager.importFiles(); await f.input().listeners.change();
    finish({ valid: true, export: 'current' });
    assert.equal(await checking, false);
    assert.equal(f.controller.ironmoonStatus.export, 'unknown');
});

const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { EventEmitter } = require('node:events');
const Status = require('../src/ironmoon/WorkflowStatus.js');
const Bridge = require('../src/ironmoon/DefoldBridge.js');

test('saved export status does not claim that dirty drafts or previews are shipped', () => {
    const controller = { currentProject: { path: 'author' }, hasUnsavedChanges: () => true,
        ironmoonStatus: { export: 'current', default_start: 'demo_field', author_start: 'reactor_demo_1' } };
    const manager = { lastPreview: { projectPath: path.resolve('author'), sourceMap: 2,
        map: 'reactor_demo_2', state: 'closed', workspace: 'a'.repeat(64), author: 'b'.repeat(64) } };
    const view = Status.describe(controller, manager);
    assert.match(view.summary, /已同步.*未保存草稿/);
    assert.ok(view.lines.some(line => line.includes('demo_field') && line.includes('reactor_demo_1')));
    assert.ok(view.lines.some(line => line.includes('reactor_demo_2') && line.includes('已结束')));
    assert.ok(view.lines.some(line => line.includes('aaaaaaaaaaaa') && line.includes('bbbbbbbbbbbb')));
    controller.currentProject = { path: 'other' };
    assert.ok(Status.describe(controller, manager).lines.some(line => line.includes('尚未启动')));
});

test('late validation cannot overwrite another project or a newer result', async t => {
    const inspect = Bridge.inspect;
    t.after(() => { Bridge.inspect = inspect; });
    const controller = { currentProject: { path: 'author' }, uiManager: { showMapNote() {} } };
    let finish;
    Bridge.inspect = () => new Promise(resolve => { finish = resolve; });
    const old = Bridge.validate(controller);
    Bridge.inspect = async () => ({ valid: true, export: 'stale', maps: 1, events: 0 });
    assert.equal(await Bridge.validate(controller), true);
    finish({ valid: true, export: 'current' });
    assert.equal(await old, false);
    assert.equal(controller.ironmoonStatus.export, 'stale');
    Bridge.inspect = () => new Promise(resolve => { finish = resolve; });
    const switched = Bridge.validate(controller);
    controller.currentProject = { path: 'other' };
    finish({ valid: true, export: 'current' });
    assert.equal(await switched, false);
});

test('preview provenance survives split stdout chunks and records build failure', () => {
    const child = new EventEmitter(), manager = {};
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const config = { version: 1, id: 'demo', defoldRoot: path.resolve('game'), qaNamespace: 'status_qa' };
    Bridge.launch(manager, 'author', 2, null, { path, platform: 'linux',
        fs: { existsSync: name => !name.endsWith('.lua'), readFileSync: () => JSON.stringify(config) }, spawn: () => child });
    const message = 'REACTOR_PREVIEW ' + JSON.stringify({ map: 'reactor_demo_2',
        workspace: 'a'.repeat(64), author: 'b'.repeat(64) }) + '\n';
    child.stdout.emit('data', message.slice(0, 18));
    child.stdout.emit('data', message.slice(18));
    assert.equal(manager.lastPreview.map, 'reactor_demo_2');
    child.stdout.emit('data', 'QA engine=1.14.0 archive=isolated\n');
    assert.equal(manager.lastPreview.state, 'running');
    child.emit('close', 1);
    assert.equal(manager.lastPreview.state, 'failed');
});

test('saving invalidates both the displayed comparison and any in-flight older check', async t => {
    const inspect = Bridge.inspect;
    t.after(() => { Bridge.inspect = inspect; });
    let finish;
    const controller = { currentProject: { path: 'author' }, ironmoonStatus: { export: 'current' } };
    Bridge.inspect = () => new Promise(resolve => { finish = resolve; });
    const pending = Bridge.validate(controller);
    Bridge.invalidateStatus(controller);
    finish({ valid: true, export: 'current' });
    assert.equal(await pending, false);
    assert.equal(controller.ironmoonStatus.export, 'unknown');
});

test('changed author data retires old errors without claiming a fresh validation', async t => {
    const inspect = Bridge.inspect;
    t.after(() => { Bridge.inspect = inspect; });
    let reject;
    const controller = { currentProject: { path: 'author' }, uiManager: { showMapNote() {} },
        ironmoonDiagnostic: 'old target error', ironmoonStatus: { export: 'invalid', valid: false,
            error: 'old target error', different: ['old.lua'], default_start: 'demo_field', author_start: 'reactor_demo_1' } };
    Bridge.inspect = () => new Promise((_resolve, fail) => { reject = fail; });
    const pending = Bridge.validate(controller);
    Bridge.invalidateStatus(controller);
    reject(new Error('late old target error'));
    assert.equal(await pending, false);
    assert.equal(controller.ironmoonDiagnostic, '');
    assert.equal(controller.ironmoonStatus.valid, undefined);
    const view = Status.describe(controller, { lastPreview: {
        projectPath: path.resolve('author'), sourceMap: 1, state: 'closed' } });
    assert.match(view.summary, /未检查/);
    assert.doesNotMatch(view.lines.join('\n'), /target error|old.lua|与导出不同/);
    assert.match(view.lines.join('\n'), /demo_field/);
});

test('a previous project refresh cannot hide or enable the newly mounted status panel', async t => {
    const previous = { document: globalThis.document, window: globalThis.window, bridge: globalThis.IronmoonDefoldBridge };
    const button = {}, summary = {}, body = {}, panel = { hidden: true,
        querySelector: selector => selector === 'summary' ? summary : selector === 'button' ? button : body };
    const pending = [];
    globalThis.document = { getElementById: () => panel };
    globalThis.window = {};
    globalThis.IronmoonDefoldBridge = { validate: () => new Promise(resolve => pending.push(resolve)) };
    t.after(() => {
        Status.unmount();
        globalThis.document = previous.document; globalThis.window = previous.window;
        globalThis.IronmoonDefoldBridge = previous.bridge;
    });
    const controller = { currentProject: { path: 'first' } };
    Status.mount(controller);
    controller.currentProject = { path: 'second' };
    Status.mount(controller);
    pending[0](true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(panel.hidden, false);
    assert.equal(button.disabled, true);
    pending[1](true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(button.disabled, false);
    assert.match(summary.textContent, /未检查/);
});

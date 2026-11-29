'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const Bridge = require('../src/ironmoon/DefoldBridge.js');

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-route-clipboard-'));
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const projects = ['source', 'target'].map(name => {
        const directory = path.join(root, name);
        fs.mkdirSync(directory);
        fs.writeFileSync(path.join(directory, 'ironmoon.project.json'), '{"version":1,"id":"qa"}');
        return { path: directory };
    });
    let shared;
    const alerts = [];
    const absolute = path.join(__dirname, '../src/event/commands/SetMovementRouteEditor.js');
    const Editor = vm.runInNewContext(fs.readFileSync(absolute, 'utf8') + '\nSetMovementRouteEditor', {
        require: createRequire(absolute), IronmoonDefoldBridge: Bridge,
        RRDialog: { alert: message => alerts.push(message) },
        ReactorClipboard: {
            write(type, payload) { shared = { type, payload: structuredClone(payload) }; },
            async read() { return shared; },
        },
    });
    const controller = (project, map) => ({ currentProject: project, tilemapManager: { currentMap: { id: map } } });
    const make = (project, map) => {
        const editor = new Editor({}, controller(project, map));
        editor.moveRoute = { repeat: false, wait: false, list: [{ code: 0, parameters: [] }] };
        editor.refreshCommandList = () => {};
        return editor;
    };
    return { projects, source: make(projects[0], 1), target: make(projects[1], 2),
        alerts, shared: () => shared, setShared: value => { shared = value; } };
}

test('route copies carry their author project and foreign switches cannot alter the target draft', async t => {
    const f = fixture(t);
    f.source.moveRoute.list.unshift({ code: 27, parameters: [1] });
    f.source.selectedIndices = new Set([0]);
    const before = JSON.stringify(f.target.moveRoute);
    f.source.copySelected();
    assert.equal(f.shared().payload.context.project, f.projects[0].path);
    await f.target.pasteClipboard();
    assert.equal(JSON.stringify(f.target.moveRoute), before);
    assert.match(f.alerts[0], /跨工程|原工程/);
    assert.equal(f.target.selectedIndices.size, 0);
});

test('switch routes copy within one project across maps, while independent commands copy across projects', async t => {
    const f = fixture(t);
    f.source.moveRoute.list.unshift({ code: 28, parameters: [1] });
    f.source.selectedIndices = new Set([0]);
    f.source.copySelected();
    f.target.projectController.currentProject = f.projects[0];
    await f.target.pasteClipboard();
    assert.equal(f.target.moveRoute.list[0].code, 28);
    assert.equal(f.alerts.length, 0);
    f.source.moveRoute.list[0] = { code: 15, parameters: [30] };
    f.source.copySelected();
    f.target.projectController.currentProject = f.projects[1];
    f.target.selectedIndices.clear();
    await f.target.pasteClipboard();
    assert.equal(f.target.moveRoute.list[1].code, 15);
});

test('legacy route clipboard without a source cannot smuggle a switch but keeps independent steps usable', async t => {
    const f = fixture(t);
    f.setShared({ payload: { commands: [{ code: 27, parameters: [1] }] } });
    await f.target.pasteClipboard();
    assert.equal(f.target.moveRoute.list.length, 1);
    assert.equal(f.alerts.length, 1);
    f.setShared({ payload: { commands: [{ code: 16, parameters: [] }] } });
    await f.target.pasteClipboard();
    assert.equal(f.target.moveRoute.list[0].code, 16);
});

test('an asynchronous route paste cannot write into a project changed while reading the clipboard', async t => {
    const f = fixture(t);
    f.source.moveRoute.list.unshift({ code: 15, parameters: [30] });
    f.source.selectedIndices = new Set([0]);
    f.source.copySelected();
    const pending = f.target.pasteClipboard();
    f.target.projectController.currentProject = f.projects[0];
    await pending;
    assert.equal(f.target.moveRoute.list.length, 1);
});

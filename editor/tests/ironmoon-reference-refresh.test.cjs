const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const Content = require('../src/ironmoon/ContentEditor.js');
const Authoring = require('../src/ironmoon/Authoring.js');
const report = () => ({ version: 1, references: Object.fromEntries(
    ['actors', 'items', 'weapons', 'armors', 'troops'].map(type => [type, []])) });
test('refresh replaces only the live catalog, not bindings, labels or unsaved author data', async () => {
    const bindings = { items: { 1: 'heal' } }, draft = { id: 1, name: '作者原句', note: '未保存的备注' };
    const controller = { currentProject: { path: 'author' }, ironmoonProfile: {
        fixed_bindings: bindings, bindings, commands: [126, 301], references: { items: [] },
    }, draft };
    const fresh = report(); fresh.references.items = [{ id: 'heal', name: '药', source: { file: 'main/world/items.lua', line: 6 } }];
    assert.equal(await Bridge.refreshReferences(controller, { inspectCatalog: async () => fresh }), true);
    assert.equal(controller.ironmoonProfile.fixed_bindings, bindings);
    assert.equal(controller.ironmoonProfile.bindings, bindings);
    assert.deepEqual(controller.ironmoonProfile.commands, [126, 301]);
    assert.deepEqual(draft, { id: 1, name: '作者原句', note: '未保存的备注' });
    assert.equal(controller.ironmoonProfile.references.items[0].source.line, 6);
});
test('a late catalog response cannot apply to another project or replace a newer refresh', async () => {
    const controller = { currentProject: { path: 'first' }, ironmoonProfile: { references: { items: [] } } };
    let finish;
    const pending = Bridge.refreshReferences(controller, { inspectCatalog: () => new Promise(resolve => { finish = resolve; }) });
    const fresh = report(); fresh.references.items = [{ id: 'newest', name: 'newest' }];
    assert.equal(await Bridge.refreshReferences(controller, { inspectCatalog: async () => fresh }), true);
    finish(report());
    assert.equal(await pending, false);
    assert.equal(controller.ironmoonProfile.references.items[0].id, 'newest');
    const next = Bridge.refreshReferences(controller, { inspectCatalog: () => new Promise(resolve => { finish = resolve; }) });
    controller.currentProject = { path: 'other' };
    finish(report());
    assert.equal(await next, false);
});
test('malformed catalog identities and source paths cannot replace a working catalog', async () => {
    const profile = { references: { items: [{ id: 'heal', name: '药' }] } };
    const controller = { currentProject: { path: 'author' }, ironmoonProfile: profile };
    for (const entries of [[{ id: 'heal', name: '药' }, { id: 'heal', name: '重复' }],
        [{ id: 'heal', name: '药', source: { file: '../outside.lua' } }]]) {
        const fresh = report(); fresh.references.items = entries;
        await assert.rejects(() => Bridge.refreshReferences(controller, { inspectCatalog: async () => fresh }), /Invalid game reference/);
        assert.equal(controller.ironmoonProfile, profile);
    }
});
test('a removed reference remains selected and visible instead of silently rebinding', t => {
    const previous = globalThis.document;
    globalThis.document = { createElement: () => ({}) };
    t.after(() => { globalThis.document = previous; });
    const input = { options: [], append(option) { this.options.push(option); }, value: 'retired' };
    const editor = new Content({ databaseManager: {} });
    editor.choices(input, [['', '请选择'], ['heal', '药']], 'retired');
    assert.equal(input.value, 'retired');
    assert.equal(input.options.at(-1).textContent, '未映射：retired');
});
test('refresh commits the focused note in place and preserves its text and selected identity', async t => {
    const previous = { document: globalThis.document, authoring: globalThis.IronmoonAuthoring }, nodes = [];
    const node = () => {
        const value = { style: {}, children: [], handlers: {}, isConnected: true,
            append(...items) { this.children.push(...items); }, setAttribute() {},
            addEventListener(type, handler) { this.handlers[type] = handler; } };
        nodes.push(value); return value;
    };
    globalThis.document = { createElement: node, activeElement: null };
    globalThis.IronmoonAuthoring = Authoring;
    t.after(() => { globalThis.document = previous.document; globalThis.IronmoonAuthoring = previous.authoring; });
    const entry = { id: 7, name: '作者列表名', note: '<ironmoon>{"ref":"heal"}</ironmoon>' };
    const profile = { references: { items: [{ id: 'heal', name: '药' }] }, fixed_bindings: {} }, fields = {};
    const editor = new Content({ databaseManager: {}, callbacks: {
        getIronmoonProfile: () => profile,
        refreshIronmoonReferences: async () => {
            profile.references.items.push({ id: 'new_item', name: '新物品' }); return true;
        },
    } });
    editor.form = node;
    editor.field = (_form, label, value, write) => fields[label] = { value, write, append() {} };
    editor.show({}, entry, 'items');
    const generation = editor.viewGeneration;
    globalThis.document.activeElement = { blur() { fields['备注'].write('未保存的作者原句'); } };
    await nodes.find(value => value.textContent === '刷新游戏引用').handlers.click();
    assert.equal(editor.viewGeneration, generation, 'refresh does not replace the form or eat the click on note blur');
    assert.equal(entry.id, 7);
    assert.equal(entry.name, '作者列表名');
    assert.equal(entry.note, '未保存的作者原句\n<ironmoon>{"ref":"heal"}</ironmoon>');
    assert.equal(fields['引用游戏内容'].value, 'heal');
    assert.equal(profile.references.items.at(-1).id, 'new_item');
});
test('correcting an invalid note restores the existing picker without replacing the form or draft', t => {
    const previous = { document: globalThis.document, authoring: globalThis.IronmoonAuthoring }, nodes = [];
    const node = () => {
        const value = { style: {}, children: [], handlers: {}, isConnected: true,
            append(...items) { this.children.push(...items); }, setAttribute() {},
            addEventListener(type, handler) { this.handlers[type] = handler; } };
        nodes.push(value); return value;
    };
    globalThis.document = { createElement: node };
    globalThis.IronmoonAuthoring = Authoring;
    t.after(() => { globalThis.document = previous.document; globalThis.IronmoonAuthoring = previous.authoring; });
    const entry = { id: 7, name: '作者列表名', note: '<ironmoon>{ broken }</ironmoon>' };
    const profile = { references: { items: [{ id: 'heal', name: '药',
        source: { file: 'main/world/items.lua', line: 6 } }] }, fixed_bindings: {} }, fields = {};
    const editor = new Content({ databaseManager: {}, callbacks: {
        getIronmoonProfile: () => profile, locateIronmoonSource() {},
    } });
    editor.form = node;
    editor.field = (_form, label, value, write) => fields[label] = { value, write, append() {} };
    editor.show({}, entry, 'items');
    const generation = editor.viewGeneration, input = fields['引用游戏内容'];
    assert.ok(input, 'invalid metadata still leaves a recoverable picker in the form');
    assert.equal(input.disabled, true);
    fields['旧引用数据'].write('作者原句\n<ironmoon>{"ref":"heal","keep":"保留"}</ironmoon>');
    assert.equal(editor.viewGeneration, generation);
    assert.equal(fields['引用游戏内容'], input);
    assert.equal(input.disabled, false);
    assert.equal(input.value, 'heal');
    assert.equal(nodes.find(value => value.textContent === '定位来源文件').disabled, false);
    assert.equal(entry.note, '作者原句\n<ironmoon>{"ref":"heal","keep":"保留"}</ironmoon>');
    for (const ref of [{}, 0, false, null]) {
        const invalid = '<ironmoon>' + JSON.stringify({ ref }) + '</ironmoon>';
        fields['旧引用数据'].write(invalid);
        assert.equal(input.disabled, true);
        assert.equal(nodes.find(value => value.textContent === '定位来源文件').disabled, true);
        assert.equal(entry.note, invalid, 'invalid author text is not silently repaired');
    }
});
test('refresh flushes the input in the form native document, not a stale host-document focus', async t => {
    const previous = { document: globalThis.document, authoring: globalThis.IronmoonAuthoring }, nodes = [];
    const node = () => {
        const value = { style: {}, children: [], handlers: {}, isConnected: true,
            append(...items) { this.children.push(...items); }, setAttribute() {},
            addEventListener(type, handler) { this.handlers[type] = handler; } };
        nodes.push(value); return value;
    };
    let hostBlurred = false, nativeBlurred = false;
    globalThis.document = { createElement: node, activeElement: { blur() { hostBlurred = true; } } };
    globalThis.IronmoonAuthoring = Authoring;
    t.after(() => { globalThis.document = previous.document; globalThis.IronmoonAuthoring = previous.authoring; });
    const entry = { id: 1, name: '作者列表名', note: '<ironmoon>{"ref":"heal"}</ironmoon>' };
    const profile = { references: { items: [{ id: 'heal', name: '药' }] }, fixed_bindings: {} }, fields = {};
    const editor = new Content({ databaseManager: {}, callbacks: {
        getIronmoonProfile: () => profile, refreshIronmoonReferences: async () => true,
    } });
    editor.form = () => Object.assign(node(), { ownerDocument: { activeElement: { blur() {
        nativeBlurred = true;
        fields['备注'].write('浮动窗口未保存文字');
    } } } });
    editor.field = (_form, label, value, write) => fields[label] = { value, write, append() {} };
    editor.show({}, entry, 'items');
    await nodes.find(value => value.textContent === '刷新游戏引用').handlers.click();
    assert.equal(nativeBlurred, true);
    assert.equal(hostBlurred, false);
    assert.equal(entry.note, '浮动窗口未保存文字\n<ironmoon>{"ref":"heal"}</ironmoon>');
});
test('source lookup selects only an existing Lua file inside the configured game', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-source-lookup-'));
    t.after(() => { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true }); });
    const game = path.join(root, 'game'), author = path.join(root, 'author');
    fs.mkdirSync(path.join(game, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(game, 'main/world'), { recursive: true });
    fs.mkdirSync(author);
    fs.writeFileSync(path.join(game, 'game.project'), '');
    fs.writeFileSync(path.join(game, 'tools/run_reactor_map.ps1'), '');
    const file = path.join(game, 'main/world/items.lua'); fs.writeFileSync(file, 'return {}');
    fs.writeFileSync(path.join(author, 'ironmoon.project.json'), JSON.stringify({ version: 1, id: 'qa',
        qaNamespace: 'source_qa', defoldRoot: game }));
    const opened = [], shell = { showItemInFolder: value => opened.push(value) };
    assert.equal(Bridge.locateSource(author, { file: 'main/world/items.lua', line: 1 }, { shell }), file);
    assert.deepEqual(opened, [file]);
    assert.throws(() => Bridge.locateSource(author, { file: 'main/../../outside.lua' }, { shell }), /Invalid Lua/);
    assert.throws(() => Bridge.locateSource(author, { file: 'main/missing.lua' }, { shell }), /ENOENT/);
});

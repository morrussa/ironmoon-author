const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const Bridge = require('../src/ironmoon/DefoldBridge.js');

test('map zoom reference uses the connected game settings and map fallback without DPI',()=>{
    assert.equal(Bridge.worldZoomSetting('\uFEFF[display]\nzoom=7\n[world]\nzoom = 2\n'),2);
    assert.equal(Bridge.worldZoomSetting('[world]\nzoom=2.8 ; comment\n'),2);
    assert.equal(Bridge.worldZoomSetting('[world]\nzoom=9\n'),3);
    assert.equal(Bridge.worldZoomSetting('[world]\nzoom=-2\n'),0);
    assert.equal(Bridge.worldZoomSetting('[project]\ntitle=zoom=2\n'),0);
    const profile={capabilities:{world_zoom:2}},map={ironmoon:{exploration_zoom:3}};
    assert.equal(Bridge.mapZoomReference(profile,map),2);
    assert.equal(Bridge.mapZoomReference({capabilities:{world_zoom:0}},map),3);
    assert.equal(Bridge.mapZoomReference({capabilities:{world_zoom:0}},{note:'<ironmoon>{"exploration_zoom":1}</ironmoon>'}),1);
    assert.equal(Bridge.mapZoomReference({capabilities:{world_zoom:0}},{}),2);
    assert.equal(Bridge.mapZoomReference(null,map),1);
});

test('identities survive rename and page reordering, while copied events get new identities', async () => {
    const previous = { events: [null, { id: 1, ironmoonId: 'original' }] };
    const map = { events: [null,
        { id: 2, ironmoonId: 'original', pages: [{ ironmoonId: 'second' }, { ironmoonId: 'first' }] },
        { id: 1, ironmoonId: 'original', name: 'Renamed', pages: [{ ironmoonId: 'second' }, { ironmoonId: 'first' }] }] };
    await Bridge.copyEvent(map.events[1]);
    Bridge.ensureIdentities(map);
    assert.equal(map.events[2].ironmoonId, 'original');
    assert.notEqual(map.events[1].ironmoonId, 'original');
    assert.deepEqual(map.events[2].pages.map(page => page.ironmoonId), ['second', 'first']);
});
test('new event and page identities are stable before and after every save', () => {
    const map = { events: [{ id: 1, pages: [{}] }] };
    Bridge.initializeEvent(map.events[0]);
    Bridge.ensureIdentities(map);
    const first = JSON.stringify(map);
    Bridge.ensureIdentities(map);
    assert.equal(JSON.stringify(map), first);
});
test('duplicate page identities are rejected instead of changing save identity silently', () => {
    assert.throws(() => Bridge.ensureIdentities({ events: [
        { id: 1, ironmoonId: 'one', pages: [{ ironmoonId: 'same' }, { ironmoonId: 'same' }] }] }), /duplicate/i);
});
function files(config) {
    return { existsSync: name => !name.endsWith('.lua'), readFileSync: () => JSON.stringify(config) };
}
function config() {
    return { version: 1, id: 'demo', defoldRoot: path.resolve('game'), qaNamespace: 'reactor_map_qa',
        output: 'maps/reactor_generated' };
}
test('relative game paths resolve against the author project in each checkout', () => {
    const settings = { ...config(), defoldRoot: '../..' };
    const fileSystem = {
        existsSync: name => !name.endsWith('.lua') && !name.endsWith(path.join('.ironmoon', 'local.json')),
        readFileSync: () => JSON.stringify(settings)
    };
    for (const checkout of ['first checkout', '另一工作区']) {
        const author = path.resolve(checkout, 'maps', 'chapter');
        assert.equal(Bridge.readConfig(author, fileSystem, path).defoldRoot, path.resolve(checkout));
    }
});
test('machine-local paths override the shared project without rewriting it', () => {
    const settings = { ...config(), defoldRoot: '../..' };
    const fileSystem = {
        existsSync: name => !name.endsWith('.lua'),
        readFileSync: name => JSON.stringify(name.endsWith(path.join('.ironmoon', 'local.json'))
            ? { defoldRoot: path.resolve('local checkout') } : settings)
    };
    assert.equal(Bridge.readConfig(path.resolve('external author'), fileSystem, path).defoldRoot,
        path.resolve('local checkout'));
    assert.equal(settings.defoldRoot, '../..');
});
test('the troop picker uses battle capabilities rather than map commands', () => {
    const controller = { ironmoonProfile: { commands: [101, 357], battle_commands: [121, 331] } };
    const context = { window: { reactor: { projectController: controller } },
        IronmoonDefoldBridge: { forController: () => true } };
    const source = fs.readFileSync(path.join(__dirname, '../src/event/EventCommandPicker.js'), 'utf8');
    vm.runInNewContext(source + '\nthis.Picker = EventCommandPicker;', context);
    const picker = new context.Picker();
    assert.equal(picker._available({ code: 101 }), true);
    assert.equal(picker._available({ code: 331 }), false);
    picker.ironmoonContext = 'battle';
    assert.equal(picker._available({ code: 101 }), false);
    assert.equal(picker._available({ code: 331 }), true);
});
test('invalid namespaces and output paths cannot become a launch command', () => {
    for (const changed of [{ qaNamespace: 'bad name' }, { output: '../outside' }, { id: 'x;whoami' },
        { authoringMode: 'full-rpg' }, { authoringMode: 'legacy_database' }]) {
        assert.throws(() => Bridge.readConfig('author', files({ ...config(), ...changed }), path), /Invalid/);
    }
});
test('Defold launch uses explicit arguments, no shell, and a scoped child process', () => {
    const calls = [], manager = {}, child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 321;
    const dependencies = { fs: files(config()), path, platform: 'win32',
        spawn: (...args) => { calls.push(args); return child; } };
    assert.equal(Bridge.launch(manager, 'author path', 2, null, dependencies), true);
    assert.equal(calls[0][0], 'pwsh.exe');
    assert.equal(calls[0][2].shell, false);
    assert.equal(calls[0][2].windowsHide, true);
    assert.equal(calls[0][1].at(-1), 'reactor_map_qa');
    assert.equal(manager.playtestProcess, child);
    child.kill();
    assert.deepEqual(calls[1][1], ['/PID', '321', '/T', '/F']);
    child.emit('close', 0);
    assert.equal(manager.playtestProcess, null);
});
test('build failures are visible and do not claim a successful game launch', () => {
    const manager = {}, child = new EventEmitter(), notes = [];
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    Bridge.launch(manager, 'author', 1, { showMapNote: message => notes.push(message) },
        { fs: files(config()), path, platform: 'linux', spawn: () => child });
    child.stderr.emit('data', 'Map001.json/event 2: unsupported command');
    child.emit('close', 1);
    assert.match(manager.lastLaunchError, /unsupported command/);
    assert.equal(manager.playtestProcess, null);
    assert.ok(notes.some(note => note.includes('failed')));
});
test('a named history stays attached to its preview after pending launch options are cleared',()=>{
    const manager={authorScenario:'after'},child=new EventEmitter();
    child.stdout=new EventEmitter();child.stderr=new EventEmitter();
    assert.equal(Bridge.launch(manager,'author',2,null,{fs:files(config()),path,platform:'linux',spawn:()=>child}),true);
    assert.equal(manager.authorScenario,null);
    assert.equal(manager.lastPreview.scenario,'after');
});
test('direct event testing passes only a bounded local request identity to the runner',()=>{
    const calls=[],manager={authorEventTest:'event-test-1'},child=new EventEmitter();
    child.stdout=new EventEmitter();child.stderr=new EventEmitter();
    const dependencies={fs:files(config()),path,platform:'linux',spawn:(...args)=>{calls.push(args);return child;}};
    assert.equal(Bridge.launch(manager,'author',1,null,dependencies),true);
    assert.deepEqual(calls[0][1].slice(-2),['-EventTest','event-test-1']);
    assert.equal(manager.authorEventTest,null);assert.equal(manager.lastPreview.eventTest,'event-test-1');
    assert.equal(Bridge.launch({authorEventTest:'../other'},'author',1,null,dependencies),false);
    assert.equal(calls.length,1);
});
test('local playtest identifies the selected map and does not claim to publish exports or change the default entry', () => {
    const manager = {}, child = new EventEmitter(), notes = [];
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    assert.equal(Bridge.launch(manager, 'author', 5, { showMapNote: message => notes.push(message) },
        { fs: files(config()), path, platform: 'linux', spawn: () => child }), true);
    assert.match(notes[0], /map #5/);
    assert.match(notes[0], /isolated copy of the current game workspace/);
    assert.match(notes[0], /shipped exports and the default entry are unchanged/i);
    child.emit('close', 0);
    assert.match(notes.at(-1), /closed.*exports and the default entry are unchanged/);
});

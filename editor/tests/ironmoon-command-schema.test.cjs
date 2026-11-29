const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const Bridge = require('../src/ironmoon/DefoldBridge.js');
const game = require('./helpers/scene-game.cjs').root;

test('real game schema opens and serializes existing 357 commands without parsing annotations', async () => {
    const profile = JSON.parse(execFileSync('python', ['-I', '-B', '-X', 'utf8',
        'tools/import_rpgmaker_maps.py', '--project', 'maps/reactor_lua_demo', '--editor-profile'],
        { cwd: game, windowsHide: true, encoding: 'utf8' }));
    const project = { path: path.join(game, 'maps/reactor_lua_demo') };
    const context = { console, IronmoonDefoldBridge: { isProject: () => true,
        inspect: async () => profile, commandDefinitions: report => Bridge.commandDefinitions(report) } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/commands/PluginCommandEditor.js'), 'utf8')
        + '\nthis.Editor = PluginCommandEditor;', context);
    const editor = Object.create(context.Editor.prototype);
    editor.projectController = { getCurrentProject: () => project };
    editor.parsePluginCommands = () => { throw new Error('annotation parser must not run'); };
    await editor.loadAvailablePlugins();
    const grant = editor.pluginCommands.Ironmoon.find(command => command.name === 'grant');
    assert.ok(grant.args[0].values.includes('demo_cache'));
    editor.commandName = 'objective';
    editor.selectedCommand = editor.pluginCommands.Ironmoon.find(command => command.name === 'objective');
    editor.args = { text: '作者原句\n@arg literal */' };
    editor.existingArgumentCommands = [];
    const row = JSON.parse(JSON.stringify(editor.buildCommand()[0]));
    assert.equal(row.code, 357);
    assert.equal(row.parameters[0], 'Ironmoon');
    assert.equal(row.parameters[1], 'objective');
    assert.equal(row.parameters[3].text, editor.args.text);
    assert.equal(profile.plugin_source, undefined);
    const cg=profile.command_schema.commands.find(c=>c.name==='cg_text').args.find(a=>a.name==='cg');
    assert.equal(cg.type,'select');
    if (require('./helpers/scene-game.cjs').external) {
        assert.ok(cg.values.includes('hero_portrait'));
        assert.equal(profile.picture_assets.hero_portrait.source,'/assets/ui/world/portrait/flat.png');
        assert.equal(profile.picture_assets.hero_portrait.width,576);
        assert.equal(profile.sound_assets.magic.source,'/assets/audio/battle/hit_magic.wav');
    } else {
        assert.deepEqual(profile.picture_assets, {});
        assert.deepEqual(profile.sound_assets, {});
        assert.equal(profile.capabilities.playtest, false);
    }
});

test('unsupported schema versions and duplicate commands fail explicitly', () => {
    assert.throws(() => Bridge.commandDefinitions({ command_schema: { version: 2, commands: [] } }), /版本/);
    const command = { name: 'objective', text: '目标', args: [] };
    assert.throws(() => Bridge.commandDefinitions({ command_schema: { version: 1, commands: [command, command] } }), /schema/);
});

test('game-declared portrait reset survives form serialization and native validation', async () => {
    const backend = (method, params = {}) => {
        const response = JSON.parse(execFileSync(process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
            [path.resolve(__dirname, '../../tools/backend_cli.lua'), '--game-root', game, '--request'],
            {input: JSON.stringify({id: 1, version: 1, method, params}), encoding: 'utf8', windowsHide: true}));
        assert.equal(response.ok, true, JSON.stringify(response.error));
        return response.result;
    };
    const project = path.join(game, 'maps/reactor_lua_demo');
    const profile = backend('profile', {project});
    const definition = profile.command_schema.commands.find(command => command.name === 'portrait');
    const literals = backend('schema').plugins.portrait.ref_literals.expression;
    assert.ok(literals.includes('reset'));
    assert.ok(definition.args.find(arg => arg.name === 'expression').values.includes('reset'));
    const context = {console};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/commands/PluginCommandEditor.js'), 'utf8')
        + '\nthis.Editor = PluginCommandEditor;', context);
    const editor = Object.create(context.Editor.prototype);
    editor.pluginName = 'Ironmoon';
    editor.commandName = 'portrait';
    editor.commandText = definition.text;
    editor.selectedCommand = definition;
    editor.args = {speaker: 'Example traveler', expression: 'reset'};
    editor.existingArgumentCommands = [];
    const rows = JSON.parse(JSON.stringify(editor.buildCommand()));
    const document = backend('source', {project});
    document.maps['1'].events[1].pages[0].list = [...rows, {code: 0, indent: 0, parameters: []}];
    assert.equal(backend('author.build', {document}).validation.ok, true);
});

test('command discovery still opens when a saved map is syntactically broken', () => {
    const os = require('node:os');
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-profile-'));
    try {
        fs.mkdirSync(path.join(project, 'data'));
        fs.writeFileSync(path.join(project, 'ironmoon.project.lua'), 'return {version=1,id="profile_qa"}\n');
        fs.writeFileSync(path.join(project, 'data/Map001.lua'), 'return { broken =');
        const broken = fs.readFileSync(path.join(project, 'data/Map001.lua'));
        const result = JSON.parse(execFileSync(process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
            [path.resolve(__dirname, '../../tools/backend_cli.lua'), '--game-root', game, '--request'],
            {input: JSON.stringify({id: 1, method: 'profile', params: {project}}), encoding: 'utf8', windowsHide: true}));
        assert.equal(result.ok, true, JSON.stringify(result.error));
        assert.ok(result.result.commands.includes(101));
        assert.ok(result.result.command_schema.commands.some(command => command.name === 'portrait'));
        assert.deepEqual(fs.readFileSync(path.join(project, 'data/Map001.lua')), broken);
    } finally {
        fs.rmSync(project, {recursive: true, force: true});
    }
});

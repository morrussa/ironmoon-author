'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const dom = require('./helpers/mini-dom.cjs');
const Bridge = require('../src/ironmoon/DefoldBridge.js');

function editor() {
    const context = dom.createContext({ IronmoonDefoldBridge: Bridge });
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/commands/PluginCommandEditor.js'), 'utf8')
        + '\nthis.Editor = PluginCommandEditor;', context);
    const instance = new context.Editor({}, {});
    instance.pluginName = 'Ironmoon';
    return instance;
}

test('picture controls convert top-origin coordinates and opacity without rewriting untouched values',()=>{
    const form=editor();form.commandName='picture';form.args={y:'301.125',opacity:'0.5',width:'576',height:'800'};
    form.projectController={ironmoonProfile:{capabilities:{screen_height:832}}};
    const schema=name=>({name,type:'number',default:'0',min:null,max:null,decimals:3});
    const y=form.createArgumentInput(schema('y')).querySelector('input');
    const opacity=form.createArgumentInput(schema('opacity')).querySelector('input');
    assert.equal(y.value,'530.875');assert.equal(opacity.value,'128');
    assert.equal(form.args.y,'301.125');assert.equal(form.args.opacity,'0.5');
    y.value='100';y.fire('input');opacity.value='255';opacity.fire('input');
    assert.equal(form.args.y,'732');assert.equal(form.args.opacity,'1');
    assert.equal(form.args.width,'576');assert.equal(form.args.height,'800');
});
test('presentation audio uses percentages while untouched values and native arguments remain precise', () => {
    const form = editor(); form.commandName = 'audio';
    form.args = {gain:'0.625', pan:'-0.375', speed:'1.125'};
    const before = {...form.args};
    for (const [name, value] of [['gain','62.5'],['pan','-37.5'],['speed','112.5']]) {
        const input = form.createArgumentInput({name, type:'number', min:null, max:null, decimals:3}).querySelector('input');
        assert.equal(input.value, value);
        assert.equal(form.args[name], before[name]);
        input.value = name === 'gain' ? '25' : name === 'pan' ? '-50' : '75';
        input.fire('input');
    }
    assert.deepEqual({...form.args}, {gain:'0.25', pan:'-0.5', speed:'0.75'});
});

test('opening an empty actor target shows and serializes the same real player identity', () => {
    for (const command of ['camera', 'actor_action']) {
        const form = editor();
        form.commandName = command;
        for (const target of [undefined, '', 'player', 'missing_npc']) {
            form.args = { target };
            const field = form.createArgumentInput({ name: 'target', type: 'string', default: 'player' });
            const select = field.querySelector('select');
            const expected = target || 'player';
            assert.equal(select.value, expected);
            assert.equal(form.buildCommand()[0].parameters[3].target, expected);
            const choices = Bridge.targetChoices({}, target);
            assert.equal(choices.some(([value]) => value === ''), false);
            assert.equal(choices.filter(([value]) => value === expected).length, 1);
        }
    }
});

test('choice layout stays intact until its unsupported legacy settings are explicitly replaced', () => {
    const context = dom.createContext({ IronmoonAuthoring: {}, RRDialog: { alert() {} } });
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/commands/ShowChoicesCommandEditor.js'), 'utf8')
        + '\nthis.Editor = ShowChoicesCommandEditor;', context);
    const form = new context.Editor({}, {});
    form.choices = ['询问', '离开'];
    form.positionType = 0;
    form.background = 1;
    form.renderContent = () => {};
    const settings = form.createSettingsSection();
    assert.equal(settings.querySelectorAll('select').length, 2);
    assert.equal(form.buildCommands(), null);
    assert.equal(form.positionType, 0);
    settings.querySelector('button').click();
    assert.equal(form.buildCommands()[0].parameters[3], 2);
    assert.equal(form.buildCommands()[0].parameters[4], 0);
    assert.deepEqual(Array.from(form.choices), ['询问', '离开']);
});

test('supported command filtering removes empty categories and retired extension tabs', () => {
    const context = dom.createContext({ IronmoonDefoldBridge: { forController: () => true } });
    context.reactor = { projectController: { ironmoonProfile: { commands: [101, 102, 205, 357] } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/EventCommandPicker.js'), 'utf8')
        + '\nthis.Picker = EventCommandPicker;', context);
    const picker = new context.Picker();
    assert.equal(picker.availableTabs().includes('tab4'), false);
    for (const tab of picker.availableTabs()) for (const column of picker.availableColumns(tab)) {
        assert.ok(column.sections.length);
        assert.ok(column.sections.every(section => section.commands.length));
    }
    assert.equal(picker.matches('3D').length, 0);
});

test('searching camera opens its own form and inserts the chosen operation inside a branch', () => {
    const command = { name: 'camera', text: '镜头演出', args: [
        { name: 'target', text: '目标', type: 'string', default: 'player', options: [], values: [] }
    ] };
    const controller = { ironmoonProfile: { commands: [357],
        command_schema: { version: 1, commands: [
            { name: 'cg_text', text: '显示演出文字', args: [] }, command] } } };
    const context = dom.createContext({ IronmoonDefoldBridge: {
        forController: () => true, commandDefinitions: profile => Bridge.commandDefinitions(profile) } });
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/EventCommandPicker.js'), 'utf8')
        + '\nthis.Picker = EventCommandPicker;', context);
    const picker = new context.Picker(controller);
    const chosen = picker.matches('镜头')[0].commands[0];
    assert.equal(chosen.ironmoon, 'camera');
    assert.equal(picker.matches('camera')[0].commands[0].ironmoon, 'camera');
    assert.equal(picker.availableTabs().includes('tab4'), false);
    assert.equal(picker.availableTabs().includes('tab5'), false);
    assert.ok(picker.availableColumns('tab2').some(column=>column.sections.some(section=>
        section.commands.some(command=>command.ironmoon==='camera'))));
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/event/EventCommandList.js'), 'utf8')
        + '\nthis.List = EventCommandList;', context);
    const page = { list: [{ code: 102, indent: 0, parameters: [['问路'], -1, 0, 2, 0] },
        { code: 402, indent: 0, parameters: [0, '问路'] }, { code: 0, indent: 1, parameters: [] },
        { code: 404, indent: 0, parameters: [] }, { code: 0, indent: 0, parameters: [] }] };
    const form = editor();
    form.pluginCommands = { Ironmoon: [command] };
    const list = Object.assign(Object.create(context.List.prototype), {
        selectedIndices: [2], expandedPluginCommands: new Set(), _reactorCommandEditor: () => null,
        commandPicker: { show: callback => callback(chosen) }, refreshCommandList() {},
        pluginCommandEditor: { show: (_row, callback, options) => {
            form.chooseCommand(options.commandName);
            callback(form.buildCommand());
        } }
    });
    list.newCommand(page, 0);
    assert.equal(page.list[2].indent, 1);
    assert.equal(page.list[2].parameters[1], 'camera');
    assert.equal(page.list[2].parameters[3].target, 'player');
    assert.equal(list.expandedPluginCommands.size, 0);
});

test('camera mode changes preserve draft coordinates while hiding irrelevant fields and summarizing the action', () => {
    const { execFileSync } = require('node:child_process');
    const profile = JSON.parse(execFileSync('python', ['-I', '-B', '-X', 'utf8',
        'tools/import_rpgmaker_maps.py', '--project', 'maps/reactor_lua_demo', '--editor-profile'],
        { cwd: require('./helpers/scene-game.cjs').root, windowsHide: true, encoding: 'utf8' }));
    const command = Bridge.commandDefinitions(profile).find(value => value.name === 'camera');
    const form = editor();
    form.pluginCommands = { Ironmoon: [command] };
    form.chooseCommand('camera');
    form.args.x = '7';
    form.args.y = '8';
    const fields = () => command.args.filter(arg => Bridge.argumentVisible(arg, form.args)).map(arg => arg.name);
    assert.ok(fields().includes('target'));
    assert.ok(!fields().includes('x') && !fields().includes('strength'));
    let redraws = 0;
    form.renderContent = () => { redraws++; };
    const mode = form.createArgumentInput(command.args.find(arg => arg.name === 'mode')).querySelector('select');
    mode.value = 'pan'; mode.fire('change');
    assert.equal(redraws, 1);
    assert.ok(fields().includes('x') && !fields().includes('target'));
    mode.value = 'shake'; mode.fire('change');
    assert.ok(fields().includes('strength') && !fields().includes('zoom'));
    const wait = form.createArgumentInput(command.args.find(arg => arg.name === 'wait')).querySelector('input');
    wait.checked = true; wait.fire('change');
    assert.equal(form.args.wait, 'true');
    mode.value = 'focus'; mode.fire('change');
    assert.equal(form.buildCommand()[0].parameters[3].x, '7');
    assert.equal(form.buildCommand()[0].parameters[3].y, '8');
    const summary = Bridge.operationSummary({ ironmoonProfile: profile }, 'camera', form.args);
    assert.match(summary.description, /聚焦角色.*玩家.*秒.*等待完成/);
    assert.doesNotMatch(summary.description, /震动|地图列|strength=|target=/);
});

test('author notes cannot change bindings and new reference names follow content only until customized', () => {
    const context = dom.createContext({ IronmoonAuthoring: require('../src/ironmoon/Authoring.js') });
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/ironmoon/ContentEditor.js'), 'utf8')
        + '\nthis.Editor = IronmoonContentEditor;', context);
    const profile = { references: { items: [{ id: 'heal', name: '回复药' }, { id: 'ether', name: '灵感李子' }] } };
    const form = new context.Editor({ databaseManager: { mutationGeneration: 0 },
        callbacks: { getIronmoonProfile: () => profile } });
    const entry = { id: 1, name: '新引用', note: '作者原话\n<ironmoon>{ "keep":7 }</ironmoon>' };
    const fields = {};
    form.field = (_parent, label, value, write) => fields[label] = { value, write, append() {} };
    form.show(dom.createElement('div'), entry, 'items');
    assert.equal(fields['备注'].value, '作者原话\n');
    fields['引用游戏内容'].write('heal');
    assert.equal(entry.name, '回复药');
    fields['引用游戏内容'].write('ether');
    assert.equal(entry.name, '灵感李子');
    fields['事件列表名称'].write('保留这个口气');
    fields['引用游戏内容'].write('heal');
    assert.equal(entry.name, '保留这个口气');
    fields['备注'].write('后来补的一句');
    assert.deepEqual(JSON.parse(JSON.stringify(form.reference(entry))), { keep: 7, ref: 'heal' });
    assert.equal(form.authorNote(entry), '后来补的一句\n');
    const before = entry.note;
    assert.equal(fields['备注'].write('<ironmoon>{"ref":"ether"}</ironmoon>'), false);
    assert.equal(entry.note, before);
    const reopened = JSON.parse(JSON.stringify(entry));
    form.show(dom.createElement('div'), reopened, 'items');
    fields['引用游戏内容'].write('ether');
    assert.equal(reopened.name, '保留这个口气');
});

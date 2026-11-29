'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createContext } = require('./helpers/mini-dom.cjs');
function fixture(name) {
    const alerts = [], picks = [], emitted = [];
    const context = createContext({ RRDialog: { alert: text => alerts.push(text) } });
    // These old forms have a static HTML close button, outside the mini DOM parser's scope.
    const make = context.document.createElement.bind(context.document);
    context.document.createElement = tag => {
        const node = make(tag), query = node.querySelector.bind(node);
        Object.defineProperty(node, 'innerHTML', { set() { node.replaceChildren(); } });
        node.querySelector = selector => query(selector) || (selector === '.close-btn' ? make('button') : null);
        return node;
    };
    const load = (file, symbol) => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8')
        + '\n' + symbol, context);
    const Picker = load('event/SwitchVariablePicker.js', 'SwitchVariablePicker');
    Picker.prototype.show = function(type, id, callback) { picks.push({type, id, callback, db: this.databaseManager}); };
    context.SwitchVariablePicker = Picker;
    const Editor = load(`event/commands/${name}.js`, name);
    const variables = Array.from({length: 152}, (_, i) => i === 101 ? '奖励数量' : `变量 ${i}`);
    const item = {id: 1, name: 'Reference'};
    const db = {data: {items: [null, item], weapons: [null, item], armors: [null, item]}, getSystem: () => ({variables})};
    const editor = new Editor(db, {});
    editor.createModal();
    editor.callback = command => emitted.push(command);
    return {editor, variables, db, picks, alerts, emitted};
}
for (const name of ['ChangeItemsEditor', 'ChangeWeaponsEditor', 'ChangeArmorsEditor']) {
    test(`${name} selects actual named variables above 100 and roundtrips the command`, () => {
        const f = fixture(name);
        f.editor.operandType = 1; f.editor.operand = 101;
        f.editor.renderContent();
        const button = f.editor.modal.querySelector('.rr-variable-reference');
        assert.match(button.textContent, /0101 奖励数量/);
        button.click();
        assert.equal(f.picks[0].db, f.db);
        assert.equal(f.picks[0].type, 'variable');
        assert.equal(f.picks[0].id, 101);
        f.picks[0].callback(151);
        assert.match(f.editor.modal.querySelector('.rr-variable-reference').textContent, /0151 变量 151/);
        f.editor.save();
        assert.equal(f.emitted[0].parameters[3], 151);
        f.editor.show(f.emitted[0], () => {});
        assert.equal(f.editor.operand, 151);
    });
    test(`${name} preserves missing numbers and checks the latest capacity before saving`, () => {
        const f = fixture(name);
        f.editor.operandType = 1; f.editor.operand = 300;
        f.editor.renderContent();
        assert.match(f.editor.modal.querySelector('.rr-variable-reference').textContent, /0300 Missing/);
        f.editor.save();
        assert.equal(f.editor.operand, 300);
        assert.equal(f.emitted.length, 0);
        f.editor.operand = 101;
        f.variables.length = 51;
        f.editor.save();
        assert.equal(f.emitted.length, 0);
        assert.equal(f.alerts.length, 2);
        f.editor.operandType = 2; f.editor.operand = 2; f.editor.operandMax = 5;
        f.editor.save();
        assert.equal(f.emitted[0].parameters[2], 2);
    });
}
test('selected high variable numbers reach the real game converter and inventory operations',
    {skip: !require('./helpers/scene-game.cjs').external && 'Requires an explicitly selected full game'}, t => {
    const game = require('./helpers/scene-game.cjs').root;
    const commands = ['ChangeItemsEditor', 'ChangeWeaponsEditor', 'ChangeArmorsEditor'].map(name => {
        const f = fixture(name);
        f.editor.operandType = 1; f.editor.operand = 101;
        f.editor.renderContent();
        f.editor.modal.querySelector('.rr-variable-reference').click();
        f.picks[0].callback(151);
        f.editor.save();
        return f.emitted[0];
    });
    const script = `
import json,sys,subprocess
from pathlib import Path
root=Path(sys.argv[1])
sys.path[:0]=[str(root/'tools'),str(root/'tests')]
from reactor_authoring_test import AuthoringTests,row
from defold_resources import lua
f=AuthoringTests();f.setUp()
try:
    config=json.loads((f.fixture.project/'ironmoon.project.json').read_text('utf-8'))
    config.update(items={'1':'heal'},weapons={'1':'trail_blade'},armors={'1':'light_charm'})
    f.fixture.write('ironmoon.project.json',config)
    system=json.loads((f.fixture.project/'data/System.json').read_text('utf-8'));system['variables']=['']*152
    f.fixture.write('data/System.json',system)
    commands=json.loads(sys.argv[2])
    source=f.event([row(122,151,151,0,0,3),row(101,'',0,0,2,''),row(401,'Before rewards'),*commands])
    built=f.convert()
    page=built.maps['reactor_test_1'][0]['events'][0]['pages'][0]
    assert page['rm_list']==source['pages'][0]['list']
    assert all(cmd['parameters'][3]==151 for cmd in page['rm_list'][3:6])
    assert page['commands']==[]
    result=subprocess.run(['luajit','tests/helpers/form_command_game.lua','rewards'],input='return '+lua(built.bundle),
        cwd=root,encoding='utf-8',capture_output=True,timeout=20)
    assert result.returncode==0,result.stdout+result.stderr
    assert 'FORM COMMAND GAME PASS: rewards' in result.stdout,result.stdout
finally:f.doCleanups()
`;
    const result = spawnSync('python', ['-I', '-B', '-X', 'utf8', '-c', script, game, JSON.stringify(commands)],
        {cwd: game, encoding: 'utf8', timeout: 30000, windowsHide: true});
    assert.equal(result.status, 0, result.stdout + result.stderr);
});

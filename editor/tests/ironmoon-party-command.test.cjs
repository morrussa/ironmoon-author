'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createContext } = require('./helpers/mini-dom.cjs');
function fixture() {
    const alerts = [], emitted = [];
    const context = createContext({ RRDialog: { alert: text => alerts.push(text) } });
    const Editor = vm.runInNewContext(fs.readFileSync(
        path.join(__dirname, '../src/event/commands/ChangePartyMemberEditor.js'), 'utf8') + '\nChangePartyMemberEditor', context);
    const profile = { fixed_bindings: { actors: { 3: 'hood' } },
        command_schema: { commands: [{ name: 'recruit', args: [{ name: 'actor_id', values: ['hood'] }] }] } };
    const actor = (id, ref) => ({ id, name: 'Actor ' + id, note: `<ironmoon>${JSON.stringify({ref})}</ironmoon>` });
    const db = { data: { actors: [null, actor(1, 'hero'), actor(2, 'hood'), {id:3,name:'Fixed'},
        actor(4, 'missing'), {id:5,note:'<ironmoon>{broken}</ironmoon>'}] } };
    const controller = { ironmoonProfile: profile };
    const editor = new Editor(db, controller);
    editor.createModal = () => { editor.modal = {style:{}}; };
    editor.renderContent = () => {};
    const show = command => editor.show(command, value => emitted.push(JSON.parse(JSON.stringify(value))));
    return {editor, db, controller, profile, alerts, emitted, show, context};
}
test('new party commands select a real companion and add/remove without initialization', () => {
    const f=fixture();
    f.show(null); f.editor.save();
    assert.deepEqual(f.emitted[0].parameters,[2,0,false]);
    f.show(null); f.editor.operation=1; f.editor.save();
    assert.deepEqual(f.emitted[1].parameters,[2,1,false]);
    assert.deepEqual(Array.from(f.editor.getActors(), a=>a.id),[2,3]);
});
test('legacy initialization is retained until explicitly cleared; removal ignores irrelevant initialization', () => {
    const f=fixture(), source={code:129,parameters:[2,0,true]};
    f.show(source); f.editor.save();
    assert.equal(f.emitted.length,0);
    assert.equal(source.parameters[2],true);
    assert.match(f.alerts[0],/初始化/);
    f.editor.initialize=false; f.editor.save();
    assert.deepEqual(f.emitted[0].parameters,[2,0,false]);
    f.show({code:129,parameters:[2,1,true]}); f.editor.save();
    assert.deepEqual(f.emitted[1].parameters,[2,1,false]);
});
test('missing or changed references never silently select a different actor', () => {
    const f=fixture();
    f.show({code:129,parameters:[1,1,false]}); f.editor.save();
    assert.equal(f.editor.actorId,1);
    assert.equal(f.emitted.length,0);
    f.show(null);
    f.db.data.actors[2].note='<ironmoon>{"ref":"hero"}</ironmoon>';
    f.editor.save();
    assert.equal(f.emitted.length,0);
    f.controller.ironmoonProfile=null;
    assert.equal(f.editor.getActors().length,0);
    f.context.window.reactor={projectController:{ironmoonProfile:f.profile}};
    assert.deepEqual(Array.from(f.editor.getActors(), a=>a.id),[3]);
});
test('real party form output passes the connected game full map conversion',
    {skip: !require('./helpers/scene-game.cjs').external && 'Requires an explicitly selected full game'}, t => {
    const game = require('./helpers/scene-game.cjs').root;
    const f=fixture();
    f.show(null); f.editor.save();
    f.show(null); f.editor.operation=1; f.editor.save();
    const script=`
import json,sys,subprocess
from pathlib import Path
root=Path(sys.argv[1])
sys.path[:0]=[str(root/'tools'),str(root/'tests')]
from reactor_authoring_test import AuthoringTests,row
from defold_resources import lua
fixture=AuthoringTests()
fixture.setUp()
try:
    fixture.fixture.write('data/Actors.json',[None,{'id':1,'name':'Hero','note':'<ironmoon>{"ref":"hero"}</ironmoon>'},
        {'id':2,'name':'Companion','note':'<ironmoon>{"ref":"hood"}</ironmoon>'}])
    commands=json.loads(sys.argv[2])
    source=fixture.event([commands[0],row(101,'',0,0,2,''),row(401,'Joined'),commands[1]])
    built=fixture.convert()
    page=built.maps['reactor_test_1'][0]['events'][0]['pages'][0]
    assert page['rm_list']==source['pages'][0]['list']
    assert page['commands']==[], 'native rows must not be lowered into another program'
    game=subprocess.run(['luajit','tests/helpers/form_command_game.lua','party'],cwd=root,
        input='return '+lua(built.bundle),encoding='utf-8',capture_output=True,timeout=15)
    assert game.returncode==0,game.stdout+game.stderr
    assert 'FORM COMMAND GAME PASS: party' in game.stdout,game.stdout
finally:
    fixture.doCleanups()
`;
    const result=spawnSync('python',['-I','-B','-X','utf8','-c',script,game,JSON.stringify(f.emitted)],
        {cwd:game,encoding:'utf8',windowsHide:true,timeout:20000});
    assert.equal(result.status,0,result.stdout+result.stderr+(result.error||''));
});

const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),game=require('./helpers/scene-game.cjs').root;
function validate(schema,previous){
    const result=spawnSync('luajit',[path.join(root,'tools/backend_cli.lua'),'--game-root',game,'--request'],{cwd:root,encoding:'utf8',
        input:JSON.stringify({id:1,version:1,method:'author.world_validate',params:{schema,previous}})});
    assert.ok(result.stdout,result.stderr);return JSON.parse(result.stdout);
}
const schema={version:1,states:[{id:'life',name:'生存',kind:'variable',number:1,type:'enum',default:0,
    values:[{id:'alive',name:'存活',value:0},{id:'dead',name:'死亡',value:1}]}],people:[],threads:[]};
test('world definitions use the game validator and protect persisted meanings',()=>{
    assert.equal(validate(schema).ok,true);
    const next=structuredClone(schema);next.states[0].name='旅人生存';
    assert.equal(validate(next,schema).ok,true);
    next.states[0].values[1].value=2;
    assert.equal(validate(next,schema).ok,false);
    next.states[0].values[1].value=1;next.states[0].number=4;
    assert.equal(validate(next,schema).ok,false);
    next.states[0].number=1;next.states[0].default=9;
    assert.equal(validate(next).ok,false);
});
test('typed enum summaries display meaning and preserve raw native comparison codes',()=>{
    const Conditions=require('../src/ironmoon/StoryConditions.js');
    const expression={test:[1,1,0,1,0]},before=JSON.stringify(expression);
    assert.match(Conditions.describe(expression,{system:{variables:['','生存'],ironmoonWorld:schema}}),/生存 = 死亡/);
    assert.equal(JSON.stringify(expression),before);
});

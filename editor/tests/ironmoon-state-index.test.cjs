const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
function index(view){
    const script='local j=require("backend.json"); local v=j.decode(io.read("*a")); io.write(j.encode(require("backend.state_index").build(v)))';
    const result=spawnSync('luajit',['-e',script],{cwd:root,input:JSON.stringify(view),encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
test('state index finds numeric page/body reads and writes with exact source locations',()=>{
    const out=index({system:{switches:['','门'],variables:['','次数']},
        maps:[{id:2,events:[{id:3,pages:[{conditions:{switch1Valid:true,switch1Id:1},
            moveRoute:{list:[{code:28,parameters:[1]}]},list:[
                {code:121,parameters:[1,1,0]},{code:122,parameters:[1,2,1,1,1]},
                {code:111,parameters:[1,1,1,2,0]},{code:401,parameters:['\\V[1] 与 \\\\V[2]']},
                {code:117,parameters:[4]}]}]}]}],
        commons:[{id:4,trigger:2,switchId:1,list:[{code:123,parameters:['A',0]}]}]});
    const sw=out.states.find(s=>s.kind==='switch');
    assert.equal(sw.uses.filter(u=>u.mode==='read').length,2);
    assert.equal(sw.uses.filter(u=>u.mode==='write').length,2);
    assert.deepEqual(sw.uses[0].source,{map:2,event:3,page:0});
    assert.equal(out.states.find(s=>s.kind==='variable'&&s.id===1).uses.filter(u=>u.mode==='read').length,4);
    assert.equal(out.states.find(s=>s.kind==='variable'&&s.id===2).uses.filter(u=>u.detail==='对白文本').length,0);
    assert.deepEqual(out.calls,[{common:4,source:{map:2,event:3,page:0,index:4}}]);
    assert.ok(out.states.find(s=>s.kind==='self'&&s.owner==='common:4'));
    assert.ok(out.states.find(s=>s.kind==='self'&&s.owner==='2:3'));
});
test('unused names remain discoverable and unsupported scripts are explicit',()=>{
    const out=index({system:{switches:['','空闲'],variables:['']},commons:[{id:1,list:[{code:355,parameters:['unknown()']}]}]});
    assert.equal(out.states[0].uses.length,0);assert.equal(out.warnings.length,1);
});
test('named qualification dependencies include the definition and all page/body use sites',()=>{
    const predicates=[{id:'alive',name:'存活',expression:{not:{test:[0,1,0]}}},
        {id:'eligible',name:'可赴约',expression:{ref:'alive'}}];
    const out=index({system:{switches:['','已死'],variables:[''],ironmoonWorld:{version:1,predicates}},
        maps:[{id:1,events:[{id:2,pages:[{conditions:{ironmoon:{ref:'eligible'}},
            list:[{code:111,parameters:[100,{ref:'alive'}]}]}]}]}]});
    assert.equal(out.states[0].uses.length,4);
    assert.ok(out.states[0].uses.some(u=>u.source.predicate==='eligible'));
    assert.ok(out.states[0].uses.some(u=>u.source.event===2&&u.source.index===0));
});
test('nested common calls expose the real caller and attribute self-switch effects to that caller',()=>{
    const out=index({system:{switches:[''],variables:['']},maps:[{id:2,events:[{id:7,pages:[
        {list:[{code:117,parameters:[1]}]}]}]}],commons:[
        {id:1,list:[{code:117,parameters:[2]}]},{id:2,list:[{code:123,parameters:['A',0]}]}]});
    const local=out.states.find(s=>s.kind==='self'&&s.owner==='2:7');
    assert.equal(local.uses[0].mode,'write');
    assert.deepEqual(local.uses[0].callers[0].chain,[2,1]);
    assert.deepEqual(local.uses[0].callers[0].source,{map:2,event:7,page:0,index:0});
});

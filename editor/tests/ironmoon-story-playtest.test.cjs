const test=require('node:test'),assert=require('node:assert/strict');
const Playtest=require('../src/ironmoon/StoryPlaytest.js');
const Browser=require('../src/ironmoon/StoryBrowser.js');
test('scenario state labels resolve map and event names while retaining missing references',()=>{
    const view={system:{variables:['','称呼']},maps:[{id:1,name:'院子',events:[{id:2,name:'守门人'}]}]};
    assert.equal(Playtest.stateLabel(view,{kind:'self',owner:'1:2',id:'A'}),'院子 / 守门人 · 独立开关 A');
    assert.match(Playtest.stateLabel(view,{kind:'self',owner:'1:9',id:'B'}),/院子.*缺失事件 #9/);
    assert.equal(Playtest.stateLabel(view,{kind:'variable',id:1}),'称呼（#1）');
});
test('scenario validation separates captured evidence from manual state and rejects invalid values',()=>{
    const preset={id:'return-test',name:'回访',kind:'manual',map:2,values:[
        {kind:'switch',id:1,value:false},{kind:'variable',id:2,value:-3},{kind:'self',owner:'2:4',id:'A',value:true}]};
    assert.equal(Playtest.validate([preset])[0],preset);
    for(const value of [NaN,Infinity,1e9,null])assert.throws(()=>Playtest.validate([{...preset,values:[{kind:'variable',id:1,value}]}]));
    assert.throws(()=>Playtest.validate([preset,preset]),/重复/);
    assert.throws(()=>Playtest.validate([{...preset,kind:'captured'}]),/快照/);
    assert.throws(()=>Playtest.validate([{...preset,id:'../../other'}]),/ID/);
    assert.equal(Playtest.validate([{...preset,kind:'captured',snapshot:{map:'reactor_2'},provenance:{origin:'manual'}}]).length,1);
});
test('observed command links reject stale edits while ignoring serialization key order',()=>{
    const source={index:0,row:{code:121,indent:0,parameters:[1,1,0]}};
    assert.doesNotThrow(()=>Browser.checkSourceRow(source,[{parameters:[1,1,0],code:121,indent:0}]));
    assert.throws(()=>Browser.checkSourceRow(source,[{parameters:[1,1,1],code:121,indent:0}]),/变化/);
    assert.throws(()=>Browser.checkSourceRow(source,[]),/变化/);
});
test('scenario expectations compare actual state, pages and derived qualifications without executing rules',()=>{
    const report={project_id:'demo',map:'map_b',values:{'variables:1':1},
        world_schema:{states:[{kind:'variable',number:1}],effects:[{id:'death'}]},
        pages:[{status:'selected',source:{event_id:'npc_b',page_id:'dead'}}],
        qualifications:[{id:'can_invite',matched:false}]};
    const expected=Playtest.expectation(report);
    assert.deepEqual(Playtest.compare(expected,report),[]);
    const changed=structuredClone(report);changed.values['variables:1']=0;changed.pages[0].status='shadowed';
    changed.qualifications[0].matched=true;
    assert.equal(Playtest.compare(expected,changed).length,3);
    changed.values['effect:demo:death']=true;
    changed.pages.push({status:'selected',source:{event_id:'unexpected',page_id:'p1'}});
    assert.equal(Playtest.compare(expected,changed).length,5);
    assert.throws(()=>Playtest.compare(null,report),/尚未/);
});
test('ordinary variables participate in expectations without narrative declarations',()=>{
    const report={project_id:'p',map:'m',values:{'variables:1':'原句','switches:2':false},pages:[],qualifications:[]};
    const expected=Playtest.expectation(report);
    assert.deepEqual(expected.values,report.values);
    assert.equal(Playtest.compare(expected,{...report,values:{'variables:1':'改变','switches:2':false}}).length,1);
});

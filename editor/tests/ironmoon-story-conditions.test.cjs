const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const Conditions=require('../src/ironmoon/StoryConditions.js');
const Branch=require('../src/event/commands/ConditionalBranchEditor.js');
const Finder=require('../src/database/DatabaseReferenceFinder.js');
test('adding peer conditions preserves OR and does not manufacture nesting',()=>{
    for(const kind of ['all','any']){
        let expression={[kind]:[{test:[0,1,0]}]};
        for(let id=2;id<=16;id++)expression=Conditions.appendCondition(expression,{test:[0,id,0]});
        assert.equal(expression[kind].length,16);
        assert.equal(Conditions.tests(expression).length,16);
        assert.ok(expression[kind].every(child=>child.test));
        const before=JSON.stringify(expression);
        assert.throws(()=>Conditions.appendCondition(expression),/16/);
        assert.equal(JSON.stringify(expression),before);
    }
    const negated={not:{test:[0,1,0]}};
    const expression=Conditions.appendCondition(negated,{any:[{test:[0,2,0]}]});
    assert.equal(expression.all[0],negated);
    assert.ok(expression.all[1].any);
});
test('page condition dialog appends ten peers and Cancel leaves the original intact',()=>{
    const dom=require('./helpers/mini-dom.cjs'),context=dom.createContext({RRDialog:{alert(){}}});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/event/SwitchVariablePicker.js'),'utf8')+'\nthis.SwitchVariablePicker=SwitchVariablePicker;',context);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ironmoon/StoryConditions.js'),'utf8')+'\nthis.Conditions=IronmoonStoryConditions;',context);
    const page={conditions:{ironmoon:{any:[{test:[0,1,0]}]}}},before=JSON.stringify(page);
    const db={getSystem:()=>({switches:['','Visited'],variables:['','Count']})};
    context.Conditions.editPage(page,db,()=>{},context.document);
    const panel=context.document.body.querySelector('section'),footer=panel.children.at(-1);
    for(let i=0;i<9;i++)footer.querySelectorAll('button').find(b=>b.textContent==='添加条件').onclick();
    assert.equal(JSON.stringify(page),before);
    footer.querySelectorAll('button').find(b=>b.textContent==='确定').onclick();
    assert.equal(page.conditions.ironmoon.any.length,10);
    context.Conditions.editPage(page,db,()=>{},context.document);
    const next=context.document.body.querySelector('section').children.at(-1),saved=JSON.stringify(page);
    next.querySelectorAll('button').find(b=>b.textContent==='添加条件组').onclick();
    next.querySelectorAll('button').find(b=>b.textContent==='取消').onclick();
    assert.equal(JSON.stringify(page),saved);
});
test('basic page controls flatten only equivalent conjunctions and leave complex data intact',()=>{
    const c={custom:'keep',ironmoon:{all:[{test:[0,3,0]},{test:[2,'A',0]}]}},before=JSON.stringify(c);
    const basic=Conditions.basicConditions(c);
    assert.equal(basic.switch1Id,3);assert.equal(basic.selfSwitchCh,'A');assert.equal(basic.custom,'keep');
    assert.equal(basic.ironmoon,undefined);assert.equal(JSON.stringify(c),before);
    for(const node of [{any:[{test:[0,1,0]},{test:[0,2,0]}]},{not:{test:[0,1,0]}},{test:[1,1,0,'name',0]}]){
        assert.equal(Conditions.basicConditions({ironmoon:node}),null);
    }
    assert.deepEqual(Conditions.pageExpression(basic),c.ironmoon);
});
test('one complete page condition preserves all legacy requirements without mutating on read',()=>{
    const page={conditions:{switch1Valid:true,switch1Id:3,variableValid:true,variableId:4,variableValue:8,
        rrVariableOp:0,custom:'preserved',ironmoon:{not:{test:[0,5,0]}}}};
    const before=JSON.stringify(page);
    const expression=Conditions.pageExpression(page.conditions);
    assert.deepEqual(expression,{all:[{test:[0,3,0]},{test:[1,4,0,8,0]},{not:{test:[0,5,0]}}]});
    assert.equal(JSON.stringify(page),before);
    Conditions.storePageExpression(page,expression);
    assert.equal(page.conditions.switch1Valid,false);
    assert.equal(page.conditions.custom,'preserved');
    assert.deepEqual(Conditions.pageExpression(page.conditions),expression);
    Conditions.storePageExpression(page,null);
    assert.equal(Conditions.pageExpression(page.conditions),null);
});
test('composed branch edits preserve structure and update nested values after re-open',()=>{
    const branch=new Branch({},{}),expression={all:[{test:[0,1,0]},{not:{test:[8,3]}}]};
    branch.parseCommand({code:111,parameters:[100,expression],indent:0});
    branch.composed.all[0].test[2]=1;
    assert.equal(branch.buildParameters()[1].all[0].test[2],1);
    assert.equal(expression.all[0].test[2],0);
    assert.notDeepEqual(branch.conditionState(),branch.originalState);
    assert.deepEqual(Finder.commandReferences(111,[100,expression]),[{type:'items',id:3}]);
    assert.equal(Conditions.tests(expression).length,2);
});
test('composed page and command references protect state numbers from shrinking',()=>{
    const file=path.resolve(__dirname,'../src/event/SwitchVariablePicker.js');
    const Picker=vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nSwitchVariablePicker',{require:require('node:module').createRequire(file),console});
    const page={conditions:{ironmoon:{not:{test:[0,9,0]}}},list:[{code:111,parameters:[100,{test:[1,8,1,10,0]}]}]};
    const controller={currentProject:{path:'unused',maps:[]},tilemapManager:{currentMap:{events:[{id:1,pages:[page]}]}}};
    const db={data:{},_authorFiles:()=>({resolve:()=>path.join(__dirname,'absent-common-file')})};
    const picker=new Picker(db,controller);
    picker.type='switch';assert.ok(picker.referencesAbove(5).some(v=>v.includes('#9')));
    picker.type='variable';const uses=picker.referencesAbove(5);
    assert.ok(uses.some(v=>v.includes('#8'))&&uses.some(v=>v.includes('#10')));
});

const test=require('node:test'),assert=require('node:assert/strict');
const Variables=require('../src/ironmoon/Variables.js');
const Control=require('../src/event/commands/ControlVariablesEditor.js');
test('picker name drafts confirm atomically and preserve edits on conflict or save failure',async()=>{
    const Picker=require('../src/event/SwitchVariablePicker.js');
    let system={switches:['','原名'],variables:['','数字'],variableTypes:{}},writes=0,picked;
    const project={path:'qa'},db={getSystem:()=>system,saveSystemFields:async(_root,fields)=>{writes++;system=structuredClone(fields);return true;}};
    const picker=new Picker(db,{currentProject:project});picker.type='switch';picker.close=()=>{};
    picker.callback=(id,name)=>picked={id,name};picker.selectedId=1;
    picker.beginSelectionDraft();picker.selectionDraft.switches[1]='门已打开';
    assert.equal(system.switches[1],'原名');await picker.acceptSelection();
    assert.deepEqual(picked,{id:1,name:'门已打开'});assert.equal(writes,1);
    picker.beginSelectionDraft();picker.selectionDraft.switches[1]='不应覆盖';system.switches[1]='外部名字';
    picker.selectionError={textContent:''};assert.equal(await picker.acceptSelection(),false);assert.equal(writes,1);
    picker.beginSelectionDraft();picker.selectionDraft.switches[1]='保存失败草稿';db.saveSystemFields=async()=>false;
    assert.equal(await picker.acceptSelection(),false);assert.equal(picker.selectionDraft.switches[1],'保存失败草稿');
});
test('ordinary variable lists separate types without changing IDs or requiring world definitions',()=>{
    const system={switches:['','开门'],variables:['','次数','名字'],variableTypes:{2:'string'}};
    assert.deepEqual(Variables.entries(system,'number'),[{id:1,name:'次数'}]);
    assert.deepEqual(Variables.entries(system,'string'),[{id:2,name:'名字'}]);
    assert.deepEqual(Variables.entries(system,'switch'),[{id:1,name:'开门'}]);
    Variables.validate(system);
    assert.throws(()=>Variables.validate({...system,variableTypes:{3:'string'}}));
});
test('branch forms reject cross-type comparisons before accepting the command',async()=>{
    const Branch=require('../src/event/commands/ConditionalBranchEditor.js');
    const Conditions=require('../src/ironmoon/StoryConditions.js');
    const system={variables:['','次数','名字','别名'],variableTypes:{2:'string',3:'string'}};
    const editor=new Branch({getSystem:()=>system},{});let saved=null,problem='';
    global.RRDialog={alert:text=>problem=text};editor.callback=value=>saved=value;editor.close=()=>{};
    Object.assign(editor,{conditionType:1,variableId:1,variableValueType:1,variableValue:2});
    await editor.save();assert.equal(saved,null);assert.match(problem,/不能互相比较/);
    editor.variableId=2;editor.variableValue=1;await editor.save();assert.equal(saved,null);
    editor.variableValue=3;await editor.save();assert.deepEqual(saved[0].parameters,[1,2,1,3,0]);
    const expression={any:[{test:[0,1,0]},{not:{test:[1,1,1,2,0]}}]};
    assert.match(Conditions.validationError(expression,system),/不能互相比较/);
});
test('string assignments survive command round trips and reject numeric operations',()=>{
    const system={variables:['','次数','名字'],variableTypes:{2:'string'}},db={getSystem:()=>system};
    const editor=new Control(db,{});let saved=null,problem='';
    global.RRDialog={alert:text=>problem=text};
    editor.close=()=>{};editor.callback=value=>saved=value;
    const command={code:122,indent:0,parameters:[2,2,0,0,'原句',0,0]};
    editor.loadCommand(command);editor.save();assert.deepEqual(saved,command);
    editor.operationType=1;saved=null;editor.save();assert.equal(saved,null);assert.match(problem,/字符串/);
    editor.operationType=0;editor.operand=1;editor.value=1;editor.save();assert.equal(saved,null);
});

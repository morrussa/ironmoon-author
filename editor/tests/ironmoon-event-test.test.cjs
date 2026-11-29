const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const Test=require('../src/ironmoon/EventTest.js');
const file=path.join(__dirname,'../src/event/EventCommandList.js');
const List=vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nEventCommandList',{console,require:require('module').createRequire(file)});
test('event tests retain stable source and expand selected branches without editing author rows',()=>{
    const row=(code,parameters=[],indent=0)=>({code,parameters,indent});
    const page={ironmoonId:'p',list:[row(108,['outside']),row(111,[0,1,0]),row(101,['',0,0,2,''],1),row(401,['inside'],1),row(412),row(0)]};
    const editor={currentPageIndex:0,currentEvent:{ironmoonId:'e',name:'门',pages:[page]},_currentMap:()=>({id:1}),
        commandList:Object.assign(Object.create(List.prototype),{selectedIndices:[1]})};
    const before=JSON.stringify(page);
    const request=Test.request(editor,true);
    assert.deepEqual(request.indices,[1,2,3,4]);assert.equal(request.event,'e');assert.equal(request.page,'p');
    assert.equal(JSON.stringify(page),before);
    request.source_rows[0].parameters[0]='changed';assert.equal(page.list[0].parameters[0],'outside');
    assert.equal(Test.request(editor,false).indices,null);
    editor.commandList.selectedIndices=[];assert.throws(()=>Test.request(editor,true),/先选择/);
});

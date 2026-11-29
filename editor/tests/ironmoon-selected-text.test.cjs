const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const file=path.join(__dirname,'../src/event/EventCommandList.js');
const List=vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nEventCommandList',{console,require:require('module').createRequire(file)});
test('text export respects selected branch and keeps full dialogue, comments and nesting',()=>{
    const row=(code,parameters=[],indent=0)=>({code,parameters,indent});
    const long='作者原句'.repeat(100);
    const page={list:[row(108,['unselected']),row(111,[0,1,0]),row(101,['',0,0,2,'角色'],1),
        row(401,[long],1),row(108,['保留沉默'],1),row(412),row(108,['outside']),row(0)]};
    const list=Object.assign(Object.create(List.prototype),{selectedIndices:[1],
        getCommandInfo:cmd=>({name:String(cmd.code),description:'summary'})});
    const text=list.selectedText(page);
    assert.ok(text.includes(long));assert.ok(text.includes('保留沉默'));
    assert.ok(!text.includes('unselected')&&!text.includes('outside'));assert.match(text,/003:   101/);
    list.selectedIndices=[];assert.equal(list.selectedText(page),'');
});
test('handoff text identifies author source, event identity and unsaved content',()=>{
    const page={ironmoonId:'stable_page',list:[{code:108,indent:0,parameters:['作者备注']}]};
    const list=Object.assign(Object.create(List.prototype),{selectedIndices:[0],
        getCommandInfo:()=>({name:'Comment',description:''}),
        eventEditor:{currentEvent:{id:3,name:'调查点',ironmoonId:'stable_event',pages:[page]},
            projectController:{currentProject:{path:path.resolve('author')},tilemapManager:{currentMap:{id:2}},hasUnsavedChanges:()=>true}}});
    const text=list.handoffText(page);
    assert.match(text,/Map002.lua/);assert.match(text,/stable_event/);assert.match(text,/stable_page/);
    assert.match(text,/未保存草稿/);assert.match(text,/作者备注/);
});

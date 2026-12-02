const test = require('node:test');
const assert = require('node:assert/strict');
const Groups = require('../src/ironmoon/EventGroups.js');
const Blocks = require('../src/ironmoon/EventBlocks.js');
const Calls = require('../src/ironmoon/EventCalls.js');
const List = require('../src/event/EventCommandList.js');
const Common = require('../src/database/DatabaseCommonEventEditor.js');
const row = (code, indent=0, parameters=[]) => ({code, indent, parameters});
global.IronmoonEventGroups=Groups;
global.IronmoonEventBlocks=Blocks;

test('create an empty group first, move a complete dialogue inside, undo and copy the entire group',()=>{
    const list=[row(101),row(401,0,['对白']),row(230,0,[30]),row(0)];
    const source=structuredClone(list);
    List.trackHistory(list);
    Groups.insertEmpty(list,3,0,'回访');
    assert.deepEqual(Blocks.nodes(list).at(-1).children,[]);
    List.trackHistory(list);
    const select=Object.assign(Object.create(List.prototype),{selectedIndices:[0]});
    assert.deepEqual(List.moveCommands(list,select.expandSelection({list}),4),{start:2,count:2});
    const group=Blocks.nodes(list)[1];
    assert.equal(group.kind,'group');
    assert.deepEqual(group.children,[{kind:'action',start:2,end:3}]);
    select.selectedIndices=[group.start];
    assert.deepEqual(select.expandSelection({list}),[1,2,3,4]);
    select.selectedIndices=[group.end];
    assert.deepEqual(select.expandSelection({list}),[]);
    assert.ok(List.undoList(list));
    assert.deepEqual(Blocks.nodes(list).at(-1).children,[]);
    assert.ok(List.undoList(list));assert.deepEqual(list,source);
});

test('explicit group paste on both surfaces copies rows, preserves indent and leaves the original intact',async()=>{
    for (const kind of ['map','common']) {
        const event={list:[row(108,0,['原注释']),row(111,0,[0,1,0]),row(0,1),row(412),row(0)]};
        Groups.insertEmpty(event.list,2,1,'条件里面');
        const origin=event.list[0], end=event.list[3];
        if (kind==='map') {
            const form=Object.assign(Object.create(List.prototype),{currentPage:event,selectedIndices:[3],
                clipboard:[structuredClone(origin)],refreshCommandList(){}});
            await form.pasteCommands(event,0,{index:3,indent:1});
        } else {
            const form=Object.assign(Object.create(Common.prototype),{currentEvent:event,selectedCommandIndices:[3],
                commandClipboard:[structuredClone(origin)],persistEvent(){},_eventCommandListClass:()=>List});
            await form.pasteCommands(event,null,{index:3,indent:1});
        }
        assert.deepEqual(event.list[3],row(108,1,['原注释']));
        assert.equal(event.list[4],end);assert.equal(event.list[0],origin);
        assert.notEqual(event.list[3],origin);
    }
});

test('unmatched group markers in separate branch arms never hide the other arm',()=>{
    const pair=[];Groups.insertEmpty(pair,0,1,'名称');
    const list=[row(111),pair[0],row(108,1,['a']),row(0,1),row(411),pair[1],row(108,1,['b']),row(0,1),row(412),row(0)];
    const root=Blocks.nodes(list)[0];
    assert.deepEqual(root.arms.map(a=>a.children.map(n=>n.kind)),[['comment','comment'],['comment','comment']]);
});

test('handoff text follows only reachable calls, once per definition, including missing and cyclic references',()=>{
    const page={list:[row(117,0,[1]),row(117,0,[4]),row(0)]};
    const events={1:{name:'甲',list:[row(117,0,[2]),row(117,0,[9]),row(0)]},
        2:{name:'乙',list:[row(117,0,[1]),row(401,0,['保留原句']),row(0)]}};
    Groups.insertEmpty(events[1].list,0,0,'过场');
    const formatter={getCommandInfo:()=>({name:'指令',description:'内容'})};
    const value=Calls.text(formatter,page,[0],{getCommonEvent:id=>events[id]},formatter);
    for(const line of ['[组 过场]','[/组]','[公共事件 #1 甲]','[公共事件 #2 乙]','[公共事件 #9 引用缺失]','保留原句'])
        assert.ok(value.includes(line),line);
    assert.equal(value.split('[公共事件 #1 甲]').length,2);
    assert.ok(!value.includes('#4'));
});

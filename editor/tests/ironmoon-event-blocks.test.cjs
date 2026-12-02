const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const Blocks=require('../src/ironmoon/EventBlocks.js'),List=require('../src/event/EventCommandList.js');
const row=(code,indent=0,parameters=[])=>({code,indent,parameters});
function fixture(){
    return [row(101,0,['',0,0,2,'向导']),row(401,0,['第一句']),row(401,0,['第二句']),
        row(102,0,[['进去','离开'],-2,0,2,0]),row(402,0,[0,'进去']),
        row(111,1,[0,1,0]),row(230,2,[60]),row(0,2),row(411,1),row(108,2,['保留原句']),row(0,2),row(412,1),row(0,1),
        row(402,0,[1,'离开']),row(115,1),row(0,1),row(404),row(123,0,['A',0]),row(0)];
}
test('block view groups dialogue and nested choices without mutating native commands',()=>{
    const list=fixture(),before=JSON.stringify(list),nodes=Blocks.nodes(list);
    assert.equal(nodes.length,3);assert.deepEqual([nodes[0].start,nodes[0].end],[0,2]);
    assert.equal(nodes[1].arms.length,2);assert.equal(nodes[1].arms[0].children[0].arms.length,2);
    assert.equal(nodes[1].arms[0].children[0].arms[0].children[0].start,6);
    assert.equal(nodes[2].start,17);assert.equal(JSON.stringify(list),before);
    const formatter=Object.assign(Object.create(List.prototype),{eventEditor:{databaseManager:{getSystem:()=>({})}}});
    assert.match(Blocks.summary(formatter,list,nodes[0]).description,/第一句\n第二句/);
});
test('block branch insertion lands inside the chosen arm and retains other branches through undo',()=>{
    const list=fixture();List.trackHistory(list);
    const branch=Blocks.nodes(list)[1].arms[0].children[0],arm=branch.arms[0];
    const at=List.safeInsertionIndex(list,arm.end);list.splice(at,0,row(108,arm.indent,['插入']));
    List.trackHistory(list);
    assert.equal(list[at].indent,2);
    assert.equal(Blocks.nodes(list)[1].arms[1].children[0].start,15);
    assert.equal(List.undoList(list),true);
    assert.deepEqual(list,fixture());
});
test('block rendering maps edits and actions to original rows and keeps wait feedback',()=>{
    const dom=require('./helpers/mini-dom.cjs'),context=dom.createContext({EventCommandList:List});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ironmoon/EventBlocks.js'),'utf8')+'\nthis.Blocks=IronmoonEventBlocks;',context);
    const container=context.document.createElement('div'),calls=[],list=fixture(),before=JSON.stringify(list);
    const formatter=Object.assign(Object.create(List.prototype),{eventEditor:{databaseManager:{getSystem:()=>({})}}});
    context.Blocks.render(container,{list},{formatter,selected:()=>false,select(){},edit:i=>calls.push(['edit',i]),
        insert:(i,indent,c)=>calls.push(['insert',i,indent,c?.code]),folded:()=>false,fold(){},refresh(){},menu(){}});
    assert.match(container.textContent,/等待选择/);assert.match(container.textContent,/等待结束后继续/);
    container.querySelectorAll('button').find(b=>b.textContent==='＋ 动作').onclick({stopPropagation(){}});
    assert.deepEqual(calls[0],['insert',7,2,undefined]); // actual gap before the body's terminator
    assert.equal(JSON.stringify(list),before);
});
test('presentation segments remain a single ordered block and malformed branches remain visible',()=>{
    const list=[row(357,0,['Ironmoon','sequence_begin','开始',{}]),row(230,0,[30]),
        row(357,0,['Ironmoon','sequence_end','结束',{}]),row(0)];
    const nodes=Blocks.nodes(list);assert.equal(nodes.length,1);assert.equal(nodes[0].kind,'sequence');
    assert.equal(nodes[0].arms[0].indent,0);assert.equal(nodes[0].arms[0].children[0].start,1);
    assert.equal(Blocks.nodes([row(111,0,[0,1,0]),row(230,1,[30])]).length,2);
});
test('moving a selected choice block preserves its complete nested bodies and undo restores the list',()=>{
    const list=fixture(),before=JSON.stringify(list);
    List.trackHistory(list);
    const selector=Object.assign(Object.create(List.prototype),{selectedIndices:[3]});
    const selected=selector.expandSelection({list});
    assert.equal(selected.length,14);
    assert.ok(List.moveCommands(list,selected,0));
    assert.equal(list[0].code,102);
    assert.equal(Blocks.nodes(list)[0].arms[0].children[0].arms.length,2);
    assert.equal(List.undoList(list),true);
    assert.equal(JSON.stringify(list),before);
});

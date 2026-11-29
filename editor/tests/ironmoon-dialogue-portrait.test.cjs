const test=require('node:test'),assert=require('node:assert/strict');
const Boxes=require('../src/utils/MessageBoxes.js');
const row=(code,parameters=[],indent=0)=>({code,parameters,indent});
const portrait=(speaker,expression)=>row(357,['Ironmoon','portrait','对白表情',{speaker,expression}]);
const text=(speaker,value)=>[row(101,['',0,0,2,speaker]),row(401,[value])];

test('editing a later dialogue includes its paired portrait and all adjacent boxes without changing their order',()=>{
    const list=[portrait('特蕾莎','hero_flat'),row(657,['expression = hero_flat']),
        ...text('特蕾莎','第一句'),...text('Guide','第二句'),
        portrait('特蕾莎','hero_closed'),...text('特蕾莎','第三句'),row(123,['A',0]),row(0)];
    const before=JSON.stringify(list);
    const run=Boxes.collectRun(list,7,{portraits:true});
    assert.equal(run.startIndex,0);assert.equal(run.endIndex,8);assert.equal(run.activeIndex,2);
    assert.deepEqual(Boxes.buildCommands(run.boxes,0,4),list.slice(0,9));
    run.boxes[2].prefix[0].parameters[3].expression='reset';
    run.boxes[2].lines=['改后的第三句'];
    const edited=Boxes.buildCommands(run.boxes,0,4);
    assert.deepEqual(edited.slice(0,6),list.slice(0,6));
    assert.equal(edited[6].parameters[3].expression,'reset');
    assert.equal(edited[8].parameters[0],'改后的第三句');
    assert.equal(JSON.stringify(list),before,'dialogue edits remain a draft');
});
test('dialogue never absorbs unrelated portrait actions, conditions or another indent',()=>{
    for(const prefix of [portrait('其他角色','old_expression'),row(357,['Ironmoon','camera','镜头',{mode:'follow'}]),row(111,[0,1,0])]){
        const list=[prefix,...text('特蕾莎','台词')];
        assert.equal(Boxes.collectRun(list,1,{portraits:true}).startIndex,1);
    }
    const list=[...text('Guide','分支外'),...text('Guide','分支内').map(c=>({...c,indent:1}))];
    assert.equal(Boxes.collectRun(list,2,{portraits:true}).startIndex,2);
    assert.equal(Boxes.collectRun(list,0,{portraits:true}).endIndex,1);
});
test('splitting long text emits the persistent portrait once and preserves source annotations',()=>{
    const prefix=portrait('特蕾莎','hero_flat');prefix.authorNote='保留';
    const boxes=[{header:Boxes.readHeader(text('特蕾莎','')[0]),prefix:[prefix],
        lines:['一','二','三','四','五','六']}];
    const commands=Boxes.buildCommands(boxes,2,4);
    assert.equal(commands.filter(c=>c.code===357).length,1);
    assert.equal(commands.filter(c=>c.code===101).length,2);
    assert.ok(commands.every(c=>c.indent===2));
    assert.equal(commands[0].authorNote,'保留');
    assert.equal(prefix.indent,0);
});

test('changing a paired portrait updates its Chinese display annotation and keeps other speakers untouched',()=>{
    const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
    const context=require('./helpers/mini-dom.cjs').createContext({IronmoonAuthoring:{}});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/event/commands/MessageCommandEditor.js'),'utf8')
        +'\nthis.Message=MessageCommandEditor;',context);
    const form=new context.Message({}, {ironmoonProfile:{command_schema:{commands:[{
        name:'portrait',expression_speakers:{hero_flat:'特蕾莎',hero_closed:'特蕾莎'},
        args:[{name:'expression',text:'表情',values:['hero_flat','hero_closed','reset'],options:['hero_flat','hero_closed','reset']}]
    }]}}});
    const prefix=[portrait('特蕾莎','hero_flat'),row(657,['表情 = hero_flat']),
        row(657,['作者说明 = 保留原句']),portrait('其他角色','unchanged'),row(657,['表情 = unchanged'])];
    form.boxes=[{header:Boxes.readHeader(text('特蕾莎','')[0]),lines:['原句'],prefix}];
    const field=form.createFaceSelector().querySelector('select');field.value='hero_closed';field.onchange();
    assert.equal(prefix[0].parameters[3].expression,'hero_closed');
    assert.equal(prefix[1].parameters[0],'表情 = hero_closed');
    assert.equal(prefix[2].parameters[0],'作者说明 = 保留原句');
    assert.equal(prefix[4].parameters[0],'表情 = unchanged');
});

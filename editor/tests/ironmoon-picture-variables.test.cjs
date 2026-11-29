const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dom=require('./helpers/mini-dom.cjs'),Authoring=require('../src/ironmoon/Authoring.js');
test('picture position references choose named numeric variables and preserve the selected IDs',()=>{
    const picks=[],context=dom.createContext({IronmoonAuthoring:Authoring,RRDialog:{alert(){}},
        SwitchVariablePicker:{variableButton(_db,_pc,id,callback,options){
            picks.push({id,callback,options});return context.document.createElement('button');
        }}});
    for(const name of ['ShowPictureEditor','MovePictureEditor'])
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,`../src/event/commands/${name}.js`),'utf8')+`\nthis.${name}=${name};`,context);
    const system={variables:['','目的地 X','名字','目的地 Y'],variableTypes:{2:'string'}};
    for(const Class of [context.ShowPictureEditor,context.MovePictureEditor]){
        const editor=new Class({getSystem:()=>system},{});
        editor.designationType=1;editor.x=1;editor.y=3;editor.renderContent=()=>{};
        const row=editor.createPositionReference('x');
        assert.equal(row.children[0].textContent,'X 变量');
        const pick=picks.at(-1);assert.equal(pick.options.variableKind,'number');pick.callback(3);
        assert.equal(editor.buildCommand().parameters[4],3);
        editor.x=2;assert.match(Authoring.pictureIssue(editor,'show'),/数字变量/);
        editor.x=99;assert.equal(editor.buildCommand(),null);assert.equal(editor.x,99);
    }
});
test('composed condition references keep initial type choice and restrict comparison operands',()=>{
    const picks=[],context=dom.createContext({SwitchVariablePicker:{referenceButton(_db,_pc,type,id,callback,options){
        picks.push({type,id,callback,options});return context.document.createElement('button');
    }}});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ironmoon/StoryConditions.js'),'utf8')+'\nthis.Conditions=IronmoonStoryConditions;',context);
    const system={switches:['','门'],variables:['','次数','名字','别名'],variableTypes:{2:'string',3:'string'}};
    const db={getSystem:()=>system},node={test:[1,2,1,3,0]};
    context.Conditions.editor(context.document.createElement('div'),node,db,()=>{},{databaseManager:db});
    assert.equal(picks[0].options.variableKind,undefined);
    assert.equal(picks[1].options.variableKind,'string');
    picks[0].callback(1);
    assert.deepEqual(Array.from(node.test),[1,1,0,0,0]);
});

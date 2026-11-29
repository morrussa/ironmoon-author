const test=require('node:test'),assert=require('node:assert/strict');
const Picture=require('../src/ironmoon/PictureEditor.js');
function editor(){
    return new Picture({getSystem:()=>({variables:['','X','text','Y'],variableTypes:{2:'string'}})},
        {ironmoonProfile:{capabilities:{screen_height:832}}});
}
test('unchanged native and game pictures retain their source format and unknown fields',()=>{
    for(const row of [
        {code:231,indent:1,parameters:[1,'portrait',0,0,10,20,100,75,128,0],custom:'keep'},
        {code:232,indent:0,parameters:[1,0,1,1,1,3,50,50,255,0,120,true,3]},
        {code:357,indent:0,parameters:['Ironmoon','picture','old label',{action:'move',slot:'2',y:'301.125',width:'576',height:'800',opacity:'0.625',extra:'keep'}]}
    ]){
        const form=editor();form.load(row);assert.deepEqual(form.build(),row);
    }
});
test('shared position and size units serialize to the correct runtime coordinates',()=>{
    const form=editor();
    form.load(null,'show');form.format='game';form.imageId='hero_portrait';
    form.asset={id:'hero_portrait',scope:'game',width:288,height:400};
    Object.assign(form.values,{origin:0,x:10,y:20,sizeUnit:'percent',width:200,height:200,opacity:127.5,frames:90});
    const row=form.build();
    assert.equal(row.code,357);assert.equal(row.parameters[3].x,'298');assert.equal(row.parameters[3].y,'412');
    assert.equal(row.parameters[3].width,'576');assert.equal(row.parameters[3].opacity,'0.5');assert.equal(row.parameters[3].seconds,'1.5');
    form.values.designation=1;assert.throws(()=>form.build(),/数字变量|直接坐标/);
});
test('native percentages account for the game asset dimensions and preserve variable IDs',()=>{
    const form=editor();form.load(null,'move');form.asset={width:288,height:400,nativeWidth:576,nativeHeight:800};
    Object.assign(form.values,{designation:1,x:1,y:3,width:100,height:100,frames:60});
    const row=form.build();assert.deepEqual(row.parameters.slice(3,8),[1,1,3,50,50]);
    form.values.x=2;assert.throws(()=>form.build(),/数字变量/);assert.equal(form.values.x,2);
});
test('a new move after a game image uses the same resource and refuses ambiguous placement',()=>{
    const show={code:357,indent:0,parameters:['Ironmoon','picture','图片',{action:'show',slot:'1',image:'hero_portrait'}]};
    const form=editor();form.load(null,'move',{commands:[show],index:1});
    assert.equal(form.imageId,'hero_portrait');assert.equal(form.format,'game');
    assert.deepEqual(form.previousImage([show,{code:111,parameters:[]},{code:231,indent:1,parameters:[1,'inside']}],3,1),{id:'',name:''});
});
test('editing one legacy game picture field retains omitted transform values and original precision',()=>{
    const form=editor(),original={code:357,indent:1,keep:4,parameters:['Ironmoon','picture','旧名称',
        {action:'move',slot:'2',opacity:'0.625000',seconds:'1.125',extra:'keep'}]};
    form.load(original);form.values.frames=120;
    const result=form.build();
    assert.equal(result.parameters[3].seconds,'2');
    assert.equal(result.parameters[3].opacity,'0.625000');
    for(const key of ['x','y','width','height','angle','wait'])assert.equal(Object.hasOwn(result.parameters[3],key),false);
    assert.equal(result.parameters[3].extra,'keep');assert.equal(result.keep,4);
});

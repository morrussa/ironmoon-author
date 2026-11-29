const test=require('node:test'),assert=require('node:assert/strict');
const Browser=require('../src/ironmoon/StoryBrowser.js');
const view={maps:[{id:1,name:'院子',events:[{id:2,name:'Guide',note:'回访会改变',pages:[
    {ironmoonName:'初见',list:[{code:101,parameters:['',0,0,2,'向导']},{code:401,parameters:['风停了。']}]},
    {ironmoonName:'回访',list:[{code:401,parameters:['欢迎回来。']}]}]}]}],
    commons:[{id:4,name:'熄灯',list:[{code:408,parameters:['进入夜晚前先存档']}]}]};
test('event search finds names, pages, notes, dialogue and common events without world definitions',()=>{
    assert.equal(Browser.eventMatches(view,'guide').length,2);
    assert.equal(Browser.eventMatches(view,'回访会改变').length,2);
    const dialogue=Browser.eventMatches(view,'风停了');
    assert.deepEqual(dialogue[0].source,{map:1,event:2,page:0});
    assert.equal(dialogue[0].lines[0].index,1);
    assert.match(dialogue[0].lines[0].text,/风停了。/);
    assert.equal(Browser.eventMatches(view,'欢迎')[0].source.page,1);
    assert.equal(Browser.eventMatches(view,'夜晚')[0].source.common,4);
    assert.equal(Browser.eventMatches(view,'不存在').length,0);
});
test('search describes numeric commands, switch values and names from the correct map',()=>{
    const view={system:{switches:['','门已打开'],variables:['','次数']},maps:[
        {id:1,name:'院子',events:[{id:1,name:'门',pages:[{list:[
            {code:201,parameters:[0,2,5,8,8,0]},
            {code:123,parameters:['A',0]},
            {code:230,parameters:[60]},
            {code:0,parameters:[]}]}]}]},
        {id:2,name:'工作间',events:[]}],commons:[]};
    const lines=Browser.eventMatches(view,'门')[0].lines;
    assert.equal(lines.length,3);assert.match(lines[0].text,/工作间.*5, 8/);
    assert.match(lines[1].text,/A = ON/);assert.match(lines[2].text,/60/);
    assert.equal(Browser.eventMatches(view,'工作间')[0].lines[0].index,0);
});

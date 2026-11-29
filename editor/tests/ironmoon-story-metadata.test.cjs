const test=require('node:test'), assert=require('node:assert/strict');
const Metadata=require('../src/ironmoon/StoryMetadata.js');
const Files=require('../src/ironmoon/AuthorFiles.js');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('multiple associations group by stable identity through renames and equal display names',()=>{
    const view={system:{ironmoonWorld:{people:[{id:'one',name:'旅人'},{id:'two',name:'旅人'}]}},
        maps:[{id:1,events:[{id:1,ironmoonStory:{people:['one','two']},pages:[]}]},
            {id:2,events:[{id:2,ironmoonStory:{people:['one']},pages:[]}]}]};
    let groups=Metadata.groups(view,'character');
    assert.equal(groups.find(g=>g[2]==='one')[1].length,2);
    assert.equal(groups.find(g=>g[2]==='two')[1].length,1);
    view.system.ironmoonWorld.people[0].name='旅人改名';
    groups=Metadata.groups(view,'character');
    assert.equal(groups.find(g=>g[2]==='one')[0],'旅人改名');
    assert.equal(groups.find(g=>g[2]==='one')[1].length,2);
});
test('cross-map character groups preserve independent event/page identity and round-trip through Lua',t=>{
    const view={maps:[{id:1,events:[{id:2,ironmoonId:'first',ironmoonStory:{character:'旅人',thread:'归途'},
        pages:[{ironmoonId:'p1',ironmoonName:'拒绝后的回访',list:[]}]}]},
        {id:2,events:[{id:9,ironmoonId:'second',ironmoonStory:{character:'旅人'},
            pages:[{ironmoonId:'p2',list:[]}]}]}]};
    const before=JSON.stringify(view);
    assert.equal(Metadata.groups(view,'character')[0][1].length,2);
    assert.equal(Metadata.groups(view,'thread')[0][1].length,1);
    assert.equal(Metadata.pageName(view.maps[0].events[0].pages[0],0),'拒绝后的回访');
    assert.equal(Metadata.pageName({},2),'页 3');
    const text=Files.request({method:'encode',value:view}).text;
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'story-metadata-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'record.lua');fs.writeFileSync(file,text);
    assert.deepEqual(Files.read(fs,file),view);
    assert.equal(JSON.stringify(view),before);
});

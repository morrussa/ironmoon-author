const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dom=require('./helpers/mini-dom.cjs');

test('opening runtime observation before the first playtest shows feedback and a working close action',async()=>{
    const context=dom.createContext({require,reactor:{playtestManager:{lastPreview:null}}});
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ironmoon/StoryPlaytest.js'),'utf8')
        +'\nthis.Playtest=IronmoonStoryPlaytest;',context);
    const controller={currentProject:{path:'isolated-author'},databaseManager:{data:{system:{}}}};
    await context.Playtest.show(controller,{view:'inspect'});
    const panel=context.document.querySelector('[aria-label="试玩设置与观察"]');
    assert.ok(panel.textContent.includes('本工程尚无试玩观察'));
    assert.ok(panel.querySelectorAll('button').some(button=>button.textContent==='起始状态列表'));
    assert.equal(await context.Playtest.close(),true);
    assert.equal(panel.isConnected,false);
});

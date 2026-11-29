const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const History=require('../src/ironmoon/PreviewHistory.js');
test('preview evidence remains selectable after restart without claiming an old process is running',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'reactor-preview-history-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    fs.mkdirSync(path.join(root,'data'));fs.writeFileSync(path.join(root,'data/System.json'),'{}');
    const preview={id:'one',projectPath:root,sourceMap:1,state:'running',workspace:'a'.repeat(64),author:'b'.repeat(64),
        inspection:path.join(root,'log.json'),sources:History.sources(root),steps:'先拒绝，再回来'};
    History.remember(preview);
    const again=History.read(root)[0];assert.equal(again.steps,preview.steps);
    assert.equal(History.select(root,again).state,'recorded');
    assert.deepEqual(History.changed(root,again),[]);
    fs.writeFileSync(path.join(root,'data/System.json'),'{"changed":true}');
    assert.deepEqual(History.changed(root,again),['data/System.json']);
    assert.match(History.handoff(again),/先拒绝，再回来/);
    History.remember({...preview,state:'closed'});assert.equal(History.read(root).length,1);
    assert.throws(()=>History.select(path.join(root,'other'),again),/其他/);
});

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const Connection=require('../src/ironmoon/GameConnection.js');
test('local connection repair preserves author configuration and refuses concurrent writes',()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'reactor-connect-')),game=path.join(root,'game'),author=path.join(root,'author');
    fs.mkdirSync(path.join(game,'tools'),{recursive:true});fs.mkdirSync(path.join(author,'.ironmoon'),{recursive:true});
    fs.writeFileSync(path.join(game,'game.project'),'[project]');fs.writeFileSync(path.join(game,'tools','run_reactor_map.ps1'),'');
    const config=JSON.stringify({version:1,id:'qa',defoldRoot:'missing',qaNamespace:'connection_qa'});
    fs.writeFileSync(path.join(author,'ironmoon.project.json'),config);
    fs.writeFileSync(path.join(author,'.ironmoon','local.json'),JSON.stringify({keep:7}));
    const baseline=Connection.local(author);
    assert.throws(()=>Connection.save(author,path.join(root,'missing'),baseline),/does not exist/);
    assert.equal(Connection.local(author).bytes,baseline.bytes);
    Connection.save(author,game,baseline);
    assert.equal(Connection.target(author),game);
    assert.equal(Connection.local(author).value.keep,7);
    assert.equal(fs.readFileSync(path.join(author,'ironmoon.project.json'),'utf8'),config);
    assert.throws(()=>Connection.save(author,game,baseline),/其他操作/);
    // The disposable test owns this exact freshly-created directory.
    fs.rmSync(root,{recursive:true,force:true});
});

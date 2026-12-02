const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const Files = require('../src/ironmoon/AuthorFiles.js');
const Client = require('../src/ironmoon/LuaStorageClient.cjs');

test('persistent Lua storage keeps async and atomic requests ordered and survives request errors', async () => {
    const options = Files.clientOptions();
    const first = Client.requestAsync({method:'encode',value:{text:'中文第一条'}},options);
    const sync = Client.request({method:'encode',value:{text:'同步事务'}},options);
    const last = Client.requestAsync({method:'encode',value:{text:'末条🙂'.repeat(20000)}},options);
    assert.match((await first).text,/中文第一条/);
    assert.match(sync.text,/同步事务/);
    assert.ok((await last).text.includes('末条🙂'.repeat(20000)));
    await assert.rejects(()=>Client.requestAsync({method:'missing'},options),/Unknown/);
    assert.match((await Client.requestAsync({method:'encode',value:{ok:true}},options)).text,/true/);
});

test('asynchronous serialization leaves the event loop available', async () => {
    let ticked = false;
    const request = Files.requestAsync({method:'encode_many',values:[{cells:Array(128*128*6).fill(1)}]});
    setImmediate(()=>{ ticked = true; });
    const response = await request;
    assert.equal(ticked,true);
    assert.equal(response.texts.length,1);
});

test('asynchronous read rejects concurrent source changes and retains the external bytes', async t => {
    const base = path.resolve(__dirname,'../../.ironmoon-local');
    fs.mkdirSync(base,{recursive:true});
    const folder = fs.mkdtempSync(path.join(base,'storage-race-')), file = path.join(folder,'author.lua');
    fs.writeFileSync(file,'return { text = "before" }\n');
    t.after(()=>{ Files.cache.delete(file); fs.rmSync(folder,{recursive:true,force:true}); });
    const request = Files.preload([file]);
    fs.writeFileSync(file,'return { text = "external" }\n');
    await assert.rejects(()=>request,/changed while loading/);
    assert.equal((await Files.readAsync(fs,file)).text,'external');
    assert.match(fs.readFileSync(file,'utf8'),/external/);
});

test('failed process startup reports an error and a new client can recover', async () => {
    await assert.rejects(()=>Client.requestAsync({method:'encode',value:{}},
        {executable:path.join(__dirname,'missing-luajit.exe'),script:'missing.lua'}),/ENOENT|exited/);
    Client.close();
    assert.match((await Files.requestAsync({method:'encode',value:{recovered:true}})).text,/true/);
    Client.close();
});

test('a parse error is preserved for unchanged bytes and identifies a concurrent change otherwise', async t => {
    const file = path.resolve(__dirname,'probe.lua');
    const before = Buffer.from('invalid'), after = Buffer.from('return {}');
    let bytes = before, change = false;
    const view = {existsSync: p => p === file, readFileSync: () => bytes};
    const parseError = new Error('invalid Lua syntax');
    t.mock.method(Files,'requestAsync',async () => {
        if (change) bytes = after;
        throw parseError;
    });
    await assert.rejects(Files.preload([file],view),error=>error === parseError);
    change = true;
    await assert.rejects(Files.preload([file],view),/changed while loading/);
    assert.equal(Files.cache.has(file),false);
});

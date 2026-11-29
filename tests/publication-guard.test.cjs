const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {validate,allowedRemotes}=require('../tools/check-publication.cjs');
test('publication refuses unknown files, private paths and credential-shaped text',()=>{
    const manifest={files:{'src/example.lua':'text','_local/game.lua':'text'}};
    assert.throws(()=>validate('story.lua',Buffer.from('story'),manifest),/Unreviewed/);
    assert.throws(()=>validate('_local/game.lua',Buffer.from('game'),manifest),/forbidden/);
    assert.throws(()=>validate('src/example.lua',Buffer.from('ghp_'+'a'.repeat(36)),manifest),/credential/);
    assert.doesNotThrow(()=>validate('src/example.lua',Buffer.from('return {}'),manifest));
});
test('approved asset names cannot carry replacement content or hidden binaries',()=>{
    const image=Buffer.from([0,1,2]),digest=crypto.createHash('sha256').update(image).digest('hex');
    const manifest={files:{'editor/images/example.png':[digest],'src/example.lua':'text'}};
    assert.doesNotThrow(()=>validate('editor/images/example.png',image,manifest));
    assert.throws(()=>validate('editor/images/example.png',Buffer.from([0,1,3]),manifest),/Unreviewed binary/);
    assert.throws(()=>validate('src/example.lua',image,manifest),/Unreviewed binary/);
    assert.equal(allowedRemotes.has('https://github.com/morrussa/ironmoon-runtime-private.git'),false);
});

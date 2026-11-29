// Use the actual editor's new-project and Lua storage boundaries.
const fs = require('node:fs'), path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const editorRequire = createRequire(path.join(root, 'editor/package.json'));
global.IronmoonAuthoring = require('../editor/src/ironmoon/Authoring.js');
const files = require('../editor/src/ironmoon/AuthorFiles.js');
const atomic = require('../editor/src/utils/FsAtomic.js');
const create = require('../editor/src/ironmoon/NewProject.js').create;
const target = path.resolve(process.argv[2] || path.join(root, '.local/example'));
const manager = {
    fs, path, isSafeProjectName: name => /^[A-Za-z0-9_-]+$/.test(name),
    getEngineVersion: () => '0.1.0',
    _writeFileAtomic: (api, file, text) => atomic(api, files.resolve(file),
        files.resolve(file).endsWith('.lua') ? files.request({method:'encode', value:JSON.parse(text)}).text : text, 'utf8'),
};
// NewProject resolves pngjs from its own editor module location.
editorRequire.resolve('pngjs');
(async () => {
    await create(manager, target, 'Example', path.join(root, 'reference-runtime'));
    const mapFile = path.join(target, 'data/Map001.json');
    const map = files.read(fs, mapFile);
    map.events.push({id:1, ironmoonId:'example_event', name:'Example greeting', x:9, y:6,
        pages:[{ironmoonId:'example_page', conditions:{}, image:{characterName:'',characterIndex:0,
            direction:2,pattern:1,tileId:0}, trigger:0, priorityType:1, through:false, moveType:0,
            moveSpeed:3,moveFrequency:3,walkAnime:true,stepAnime:false,directionFix:false,
            moveRoute:{repeat:true,skippable:false,wait:false,list:[{code:0,parameters:[]}]},
            list:[{code:101,indent:0,parameters:['',0,0,2,'']},
                {code:401,indent:0,parameters:['Welcome. This is a neutral authoring example.']},
                {code:0,indent:0,parameters:[]}]}]});
    manager._writeFileAtomic(fs, mapFile, JSON.stringify(map));
    console.log('Created example: ' + target);
    files.client().close?.();
})().catch(error => { console.error(error); process.exitCode = 1; });

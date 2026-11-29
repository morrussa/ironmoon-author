'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { PNG } = require('pngjs');
const Resource = require('../src/ResourceManager.js');
const Assets = require('../src/utils/AssetFiles.js');
const atomic = require('../src/utils/FsAtomic.js');
const audio = require('./helpers/ironmoon-audio.cjs');

function fixture(t, category, name, bytes) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ironmoon-resource-identity-'));
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const options = { fs, path, assetFiles: Assets, projectRoot: root, writeAtomic: atomic,
        folder: Resource.folderDefinitions().find(value => value.id === category),
        sourceName: name, sourceBytes: bytes, subfolder: 'Chapter', validateAudio: audio.validate };
    return { root, options, first: Resource.importBytes(options) };
}

test('a picture replacement retains the original directory, reference name and file identity casing', t => {
    const image = new PNG({ width: 2, height: 2 }); image.data.fill(255);
    const f = fixture(t, 'pictures', 'scene.png', PNG.sync.write(image));
    const options = { ...f.options, sourceName: 'Scene.PNG', subfolder: 'chapter' };
    const collision = Resource.importBytes(options);
    const result = Resource.importBytes({ ...options, replaceRecords: collision.existing });
    assert.equal(result.destination, f.first.destination);
    assert.equal(result.logicalName, 'Chapter/scene');
    assert.equal(fs.readdirSync(path.join(f.root, 'img/pictures/Chapter')).join(','), 'scene.png');
});

test('cross-format audio replacement keeps the old logical stem while changing only the format',
    { skip: !audio.available }, t => {
        const f = fixture(t, 'se', 'rain.wav', audio.wav());
        const options = { ...f.options, sourceName: 'RAIN.OGG', subfolder: 'chapter', sourceBytes: audio.ogg() };
        const collision = Resource.importBytes(options);
        const result = Resource.importBytes({ ...options, replaceRecords: collision.existing });
        assert.equal(result.logicalName, 'Chapter/rain');
        assert.equal(path.relative(f.root, result.destination).replace(/\\/g, '/'), 'audio/se/Chapter/rain.ogg');
        assert.ok(result.recoveryDirectory);
    });

test('the real complete game converter retains the authored picture reference after a case-only replacement',
    { skip: !require('./helpers/scene-game.cjs').external && 'Requires an explicitly selected full game' }, () => {
        const script = String.raw`
import json,sys,subprocess
from pathlib import Path
sys.path[:0]=['tests','tools']
import rpgmaker_maps_test as fixtures
import import_rpgmaker_maps as maps
f=fixtures.MapTests();f.setUp()
try:
 editor=Path(sys.argv[1]);image=f.project/'img/tilesets/B.png'
 js="""const fs=require('fs'),path=require('path'),root=process.argv[1],editor=process.argv[2];
 const R=require(path.join(editor,'src/ResourceManager.js'));
 const options={fs,path,projectRoot:root,assetFiles:require(path.join(editor,'src/utils/AssetFiles.js')),
 writeAtomic:require(path.join(editor,'src/utils/FsAtomic.js')),folder:R.folderDefinitions().find(f=>f.id==='pictures'),
 sourceName:process.argv[3],sourceBytes:fs.readFileSync(process.argv[4])};
 let r=R.importBytes(options);if(r.collision)r=R.importBytes({...options,replaceRecords:r.existing});"""
 def add(name):
  subprocess.run(['node','-e',js,str(f.project),str(editor),name,str(image)],check=True)
 def row(code,*p):return {'code':code,'indent':0,'parameters':list(p)}
 f.source['events']=[None,{'id':1,'ironmoonId':'qa:picture','name':'QA','x':2,'y':2,
  'pages':[{'ironmoonId':'first','conditions':{},'image':{},'priorityType':0,'trigger':0,
   'list':[row(231,1,'scene',0,0,0,0,100,100,255,0),row(0)]}]}]
 f.write('data/Map001.json',f.source)
 add('scene.png');before=f.importer();before.convert()
 add('Scene.png');after=f.importer();after.convert()
 assert before.bindings['pictures']==after.bindings['pictures']
 assert before.maps['reactor_test_1'][0]['events']==after.maps['reactor_test_1'][0]['events']
 print('picture reference and complete map conversion preserved')
finally:f.doCleanups()
`;
        const result = spawnSync('python', ['-I', '-B', '-X', 'utf8', '-c', script,
            path.resolve(__dirname, '..')], { cwd: audio.gameRoot, encoding: 'utf8', timeout: 30000, windowsHide: true });
        assert.equal(result.status, 0, result.stdout + result.stderr);
    });

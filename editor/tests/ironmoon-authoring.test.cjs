const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const Authoring=require('../src/ironmoon/Authoring.js');
const ReferencesEditor=require('../src/ironmoon/ContentEditor.js');
const RRJson=require('../src/utils/JsonFiles.js');
const BranchEditor=require('../src/event/commands/ConditionalBranchEditor.js');
const VariablesEditor=require('../src/event/commands/ControlVariablesEditor.js');
const BattleEditor=require('../src/event/commands/BattleProcessingEditor.js');
const root=path.resolve(__dirname,'..');
test('author navigation and defaults expose only the Defold contract',()=>{
    assert.deepEqual([...Authoring.types],['tilesets','commonEvents','actors','items','weapons','armors','troops','system1']);
    assert.equal(Authoring.defaults().skills,undefined);
    assert.deepEqual(Authoring.defaults().items,{name:'新引用',note:''});
    for(const type of ['classes','skills','enemies'])assert.equal(Authoring.defaults()[type],undefined);
    assert.notEqual(Authoring.defaults().tilesets.flags,Authoring.defaults().tilesets.flags);
});
test('the startup document has no removed scripts or author actions',()=>{
    const text=fs.readFileSync(path.join(root,'index.html'),'utf8');
    assert.ok(!text.includes('map-storey-cut'));
    for(const name of ['DatabaseTraitEditor','DatabaseEffectEditor','ActionScopes','ActionElements',
        'ActionRepeats','ActionSecondaryDamage','AnimationPickerModal','ResourcePools','NwVersionPicker'])
        assert.ok(!text.includes(name),name);
    for(const action of ['forge-launcher','build-tool','battle-setup','install-runtime','build-deployment','dist-editor','manage-plugins','import-project'])
        assert.ok(!text.includes('data-action="'+action+'"'),action);
    for(const source of [...text.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m=>m[1])){
        assert.ok(fs.existsSync(path.join(root,source)),source);
        assert.ok(!source.includes('/forge/')&&!source.includes('/legacy/'),source);
    }
});
test('new projects contain only author data and point at the selected game',async t=>{
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ironmoon-author-'));
    t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
    const game=path.join(directory,'game'),target=path.join(directory,'author');
    fs.mkdirSync(game);fs.writeFileSync(path.join(game,'game.project'),'[project]\ntitle=Fixture\n');
    const context={require,console,IronmoonAuthoring:Authoring};
    vm.runInNewContext(fs.readFileSync(path.join(root,'src/ironmoon/NewProject.js'),'utf8'),context);
    const manager={fs,path,isSafeProjectName:()=>true,getEngineVersion:()=> 'test',
        _writeFileAtomic:(api,file,value)=>api.writeFileSync(file,value)};
    assert.equal(await context.IronmoonNewProject.create(manager,target,'项目',game),true);
    assert.ok(!fs.existsSync(path.join(target,'js'))&&!fs.existsSync(path.join(target,'package.json')));
    const settings=JSON.parse(fs.readFileSync(path.join(target,'ironmoon.project.json')));
    assert.equal(path.resolve(target,settings.defoldRoot),game);
    assert.equal(settings.authoringMode,'overworld');
    for(const file of ['Skills','Classes','Enemies'])assert.ok(!fs.existsSync(path.join(target,'data',file+'.json')));
    const system=JSON.parse(fs.readFileSync(path.join(target,'data/System.json')));
    assert.equal(system.tileSize,32);assert.deepEqual(system.partyMembers,[1]);
    await assert.rejects(()=>context.IronmoonNewProject.create(manager,target,'项目',game),/目录必须为空/);
});
test('the story contract has no database authoring mode or combat-rule defaults',()=>{
    assert.equal(Authoring.types.size,8);
    assert.equal(Authoring.setMode,undefined);
    for(const type of ['actors','items','weapons','armors','troops'])
        assert.deepEqual(Authoring.defaults()[type],{name:'新引用',note:''});
});
test('changing a content reference preserves author notes, old rules and record identity',()=>{
    const editor=new ReferencesEditor({databaseManager:{}});
    const entry={id:5,name:'事件名',effects:[{code:11,value2:37}],custom:'keep',
        note:'作者原话 $&\n<ironmoon>{"ref":"heal","other":"保留"}</ironmoon>'};
    editor.setReference(entry,'ether');
    assert.equal(entry.id,5);
    assert.deepEqual(entry.effects,[{code:11,value2:37}]);
    assert.equal(entry.custom,'keep');
    assert.ok(entry.note.startsWith('作者原话 $&\n'));
    assert.deepEqual(editor.reference(entry),{ref:'ether',other:'保留'});
});
test('a saved reference stays editable after reopening; only a project binding is fixed',t=>{
    const previous=globalThis.document;
    globalThis.document={createElement:()=>({style:{},append(){}})};
    t.after(()=>{globalThis.document=previous;});
    const profile={references:{items:[{id:'heal',name:'药'},{id:'ether',name:'灵感'}]},
        bindings:{items:{1:'heal'}},fixed_bindings:{items:{}}};
    const editor=new ReferencesEditor({databaseManager:{},callbacks:{getIronmoonProfile:()=>profile}});
    editor.form=()=>({append(){}});
    const entry={id:1,name:'药',note:'<ironmoon>{"ref":"heal"}</ironmoon>'};
    let reference;
    editor.field=(_form,label,value,write)=>{const input={value,write,append(){}};if(label==='引用游戏内容')reference=input;return input;};
    const original=JSON.stringify(entry);
    editor.show({},entry,'items');
    assert.equal(JSON.stringify(entry),original);
    assert.ok(!reference.disabled);
    reference.write('ether');
    profile.bindings.items[1]='ether';
    editor.show({},JSON.parse(JSON.stringify(entry)),'items');
    assert.equal(reference.value,'ether');
    assert.ok(!reference.disabled);
    profile.fixed_bindings.items[1]='ether';
    editor.show({},entry,'items');
    assert.equal(reference.disabled,true);
});
function databaseFixture(t){
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ironmoon-overworld-'));
    t.after(()=>{
        assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));
        fs.rmSync(directory,{recursive:true,force:true});
    });
    const create=(name,mode)=>{
        const project=path.join(directory,name);
        fs.mkdirSync(path.join(project,'data'),{recursive:true});
        fs.writeFileSync(path.join(project,'ironmoon.project.json'),'\uFEFF'+JSON.stringify({version:1,id:name,authoringMode:mode}));
        for(const file of ['Actors','Items','Weapons','Armors','Troops','Tilesets','CommonEvents'])
            fs.writeFileSync(path.join(project,'data',file+'.json'),'[null]');
        fs.writeFileSync(path.join(project,'data/System.json'),'{"partyMembers":[]}');
        return project;
    };
    const Manager=vm.runInNewContext(fs.readFileSync(path.join(root,'src/DatabaseManager.js'),'utf8')+'\nDatabaseManager',
        {console,require,RRJson});
    const db=new Manager();db.fs=fs;db.path=path;
    return {db,create};
}
test('story saves and recovery snapshots do not read, rewrite or delete retired databases',async t=>{
    const {db,create}=databaseFixture(t),project=create('story');
    const retired=['Classes','Skills','Enemies'];
    for(const file of retired)fs.writeFileSync(path.join(project,'data',file+'.json'),'{ legacy data needing repair');
    const before=retired.map(file=>fs.readFileSync(path.join(project,'data',file+'.json')));
    assert.equal(await db.loadAllData(project),true);
    assert.equal(db.dataFiles.length,8);
    db.data.items.push({id:1,name:'物品引用',note:'<ironmoon>{"ref":"heal"}</ironmoon>'});
    db.data.skills.push({id:1,name:'must not leak'});
    const Safety=require('../src/ironmoon/ProjectSafety.js');
    const previousBridge=globalThis.IronmoonDefoldBridge;
    globalThis.IronmoonDefoldBridge={forController:()=>true};
    t.after(()=>{globalThis.IronmoonDefoldBridge=previousBridge;});
    Safety.snapshot({projectLoaded:true,currentProject:{path:project},databaseManager:db,
        captureProjectOwnership:()=>({}),verifyProjectOwnership(){},isProjectDirty:()=>false});
    const snapshot=JSON.parse(fs.readFileSync(path.join(project,'.ironmoon/recovery.json'),'utf8'));
    assert.ok(!Object.keys(snapshot.files).some(file=>/\/(Skills|Classes|Enemies)\.json$/.test(file)));
    assert.equal(await db.saveAllData(project),true);
    for(const [index,file] of retired.entries())
        assert.deepEqual(fs.readFileSync(path.join(project,'data',file+'.json')),before[index]);
    assert.equal(await db.loadAllData(project),true);
    assert.equal(db.data.items[1].name,'物品引用');
    assert.deepEqual(JSON.parse(JSON.stringify(db.data.skills)),[]);
});
test('opening another project cannot leak legacy records or create absent rule files',async t=>{
    const {db,create}=databaseFixture(t),legacy=create('legacy'),story=create('story');
    for(const file of ['Classes','Skills','Enemies'])
        fs.writeFileSync(path.join(legacy,'data',file+'.json'),'[null,{"id":1,"name":"保留旧数据"}]');
    assert.equal(await db.loadAllData(legacy),true);
    assert.equal(db.dataFiles.length,8);
    assert.deepEqual(JSON.parse(JSON.stringify(db.data.skills)),[]);
    db.data.skills=[null,{id:1,name:'must not leak'}];
    assert.equal(await db.loadAllData(story),true);
    assert.equal(db.dataFiles.length,8);
    db.data.items.push({id:1,name:'引用'});
    assert.equal(await db.saveAllData(story),true);
    for(const file of ['Classes','Skills','Enemies'])
        assert.ok(!fs.existsSync(path.join(story,'data',file+'.json')));
});
test('config-only references reserve their numbers without rewriting source until an author edits',async t=>{
    const {db,create}=databaseFixture(t),project=create('story');
    const file=path.join(project,'data/Actors.json'),before=fs.readFileSync(file);
    const profile={fixed_bindings:{actors:{1:'hero'}},references:{actors:[{id:'hero',name:'主角引用'}]}};
    assert.equal(await db.loadAllData(project,profile),true);
    assert.equal(db.data.actors[1].name,'主角引用');
    assert.equal(await db.saveAllData(project),true);
    assert.deepEqual(fs.readFileSync(file),before);
    const entry=db.addEntry('actors',{name:'同伴引用',note:'<ironmoon>{"ref":"hood"}</ironmoon>'});
    assert.equal(entry.id,2);
    assert.equal(await db.saveAllData(project),true);
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(saved[1].id,1);assert.equal(saved[2].id,2);
});
test('event forms offer story conditions and game queries without scripts or combat-only fields',()=>{
    assert.deepEqual(BranchEditor.TABS.flatMap(tab=>tab.types),[0,1,2,3,4,6,7,8,9,10,100]);
    assert.deepEqual(VariablesEditor.gameDataTypes().map(type=>type.value),[0,1,2,3,5,7]);
    assert.equal(VariablesEditor.gameDataDefaults(3).param2,2,'new actor queries start on HP, not level');
    const source=fs.readFileSync(path.join(root,'src/event/commands/ControlVariablesEditor.js'),'utf8');
    const panel=source.slice(source.indexOf('createOperandPanel() {'),source.indexOf('createOperandPanel() {')+1000);
    assert.ok(!panel.includes("label: 'Script'")&&!panel.includes("label: 'Advanced Math'"));
});
test('retired event parameters remain intact instead of being silently rewritten on save',async t=>{
    const previous=globalThis.RRDialog,alerts=[];
    globalThis.RRDialog={alert:message=>alerts.push(message)};
    t.after(()=>{globalThis.RRDialog=previous;});
    const branch=new BranchEditor({},{});
    branch.parseCommand({code:111,parameters:[12,'legacy_script()']});
    let stored=false;branch.callback=()=>{stored=true;};
    const before=JSON.stringify(branch.buildParameters());
    branch.save();assert.equal(stored,false);
    assert.equal(JSON.stringify(branch.buildParameters()),before);
    const variables=new VariablesEditor({},{});
    variables.loadCommand({code:122,parameters:[1,1,0,4,'legacy_script()',0,0]});
    variables.callback=()=>{stored=true;};
    const command=JSON.stringify(variables.buildCommand());
    variables.save();assert.equal(stored,false);
    assert.equal(JSON.stringify(variables.buildCommand()),command);
    const battle=new BattleEditor({},{});battle.designation=1;battle.troopId=7;
    battle.callback=()=>{stored=true;};
    await battle.save();assert.equal(stored,false);
    assert.equal(battle.buildCommand().parameters[0],1);
    assert.equal(alerts.length,3);
});

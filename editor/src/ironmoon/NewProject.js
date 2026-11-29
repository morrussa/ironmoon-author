(function(root) {
    async function create(manager, target, name, gameRoot) {
        const fs=manager.fs, path=manager.path;
        if (!manager.isSafeProjectName(name)) throw new Error('工程名必须是单个文件夹名称。');
        gameRoot=path.resolve(gameRoot || '');
        if (!fs.existsSync(path.join(gameRoot,'game.project'))) throw new Error('请通过 Start-IronmoonEditor.ps1 指定有效的 Defold 工程。');
        target=path.resolve(target);
        if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.lstatSync(target).isSymbolicLink()
            || fs.readdirSync(target).length)) throw new Error('新工程目录必须为空且不能是符号链接。');
        fs.mkdirSync(target,{recursive:true});
        for (const folder of ['data','img/characters','img/tilesets','img/pictures','img/parallaxes',
            'audio/bgm','audio/bgs','audio/me','audio/se']) fs.mkdirSync(path.join(target,folder),{recursive:true});
        const defaults=root.IronmoonAuthoring.defaults();
        // A passable neutral tile makes the empty project playable before importing art.
        const {PNG}=require('pngjs');
        const png=new PNG({width:512,height:512});
        for(let y=0;y<32;y++)for(let x=32;x<64;x++){
            const at=(y*512+x)*4;png.data[at]=80;png.data[at+1]=88;png.data[at+2]=96;png.data[at+3]=255;
        }
        fs.writeFileSync(path.join(target,'img/tilesets/Blank.png'),PNG.sync.write(png));
        defaults.tilesets.tilesetNames[5]='Blank';defaults.tilesets.flags[1]=0;
        const id='project_'+require('crypto').randomUUID().replaceAll('-','').slice(0,16);
        const write=(file,value)=>manager._writeFileAtomic(fs,path.join(target,file),JSON.stringify(value,null,2)+'\n','utf8');
        // Establish the format before any logical JSON author path is resolved.
        // The marker is immediately replaced through the shared Lua serializer.
        const atomic = root.RRWriteFileAtomicSync || (typeof module !== 'undefined' && module.exports
            ? require('../utils/FsAtomic.js') : require('../src/utils/FsAtomic.js'));
        atomic(fs,path.join(target,'ironmoon.project.lua'),'return {}\n','utf8');
        write('ironmoon.project.json',{version:1,id,defoldRoot:path.relative(target,gameRoot).replaceAll('\\','/'),
            output:'maps/reactor_generated',qaNamespace:id+'_qa',authoringMode:'overworld'});
        write('project.rpgreactor',{name,version:manager.getEngineVersion(),engine:'Ironmoon Reactor'});
        for (const [type,file] of [['actors','Actors'],['items','Items'],
            ['weapons','Weapons'],['armors','Armors'],['troops','Troops'],['tilesets','Tilesets'],
            ['commonEvents','CommonEvents']]) {
            if(!defaults[type])continue;
            const record=type==='actors'?{id:1,name:'主角',note:'<ironmoon>{"ref":"hero"}</ironmoon>'}:
                type==='tilesets'?{...defaults[type],id:1}:null;
            write('data/'+file+'.json',record?[null,record]:[null]);
        }
        write('data/System.json',{gameTitle:name,versionId:1,tileSize:32,startMapId:1,startX:8,startY:6,partyMembers:[1],
            switches:['','开关 1'],variables:['','变量 1'],elements:['','Physical'],skillTypes:['','Skills'],
            weaponTypes:['','Weapon'],armorTypes:['','Armor'],equipTypes:['','Weapon','Shield','Head','Body','Accessory'],
            terms:{basic:[],commands:[],params:[],messages:{}}});
        write('data/MapInfos.json',[null,{id:1,name:'Map001',parentId:0,order:1,expanded:true,scrollX:0,scrollY:0}]);
        write('data/Map001.json',{width:20,height:13,tilesetId:1,scrollType:0,displayName:'',note:'',
            data:[...new Array(20*13).fill(1),...new Array(20*13*5).fill(0)],events:[null],encounterList:[],encounterStep:30,
            autoplayBgm:false,autoplayBgs:false,bgm:{name:'',volume:90,pitch:100,pan:0},bgs:{name:'',volume:90,pitch:100,pan:0},
            parallaxName:'',parallaxLoopX:false,parallaxLoopY:false,parallaxSx:0,parallaxSy:0});
        return true;
    }
    root.IronmoonNewProject={create};
    if(typeof module!=='undefined')module.exports=root.IronmoonNewProject;
})(globalThis);

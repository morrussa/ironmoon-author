// The fork edits Defold author data. This is its UI contract, not a second runtime.
(function(root) {
    if (typeof process!=='undefined' && process.env.IRONMOON_EDITOR_QA_PROJECT && typeof window!=='undefined') {
        const record=value=>{
            const fs=require('fs'),path=require('path');
            fs.appendFileSync(path.join(path.dirname(process.env.IRONMOON_EDITOR_QA_PROJECT),'startup-errors.log'),String(value)+'\n');
        };
        window.addEventListener('error',event=>record(event.error?.stack || event.message));
        window.addEventListener('unhandledrejection',event=>record(event.reason?.stack || event.reason));
    }
    const pages = [
        {name:'地图与事件',pages:[{name:'图块',type:'tilesets'},{name:'公共事件',type:'commonEvents'}]},
        {name:'游戏内容引用',pages:[{name:'队员引用',type:'actors'},{name:'物品引用',type:'items'},
            {name:'武器引用',type:'weapons'},{name:'防具引用',type:'armors'},{name:'遭遇引用',type:'troops'}]},
        {name:'工程',pages:[{name:'初始设置',type:'system1'}]}
    ];
    const actions = new Set(['new-project','open-project','close-project','save-project','save-project-as','save-all',
        'save','playtest','exit','options','devtools','about','toggle-event-mode','open-database','audio-player',
        'resource-manager','undo','redo','shadow-pen','eraser']);
    const clone = value => JSON.parse(JSON.stringify(value));
    const defaultsCapabilities = {
        version: 1, map_width: 128, map_height: 128, self_switches: ['A', 'B', 'C', 'D'],
        screen_width: 1280, screen_height: 832,
        event_priorities: [0, 1, 2],
        route_commands: [...Array.from({length:30}, (_, i) => i), 35, 36, 37, 38, 42],
        npc_route_commands: [35, 36, 37, 38, 42]
    };
    const capabilities = controller => controller?.ironmoonProfile?.capabilities || defaultsCapabilities;
    const selfSwitches = (controller, current) => {
        const allowed = capabilities(controller).self_switches;
        return allowed.includes(current) || !current ? allowed.slice() : [...allowed, current];
    };
    const pictureFields = {pictureIdSource:['direct'],durationSource:['fixed'],blendMode:[0],
        eraseMode:['one'],endPictureIdSource:['direct']};
    const pictureOptions = (property, options, current) => {
        const allowed=pictureFields[property];
        if(!allowed)return options;
        return options.filter(option=>allowed.includes(option.value)||option.value===current)
            .map(option=>allowed.includes(option.value)?option:{...option,text:option.text+'（未支持的旧值）'});
    };
    function pictureIssue(editor, kind) {
        if(kind!=='erase'&&editor.designationType===1){
            const system=editor.databaseManager?.getSystem?.()||{};
            for(const key of ['x','y'])if(!Number.isInteger(editor[key])||editor[key]<1
                ||editor[key]>=(system.variables||[]).length||system.variableTypes?.[editor[key]]==='string')
                return `${key.toUpperCase()} 位置变量：请选择现有数字变量。原编号已保留。`;
        }
        if(editor.pictureIdSource!=='direct' || kind==='erase'&&editor.eraseMode!=='one'
            || kind!=='erase'&&editor.blendMode!==0 || kind==='move'&&editor.durationSource!=='fixed'
            || kind==='show'&&(editor.initialAngleEnabled||editor.customAnchorEnabled||editor.waveEnabled)
            || kind==='move'&&(editor.angleMode!=='keep'||editor.anchorMode!=='keep'||editor.waveMode!=='keep')) {
            return '这些旧图片扩展尚未接入游戏，原指令保持不变。请先恢复标准参数；角度等演出可使用「游戏与演出操作 → 图片演出」。';
        }
        if(kind!=='erase'&&(!Number.isFinite(editor.scaleX)||!Number.isFinite(editor.scaleY)
            ||editor.scaleX<=0||editor.scaleY<=0||editor.scaleX>2000||editor.scaleY>2000))return '图片缩放须大于 0 且不超过 2000%。';
        return '';
    }
    function pictureNotice(editor, kind) {
        const section=document.createElement('div'),text=document.createElement('p');
        text.textContent='更多图片变换可使用「游戏与演出操作 → 图片演出」。';
        section.append(text);
        if(pictureIssue(editor,kind)){
            text.textContent=pictureIssue(editor,kind);
            const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';
            button.textContent='恢复标准图片参数';
            button.onclick=async()=>{
                if(!await RRDialog.confirm('清除本条指令的旧图片扩展？混合改为普通；动态图片编号或批量删除改为图片 #1，动态时长改为 60 帧。图片资源和位置保留。',{title:'恢复标准图片参数',danger:true}))return;
                if(editor.pictureIdSource!=='direct'||kind==='erase'&&editor.eraseMode!=='one')editor.pictureId=1;
                if(editor.durationSource==='variable')editor.duration=60;
                Object.assign(editor,{pictureIdSource:'direct',durationSource:'fixed',blendMode:0,eraseMode:'one',
                    initialAngleEnabled:false,customAnchorEnabled:false,waveEnabled:false,
                    angleMode:'keep',anchorMode:'keep',waveMode:'keep'});
                if(!Number.isInteger(editor.pictureId)||editor.pictureId<1||editor.pictureId>100)editor.pictureId=1;
                editor.renderContent();
            };
            section.append(button);
        }
        return section;
    }
    function defaults() {
        return {
            actors:{name:'新引用',note:''},items:{name:'新引用',note:''},
            weapons:{name:'新引用',note:''},armors:{name:'新引用',note:''},troops:{name:'新引用',note:''},
            tilesets: {name:'新图块',mode:1,tilesetNames:['','','','','','','','',''],
                flags:root.RRTilesetSheets?.defaultFlags?.() || Object.assign(new Array(8192).fill(0),{0:16}),note:''},
            commonEvents:{name:'新公共事件',trigger:0,switchId:1,list:[{code:0,indent:0,parameters:[]}]}
        };
    }
    root.IronmoonAuthoring = {mode:'overworld',pages,capabilities,selfSwitches,pictureOptions,pictureIssue,pictureNotice,
        types:new Set(pages.flatMap(section=>section.pages.map(page=>page.type))),actions,defaults,clone};
    if (typeof module !== 'undefined') module.exports=root.IronmoonAuthoring;
})(globalThis);

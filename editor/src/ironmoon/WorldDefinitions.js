// Narrative metadata shares System's atomic save and the game's Lua validation.
class IronmoonWorldDefinitions {
    static empty() { return {version:1,states:[],people:[],threads:[],predicates:[],effects:[]}; }
    static definition(db,kind,number) {
        return db?.getSystem?.()?.ironmoonWorld?.states?.find(s=>s.kind===kind && s.number===number);
    }
    static async validate(projectPath,schema,previous) {
        const path=require('path'), Bridge=typeof IronmoonDefoldBridge!=='undefined'?IronmoonDefoldBridge:require('./DefoldBridge.js');
        const Files=Bridge.authorFiles(), config=Bridge.readConfig(projectPath);
        return new Promise((resolve,reject)=>{
            const child=require('child_process').execFile(process.env.IRONMOON_LUA_EXECUTABLE||'luajit',
                [path.join(Files.editorRoot(),'tools/backend_cli.lua'),'--game-root',config.defoldRoot,'--request'],
                {windowsHide:true,shell:false,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024},(error,stdout,stderr)=>{
                    try { const result=JSON.parse(stdout);if(error||!result.ok)throw new Error(result.error?.message||stderr||error.message);resolve(result.result); }
                    catch(problem){reject(problem);}
                });
            child.stdin.end(JSON.stringify({id:1,version:1,method:'author.world_validate',params:{schema,previous}}));
        });
    }
    static async show(controller,category='states',identity,options={}) {
        const document=options.document||globalThis.document;
        const db=controller.databaseManager,project=controller.currentProject;
        let system=db.data.system,baseline=JSON.stringify(system.ironmoonWorld||this.empty());
        const form=await IronmoonFormDrafts.open(controller,'world','已有扩展定义',JSON.parse(baseline)),draft=form.value;
        for(const category of ['states','people','threads','predicates','effects'])draft[category] ||= [];
        const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
        overlay.style.cssText='position:fixed;inset:0;z-index:10002;background:#0009;display:flex;align-items:center;justify-content:center;';
        const panel=document.createElement('section');panel.className='rr-modal';
        panel.style.cssText='width:min(1060px,95vw);height:88vh;display:flex;flex-direction:column;padding:18px;gap:10px;';
        panel.setAttribute('role','dialog');panel.setAttribute('aria-label',options.categories?'人物与剧情线':'世界定义');
        const head=document.createElement('div');head.style.cssText='display:flex;gap:8px;flex-wrap:wrap;';
        const feedback=document.createElement('p');feedback.setAttribute('role','status');
        const search=document.createElement('input');search.type='search';search.className='database-field-value';
        search.placeholder='搜索名称或说明';search.setAttribute('aria-label','搜索世界定义');
        const body=document.createElement('div');body.style.cssText='display:flex;gap:16px;flex:1;min-height:0;';
        const list=document.createElement('div');list.style.cssText='width:30%;overflow:auto;display:flex;flex-direction:column;gap:5px;';
        const detail=document.createElement('div');detail.style.cssText='flex:1;overflow:auto;display:flex;flex-direction:column;gap:10px;';
        body.append(list,detail);panel.append(head,feedback,search,body);overlay.append(panel);document.body.append(overlay);
        const close=async()=>{if(await form.close())options.onReturn?.();};
        overlay.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation();void close();}};
        const button=(parent,text,run)=>{
            const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=text;
            b.onclick=async()=>{try{await run();}catch(error){feedback.textContent=error.message;}};parent.append(b);return b;
        };
        const field=(label,value,write,type='text',disabled=false)=>{
            const row=document.createElement('label');row.textContent=label+' ';
            row.style.cssText='display:grid;grid-template-columns:180px minmax(100px,1fr);gap:10px;align-items:center;';
            const input=document.createElement(type==='textarea'?'textarea':'input');
            input.className='database-field-value';input.setAttribute('aria-label',label);
            if(type!=='textarea')input.type=type;
            if(type==='checkbox')input.checked=value;else input.value=value??'';
            input.disabled=disabled;
            input.oninput=()=>write(type==='checkbox'?input.checked:type==='number'?(input.value===''?NaN:Number(input.value)):input.value);
            row.append(input);detail.append(row);return input;
        };
        const select=(label,options,value,write,disabled=false)=>{
            const row=document.createElement('label');row.textContent=label+' ';
            row.style.cssText='display:grid;grid-template-columns:180px minmax(100px,1fr);gap:10px;align-items:center;';
            const input=document.createElement('select');input.className='database-field-value';input.setAttribute('aria-label',label);
            for(const [id,name] of options){const option=document.createElement('option');option.value=id;option.textContent=name;input.append(option);}
            input.value=String(value??'');input.disabled=disabled;input.onchange=()=>write(input.value);
            row.append(input);detail.append(row);return input;
        };
        let original=JSON.parse(baseline);
        let selected=draft[category].find(r=>r.id===identity);
        const edit=record=>{
            selected=record;detail.replaceChildren();
            field('名称',record.name,v=>{record.name=v;});
            field('说明',record.description||'',v=>record.description=v,'textarea');
            field('停用标记（保留历史）',record.retired||false,v=>record.retired=v,'checkbox');
            if(category==='predicates'||category==='effects'){
                const body=document.createElement('div');detail.append(body);
                const context={...db,getSystem:()=>({...system,ironmoonWorld:draft}),
                    getActors:()=>db.getActors(),getItems:()=>db.getItems()};
                if(category==='predicates')IronmoonStoryConditions.editor(body,record.expression,context,v=>record.expression=v);
                else {
                    if(record.when)IronmoonStoryConditions.editor(body,record.when,context,v=>record.when=v);
                    button(detail,record.when?'移除结算条件':'添加结算条件',()=>{
                        if(record.when)delete record.when;else record.when={test:[0,1,0]};edit(record);
                    });
                    for(const [i,write] of record.writes.entries()){
                        const definition=draft.states.find(s=>s.id===write.state);
                        select('修改状态',draft.states.filter(s=>!s.retired||s.id===write.state).map(s=>[s.id,s.name]),
                            write.state,v=>{write.state=v;write.value=draft.states.find(s=>s.id===v).default;edit(record);});
                        if(definition?.type==='enum')select('写入取值',definition.values.map(v=>[v.value,v.name]),write.value,v=>write.value=Number(v));
                        else field('写入值',write.value,v=>write.value=v,definition?.type==='boolean'?'checkbox':'number');
                        button(detail,'移除此修改',()=>{record.writes.splice(i,1);edit(record);});
                    }
                    button(detail,'添加状态修改',()=>{
                        const target=draft.states.find(s=>!s.retired&&!record.writes.some(w=>w.state===s.id));
                        if(!target)throw new Error('请先建立可修改的世界状态。');
                        record.writes.push({state:target.id,value:target.default});edit(record);
                    });
                }
                const note=document.createElement('p');note.textContent='资格只读取状态，不保存计算结果。多处引用同一条定义；共享资格不使用独立开关。';
                if(category==='effects')note.textContent='由事件中的「结算一次性后果」明确调用。条件满足时一起写入并记入本存档历史；再次调用不会重复。演出放在事件中。';
                detail.append(note);return;
            }
            if(category!=='states')return;
            const persisted=original.states.some(s=>s.id===record.id);
            select('类型',[['boolean','是／否'],['integer','整数'],['enum','枚举']],record.type,v=>{
                record.type=v;record.kind=v==='boolean'?'switch':'variable';record.default=v==='boolean'?false:0;
                record.number=(system[record.kind==='switch'?'switches':'variables']||['']).length;
                while(draft.states.some(s=>s!==record&&s.kind===record.kind&&s.number===record.number))record.number++;
                if(v==='enum')record.values ||= [{id:IronmoonDefoldBridge.freshId('value'),name:'初始',value:0}];
                edit(record);
            },persisted);
            const names=system[record.kind==='switch'?'switches':'variables']||[''];
            select('绑定编号',[...names.slice(1).map((n,i)=>[i+1,`#${i+1} ${n||'未命名'}`]),
                [Math.max(names.length,record.number),`#${Math.max(names.length,record.number)} 新编号`]],record.number,v=>record.number=Number(v),persisted);
            select('归属',[['','世界'],...draft.people.map(p=>[p.id,'人物 · '+p.name]),...draft.threads.map(t=>[t.id,'剧情线 · '+t.name])],
                record.owner||'',v=>record.owner=v);
            select('含义',[['fact','实际事实'],['knowledge','角色认知'],['attitude','态度'],['evidence','已呈现的证据']],
                record.meaning||'fact',v=>record.meaning=v);
            if(record.type==='enum') {
                for(const option of record.values) {
                    field(`枚举 ${option.value}`,option.name,v=>option.name=v);
                }
                button(detail,'添加枚举值',()=>{
                    record.values.push({id:IronmoonDefoldBridge.freshId('value'),name:'新取值',
                        value:Math.max(-1,...record.values.map(v=>v.value))+1});edit(record);
                });
                select('默认值',record.values.map(v=>[v.value,v.name]),record.default,v=>record.default=Number(v));
            } else field('默认值',record.default,v=>record.default=v,record.type==='boolean'?'checkbox':'number');
            const note=document.createElement('p');
            note.textContent='持久事实随存档保留。改名不改变身份；编号、类型和既有枚举编码保存后固定。';
            detail.append(note);
        };
        const render=()=>{
            list.replaceChildren();detail.replaceChildren();
            const text=search.value.toLowerCase();
            for(const record of draft[category])if((record.name+' '+(record.description||'')).toLowerCase().includes(text))
                button(list,(record.retired?'已停用 · ':'')+record.name,()=>edit(record));
            if(selected && draft[category].includes(selected))edit(selected);
        };
        for(const [key,name] of [['states','世界状态'],['people','人物'],['threads','剧情线'],['predicates','命名资格'],['effects','后果结算']])
            if(!options.categories||options.categories.includes(key))
                button(head,name,()=>{category=key;selected=null;search.value='';render();});
        button(head,'新建',()=>{
            const record={id:IronmoonDefoldBridge.freshId(category==='states'?'state':category==='predicates'?'predicate':'entity'),
                name:'新'+({states:'状态',people:'人物',threads:'剧情线',predicates:'资格',effects:'后果'})[category]};
            if(category==='predicates')record.expression={all:[{test:[0,1,0]}]};
            if(category==='effects')record.writes=[];
            if(category==='states') {
                let number=system.switches?.length||1;
                while(draft.states.some(s=>s.kind==='switch'&&s.number===number))number++;
                Object.assign(record,{kind:'switch',type:'boolean',number,default:false,meaning:'fact'});
            }
            draft[category].push(record);selected=record;render();
        });
        const save=async()=>{
            if(controller.currentProject!==project||db.data.system!==system||JSON.stringify(system.ironmoonWorld||this.empty())!==baseline)
                throw new Error('定义已在其他窗口变化，请重新打开后编辑。');
            const switches=(system.switches||['']).slice(),variables=(system.variables||['']).slice();
            for(const s of draft.states){
                const names=s.kind==='switch'?switches:variables;
                while(names.length<=s.number)names.push('');
                names[s.number]=s.name;
            }
            if(!await db.saveSystemFields(project.path,{ironmoonWorld:draft,switches,variables}))
                throw new Error('保存未完成；草稿保留。'+(db.lastSystemError||'请查看校验提示。'));
            system=db.data.system;baseline=JSON.stringify(system.ironmoonWorld||this.empty());original=JSON.parse(baseline);
            form.committed();render();
            return true;
        };
        const returned=()=>{if(options.onReturn)options.onReturn();else IronmoonStoryBrowser.show(controller);};
        const foot=document.createElement('div');foot.className='rr-modal-footer';panel.append(foot);
        button(foot,'取消',()=>{form.discard();options.onReturn?.();});
        button(foot,'应用',save);
        button(foot,'确定',async()=>{if(await save()){form.dispose();returned();}}).className='rr-button-primary';
        form.bind(overlay,save);
        search.oninput=render;
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});
        feedback.textContent=options.categories?'创建或改名后保存，返回事件即可勾选关联。':
            '定义属于作者工程；人物与剧情线不定义战斗属性，也不会自动共享事件独立开关。';
        render();
    }
}
if(typeof module!=='undefined')module.exports=IronmoonWorldDefinitions;

// Types annotate the existing numbered variable list; they do not create another store.
class IronmoonVariables {
    static kind(system,id) { return system.variableTypes?.[id] || 'number'; }
    static name(system,kind,id) { return system[kind==='switch'?'switches':'variables']?.[id] || '未命名'; }
    static entries(system,kind) {
        const names=system[kind==='switch'?'switches':'variables']||[''];
        return names.slice(1).flatMap((name,index)=>kind==='switch'||this.kind(system,index+1)===kind
            ?[{id:index+1,name:name||'未命名'}]:[]);
    }
    static validate(system) {
        for(const [id,type] of Object.entries(system.variableTypes||{})) {
            if(!/^[1-9]\d*$/.test(id)||Number(id)>5000||Number(id)>=system.variables.length||type!=='string')
                throw new Error('字符串变量编号或类型无效。');
            if(system.ironmoonWorld?.states?.some(s=>s.kind==='variable'&&s.number===Number(id)))
                throw new Error('已有数字状态不能直接改为字符串。');
        }
    }
    static async show(controller) {
        const db=controller.databaseManager,project=controller.currentProject;
        let system=db.getSystem(),baseline=JSON.stringify(system);
        const initial={switches:system.switches||[''],variables:system.variables||[''],variableTypes:system.variableTypes||{},
            ...(system.ironmoonWorld?{ironmoonWorld:system.ironmoonWorld}:{})};
        const form=await IronmoonFormDrafts.open(controller,'variables','开关与变量',initial),draft=form.value;
        draft.switches ||= [''];draft.variables ||= [''];draft.variableTypes ||= {};
        const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
        overlay.style.cssText='position:fixed;inset:0;z-index:10003;background:#0009;display:flex;align-items:center;justify-content:center';
        const panel=document.createElement('section');panel.className='rr-modal';
        panel.setAttribute('role','dialog');panel.setAttribute('aria-label','开关与变量');
        panel.style.cssText='width:min(900px,94vw);height:82vh;padding:18px;display:flex;flex-direction:column;gap:12px';
        const head=document.createElement('div');head.style.cssText='display:flex;gap:10px;flex-wrap:wrap';
        const feedback=document.createElement('p');feedback.setAttribute('role','status');
        const search=document.createElement('input');search.type='search';search.className='database-field-value';search.placeholder='搜索名称或编号';search.setAttribute('aria-label','搜索变量');
        const body=document.createElement('div');body.style.cssText='overflow:auto;flex:1;min-height:0';
        const tools=document.createElement('div');tools.style.cssText='display:flex;gap:8px';
        const foot=document.createElement('div');foot.className='rr-modal-footer';
        panel.append(head,feedback,search,tools,body,foot);overlay.append(panel);document.body.append(overlay);
        let kind='switch',offset=0;
        const close=()=>form.close();
        const button=(parent,label,run)=>{
            const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=label;
            b.onclick=async()=>{try{await run();}catch(error){feedback.textContent=error.message;}};parent.append(b);return b;
        };
        const labels={switch:'布尔开关',number:'数字变量',string:'字符串变量'};
        const tabs={};
        const render=()=>{
            for(const [key,tab] of Object.entries(tabs)){
                tab.textContent=labels[key]+`（${this.entries(draft,key).length}）`;
                tab.setAttribute('aria-pressed',String(kind===key));
            }
            body.replaceChildren();
            feedback.textContent='全局编号保持不变；新增项初始为关闭、0 或空文本。事件独立开关 A–D 在事件内使用。';
            const text=search.value.trim().toLowerCase();
            const matches=this.entries(draft,kind).filter(entry=>!text||`${entry.id} ${entry.name}`.toLowerCase().includes(text));
            offset=Math.max(0,Math.min(offset,Math.max(0,Math.ceil(matches.length/50)-1)*50));
            previous.disabled=offset===0;next.disabled=offset+50>=matches.length;
            feedback.textContent+=` 当前显示 ${matches.length?offset+1:0}–${Math.min(offset+50,matches.length)}／${matches.length} 项。`;
            for(const entry of matches.slice(offset,offset+50)){
                const row=document.createElement('div');row.style.cssText='display:flex;align-items:center;gap:12px;margin:8px 0';
                const id=document.createElement('span');id.textContent=String(entry.id).padStart(4,'0');id.style.width='60px';
                const input=document.createElement('input');input.className='database-field-value';input.style.flex='1';
                input.setAttribute('aria-label',labels[kind]+' #'+entry.id+' 名称');
                const key=kind==='switch'?'switches':'variables',rowKind=kind;
                input.value=draft[key][entry.id];input.maxLength=80;
                input.oninput=()=>{
                    draft[key][entry.id]=input.value;
                    const definition=draft.ironmoonWorld?.states?.find(s=>s.kind===(rowKind==='switch'?'switch':'variable')&&s.number===entry.id);
                    if(definition)definition.name=input.value;
                };
                row.append(id,input);
                const uses=button(row,'使用点',()=>{
                    overlay.style.display='none';
                    IronmoonStoryBrowser.show(controller,{kind:rowKind,id:entry.id,name:input.value,
                        onReturn:()=>{if(overlay.isConnected)overlay.style.display='flex';}});
                });
                uses.setAttribute('aria-label',`查找${labels[rowKind]} #${entry.id} 使用点`);
                body.append(row);
            }
            if(!body.children.length)body.textContent='此列表暂无匹配项。';
        };
        for(const key of Object.keys(labels))tabs[key]=button(head,labels[key],()=>{kind=key;offset=0;search.value='';render();});
        const previous=button(tools,'上一页',()=>{offset-=50;render();}),next=button(tools,'下一页',()=>{offset+=50;render();});
        button(tools,'新增',()=>{
            const key=kind==='switch'?'switches':'variables',id=draft[key].length;
            if(id>5000)throw new Error('该编号列表最多 5000 项。');
            draft[key].push('');
            if(kind==='string')draft.variableTypes[id]='string';
            search.value=String(id);render();body.querySelector('input')?.focus();
        });
        const save=async()=>{
            if(controller.currentProject!==project||db.getSystem()!==system||JSON.stringify(system)!==baseline)throw new Error('工程或变量已变化，请重新打开变量管理；当前表单保留。');
            this.validate(draft);
            const fields={switches:draft.switches,variables:draft.variables,variableTypes:draft.variableTypes};
            if(draft.ironmoonWorld)fields.ironmoonWorld=draft.ironmoonWorld;
            if(!await db.saveSystemFields(project.path,fields))throw new Error(db.lastSystemError||'未能保存。');
            system=db.getSystem();baseline=JSON.stringify(system);
            form.committed();return true;
        };
        button(foot,'取消',()=>form.discard());
        button(foot,'应用',save);
        button(foot,'确定',async()=>{if(await save())form.dispose();}).className='rr-button-primary';
        form.bind(overlay,save);
        overlay.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation();void close();}};
        search.oninput=()=>{offset=0;render();};
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});render();
    }
}
if(typeof module!=='undefined')module.exports=IronmoonVariables;

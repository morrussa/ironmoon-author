// Story authors reference game content. Rules and stats stay in the game sources.
class IronmoonContentEditor {
    constructor(parent) { this.parent=parent; this.db=parent.databaseManager; this.viewGeneration=0; }
    dispose() { this.viewGeneration++; }
    changed() { this.db.mutationGeneration++; this.parent._activeDatabaseList?.refresh(); this.parent._recordDatabaseHistory?.(); }
    form(container,title) {
        const section=document.createElement('section');section.className='database-section ironmoon-content';
        section.style.cssText='margin:16px;padding:16px;display:flex;flex-direction:column;gap:12px;';
        const header=document.createElement('h3');header.textContent=title;section.append(header);container.append(section);
        return section;
    }
    field(parent,label,value,write,options={}) {
        const row=document.createElement('label');row.style.cssText='display:grid;grid-template-columns:140px minmax(140px,1fr);gap:12px;align-items:center;';
        const name=document.createElement('span');name.textContent=label;row.append(name);
        const input=document.createElement(options.choices?'select':options.multiline?'textarea':'input');
        input.className='database-field-value';input.setAttribute('aria-label',label);
        if(options.field)input.dataset.field=options.field;
        if(options.choices){
            for(const [id,text] of options.choices){const option=document.createElement('option');option.value=id;option.textContent=text;input.append(option);}
            if(!options.choices.some(([id])=>String(id)===String(value))){const option=document.createElement('option');option.value=value;option.textContent='未映射：'+value;input.append(option);}
        }else if(options.number){input.type='number';input.min=options.min??0;input.max=options.max??1000000;input.step=1;}
        input.value=value??'';
        if(options.multiline)input.rows=3;
        input.addEventListener('change',()=>{
            if(options.number&&(!Number.isFinite(Number(input.value))||!input.checkValidity())){input.reportValidity();return;}
            if(write(options.number?Number(input.value):input.value)!==false)this.changed();
        });
        row.append(input);parent.append(row);return input;
    }
    reference(entry) {
        const match=/<ironmoon>([\s\S]*?)<\/ironmoon>/i.exec(entry.note||'');
        const meta=match?JSON.parse(match[1]):{};
        if(!meta||typeof meta!=='object'||Array.isArray(meta))throw new Error('备注中的游戏引用配置无效。');
        return meta;
    }
    setReference(entry,value) {
        const meta=this.reference(entry);meta.ref=value;
        const block='<ironmoon>'+JSON.stringify(meta)+'</ironmoon>';
        entry.note=/<ironmoon>/i.test(entry.note||'')
            ? entry.note.replace(/<ironmoon>[\s\S]*?<\/ironmoon>/i,()=>block) : (entry.note||'')+'\n'+block;
    }
    authorNote(entry) {
        return (entry.note || '').replace(/<ironmoon>[\s\S]*?<\/ironmoon>/i, '');
    }
    setAuthorNote(entry,value) {
        if (/<\/?ironmoon\b/i.test(value)) throw new Error('游戏内容请用上方选择器设置，备注只填写作者说明。');
        const block = /<ironmoon>[\s\S]*?<\/ironmoon>/i.exec(entry.note || '')?.[0] || '';
        entry.note = value + (block && value && !value.endsWith('\n') ? '\n' : '') + block;
    }
    choices(input,entries,value) {
        input.innerHTML='';
        for(const [id,text] of entries){const option=document.createElement('option');option.value=id;option.textContent=text;input.append(option);}
        if(!entries.some(([id])=>id===value)){const option=document.createElement('option');option.value=value;option.textContent='未映射：'+value;input.append(option);}
        input.value=value;
    }
    show(container,entry,type) {
        this.dispose();
        container.innerHTML='';
        const form=this.form(container,IronmoonAuthoring.pages.flatMap(s=>s.pages).find(p=>p.type===type)?.name||type);
        let customName = !!entry.name && entry.name !== '新引用';
        const nameInput = this.field(form,'事件列表名称',entry.name,v=>{entry.name=v;customName=true;},{field:'name'});
        const info=document.createElement('p');form.append(info);
        const profile=this.parent.callbacks?.getIronmoonProfile?.();
        const binding=profile?.fixed_bindings?.[type]?.[entry.id];
        const fixed=typeof binding==='object'?binding?.encounter:binding;
        const description='选择游戏中已有的内容，用于事件条件、增减物品、队伍和战斗调用。'+(fixed?' 此编号已有工程绑定。':'');
        info.textContent=description;
        let input,noteInput,selected='',referenceError=false;
        const source=document.createElement('p'),toolbar=document.createElement('div');
        toolbar.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center;';
        const button=(label,run)=>{
            const node=document.createElement('button');node.type='button';node.className='rr-btn-secondary';node.textContent=label;
            node.setAttribute('aria-label',label);node.addEventListener('click',run);toolbar.append(node);return node;
        };
        let locate;
        const updateSource=()=>{
            const item=this.parent.callbacks?.getIronmoonProfile?.()?.references?.[type]?.find(item=>item.id===selected);
            source.textContent=referenceError ? '旧引用数据需要修复；原内容已保留。'
                : item?.source ? `来源：${item.source.file}${item.source.line?':'+item.source.line:''}`
                : selected ? '该引用缺少当前目录或来源；不会自动改绑。' : '先选择游戏内容，再定位其 Lua 来源。';
            if(locate)locate.disabled=referenceError||!item?.source;
        };
        const referenceChoices=()=>[['','请选择'],...(this.parent.callbacks?.getIronmoonProfile?.()?.references?.[type]||[])
            .map(item=>[item.id,`${item.name} (${item.id})`])];
        input=this.field(form,'引用游戏内容','',v=>{
            this.setReference(entry,v);selected=v;
            const item=this.parent.callbacks?.getIronmoonProfile?.()?.references?.[type]?.find(item=>item.id===v);
            if(!customName&&item){entry.name=item.name;nameInput.value=item.name;}
            updateSource();
        },{choices:referenceChoices()});
        const syncReference=()=>{
            try{
                const meta=this.reference(entry);
                if(meta.ref!==undefined&&typeof meta.ref!=='string')throw new Error('备注中的 ref 必须是游戏内容 ID 字符串。');
                const value=meta.ref||fixed||'';
                selected=value;this.choices(input,referenceChoices(),selected);input.disabled=!!fixed;
                if(referenceError)info.textContent=description;
                referenceError=false;updateSource();return true;
            }catch(error){
                referenceError=true;input.disabled=true;info.textContent=error.message;updateSource();return false;
            }
        };
        syncReference();
        if(this.parent.callbacks?.refreshIronmoonReferences){
            const generation=this.viewGeneration;
            const refresh=button('刷新游戏引用',async()=>{
                (form.ownerDocument||document).activeElement?.blur?.();
                refresh.disabled=true;
                try{
                    const updated=await this.parent.callbacks.refreshIronmoonReferences();
                    if(!updated||this.viewGeneration!==generation||form.isConnected===false)return;
                    if(syncReference())info.textContent='引用已刷新；未保存文本、编号与绑定保持不变。';
                }catch(error){if(this.viewGeneration===generation)info.textContent=error.message;}
                finally{if(this.viewGeneration===generation)refresh.disabled=false;}
            });
        }
        if(this.parent.callbacks?.locateIronmoonSource){
            locate=button('定位来源文件',()=>{
                const item=this.parent.callbacks.getIronmoonProfile()?.references?.[type]?.find(item=>item.id===selected);
                try{this.parent.callbacks.locateIronmoonSource(item?.source);}catch(error){info.textContent=error.message;}
            });
        }
        if(this.parent.callbacks?.refreshIronmoonReferences||this.parent.callbacks?.locateIronmoonSource){
            updateSource();form.append(toolbar,source);
        }
        noteInput=this.field(form,'备注',this.authorNote(entry),v=>{
            try{this.setAuthorNote(entry,v);syncReference();}
            catch(error){info.textContent=error.message;return false;}
        },{multiline:true});
        if(referenceError){
            const recovery=document.createElement('details'),summary=document.createElement('summary');
            summary.textContent='修复旧引用数据';recovery.append(summary);form.append(recovery);
            this.field(recovery,'旧引用数据',entry.note||'',v=>{
                entry.note=v;noteInput.value=this.authorNote(entry);syncReference();
            },{multiline:true});
        }
    }
    system(container) {
        this.dispose();container.innerHTML='';
        const system=this.db.data.system,form=this.form(container,'初始设置');
        this.field(form,'图块尺寸',system.tileSize||32,v=>system.tileSize=Number(v),{choices:[8,16,24,32,48,64].map(v=>[v,String(v)])});
        this.field(form,'出生地图',system.startMapId||1,v=>system.startMapId=Number(v),
            {choices:(this.parent.currentProject.maps||[]).filter(Boolean).map(m=>[m.id,m.name])});
        this.field(form,'出生 X',system.startX||0,v=>system.startX=v,{number:true,max:127});
        this.field(form,'出生 Y',system.startY||0,v=>system.startY=v,{number:true,max:127});
        this.partyFields(form,system);
        this.nameControls(form);
    }
    partyFields(form,system) {
        const actors=(this.db.data.actors||[]).filter(Boolean).map(actor=>[actor.id,`#${actor.id} ${actor.name||'未命名'}`]);
        const controls=[],feedback=document.createElement('p');feedback.setAttribute('role','alert');
        const sync=()=>{
            const members=system.partyMembers||[];
            controls.forEach((input,index)=>{
                input.value=String(members[index]||0);
                for(const option of input.options||[]) option.disabled=Number(option.value)>0
                    && members.includes(Number(option.value))&&members[index]!==Number(option.value);
            });
        };
        for(let index=0;index<3;index++){
            controls.push(this.field(form,`初始队员 ${index+1}`,system.partyMembers?.[index]||0,value=>{
                const slots=Array.from({length:3},(_,i)=>system.partyMembers?.[i]||0);
                slots[index]=Number(value);
                const members=slots.filter(id=>id!==0);
                if(!slots[0]||members.length<1||new Set(members).size!==members.length
                    ||members.some(id=>!Number.isInteger(id)||!this.db.data.actors[id])){
                    feedback.textContent='请选择 1–3 名不同的已有队员；原队伍保持不变。';sync();return false;
                }
                system.partyMembers=members;feedback.textContent='';sync();return true;
            },{choices:index===0?actors:[[0,'不加入'],...actors]}));
        }
        sync();form.append(feedback);
    }
    nameControls(form) {
        if(typeof IronmoonVariables!=='undefined'){
            const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';
            button.textContent='开关与变量';button.onclick=()=>IronmoonVariables.show(this.db.projectController||window.reactor.projectController);
            form.append(button);return;
        }
        const note=document.createElement('p');note.textContent='名称按固定编号编辑。名称和数量确认后立即保存，不影响其他初始设置草稿。';form.append(note);
        for(const [type,label] of [['switch','管理开关名称与数量'],['variable','管理变量名称与数量']]){
            const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';
            button.textContent=label;button.setAttribute('aria-label',label);
            button.addEventListener('click',()=>{
                const controller=this.db.projectController||window.reactor?.projectController;
                if(!controller)return;
                const picker=new SwitchVariablePicker(this.db,controller);
                picker.show(type,1,async id=>{
                    const project=controller.currentProject,system=this.db.data.system,key=type==='switch'?'switches':'variables';
                    const name=await RRDialog.prompt(`编号 #${id} 的名称（编号保持不变）`,{title:label,value:system[key]?.[id]||''});
                    if(name===null||name===undefined||controller.currentProject!==project||this.db.data.system!==system)return;
                    const names=(system[key]||['']).slice();
                    if(id<1||id>=names.length)return;
                    names[id]=name;
                    if(!await this.db.saveSystemNames(project.path,key,names))await RRDialog.alert('名称未能保存，原名称已保留。',{kind:'error'});
                });
                this.parent.registerDetailModal?.(picker.modal,()=>picker.close());
            });
            form.append(button);
        }
    }
}
if(typeof module!=='undefined')module.exports=IronmoonContentEditor;

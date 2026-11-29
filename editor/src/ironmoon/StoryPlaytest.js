class IronmoonStoryPlaytest {
    static stateLabel(view,row) {
        if(row.kind==='self'){
            const [mapId,eventId]=String(row.owner||'').split(':').map(Number);
            const map=view.maps?.find(m=>m.id===mapId),event=map?.events?.find(e=>e.id===eventId);
            return `${map?.name||'缺失地图 #'+mapId} / ${event?.name||'缺失事件 #'+eventId} · 独立开关 ${row.id}`;
        }
        const name=view.system?.[row.kind==='switch'?'switches':'variables']?.[row.id]||'未命名';
        return `${name}（#${row.id}）`;
    }
    static expectation(report) {
        const values={...report.values};
        for(const state of report.world_schema?.states||[]){
            const key=(state.kind==='switch'?'switches:':'variables:')+state.number;
            values[key]=report.values[key];
        }
        for(const [key,value] of Object.entries(report.values||{}))if(key.startsWith('effect:'))values[key]=value;
        for(const effect of report.world_schema?.effects||[]){
            const key=`effect:${report.project_id}:${effect.id}`;values[key]=report.values?.[key]===true;
        }
        return {project_id:report.project_id,map:report.map,values,
            pages:Object.values(report.pages||{}).filter(p=>p.status==='selected').map(p=>({event:p.source.event_id,page:p.source.page_id})),
            qualifications:Object.values(report.qualifications||{}).map(q=>({id:q.id,matched:q.matched}))};
    }
    static compare(expected,report) {
        if(!expected)throw new Error('此经历尚未记录预期。');
        const differences=[];
        if(expected.project_id!==report.project_id)differences.push('作者工程不一致');
        if(expected.map!==report.map)differences.push(`地图：预期 ${expected.map}，实际 ${report.map}`);
        for(const [key,value] of Object.entries(expected.values||{})){
            const actual=key.startsWith('effect:')?report.values?.[key]===true:report.values?.[key];
            if(actual!==value)differences.push(`${key}：预期 ${value}，实际 ${actual??'未设置'}`);
        }
        for(const page of expected.pages||[])
            if(!Object.values(report.pages||{}).some(p=>p.source.event_id===page.event&&p.source.page_id===page.page&&p.status==='selected'))
                differences.push(`事件 ${page.event}：预期页 ${page.page} 未生效`);
        for(const page of Object.values(report.pages||{}).filter(p=>p.status==='selected'))
            if(!(expected.pages||[]).some(p=>p.event===page.source.event_id&&p.page===page.source.page_id))
                differences.push(`额外生效页：${page.source.event_id} / ${page.source.page_id}`);
        for(const predicate of expected.qualifications||[])
            if(!Object.values(report.qualifications||{}).some(p=>p.id===predicate.id&&p.matched===predicate.matched))
                differences.push(`资格 ${predicate.id}：预期 ${predicate.matched}`);
        return differences;
    }
    static close() { return this.requestClose?this.requestClose():true; }
    static validate(presets) {
        if(!Array.isArray(presets)||presets.length>100)throw new Error('试玩经历最多 100 项。');
        const ids=new Set();
        for(const preset of presets) {
            if(!/^[a-zA-Z0-9_-]{1,48}$/.test(preset.id)||ids.has(preset.id))throw new Error('试玩经历 ID 无效或重复。');
            ids.add(preset.id);
            if(typeof preset.name!=='string'||!preset.name.trim()||preset.name.length>80)throw new Error('请填写 1–80 字经历名称。');
            if(preset.steps!==undefined&&(typeof preset.steps!=='string'||preset.steps.length>4000))throw new Error('复现步骤须为最多 4000 字文本。');
            if(!Number.isInteger(preset.map)||preset.map<1)throw new Error('请选择起点地图。');
            if(!['manual','captured'].includes(preset.kind))throw new Error('无效的经历来源。');
            if(preset.expected) {
                const e=preset.expected;
                if(typeof e.project_id!=='string'||typeof e.map!=='string'||!e.values||typeof e.values!=='object'
                    ||!Array.isArray(e.pages)||!Array.isArray(e.qualifications))throw new Error('经历预期格式无效。');
            }
            if(preset.kind==='captured') {
                if(!preset.snapshot||typeof preset.snapshot!=='object'||!preset.provenance)throw new Error('缺少真实试玩快照或来源。');
            } else {
                for(const row of preset.values || []) {
                    if(!['switch','variable','self'].includes(row.kind))throw new Error('无效的状态类型。');
                    if(row.kind==='self') {
                        if(typeof row.owner!=='string'||!['A','B','C','D'].includes(row.id))throw new Error('独立开关缺少事件身份。');
                    } else if(!Number.isInteger(row.id)||row.id<1||row.id>5000)throw new Error('无效的状态编号。');
                    if(row.kind==='variable' ? typeof row.value==='string'?row.value.length>4096:!Number.isFinite(row.value)||Math.abs(row.value)>=1e9 : typeof row.value!=='boolean')
                        throw new Error('无效的状态值。');
                }
            }
        }
        return presets;
    }
    static inspection(controller) {
        const preview=window.reactor.playtestManager.lastPreview;
        if(!preview||preview.projectPath!==require('path').resolve(controller.currentProject.path)||!preview.inspection)
            throw new Error('本工程尚无试玩观察。请先从编辑器启动 Defold 试玩。');
        const fs=require('fs');
        if(!fs.existsSync(preview.inspection))throw new Error('等待 Defold 启动并写入观察；然后刷新。');
        const report=IronmoonPreviewHistory.observation(controller,preview);
        if(report.version!==1)throw new Error('观察协议版本不匹配。');
        return {preview,report};
    }
    static async show(controller,options={}) {
        if(!await this.close())return;
        const project=controller.currentProject;
        const system=controller.databaseManager.data.system;
        const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
        overlay.style.cssText='position:fixed;inset:0;z-index:10001;background:#000a;display:flex;align-items:center;justify-content:center;';
        const panel=document.createElement('section');panel.className='rr-modal';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','试玩设置与观察');
        panel.style.cssText='width:min(1100px,95vw);height:88vh;display:flex;flex-direction:column;gap:12px;padding:18px;';
        const head=document.createElement('div');head.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
        const title=document.createElement('strong');title.textContent='试玩设置与观察';head.append(title);
        const feedback=document.createElement('p');feedback.setAttribute('role','status');
        const body=document.createElement('div');body.style.cssText='flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px;';
        const footer=document.createElement('div');footer.className='rr-modal-footer';
        panel.append(head,feedback,body,footer);overlay.append(panel);document.body.append(overlay);
        this.panel=overlay;
        let activeForm=null;
        const leave=async()=>{if(activeForm&&!await activeForm.close())return false;activeForm=null;return true;};
        const close=async()=>{
            if(!await leave())return false;
            overlay.remove();if(this.panel===overlay){this.panel=null;this.requestClose=null;}return true;
        };
        this.requestClose=close;
        overlay.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation();close();}};
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});
        const button=(label,run,parent=head)=>{
            const node=document.createElement('button');node.type='button';node.className='rr-btn-secondary';node.textContent=label;
            node.onclick=async()=>{try{if(controller.currentProject!==project)throw new Error('工程已切换。');await run();}catch(error){feedback.textContent=error.message;}};
            parent.append(node);return node;
        };
        const presets=()=>controller.databaseManager.data.system.ironmoonScenarios || [];
        const save=async preset=>{
            if(controller.currentProject!==project||controller.databaseManager.data.system!==system)
                throw new Error('工程或设置已重新加载，请重新打开经历窗口。');
            const values=JSON.parse(JSON.stringify(presets()));
            const index=values.findIndex(p=>p.id===preset.id);
            if(index<0)values.push(preset);else values[index]=preset;
            this.validate(values);
            if(!await controller.databaseManager.saveSystemFields(project.path,{ironmoonScenarios:values}))throw new Error('保存失败，草稿仍在当前窗口。');
        };
        const launch=async preset=>{
            const manager=window.reactor.playtestManager;
            if(manager.playtestProcess)throw new Error('请先关闭正在运行的试玩。');
            if(!await close())return;
            manager.authorScenario=preset?.id || null;
            manager.authorSourceMap=preset?.map || null;
            try{await window.reactor.playtest();}
            finally{manager.authorScenario=null;manager.authorSourceMap=null;}
        };
        const edit=async preset=>{
            if(!await leave())return;
            const form=await IronmoonFormDrafts.open(controller,'scenario:'+(preset?.id||'new'),'试玩起始状态',
                preset||{id:'new',name:'新的试玩起始状态',kind:'manual',map:controller.tilemapManager.currentMap.id,values:[]});
            activeForm=form;
            const view=await IronmoonStoryBrowser.view(controller);
            body.replaceChildren();feedback.textContent='手工配置仅用于检查表现，不证明该经历能从正常游戏到达。未列出的开关／变量沿用新游戏默认值。';
            const draft=form.value;
            let originalPresets=JSON.stringify(presets());
            const field=(label,value,multiline=false)=>{
                const row=document.createElement('label');row.textContent=label+' ';
                row.style.cssText='display:grid;grid-template-columns:160px minmax(0,1fr);gap:12px;align-items:start';
                const input=document.createElement(multiline?'textarea':'input');input.className='database-field-value';input.value=value;input.setAttribute('aria-label',label);
                input.style.cssText='width:100%;box-sizing:border-box;min-width:0';
                if(multiline){input.rows=4;input.style.resize='vertical';}
                row.append(input);body.append(row);return input;
            };
            const name=field('起始状态名称',draft.name);name.maxLength=80;
            name.oninput=()=>draft.name=name.value;
            const steps=field('复现步骤／观察目标',draft.steps||'',true);steps.maxLength=4000;
            steps.oninput=()=>draft.steps=steps.value;
            const map=document.createElement('select');map.setAttribute('aria-label','经历起点地图');
            for(const info of project.maps.filter(Boolean)){const option=document.createElement('option');option.value=info.id;option.textContent=info.name;map.append(option);}
            map.value=draft.map;
            const mapRow=document.createElement('label');mapRow.textContent='起点地图';mapRow.style.cssText='display:grid;grid-template-columns:160px minmax(0,1fr);gap:12px';
            mapRow.append(map);body.append(mapRow);
            map.onchange=()=>draft.map=Number(map.value);
            const rows=document.createElement('div');body.append(rows);
            const draw=()=>{
                rows.replaceChildren();
                for(const [i,row] of draft.values.entries()) {
                    const line=document.createElement('div');line.style.cssText='display:flex;gap:12px;margin:8px 0;align-items:center;';
                    const label=document.createElement('span');
                    label.textContent=IronmoonStoryPlaytest.stateLabel(view,row);label.style.cssText='flex:1;min-width:0';line.append(label);
                    const definition=system.ironmoonWorld?.states?.find(s=>s.kind===row.kind&&s.number===row.id);
                    const input=document.createElement(definition?.type==='enum'?'select':'input');input.setAttribute('aria-label','经历状态值');
                    input.style.maxWidth='40%';
                    const isString=row.kind==='variable'&&system.variableTypes?.[row.id]==='string';
                    if(definition?.type==='enum'){
                        for(const value of definition.values){const option=document.createElement('option');option.value=value.value;option.textContent=value.name;input.append(option);}
                        if(!definition.values.some(v=>v.value===row.value)){const option=document.createElement('option');option.value=row.value;option.textContent='无效取值 '+row.value;input.append(option);}
                        input.value=row.value;input.onchange=()=>row.value=Number(input.value);
                    }else {
                        input.type=isString?'text':row.kind==='variable'?'number':'checkbox';
                        if(isString){input.value=row.value;input.maxLength=4096;input.oninput=()=>row.value=input.value;}
                        else if(row.kind==='variable'){input.value=row.value;input.oninput=()=>row.value=input.value===''?null:Number(input.value);}
                        else{input.checked=row.value;input.onchange=()=>row.value=input.checked;}
                    }
                    line.append(input);button('移除',()=>{draft.values.splice(i,1);draw();},line);rows.append(line);
                }
            };
            draw();
            const stateActions=document.createElement('div');stateActions.style.cssText='display:flex;gap:8px;align-items:center';body.append(stateActions);
            const pickerArea=document.createElement('div');pickerArea.style.cssText='display:flex;gap:8px;align-items:center';body.append(pickerArea);
            button('添加状态',async()=>{
                pickerArea.replaceChildren();
                const report=await IronmoonStoryBrowser.request(controller,'author.state_index',{view});
                const picker=document.createElement('select');picker.setAttribute('aria-label','添加的世界状态');
                picker.style.cssText='flex:1;min-width:0';
                const entries=report.states.filter(s=>s.kind!=='self'||!s.owner.startsWith('common:'));
                for(const [kind,label] of [['switch','布尔开关'],['number','数字变量'],['string','字符串变量'],['self','事件独立开关']]){
                    const group=document.createElement('optgroup');group.label=label;
                    for(const [i,state] of entries.entries()){
                        const type=state.kind==='variable'?(system.variableTypes?.[state.id]||'number'):state.kind;
                        if(type!==kind)continue;
                        const option=document.createElement('option');option.value=i;option.textContent=IronmoonStoryPlaytest.stateLabel(view,state);group.append(option);
                    }
                    picker.append(group);
                }
                pickerArea.append(picker);
                const add=button('加入所选状态',()=>{
                    const state=entries[Number(picker.value)];if(!state)return;
                    if(draft.values.some(row=>row.kind===state.kind&&row.id===state.id&&row.owner===state.owner))throw new Error('此状态已在经历中。');
                    draft.values.push({kind:state.kind,id:state.id,owner:state.owner,name:state.name,
                        value:state.kind==='variable'?(system.variableTypes?.[state.id]==='string'?'':0):false});
                    pickerArea.replaceChildren();draw();
                },pickerArea);
                button('取消添加',()=>pickerArea.replaceChildren(),pickerArea);
            },stateActions);
            const apply=async()=>{
                if(JSON.stringify(presets())!==originalPresets)throw new Error('经历列表已变化；当前草稿保留，请重新打开。');
                const value={...draft,id:draft.id==='new'?require('crypto').randomUUID():draft.id};
                await save(value);draft.id=value.id;originalPresets=JSON.stringify(presets());
                form.committed();form.rekey('scenario:'+value.id);return true;
            };
            const commit=async()=>{if(!await apply())return false;form.dispose();activeForm=null;await list();return true;};
            footer.replaceChildren();const actions=footer;
            button('取消',async()=>{form.discard();activeForm=null;await list();},actions);
            button('应用',apply,actions);
            button('确定',commit,actions).className='rr-button-primary';
            // The outer dialog stays open while an individual form is completed.
            form.removeOverlay=false;form.bind(body,apply);
        };
        const list=async()=>{
            if(!await leave())return;
            footer.replaceChildren();button('关闭',close,footer);
            body.replaceChildren();feedback.textContent='选择从哪张地图、哪组开关和变量开始试玩。试玩使用独立存档。';
            button('按当前地图默认状态试玩',()=>launch(null),body);
            for(const preset of presets()) {
                const line=document.createElement('div');line.style.cssText='display:flex;gap:8px;align-items:center;';
                const label=document.createElement('span');label.textContent=`${preset.name} · ${preset.kind==='captured'?'实际试玩快照':'手工配置'} · ${project.maps.find(m=>m?.id===preset.map)?.name||'缺失地图 #'+preset.map}`;
                line.append(label);button('从这里试玩',()=>launch(preset),line);
                if(preset.kind==='manual')button('编辑',()=>edit(preset),line);
                body.append(line);
            }
        };
        const history=async()=>{
            if(!await leave())return;
            footer.replaceChildren();button('关闭',close,footer);
            body.replaceChildren();feedback.textContent='历史记录保存在本机，可在关闭并重开编辑器后继续查看。';
            for(const record of IronmoonPreviewHistory.read(project.path)){
                const line=document.createElement('div');
                button(`${record.startedAt||'旧记录'} · ${record.map||'#'+record.sourceMap} · ${record.state}`,async()=>{
                    if(window.reactor.playtestManager.playtestProcess)throw new Error('请先结束当前试玩，再切换历史观察。');
                    window.reactor.playtestManager.lastPreview=IronmoonPreviewHistory.select(project.path,record);await inspect();
                },line);
                button('复制交接信息',()=>navigator.clipboard.writeText(IronmoonPreviewHistory.handoff(record)),line);
                if(record.diagnostic)button('查看日志',()=>{
                    const text=document.createElement('pre');text.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';
                    text.textContent=record.diagnostic;body.append(text);
                },line);
                body.append(line);
            }
            if(!body.children.length)body.textContent='尚无已记录的试玩。从当前编辑器启动后会自动保存。';
        };
        const inspect=async()=>{
            if(!await leave())return;
            footer.replaceChildren();button('关闭',close,footer);
            const {preview,report}=this.inspection(controller);
            const view=await IronmoonStoryBrowser.view(controller);
            if(controller.currentProject!==project||!overlay.isConnected)return;
            body.replaceChildren();
            feedback.textContent=`真实 Defold ${report.map} · ${preview.state==='running'?'运行中（点击刷新取得最新观察）':preview.state==='recorded'?'历史记录（进程状态未知）':'已结束的记录'} · ${new Date(report.observed_at*1000).toLocaleTimeString()}。观察对应该次已保存版本；修改后请重新试玩。条件按短路顺序检查。`;
            if(report.event_test)feedback.textContent+=` 直接测试：${report.event_test.event_name} / ${report.event_test.page_name}；已跳过页条件，自动／并行事件暂停。`;
            const changed=IronmoonPreviewHistory.changed(project.path,preview);
            const sourceNote=document.createElement('p');
            sourceNote.textContent=changed===null?'此旧记录没有逐文件来源比较。':
                changed.length?`当前作者数据文件已有变化：${changed.join('、')}。这仍是旧版本的观察。`:'当前已保存作者数据文件与本次试玩来源一致。';
            if(controller.hasUnsavedChanges())sourceNote.textContent+=' 当前还有未保存草稿。';
            body.append(sourceNote);
            button('复制本次交接信息',()=>navigator.clipboard.writeText(IronmoonPreviewHistory.handoff(preview)),body);
            for(const [key,value] of Object.entries(report.values||{})){
                const match=/^(switches|variables):(\d+)$/.exec(key);if(!match)continue;
                const line=document.createElement('div'),id=Number(match[2]);
                const definition=system.ironmoonWorld?.states?.find(s=>s.number===id&&s.kind===(match[1]==='switches'?'switch':'variable'));
                const shown=definition?.values?.find(v=>v.value===value)?.name??(typeof value==='boolean'?(value?'开':'关'):JSON.stringify(value));
                line.textContent=`${system[match[1]]?.[id]||'#'+id}：${shown}`;body.append(line);
            }
            if(presets().length){
                const selected=document.createElement('select');selected.setAttribute('aria-label','核验的经历');
                for(const preset of presets()){const option=document.createElement('option');option.value=preset.id;option.textContent=preset.name;selected.append(option);}
                if(preview.scenario && presets().some(p=>p.id===preview.scenario))selected.value=preview.scenario;
                body.append(selected);
                button('将当前观察记为此经历的预期',async()=>{
                    const preset=presets().find(p=>p.id===selected.value);
                    const latest=this.inspection(controller);
                    if(latest.preview.state==='running'&&Date.now()/1000-latest.report.observed_at>5)throw new Error('观察已过期，请刷新后重试。');
                    await save({...preset,expected:this.expectation(latest.report)});
                    feedback.textContent='已记录地图、生效页、声明的世界状态和资格结果。它是本段回归预期，不是正常开局可达证明。';
                },body);
                button('核验此经历的预期',()=>{
                    const latest=this.inspection(controller);
                    if(latest.preview.state==='running'&&Date.now()/1000-latest.report.observed_at>5)throw new Error('观察已过期，请刷新后重试。');
                    const differences=this.compare(presets().find(p=>p.id===selected.value).expected,latest.report);
                    feedback.textContent=differences.length?'未通过：'+differences.join('；'):'预期核验通过：地图、生效页、世界状态与资格一致。';
                },body);
            }
            for(const predicate of Object.values(report.qualifications||{})){
                const line=document.createElement('div');line.textContent=(predicate.matched?'✓ ':'✗ ')+'资格 · '+predicate.name;body.append(line);
            }
            button('保存此刻为试玩起点',async()=>{
                const {preview:latest,report:current}=this.inspection(controller);
                if(latest.state==='running'&&Date.now()/1000-current.observed_at>5)throw new Error('观察已过期，请回到游戏停止移动，再刷新。');
                if(!current.snapshot)throw new Error('当前不在可保存边界。结束对白／移动后再试：'+current.snapshot_error);
                const name=await RRDialog.prompt('经历名称',{title:'保存真实试玩起点',value:'回访前'});
                if(name==null)return;
                await save({id:require('crypto').randomUUID(),name,kind:'captured',map:current.source_map,
                    snapshot:current.snapshot,provenance:{author:latest.author,workspace:latest.workspace,
                        observed_at:current.observed_at,origin:current.origin}});
                list();
            },body);
            for(const page of Object.values(report.pages || {})) {
                const box=document.createElement('div');box.style.cssText='padding:8px;border:1px solid var(--color-border);';
                const status={selected:'生效',shadowed:'满足，但被更高编号页覆盖',unmatched:'不满足',erased:'本图已暂时消除'}[page.status];
                button(`${status} · ${IronmoonStoryBrowser.location(view,page.source)}`,async()=>{
                    if(await close())await IronmoonStoryBrowser.navigate(page.source);
                },box);
                const checkLabel={switch1:'开关',switch2:'开关',variable:'变量',self_switch:'独立开关',item:'持有物品',actor:'队员在队伍'};
                for(const check of Object.values(page.checks || {})) {
                    const line=document.createElement('div');
                    line.textContent=(check.matched?'✓ ':'✗ ')+(check.expression
                        ?`${check.kind==='negated'?'取反后':'组合整体'}：${IronmoonStoryConditions.describe(check.expression,controller.databaseManager)}`
                        :check.test?'原始判断：'+IronmoonStoryConditions.describe({test:check.test},controller.databaseManager)
                        :`${checkLabel[check.kind] || check.kind}${check.id!=null?' #'+check.id:''}`)
                        +(check.actual!=null?' · 实际 '+check.actual+'，比较值 '+check.expected:'');
                    box.append(line);
                }
                body.append(box);
            }
            const title=document.createElement('strong');title.textContent='最近 100 次状态变化';body.append(title);
            for(const change of Object.values(report.changes || {}).reverse()) {
                const parts=change.key.split(':');
                const named=view.system[parts[0]]?.[Number(parts[1])];
                const text=`${named || change.key}: ${change.before??'未设置'} → ${change.after??'未设置'}`;
                if(change.source?.kind==='command')button(`${text} · ${IronmoonStoryBrowser.location(view,change.source)}`,async()=>{
                    if(await close())await IronmoonStoryBrowser.navigate(change.source);
                },body);
                else{const line=document.createElement('div');line.textContent=text+' · 帧间观察（来源未归因）';body.append(line);}
            }
        };
        button('起始状态列表',list);button('新建起始状态',()=>edit());button('刷新运行观察',inspect);button('历史试玩',history);button('关闭',close,footer);
        try {
            if(options.view==='history')await history();else if(options.view==='inspect')await inspect();else await list();
        } catch(error) {
            if(overlay.isConnected)feedback.textContent=error.message;
        }
    }
}
if(typeof module!=='undefined')module.exports=IronmoonStoryPlaytest;

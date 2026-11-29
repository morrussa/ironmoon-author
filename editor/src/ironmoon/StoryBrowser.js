// Views over the original author records; no game state is executed in the editor.
class IronmoonStoryBrowser {
    static commandFormatter(view,controller,source) {
        const List=typeof EventCommandList!=='undefined'?EventCommandList:require('../event/EventCommandList.js');
        const original=controller?.databaseManager;
        const db=Object.assign(Object.create(original||null),{
            data:{...original?.data,system:view.system,mapInfos:Object.fromEntries((view.maps||[]).map(map=>[map.id,map]))},
            getSystem:()=>view.system||{},getCommonEvents:()=>view.commons||[]
        });
        const map=(view.maps||[]).find(map=>map.id===source.map);
        const pc=Object.assign(Object.create(controller||null),{databaseManager:db,eventManager:{currentMap:map}});
        return Object.assign(Object.create(List.prototype),{eventEditor:{databaseManager:db,projectController:pc}});
    }
    static eventMatches(view,query='',controller) {
        const text=query.trim().toLocaleLowerCase(),results=[];
        const add=(event,page,source,location)=>{
            const identity=[location,event.name,event.note,page.ironmoonName].filter(Boolean).join(' · ');
            const named=!text||identity.toLocaleLowerCase().includes(text);
            const formatter=this.commandFormatter(view,controller,source);
            const lines=(page.list||[]).flatMap((row,index)=>{
                if(row.code===0)return [];
                let content;
                try{
                    const info=formatter.getCommandInfo(row,page,index);
                    content=[info.name,info.description].filter(Boolean).join(' · ');
                }catch(error){content=`指令 ${row.code} · ${JSON.stringify(row.parameters||[])}`;}
                if(row.code===357&&row.parameters?.[3]?.text&&!content.includes(row.parameters[3].text))
                    content+=' · '+row.parameters[3].text;
                return content&&(named||content.toLocaleLowerCase().includes(text))?[{index,text:content}]:[];
            });
            if(named||lines.length)results.push({source,name:identity,lines,
                key:JSON.stringify(source),note:event.note||''});
        };
        for(const map of view?.maps||[])for(const event of map.events||[])if(event)
            for(const [index,page] of (event.pages||[]).entries())
                add(event,page,{map:map.id,event:event.id,page:index},map.name+' / '+(page.ironmoonName||`页 ${index+1}`));
        for(const event of view?.commons||[])if(event)
            add(event,event,{common:event.id},'公共事件');
        return results;
    }
    static async view(controller) {
        const bridge = IronmoonDefoldBridge, project = controller.currentProject;
        const files = bridge.authorFiles(), fs = require('fs'), path = require('path');
        const stamp = () => JSON.stringify({project:controller.currentProject, system:controller.databaseManager.data.system,
            map:controller.tilemapManager?.currentMap, commons:bridge.commonEvents(controller),
            draft:controller.eventManager?.eventEditor?.currentEvent});
        const before = stamp();
        await files.preload((project.maps || []).filter(Boolean).map(info =>
            path.join(project.path,'data',`Map${String(info.id).padStart(3,'0')}.json`)));
        if (controller.currentProject !== project || stamp() !== before) throw new Error('查询期间作者内容变化，请刷新。');
        const current = controller.tilemapManager?.currentMap || controller.eventManager?.currentMap;
        const editor = controller.eventManager?.eventEditor;
        const maps = bridge.authorMaps(controller).map(map => {
            const events = (map.events || []).filter(Boolean).slice();
            if (map.id === current?.id && editor?.isOpen?.()) {
                const at = events.findIndex(event => event.id === editor.currentEvent.id);
                if (at >= 0) events[at] = editor.currentEvent; else events.push(editor.currentEvent);
            }
            return {id:map.id,name:project.maps.find(info=>info?.id===map.id)?.name || `地图 #${map.id}`,events};
        });
        return JSON.parse(JSON.stringify({system:controller.databaseManager.data.system,maps,
            commons:bridge.commonEvents(controller).filter(Boolean)}));
    }

    static async request(controller, method, params) {
        const path = require('path'), config = IronmoonDefoldBridge.readConfig(controller.currentProject.path);
        return new Promise((resolve,reject) => {
            const child = require('child_process').execFile(process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
                [path.join(IronmoonAuthorFiles.editorRoot(),'tools/backend_cli.lua'),'--game-root',config.defoldRoot,'--request'],
                {windowsHide:true,shell:false,encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024},
                (error,stdout,stderr) => {
                    try {
                        const reply = JSON.parse(stdout);
                        if (error || !reply.ok) throw new Error(reply.error?.message || stderr || error?.message);
                        resolve(reply.result);
                    } catch (problem) { reject(problem); }
                });
            child.stdin.end(JSON.stringify({id:1,version:1,method,params}));
        });
    }

    static location(view, source) {
        if(source.effect)return '后果 · '+(view.system.ironmoonWorld?.effects?.find(p=>p.id===source.effect)?.name||source.effect);
        if(source.predicate)return '资格 · '+(view.system.ironmoonWorld?.predicates?.find(p=>p.id===source.predicate)?.name||source.predicate);
        if (source.common) return `公共事件 #${source.common} ${view.commons.find(e=>e.id===source.common)?.name || ''}`
            + (source.index == null ? ' · 启动条件' : ` · 行 ${source.index+1}`);
        const map = view.maps.find(m=>m.id===source.map), event = map?.events.find(e=>e.id===source.event);
        const page=event?.pages?.[source.page||0];
        return `${map?.name || source.map} / ${event?.name || source.event} / ${page?.ironmoonName || '页 '+((source.page||0)+1)}`
            + (source.index == null ? '' : ` / 行 ${source.index+1}`);
    }

    static checkSourceRow(source,list) {
        if(!source.row)return;
        const row=list?.[source.index];
        const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
            ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v);
        if(!row||canonical({code:row.code,indent:row.indent??0,parameters:row.parameters||[]})!==canonical(source.row))
            throw new Error('该次试玩的指令已经变化，请重新试玩后定位。');
    }
    static async navigate(source) {
        if(source.effect)return IronmoonWorldDefinitions.show(window.reactor.projectController,'effects',source.effect);
        if(source.predicate)return IronmoonWorldDefinitions.show(window.reactor.projectController,'predicates',source.predicate);
        if (source.common) {
            this.checkSourceRow(source,IronmoonDefoldBridge.commonEvents(window.reactor.projectController).find(e=>e?.id===source.common)?.list);
            return RRGlobalSearch.navigate(window.rrGlobalSearch,{kind:'commonEvent',id:source.common,command:source.index});
        }
        if (!await window.rrGlobalSearch.openMap(source.map)) return false;
        const manager = window.reactor.eventManager;
        const event = manager.currentMap?.events.find(e=>e?.id===source.event);
        if (!event) throw new Error('来源已变化，请刷新查询。');
        if(source.event_id && event.ironmoonId!==source.event_id)throw new Error('该次试玩的事件身份已经变化，请重新试玩。');
        let pageIndex=source.page || 0;
        if(source.page_id) {
            pageIndex=event.pages.findIndex(p=>p.ironmoonId===source.page_id);
            if(pageIndex<0)throw new Error('该次试玩的事件页已不存在，请重新试玩。');
        }
        this.checkSourceRow(source,event.pages[pageIndex]?.list);
        manager.editEvent(event);
        const editor = await RRGlobalSearch.until(()=>manager.eventEditor?.isOpen?.() && manager.eventEditor);
        if (!editor) return false;
        editor.switchToPage(pageIndex);
        if (source.index != null) {
            editor.commandList.selectSingle(source.index);
            editor.renderCurrentPage();
        }
        return true;
    }

    static close(destroy=false) {
        if(!destroy){if(this.panel)this.panel.style.display='none';const back=this.onReturn;this.onReturn=null;back?.();return;}
        this.panel?.remove();this.panel=null;this.owner=null;this.refresh=null;
        this.generation=(this.generation||0)+1;
    }

    static show(controller,options) {
        if(this.panel && this.owner===controller.currentProject) {
            this.panel.style.display='flex';this.setTarget(options);void this.refresh();return;
        }
        this.close(true);
        const generation=this.generation, project=controller.currentProject;
        const overlay=document.createElement('div'); overlay.className='rr-modal-overlay';
        overlay.style.cssText='display:flex;position:fixed;inset:0;z-index:10000;background:#0009;align-items:center;justify-content:center;';
        const panel=document.createElement('section'); panel.className='rr-modal';
        panel.style.cssText='width:min(1100px,94vw);height:85vh;display:flex;flex-direction:column;padding:18px;gap:12px;';
        panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','事件查询');
        const head=document.createElement('div');head.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
        const title=document.createElement('strong');title.textContent='事件查询';head.append(title);
        const button=(label,run,parent=head)=>{
            const node=document.createElement('button');node.type='button';node.className='rr-btn-secondary';
            node.textContent=label;node.onclick=run;parent.append(node);return node;
        };
        const feedback=document.createElement('div');feedback.setAttribute('role','status');
        const query=document.createElement('input');query.type='search';query.placeholder='搜索事件名、页名、备注或对白';
        query.className='database-field-value';
        query.setAttribute('aria-label','搜索事件或状态');
        const body=document.createElement('div');body.style.cssText='display:flex;gap:16px;min-height:0;flex:1;';
        const list=document.createElement('div');list.style.cssText='width:32%;overflow:auto;display:flex;flex-direction:column;gap:4px;';
        const detail=document.createElement('div');detail.style.cssText='flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;';
        body.append(list,detail);panel.append(head,feedback,query,body);overlay.append(panel);document.body.append(overlay);
        this.panel=overlay;
        this.owner=project;
        overlay.addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();this.close();}});
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});
        let view, report, mode='events', selected=null,target=null;
        const tabButtons={};
        const jump=(source)=>{
            this.close();
            void this.navigate(source).catch(error=>{overlay.style.display='flex';RRDialog.alert(error.message,{kind:'error'});});
        };
        const render=()=>{
            list.replaceChildren();detail.replaceChildren();
            for(const [key,tab] of Object.entries(tabButtons))tab.setAttribute('aria-pressed',String(key===mode));
            query.placeholder=mode==='events'?'搜索事件名、页名、备注或对白':'搜索名称或编号';
            const text=query.value.toLowerCase().trim();
            if(mode==='events'){
                const matches=this.eventMatches(view,query.value,controller);
                feedback.textContent=`${matches.length} 个匹配页面／公共事件；包含当前未保存草稿。`;
                if(!matches.some(entry=>entry.key===selected))selected=matches[0]?.key||null;
                for(const entry of matches){
                    const choose=button(entry.name,()=>{
                        selected=entry.key;detail.replaceChildren();
                        for(const row of list.querySelectorAll('button'))row.setAttribute('aria-pressed',String(row===choose));
                        button('打开 '+this.location(view,entry.source),()=>jump(entry.source),detail);
                        if(entry.note){const note=document.createElement('p');note.textContent=entry.note;detail.append(note);}
                        for(const line of entry.lines){
                            const row=button(`行 ${line.index+1} · ${line.text}`,()=>jump({...entry.source,index:line.index}),detail);
                            row.style.cssText='text-align:left;white-space:pre-wrap;line-height:1.6';
                            if(text){
                                const at=line.text.toLocaleLowerCase().indexOf(text);
                                if(at>=0){
                                    const match=document.createElement('mark');match.textContent=line.text.slice(at,at+text.length);
                                    row.replaceChildren(document.createTextNode(`行 ${line.index+1} · `+line.text.slice(0,at)),
                                        match,document.createTextNode(line.text.slice(at+text.length)));
                                }
                            }
                        }
                    },list);
                    choose.style.cssText='text-align:left;white-space:normal;line-height:1.5';
                    choose.setAttribute('aria-pressed',String(selected===entry.key));
                    if(selected===entry.key)choose.onclick();
                }
                if(!matches.length)list.textContent='没有匹配的事件。';
                return;
            }
            if(mode==='character'||mode==='thread') {
                for(const [name,events,identity] of IronmoonStoryMetadata.groups(view || {},mode)) {
                    if(text&&!name.toLowerCase().includes(text))continue;
                    const entryButton=button(`${name} · ${events.length} 处`,()=>{
                        selected=identity;
                        detail.replaceChildren();
                        const hint=document.createElement('p');hint.textContent='每个事件由高优先级到低优先级排列，最先满足完整条件的页生效。';detail.append(hint);
                        for(const state of view.system.ironmoonWorld?.states||[])if(state.owner===identity){
                            const owned=document.createElement('div');
                            const defaultValue=state.type==='enum'?state.values.find(v=>v.value===state.default)?.name:
                                state.type==='boolean'?(state.default?'是':'否'):state.default;
                            owned.textContent=`所属状态：${state.name} · ${{boolean:'是／否',integer:'整数',enum:'枚举'}[state.type]} · 默认 ${defaultValue}`;
                            detail.append(owned);
                        }
                        for(const event of events)for(const [pageIndex,page] of [...event.pages.entries()].reverse()) {
                            const source={map:event.map,event:event.event,page:pageIndex};
                            button(this.location(view,source),()=>jump(source),detail);
                            const condition=document.createElement('div');
                            condition.textContent='条件：'+IronmoonStoryConditions.describe(IronmoonStoryConditions.pageExpression(page.conditions),controller.databaseManager)
                                +' · 触发：'+(['交互','玩家触碰','事件触碰','自动执行','并行执行'][page.trigger??0]||'未知');
                            detail.append(condition);
                            const usages=report.states.flatMap(state=>state.uses.filter(u=>u.source.map===source.map
                                &&u.source.event===source.event&&u.source.page===source.page)
                                .map(u=>`${u.mode==='write'?'写':'读'} ${state.name||state.kind+' #'+state.id}`));
                            const line=document.createElement('div');line.textContent=[...new Set(usages)].join(' · ') || '无开关／变量直接使用';detail.append(line);
                        }
                    },list);
                    if(selected===identity)entryButton.onclick();
                }
                if(!list.children.length){
                    list.textContent='尚无匹配记录。先建立人物或剧情线，再到事件的「剧情归属」勾选关联。';
                    button(mode==='character'?'管理人物…':'管理剧情线…',()=>IronmoonWorldDefinitions.show(controller,
                        mode==='character'?'people':'threads',null,{categories:['people','threads'],
                            document:panel.ownerDocument,onReturn:()=>this.refresh()}),detail);
                }
                return;
            }
            for(const entry of report?.states || []) {
                const kind=entry.kind==='variable'?(view.system.variableTypes?.[entry.id]||'number'):entry.kind;
                if(kind!==mode)continue;
                const label=`#${entry.id} ${entry.name || '未命名'}${entry.owner?' · '+entry.owner:''}`;
                if(text && !label.toLowerCase().includes(text))continue;
                const entryButton=button(label,()=>{
                    selected=entry.key;
                    detail.replaceChildren();
                    const heading=document.createElement('strong');heading.textContent=label;detail.append(heading);
                    const counts=document.createElement('p');counts.textContent=`读取 ${entry.uses.filter(u=>u.mode==='read').length} 处 · 写入 ${entry.uses.filter(u=>u.mode==='write').length} 处`;
                    detail.append(counts);
                    if(entry.owner?.startsWith('common:')) {
                        const note=document.createElement('p');note.textContent='显式调用使用调用者的独立开关；自动／并行运行使用公共事件自己的状态。';detail.append(note);
                    }
                    for(const use of entry.uses) {
                        button(`${use.mode==='write'?'写入':'读取'} · ${use.detail} · ${this.location(view,use.source)}`,()=>jump(use.source),detail);
                        if(use.source.common)for(const call of use.callers||[]) {
                            button(`调用来源 · ${this.location(view,call.source)} → ${[...call.chain].reverse().map(id=>'公共 #'+id).join(' → ')}`,
                                ()=>jump(call.source),detail);
                        }
                    }
                    if(!entry.uses.length){const empty=document.createElement('p');empty.textContent='没有找到直接使用点。';detail.append(empty);}
                },list);
                entryButton.setAttribute('aria-pressed',String(selected===entry.key));
                if(selected===entry.key)entryButton.onclick();
            }
            if(!list.children.length)list.textContent='没有匹配的状态。';
        };
        const refresh=button('刷新',async()=>{
            refresh.disabled=true;feedback.textContent='正在读取作者源与草稿…';
            try {
                const next=await this.view(controller), result=await this.request(controller,'author.state_index',{view:next});
                if(this.generation!==generation || controller.currentProject!==project)return;
                const now=await this.view(controller);
                if(JSON.stringify(now)!==JSON.stringify(next))throw new Error('查询期间作者内容变化，请刷新。');
                view=next;report=result;
                if(target&&!report.states.some(s=>s.key===selected)){
                    const kind=mode==='switch'?'switch':'variable';
                    const names=view.system[kind==='switch'?'switches':'variables']||[];
                    if(target.id>0&&target.id<names.length)
                        report.states.push({key:selected,kind,id:target.id,name:target.name||names[target.id],uses:[]});
                }
                feedback.textContent=`${report.states.length} 个状态；包含当前地图与事件草稿。调用处表示潜在路径，不证明条件会满足。`
                    +(report.warnings.length?` ${report.warnings.length} 处脚本未分析。`:'');
                render();
            }catch(error){if(this.generation===generation)feedback.textContent=error.message;}
            finally{refresh.disabled=false;}
        });
        for(const [value,label] of [['events','名称与正文'],['switch','布尔开关'],['number','数字变量'],['string','字符串'],['self','独立开关'],['character','按人物'],['thread','按剧情线']]) {
            tabButtons[value]=button(label,()=>{mode=value;selected=null;target=null;query.value='';render();});
        }
        const foot=document.createElement('div');foot.className='rr-modal-footer';
        const tools=document.createElement('div');tools.style.cssText='display:flex;gap:8px;margin-right:auto';foot.append(tools);
        const backButton=button('关闭',()=>this.close(),foot);panel.append(foot);
        button('搜索全部内容',()=>{this.close();window.rrGlobalSearch.open({all:true});},tools);
        button('已有扩展定义',()=>IronmoonWorldDefinitions.show(controller),tools);
        query.oninput=render;
        this.refresh=()=>refresh.onclick();
        this.setTarget=options=>{
            this.onReturn=options?.onReturn||null;
            backButton.textContent=this.onReturn?'返回变量管理':'关闭';
            if(options?.id){
                target=options;mode=options.kind;
                selected=`${mode==='switch'?'switch':'variable'}::${options.id}`;query.value='';
            }
            if(options?.mode){mode=options.mode;selected=null;target=null;}
            if(options?.query!==undefined)query.value=options.query;
        };
        this.setTarget(options);
        query.focus();
        void refresh.onclick();
    }
}
if(typeof module!=='undefined')module.exports=IronmoonStoryBrowser;

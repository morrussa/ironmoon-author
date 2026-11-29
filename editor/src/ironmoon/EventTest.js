// A direct test uses the real game and an isolated preview, never a rewritten author event.
class IronmoonEventTest {
    static request(editor,selected) {
        const page=editor.currentEvent.pages[editor.currentPageIndex];
        const indices=selected?editor.commandList.expandSelection(page):null;
        if(selected&&!indices.length)throw Error('请先选择要测试的指令。条件或选项会包含完整分支。');
        return JSON.parse(JSON.stringify({version:1,map:editor._currentMap().id,event:editor.currentEvent.ironmoonId,
            page:page.ironmoonId,event_name:editor.currentEvent.name,page_name:page.ironmoonName||`页 ${editor.currentPageIndex+1}`,
            indices,source_rows:page.list}));
    }
    static show(editor,selected,document=globalThis.document) {
        let request;
        try{request=this.request(editor,selected);}catch(error){RRDialog.alert(error.message);return;}
        const controller=editor.projectController,project=controller.currentProject;
        const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
        overlay.style.cssText='position:fixed;inset:0;z-index:10005;background:#0009;display:flex;align-items:center;justify-content:center';
        const panel=document.createElement('section');panel.className='rr-modal';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','测试事件');
        panel.style.cssText='width:min(620px,92vw);padding:20px;display:flex;gap:14px;flex-direction:column';
        const title=document.createElement('strong');title.textContent=selected?'测试所选指令':'测试本页';
        const location=document.createElement('p');location.textContent=`${project.maps.find(m=>m?.id===request.map)?.name} / ${request.event_name} / ${request.page_name}`;
        const note=document.createElement('p');note.textContent='直接运行一次，忽略本页的生效条件和触发方式。地图的自动／并行事件暂停；测试使用独立存档。';
        const row=document.createElement('label');row.textContent='起始状态 ';
        const preset=document.createElement('select');preset.className='database-field-value';preset.setAttribute('aria-label','测试起始状态');
        const initial=document.createElement('option');initial.value='';initial.textContent='新游戏默认值';preset.append(initial);
        for(const item of controller.databaseManager.getSystem().ironmoonScenarios||[]){
            if(item.map!==request.map)continue;
            const option=document.createElement('option');option.value=item.id;option.textContent=item.name;preset.append(option);
        }
        row.append(preset);
        const error=document.createElement('p');error.setAttribute('role','alert');error.style.color='var(--color-danger-bright)';
        const footer=document.createElement('div');footer.style.cssText='display:flex;justify-content:flex-end;gap:8px';
        const cancel=document.createElement('button');cancel.type='button';cancel.className='rr-btn-secondary';cancel.textContent='取消';cancel.onclick=()=>overlay.remove();
        const start=document.createElement('button');start.type='button';start.className='rr-button-primary';start.textContent='保存并测试';
        start.onclick=async()=>{
            start.disabled=true;
            try{
                if(controller.currentProject!==project||JSON.stringify(this.request(editor,selected))!==JSON.stringify(request))
                    throw Error('事件内容或选择已变化，请取消后重新测试。');
                const manager=window.reactor.playtestManager;
                if(manager.playtestProcess)throw Error('请先关闭正在运行的试玩。');
                const fs=require('fs'),path=require('path'),id=require('crypto').randomUUID();
                const folder=path.join(project.path,'.ironmoon','event-tests');fs.mkdirSync(folder,{recursive:true});
                IronmoonProjectSafety.writeInternal(path.join(folder,id+'.json'),request);
                manager.authorEventTest=id;manager.authorSourceMap=request.map;manager.authorScenario=preset.value||null;
                // Project save must see the event dialog itself, not this confirmation covering it.
                overlay.remove();
                try{await window.reactor.playtest();}
                finally{manager.authorEventTest=null;manager.authorSourceMap=null;manager.authorScenario=null;}
            }catch(problem){if(!overlay.isConnected)document.body.append(overlay);error.textContent=problem.message;start.disabled=false;}
        };
        footer.append(cancel,start);panel.append(title,location,note,row,error,footer);overlay.append(panel);document.body.append(overlay);
        overlay.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();overlay.remove();}};
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});
    }
}
if(typeof module!=='undefined')module.exports=IronmoonEventTest;

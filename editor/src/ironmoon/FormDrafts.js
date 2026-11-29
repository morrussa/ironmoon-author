// Recovery for the three small author forms whose edits are not yet database drafts.
class IronmoonFormDrafts {
    static live=new Set();
    static file(controller) {
        return require('path').join(IronmoonProjectSafety.folder(controller.currentProject.path),'form-drafts.json');
    }
    static read(file) {
        const fs=require('fs');
        if(!fs.existsSync(file))return {};
        const data=JSON.parse(fs.readFileSync(file,'utf8'));
        if(data.version!==1||!data.forms||typeof data.forms!=='object')throw new Error('表单恢复文件无效；原文件保留。');
        return data.forms;
    }
    static async open(controller,key,label,initial) {
        const project=controller.currentProject,file=this.file(controller),path=require('path');
        if([...this.live].some(record=>record.project===project&&record.key===key)){
            throw new Error('此表单已经打开，请先完成当前编辑。');
        }
        const source=IronmoonProjectSafety.physicalName(project.path,'data/System.json');
        const sourceHash=IronmoonProjectSafety.fingerprint(path.join(project.path,source));
        const baseline=JSON.stringify(initial),saved=this.read(file)[key];
        let value=JSON.parse(baseline);
        if(saved) {
            let restored=false;
            if(saved.baseline===baseline&&saved.sourceHash===sourceHash) {
                if(await RRDialog.confirm(`发现「${label}」的未保存草稿，是否恢复？`,{title:'恢复表单草稿',ok:'恢复',cancel:'使用已保存内容'})){
                    value=JSON.parse(JSON.stringify(saved.value));restored=true;
                }
            } else await RRDialog.alert(`「${label}」的作者源已经变化，旧表单草稿保留在 .ironmoon/ 的历史副本中，未覆盖当前数据。`,{title:'草稿来源变化'});
            if(!restored){
                const forms=this.read(file);IronmoonProjectSafety.archive(project.path,file,'form-draft-history');
                delete forms[key];IronmoonProjectSafety.writeInternal(file,{version:1,forms});
            }
        }
        if(controller.currentProject!==project)throw new Error('工程已经切换。');
        const record={controller,project,key,label,baseline,sourceHash,value,get:()=>value};
        record.dirty=()=>JSON.stringify(record.get())!==record.baseline;
        record.persist=()=>{
            if(controller.currentProject!==project)return;
            const forms=this.read(file);
            if(record.dirty())forms[key]={baseline:record.baseline,sourceHash:record.sourceHash,value:record.get(),time:new Date().toISOString()};
            else {
                if(forms[key]?.baseline===record.baseline&&forms[key]?.sourceHash===record.sourceHash)record.clear();
                return;
            }
            IronmoonProjectSafety.writeInternal(file,{version:1,forms});
        };
        record.clear=()=>{
            const forms=this.read(file);
            if(forms[key]){
                IronmoonProjectSafety.archive(project.path,file,'form-draft-history');
                delete forms[key];IronmoonProjectSafety.writeInternal(file,{version:1,forms});
            }
        };
        record.dispose=()=>{
            this.live.delete(record);record.unbind?.();
            if(record.removeOverlay!==false)record.overlay?.remove();
        };
        record.committed=()=>{
            record.baseline=JSON.stringify(record.get());
            record.sourceHash=IronmoonProjectSafety.fingerprint(path.join(project.path,source));
            record.clear();
        };
        record.discard=()=>{
            if(!this.live.has(record))return true;
            if(record.dirty())record.persist();
            record.clear();record.dispose();return true;
        };
        record.rekey=nextKey=>{
            if([...this.live].some(other=>other!==record&&other.project===project&&other.key===nextKey))
                throw new Error('此表单已经在另一处打开。');
            record.clear();key=nextKey;record.key=nextKey;
        };
        record.close=async()=>{
            if(!this.live.has(record))return true;
            if(record.closing)return false;
            record.closing=true;
            try{
                if(record.dirty()){
                    record.persist();
                    const decision=await controller.uiManager.promptUnsavedChanges(label);
                    if(controller.currentProject!==project)return false;
                    if(decision==='cancel')return false;
                    if(decision==='save'){if(!record.save||await record.save()===false)return false;}
                    else if(decision==='discard')record.clear();
                    else return false;
                }
                record.dispose();return true;
            }catch(error){await RRDialog.alert(error.message,{title:label,kind:'error'});return false;}
            finally{record.closing=false;}
        };
        record.bind=(overlay,save,get)=>{
            record.overlay=overlay;record.save=save;if(get)record.get=get;
            const preserve=()=>queueMicrotask(()=>{if(!this.live.has(record))return;try{record.persist();}catch(error){controller.uiManager.showMapNote?.('表单草稿备份失败：'+error.message);}});
            for(const event of ['input','change','click'])overlay.addEventListener(event,preserve);
            record.unbind=()=>{for(const event of ['input','change','click'])overlay.removeEventListener(event,preserve);};
        };
        this.live.add(record);return record;
    }
    static dirty(controller) {return [...this.live].some(r=>r.controller===controller&&r.project===controller.currentProject&&r.dirty());}
    static persist(controller) {for(const r of this.live)if(r.controller===controller)r.persist();}
    static async close(controller) {
        for(const r of [...this.live])if(r.controller===controller&&r.project===controller.currentProject&&!await r.close())return false;
        return true;
    }
    static async save(controller) {
        for(const r of [...this.live])if(r.controller===controller&&r.project===controller.currentProject&&r.dirty()){
            r.persist();
            if(!r.save||await r.save()===false)return false;
        }
        return true;
    }
}
if(typeof module!=='undefined')module.exports=IronmoonFormDrafts;

// Repair the local game connection without rewriting the author's project.
class IronmoonGameConnection {
    static local(root) {
        const fs=require('fs'),path=require('path'),file=path.join(root,'.ironmoon','local.json');
        const bytes=fs.existsSync(file)?fs.readFileSync(file,'utf8'):null;
        return {file,bytes,value:bytes===null?{}:JSON.parse(bytes.replace(/^\uFEFF/,''))};
    }
    static target(root) {
        const Bridge=typeof IronmoonDefoldBridge!=='undefined'?IronmoonDefoldBridge:require('./DefoldBridge.js');
        const fs=require('fs'),path=require('path'),config=Bridge.authorFiles().read(fs,path.join(root,'ironmoon.project.json'));
        return path.resolve(root,this.local(root).value.defoldRoot||config.defoldRoot||'');
    }
    static save(root,candidate,baseline) {
        const fs=require('fs'),path=require('path');
        const Bridge=typeof IronmoonDefoldBridge!=='undefined'?IronmoonDefoldBridge:require('./DefoldBridge.js');
        Bridge.readConfig(root,fs,path,candidate);
        const current=this.local(root);
        if(current.bytes!==baseline.bytes)throw Error('本机连接已被其他操作改变，请重新打开连接设置。');
        fs.mkdirSync(path.dirname(current.file),{recursive:true});
        const atomic=globalThis.RRWriteFileAtomicSync||require('../utils/FsAtomic.js');
        atomic(fs,current.file,JSON.stringify({...current.value,defoldRoot:path.resolve(candidate)},null,2),'utf8');
    }
    static show(controller,problem) {
        const project=controller.currentProject,root=project.path,document=globalThis.document;
        let baseline,target;
        try{baseline=this.local(root);target=this.target(root);}catch(error){return Promise.reject(error);}
        return new Promise(resolve=>{
            const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
            overlay.style.cssText='position:fixed;inset:0;z-index:10020;background:#0009;display:flex;align-items:center;justify-content:center';
            const panel=document.createElement('section');panel.className='rr-modal';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','游戏连接');
            panel.style.cssText='width:min(760px,94vw);padding:20px;display:flex;flex-direction:column;gap:12px;max-height:90vh;overflow:auto';
            const title=document.createElement('strong');title.textContent=problem?'游戏连接或指令目录读取失败':'游戏连接';
            const hint=document.createElement('p');hint.textContent='选择包含 game.project 的游戏目录。验证成功后保存为本机连接，作者工程和未保存编辑保持不变。';
            const label=document.createElement('label');label.textContent='当前游戏目录';label.style.cssText='display:flex;flex-direction:column;gap:6px';
            const input=document.createElement('input');input.type='text';input.className='database-field-value';input.value=target;input.setAttribute('aria-label','游戏目录');
            input.style.width='100%';
            label.append(input);
            const error=document.createElement('p');error.setAttribute('role','alert');error.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;color:var(--color-danger-bright)';error.textContent=problem?.message||'';
            const footer=document.createElement('div');footer.className='rr-modal-footer';
            let pending=false,closed=false;
            const close=()=>{if(pending)return;closed=true;overlay.remove();resolve(null);};
            const button=(text,run)=>{const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=text;b.onclick=run;footer.append(b);return b;};
            const browse=button('选择游戏目录…',()=>{
                const file=document.createElement('input');file.type='file';file.setAttribute('nwdirectory','');file.setAttribute('nwworkingdir',input.value);
                file.style.display='none';panel.append(file);
                file.onchange=()=>{if(!closed&&file.value)input.value=file.value;file.remove();};file.click();
            });browse.style.marginRight='auto';
            const cancel=button('取消',close);
            const retry=button('验证并重试',async()=>{
                pending=true;retry.disabled=cancel.disabled=browse.disabled=true;error.textContent='正在验证连接与游戏指令目录…';
                try{
                    if(controller.currentProject!==project)throw Error('作者工程已切换，请重新打开连接设置。');
                    const candidate=input.value.trim();
                    if(!candidate)throw Error('请选择游戏目录。');
                    const profile=await IronmoonDefoldBridge.inspect(root,true,candidate);
                    if(controller.currentProject!==project||closed)throw Error('作者工程已切换。');
                    this.save(root,candidate,baseline);
                    controller.ironmoonProfile=profile;controller.ironmoonStatus=null;
                    closed=true;overlay.remove();resolve(profile);
                }catch(failure){error.textContent=failure.message;}
                finally{pending=false;retry.disabled=cancel.disabled=browse.disabled=false;}
            });retry.className='rr-button-primary';
            panel.append(title,hint,label,error,footer);overlay.append(panel);document.body.append(overlay);
            overlay.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();close();}};
            window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});
        });
    }
}
if(typeof module!=='undefined')module.exports=IronmoonGameConnection;

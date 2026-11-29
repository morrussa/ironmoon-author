// Local pointers to real preview evidence; author definitions and player saves stay separate.
class IronmoonPreviewHistory {
    static safety() {return typeof IronmoonProjectSafety!=='undefined'?IronmoonProjectSafety:require('./ProjectSafety.js');}
    static file(root) { return require('path').join(root,'.ironmoon','preview-history.json'); }
    static read(root) {
        const fs=require('fs'),path=require('path'),file=this.file(root);
        if(!fs.existsSync(file))return [];
        const data=JSON.parse(fs.readFileSync(file,'utf8'));
        if(data.version!==1||!Array.isArray(data.previews))throw new Error('试玩历史格式无效，原文件保留。');
        return data.previews.filter(row=>row.projectPath===path.resolve(root)&&typeof row.id==='string');
    }
    static remember(preview) {
        const file=this.file(preview.projectPath);
        const safety=this.safety();safety.folder(preview.projectPath);
        const rows=this.read(preview.projectPath),entry=JSON.parse(JSON.stringify(preview));
        const index=rows.findIndex(row=>row.id===entry.id);
        if(index<0)rows.unshift(entry);else rows[index]=entry;
        safety.writeInternal(file,{version:1,previews:rows});
    }
    static sources(root) {
        const Safety=this.safety(),path=require('path');
        return Object.fromEntries(Safety.sourceNames(root).map(name=>[name,Safety.fingerprint(path.join(root,name))]));
    }
    static changed(root,preview) {
        if(!preview.sources)return null;
        const now=this.sources(root),names=new Set([...Object.keys(now),...Object.keys(preview.sources)]);
        return [...names].filter(name=>now[name]!==preview.sources[name]);
    }
    static select(root,record) {
        const path=require('path');
        if(record.projectPath!==path.resolve(root))throw new Error('试玩记录属于其他作者工程。');
        return {...record,state:record.state==='running'||record.state==='building'?'recorded':record.state};
    }
    static observation(controller,preview) {
        const fs=require('fs'),path=require('path');
        if(!preview?.inspection)throw new Error('这次试玩没有可读取的观察，查看构建日志。');
        const root=IronmoonDefoldBridge.readConfig(controller.currentProject.path).defoldRoot;
        const local=fs.realpathSync(path.join(root,'_local'));
        const file=fs.realpathSync(preview.inspection),relative=path.relative(local,file);
        if(relative.startsWith('..')||path.isAbsolute(relative)||!['qa','reactor-previews'].includes(relative.split(path.sep)[0])
            ||path.basename(file)!=='author-inspection.json')
            throw new Error('观察文件不在当前游戏的本地 QA 目录内。');
        const report=JSON.parse(fs.readFileSync(file,'utf8'));
        const config=IronmoonDefoldBridge.readConfig(controller.currentProject.path);
        if(report.version!==1||report.project_id!==config.id)throw new Error('观察协议或作者工程不匹配。');
        return report;
    }
    static handoff(preview) {
        return [`作者工程：${preview.projectPath}`,`试玩地图：${preview.map||preview.sourceMap}`,
            `经历：${preview.scenarioName||preview.scenario||'当前地图默认起点'}`,
            ...(preview.eventTest?[`事件直接测试：${preview.eventTest}`]:[]),
            `开始时间：${preview.startedAt||'未记录'}`,`状态：${preview.state}`,
            `作者源 SHA256：${preview.author||'构建未完成'}`,`游戏工作区 SHA256：${preview.workspace||'构建未完成'}`,
            `作者后端 SHA256：${preview.backend||'未记录'}`,
            `观察文件：${preview.inspection||'未生成'}`,
            ...(preview.steps?[`复现步骤／观察目标：\n${preview.steps}`]:[])].join('\n');
    }
}
if(typeof module!=='undefined')module.exports=IronmoonPreviewHistory;

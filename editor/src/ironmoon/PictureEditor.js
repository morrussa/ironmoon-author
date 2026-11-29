// One author form over the existing RM rows and game picture operation.
class IronmoonPictureEditor {
    static accepts(command) {
        return [231,232,233,235].includes(command?.code)
            ||command?.code===357&&command.parameters?.[0]==='Ironmoon'&&command.parameters[1]==='picture';
    }
    constructor(databaseManager,projectController) {
        this.databaseManager=databaseManager;this.projectController=projectController;
    }
    load(command,operation='show',context={}) {
        this.editedFields=new Set();
        this.original=command?JSON.parse(JSON.stringify(command)):null;
        this.context=context;this.catalog=this.projectController.ironmoonProfile||{};
        const p=command?.parameters||[],game=command?.code===357;
        this.format=game?'game':'native';
        this.operation=game?p[3].action:({231:'show',232:'move',233:'rotate',235:'hide'}[command?.code]||operation);
        const a=game?p[3]:{},screen=this.catalog.capabilities||{};
        this.screenHeight=screen.screen_height||832;
        this.values={slot:Number(game?a.slot??1:p[0]??1),origin:game?1:p[2]??0,
            designation:game?0:p[3]??0,x:Number(game?a.x??640:p[4]??0),
            y:Number(game?this.screenHeight-Number(a.y??416):p[5]??0),
            width:Number(game?a.width??1280:p[6]??100),height:Number(game?a.height??832:p[7]??100),
            sizeUnit:game?'pixels':'percent',opacity:Number(game?a.opacity??1:(p[8]??255)/255)*255,
            angle:Number(a.angle??0),frames:Number(game?a.seconds??0:(p[10]??(this.operation==='move'?60:0))/60)*60,
            wait:game?String(a.wait)==='true':p[11]??true,easing:p[12]??0,
            speed:command?.code===233?p[1]:0};
        this.imageName=command?.code===231?p[1]||'':'';
        this.imageId=game?a.image||'':'';
        this.asset=null;
        if(this.operation==='move'){
            const prior=this.previousImage(context.commands||[],context.index??0,this.values.slot);
            this.imageId=prior.id;this.imageName=prior.name;
            if(!command&&prior.id)this.format='game';
        }
        this.baseline=JSON.stringify({values:this.values,imageId:this.imageId,imageName:this.imageName});
        this.readValues={...this.values};
    }
    previousImage(commands,index,slot) {
        let result={id:'',name:''};
        for(const row of commands.slice(0,index)){
            const p=row.parameters||[];
            // Branches and calls do not give a single certain image.
            if([111,102,117,119,301].includes(row.code))result={id:'',name:''};
            if(row.indent>0)continue;
            if(row.code===231&&p[0]===slot)result={id:'',name:p[1]};
            if(row.code===235&&p[0]===slot)result={id:'',name:''};
            if(row.code===357&&p[0]==='Ironmoon'&&p[1]==='picture'&&Number(p[3].slot)===slot){
                if(p[3].action==='show')result={id:p[3].image,name:''};
                if(p[3].action==='hide')result={id:'',name:''};
            }
        }
        return result;
    }
    assets() {
        const path=require('path'),fs=require('fs'),project=this.projectController.currentProject;
        const roots={author:project.path,game:IronmoonDefoldBridge.readConfig(project.path).defoldRoot};
        return Object.entries(this.catalog.picture_assets||{}).flatMap(([id,asset])=>{
            try{
                const root=fs.realpathSync(roots[asset.scope]),file=fs.realpathSync(path.resolve(root,asset.source.replace(/^[/\\]+/,'')));
                const relative=path.relative(root,file);
                if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!fs.statSync(file).isFile())return [];
                const name=asset.scope==='author'?asset.source.replace(/^img[\\/]pictures[\\/]/,'').replace(/\.[^.]+$/,''):'';
                const header=Buffer.alloc(24),handle=fs.openSync(file,'r');
                try{fs.readSync(handle,header,0,24,0);}finally{fs.closeSync(handle);}
                const png=header.toString('hex',0,8)==='89504e470d0a1a0a';
                const width=png?header.readUInt32BE(16):asset.width,height=png?header.readUInt32BE(20):asset.height;
                return [{...asset,id,name,width,height,nativeWidth:asset.width||width,nativeHeight:asset.height||height,
                    absolutePath:file,label:`${asset.scope==='author'?'作者图片':'游戏图片'} · ${name||id}`}];
            }catch(_){return [];}
        });
    }
    async show(command,callback,options={}) {
        this.close();this.callback=callback;this.load(command,options.operation,options);
        this.project=this.projectController.currentProject;this.files=this.assets();
        this.asset=this.files.find(a=>this.imageId?a.id===this.imageId:!!this.imageName&&a.name===this.imageName)||null;
        if(this.format==='native'&&this.asset&&['show','move'].includes(this.operation)){
            this.values.width*=this.asset.nativeWidth/this.asset.width;
            this.values.height*=this.asset.nativeHeight/this.asset.height;
        }
        this.baseline=JSON.stringify({values:this.values,imageId:this.imageId,imageName:this.imageName});
        this.readValues={...this.values};
        const document=options.document||globalThis.document;
        this.modal=document.createElement('div');this.modal.className='rr-modal-overlay';
        this.modal.style.cssText='position:fixed;inset:0;z-index:10005;display:flex;align-items:center;justify-content:center;background:#0009';
        document.body.append(this.modal);
        this.modal.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation();this.close();}};
        this.render();
    }
    render() {
        const document=this.modal.ownerDocument,v=this.values;
        this.modal.replaceChildren();
        const panel=document.createElement('section');panel.className='rr-modal';panel.setAttribute('role','dialog');
        panel.setAttribute('aria-label','图片操作');
        panel.style.cssText='width:min(780px,94vw);max-height:90vh;display:flex;flex-direction:column';
        const title=document.createElement('div');title.className='rr-modal-header';
        title.textContent={show:'显示图片',move:'移动图片',rotate:'旋转图片',hide:'消除图片'}[this.operation];
        const body=document.createElement('div');body.style.cssText='padding:16px;overflow:auto;display:grid;grid-template-columns:1fr 1fr;gap:12px';
        const field=(label,key,choices)=>{
            const row=document.createElement('label');row.style.cssText='display:flex;flex-direction:column;gap:5px';row.textContent=label;
            const input=document.createElement(choices?'select':'input');input.className='database-field-value';input.setAttribute('aria-label',label);
            if(choices)for(const [value,name] of choices){const option=document.createElement('option');option.value=value;option.textContent=name;input.append(option);}
            else{input.type=key==='wait'?'checkbox':'number';input.step='any';}
            const nativeKey={frames:'seconds',x:'x',y:'y',width:'width',height:'height',opacity:'opacity',angle:'angle'}[key];
            const inherited=this.original?.code===357&&nativeKey&&this.original.parameters[3][nativeKey]===undefined
                &&v[key]===this.readValues[key];
            if(key==='wait')input.checked=v[key];
            else{input.value=inherited?'':v[key];if(inherited)input.placeholder='沿用当前图片';}
            input.onchange=()=>{
                if(inherited&&input.value===''){v[key]=this.readValues[key];this.editedFields.delete(key);return;}
                this.editedFields.add(key);
                if(key==='sizeUnit'){
                    const dimensions=this.dimensions();if(!dimensions){input.value=v[key];return;}
                    const factor=input.value==='pixels'?1:-1;
                    v.width=factor===1?v.width*dimensions.width/100:v.width/dimensions.width*100;
                    v.height=factor===1?v.height*dimensions.height/100:v.height/dimensions.height*100;
                }
                v[key]=key==='wait'?input.checked:key==='sizeUnit'?input.value:Number(input.value);
                if(key==='slot'&&this.operation==='move'){
                    const prior=this.previousImage(this.context.commands||[],this.context.index??0,v.slot);
                    this.imageId=prior.id;this.imageName=prior.name;
                    this.asset=this.files.find(a=>prior.id?a.id===prior.id:!!prior.name&&a.name===prior.name)||null;
                }
                if(['sizeUnit','designation','slot'].includes(key))this.render();
            };
            row.append(input);body.append(row);return input;
        };
        const action=(parent,label,run)=>{
            const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=label;b.onclick=run;parent.append(b);return b;
        };
        field('图片编号','slot');
        if(['show','move'].includes(this.operation)){
            field('位置原点','origin',[[0,'左上'],[1,'中心']]);
            const resource=document.createElement('div');resource.style.gridColumn='1 / -1';body.append(resource);
            if(this.operation==='show'){
                const search=document.createElement('input');search.type='search';search.placeholder='搜索作者或游戏图片';search.className='database-field-value';search.setAttribute('aria-label','搜索图片');
                const select=document.createElement('select');select.className='database-field-value';select.setAttribute('aria-label','图片资源');
                const draw=()=>{
                    select.replaceChildren();
                    const empty=document.createElement('option');empty.value='';empty.textContent='选择图片';select.append(empty);
                    for(const asset of this.files.filter(a=>a===this.asset||a.label.toLowerCase().includes(search.value.toLowerCase()))){
                        const option=document.createElement('option');option.value=asset.id;option.textContent=asset.label;select.append(option);
                    }
                    if(!this.asset&&(this.imageId||this.imageName)){
                        const missing=document.createElement('option');missing.value=this.imageId||this.imageName;missing.textContent='缺失图片 · '+missing.value;select.append(missing);
                    }
                    select.value=this.asset?.id||this.imageId||this.imageName;
                };
                search.oninput=draw;
                select.onchange=()=>{
                    const asset=this.files.find(a=>a.id===select.value);if(!asset)return;
                    this.asset=asset;this.imageId=asset.id;this.imageName=asset.name;
                    if(asset.scope==='game')this.format='game';
                    this.values.sizeUnit='percent';this.values.width=100;this.values.height=100;
                    this.render();
                };
                resource.append(search,select);draw();
            }
            if(this.asset){
                const image=document.createElement('img');image.alt='所选图片';image.style.cssText='width:120px;height:110px;object-fit:contain;display:block';
                image.onload=()=>{if(!this.asset.width){this.asset.width=image.naturalWidth;this.asset.height=image.naturalHeight;}};
                image.src=RRAssetFiles.toUrl(this.asset.absolutePath);resource.append(image);
                action(resource,'原图尺寸',()=>{v.sizeUnit='percent';v.width=100;v.height=100;this.render();});
                const placement=action(resource,'在画面上摆放…',()=>this.place());
                const inheritedTransform=this.original?.code===357&&['x','y','width','height'].some(key=>
                    this.original.parameters[3][key]===undefined&&!this.editedFields.has(key)&&v[key]===this.readValues[key]);
                placement.disabled=inheritedTransform;
                if(inheritedTransform)placement.title='先明确填写沿用的坐标和尺寸，再预览摆放。';
            }else if(this.operation==='move')resource.textContent='无法从此前流程确定图片。可填写位置和尺寸；摆放预览需要此前有明确的显示图片。';
            field('位置来源','designation',[[0,'直接坐标'],[1,'数字变量']]);
            field('尺寸单位','sizeUnit',[['percent','缩放百分比'],['pixels','像素']]).disabled=!this.dimensions();
            for(const key of ['x','y']){
                if(v.designation===1){
                    const row=document.createElement('div');row.textContent=key.toUpperCase()+' 变量';
                    const button=SwitchVariablePicker.variableButton(this.databaseManager,this.projectController,v[key],id=>{v[key]=id;this.render();},{variableKind:'number',document});
                    button.setAttribute('aria-label',key.toUpperCase()+' 位置变量');row.append(button);body.append(row);
                }else field(key.toUpperCase()+'（像素，'+(key==='x'?'左起':'上起')+'）',key);
            }
            field('宽度（'+(v.sizeUnit==='percent'?'%':'像素')+'）','width');
            field('高度（'+(v.sizeUnit==='percent'?'%':'像素')+'）','height');
            field('不透明度（0–255）','opacity');
            if(this.format==='game')field('角度（度）','angle');
            if(this.operation==='move'||this.format==='game'){
                field('时长（帧，60 帧 = 1 秒）','frames');
                field('等待完成','wait');
                if(this.format==='native')field('缓动','easing',[[0,'匀速'],[1,'慢速开始'],[2,'慢速结束'],[3,'慢速开始与结束']]);
            }
        }else if(this.operation==='rotate')field('旋转速度','speed');
        const error=document.createElement('p');error.setAttribute('role','alert');error.style.cssText='grid-column:1 / -1;color:var(--color-danger-bright)';body.append(error);
        this.error=error;
        const footer=document.createElement('div');footer.className='rr-modal-footer';
        action(footer,'取消',()=>this.close());
        const ok=action(footer,'确定',()=>{
            try{
                if(this.projectController.currentProject!==this.project)throw Error('工程已切换，请重新打开图片操作。');
                const command=this.build();this.callback(command);this.close();
            }catch(problem){error.textContent=problem.message;}
        });ok.className='rr-button-primary';
        panel.append(title,body,footer);this.modal.append(panel);
        window.RRKeyboardNavigation?.modal(this.modal,{container:()=>panel});
    }
    dimensions() {
        return this.asset?.width>0&&this.asset?.height>0?this.asset:null;
    }
    place() {
        const dimensions=this.dimensions();if(!dimensions){this.error.textContent='图片尺寸尚未读取，请稍后重试。';return;}
        if(this.values.designation===1){this.error.textContent='变量位置在运行时确定；请选择直接坐标后再摆放。';return;}
        const v=this.values,editor=new ShowPictureEditor(this.databaseManager,this.projectController);
        editor.getQuickWorkspaceBounds=()=>{const size=editor.getGameResolution();return {minX:0,minY:0,maxX:size.width,maxY:size.height};};
        this.placement=editor;
        editor.openQuickSetting({asset:this.asset,targetState:{origin:v.origin,x:v.x,y:v.y,
            scaleX:v.sizeUnit==='percent'?v.width:v.width/dimensions.width*100,
            scaleY:v.sizeUnit==='percent'?v.height:v.height/dimensions.height*100,opacity:v.opacity},
            onApply:values=>{for(const key of ['origin','x','y','width','height','sizeUnit','opacity'])this.editedFields.add(key);
                Object.assign(v,{origin:values.origin,x:values.x,y:values.y,width:values.scaleX,
                height:values.scaleY,sizeUnit:'percent',opacity:values.opacity});this.render();}});
        if(editor.quickSettingModal&&this.modal?.ownerDocument)
            this.modal.ownerDocument.body.append(editor.quickSettingModal);
    }
    build() {
        const v=this.values,changed=JSON.stringify({values:v,imageId:this.imageId,imageName:this.imageName})!==this.baseline;
        if(this.original&&!changed&&!this.editedFields.size)return JSON.parse(JSON.stringify(this.original));
        if(!Number.isInteger(v.slot)||v.slot<1||v.slot>100)throw Error('图片编号须为 1–100。');
        const geometry=['show','move'].includes(this.operation),dimensions=this.dimensions();
        if(geometry){
            if(this.original&&this.original.code!==357&&this.original.parameters?.[9]!==0)
                throw Error('这条旧指令使用未支持的混合模式，原数据保留；请先修正旧参数。');
            for(const key of ['x','y','width','height','opacity','angle','frames'])
                if(!Number.isFinite(v[key]))throw Error('请填写有效的图片参数。');
            if(v.width<=0||v.height<=0||v.opacity<0||v.opacity>255||v.frames<0)throw Error('尺寸须大于 0，不透明度为 0–255，时长不能为负。');
            if(v.designation===1){
                const sys=this.databaseManager.getSystem();
                for(const key of ['x','y'])if(!Number.isInteger(v[key])||v[key]<1||v[key]>=sys.variables.length||sys.variableTypes?.[v[key]]==='string')
                    throw Error(key.toUpperCase()+' 位置变量：请选择现有数字变量。');
                if(this.format==='game')throw Error('游戏图片目前使用直接坐标；请明确选择“直接坐标”，原变量选择仍保留。');
            }
            if(this.operation==='show'&&!this.asset)throw Error('请选择存在的图片资源。');
        }
        const original=this.original?JSON.parse(JSON.stringify(this.original)):{indent:0};
        if(this.format==='game'){
            const width=v.sizeUnit==='pixels'?v.width:dimensions&&v.width*dimensions.width/100;
            const height=v.sizeUnit==='pixels'?v.height:dimensions&&v.height*dimensions.height/100;
            if(geometry&&!(width>0&&height>0))throw Error('需要图片尺寸才能换算百分比。请使用像素尺寸。');
            const existing=this.original?.code===357;
            const a={...(existing?this.original.parameters[3]:{}),action:this.operation,slot:String(v.slot)};
            if(geometry){
                const next={x:String(v.x+(v.origin===0?width/2:0)),y:String(this.screenHeight-v.y-(v.origin===0?height/2:0)),
                    width:String(width),height:String(height),opacity:String(v.opacity/255),angle:String(v.angle),seconds:String(v.frames/60),wait:String(v.wait)};
                const dirty=key=>!existing||this.editedFields.has(key)||v[key]!==this.readValues[key];
                const resized=dirty('sizeUnit')||dirty('width')||dirty('height')||this.imageId!==this.original?.parameters?.[3]?.image&&this.operation==='show';
                const changed={x:dirty('x')||dirty('origin')||v.origin===0&&resized,
                    y:dirty('y')||dirty('origin')||v.origin===0&&resized,
                    width:resized,height:resized,opacity:dirty('opacity'),angle:dirty('angle'),
                    seconds:dirty('frames'),wait:dirty('wait')};
                for(const [key,value] of Object.entries(next))if(changed[key])a[key]=value;
            }
            if(this.operation==='show')a.image=this.asset.id;
            return {...original,code:357,parameters:['Ironmoon','picture','图片演出',a]};
        }
        if(this.operation==='hide')return {...original,code:235,parameters:[v.slot]};
        if(this.operation==='rotate'){
            if(!Number.isFinite(v.speed)||Math.abs(v.speed)>90)throw Error('旋转速度须为 -90 至 90。');
            return {...original,code:233,parameters:[v.slot,v.speed]};
        }
        if(v.sizeUnit==='pixels'&&!dimensions)throw Error('需要图片尺寸才能换算为缩放百分比。');
        if(!Number.isInteger(v.x)||!Number.isInteger(v.y))throw Error('普通图片坐标须为整数。');
        const width=dimensions?(v.sizeUnit==='percent'?v.width*dimensions.width/100:v.width)/(dimensions.nativeWidth||dimensions.width)*100:v.width;
        const height=dimensions?(v.sizeUnit==='percent'?v.height*dimensions.height/100:v.height)/(dimensions.nativeHeight||dimensions.height)*100:v.height;
        if(width>2000||height>2000)throw Error('图片缩放不能超过 2000%。');
        const p=[v.slot,this.operation==='show'?this.asset.name:0,v.origin,v.designation,v.x,v.y,width,height,v.opacity,0];
        if(this.operation==='move'){
            if(!Number.isInteger(v.frames)||v.frames<1||v.frames>999)throw Error('移动时长须为 1–999 帧。');
            p.push(v.frames,v.wait,v.easing);
        }
        return {...original,code:this.operation==='show'?231:232,parameters:p};
    }
    close() {
        this.placement?.closeQuickSetting();this.placement=null;
        this.modal?.remove();this.modal=null;
    }
}
if(typeof module!=='undefined')module.exports=IronmoonPictureEditor;

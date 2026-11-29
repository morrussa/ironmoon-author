// A bounded editor for native read-only tests. Evaluation belongs to Defold.
class IronmoonStoryConditions {
    static comparisonError(p,system) {
        if(p?.[0]!==1)return '';
        const names=system.variables||[],kind=id=>system.variableTypes?.[id]||'number';
        if(!Number.isInteger(p[1])||p[1]<1||p[1]>=names.length)return '比较变量：请选择现有变量。';
        const type=kind(p[1]),label=type==='string'?'字符串':'数字';
        if(p[2]===1){
            if(!Number.isInteger(p[3])||p[3]<1||p[3]>=names.length||kind(p[3])!==type)
                return `比较值：请选择${label}变量，数字与字符串不能互相比较。`;
        }else if(p[2]!==0||typeof p[3]!== (type==='string'?'string':'number')
            ||type==='number'&&!Number.isFinite(p[3]))return `比较值：请输入有效的${label}。`;
        if(type==='string'&&![0,5].includes(p[4]))return '比较方式：字符串只支持等于或不等于。';
        return '';
    }
    static validationError(node,system) {
        try{return this.tests(node,[],0,system.ironmoonWorld).map(p=>this.comparisonError(p,system)).find(Boolean)||'';}
        catch(error){return error.message;}
    }
    static pageExpression(c = {}) {
        const children = [];
        for (const key of ['switch1','switch2']) if (c[key+'Valid']) children.push({test:[0,c[key+'Id'],0]});
        if(c.variableValid)children.push({test:[1,c.variableId,0,c.variableValue,c.rrVariableOp??1]});
        if(c.selfSwitchValid)children.push({test:[2,c.selfSwitchCh,0]});
        if(c.itemValid)children.push({test:[8,c.itemId]});
        if(c.actorValid)children.push({test:[4,c.actorId,0]});
        if(c.ironmoon)children.push(c.ironmoon);
        return children.length ? JSON.parse(JSON.stringify(children.length===1?children[0]:{all:children})) : null;
    }
    static storePageExpression(page,expression) {
        page.conditions ||= {};
        for(const key of ['switch1','switch2','variable','selfSwitch','item','actor'])page.conditions[key+'Valid']=false;
        if(expression)page.conditions.ironmoon=expression;
        else delete page.conditions.ironmoon;
    }
    static tests(node,out=[],depth=0,schema) {
        if(!node || typeof node!=='object')return out;
        if(depth>8)throw new Error('组合条件最多嵌套 8 层。');
        if(node.test)out.push(node.test);
        if(node.ref && schema){
            const predicate=schema.predicates?.find(p=>p.id===node.ref);
            if(!predicate)throw new Error('缺失命名资格：'+node.ref);
            this.tests(predicate.expression,out,depth+1,schema);
        }
        if(node.not)this.tests(node.not,out,depth+1,schema);
        for(const child of node.all || node.any || [])this.tests(child,out,depth+1,schema);
        return out;
    }
    static appendCondition(expression, child = {test:[0,1,0]}) {
        if(!expression)return child;
        const children=expression.all||expression.any;
        if(children){
            if(children.length>=16)throw new Error('每组最多 16 项，请在需要时添加条件组。');
            children.push(child);
            return expression;
        }
        return {all:[expression,child]};
    }
    static describe(node,db) {
        if(!node)return '无';
        if(node.ref)return '资格「'+((db?.getSystem?.()||db?.system)?.ironmoonWorld?.predicates?.find(p=>p.id===node.ref)?.name||'缺失 '+node.ref)+'」';
        if(node.not)return `非（${this.describe(node.not,db)}）`;
        if(node.all || node.any)return `（${(node.all||node.any).map(n=>this.describe(n,db)).join(node.all?' 且 ':' 或 ')}）`;
        const p=node.test || [], system=db?.getSystem?.() || db?.system || {};
        const name=(kind,id)=>`${system[kind]?.[id] || '#'+id}`;
        if(p[0]===0)return `${name('switches',p[1])} ${p[2]===0?'开':'关'}`;
        if(p[0]===1){
            const definition=system.ironmoonWorld?.states?.find(s=>s.kind==='variable'&&s.number===p[1]);
            const value=definition?.values?.find(v=>v.value===p[3])?.name??p[3];
            return `${name('variables',p[1])} ${['=','≥','≤','>','<','≠'][p[4]]} ${p[2]===1?name('variables',p[3]):value}`;
        }
        if(p[0]===2)return `独立开关 ${p[1]} ${p[2]===0?'开':'关'}`;
        if(p[0]===4)return `队员 #${p[1]} 在队伍`;
        if(p[0]===8)return `持有物品 #${p[1]}`;
        return '未支持的条件';
    }
    static editor(container,node,db,changed,controller=globalThis.reactor?.projectController) {
        const document=container.ownerDocument||globalThis.document;
        const draw=()=>{
            container.replaceChildren();
            const render=(parent,value,replace,depth)=>{
                if(depth>8){const warning=document.createElement('p');warning.textContent='超过 8 层，请减少外层组合。';parent.append(warning);return;}
                const block=document.createElement('div');
                block.style.cssText='border-left:2px solid var(--color-border);padding:6px;margin:4px 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center;';
                parent.append(block);
                const select=(label,options,current,write)=>{
                    const input=document.createElement('select');input.className='database-field-value';input.setAttribute('aria-label',label);
                    input.style.cssText='width:auto;max-width:100%;min-width:70px';
                    for(const [id,text] of options){const opt=document.createElement('option');opt.value=id;opt.textContent=text;input.append(opt);}
                    if(!options.some(([id])=>String(id)===String(current))){const opt=document.createElement('option');opt.value=current;opt.textContent=`缺失 #${current}`;input.append(opt);}
                    input.value=current;input.onchange=()=>{write(input.value);changed(node);draw();};block.append(input);
                };
                const button=(text,run)=>{const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=text;
                    b.onclick=()=>{run();changed(node);draw();};block.append(b);return b;};
                const reference=(type,id,write,kind)=>{
                    const b=SwitchVariablePicker.referenceButton(controller?.databaseManager||db,controller,type,id,selected=>{
                        write(selected);changed(node);draw();
                    },{document,...(kind?{variableKind:kind}:{})});
                    b.setAttribute('aria-label',type==='switch'?'选择开关':kind==='string'?'选择字符串变量':kind==='number'?'选择数字变量':'选择变量');
                    b.style.cssText='flex:0 1 210px;min-width:140px;max-width:100%;white-space:normal;text-align:left';
                    block.append(b);
                };
                const key=value.all?'all':value.any?'any':value.not?'not':value.ref?'ref':'test';
                const predicates=db.getSystem().ironmoonWorld?.predicates||[];
                select('条件组合',[['test','条件'],['all','全部满足'],['any','任一满足'],['not','取反'],
                    ...((predicates.length||value.ref)?[['ref','命名资格']]:[])],key,next=>{
                    if(next==='ref'){
                        if(key==='all'||key==='any'){RRDialog.alert('请先逐项移除组合，或在外层添加命名资格，避免丢失条件。');return;}
                        replace({ref:predicates.find(p=>!p.retired)?.id||value.ref||''});return;
                    }
                    if(next==='test') {
                        if(key==='ref'){replace({test:[0,1,0]});return;}
                        const unwrapped=value.not || (value.all||value.any)?.length===1 && (value.all||value.any)[0];
                        if(!unwrapped?.test){RRDialog.alert('这个组合含有多个条件。请逐项移除，避免切换类型丢失条件。');return;}
                        replace(unwrapped);
                    }
                    else if(next==='not')replace({not:value});
                    else replace({[next]:value.all||value.any||[value]});
                });
                if(key==='ref') {
                    select('命名资格',predicates.filter(p=>!p.retired||p.id===value.ref).map(p=>[p.id,p.name]),value.ref,v=>value.ref=v);
                } else if(key==='all'||key==='any') {
                    const children=value[key],group=document.createElement('div');group.style.cssText='width:100%;';block.append(group);
                    children.forEach((child,i)=>{
                        const row=document.createElement('div');group.append(row);
                        render(row,child,next=>children[i]=next,depth+1);
                        if(children.length>1){const remove=document.createElement('button');remove.type='button';remove.textContent='移除此条件';remove.className='rr-btn-secondary';
                            remove.onclick=()=>{children.splice(i,1);changed(node);draw();};row.append(remove);}
                    });
                    if(children.length<16&&depth<8)button('本组添加条件',()=>children.push({test:[0,1,0]}));
                    if(children.length<16&&depth<7)button('本组添加条件组',()=>children.push({all:[{test:[0,1,0]}]}));
                } else if(key==='not'){
                    button('取消本层取反',()=>replace(value.not));
                    render(block,value.not,next=>value.not=next,depth+1);
                }
                else {
                    const p=value.test;
                    select('条件类型',[[0,'开关'],[1,'变量'],[2,'独立开关'],[4,'队员在队伍'],[8,'持有物品']],p[0],kind=>{
                        value.test=({0:[0,1,0],1:[1,1,0,0,0],2:[2,'A',0],4:[4,1,0],8:[8,1]})[kind];
                    });
                    const system=db.getSystem(),names=p[0]===0?system.switches:system.variables;
                    if(p[0]===0||p[0]===1)reference(p[0]===0?'switch':'variable',p[1],v=>{
                        p[1]=Number(v);if(p[0]===1){p[2]=0;p[3]=system.variableTypes?.[p[1]]==='string'?'':0;p[4]=0;}
                    });
                    else if(p[0]===2)select('独立开关',['A','B','C','D'].map(v=>[v,v]),p[1],v=>p[1]=v);
                    else select('引用',(p[0]===4?db.getActors():db.getItems()).filter(Boolean).map(v=>[v.id,`#${v.id} ${v.name}`]),p[1],v=>p[1]=Number(v));
                    if(p[0]===0||p[0]===2)select('开关值',[[0,'打开'],[1,'关闭']],p[2],v=>p[2]=Number(v));
                    if(p[0]===1) {
                        const problem=this.comparisonError(p,system);
                        if(problem){const error=document.createElement('p');error.setAttribute('role','alert');error.style.color='var(--color-danger-bright)';error.textContent=problem;block.append(error);}
                        if(system.variableTypes?.[p[1]]==='string'){
                            select('比较',[[0,'='],[5,'≠']],p[4],v=>p[4]=Number(v));
                            select('比较来源',[[0,'文本'],[1,'字符串变量']],p[2],v=>{p[2]=Number(v);p[3]=p[2]?Number(Object.keys(system.variableTypes)[0]):'';});
                            if(p[2]===1)reference('variable',p[3],v=>p[3]=v,'string');
                            else{
                                const text=document.createElement('input');text.type='text';text.maxLength=4096;text.value=typeof p[3]==='string'?p[3]:'';
                                text.setAttribute('aria-label','比较文本');text.oninput=()=>{p[3]=text.value;changed(node);};block.append(text);
                            }
                            return;
                        }
                        const definition=system.ironmoonWorld?.states?.find(s=>s.kind==='variable'&&s.number===p[1]);
                        if(definition?.type==='enum'){
                            select('比较',[[0,'='],[5,'≠']],p[4],v=>p[4]=Number(v));
                            select('枚举取值',definition.values.map(v=>[v.value,v.name]),p[3],v=>{p[2]=0;p[3]=Number(v);});
                            return;
                        }
                        select('比较',[[0,'='],[1,'≥'],[2,'≤'],[3,'>'],[4,'<'],[5,'≠']],p[4],v=>p[4]=Number(v));
                        const numbers=names.slice(1).flatMap((name,i)=>system.variableTypes?.[i+1]!=='string'?[[i+1,`#${i+1} ${name||'未命名'}`]]:[]);
                        select('比较来源',[[0,'常量'],[1,'数字变量']],p[2],v=>{p[2]=Number(v);p[3]=p[2]?(numbers[0]?.[0]||0):0;});
                        if(p[2]===1)reference('variable',p[3],v=>p[3]=v,'number');
                        else {
                            const number=document.createElement('input');number.type='number';number.value=p[3];number.style.width='90px';number.setAttribute('aria-label','比较数值');
                            number.onchange=()=>{if(number.value!==''&&Number.isFinite(Number(number.value))){p[3]=Number(number.value);changed(node);}};block.append(number);
                        }
                    }
                }
            };
            render(container,node,next=>{node=next;},0);
        };
        draw();
    }
    static basicConditions(conditions={},system={}) {
        const result=JSON.parse(JSON.stringify(conditions));
        if(!conditions.ironmoon)return result;
        const expression=this.pageExpression(conditions),rows=[];
        const collect=node=>{
            if(node.all&&Object.keys(node).length===1)return node.all.every(collect);
            if(!node.test||Object.keys(node).length!==1)return false;
            rows.push(node.test);return true;
        };
        if(!collect(expression))return null;
        for(const key of ['switch1','switch2','variable','selfSwitch','item','actor'])result[key+'Valid']=false;
        delete result.ironmoon;
        for(const p of rows){
            if(p[0]===0&&p[2]===0){
                const key=!result.switch1Valid?'switch1':!result.switch2Valid?'switch2':null;
                if(!key)return null;result[key+'Valid']=true;result[key+'Id']=p[1];
            }else if(p[0]===1&&p[2]===0&&typeof p[3]==='number'&&system.variableTypes?.[p[1]]!=='string'&&!result.variableValid){
                Object.assign(result,{variableValid:true,variableId:p[1],variableValue:p[3],rrVariableOp:p[4]});
            }else if(p[0]===2&&p[2]===0&&!result.selfSwitchValid){
                result.selfSwitchValid=true;result.selfSwitchCh=p[1];
            }else if(p[0]===8&&!result.itemValid){result.itemValid=true;result.itemId=p[1];}
            else if(p[0]===4&&p[2]===0&&!result.actorValid){result.actorValid=true;result.actorId=p[1];}
            else return null;
        }
        return result;
    }
    static page(container,page,db,renderBasic) {
        const body=document.createElement('section');body.style.flexShrink='0';container.append(body);
        const draw=()=>{
            body.replaceChildren();
            const basic=this.basicConditions(page.conditions,db.getSystem());
            if(basic&&renderBasic){
                const draft={conditions:basic};
                body.append(renderBasic(draft,()=>{page.conditions=draft.conditions;}));
                body.title='勾选的条件须全部满足；不勾选时始终生效。多个页满足条件时，编号最大的页生效。';
            }else{
                const summary=document.createElement('p');summary.textContent='生效条件：'+this.describe(this.pageExpression(page.conditions),db);
                body.append(summary);
            }
            const advanced=document.createElement('button');advanced.type='button';advanced.className='rr-btn-secondary';
            advanced.textContent=basic?'高级组合条件…':'编辑高级条件…';
            advanced.onclick=()=>this.editPage(page,db,draw,body.ownerDocument);
            const heading=body.querySelector('.conditions-section > div');
            if(heading){heading.style.cssText='display:flex;justify-content:space-between;align-items:center;font-weight:bold;font-size:13px;margin-bottom:4px';advanced.className='rr-btn-chip';heading.append(advanced);}
            else body.append(advanced);
        };
        draw();
    }
    static editPage(page,db,changed,document=globalThis.document,options={}) {
        const baseline=JSON.stringify(page.conditions),draft=JSON.parse(baseline||'{}');
        let expression=this.pageExpression(draft);
        const overlay=document.createElement('div');overlay.className='rr-modal-overlay';
        overlay.style.cssText='position:fixed;inset:0;z-index:10005;background:#0009;display:flex;align-items:center;justify-content:center';
        const panel=document.createElement('section');panel.className='rr-modal';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','高级组合条件');
        panel.style.cssText='width:min(850px,94vw);max-height:88vh;display:flex;flex-direction:column;padding:18px;gap:12px';
        const title=document.createElement('strong');title.textContent=options.requireCondition?'流程中的条件分支':'高级组合条件';
        const help=document.createElement('p');help.textContent='每组选择“全部满足”或“任一满足”。添加条件只追加到该组；需要嵌套时使用“添加条件组”。';
        const content=document.createElement('div');content.style.overflow='auto';
        const error=document.createElement('p');error.setAttribute('role','alert');error.style.color='var(--color-danger-bright)';
        const foot=document.createElement('div');foot.style.cssText='display:flex;justify-content:flex-end;gap:8px';
        const button=(label,run)=>{const b=document.createElement('button');b.type='button';b.className='rr-btn-secondary';b.textContent=label;b.onclick=run;foot.append(b);};
        const draw=()=>{
            content.replaceChildren();
            if(expression)this.editor(content,expression,db,value=>expression=value);
            else{const empty=document.createElement('p');empty.textContent='不设生效条件';content.append(empty);}
        };
        const append=child=>{
            try{expression=this.appendCondition(expression,child);error.textContent='';draw();}
            catch(problem){error.textContent=problem.message;}
        };
        button('添加条件',()=>append({test:[0,1,0]}));
        button('添加条件组',()=>append({all:[{test:[0,1,0]}]}));
        if(!options.requireCondition)button('不设条件',()=>{expression=null;draw();});
        button('取消',()=>overlay.remove());
        button('确定',()=>{
            if(JSON.stringify(page.conditions)!==baseline){error.textContent='事件页条件已变化，请取消后重新打开。';return;}
            if(options.requireCondition&&!expression){error.textContent='条件分支至少需要一个条件。';return;}
            const problem=this.validationError(expression,db.getSystem());if(problem){error.textContent=problem;return;}
            this.storePageExpression(page,expression);
            const basic=this.basicConditions(page.conditions,db.getSystem());if(basic)page.conditions=basic;
            overlay.remove();changed();
        });
        panel.append(title,help,content,error,foot);overlay.append(panel);document.body.append(overlay);
        overlay.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();overlay.remove();}};
        window.RRKeyboardNavigation?.modal(overlay,{container:()=>panel});draw();
    }
}
if(typeof module!=='undefined')module.exports=IronmoonStoryConditions;

// A view of native event rows. Branches, waits and execution stay in the existing VM.
class IronmoonEventBlocks {
    static listClass() {
        return typeof EventCommandList!=='undefined'?EventCommandList:require('../event/EventCommandList.js');
    }
    static nodes(list,start=0,end=list.length) {
        const ECL=this.listClass(),nodes=[];
        for(let index=start;index<end;){
            const row=list[index];
            if(!row||row.code===0){index++;continue;}
            const shape=ECL.branchShape(row),range=shape&&ECL.structureRange(list,index);
            if(shape&&range?.end<end&&list[range.end]?.code===shape.end){
                const level=row.indent||0,markers=[];
                for(let i=index+1;i<range.end;i++)
                    if((list[i].indent||0)===level&&shape.markers.includes(list[i].code))markers.push(i);
                const heads=shape.headerOwnsBody?[index,...markers]:markers;
                const arms=heads.map((head,i)=>{
                    const stop=heads[i+1]??range.end;
                    return {head,start:head+1,end:stop,indent:level+1,children:this.nodes(list,head+1,stop)};
                });
                nodes.push({kind:'branch',start:index,end:range.end,arms});
                index=range.end+1;continue;
            }
            const sequence=row.code===357&&row.parameters?.[1]==='sequence_begin'
                &&ECL.presentationSequenceRange(list,index);
            if(sequence&&sequence.end<end){
                const finish=ECL.ownerIndex(list,sequence.end);
                nodes.push({kind:'sequence',start:index,end:sequence.end,arms:[
                    {head:index,start:ECL.headerEnd(list,index)+1,end:finish,indent:row.indent||0,
                        children:this.nodes(list,ECL.headerEnd(list,index)+1,finish)}]});
                index=sequence.end+1;continue;
            }
            const family=ECL.rowFamily(row.code);
            const owned=family&&row.code===family[0]?ECL.contiguousBlockRange(list,index,...family):null;
            const last=owned?Math.min(owned.end,end-1):index;
            nodes.push({kind:row.code===108?'comment':'action',start:index,end:last});
            index=last+1;
        }
        return nodes;
    }
    static summary(formatter,list,node) {
        const info=formatter.getCommandInfo(list[node.start],{list},node.start);
        const lines=[];
        for(let i=node.start+1;i<=node.end;i++){
            if([401,405,408].includes(list[i].code))lines.push(list[i].parameters?.[0]||'');
            else if(list[i].code===505&&list[i].parameters?.[0]?.code!==0)
                lines.push(formatter.getCommandInfo(list[i],{list},i).description);
        }
        if(list[node.start].code===205&&!lines.length)
            for(const command of list[node.start].parameters?.[1]?.list||[])
                if(command.code!==0)lines.push(formatter.getCommandInfo({code:505,parameters:[command]},{list},node.start).description);
        return {...info,description:[info.description,...lines].filter(Boolean).join('\n')};
    }
    static waitLabel(row) {
        const p=row.parameters||[];
        if(row.code===101)return '等待确认';
        if(row.code===102)return '等待选择';
        if(row.code===230)return '等待结束后继续';
        if(row.code===205&&p[1]?.wait||row.code===232&&p[11])return '等待完成';
        if(row.code===301)return '等待战斗结果';
        if(row.code===357&&String(p[3]?.wait)==='true')return '等待完成';
        return '';
    }
    static render(container,page,adapter) {
        const document=container.ownerDocument||globalThis.document,ECL=this.listClass(),list=page.list;
        const root=document.createElement('div');root.className='command-list-container event-block-view';
        const refresh=()=>adapter.refresh();
        const button=(parent,text,run,cls='rr-btn-chip')=>{
            const b=document.createElement('button');b.type='button';b.className=cls;b.textContent=text;
            b.onclick=event=>{event.stopPropagation();run();};parent.append(b);return b;
        };
        const insert=(parent,index,indent)=>{
            const last=parent.lastElementChild;
            if(last?.classList.contains('event-block-insert')&&Number(last.dataset.index)===Math.min(index,list.length-1))return;
            const tools=document.createElement('div');tools.className='event-block-insert';
            tools.dataset.index=Math.min(index,list.length-1);
            if(adapter.common)tools.dataset.cmdIndex=Math.min(index,list.length-1);
            button(tools,'＋ 动作',()=>adapter.insert(index,indent));
            const more=document.createElement('details');more.className='event-actions-menu';
            const label=document.createElement('summary');label.textContent='＋ 分支／注释';label.className='rr-btn-chip';
            const menu=document.createElement('div');menu.className='event-actions-menu-body';
            for(const [text,code] of [['条件分支',111],['玩家选择',102],['循环',112],['注释',108]])
                button(menu,text,()=>{more.open=false;adapter.insert(index,indent,{code});});
            more.append(label,menu);tools.append(more);parent.append(tools);
        };
        const row=(parent,node,header=false)=>{
            const index=node.start,command=list[index],info=this.summary(adapter.formatter,list,
                header?{start:index,end:ECL.headerEnd(list,index)}:node);
            const div=document.createElement('div');div.className='command-item event-block-row';
            if([101,105,108,205].includes(command.code))div.classList.add('event-block-multiline');
            div.dataset.index=index;if(adapter.common)div.dataset.cmdIndex=index;
            div.classList.toggle('selected',adapter.selected(index));
            const number=document.createElement('span');number.className='event-block-number';number.textContent=String(index+1).padStart(3,'0');
            const content=document.createElement('div');content.className='event-block-description';
            const name=document.createElement('strong');name.className='command-name';name.style.color=info.color;name.textContent=info.name;
            const description=document.createElement('div');description.className='command-description';description.textContent=info.description;
            content.append(name,description);
            const wait=this.waitLabel(command);
            if(wait){const badge=document.createElement('span');badge.className='event-block-wait';badge.textContent=wait;content.append(badge);}
            const tools=document.createElement('div');tools.className='event-block-row-tools';
            if(!ECL.isNoParamCommand(command.code))button(tools,'编辑',()=>adapter.edit(index));
            button(tools,'＋',()=>adapter.insert(index,command.indent||0));
            div.append(number,content,tools);
            div.onclick=event=>{if(container._rrDragJustEnded)return;container.focus();adapter.select(index,event);};
            div.ondblclick=event=>{event.stopPropagation();adapter.edit(index);};
            div.oncontextmenu=event=>{event.preventDefault();adapter.select(index,{});adapter.menu(event,index);};
            parent.append(div);return div;
        };
        const render=(parent,nodes,depth)=>{
            for(const node of nodes){
                if(!node.arms){
                    const card=document.createElement('div');card.className=node.kind==='comment'?'event-block-comment':'event-block-action';
                    row(card,node);parent.append(card);continue;
                }
                const block=document.createElement('section');block.className='event-flow-block';
                block.dataset.blockStart=node.start;
                const heading=document.createElement('div');heading.className='event-block-heading';
                const folded=adapter.folded(list[node.start]);
                button(heading,folded?'▸ 展开':'▾ 收起',()=>{adapter.fold(list[node.start]);refresh();});
                const description=document.createElement('span');
                description.textContent=node.kind==='sequence'?'演出段 · 内部动作依次执行'
                    :list[node.start].code===111?'条件分支 · 执行到这里时判断'
                    :list[node.start].code===102?'玩家选择 · 只执行选中的分支'
                    :list[node.start].code===112?'循环 · 按顺序重复':'战斗结果分支';
                heading.append(description);block.append(heading);
                if(!node.arms.some(arm=>arm.head===node.start)||folded)row(block,{start:node.start,end:node.start},true);
                if(!folded){
                    for(const arm of node.arms){
                        const split=document.createElement('div');split.className='event-block-arm'
                            +(depth>1||[102,301].includes(list[node.start].code)?' event-block-arm-nested':'');
                        const condition=document.createElement('div');condition.className='event-block-condition';
                        if(arm.head===node.start)row(condition,{start:arm.head,end:arm.head},true);
                        else{
                            const marker=adapter.formatter.getCommandInfo(list[arm.head],page,arm.head);
                            const label=document.createElement('strong');label.textContent=[marker.name,marker.description].filter(Boolean).join(' · ');
                            condition.append(label);
                            button(condition,'编辑分支',()=>adapter.edit(node.start));
                        }
                        if(list[arm.head].code===111&&adapter.addCondition)
                            button(condition,'＋ 条件',()=>adapter.addCondition(arm.head));
                        const actions=document.createElement('div');actions.className='event-block-actions';
                        render(actions,arm.children,depth+1);
                        insert(actions,arm.end,arm.indent);
                        split.append(condition,actions);block.append(split);
                    }
                    if(list[node.start].code===111&&!node.arms.some(arm=>list[arm.head].code===411))
                        button(block,'＋ 否则分支',()=>{
                            const row=list[node.start],end=list[node.end];
                            if(end?.code!==412)return;
                            list.splice(node.end,0,{code:411,indent:row.indent||0,parameters:[]},{code:0,indent:(row.indent||0)+1,parameters:[]});
                            refresh();
                        });
                }
                parent.append(block);
                insert(parent,node.end+1,list[node.start].indent||0);
            }
        };
        render(root,this.nodes(list),0);
        insert(root,list.length-1,0);
        container.append(root);
        return root;
    }
    static addCondition(editor,page,index,refresh,document=globalThis.document) {
        const row=page.list[index],p=row?.parameters||[];
        if(row?.code!==111)return;
        if(p[0]!==100&&(![0,1,2,4,8].includes(p[0])||p[0]===4&&p[2]!==0)){editor.editCommand(index,page,editor.currentPageIndex);return;}
        const expression=JSON.parse(JSON.stringify(p[0]===100?p[1]:{test:p}));
        let appended;
        try{appended=IronmoonStoryConditions.appendCondition(expression);}
        catch(error){RRDialog.alert(error.message);return;}
        const draft={conditions:{ironmoon:appended}};
        const before=JSON.stringify(row);
        IronmoonStoryConditions.editPage(draft,editor.eventEditor.databaseManager,()=>{
            if(page.list[index]!==row||JSON.stringify(row)!==before)return;
            const next=IronmoonStoryConditions.pageExpression(draft.conditions);
            row.parameters=[100,next];refresh();
        },document,{requireCondition:true});
    }
}
if(typeof module!=='undefined')module.exports=IronmoonEventBlocks;

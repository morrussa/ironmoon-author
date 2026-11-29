// Optional author labels. A group never shares runtime identity or self switches.
class IronmoonStoryMetadata {
    static pageName(page,index) { return page.ironmoonName?.trim() || `页 ${index+1}`; }
    static groups(view,field) {
        const groups=new Map();
        const category=field==='character'?'people':'threads';
        const records=view.system?.ironmoonWorld?.[category]||[];
        const names=new Map(records.map(r=>[r.id,r.name+(records.filter(other=>other.name===r.name).length>1?' · '+r.id.slice(-6):'')]));
        for(const map of view.maps || [])for(const event of map.events || []) {
            const value=event.ironmoonStory?.[field]?.trim();
            const ids=[...new Set(event.ironmoonStory?.[category]||[])];
            if(value)ids.push('legacy:'+value);
            for(const id of ids) {
                if(!groups.has(id))groups.set(id,[]);
                groups.get(id).push({map:map.id,event:event.id,name:event.name,pages:event.pages});
            }
        }
        for(const record of records)if(!groups.has(record.id))groups.set(record.id,[]);
        return [...groups].map(([id,events])=>[names.get(id)||id.replace(/^legacy:/,'旧标签 · '),events,id])
            .sort(([a],[b])=>a.localeCompare(b));
    }
    static fields(parent,event,controller) {
        const details=document.createElement('details');details.className='event-story-metadata';
        const summary=document.createElement('summary');summary.textContent='剧情归属（可选）';details.append(summary);
        const body=document.createElement('div');body.className='event-story-metadata-body';details.append(body);
        details.onkeydown=e=>{if(e.key==='Escape'&&details.open){e.stopPropagation();details.open=false;summary.focus();}};
        const note=document.createElement('p');note.textContent='勾选相关人物或剧情线，便于查找事件。不会改变事件条件或独立开关。';body.append(note);
        const groups=document.createElement('div');groups.style.cssText='display:flex;gap:12px;flex-wrap:wrap';body.append(groups);
        const draw=()=>{
        groups.replaceChildren();
        const world=controller?.databaseManager?.data?.system?.ironmoonWorld||{};
        for(const [category,title] of [['people','人物'],['threads','剧情线']]) {
            const group=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=title;group.append(legend);
            group.style.cssText='flex:1;min-width:200px;display:flex;gap:10px;align-items:center;flex-wrap:wrap';
            for(const record of world[category]||[]) {
                const selected=(event.ironmoonStory?.[category]||[]).includes(record.id);
                if(record.retired&&!selected)continue;
                const row=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=selected;
                input.setAttribute('aria-label',title+' · '+record.name);
                input.onchange=()=>{
                    event.ironmoonStory ||= {};
                    const ids=new Set(event.ironmoonStory[category]||[]);
                    if(input.checked)ids.add(record.id);else ids.delete(record.id);
                    event.ironmoonStory[category]=[...ids];
                };
                row.append(input,document.createTextNode(record.name));group.append(row);
            }
            if(!(world[category]||[]).length)group.append(document.createTextNode('尚无'+title+'。'));
            const manage=document.createElement('button');manage.type='button';manage.className='rr-btn-secondary';
            manage.textContent='管理'+title+'…';
            manage.onclick=()=>IronmoonWorldDefinitions.show(controller,category,null,{
                categories:['people','threads'],document:details.ownerDocument,onReturn:()=>{if(details.isConnected)draw();}
            });
            group.append(manage);groups.append(group);
        }
        };draw();
        for(const [key,label] of [['character','剧情人物'],['thread','剧情线']]) {
            if(!event.ironmoonStory?.[key])continue;
            const row=document.createElement('label');row.style.cssText='display:inline-flex;gap:8px;margin-right:16px;';
            const input=document.createElement('input');input.className='database-field-value';input.maxLength=80;
            input.value=event.ironmoonStory?.[key] || '';input.setAttribute('aria-label',label);
            input.oninput=()=>{event.ironmoonStory={...event.ironmoonStory,[key]:input.value};};
            row.append(document.createTextNode('旧标签 · '+label),input);body.append(row);
        }
        parent.append(details);
    }
    static pageField(parent,page,index,redraw) {
        const row=document.createElement('label');row.style.cssText='display:flex;gap:8px;align-items:center;padding:4px 0;';
        const input=document.createElement('input');input.className='database-field-value';input.maxLength=80;
        input.style.cssText='flex:1;min-width:0;height:26px';
        input.value=page.ironmoonName || '';input.placeholder=`页 ${index+1}`;input.setAttribute('aria-label','事件页名称');
        input.oninput=()=>{page.ironmoonName=input.value;redraw();};
        row.append(document.createTextNode('页名称'),input);parent.append(row);
        row.title='多个页满足条件时，编号最大的页生效。';
    }
}
if(typeof module!=='undefined')module.exports=IronmoonStoryMetadata;

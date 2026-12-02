// A call is displayed against the current author database, including its in-memory edits.
class IronmoonEventCalls {
    static lines(formatter, list, indices) {
        const lines = [];
        let groupDepth = 0;
        for (const index of indices) {
            const row = list[index];
            if (!row || row.code === 0) continue;
            const marker = IronmoonEventGroups.marker(row);
            if (marker === 'end') groupDepth = Math.max(0, groupDepth - 1);
            let text;
            if (marker) text = marker === 'start' ? `[组 ${row.parameters[0]}]` : '[/组]';
            else {
                const info = formatter.getCommandInfo(row, {list}, index);
                const value = [401,405,108,408].includes(row.code) ? row.parameters[0] : info.description;
                text = `${info.name} ${value ?? ''}`.trimEnd();
            }
            lines.push({index, text, indent:(row.indent || 0) + groupDepth, call:row.code === 117 ? row.parameters[0] : null});
            if (marker === 'start') groupDepth++;
        }
        return lines;
    }

    static text(formatter, page, indices, db, commonFormatter = formatter, sourceId) {
        const queue = [], seen = new Set([sourceId]), output = [];
        function write(lines) {
            for (const line of lines) {
                output.push(`${String(line.index + 1).padStart(3,'0')}  ${'  '.repeat(line.indent)}${line.text}`);
                if (line.call != null && !seen.has(line.call)) { seen.add(line.call); queue.push(line.call); }
            }
        }
        write(this.lines(formatter, page.list, indices));
        for (const id of queue) {
            const common = db.getCommonEvent(id);
            output.push('', `[公共事件 #${id} ${common?.name || (common ? '未命名' : '引用缺失')}]`);
            if (common) write(this.lines(commonFormatter, common.list, common.list.keys()));
        }
        return output.join('\n');
    }

    static async copy(formatter, page, indices, commonFormatter, sourceId, sourceName) {
        if (!indices.length) return RRDialog.alert('请先选择要复制的指令。');
        try {
            const text = this.text(formatter,page,indices,formatter.eventEditor.databaseManager,commonFormatter,sourceId);
            await navigator.clipboard.writeText(sourceName ? `[${sourceName}]\n${text}` : text);
        } catch (error) {
            RRDialog.alert(`无法复制事件文本：${error.message}`);
        }
    }

    static editDefinition(dialog, button, commonId) {
        const app = window.reactor;
        const project = app.projectController.currentProject;
        const dbEditor = app.databaseEditorUI;
        const form = dbEditor?.commonEventEditor;
        const originIndex = Number(button.closest('[data-index]').dataset.index);
        const originId = button.closest('#database-viewer') ? form.currentEventId : null;
        const originalCall = originId == null ? null : form.currentEvent.list[originIndex]?.parameters[0];
        const previousReturn = dbEditor?._onDatabaseReturn;
        const returnToCaller = () => {
            if (project !== app.projectController.currentProject) return;
            const caller = originId != null && app.databaseManager.getCommonEvent(originId);
            if (caller) {
                const command = caller.list[originIndex];
                if (command?.code === 117 && command.parameters[0] === originalCall)
                    form._returnToCall = {id:originId, index:originIndex};
                app.openDatabase('commonEvents',{select:originId,onClose:previousReturn});
            } else {
                previousReturn?.();
                if (button.isConnected && app.eventManager?.eventEditor?.isOpen()) {
                    window.RREventEditorWindow?.raise();
                    button.focus({preventScroll:true});
                }
            }
        };
        dialog.addEventListener('close',()=>{
            if (project !== app.projectController.currentProject) return;
            app.openDatabase('commonEvents',{select:commonId,onClose:returnToCaller});
            window.RRDatabaseWindow?.raise();
        },{once:true});
        dialog.close();
    }

    static show(button, formatter, id, caller) {
        const doc = button.ownerDocument, db = formatter.eventEditor.databaseManager;
        const dialog = doc.createElement('dialog');
        dialog.className = 'event-call-reader'; dialog.setAttribute('aria-label','查看公共事件');
        const stack = [];
        const draw = () => {
            const frame = stack.at(-1), common = db.getCommonEvent(frame.id);
            dialog.replaceChildren();
            const header = doc.createElement('div'); header.className = 'event-call-header';
            const back = doc.createElement('button'); back.type='button'; back.className='rr-btn-secondary';
            back.textContent=`← 返回 ${frame.caller}`;
            const leave = () => {
                stack.pop();
                if (!stack.length) { dialog.close(); return; }
                draw();
                const previous = stack.at(-1);
                const call = dialog.querySelector(`[data-call-index="${previous.index}"]`);
                call?.focus({preventScroll:true});
            };
            back.onclick = leave;
            dialog.oncancel = event => { event.preventDefault(); leave(); };
            const title = doc.createElement('strong');
            title.textContent=`公共事件 #${frame.id} · ${common?.name || (common?'未命名':'引用缺失')}`;
            header.append(back,title); dialog.append(header);
            if (common) {
                const edit = doc.createElement('button');
                edit.type='button'; edit.className='rr-btn-secondary'; edit.textContent='编辑此公共事件';
                edit.title='打开公共事件编辑器，确定或应用会保存工程';
                edit.onclick=()=>this.editDefinition(dialog,button,frame.id);
                header.append(edit);
            }
            const body=doc.createElement('div'); body.className='event-call-body'; dialog.append(body);
            if (common) for (const line of this.lines(formatter,common.list,common.list.keys())) {
                const item=doc.createElement('div'); item.style.paddingInlineStart=`${line.indent}em`;
                item.textContent=line.text;
                if (line.call != null) {
                    const link=doc.createElement('button'); link.type='button'; link.className='rr-btn-chip';
                    link.dataset.callIndex=line.index;
                    const cycle=stack.some(f=>f.id===line.call);
                    link.textContent=cycle?'循环引用':'查看调用'; link.disabled=cycle;
                    link.onclick=()=>{
                        frame.scroll=body.scrollTop; frame.index=line.index;
                        stack.push({id:line.call,caller:`${common.name} · ${line.index+1}`}); draw();
                    };
                    item.append(link);
                }
                body.append(item);
            }
            body.scrollTop=frame.scroll || 0;
            back.focus({preventScroll:true});
        };
        dialog.onclose=()=>{dialog.remove();if(button.isConnected)button.focus({preventScroll:true});};
        stack.push({id,caller});
        doc.body.append(dialog); draw(); dialog.showModal();
    }
}
if(typeof module!=='undefined')module.exports=IronmoonEventCalls;

// Persistent author workflow status. Refresh compares real exports without writing them.
class IronmoonWorkflowStatus {
    static generation = 0;

    static describe(controller, manager) {
        const status = controller.ironmoonStatus;
        const dirty = controller.hasUnsavedChanges?.()
            || controller.eventManager?.eventEditor?.hasUncommittedChanges?.();
        const labels = { current: '已同步', stale: '待更新', missing: '尚未导出', invalid: '校验失败', unknown: '未检查',
            reference: '参考运行时：作者校验通过，图形试玩需连接游戏' };
        const preview = manager?.lastPreview;
        const sameProject = preview && require('path').resolve(controller.currentProject.path) === preview.projectPath;
        const states = { building: '构建中', running: '运行中', closed: '已结束', failed: '失败',recorded:'历史记录（进程状态未知）' };
        return {
            summary: `正式导出：${labels[status?.export] || '未检查'}${dirty ? ' · 有未保存草稿' : ''}`,
            lines: [
                '比较范围：磁盘上已保存的作者源与当前游戏代码。未保存草稿不计入同步结果。',
                `正常游戏开局：${status?.default_start || '未检查'}；作者工程起点：${status?.author_start || '未检查'}`,
                `局部试玩：${sameProject ? `${preview.map || '#' + preview.sourceMap} · ${states[preview.state] || '未知'}` : '本次编辑会话尚未启动'}`,
                ...(sameProject && preview.workspace ? [
                    `该次试玩的游戏版本：${preview.workspace.slice(0, 12)}；作者版本：${preview.author.slice(0, 12)}`] : []),
                ...(status?.different?.length ? [`与导出不同：${status.different.length} 个文件`] : []),
                ...(status?.error ? [status.error] : []),
                ...(controller.ironmoonProfile?.warnings || []),
                '保存和局部试玩不会更新正式导出或正常游戏开局。',
            ],
        };
    }

    static mount(controller) {
        this.unmount();
        const panel = document.getElementById('ironmoon-workflow-status');
        if (!panel) return;
        const generation = this.generation;
        const project = controller.currentProject;
        controller.ironmoonStatus = null;
        panel.hidden = false;
        const summary = panel.querySelector('summary'), body = panel.querySelector('[data-workflow-details]');
        const refresh = panel.querySelector('button');
        const tools=document.getElementById('ironmoon-story-tools') || panel;
        tools.hidden=false;this.tools=tools;
        if(tools!==panel){
            let modes=tools.querySelector('[data-author-modes]');
            if(!modes){
                modes=document.createElement('div');modes.dataset.authorModes='';modes.className='author-mode-buttons';
                for(const [mode,label] of [['paint','地图'],['events','事件']]){
                    const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';
                    button.dataset.authorMode=mode;button.textContent=label;
                    button.onclick=()=>{
                        const app=window.reactor;
                        if(mode==='paint')app.claimMapTool('paint');
                        else if(!app.eventManager?.eventMode)app.toggleEventMode();
                    };modes.append(button);
                }
                tools.prepend(modes);
            }
            const oldMode=document.getElementById('toolbar-event-manager-btn');if(oldMode)oldMode.hidden=true;
            const primary=document.querySelector('.tool-button[data-action="playtest"]');
            if(primary&&!primary.querySelector('[data-playtest-label]')){
                const label=document.createElement('span');label.dataset.playtestLabel='';label.textContent='试玩';primary.append(label);
            }
            if(panel.parentElement!==tools)tools.append(panel);
            window.reactor?.syncMapToolButtons?.();
        }
        let variables=tools.querySelector('[data-variable-manager]');
        if(!variables){
            variables=document.createElement('button');variables.type='button';variables.className='rr-btn-secondary';
            variables.textContent='开关与变量';variables.dataset.variableManager='';tools.append(variables);
        }
        variables.onclick=()=>IronmoonVariables.show(controller);
        let story=tools.querySelector('[data-story-browser]');
        if (!story) {
            story=document.createElement('button');story.type='button';story.className='rr-btn-secondary';
            story.dataset.storyBrowser='';tools.append(story);
        }
        story.textContent='事件查询';
        story.onclick=()=>IronmoonStoryBrowser.show(controller);
        let playtest=tools.querySelector('[data-story-playtest]');
        if(!playtest) {
            playtest=document.createElement('details');playtest.className='author-playtest-menu';
            playtest.dataset.storyPlaytest='';
            const label=document.createElement('summary');label.className='rr-btn-secondary';label.textContent='试玩设置 ▾';
            const menu=document.createElement('div');menu.className='author-playtest-menu-body';
            for(const [view,text] of [['list','起始状态'],['inspect','运行观察'],['history','历史试玩']]){
                const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';button.textContent=text;
                button.onclick=()=>{playtest.open=false;IronmoonStoryPlaytest.show(controller,{view});};menu.append(button);
            }
            playtest.append(label,menu);tools.append(playtest);
        }
        if(tools!==panel)tools.append(panel);
        const render = () => {
            if (this.generation !== generation) return;
            if (controller.currentProject !== project) return this.unmount();
            const view = this.describe(controller, window.reactor?.playtestManager);
            summary.textContent = view.summary;
            body.textContent = view.lines.join('\n');
        };
        refresh.onclick = async () => {
            refresh.disabled = true;
            try { await IronmoonDefoldBridge.validate(controller); }
            finally {
                if (this.generation === generation) { refresh.disabled = false; render(); }
            }
        };
        if(typeof IronmoonGameConnection!=='undefined'&&!panel.querySelector('[data-game-connection]')){
            const connection=document.createElement('button');connection.type='button';connection.className='rr-btn-secondary';
            connection.dataset.gameConnection='';connection.textContent='游戏连接…';
            connection.onclick=async()=>{if(await IronmoonGameConnection.show(controller))await refresh.onclick();};
            (panel.querySelector('.workflow-status-popover')||panel).append(connection);
        }
        render();
        this.panel = panel;
        this.timer = setInterval(render, 1000);
        void refresh.onclick();
    }

    static unmount() {
        if(typeof IronmoonStoryBrowser!=='undefined')IronmoonStoryBrowser.close(true);
        if(typeof IronmoonStoryPlaytest!=='undefined')IronmoonStoryPlaytest.close();
        this.generation++;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (this.panel) this.panel.hidden = true;
        if (this.tools) this.tools.hidden = true;
        this.tools = null;
        this.panel = null;
    }
}
if (typeof module !== 'undefined') module.exports = IronmoonWorkflowStatus;

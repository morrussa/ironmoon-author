/**
 * EventCommandPicker - Modal for selecting event commands
 */
class EventCommandPicker {
    constructor(projectController = null) {
        this.projectController = projectController;
        this.modal = null;
        this.callback = null;
        this.currentTab = 0;

        // Define all command categories and their commands
        this.commandData = {
            tab1: {
                name: 'Message & Flow',
                columns: [
                    {
                        sections: [
                            {
                                title: 'Message',
                                commands: [
                                    { name: 'Show Text', code: 101 },
                                    { name: 'Show Choices', code: 102 },
                                    { name: 'Input Number', code: 103 },
                                    { name: 'Select Item', code: 104 },
                                    { name: 'Show Scrolling Text', code: 105 }
                                ]
                            },
                            {
                                title: 'Game Progression',
                                commands: [
                                    { name: 'Control Switches', code: 121 },
                                    { name: 'Control Variables', code: 122 },
                                    { name: 'Control Self Switch', code: 123 },
                                    { name: 'Control Timer', code: 124 }
                                ]
                            },
                            {
                                title: 'Flow Control',
                                commands: [
                                    { name: 'Conditional Branch', code: 111 },
                                    { name: 'Loop', code: 112 },
                                    { name: 'Break Loop', code: 113 },
                                    { name: 'Exit Event Processing', code: 115 },
                                    { name: 'Common Event', code: 117 },
                                    { name: 'Label', code: 118 },
                                    { name: 'Jump to Label', code: 119 },
                                    { name: 'Comment', code: 108 }
                                ]
                            }
                        ]
                    },
                    {
                        sections: [
                            {
                                title: 'Party',
                                commands: [
                                    { name: 'Change Gold', code: 125 },
                                    { name: 'Change Items', code: 126 },
                                    { name: 'Change Weapons', code: 127 },
                                    { name: 'Change Armors', code: 128 },
                                    { name: 'Change Party Members', code: 129 }
                                ]
                            },
                            {
                                title: 'Actor',
                                commands: [
                                    { name: 'Change HP', code: 311 },
                                    { name: 'Change MP', code: 312 },
                                    { name: 'Change TP', code: 326 },
                                    { name: 'Change State', code: 313 },
                                    { name: 'Recover All', code: 314 },
                                    { name: 'Change EXP', code: 315 },
                                    { name: 'Change Level', code: 316 },
                                    { name: 'Change Parameter', code: 317 },
                                    { name: 'Change Skill', code: 318 },
                                    { name: 'Change Equipment', code: 319 },
                                    { name: 'Change Name', code: 320 },
                                    { name: 'Change Class', code: 321 },
                                    { name: 'Change Nickname', code: 324 },
                                    { name: 'Change Profile', code: 325 }
                                ]
                            }
                        ]
                    }
                ]
            },
            tab2: {
                name: 'Map & Screen',
                columns: [
                    {
                        sections: [
                            {
                                title: 'Movement',
                                commands: [
                                    { name: 'Transfer Player', code: 201 },
                                    { name: 'Set Vehicle Location', code: 202 },
                                    { name: 'Set Event Location', code: 203 },
                                    { name: 'Scroll Map', code: 204 },
                                    { name: 'Set Movement Route', code: 205 },
                                    { name: 'Get on/off Vehicle', code: 206 }
                                ]
                            },
                            {
                                title: 'Character',
                                commands: [
                                    { name: 'Change Transparency', code: 211 },
                                    { name: 'Change Player Followers', code: 216 },
                                    { name: 'Gather Followers', code: 217 },
                                    { name: 'Show Animation', code: 212 },
                                    { name: 'Show Balloon Icon', code: 213 },
                                    { name: 'Erase Event', code: 214 }
                                ]
                            },
                            {
                                title: 'Picture',
                                commands: [
                                    { name: 'Show Picture', code: 231 },
                                    { name: 'Move Picture', code: 232 },
                                    { name: 'Rotate Picture', code: 233 },
                                    { name: 'Tint Picture', code: 234 },
                                    { name: 'Erase Picture', code: 235 }
                                ]
                            }
                        ]
                    },
                    {
                        sections: [
                            {
                                title: 'Timing',
                                commands: [
                                    { name: 'Wait', code: 230 }
                                ]
                            },
                            {
                                title: 'Screen',
                                commands: [
                                    { name: 'Fadeout Screen', code: 221 },
                                    { name: 'Fadein Screen', code: 222 },
                                    { name: 'Tint Screen', code: 223 },
                                    { name: 'Flash Screen', code: 224 },
                                    { name: 'Shake Screen', code: 225 },
                                    { name: 'Set Weather Effect', code: 236 }
                                ]
                            },
                            {
                                title: 'Audio & Video',
                                commands: [
                                    { name: 'Play BGM', code: 241 },
                                    { name: 'Fadeout BGM', code: 242 },
                                    { name: 'Save BGM', code: 243 },
                                    { name: 'Replay BGM', code: 244 },
                                    { name: 'Play BGS', code: 245 },
                                    { name: 'Fadeout BGS', code: 246 },
                                    { name: 'Play ME', code: 249 },
                                    { name: 'Play SE', code: 250 },
                                    { name: 'Stop SE', code: 251 },
                                    { name: 'Play Movie', code: 261 }
                                ]
                            }
                        ]
                    }
                ]
            },
            tab3: {
                name: 'Battle & System',
                columns: [
                    {
                        sections: [
                            {
                                title: 'Scene Control',
                                commands: [
                                    { name: 'Battle Processing', code: 301 },
                                    { name: 'Start Battle on Map', code: 357, reactor: 'StartMapBattle' },
                                    { name: 'Shop Processing', code: 302 },
                                    { name: 'Name Input Processing', code: 303 },
                                    { name: 'Open Menu Screen', code: 351 },
                                    { name: 'Open Save Screen', code: 352 },
                                    { name: 'Game Over', code: 353 },
                                    { name: 'Return to Title Screen', code: 354 }
                                ]
                            },
                            {
                                title: 'System Settings',
                                commands: [
                                    { name: 'Change Battle BGM', code: 132 },
                                    { name: 'Change Victory ME', code: 133 },
                                    { name: 'Change Save Access', code: 134 },
                                    { name: 'Change Menu Access', code: 135 },
                                    { name: 'Change Encounter', code: 136 },
                                    { name: 'Change Formation Access', code: 137 },
                                    { name: 'Change Window Color', code: 138 },
                                    { name: 'Change Defeat ME', code: 139 },
                                    { name: 'Change Vehicle BGM', code: 140 },
                                    { name: 'Change Actor Images', code: 322 },
                                    { name: 'Change Vehicle Image', code: 323 }
                                ]
                            }
                        ]
                    },
                    {
                        sections: [
                            {
                                title: 'Map',
                                commands: [
                                    { name: 'Change Map Name Display', code: 281 },
                                    { name: 'Change Tileset', code: 282 },
                                    { name: 'Change Battle Background', code: 283 },
                                    { name: 'Change Parallax', code: 284 },
                                    { name: 'Get Location Info', code: 285 }
                                ]
                            },
                            {
                                title: 'Battle',
                                commands: [
                                    { name: 'Change Enemy HP', code: 331 },
                                    { name: 'Change Enemy MP', code: 332 },
                                    { name: 'Change Enemy TP', code: 342 },
                                    { name: 'Change Enemy State', code: 333 },
                                    { name: 'Enemy Recover All', code: 334 },
                                    { name: 'Enemy Appear', code: 335 },
                                    { name: 'Enemy Transform', code: 336 },
                                    { name: 'Change Enemy Equipment', code: 357, reactor: 'ChangeEnemyEquipment', feature: 'enemyEquipment' },
                                    { name: 'Show Battle Animation', code: 337 },
                                    { name: 'Force Action', code: 339 },
                                    { name: 'Abort Battle', code: 340 }
                                ]
                            },
                            {
                                title: 'Advanced',
                                commands: [
                                    { name: 'Script', code: 355 },
                                    { name: '游戏与演出操作', code: 356 }
                                ]
                            }
                        ]
                    }
                ]
            },
        };
        this.commandData.tab5 = { name: '剧情与演出', columns: [] };
    }

    _t(key, params = {}) {
        return typeof window !== 'undefined' && window.I18n ? window.I18n.t(key, params) : key;
    }

    _text(text) {
        return typeof window !== 'undefined' && window.I18n?.tText ? window.I18n.tText(text) : text;
    }

    _commandName(name) {
        return typeof window !== 'undefined' && window.I18n?.tEventCommandName ? window.I18n.tEventCommandName(name) : name;
    }

    _sectionName(name) {
        return typeof window !== 'undefined' && window.I18n?.tEventSectionName ? window.I18n.tEventSectionName(name) : name;
    }

    /**
     * Show the command picker
     */
    show(callback) {
        this.callback = callback;
        this.authorTarget='';

        if (!this.modal) {
            this.createModal();
            if (typeof window !== 'undefined') window.addEventListener('rr-language-changed', () => {
                if (this.modal?.style.display === 'flex') this.renderContent();
            });
        }

        this.query = '';
        this.renderContent();
        this.modal.style.display = 'flex';
        const trap = window.RRKeyboardNavigation?.modal(this.modal, {
            onEscape: () => this.close(),
            container: () => this.modal.querySelector('.command-picker-container') || this.modal
        });
        trap?.enter();
        this.modal.querySelector('.command-picker-search')?.focus({ preventScroll: true });
    }

    /**
     * Create modal structure
     */
    createModal() {
        this.modal = document.createElement('div');
        this.modal.className = 'event-command-picker-modal';
        this.modal.style.cssText = `
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background-color: rgba(0, 0, 0, 0.7);
            z-index: 10003;
            justify-content: center;
            align-items: center;
        `;

        const container = document.createElement('div');
        container.className = 'command-picker-container';
        container.style.cssText = `
            background-color: var(--color-bg-surface);
            border: 1px solid var(--color-border);
            border-radius: 6px;
            width: min(850px, calc(100vw - 24px));
            height: 90vh;
            max-height: 900px;
            display: flex;
            flex-direction: column;
            box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
        `;

        this.modal.appendChild(container);

        // A click on the backdrop does not close the dialog: an accidental
        // click beside it must never cost in-progress work. Close deliberately.

        document.body.appendChild(this.modal);
    }

    /**
     * Render modal content
     */
    renderContent() {
        const container = this.modal.querySelector('.command-picker-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">${this._t('event.selectCommand')}</div>
            <button class="rr-modal-close close-btn" type="button">×</button>
        `;
        container.appendChild(header);

        header.querySelector('.close-btn').addEventListener('click', () => this.close());

        // Tabs
        const tabBar = document.createElement('div');
        tabBar.style.cssText = `
            display: flex;
            background-color: var(--color-bg-list-item);
            border-bottom: 1px solid var(--color-border);
            gap: 2px;
            padding: 4px;
        `;

        const tabs = this.availableTabs();
        if (!tabs.includes(`tab${this.currentTab + 1}`)) this.currentTab = Number(tabs[0]?.slice(3) || 1) - 1;
        tabs.forEach(tabKey => {
            const index = Number(tabKey.slice(3)) - 1;
            const active = index === this.currentTab && !this.authorTarget;
            const tab = document.createElement('button');
            const names={tab1:'对话与流程',tab2:'场景与演出',tab3:'游戏互动'};
            tab.textContent = this.gameOperations().length ? (names[tabKey]||this.commandData[tabKey].name)
                : this._sectionName(this.commandData[tabKey].name);
            tab.style.cssText = `
                padding: 8px 16px;
                background-color: ${active ? 'var(--color-accent-bright)' : 'var(--color-bg-input-alt)'};
                color: ${active ? 'var(--color-accent-bright-on)' : 'var(--color-text-strong)'};
                border: none;
                border-radius: 3px;
                cursor: pointer;
                font-size: 12px;
                transition: background-color 0.15s;
            `;

            tab.dataset.commandTab = String(index);
            tab.addEventListener('click', () => {
                this.currentTab = index;
                // A search shows every tab's matches: choosing a tab leaves the search for that tab's own list.
                this.query = '';
                this.authorTarget = '';
                this.renderContent();
                // The redraw replaced the tab that held the focus: the new one takes it, so Escape and Tab still answer.
                this.modal.querySelector(`[data-command-tab="${index}"]`)?.focus({ preventScroll: true });
            });

            tab.addEventListener('mouseenter', () => {
                if (index !== this.currentTab) {
                    tab.style.backgroundColor = 'var(--color-bg-hover)';
                }
            });

            tab.addEventListener('mouseleave', () => {
                if (index !== this.currentTab) {
                    tab.style.backgroundColor = 'var(--color-bg-input-alt)';
                }
            });

            tabBar.appendChild(tab);
        });

        // Find a command by name across every tab: the list has grown past a glance.
        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'command-picker-search rr-input';
        search.placeholder = this._text('Search commands');
        search.setAttribute('aria-label', this._text('Search commands'));
        search.value = this.query || '';
        search.style.cssText = 'margin-left: auto; width: 220px; padding: 6px 8px; font-size: 12px;';
        search.addEventListener('input', () => { this.query = search.value; this._fillCommands(contentArea); });
        search.addEventListener('keydown', e => {
            if (e.key !== 'Enter') return;
            const first = contentArea.querySelector('[data-command-pick]');
            if (first) { e.preventDefault(); first.click(); }
        });
        tabBar.appendChild(search);

        container.appendChild(tabBar);
        if(typeof IronmoonEventBlocks!=='undefined'){
            const row=document.createElement('label');row.style.cssText='display:flex;gap:10px;align-items:center;padding:0 12px 8px';
            row.textContent='筛选指令类别';
            const target=document.createElement('select');target.className='database-field-value';target.setAttribute('aria-label','筛选指令类别');
            for(const [id,name] of [['','全部'],['message','对白与选择'],['actor','当前事件与角色'],['picture','图片'],
                ['screen','镜头与画面'],['audio','声音'],['state','开关与变量'],['flow','流程'],['game','游戏互动']]){
                const option=document.createElement('option');option.value=id;option.textContent=name;target.append(option);
            }
            target.value=this.authorTarget||'';
            target.onchange=()=>{
                this.authorTarget=target.value;
                this.renderContent();
                this.modal.querySelector('[aria-label="筛选指令类别"]')?.focus({preventScroll:true});
            };
            row.append(target);container.append(row);
        }

        // Content area with columns
        const contentArea = document.createElement('div');
        contentArea.style.cssText = `
            flex: 1;
            overflow-y: auto;
            padding: 12px;
            display: flex;
            gap: 12px;
        `;

        this._fillCommands(contentArea);

        container.appendChild(contentArea);

        // Footer
        const footer = document.createElement('div');
        footer.style.cssText = `
            padding: 12px 16px;
            border-top: 1px solid var(--color-border);
            display: flex;
            justify-content: flex-end;
        `;
        footer.innerHTML = `
            <button class="cancel-btn rr-btn-secondary">${this._t('common.cancel')}</button>
        `;
        container.appendChild(footer);

        footer.querySelector('.cancel-btn').addEventListener('click', () => this.close());
    }

    /** Whether a command that belongs to a Reactor Feature is on offer in this project. */
    _available(command) {
        const controller = this.controller();
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(controller)) {
            // The upstream button is labelled 356, but its new structured
            // PluginCommandEditor emits 357. Existing MV scripts stay intact.
            const code = command.code === 356 ? 357 : command.code;
            const supported = this.ironmoonContext === 'battle'
                ? controller.ironmoonProfile?.battle_commands : controller.ironmoonProfile?.commands;
            return !command.reactor && !!supported?.includes(code)
                && (command.code !== 356 || !this.gameOperations().length);
        }
        if (!command.feature || typeof window === 'undefined' || !window.ReactorFeatures) return true;
        const system = window.reactor?.projectController?.databaseManager?.getSystem?.() || {};
        return window.ReactorFeatures.on(command.feature, system);
    }

    /** The commands a search matches, by section across every tab (English and shown names, and section names). */
    availableTabs() {
        return Object.keys(this.commandData).filter(key => this.availableColumns(key).length);
    }

    controller() {
        return this.projectController || (typeof window !== 'undefined' ? window.reactor?.projectController : null);
    }

    gameOperations() {
        const controller = this.controller();
        if (typeof IronmoonDefoldBridge === 'undefined' || !IronmoonDefoldBridge.forController(controller)
            || !controller.ironmoonProfile?.command_schema || this.ironmoonContext === 'battle') return [];
        return IronmoonDefoldBridge.commandDefinitions(controller.ironmoonProfile);
    }

    availableColumns(key) {
        let columns = this.commandData[key]?.columns || [];
        const operations=this.gameOperations();
        if(operations.length){
            if(key==='tab5')return [];
            const groups={
                tab1:[['Message',['cg_text','black_text','portrait']],['Game Progression',[]],['Flow Control',[]]],
                tab2:[['Movement',['camera','actor_action']],['Character',[]],['Picture',['picture']],['Screen',[]],
                    ['Audio & Video',['audio']],['Timing',[]],['演出段',['presentation_mark','presentation_restore','sequence_begin','sequence_end']]],
                tab3:[['Party',['grant','steal','craft','equip','unequip','recruit','dismiss']],['Actor',[]],
                    ['Scene Control',['checkpoint','menu','objective','consequence']],['Map',['time_set','time_control']],['System Settings',[]]]
            };
            if(!groups[key])return [];
            const original=Object.values(this.commandData).flatMap(tab=>tab.columns.flatMap(column=>column.sections));
            const assigned=new Set(Object.values(groups).flatMap(sections=>sections.flatMap(([,names])=>names)));
            const sections=groups[key].map(([title,names])=>({
                title,commands:[
                    ...original.filter(section=>section.title===title).flatMap(section=>section.commands),
                    ...operations.filter(command=>names.includes(command.name)&&command.name!=='picture').map(command=>({
                        name:command.text,keywords:command.name,code:357,ironmoon:command.name
                    }))
                ].filter(command=>this._available(command))
            })).filter(section=>section.commands.length);
            if(key==='tab3'){
                const rest=operations.filter(command=>!assigned.has(command.name));
                if(rest.length)sections.push({title:'游戏操作',commands:rest.map(command=>({
                    name:command.text,keywords:command.name,code:357,ironmoon:command.name
                }))});
            }
            const balanced=Array.from({length:3},()=>({sections:[],weight:0}));
            for(const section of sections){
                const column=balanced.reduce((best,next)=>next.weight<best.weight?next:best);
                column.sections.push(section);column.weight+=section.commands.length+1;
            }
            return balanced.filter(column=>column.sections.length);
        }
        if (key === 'tab5') {
            const presentation = new Set(['camera', 'picture', 'audio', 'actor_action', 'portrait',
                'cg_text', 'black_text', 'presentation_mark', 'presentation_restore', 'sequence_begin', 'sequence_end']);
            columns = [true, false].map(visual => ({ sections: [{
                title: visual ? '镜头、对白与演出' : '目标、同伴与互动',
                commands: operations.filter(command => presentation.has(command.name) === visual)
                    .map(command => ({ name: command.text, keywords: command.name, code: 357, ironmoon: command.name }))
            }] }));
        }
        return columns.map(column => ({
            sections: column.sections.map(section => ({
                ...section, commands: section.commands.filter(command => this._available(command))
            })).filter(section => section.commands.length)
        })).filter(column => column.sections.length);
    }

    matches(query) {
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return null;
        const out = [];
        const direct = command => words.every(word => (command.name + ' ' + this._commandName(command.name)
            + ' ' + (command.keywords || '')).toLowerCase().includes(word));
        const hasDirect = this.availableTabs().some(key => this.availableColumns(key).some(column =>
            column.sections.some(section => section.commands.some(direct))));
        for (const key of this.availableTabs()) {
            for (const column of this.availableColumns(key)) for (const section of column.sections) {
                const sectionText = (section.title + ' ' + this._sectionName(section.title)).toLowerCase();
                const commands = section.commands.filter(command => this._available(command)).filter(command => {
                    if (hasDirect) return direct(command);
                    const text = (command.name + ' ' + this._commandName(command.name) + ' ' + sectionText
                        + ' ' + (command.keywords || '')).toLowerCase();
                    return words.every(w => text.includes(w));
                });
                if (commands.length) out.push({ title: section.title, commands });
            }
        }
        return out;
    }

    /** The current tab's columns, or with a search, every matching command grouped by its section. */
    _fillCommands(contentArea) {
        contentArea.innerHTML = '';
        let found = this.matches(this.query);
        if(this.authorTarget){
            const groups={
                message:['Message'],actor:['Movement','Character'],picture:['Picture'],screen:['Movement','Screen','演出段'],
                audio:['Audio & Video'],state:['Game Progression'],flow:['Flow Control','Timing'],
                game:['Party','Actor','Scene Control','Map','System Settings','游戏操作']
            };
            const sections=found||this.availableTabs().flatMap(key=>this.availableColumns(key).flatMap(column=>column.sections));
            found=sections.filter(section=>groups[this.authorTarget]?.includes(section.title)).map(section=>({...section,
                commands:section.commands.filter(command=>this.authorTarget!=='screen'||section.title!=='Movement'||command.ironmoon==='camera')
                    .filter(command=>this.authorTarget!=='actor'||command.ironmoon!=='camera')
            })).filter(section=>section.commands.length);
        }
        const columns = found
            ? [0, 1, 2].map(k => ({ sections: found.filter((_, i) => i % 3 === k) })).filter(c => c.sections.length)
            : this.availableColumns(`tab${this.currentTab + 1}`);
        if (found && !found.length) {
            const none = document.createElement('div');
            none.textContent = this._text('No commands match.');
            none.style.cssText = 'color: var(--color-text-muted); font-size: 12px; padding: 8px;';
            contentArea.appendChild(none);
            return;
        }
        columns.forEach(column => {
            const columnDiv = document.createElement('div');
            columnDiv.style.cssText = `
                flex: 1;
                display: flex;
                flex-direction: column;
                gap: 12px;
            `;
            column.sections.forEach(section => columnDiv.appendChild(this.createSection(section)));
            contentArea.appendChild(columnDiv);
        });
    }

    /**
     * Create a section with commands
     */
    createSection(section) {
        const sectionDiv = document.createElement('div');
        sectionDiv.style.cssText = `
            background-color: var(--color-bg-panel);
            border-radius: 4px;
            padding: 8px;
        `;

        const title = document.createElement('div');
        title.textContent = this._sectionName(section.title);
        title.style.cssText = `
            font-weight: bold;
            font-size: 13px;
            margin-bottom: 6px;
            color: var(--color-text-strong);
        `;
        sectionDiv.appendChild(title);
        const commandsArea=document.createElement('div');
        if(section.title==='Audio & Video')commandsArea.style.cssText='display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 6px';
        sectionDiv.appendChild(commandsArea);

        section.commands.filter(command => this._available(command)).forEach(command => {
            const commandBtn = document.createElement('button');
            commandBtn.textContent = this._commandName(command.name);
            commandBtn.style.cssText = `
                width: 100%;
                padding: 4px 8px;
                margin-bottom: 3px;
                background-color: var(--color-bg-surface);
                color: var(--color-text);
                border: 1px solid var(--color-border-input);
                border-radius: 3px;
                cursor: pointer;
                font-size: 12px;
                text-align: left;
                transition: background-color 0.15s;
            `;

            commandBtn.addEventListener('mouseenter', () => {
                commandBtn.style.backgroundColor = 'var(--color-bg-hover)';
            });

            commandBtn.addEventListener('mouseleave', () => {
                commandBtn.style.backgroundColor = 'var(--color-bg-surface)';
            });

            commandBtn.dataset.commandPick = String(command.code);
            commandBtn.addEventListener('click', () => {
                const choose = this.callback;
                this.close();
                choose?.(command);
            });

            commandsArea.appendChild(commandBtn);
        });

        return sectionDiv;
    }

    /**
     * Close the modal
     */
    close() {
        if (this.modal) {
            this.modal.style.display = 'none';
            this.modal._rrModalKeys?.leave();
        }
    }
}

// Export
if (typeof module !== 'undefined' && module.exports) {
    module.exports = EventCommandPicker;
}

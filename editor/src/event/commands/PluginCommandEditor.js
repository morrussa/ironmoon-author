/**
 * PluginCommandEditor - Editor for Plugin Command event command (code 357)
 * Dynamically loads plugins from reactor_plugins.js and parses @command annotations
 */
class PluginCommandEditor {
    constructor(databaseManager, projectController) {
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.modal = null;
        this.callback = null;
        this.pluginName = '';
        this.commandName = '';
        this.commandText = ''; // Display label stored in params[2]
        this.args = {};
        this.existingArgumentCommands = [];

        // Cached plugin data
        this.availablePlugins = [];
        this.pluginCommands = {}; // pluginName -> array of command definitions
        this.selectedPlugin = null;
        this.selectedCommand = null;

        const host = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (host?.fs && host?.path) {
            this.fs = host.fs;
            this.path = host.path;
        }

        // Node.js modules for file reading (NW.js environment)
        if (!this.fs && typeof nw !== 'undefined') {
            this.fs = require('fs');
            this.path = require('path');
        }
    }

    /**
     * Show editor for a plugin command
     * @param {object} command - The command to edit (or null for new)
     * @param {function} callback - Callback when done editing
     */
    show(command, callback, context = null) {
        if(command?.code===356 || command?.code===357 && command.parameters?.[0]!=='Ironmoon'){
            RRDialog.alert('旧插件数据保留，但此编辑器只编辑已接入的游戏操作。',{kind:'warning'});return;
        }
        this.callback = callback;
        this.directCommand = context?.commandName || (command?.parameters?.[0] === 'Ironmoon' ? command.parameters[1] : null);
        this.selectedPlugin = null;
        this.selectedCommand = null;
        this.existingArgumentCommands = Array.isArray(context?.continuationCommands)
            ? context.continuationCommands.filter(row => row?.code === 657 &&
                typeof row.parameters?.[0] === 'string')
            : [];

        if (command && (command.code === 356 || command.code === 357)) {
            const params = command.parameters;
            // Classic MV-style: code 356 with only a text string (no structured command name)
            if (command.code === 356 && (params.length <= 1 || !params[1])) {
                this.classicMode = true;
                this.classicText = params[0] || '';
                this.pluginName = '';
                this.commandName = '';
                this.args = {};
            } else {
                this.classicMode = false;
                this.classicText = '';
                this.pluginName = params[0] || '';
                this.commandName = params[1] || '';
                // params[2] is the command's display label, taken from the
                // plugin's @text annotation. Keep whatever the command already
                // carries so reopening it cannot blank the label.
                this.commandText = typeof params[2] === 'string' ? params[2] : '';
                const loadedArgs = params[3] && typeof params[3] === 'object'
                    ? JSON.parse(JSON.stringify(params[3]))
                    : {};
                this.args = Object.fromEntries(Object.entries(loadedArgs).map(([key, value]) =>
                    [key, this.storedArgumentValue(value)]
                ));
            }
        } else {
            this.classicMode = false;
            this.classicText = '';
            this.pluginName = '';
            this.commandName = '';
            this.commandText = '';
            this.args = {};
        }

        if (!this.modal) {
            this.createModal();
        }

        // Show modal immediately with loading state
        this.modal.style.display = 'flex';
        this.showLoadingState();

        // Load available plugins asynchronously
        this.loadAvailablePlugins().then(() => {
            if (!command && this.directCommand) this.chooseCommand(this.directCommand);
            this.renderContent();
        }).catch(err => {
            console.error('Error loading plugins:', err);
            this.showErrorState(err);
        });
    }

    /**
     * Show loading state while plugins are being loaded
     */
    showLoadingState() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.plugin-command-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">游戏与演出操作</div>
            <button class="rr-modal-close close-btn" type="button">×</button>
        `;
        container.appendChild(header);

        header.querySelector('.close-btn').addEventListener('click', () => this.close());

        // Loading content
        const content = document.createElement('div');
        content.style.cssText = `
            padding: 40px 16px;
            display: flex;
            flex-direction: column;
            gap: 16px;
            align-items: center;
            justify-content: center;
            color: var(--color-text);
        `;
        content.innerHTML = `
            <div style="font-size: 14px;">${tt('Loading plugins...')}</div>
        `;
        container.appendChild(content);
    }

    /**
     * Show error state if plugin loading fails
     */
    showErrorState(err) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.plugin-command-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">游戏与演出操作</div>
            <button class="rr-modal-close close-btn" type="button">×</button>
        `;
        container.appendChild(header);

        header.querySelector('.close-btn').addEventListener('click', () => this.close());

        // Error content
        const content = document.createElement('div');
        content.style.cssText = `
            padding: 40px 16px;
            display: flex;
            flex-direction: column;
            gap: 16px;
            color: var(--color-danger-bright);
        `;
        const heading = document.createElement('div');
        heading.style.cssText = 'font-size: 14px; font-weight: bold;';
        heading.textContent = tt('Error loading plugins');
        const detail = document.createElement('div');
        detail.style.cssText = 'font-size: 12px; color: var(--color-text);';
        detail.textContent = tt(err.message || String(err));
        const hint = document.createElement('div');
        hint.style.cssText = 'font-size: 11px; color: var(--color-text-muted);';
        hint.textContent = '请检查作者工程的 Defold 配置和内容校验结果。';
        content.append(heading, detail, hint);
        container.appendChild(content);

        // Footer
        const footer = document.createElement('div');
        footer.className = 'rr-modal-footer';

        const closeBtn = document.createElement('button');
        closeBtn.textContent = tt('Close');
        closeBtn.className = 'rr-btn-secondary';
        closeBtn.addEventListener('click', () => this.close());

        footer.appendChild(closeBtn);
        container.appendChild(footer);
    }

    /** Load game-owned operation forms; stored events retain their 357 format. */
    async loadAvailablePlugins() {
        const project=this.projectController.getCurrentProject();
        if(!project || !IronmoonDefoldBridge.isProject(project.path))throw new Error('请先打开已连接游戏的地图工程，再选择游戏与演出操作。');
        const profile=await IronmoonDefoldBridge.inspect(project.path,true);
        if(this.projectController.getCurrentProject()!==project)return;
        this.pictureAssets=profile.picture_assets||{};
        this.soundAssets=profile.sound_assets||{};
        this.availablePlugins=[{name:'Ironmoon',status:true,description:'游戏与演出操作'}];
        this.pluginCommands={Ironmoon:IronmoonDefoldBridge.commandDefinitions(profile)};
        this.pluginName='Ironmoon';
    }

    chooseCommand(name) {
        this.commandName = name;
        this.selectedCommand = this.pluginCommands.Ironmoon.find(command => command.name === name);
        if (!this.selectedCommand) throw new Error('此操作已不在当前游戏目录中，请重新打开指令选择器。');
        this.commandText = this.selectedCommand.text;
        this.args = Object.fromEntries(this.selectedCommand.args.map(arg =>
            [arg.name, this.convertArgValue(arg.default, arg.type)]));
    }

    /**
     * Create modal structure
     */
    createModal() {
        this.modal = document.createElement('div');
        this.modal.className = 'plugin-command-editor-modal';
        this.modal.style.cssText = `
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background-color: rgba(0, 0, 0, 0.7);
            z-index: 10005;
            justify-content: center;
            align-items: center;
        `;

        const container = document.createElement('div');
        container.className = 'plugin-command-container rr-modal';
        container.style.cssText = `width: min(740px, calc(100vw - 24px)); max-height: 90vh;`;

        this.modal.appendChild(container);

        document.body.appendChild(this.modal);
    }

    /**
     * Render modal content
     */
    renderContent() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.plugin-command-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">游戏与演出操作</div>
            <button class="rr-modal-close close-btn" type="button">×</button>
        `;
        container.appendChild(header);

        header.querySelector('.close-btn').addEventListener('click', () => this.close());

        // Content
        const content = document.createElement('div');
        content.style.cssText = `
            padding: 16px;
            display: flex;
            flex-direction: column;
            gap: 16px;
            overflow-y: auto;
            flex: 1;
        `;

        // Command dropdown (only if plugin selected)
        if (this.pluginName && this.pluginCommands[this.pluginName]) {
            const commandSection = document.createElement('div');
            commandSection.style.cssText = 'display: flex; flex-direction: column; gap: 8px;';

            const commandLabel = document.createElement('div');
            commandLabel.textContent = tt('Command:');
            commandLabel.style.cssText = 'color: var(--color-text); font-size: 13px; font-weight: bold;';
            commandSection.appendChild(commandLabel);

            const commandSelect = document.createElement('select');
            commandSelect.style.cssText = `
                padding: 8px 12px;
                background-color: var(--color-bg-input);
                color: var(--color-text);
                border: 1px solid var(--color-border-input);
                border-radius: 3px;
                font-size: 13px;
                cursor: pointer;
            `;

            const commandDefaultOption = document.createElement('option');
            commandDefaultOption.value = '';
            commandDefaultOption.textContent = tt('-- Select Command --');
            commandSelect.appendChild(commandDefaultOption);

            const commands = this.pluginCommands[this.pluginName];
            for (const cmd of commands) {
                const option = document.createElement('option');
                option.value = cmd.name;
                option.textContent = cmd.text || cmd.name;
                if (cmd.name === this.commandName) {
                    option.selected = true;
                    this.selectedCommand = cmd;
                }
                commandSelect.appendChild(option);
            }

            commandSelect.addEventListener('change', (e) => {
                if (e.target.value) this.chooseCommand(e.target.value);
                else { this.commandName = ''; this.selectedCommand = null; this.args = {}; }
                this.renderContent();
            });

            commandSection.appendChild(commandSelect);
            if (!this.directCommand) content.appendChild(commandSection);
            if (this.selectedCommand) header.querySelector('.rr-modal-title').textContent = this.selectedCommand.text;

            // Command description
            if (this.selectedCommand && this.selectedCommand.desc) {
                const descSection = document.createElement('div');
                descSection.style.cssText = `
                    padding: 10px;
                    background-color: var(--color-bg-list-item);
                    border-left: 3px solid var(--color-link);
                    border-radius: 3px;
                    color: var(--color-text-muted);
                    font-size: 12px;
                    line-height: 1.4;
                `;
                descSection.textContent = this.selectedCommand.desc;
                content.appendChild(descSection);
            }

            // Argument inputs (only if command selected)
            if (this.selectedCommand && this.selectedCommand.args.length > 0) {
                const argsContainer = document.createElement('div');
                argsContainer.style.cssText = ['picture','audio'].includes(this.commandName)
                    ? 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px'
                    : 'display: flex; flex-direction: column; gap: 12px;';

                for (const arg of this.selectedCommand.args) {
                    if (typeof IronmoonDefoldBridge !== 'undefined'
                        && !IronmoonDefoldBridge.argumentVisible(arg, this.args)) continue;
                    const argSection = this.createArgumentInput(arg);
                    if(this.commandName==='picture'&&arg.name==='image')argSection.style.gridColumn='1 / -1';
                    if(this.commandName==='audio'&&arg.name==='sound')argSection.style.gridColumn='1 / -1';
                    argsContainer.appendChild(argSection);
                }

                content.appendChild(argsContainer);
            }
        }

        container.appendChild(content);

        this._appendFooter(container);
    }

    /**
     * Append OK/Cancel footer to the container
     */
    _appendFooter(container) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const footer = document.createElement('div');
        footer.className = 'rr-modal-footer';

        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = tt('Cancel');
        cancelBtn.className = 'rr-btn-secondary';
        cancelBtn.addEventListener('click', () => this.close());

        const okBtn = document.createElement('button');
        okBtn.textContent = tt('OK');
        okBtn.className = 'rr-button-primary';
        okBtn.addEventListener('click', () => this.save());

        footer.appendChild(cancelBtn);
        footer.appendChild(okBtn);
        container.appendChild(footer);
    }

    /**
     * Create input field for a command argument
     */
    complexParameterEditor() {
        return null;
    }

    pluginWidgetContext(tt) {
        const options = {
            projectController: this.projectController,
            database: this.databaseManager,
            fs: this.fs,
            path: this.path,
            tt,
            zIndex: 10010
        };
        return typeof RRPluginParamWidgets !== 'undefined' && RRPluginParamWidgets.buildContext
            ? RRPluginParamWidgets.buildContext(options)
            : options;
    }

    createArgumentInput(arg) {
        const audioPercent = this.commandName === 'audio' && ['gain', 'pan', 'speed'].includes(arg.name);
        if (audioPercent) {
            const captions = {gain:'音量（%）', pan:'声像（-100 左／100 右）', speed:'音高／播放速度（%）'};
            arg = {...arg, text:captions[arg.name], min:arg.name === 'pan' ? -100 : arg.name === 'speed' ? 10 : 0,
                max:arg.name === 'speed' ? 400 : 100, decimals:3};
        }
        if(this.commandName==='picture'){
            const captions={slot:'图片编号',x:'中心 X（像素，左起）',y:'中心 Y（像素，上起）',
                width:'宽度（像素）',height:'高度（像素）',opacity:'不透明度（0–255）'};
            if(captions[arg.name])arg={...arg,text:captions[arg.name]};
        }
        if(this.commandName==='consequence'&&arg.name==='effect_id'){
            const effects=this.databaseManager.getSystem?.()?.ironmoonWorld?.effects||[];
            const visible=effects.filter(e=>!e.retired||e.id===this.args.effect_id);
            arg={...arg,type:'select',values:visible.map(e=>e.id),options:visible.map(e=>e.name)};
        }
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.style.cssText = 'display: flex; flex-direction: column; gap: 6px;';

        const label = document.createElement('div');
        label.style.cssText = 'color: var(--color-text); font-size: 12px; font-weight: bold;';
        label.textContent = arg.text || arg.name;

        if (arg.desc) {
            const desc = document.createElement('div');
            desc.style.cssText = 'color: var(--color-text-muted); font-size: 11px; margin-top: 2px;';
            desc.textContent = arg.desc;
            label.appendChild(desc);
        }

        section.appendChild(label);

        let input;
        const argType = String(arg.type || 'string');
        const rawValue = this.args[arg.name] !== undefined ? this.args[arg.name] : arg.default;
        const currentValue = ['boolean', 'number'].includes(argType)
            ? this.convertArgValue(rawValue, argType)
            : rawValue;
        // What is shown is what is saved: an argument the stored command lacked is written with the default on screen.
        if (['boolean', 'number'].includes(argType) || this.args[arg.name] === undefined) this.args[arg.name] = currentValue;

        if (arg.name === 'target' && ['camera', 'actor_action'].includes(this.commandName)
            && typeof IronmoonDefoldBridge !== 'undefined') {
            const target = String(currentValue || 'player');
            this.args[arg.name] = target;
            const choices = IronmoonDefoldBridge.targetChoices(this.projectController, target);
            input = document.createElement('select');
            input.className = 'database-field-value';
            input.setAttribute('aria-label', '目标角色');
            for (const [value, text] of choices) {
                const option = document.createElement('option');
                option.value = value; option.textContent = text;
                input.appendChild(option);
            }
            input.value = target;
            input.addEventListener('change', () => { this.args[arg.name] = input.value; });
            section.appendChild(input);
            return section;
        }

        if (this.pluginName === 'Ironmoon' && argType === 'boolean') {
            input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = String(currentValue) === 'true';
            input.setAttribute('aria-label', arg.text || arg.name);
            input.addEventListener('change', () => { this.args[arg.name] = String(input.checked); });
            label.insertBefore(input, label.firstChild);
            label.style.cssText += 'display:flex;align-items:center;gap:8px;';
            return section;
        }
        if (this.pluginName === 'Ironmoon' && argType === 'select') {
            input = document.createElement('select');
            input.className = 'database-field-value';
            input.setAttribute('aria-label', arg.text || arg.name);
            const values = arg.values || [], names = arg.options || [];
            for (const [index, value] of values.entries()) {
                const option = document.createElement('option');
                option.value = value; option.textContent = names[index] || value;
                input.appendChild(option);
            }
            if (!values.includes(String(currentValue ?? ''))) {
                const option = document.createElement('option');
                option.value = String(currentValue ?? '');
                option.textContent = currentValue ? `未支持的旧值：${currentValue}` : '请选择';
                input.insertBefore(option, input.firstChild);
            }
            input.value = String(currentValue ?? '');
            input.addEventListener('change', () => {
                this.args[arg.name] = input.value;
                if(arg.name==='image'&&this.commandName==='picture'){
                    this.resizePictureOnLoad=input.value;
                }
                if(arg.name==='image'||arg.name==='cg')this.renderContent();
                if (this.selectedCommand?.args.some(field => field.visible_when?.[arg.name])) this.renderContent();
            });
            section.appendChild(input);
            if((this.commandName==='picture'&&arg.name==='image')||(this.commandName==='cg_text'&&arg.name==='cg'))
                this.appendPicturePreview(section,String(currentValue||''));
            if(this.commandName==='audio'&&arg.name==='sound'){
                const browse=document.createElement('button');browse.type='button';browse.className='rr-btn-secondary';
                browse.textContent='选择并试听…';browse.onclick=()=>this.choosePresentationSound(arg);
                section.appendChild(browse);
            }
            return section;
        }

        const choiceWidget = typeof RRPluginParamWidgets !== 'undefined'
            ? RRPluginParamWidgets.create({
                schema: arg,
                value: currentValue,
                onChange: newValue => { this.args[arg.name] = newValue; },
                context: this.pluginWidgetContext(tt)
            })
            : null;
        if (choiceWidget) {
            section.appendChild(choiceWidget);
            return section;
        }

        if (argType.includes('struct<') || argType.includes('[]')) {
            const row = document.createElement('div');
            row.className = 'plugin-command-complex-argument';
            row.style.cssText = 'display:flex;gap:6px;align-items:center;min-width:0;';
            const rawInput = document.createElement('input');
            rawInput.type = 'text';
            rawInput.value = String(currentValue ?? '');
            rawInput.style.cssText = 'flex:1;min-width:0;padding:6px 10px;background-color:var(--color-bg-input);color:var(--color-text);border:1px solid var(--color-border-input);border-radius:3px;font-size:12px;';
            rawInput.addEventListener('input', event => {
                this.args[arg.name] = event.target.value;
            });
            const editButton = document.createElement('button');
            editButton.type = 'button';
            editButton.className = 'rr-btn-browse plugin-command-complex-edit';
            editButton.textContent = tt('Edit...');
            editButton.addEventListener('click', () => {
                const editor = this.complexParameterEditor();
                if (!editor) {
                    console.error('PluginManager is unavailable for complex command arguments.');
                    return;
                }
                editor.showComplexParameterEditor({
                    key: arg.name,
                    value: this.args[arg.name] ?? rawInput.value,
                    schema: arg,
                    structDefinitions: this.selectedCommand?.structDefinitions || {},
                    onCommit: serialized => {
                        const stored = String(serialized ?? '');
                        this.args[arg.name] = stored;
                        rawInput.value = stored;
                    }
                });
            });
            row.appendChild(rawInput);
            row.appendChild(editButton);
            section.appendChild(row);
            return section;
        }

        switch (arg.type) {
            case 'boolean':
                input = document.createElement('select');
                input.style.cssText = `
                    padding: 6px 10px;
                    background-color: var(--color-bg-input);
                    color: var(--color-text);
                    border: 1px solid var(--color-border-input);
                    border-radius: 3px;
                    font-size: 12px;
                    cursor: pointer;
                `;

                const trueOption = document.createElement('option');
                trueOption.value = 'true';
                trueOption.textContent = arg.on ?? tt('True');
                trueOption.selected = currentValue === 'true' || currentValue === true;

                const falseOption = document.createElement('option');
                falseOption.value = 'false';
                falseOption.textContent = arg.off ?? tt('False');
                falseOption.selected = currentValue === 'false' || currentValue === false;

                input.appendChild(trueOption);
                input.appendChild(falseOption);

                input.addEventListener('change', (e) => {
                    this.args[arg.name] = e.target.value;
                });
                break;

            case 'number':
                input = document.createElement('input');
                input.type = 'number';
                const screenHeight=this.projectController?.ironmoonProfile?.capabilities?.screen_height||832;
                const displayed=audioPercent ? Number(currentValue)*100 : this.commandName==='picture'&&arg.name==='y'?screenHeight-Number(currentValue):
                    this.commandName==='picture'&&arg.name==='opacity'?Math.round(Number(currentValue)*255):currentValue;
                input.value = String(displayed ?? '') || '0';
                if (arg.min !== null) input.min = arg.min;
                if (arg.max !== null) input.max = arg.max;
                if (arg.decimals !== null) input.step = Math.pow(10, -parseInt(arg.decimals));
                input.style.cssText = `
                    padding: 6px 10px;
                    background-color: var(--color-bg-input);
                    color: var(--color-text);
                    border: 1px solid var(--color-border-input);
                    border-radius: 3px;
                    font-size: 12px;
                `;
                input.addEventListener('input', (e) => {
                    this.args[arg.name] = audioPercent ? String(Number(e.target.value)/100) : this.commandName==='picture'&&arg.name==='y'?String(screenHeight-Number(e.target.value)):
                        this.commandName==='picture'&&arg.name==='opacity'?String(Number(e.target.value)/255):e.target.value;
                });
                break;

            case 'note':
            case 'multiline_string':
                input = document.createElement('textarea');
                input.rows = 5;
                input.value = String(currentValue ?? '');
                input.style.cssText = `
                    min-height: 88px;
                    padding: 6px 10px;
                    background-color: var(--color-bg-input);
                    color: var(--color-text);
                    border: 1px solid var(--color-border-input);
                    border-radius: 3px;
                    box-sizing: border-box;
                    font-size: 12px;
                    line-height: 1.4;
                    resize: vertical;
                    width: 100%;
                `;
                input.addEventListener('input', event => {
                    this.args[arg.name] = event.target.value;
                });
                break;

            case 'icon': {
                const project = this.projectController && this.projectController.getCurrentProject
                    ? this.projectController.getCurrentProject() : null;
                const iconSetPath = project && project.path && window.RRIconPicker
                    ? window.RRIconPicker.iconSetPathFor(project.path) : null;
                if (!window.RRIconPicker) {
                    input = document.createElement('input');
                    input.type = 'text';
                    input.value = currentValue || '';
                    input.addEventListener('input', (e) => { this.args[arg.name] = e.target.value; });
                    break;
                }
                section.appendChild(window.RRIconPicker.createField({
                    value: currentValue,
                    iconSetPath,
                    onChange: newValue => { this.args[arg.name] = newValue; },
                    inputStyle: 'padding:6px 10px;background-color:var(--color-bg-input);color:var(--color-text);border:1px solid var(--color-border-input);border-radius:3px;font-size:12px;',
                    zIndex: 10010
                }));
                return section;
            }

            case 'file': {
                // File picker with browse button
                const fileRow = document.createElement('div');
                fileRow.style.cssText = 'display: flex; gap: 6px; align-items: center;';

                input = document.createElement('input');
                input.type = 'text';
                input.value = currentValue || '';
                input.style.cssText = `
                    padding: 6px 10px;
                    background-color: var(--color-bg-input);
                    color: var(--color-text);
                    border: 1px solid var(--color-border-input);
                    border-radius: 3px;
                    font-size: 12px;
                    flex: 1;
                `;
                input.addEventListener('input', (e) => {
                    this.args[arg.name] = e.target.value;
                });

                const browseBtn = document.createElement('button');
                browseBtn.textContent = tt('Browse...');
                browseBtn.className = 'rr-btn-browse';
                browseBtn.addEventListener('click', () => {
                    if (!this.showAudioPicker(arg, input)) this.showFilePicker(arg, input);
                });

                fileRow.appendChild(input);
                fileRow.appendChild(browseBtn);

                section.appendChild(fileRow);
                return section;
            }

            default: // string
                input = document.createElement('input');
                input.type = 'text';
                input.value = String(currentValue ?? '');
                input.style.cssText = `
                    padding: 6px 10px;
                    background-color: var(--color-bg-input);
                    color: var(--color-text);
                    border: 1px solid var(--color-border-input);
                    border-radius: 3px;
                    font-size: 12px;
                `;
                input.addEventListener('input', (e) => {
                    this.args[arg.name] = e.target.value;
                });
                break;
        }

        section.appendChild(input);
        if (this.commandName === 'camera' && this.args.mode === 'pan' && arg.name === 'y')
            this.appendCameraPositionPicker(section);
        return section;
    }

    appendCameraPositionPicker(section) {
        const controller = this.projectController;
        const tilemap = controller.getTilemapManager?.() || controller.tilemapManager;
        const mapName = () => controller.getCurrentProject()?.maps?.find(map => map?.id === tilemap?.currentMap?.id)?.name
            || `地图 ${tilemap?.currentMap?.id || ''}`;
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'rr-btn-secondary';
        button.textContent = '在当前地图选择位置…';
        button.disabled = !tilemap?.currentMap;
        button.title = tilemap?.currentMap ? mapName() : '请先打开要设置镜头的地图';
        button.onclick = () => {
            const map = tilemap.currentMap, args = this.args, project = controller.getCurrentProject();
            const pickerController = Object.assign(Object.create(controller), {tilemapManager:tilemap});
            const picker = new TransferPlayerEditor(this.databaseManager, pickerController);
            picker.showMapPicker({
                title: `选择镜头位置 · ${mapName()}`,
                thisMapOnly:true, mapId:map.id, x:Number(args.x) || 0, y:Number(args.y) || 0,
                onConfirm: location => {
                    if (this.args !== args || controller.getCurrentProject() !== project || tilemap.currentMap !== map) return;
                    args.x = String(location.x); args.y = String(location.y);
                    this.renderContent();
                }
            });
        };
        section.appendChild(button);
    }

    presentationSoundFiles(arg) {
        const project = this.projectController.getCurrentProject();
        if (!project) return [];
        const fs = require('fs'), path = require('path');
        const roots = {author:project.path, game:IronmoonDefoldBridge.readConfig(project.path).defoldRoot};
        return (arg.values || []).flatMap((id, index) => {
            const asset = this.soundAssets?.[id];
            if (!asset?.source || !roots[asset.scope]) return [];
            try {
                const root = fs.realpathSync(roots[asset.scope]);
                const file = fs.realpathSync(path.resolve(root, asset.source.replace(/^[/\\]+/, '')));
                const relative = path.relative(root, file);
                if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
                    || !fs.statSync(file).isFile() || !/\.(wav|ogg)$/i.test(file)) return [];
                return [{name:id, absolutePath:file,
                    label:`${asset.scope === 'author' ? '作者资源' : '游戏资源'} · ${arg.options[index] || id}`}];
            } catch (_) { return []; }
        });
    }

    choosePresentationSound(arg) {
        const files = this.presentationSoundFiles(arg);
        if (!files.length) {
            RRDialog.alert('没有可试听的声音文件，请检查声音资源。', {kind:'warning'});
            return;
        }
        const args = this.args, project = this.projectController.getCurrentProject();
        const levels = {volume:Number(args.gain ?? 1)*100, pitch:Number(args.speed ?? 1)*100, pan:Number(args.pan ?? 0)*100};
        RRAudioPickerModal.open({
            title:'选择声音并试听', files, selected:args.sound || '', levels, allowNone:false,
            pitchRange:[10,400], loopDefault:String(args.loop)==='true', zIndex:10010,
            onOk: result => {
                if (this.args !== args || this.projectController.getCurrentProject() !== project
                    || !files.some(file => file.name === result.name)) return;
                args.sound = result.name;
                for (const [field, level] of [['gain','volume'],['speed','pitch'],['pan','pan']])
                    if (result[level] !== levels[level]) args[field] = String(result[level]/100);
                this.renderContent();
            }
        });
    }

    appendPicturePreview(section,id) {
        const asset=this.pictureAssets?.[id];
        if(!asset?.source)return;
        const project=this.projectController.getCurrentProject();
        const root=asset.scope==='author'?project.path:IronmoonDefoldBridge.readConfig(project.path).defoldRoot;
        const path=require('path'),fs=require('fs');
        const source=asset.source.replace(/^[/\\]+/,'');
        const file=path.resolve(root,source),relative=path.relative(path.resolve(root),file);
        if(relative.startsWith('..')||path.isAbsolute(relative)||!fs.existsSync(file))return;
        const preview=document.createElement('div');preview.style.cssText='display:flex;align-items:center;gap:12px';
        const image=document.createElement('img');image.alt='所选图片';image.style.cssText='width:112px;height:100px;object-fit:contain;background:repeating-conic-gradient(#303030 0% 25%,#383838 0% 50%) 0/16px 16px;border:1px solid var(--color-border)';
        const info=document.createElement('div');info.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center';
        const dimensions=document.createElement('span');dimensions.style.fontSize='12px';info.append(dimensions);
        image.onload=()=>{
            asset.width=image.naturalWidth;asset.height=image.naturalHeight;
            dimensions.textContent=`${asset.width} × ${asset.height} 像素`;
            if(this.resizePictureOnLoad===id&&this.args.image===id&&section.isConnected){
                this.resizePictureOnLoad=null;
                this.args.width=String(asset.width);this.args.height=String(asset.height);this.renderContent();
            }
        };
        image.src=RRAssetFiles.toUrl(file);
        if(this.commandName==='picture'){
            for(const [label,fit] of [['原图尺寸',false],['适配画面',true]]){
                const button=document.createElement('button');button.type='button';button.className='rr-btn-secondary';button.textContent=label;
                button.onclick=()=>{
                    const width=asset.width||image.naturalWidth,height=asset.height||image.naturalHeight;
                    if(!width||!height)return;
                    const screen=this.projectController.ironmoonProfile?.capabilities||{};
                    const factor=fit?Math.min((screen.screen_width||1280)/width,(screen.screen_height||832)/height):1;
                    this.args.width=String(Math.round(width*factor));this.args.height=String(Math.round(height*factor));
                    this.renderContent();
                };info.append(button);
            }
        }
        preview.append(image,info);section.append(preview);
    }

    /**
     * Convert argument value based on type
     */
    convertArgValue(value, type) {
        if (value === null || value === undefined || value === '') {
            if (type === 'boolean') return 'false';
            if (type === 'number') return '0';
        }
        return String(value ?? '');
    }

    /**
     * `@type file` under `@dir audio/...` opens the shared audio picker so
     * the argument can be auditioned. Returns false when the argument is
     * not an audio one, so the generic file picker handles it.
     */
    showAudioPicker(arg, inputElement) {
        if (typeof RRAudioPickerModal === 'undefined') return false;
        if (!/^\.?[\\/]?audio([\\/]|$)/i.test(String(arg.dir || '').trim())) return false;
        const currentProject = this.projectController.getCurrentProject();
        if (!currentProject || !currentProject.path) return false;
        let files = [];
        try {
            const browseDir = this.path.join(currentProject.path, arg.dir);
            if (this.fs.existsSync(browseDir)) {
                files = RRAssetFiles.listUnique(browseDir, RRAssetFiles.AUDIO_EXTENSIONS);
            }
        } catch (e) {
            console.warn('Could not scan directory:', arg.dir, e);
        }
        const folder = String(arg.dir).match(/audio[\\/]+([A-Za-z]+)/);
        const folderName = folder ? folder[1].toLowerCase() : '';
        RRAudioPickerModal.open({
            title: 'Select Audio File',
            folderLabel: folder ? folder[1].toUpperCase() : '',
            files,
            selected: inputElement.value || '',
            levels: null,
            previewLevels: { volume: 90, pitch: 100, pan: 0 },
            loopDefault: ['bgm', 'bgs', 'me'].includes(folderName),
            zIndex: 10010,
            onOk: result => {
                inputElement.value = result.name;
                this.args[arg.name] = result.name;
            }
        });
        return true;
    }

    /**
     * Show file picker for @type file arguments
     */
    showFilePicker(arg, inputElement) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const currentProject = this.projectController.getCurrentProject();
        if (!currentProject || !currentProject.path) return;

        // Determine directory to browse - use @dir if specified, otherwise project root
        let browseDir;
        if (arg.dir) {
            browseDir = this.path.join(currentProject.path, arg.dir);
        } else {
            browseDir = currentProject.path;
        }

        if (!this.fs.existsSync(browseDir)) {
            RRDialog.alert(tt('Directory not found:') + ' ' + (arg.dir || browseDir), { title: tt('Select File'), kind: 'warning' });
            return;
        }

        // Only the kinds of file the argument's folder holds: an image folder
        // lists images, an audio folder audio, movies videos; a folder that
        // says nothing (or none at all) lists every kind.
        const files = RRAssetFiles.listNames(browseDir, PluginCommandEditor.extensionsForDir(arg.dir),
            { recursive: Boolean(arg.dir) });

        if (files.length === 0) {
            RRDialog.alert(tt('No files found in:') + ' ' + (arg.dir || browseDir), { title: tt('Select File') });
            return;
        }

        // Build picker modal
        const picker = document.createElement('div');
        picker.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100%; height: 100%;
            background-color: rgba(0, 0, 0, 0.8); z-index: 10008;
            display: flex; justify-content: center; align-items: center;
        `;

        const container = document.createElement('div');
        container.className = 'rr-modal';
        container.style.cssText = `width: min(500px, calc(100vw - 24px)); max-height: 70vh;`;

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">${tt('Select File')}${arg.dir ? ' — ' + arg.dir : ''}</div>
            <button class="close-picker" style="background: none; border: none; color: var(--color-text-strong); font-size: 20px; cursor: pointer;">×</button>
        `;

        // Search bar
        const searchBox = document.createElement('input');
        searchBox.type = 'text';
        searchBox.placeholder = tt('Search files...');
        searchBox.style.cssText = `
            margin: 8px 16px; padding: 8px 12px; background-color: var(--color-bg-input); color: var(--color-text);
            border: 1px solid var(--color-border-input); border-radius: 3px; font-size: 13px;
        `;

        // File list
        const listContainer = document.createElement('div');
        listContainer.style.cssText = 'flex: 1; overflow-y: auto; padding: 8px;';

        let selectedFile = inputElement.value || '';

        const renderList = (filter = '') => {
            listContainer.innerHTML = '';
            const lowerFilter = filter.toLowerCase();
            const filtered = files.filter(f => f.toLowerCase().includes(lowerFilter));

            // Add "(None)" option
            const noneItem = document.createElement('div');
            noneItem.textContent = tt('(None)');
            const isNoneSelected = !selectedFile;
            noneItem.style.cssText = `
                padding: 8px 12px; margin-bottom: 2px; cursor: pointer; font-size: 12px; border-radius: 3px;
                background-color: ${isNoneSelected ? 'var(--color-accent)' : 'var(--color-bg-input)'};
                color: ${isNoneSelected ? 'var(--color-bg-deep)' : 'var(--color-text-muted)'}; font-style: italic;
            `;
            noneItem.addEventListener('click', () => { selectedFile = ''; renderList(filter); });
            noneItem.addEventListener('dblclick', () => { selectAndClose(''); });
            listContainer.appendChild(noneItem);

            for (const file of filtered) {
                const item = document.createElement('div');
                item.textContent = file;
                const isSelected = file === selectedFile;
                item.style.cssText = `
                    padding: 8px 12px; margin-bottom: 2px; cursor: pointer; font-size: 12px; border-radius: 3px;
                    background-color: ${isSelected ? 'var(--color-accent)' : 'var(--color-bg-input)'};
                    color: ${isSelected ? 'var(--color-bg-deep)' : 'var(--color-text)'};
                `;
                item.addEventListener('mouseenter', () => { if (file !== selectedFile) item.style.backgroundColor = 'var(--color-bg-hover)'; });
                item.addEventListener('mouseleave', () => { if (file !== selectedFile) item.style.backgroundColor = 'var(--color-bg-input)'; });
                item.addEventListener('click', () => { selectedFile = file; renderList(filter); });
                item.addEventListener('dblclick', () => { selectAndClose(file); });
                listContainer.appendChild(item);
            }
        };

        searchBox.addEventListener('input', (e) => renderList(e.target.value));

        const selectAndClose = (file) => {
            inputElement.value = file;
            this.args[arg.name] = file;
            picker.remove();
        };

        // Footer
        const footer = document.createElement('div');
        footer.className = 'rr-modal-footer';

        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = tt('Cancel');
        cancelBtn.className = 'rr-btn-secondary';
        cancelBtn.addEventListener('click', () => picker.remove());

        const okBtn = document.createElement('button');
        okBtn.textContent = tt('OK');
        okBtn.className = 'rr-button-primary';
        okBtn.addEventListener('click', () => selectAndClose(selectedFile));

        footer.appendChild(cancelBtn);
        footer.appendChild(okBtn);

        container.appendChild(header);
        container.appendChild(searchBox);
        container.appendChild(listContainer);
        container.appendChild(footer);
        picker.appendChild(container);

        header.querySelector('.close-picker').addEventListener('click', () => picker.remove());

        document.body.appendChild(picker);
        renderList();
        setTimeout(() => searchBox.focus(), 100);
    }

    /**
     * Build command from current data
     */
    /**
     * The label shown for this command in the event list. The plugin's own
     * @text annotation wins, since the user may have picked a different command
     * than the one that was loaded; the label already on the command is the
     * fallback for plugins whose source is missing or unannotated.
     */
    displayLabel() {
        const annotated = this.selectedCommand && this.selectedCommand.name === this.commandName
            ? this.selectedCommand.text
            : '';
        return annotated || this.commandText || '';
    }

    storedArgumentValue(value) {
        if (Array.isArray(value) || (value && typeof value === 'object')) {
            return JSON.stringify(value);
        }
        return String(value ?? '');
    }

    readableArgumentValue(arg, value) {
        const choiceLabel = (schema, stored) => {
            const options = Array.isArray(schema.options) ? schema.options : [];
            const values = Array.isArray(schema.values) ? schema.values : [];
            const index = options.findIndex((option, i) =>
                String(i in values ? values[i] : option) === stored);
            if (index >= 0 && options[index]) return options[index];
            if (schema.type === 'boolean') {
                if (stored === 'true' && schema.on) return schema.on;
                if (stored === 'false' && schema.off) return schema.off;
            }
            return stored;
        };

        const stored = this.storedArgumentValue(value);
        if (String(arg.type || '').endsWith('[]')) {
            try {
                const values = JSON.parse(stored);
                if (Array.isArray(values)) {
                    const scalar = { ...arg, type: String(arg.type).slice(0, -2) };
                    return values.map(item => choiceLabel(scalar, String(item ?? ''))).join(', ');
                }
            } catch (_error) {
                // Keep malformed authored text visible rather than replacing it.
            }
        }
        return choiceLabel(arg, stored);
    }

    buildCommand() {
        if (this.classicMode) {
            return [{
                code: 356,
                indent: 0,
                parameters: [this.classicText]
            }];
        }
        const args = {};
        for (const [key, value] of Object.entries(this.args || {})) {
            args[key] = this.storedArgumentValue(value);
        }
        const commands = [{
            code: 357,
            indent: 0,
            parameters: [
                this.pluginName,
                this.commandName,
                this.displayLabel(),
                args
            ]
        }];

        const definition = this.selectedCommand?.name === this.commandName
            ? this.selectedCommand : null;
        if (definition) {
            const knownPrefixes = new Set();
            for (const arg of definition.args || []) {
                const prefix = `${arg.text || arg.name} = `;
                knownPrefixes.add(prefix);
                const value = args[arg.name] ?? '';
                if (value === '') continue;
                commands.push({
                    code: 657,
                    indent: 0,
                    parameters: [`${prefix}${this.readableArgumentValue(arg, value)}`]
                });
            }
            for (const row of this.existingArgumentCommands) {
                const text = row.parameters[0];
                if ([...knownPrefixes].some(prefix => text.startsWith(prefix))) continue;
                commands.push({ code: 657, indent: 0, parameters: [text] });
            }
        } else {
            for (const row of this.existingArgumentCommands) {
                commands.push({ code: 657, indent: 0, parameters: [row.parameters[0]] });
            }
        }
        return commands;
    }

    /**
     * Save and return command
     */
    save() {
        if(this.commandName==='consequence'&&!this.databaseManager.getSystem?.()?.ironmoonWorld?.effects?.some(e=>e.id===this.args.effect_id)){
            RRDialog.alert('请选择已定义的后果；可在「世界状态与剧情 → 编辑世界定义」建立。');return;
        }
        if (this.callback) {
            this.callback(this.buildCommand());
        }
        this.close();
    }

    /**
     * Close modal
     */
    close() {
        if (this.modal) {
            this.modal.style.display = 'none';
        }
    }
}

// Export
/** The file extensions a plugin argument's `@dir` folder can hold. */
PluginCommandEditor.extensionsForDir = function(dir) {
    const folder = String(dir || '').trim().replace(/^\.?[\\/]+/, '').replace(/[\\/]+$/, '').toLowerCase();
    const root = folder.split(/[\\/]/)[0];
    const images = RRAssetFiles.IMAGE_EXTENSIONS || ['.png', '.jpg', '.jpeg', '.webp'];
    const audio = RRAssetFiles.AUDIO_EXTENSIONS || ['.ogg', '.mp3', '.wav', '.flac', '.m4a'];
    if (root === 'img') return images.slice();
    if (root === 'audio') return audio.slice();
    if (root === 'movies') return ['.webm', '.mp4'];
    if (root === 'fonts') return ['.woff', '.woff2', '.ttf', '.otf'];
    if (root === 'effects') return ['.efkefc'];
    return [...images, '.bmp', ...audio, '.webm', '.mp4'];
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = PluginCommandEditor;
}

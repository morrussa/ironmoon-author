/**
 * ShowChoicesCommandEditor - Editor for Show Choices event command (code 102)
 */
class ShowChoicesCommandEditor {
    constructor(databaseManager, projectController) {
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.modal = null;
        this.callback = null;
        this.choices = ['', '', '', '']; // Up to 6 choices, start with 4
        this.cancelType = 1; // -2=branch, -1=disallow, 0-5=choice index (the interpreter's reading)
        this.defaultType = 0; // -1=none, 0-5=choice index
        this.positionType = 2; // 0=left, 1=middle, 2=right
        this.background = 0; // 0=window, 1=dim, 2=transparent
    }

    /**
     * Show editor for a choices command
     * @param {object} command - The command to edit (or null for new)
     * @param {function} callback - Callback when done editing
     */
    show(command, callback, options, hooks) {
        this.callback = callback;
        this.hooks = hooks || null;
        this.saving = false;

        if (command && command.code === 102) {
            this.parseCommand(command);
        } else {
            this.resetToDefaults();
        }

        if (!this.modal) {
            this.createModal();
        }

        this.renderContent();
        this.modal.style.display = 'flex';
    }

    /**
     * Parse existing choices command
     */
    parseCommand(command) {
        const params = command.parameters;
        this.choices = params[0] ? [...params[0]] : ['', ''];
        this.cancelType = params[1] !== undefined ? params[1] : 1;
        // A cancel at or past the number of choices is Branch to the interpreter (older projects store it that way):
        // read as a choice index it showed "Choice 3", and OK turned it to Disallow and dropped the When Cancel body.
        if (this.cancelType >= this.choices.length) this.cancelType = -2;
        this.defaultType = params[2] !== undefined ? params[2] : 0;
        this.positionType = params[3] !== undefined ? params[3] : 2;
        this.background = params[4] !== undefined ? params[4] : 0;

        // Two rows to type in at least; a blank last row is not written back.
        while (this.choices.length < 2) {
            this.choices.push('');
        }
    }

    /**
     * Reset to default values
     */
    resetToDefaults() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        this.choices = [tt('Choice 1'), tt('Choice 2'), '', ''];
        this.cancelType = 1;
        this.defaultType = 0;
        this.positionType = 2;
        this.background = 0;
    }

    /**
     * Create modal structure
     */
    createModal() {
        this.modal = document.createElement('div');
        this.modal.className = 'choices-command-editor-modal';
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
        container.className = 'choices-command-container rr-modal';
        container.style.cssText = `width: min(600px, calc(100vw - 24px)); max-height: 92vh;`;

        this.modal.appendChild(container);

        this.modal.addEventListener('click', (e) => {
            // A click on the backdrop no longer closes the dialog: an accidental
            // click beside it must never cost in-progress work. Close deliberately.
        });

        document.body.appendChild(this.modal);
    }

    /**
     * Render modal content
     */
    renderContent() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.choices-command-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">${tt('Show Choices')}</div>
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
            gap: 12px;
            overflow-y: auto;
            min-height: 0;
        `;

        // Choices section
        content.appendChild(this.createChoicesSection());

        // Settings section
        content.appendChild(this.createSettingsSection());
        const error = document.createElement('p');
        error.className = 'choice-target-error';
        error.setAttribute('role', 'alert');
        error.style.cssText = 'color:var(--color-error, #ff8080);margin:0;';
        content.appendChild(error);

        container.appendChild(content);

        // Footer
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
        this.refreshChoiceTargets();
    }

    /**
     * Create choices input section
     */
    createChoicesSection() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.style.cssText = 'display: flex; flex-direction: column; gap: 8px;';

        const label = document.createElement('div');
        label.textContent = tt('Choices:');
        label.style.cssText = 'font-weight: bold; font-size: 13px; color: var(--color-text);';
        section.appendChild(label);

        // Create input for each choice (up to 6)
        for (let i = 0; i < 6; i++) {
            const row = document.createElement('div');
            row.style.cssText = 'display: flex; align-items: center; gap: 8px;';

            const choiceLabel = document.createElement('span');
            choiceLabel.textContent = `${i + 1}:`;
            choiceLabel.style.cssText = 'color: var(--color-text-muted); min-width: 20px;';

            const input = document.createElement('input');
            input.type = 'text';
            input.className = `choice-input-${i}`;
            input.value = this.choices[i] || '';
            input.placeholder = i < 1 ? tt('Required') : tt('Optional');
            input.style.cssText = `
                flex: 1;
                padding: 6px 10px;
                background-color: var(--color-bg-input);
                color: var(--color-text);
                border: 1px solid var(--color-border-input);
                border-radius: 3px;
                font-size: 12px;
            `;
            input.addEventListener('input', (e) => {
                this.choices[i] = e.target.value;
                this.refreshChoiceTargets();
            });

            row.appendChild(choiceLabel);
            row.appendChild(input);
            section.appendChild(row);
        }

        return section;
    }

    /**
     * Create settings section
     */
    createSettingsSection() {
        const t = text => window.I18n ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.style.cssText = `
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 12px;
            padding-top: 12px;
            border-top: 1px solid var(--color-border);
        `;

        // Cancel dropdown
        const cancelGroup = document.createElement('div');
        cancelGroup.style.cssText = 'display: flex; flex-direction: column; gap: 4px;';

        const cancelLabel = document.createElement('label');
        cancelLabel.textContent = t('When Cancel:');
        cancelLabel.style.cssText = 'color: var(--color-text); font-size: 12px;';

        const cancelSelect = document.createElement('select');
        cancelSelect.className = 'cancel-select';
        cancelSelect.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
        `;
        this.fillChoiceTargets(cancelSelect, this.cancelType, [[-2, t('Branch')], [-1, t('Disallow')]]);
        cancelSelect.addEventListener('change', (e) => {
            this.cancelType = parseInt(e.target.value);
            this.refreshChoiceTargets();
        });

        cancelGroup.appendChild(cancelLabel);
        cancelGroup.appendChild(cancelSelect);

        // Default dropdown
        const defaultGroup = document.createElement('div');
        defaultGroup.style.cssText = 'display: flex; flex-direction: column; gap: 4px;';

        const defaultLabel = document.createElement('label');
        defaultLabel.textContent = t('Default:');
        defaultLabel.style.cssText = 'color: var(--color-text); font-size: 12px;';

        const defaultSelect = document.createElement('select');
        defaultSelect.className = 'default-select';
        defaultSelect.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
        `;
        this.fillChoiceTargets(defaultSelect, this.defaultType, [[-1, t('None')]]);
        defaultSelect.addEventListener('change', (e) => {
            this.defaultType = parseInt(e.target.value);
            this.refreshChoiceTargets();
        });

        defaultGroup.appendChild(defaultLabel);
        defaultGroup.appendChild(defaultSelect);

        section.appendChild(cancelGroup);
        section.appendChild(defaultGroup);
        if (globalThis.IronmoonAuthoring) {
            const layout = document.createElement('p');
            layout.style.cssText = 'grid-column: 1 / -1; color: var(--color-text-muted); margin: 0;';
            layout.textContent = '选项显示在游戏底部面板，使用游戏的统一样式。';
            section.appendChild(layout);
            if (this.positionType !== 2 || this.background !== 0) {
                layout.textContent += ' 此旧指令包含未支持的布局设置，尚未改动。';
                const reset = document.createElement('button');
                reset.type = 'button';
                reset.className = 'rr-btn-secondary';
                reset.textContent = '改用游戏布局';
                reset.addEventListener('click', () => {
                    this.positionType = 2;
                    this.background = 0;
                    this.renderContent();
                });
                section.appendChild(reset);
            }
            return section;
        }

        // Window Position dropdown
        const posGroup = document.createElement('div');
        posGroup.style.cssText = 'display: flex; flex-direction: column; gap: 4px;';

        const posLabel = document.createElement('label');
        posLabel.textContent = t('Window Position:');
        posLabel.style.cssText = 'color: var(--color-text); font-size: 12px;';

        const posSelect = document.createElement('select');
        posSelect.className = 'position-select';
        posSelect.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
        `;
        posSelect.innerHTML = `
            <option value="0">${t('Left')}</option>
            <option value="1">${t('Middle')}</option>
            <option value="2">${t('Right')}</option>
        `;
        posSelect.value = this.positionType.toString();
        posSelect.addEventListener('change', (e) => {
            this.positionType = parseInt(e.target.value);
        });

        posGroup.appendChild(posLabel);
        posGroup.appendChild(posSelect);

        // Background dropdown
        const bgGroup = document.createElement('div');
        bgGroup.style.cssText = 'display: flex; flex-direction: column; gap: 4px;';

        const bgLabel = document.createElement('label');
        bgLabel.textContent = t('Background:');
        bgLabel.style.cssText = 'color: var(--color-text); font-size: 12px;';

        const bgSelect = document.createElement('select');
        bgSelect.className = 'background-select';
        bgSelect.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
        `;
        bgSelect.innerHTML = `
            <option value="0">${t('Window')}</option>
            <option value="1">${t('Dim')}</option>
            <option value="2">${t('Transparent')}</option>
        `;
        bgSelect.value = this.background.toString();
        bgSelect.addEventListener('change', (e) => {
            this.background = parseInt(e.target.value);
        });

        bgGroup.appendChild(bgLabel);
        bgGroup.appendChild(bgSelect);

        section.appendChild(posGroup);
        section.appendChild(bgGroup);

        return section;
    }

    choiceTargetError() {
        const hasText = index => Number.isInteger(index) && index >= 0
            && String(this.choices[index] || '').trim() !== '';
        if (!this.choices.some(text => String(text || '').trim())) return '请至少填写一个选项。';
        if (![-2, -1].includes(this.cancelType) && !hasText(this.cancelType))
            return '“取消时”指向的选项已为空或不存在，请重新选择。';
        if (this.defaultType !== -1 && !hasText(this.defaultType))
            return '“默认”指向的选项已为空或不存在，请重新选择。';
        return '';
    }

    fillChoiceTargets(select, current, special) {
        const entries = special.slice();
        this.choices.forEach((text, index) => {
            if (String(text || '').trim()) entries.push([index, `${index + 1}：${text}`]);
        });
        if (!entries.some(([value]) => value === current))
            entries.push([current, `失效选项 ${current + 1}（请重新选择）`, true]);
        select.innerHTML = '';
        for (const [value, label, disabled] of entries) {
            const option = document.createElement('option');
            option.value = String(value); option.textContent = label; option.disabled = !!disabled;
            select.appendChild(option);
        }
        select.value = String(current);
    }

    refreshChoiceTargets() {
        if (!this.modal) return;
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const cancel = this.modal.querySelector('.cancel-select'), initial = this.modal.querySelector('.default-select');
        if (cancel) this.fillChoiceTargets(cancel, this.cancelType, [[-2, tt('Branch')], [-1, tt('Disallow')]]);
        if (initial) this.fillChoiceTargets(initial, this.defaultType, [[-1, tt('None')]]);
        const error = this.choiceTargetError(), message = this.modal.querySelector('.choice-target-error');
        if (message) { message.textContent = error; message.hidden = !error; }
        const ok = this.modal.querySelector('.rr-button-primary');
        if (ok) ok.disabled = !!error;
    }

    /**
     * Build commands array (includes branching structure)
     */
    buildCommands() {
        if(globalThis.IronmoonAuthoring&&(this.positionType!==2||this.background!==0)){
            RRDialog.alert('当前游戏的选项框仅支持右侧位置、普通背景；原指令保持不变。',{kind:'warning'});
            return null;
        }
        // The choices run to the last one with text. A blank choice before it
        // keeps its place and its branch, so cancel and default keep pointing
        // at the choice they name.
        let count = this.choices.length;
        while (count > 0 && String(this.choices[count - 1] || '').trim() === '') count--;
        const filteredChoices = this.choices.slice(0, count).map(choice => String(choice || ''));
        // One choice is enough: a command that came with a single choice is
        // written back as it was, not held until a second one is typed.
        if (filteredChoices.length < 1) {
            const tt = text => window.I18n ? window.I18n.tText(text) : text;
            RRDialog.alert(tt('You must have at least 1 choice.'), { title: tt('Show Choices'), kind: 'warning' });
            return null;
        }

        if (this.choiceTargetError()) {
            this.refreshChoiceTargets();
            return null;
        }
        const cancelType = this.cancelType;
        const defaultType = this.defaultType;
        const branchOnCancel = cancelType === -2;

        // Every branch marker sits at the header's indent (the interpreter
        // keys its branch state by indent) and is followed by its body, which
        // ends in a code-0 row one level in, even when the body is empty.
        const commands = [{
            code: 102,
            indent: 0,
            parameters: [filteredChoices, cancelType, defaultType, this.positionType, this.background]
        }];
        for (let i = 0; i < filteredChoices.length; i++) {
            // The marker carries the choice text beside its index: the index
            // drives branching, the text labels the branch in the list.
            commands.push({ code: 402, indent: 0, parameters: [i, filteredChoices[i]] });
            commands.push({ code: 0, indent: 1, parameters: [] });
        }
        if (branchOnCancel) {
            commands.push({ code: 403, indent: 0, parameters: [6, null] });
            commands.push({ code: 0, indent: 1, parameters: [] });
        }
        commands.push({ code: 404, indent: 0, parameters: [] });
        return commands;
    }

    /**
     * Save and return commands
     */
    async save() {
        if (this.saving) return;
        if (this.callback) {
            const commands = this.buildCommands();
            // Refused (no choice with text, after the warning): the dialog stays open with what was typed.
            if (!commands) return;
            if (this.hooks?.beforeStore) {
                this.saving = true;
                let accepted;
                try { accepted = await this.hooks.beforeStore(commands); }
                finally { this.saving = false; }
                if (!accepted) return;
            }
            this.callback(commands);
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
if (typeof module !== 'undefined' && module.exports) {
    module.exports = ShowChoicesCommandEditor;
}

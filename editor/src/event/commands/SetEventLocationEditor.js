/**
 * SetEventLocationEditor - Editor for Set Event Location event command (code 203)
 */
class SetEventLocationEditor {
    constructor(databaseManager, projectController) {
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.modal = null;
        this.callback = null;

        // Parameters: [characterId, type, x|variable|otherCharacterId, y|variable, direction]
        // type: 0=Direct designation, 1=Designation with variables, 2=Exchange with another event
        this.characterId = -1; // -1=Player, 0=This Event, 1+=Event ID
        this.type = 0;
        this.x = 0;
        this.y = 0;
        this.xVariable = 1;
        this.yVariable = 1;
        // Type 2 swaps with another character on THIS map; params[2] is that
        // character's id. There is no map id in this command form.
        this.exchangeCharacterId = 1;
        this.direction = 0; // 0=Retain, 2=Down, 4=Left, 6=Right, 8=Up
    }

    show(command, callback, options = {}) {
        this.callback = callback;
        this.dynamicMap = options.dynamicMap === true;

        if (command && command.code === 203) {
            const params = command.parameters;
            this.characterId = params[0] !== undefined ? params[0] : -1;
            this.type = params[1] || 0;

            if (this.type === 0) {
                // Direct designation
                this.x = params[2] || 0;
                this.y = params[3] || 0;
                this.direction = params[4] || 0;
            } else if (this.type === 1) {
                // Variable designation
                this.xVariable = params[2] || 1;
                this.yVariable = params[3] || 1;
                this.direction = params[4] || 0;
            } else if (this.type === 2) {
                // Exchange with another character on this map.
                this.exchangeCharacterId = params[2] ?? 0;
                this.direction = params[4] || 0;
            }
        } else {
            this.characterId = -1;
            this.type = 0;
            this.x = 0;
            this.y = 0;
            this.xVariable = 1;
            this.yVariable = 1;
            this.exchangeCharacterId = 1;
            this.direction = 0;
        }

        if (!this.modal) {
            this.createModal();
        }

        this.renderContent();
        this.modal.style.display = 'flex';
    }

    createModal() {
        this.modal = document.createElement('div');
        this.modal.className = 'set-event-location-editor-modal';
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
        container.className = 'set-event-location-container rr-modal';
        container.style.cssText = `width: min(500px, calc(100vw - 24px)); max-height: 92vh;`;

        this.modal.appendChild(container);

        this.modal.addEventListener('click', (e) => {
            // A click on the backdrop no longer closes the dialog: an accidental
            // click beside it must never cost in-progress work. Close deliberately.
        });

        document.body.appendChild(this.modal);
    }

    renderContent() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.set-event-location-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">${tt('Set Event Location')}</div>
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

        // Character selector
        const charRow = document.createElement('div');
        charRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';

        const charLabel = document.createElement('span');
        charLabel.textContent = tt('Character:');
        charLabel.style.cssText = 'color: var(--color-text); font-size: 13px; min-width: 100px;';

        const charSelect = this.createCharacterSelect(this.characterId, value => { this.characterId = value; });

        charRow.appendChild(charLabel);
        charRow.appendChild(charSelect);
        content.appendChild(charRow);

        // Type selector
        const typeRow = document.createElement('div');
        typeRow.style.cssText = 'display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--color-border);';

        const typeLabel = document.createElement('div');
        typeLabel.textContent = tt('Location Type:');
        typeLabel.style.cssText = 'color: var(--color-text); font-size: 13px; font-weight: bold;';
        typeRow.appendChild(typeLabel);

        const typeButtons = document.createElement('div');
        typeButtons.style.cssText = 'display: flex; gap: 8px;';

        const types = [
            { value: 0, label: 'Direct' },
            { value: 1, label: 'Variables' },
            { value: 2, label: 'Exchange' }
        ];

        types.forEach(({ value, label }) => {
            const btn = document.createElement('button');
            btn.textContent = window.I18n ? window.I18n.tText(label) : label;
            btn.style.cssText = `
                flex: 1;
                padding: 8px;
                background-color: ${this.type === value ? 'var(--color-accent)' : 'var(--color-bg-input)'};
                color: ${this.type === value ? 'var(--color-accent-on)' : 'var(--color-text-strong)'};
                border: 1px solid ${this.type === value ? 'var(--color-accent)' : 'var(--color-border-input)'};
                border-radius: 3px;
                cursor: pointer;
                font-size: 12px;
                transition: all 0.15s;
            `;

            btn.addEventListener('click', () => {
                this.type = value;
                this.renderContent();
            });

            btn.addEventListener('mouseenter', () => {
                if (this.type !== value) {
                    btn.style.backgroundColor = 'var(--color-bg-hover)';
                }
            });

            btn.addEventListener('mouseleave', () => {
                if (this.type !== value) {
                    btn.style.backgroundColor = 'var(--color-bg-input)';
                }
            });

            typeButtons.appendChild(btn);
        });

        typeRow.appendChild(typeButtons);
        content.appendChild(typeRow);

        // Type-specific inputs
        const inputSection = document.createElement('div');
        inputSection.style.cssText = 'display: flex; flex-direction: column; gap: 8px; padding: 12px; background-color: var(--color-bg-list-item); border-radius: 3px;';

        if (this.type === 0) {
            // Direct designation
            const xRow = this.createNumberInput('X:', this.x, (value) => { this.x = value; }, 0, this.coordinateLimit('width'));
            const yRow = this.createNumberInput('Y:', this.y, (value) => { this.y = value; }, 0, this.coordinateLimit('height'));
            const dirRow = this.createDirectionSelector();

            inputSection.appendChild(xRow);
            inputSection.appendChild(yRow);
            inputSection.appendChild(dirRow);
        } else if (this.type === 1) {
            // Variable designation
            const xVarRow = this.createVariableInput('X Variable:', this.xVariable, (value) => { this.xVariable = value; });
            const yVarRow = this.createVariableInput('Y Variable:', this.yVariable, (value) => { this.yVariable = value; });
            const dirRow = this.createDirectionSelector();

            inputSection.appendChild(xVarRow);
            inputSection.appendChild(yVarRow);
            inputSection.appendChild(dirRow);
        } else if (this.type === 2) {
            // Exchange with event
            const mapRow = this.createCharacterSelect(this.exchangeCharacterId,
                value => { this.exchangeCharacterId = value; });
            const eventRow = this.createDirectionSelector();

            const noteDiv = document.createElement('div');
            noteDiv.textContent = tt('Exchange positions with another event');
            noteDiv.style.cssText = 'color: var(--color-text-muted); font-size: 11px; font-style: italic;';

            inputSection.appendChild(mapRow);
            inputSection.appendChild(eventRow);
            inputSection.appendChild(noteDiv);
        }

        content.appendChild(inputSection);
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
    }

    coordinateLimit(axis) {
        const controller = this.projectController;
        const map = !this.commonEvent && !this.dynamicMap
            && (controller?.tilemapManager?.currentMap || controller?.eventManager?.currentMap);
        return Number.isInteger(map?.[axis]) && map[axis] > 0 ? map[axis] - 1 : 127;
    }

    createNumberInput(label, value, onChange, min = 0, max = 127) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px;';

        const labelSpan = document.createElement('span');
        labelSpan.textContent = tt(label);
        labelSpan.style.cssText = 'color: var(--color-text); font-size: 12px; min-width: 80px;';

        const input = document.createElement('input');
        input.type = 'number';
        input.min = min;
        input.max = max;
        input.value = value;
        input.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
            width: 100px;
        `;
        input.addEventListener('input', (e) => {
            onChange(e.target.value === '' ? NaN : Number(e.target.value));
        });

        row.appendChild(labelSpan);
        row.appendChild(input);

        return row;
    }

    createVariableInput(label, value, onChange) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px;';

        const labelSpan = document.createElement('span');
        labelSpan.textContent = tt(label);
        labelSpan.style.cssText = 'color: var(--color-text); font-size: 12px; min-width: 80px;';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'rr-variable-reference';
        const names = this.databaseManager.getSystem()?.variables || [];
        button.textContent = `#${String(value).padStart(4, '0')} ${value > 0 && value < names.length
            ? names[value] || tt('Variable') : tt('Missing')} …`;
        button.addEventListener('click', () => {
            const picker = new SwitchVariablePicker(this.databaseManager, this.projectController);
            picker.show('variable', value, selected => {
                onChange(selected);
                this.renderContent();
            });
        });

        row.appendChild(labelSpan);
        row.appendChild(button);

        return row;
    }

    createCharacterSelect(value, onChange) {
        if (this.commonEvent || this.dynamicMap) {
            const wrap = document.createElement('label');
            wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;flex:1;';
            const hint = document.createElement('span');
            hint.textContent = '执行地图由调用／传送流程决定。-1＝玩家，0＝原调用事件，正数＝执行地图事件编号。';
            const input = document.createElement('input');
            input.type = 'number'; input.min = -1; input.step = 1; input.value = value;
            input.setAttribute('aria-label', '执行地图事件编号');
            input.addEventListener('input', () => onChange(input.value === '' ? NaN : Number(input.value)));
            wrap.append(hint, input);
            return wrap;
        }
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const controller = this.projectController;
        const room = controller?.battleRoomMap;
        const map = room || controller?.tilemapManager?.currentMap || controller?.eventManager?.currentMap;
        const choices = room ? [] : [{ id: -1, name: tt('Player') }];
        choices.push({ id: 0, name: tt('This Event') });
        for (const [index, event] of (map?.events || []).entries()) {
            if (!event) continue;
            const id = event.id ?? index;
            if (id > 0) choices.push({ id, name: `EV${String(id).padStart(3, '0')} ${event.name || ''}`.trim() });
        }
        if (!choices.some(choice => choice.id === value)) {
            choices.push({ id: value, name: `EV${String(value).padStart(3, '0')} (${tt('Missing')})` });
        }
        const select = document.createElement('select');
        select.style.cssText = 'flex:1;min-width:0;padding:6px 10px;';
        for (const choice of choices) {
            const option = document.createElement('option');
            option.value = String(choice.id);
            option.textContent = choice.name;
            select.appendChild(option);
        }
        select.value = String(value);
        select.addEventListener('change', event => onChange(Number(event.target.value)));
        return select;
    }

    createDirectionSelector() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px;';

        const labelSpan = document.createElement('span');
        labelSpan.textContent = tt('Direction:');
        labelSpan.style.cssText = 'color: var(--color-text); font-size: 12px; min-width: 80px;';

        const select = document.createElement('select');
        select.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
            flex: 1;
        `;
        select.innerHTML = `
            <option value="0">${window.I18n ? window.I18n.tText('Retain') : 'Retain'}</option>
            <option value="2">${window.I18n ? window.I18n.tText('Down') : 'Down'} ▼</option>
            <option value="4">${window.I18n ? window.I18n.tText('Left') : 'Left'} ◄</option>
            <option value="6">${window.I18n ? window.I18n.tText('Right') : 'Right'} ►</option>
            <option value="8">${window.I18n ? window.I18n.tText('Up') : 'Up'} ▲</option>
        `;
        select.value = this.direction.toString();
        select.addEventListener('change', (e) => {
            this.direction = parseInt(e.target.value);
        });

        row.appendChild(labelSpan);
        row.appendChild(select);

        return row;
    }

    buildCommand() {
        const params = [this.characterId, this.type];

        if (this.type === 0) {
            // Direct designation
            params.push(this.x, this.y, this.direction);
        } else if (this.type === 1) {
            // Variable designation
            params.push(this.xVariable, this.yVariable, this.direction);
        } else if (this.type === 2) {
            // The engine reads params[2] as the other character and params[4]
            // as the direction; params[3] is unused but must be present so the
            // direction lands in the slot the engine looks at.
            params.push(this.exchangeCharacterId, 0, this.direction);
        }

        return {
            code: 203,
            indent: 0,
            parameters: params
        };
    }

    save() {
        if (!Number.isInteger(this.characterId) || this.characterId < -1
            || this.type === 2 && (!Number.isInteger(this.exchangeCharacterId) || this.exchangeCharacterId < -1)) {
            RRDialog.alert('事件编号须为整数：-1 为玩家，0 为原调用事件，正数为执行地图的事件编号。');
            return;
        }
        if (this.type === 0 && (!Number.isInteger(this.x) || !Number.isInteger(this.y)
            || this.x < 0 || this.y < 0 || this.x > this.coordinateLimit('width') || this.y > this.coordinateLimit('height'))) {
            RRDialog.alert(`位置须为整数，X 为 0–${this.coordinateLimit('width')}，Y 为 0–${this.coordinateLimit('height')}。原输入已保留。`,
                { kind: 'warning' });
            return;
        }
        if (this.callback) {
            const command = this.buildCommand();
            this.callback(command);
        }
        this.close();
    }

    close() {
        if (this.modal) {
            this.modal.style.display = 'none';
        }
    }
}

// Export
if (typeof module !== 'undefined' && module.exports) {
    module.exports = SetEventLocationEditor;
}

/**
 * ChangePartyMemberEditor - Editor for Change Party Member event command (code 129)
 */
class ChangePartyMemberEditor {
    constructor(databaseManager, projectController) {
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.modal = null;
        this.callback = null;

        // Parameters: [actorId, operation, initialize]
        // operation: 0=Add, 1=Remove
        // initialize: true/false (only for Add operation)
        this.actorId = 1;
        this.operation = 0; // 0=Add, 1=Remove
        this.initialize = false;
    }

    show(command, callback) {
        this.callback = callback;

        if (command && command.code === 129) {
            const params = command.parameters;
            this.actorId = params[0] || 1;
            this.operation = params[1] || 0;
            this.initialize = params[2] === true;
        } else {
            this.actorId = this.getActors()[0]?.id || 0;
            this.operation = 0;
            this.initialize = false;
        }

        if (!this.modal) {
            this.createModal();
        }

        this.renderContent();
        this.modal.style.display = 'flex';
    }

    createModal() {
        this.modal = document.createElement('div');
        this.modal.className = 'change-party-member-editor-modal';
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
        container.className = 'change-party-member-container rr-modal';
        container.style.cssText = `width: min(450px, calc(100vw - 24px)); max-height: 92vh;`;

        this.modal.appendChild(container);

        this.modal.addEventListener('click', (e) => {
            // A click on the backdrop no longer closes the dialog: an accidental
            // click beside it must never cost in-progress work. Close deliberately.
        });

        document.body.appendChild(this.modal);
    }

    renderContent() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = this.modal.querySelector('.change-party-member-container');
        container.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        header.innerHTML = `
            <div class="rr-modal-title">${tt('Change Party Member')}</div>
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

        // Actor selector
        const actorRow = document.createElement('div');
        actorRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';

        const actorLabel = document.createElement('span');
        actorLabel.textContent = tt('Actor:');
        actorLabel.style.cssText = 'color: var(--color-text); font-size: 13px; min-width: 80px;';

        const actorSelect = document.createElement('select');
        actorSelect.style.cssText = `
            padding: 6px 10px;
            background-color: var(--color-bg-input);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
            flex: 1;
        `;

        // Get actors from database
        const actors = this.getActors();
        actors.forEach(actor => {
            if (actor) {
                const option = document.createElement('option');
                option.value = actor.id;
                option.textContent = `#${actor.id.toString().padStart(4, '0')}: ${actor.name}`;
                actorSelect.appendChild(option);
            }
        });
        if (!actors.some(actor => actor.id === this.actorId)) {
            const missing = document.createElement('option');
            missing.value = this.actorId;
            missing.textContent = this.actorId ? `#${this.actorId}（不可增减的旧引用）` : '没有可用同伴引用';
            missing.disabled = true;
            actorSelect.appendChild(missing);
        }

        actorSelect.value = this.actorId;
        actorSelect.addEventListener('change', (e) => {
            this.actorId = parseInt(e.target.value);
        });

        actorRow.appendChild(actorLabel);
        actorRow.appendChild(actorSelect);
        content.appendChild(actorRow);

        // Operation selector
        const operationSection = document.createElement('div');
        operationSection.style.cssText = 'display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--color-border);';

        const operationLabel = document.createElement('div');
        operationLabel.textContent = tt('Operation:');
        operationLabel.style.cssText = 'color: var(--color-text); font-size: 13px; font-weight: bold;';
        operationSection.appendChild(operationLabel);

        const operationButtons = document.createElement('div');
        operationButtons.style.cssText = 'display: flex; gap: 8px;';

        const operations = [
            { value: 0, label: 'Add to Party' },
            { value: 1, label: 'Remove from Party' }
        ];

        operations.forEach(({ value, label }) => {
            const btn = document.createElement('button');
            btn.textContent = tt(label);
            btn.style.cssText = `
                flex: 1;
                padding: 8px;
                background-color: ${this.operation === value ? 'var(--color-accent)' : 'var(--color-bg-input)'};
                color: ${this.operation === value ? 'var(--color-accent-on)' : 'var(--color-text-strong)'};
                border: 1px solid ${this.operation === value ? 'var(--color-accent)' : 'var(--color-border-input)'};
                border-radius: 3px;
                cursor: pointer;
                font-size: 12px;
                transition: all 0.15s;
            `;

            btn.addEventListener('click', () => {
                this.operation = value;
                this.renderContent();
            });

            btn.addEventListener('mouseenter', () => {
                if (this.operation !== value) {
                    btn.style.backgroundColor = 'var(--color-bg-hover)';
                }
            });

            btn.addEventListener('mouseleave', () => {
                if (this.operation !== value) {
                    btn.style.backgroundColor = 'var(--color-bg-input)';
                }
            });

            operationButtons.appendChild(btn);
        });

        operationSection.appendChild(operationButtons);
        content.appendChild(operationSection);

        // Keep unsupported legacy intent visible until the author clears it.
        if (this.operation === 0 && this.initialize) {
            const initSection = document.createElement('div');
            initSection.style.cssText = 'padding: 12px; background-color: var(--color-bg-list-item); border-radius: 3px;';

            const initRow = document.createElement('div');
            initRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';

            const initCheckbox = document.createElement('input');
            initCheckbox.type = 'checkbox';
            initCheckbox.id = 'initialize-actor';
            initCheckbox.checked = this.initialize;
            initCheckbox.addEventListener('change', (e) => {
                this.initialize = e.target.checked;
            });

            const initLabel = document.createElement('label');
            initLabel.htmlFor = 'initialize-actor';
            initLabel.textContent = '旧指令要求初始化（当前未支持，请取消勾选以保留已有状态）';
            initLabel.style.cssText = 'color: var(--color-text); font-size: 12px; cursor: pointer;';

            initRow.appendChild(initCheckbox);
            initRow.appendChild(initLabel);
            initSection.appendChild(initRow);

            const noteDiv = document.createElement('div');
            noteDiv.textContent = '原指令会保留，取消勾选后才允许保存此修改。';
            noteDiv.style.cssText = 'color: var(--color-text-muted); font-size: 11px; font-style: italic; margin-top: 8px; margin-left: 24px;';
            initSection.appendChild(noteDiv);

            content.appendChild(initSection);
        }
        const note = document.createElement('p');
        note.textContent = '仅列出游戏允许加入／离队的同伴。重复加入不复制角色；离队后保留资源与装备。队伍最多三人，至少保留一人。';
        content.appendChild(note);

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

    getActors() {
        const profile = this.projectController?.ironmoonProfile
            || (typeof window !== 'undefined' && window.reactor?.projectController?.ironmoonProfile);
        const allowed = new Set(profile?.command_schema?.commands?.find(command => command.name === 'recruit')
            ?.args?.find(arg => arg.name === 'actor_id')?.values || []);
        return (this.databaseManager?.data?.actors || []).filter(actor => {
            if (!actor) return false;
            try {
                const match = /<ironmoon>([\s\S]*?)<\/ironmoon>/i.exec(actor.note || '');
                const meta = match ? JSON.parse(match[1]) : {};
                if (!meta || typeof meta !== 'object' || Array.isArray(meta)
                    || meta.ref !== undefined && typeof meta.ref !== 'string') return false;
                const fixed = profile?.fixed_bindings?.actors?.[actor.id];
                if (fixed && meta.ref && fixed !== meta.ref) return false;
                return allowed.has(meta.ref || fixed);
            } catch (_) { return false; }
        });
    }

    buildCommand() {
        return {
            code: 129,
            indent: 0,
            parameters: [
                this.actorId,
                this.operation,
                this.operation === 0 && this.initialize
            ]
        };
    }

    save() {
        if (![0, 1].includes(this.operation) || !this.getActors().some(actor => actor.id === this.actorId)) {
            RRDialog.alert('请选择允许增减的同伴引用；可在队员引用页绑定已有同伴，再重新打开本表单。');
            return;
        }
        if (this.operation === 0 && this.initialize) {
            RRDialog.alert('当前游戏不支持重新初始化同伴。请取消旧初始化勾选，或取消本次编辑保留原指令。');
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
    module.exports = ChangePartyMemberEditor;
}

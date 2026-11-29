/**
 * EventPageEditor - Handles rendering of individual event page configuration
 * Manages conditions, image, autonomous movement, priority, and trigger settings
 */
class EventPageEditor {
    constructor(databaseManager, projectController, parentEditor) {
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.parentEditor = parentEditor;
        this.switchVariablePicker = new SwitchVariablePicker(databaseManager, projectController);
    }

    _t(key, params = {}) {
        return typeof window !== 'undefined' && window.I18n ? window.I18n.t(key, params) : key;
    }

    /** A phrase rather than a key, for the strings that have no key of their own. */
    /** The picked frame in the picker's own words ("Character 4 · Left · Frame 2"), counted from 1 as a person counts. */
    frameWords(image, directionName) {
        const params = { index: (Number(image.characterIndex) || 0) + 1, direction: this._tt(directionName), frame: (Number(image.pattern) || 0) + 1 };
        const single = typeof RRAssetFiles !== 'undefined' && RRAssetFiles.isBigCharacter && RRAssetFiles.isBigCharacter(image.characterName || '');
        const words = this._tt(single ? '{direction} · Frame {frame}' : 'Character {index} · {direction} · Frame {frame}');
        return words.replace(/\{(\w+)\}/g, (token, key) => (Object.hasOwn(params, key) ? String(params[key]) : token));
    }

    _tt(text) {
        return typeof window !== 'undefined' && window.I18n ? window.I18n.tText(text) : text;
    }

    /**
     * Render the complete page configuration
     */
    renderPageConfiguration(container, page, pageIndex) {
        container.innerHTML = '';
        container.style.display = 'flex';
        container.style.flexDirection = 'column';
        container.style.gap = '4px';
        container.style.overflow = 'hidden';

        // Options, Priority and Trigger stay in view at any height: the sections above them scroll on their own.
        const settings = document.createElement('div');
        settings.className = 'event-page-settings rr-accent-scrollbar';
        settings.style.cssText = 'display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden;';
        container.appendChild(settings);

        if (typeof IronmoonStoryConditions !== 'undefined') {
            IronmoonStoryConditions.page(settings, page, this.databaseManager,
                (draft,changed)=>this.createConditionsSection(draft,pageIndex,changed));
        } else {
        // Legacy standalone hosts retain their existing condition controls.
        const conditionsSection = this.createConditionsSection(page, pageIndex);
        const conditions = document.createElement('details');
        conditions.className = 'event-conditions-fold';
        conditions.style.flexShrink = '0';
        const summary = document.createElement('summary');
        summary.style.cssText = 'padding:6px;cursor:pointer;background:var(--color-bg-input);font-size:12px;';
        const describe = () => {
            const c = page.conditions || {};
            const active = [
                c.switch1Valid && `${this._t('event.switch1')} #${c.switch1Id || 1}`,
                c.switch2Valid && `${this._t('event.switch2')} #${c.switch2Id || 1}`,
                c.variableValid && `${this._tt('Variable')} #${c.variableId || 1} ${EventPageEditor.variableSign(c)} ${c.variableValue || 0}`,
                c.selfSwitchValid && `${this._t('event.selfSwitch')} ${c.selfSwitchCh || 'A'}`,
                c.itemValid && this._t('event.item'),
                c.actorValid && this._t('event.actor')
            ].filter(Boolean);
            summary.textContent = active.length ? `生效条件：${active.join('、')}` : '生效条件：无（点击设置）';
        };
        describe();
        this.conditionFolds ||= new WeakMap();
        conditions.open = this.conditionFolds.get(page) === true;
        conditions.addEventListener('toggle', () => this.conditionFolds.set(page, conditions.open));
        conditionsSection.addEventListener('change', describe);
        conditions.append(summary, conditionsSection);
        settings.appendChild(conditions);
        }

        // Image and movement describe the same actor; keep both beside its conditions.
        const appearance = document.createElement('div');
        appearance.className = 'event-page-appearance';
        const movementSection = this.createMovementSection(page, pageIndex);
        const imageSection = this.createImageSection(page, pageIndex);
        imageSection.style.overflow = 'hidden';
        this._sizeImageSection(imageSection);
        appearance.append(imageSection, movementSection);
        settings.appendChild(appearance);

        // Row: Options + (Priority + Trigger stacked)
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; gap: 6px; flex-shrink: 0;';

        const optionsSection = this.createOptionsSection(page, pageIndex);
        optionsSection.style.flex = '1';
        row.appendChild(optionsSection);

        // Priority and Trigger stacked in right column
        const priorityTriggerColumn = document.createElement('div');
        priorityTriggerColumn.className = 'event-priority-trigger';
        priorityTriggerColumn.style.cssText = 'flex: 1; display: flex; flex-direction: column; gap: 4px;';
        const prioritySection = this.createPrioritySection(page, pageIndex);
        const triggerSection = this.createTriggerSection(page, pageIndex);
        priorityTriggerColumn.appendChild(prioritySection);
        priorityTriggerColumn.appendChild(triggerSection);
        row.appendChild(priorityTriggerColumn);

        container.appendChild(row);
    }

    renderBlockConfiguration(container,page,pageIndex) {
        const document=container.ownerDocument||globalThis.document;
        container.replaceChildren();container.classList.add('event-block-page-settings');
        const entry=document.createElement('div');entry.className='event-page-entry';
        const condition=document.createElement('details');condition.className='event-entry-conditions';
        const summary=document.createElement('summary');
        const update=()=>summary.textContent='本页生效条件：'+IronmoonStoryConditions.describe(IronmoonStoryConditions.pageExpression(page.conditions),this.databaseManager);
        update();condition.append(summary);
        IronmoonStoryConditions.page(condition,page,this.databaseManager,(draft,changed)=>this.createConditionsSection(draft,pageIndex,()=>{
            changed();update();
        }));
        condition.addEventListener('toggle',update);
        const trigger=this.createTriggerSection(page,pageIndex);
        const note=document.createElement('p');note.className='event-entry-note';
        const describeTrigger=()=>{
            note.textContent='满足条件的最高编号页生效。'+(page.trigger===3?'自动执行会在结束后重新启动；用开关或切页停止。'
                :page.trigger===4?'并行流程运行期间可与其他事件并行；结束后会再次启动。'
                :'触发后执行一次，遇到对白、选择或等待时，从当前位置继续。');
        };
        trigger.addEventListener('change',describeTrigger);describeTrigger();
        entry.append(condition,trigger);container.append(entry,note);
        const appearance=document.createElement('details');appearance.className='event-block-appearance';
        const label=document.createElement('summary');label.textContent='外观、移动与碰撞';
        const content=document.createElement('div');content.className='event-block-appearance-body';
        content.append(this.createImageSection(page,pageIndex),this.createMovementSection(page,pageIndex),
            this.createOptionsSection(page,pageIndex),this.createPrioritySection(page,pageIndex));
        appearance.append(label,content);container.append(appearance);
    }

    /**
     * Create Conditions section
     */
    createConditionsSection(page, pageIndex, changed) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.className = 'event-section conditions-section';
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '6px';
        section.style.borderRadius = '4px';

        const conditions = page.conditions || {};

        // Get switches and variables for dropdowns
        const systemData = this.databaseManager.getSystem() || {};

        // Convert switches and variables arrays to objects with id and name
        const switches = (systemData.switches || []).map((name, index) => {
            if (index === 0) return null; // Skip index 0
            return { id: index, name: name || `${tt('Switch')} ${String(index).padStart(4, '0')}` };
        }).filter(item => item !== null);

        const variables = (systemData.variables || []).map((name, index) => {
            if (index === 0) return null; // Skip index 0
            return { id: index, name: name || `${tt('Variable')} ${String(index).padStart(4, '0')}` };
        }).filter(item => item !== null);

        const items = this.databaseManager.getItems() || [];
        const actors = this.databaseManager.getActors() || [];

        section.innerHTML = `
            <div style="font-weight: bold; margin-bottom: 4px; font-size: 13px;">${this._t('event.conditions')}</div>

            <!-- Switch 1 -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="switch1Valid"
                       data-page-index="${pageIndex}"
                       ${conditions.switch1Valid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${this._t('event.switch1')}</label>
                <button class="switch-picker-btn"
                        data-field="switch1Id"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 5px 8px; font-size: 11px; text-align: left; min-height: 24px;"
                        ${!conditions.switch1Valid ? 'disabled' : ''}>
                    #${String(conditions.switch1Id || 1).padStart(4, '0')}: ${rrEscapeHtml(switches.find(s => s.id === (conditions.switch1Id || 1))?.name || `${tt('Switch')} 0001`)}
                </button>
            </div>

            <!-- Switch 2 -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="switch2Valid"
                       data-page-index="${pageIndex}"
                       ${conditions.switch2Valid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${this._t('event.switch2')}</label>
                <button class="switch-picker-btn"
                        data-field="switch2Id"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 5px 8px; font-size: 11px; text-align: left; min-height: 24px;"
                        ${!conditions.switch2Valid ? 'disabled' : ''}>
                    #${String(conditions.switch2Id || 1).padStart(4, '0')}: ${rrEscapeHtml(switches.find(s => s.id === (conditions.switch2Id || 1))?.name || `${tt('Switch')} 0001`)}
                </button>
            </div>

            <!-- Variable -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="variableValid"
                       data-page-index="${pageIndex}"
                       ${conditions.variableValid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${tt('Variable')}:</label>
                <button class="variable-picker-btn"
                        data-field="variableId"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 5px 8px; font-size: 11px; text-align: left; min-height: 24px;"
                        ${!conditions.variableValid ? 'disabled' : ''}>
                    #${String(conditions.variableId || 1).padStart(4, '0')}: ${rrEscapeHtml(variables.find(v => v.id === (conditions.variableId || 1))?.name || `${tt('Variable')} 0001`)}
                </button>
                <span style="flex-shrink: 0; font-size: 12px; color: var(--color-text-muted);" data-rr-i18n-skip>${EventPageEditor.variableSign(conditions)}</span>
                <input type="number"
                       class="condition-input"
                       data-field="variableValue"
                       data-page-index="${pageIndex}"
                       value="${conditions.variableValue || 0}"
                       style="width: 70px; flex-shrink: 0; padding: 4px 6px; font-size: 11px;"
                       ${!conditions.variableValid ? 'disabled' : ''}>
            </div>

            <!-- Self Switch -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="selfSwitchValid"
                       data-page-index="${pageIndex}"
                       ${conditions.selfSwitchValid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${this._t('event.selfSwitch')}</label>
                <select class="condition-select"
                        data-field="selfSwitchCh"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;"
                        ${!conditions.selfSwitchValid ? 'disabled' : ''}>
                    <option value="" disabled hidden ${!conditions.selfSwitchValid ? 'selected' : ''}></option>
                    ${(globalThis.IronmoonAuthoring?.selfSwitches(this.projectController, conditions.selfSwitchCh) || ['A','B','C','D']).map(ch => `<option value="${ch}" ${conditions.selfSwitchCh === ch ? 'selected' : ''}>${ch}${'ABCD'.includes(ch) ? '' : ' (unsupported)'}</option>`).join('')}
                </select>
            </div>

            <!-- Item -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="itemValid"
                       data-page-index="${pageIndex}"
                       ${conditions.itemValid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${this._t('event.item')}</label>
                <select class="condition-select"
                        data-field="itemId"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;"
                        ${!conditions.itemValid ? 'disabled' : ''}>
                    <option value="" disabled hidden></option>
                    ${this.generateOptionsFromArray(items, conditions.itemId || 1)}
                </select>
            </div>

            <!-- Actor -->
            <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; min-width: 0;">
                <input type="checkbox"
                       class="condition-checkbox"
                       data-field="actorValid"
                       data-page-index="${pageIndex}"
                       ${conditions.actorValid ? 'checked' : ''}>
                <label style="min-width: 70px; flex-shrink: 0; font-size: 12px;">${this._t('event.actor')}</label>
                <select class="condition-select"
                        data-field="actorId"
                        data-page-index="${pageIndex}"
                        style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;"
                        ${!conditions.actorValid ? 'disabled' : ''}>
                    <option value="" disabled hidden></option>
                    ${this.generateOptionsFromArray(actors, conditions.actorId || 1)}
                </select>
            </div>
            ${EventPageEditor.timerConditionLines(conditions).map(line => `<div style="margin-bottom: 4px; font-size: 12px; color: var(--color-text-muted);">${rrEscapeHtml(tt(line.label))}: ${rrEscapeHtml(tt('{n} seconds or less left').replace('{n}', line.seconds))}</div>`).join('')}
        `;

        // Add event listeners
        this.attachConditionListeners(section,page,changed);
        section.querySelectorAll('.condition-checkbox').forEach(input=>{
            input.setAttribute('aria-label',input.parentElement.querySelector('label')?.textContent||input.dataset.field);
        });

        return section;
    }

    /**
     * How the page's variable condition compares, as the game reads it (Game_Event.meetsConditions): at least,
     * unless a page imported from RPG Maker 2000/2003 carries another comparison in `rrVariableOp`.
     */
    static variableSign(conditions) {
        const signs = ['=', '&ge;', '&le;', '&gt;', '&lt;', '&ne;'];
        return signs[conditions && conditions.rrVariableOp] || '&ge;';
    }

    /** The timer conditions an imported page waits on (`rrTimerSec`, `rrTimer2Sec`): shown, not edited here. */
    static timerConditionLines(conditions) {
        const lines = [];
        if (conditions && conditions.rrTimerSec !== undefined) lines.push({ label: 'Timer', seconds: Number(conditions.rrTimerSec) || 0 });
        if (conditions && conditions.rrTimer2Sec !== undefined) lines.push({ label: 'Timer 2', seconds: Number(conditions.rrTimer2Sec) || 0 });
        return lines;
    }

    /**
     * The battle row in Conditions: the page runs when its moment in a battle
     * on the map comes (runtime/reactor_fight.js), on top of the conditions
     * above. Stored as `page.rrFightHook`; "Never" removes it.
     */
    /**
     * A battle hook as the page stores it, from the row's controls: the moment
     * (`on`) and only the fields that moment has. `fields` holds what the
     * controls show: `{ turn, team, unit, region }`, each as typed.
     */
    static hookValue(on, fields = {}) {
        if (!on) return null;
        const hook = { on };
        const sides = ['any', 'ally', 'enemy'];
        if (on === 'turnStart' || on === 'turnEnd') {
            hook.turn = Math.max(0, Math.floor(Number(fields.turn) || 0));
            hook.team = sides.includes(fields.team) ? fields.team : 'any';
        } else if (on === 'unitDefeated') {
            hook.unit = ['any', 'ally', 'enemy', 'this'].includes(fields.unit) ? fields.unit : 'any';
        } else if (on === 'unitEnters') {
            hook.region = Math.max(1, Math.floor(Number(fields.region) || 1));
            hook.team = sides.includes(fields.team) ? fields.team : 'any';
        }
        return hook;
    }

    /**
     * Create Image section
     */
    createImageSection(page, pageIndex) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.className = 'event-section image-section';
        const image = page.image || {};
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '4px';
        section.style.borderRadius = '4px';
        section.style.display = 'flex';
        section.style.flexDirection = 'column';
        section.style.minHeight = '0';

        // Get direction name
        const directionNames = { 2: 'Down', 4: 'Left', 6: 'Right', 8: 'Up' };
        const directionName = directionNames[image.direction] || 'Down';
        // A sheet of eight characters names the one used beside the file, in brackets: not part of the file name.
        const sheetCharacter = image.characterName && !(typeof RRAssetFiles !== 'undefined' && RRAssetFiles.isBigCharacter && RRAssetFiles.isBigCharacter(image.characterName))
            ? ` (${tt('Character')} ${(Number(image.characterIndex) || 0) + 1})` : '';
        const displayName = (image.characterName || '') + sheetCharacter;
        const title = this._t('event.image');

        section.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 3px; flex-shrink: 0;">
                <div style="font-weight: bold; font-size: 13px;">${title}</div>
            </div>

            <div style="display: flex; flex-direction: column; gap: 3px;flex:1;min-height:0;">
                <div class="image-preview-box" style="background: var(--color-bg-surface); border: 1px solid var(--color-border); border-radius: 4px; overflow: hidden; width: 100%;flex:1;min-height:88px;">
                    <canvas class="character-preview-canvas"
                            width="192"
                            height="88"
                            style="image-rendering: pixelated; image-rendering: -moz-crisp-edges; image-rendering: crisp-edges; display: block; width: 100%; height: 100%; object-fit: contain;"></canvas>
                </div>

                <div style="display: flex; align-items: center; gap: 4px; min-width: 0; flex-shrink: 0;">
                    <button class="image-browse-button rr-btn-browse"
                            data-page-index="${pageIndex}">${this._t('event.browse')}</button>
                    <input type="text"
                           class="image-input image-name-display"
                           data-field="characterName"
                           data-page-index="${pageIndex}"
                           value="${rrEscapeHtml(displayName)}"
                           placeholder="${this._t('event.none')}"
                           readonly
                           style="flex: 1; min-width: 0; padding: 3px 6px; background: var(--color-bg-surface); color: var(--color-text); border: 1px solid var(--color-border-input); font-size: 11px;">
                </div>

                ${this.imageTurnRow(page, pageIndex, directionName)}
            </div>
        `;

        // Add event listeners
        this.attachImageListeners(section, page, pageIndex);

        // Render character preview
        this.renderCharacterPreview(section, page);

        return section;
    }

    /**
     * Render character preview canvas
     */
    renderCharacterPreview(section, page) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        let image = page.image;
        const canvas = section.querySelector('.character-preview-canvas');
        if (!canvas) return;

        // Clear any existing animation interval. The instance-level handle
        // covers re-renders that build a NEW canvas — the discarded canvas's
        // interval would otherwise run (and pin the canvas + sheet image)
        // forever.
        if (this._previewAnimInterval) {
            clearInterval(this._previewAnimInterval);
            this._previewAnimInterval = null;
        }
        if (canvas.animationInterval) {
            clearInterval(canvas.animationInterval);
            canvas.animationInterval = null;
        }

        // Redraw the picture when its preview box changes size.
        this._redrawOnResize(canvas, () => {
            this.renderCharacterPreview(section, page);
        });

        const fit = () => this._fitPreviewCanvas(canvas);

        // Check if this is a tileset graphic (tileId > 0)
        if (image.tileId && image.tileId > 0) {
            requestAnimationFrame(() => {
                if (!canvas.isConnected) return;
                this.renderTilesetPreview(canvas, fit(), image.tileId);
            });
            return;
        }

        if (!image.characterName) {
            requestAnimationFrame(() => {
                if (!canvas.isConnected) return;
                const ctx = fit();
                ctx.fillStyle = '#3e3e42';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.fillStyle = '#999';
                ctx.font = '12px Arial';
                ctx.textAlign = 'center';
                ctx.fillText(tt('No Character'), canvas.width / 2, canvas.height / 2);
            });
            return;
        }

        const currentProject = this.projectController.getCurrentProject ? this.projectController.getCurrentProject() : this.projectController.currentProject;
        if (!currentProject) return;

        const img = new Image();
        const path = require('path');
        const imgPath = RRAssetFiles.imageUrlFor(
            path.join(currentProject.path, 'img', 'characters'), image.characterName);

        img.onload = () => {
            if (!canvas.isConnected) return;
            const ctx = fit();
            const shouldAnimate = page.stepAnime; // Check stepping animation option
            // Check if this is a big character ($ or !$ prefix)
            const isBigCharacter = RRAssetFiles.isBigCharacter(image.characterName);
            const frameCount = RRAssetFiles.characterFrameCount(image.characterName);
            const rows = RRAssetFiles.characterRows(image.characterName);

            let characterWidth, characterHeight, baseX, baseY;

            // Direction mapping: 2=down, 4=left, 6=right, 8=up
            const directionRow = { 2: 0, 4: 1, 6: 2, 8: 3 };
            const dirRow = rows === 1 ? 0 : (directionRow[image.direction] || 0);

            if (isBigCharacter) {
                characterWidth = img.width / frameCount;
                characterHeight = img.height / rows;
                baseX = 0;
                baseY = dirRow * characterHeight;
            } else {
                characterWidth = img.width / (frameCount * 4);
                characterHeight = img.height / (rows * 2);

                const charCol = (image.characterIndex || 0) % 4;
                const charRow = Math.floor((image.characterIndex || 0) / 4);

                baseX = charCol * frameCount * characterWidth;
                baseY = (charRow * rows + dirRow) * characterHeight;
            }

            // Calculate display size - fill entire canvas
            ctx.imageSmoothingEnabled = false;
            const scale = Math.min(canvas.width / characterWidth, canvas.height / characterHeight);
            const drawWidth = characterWidth * scale;
            const drawHeight = characterHeight * scale;
            const drawX = (canvas.width - drawWidth) / 2;
            const drawY = (canvas.height - drawHeight) / 2;

            // Function to draw a specific frame
            const drawFrame = (framePattern) => {
                const sourceX = baseX + framePattern * characterWidth;
                const sourceY = baseY;

                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(
                    img,
                    sourceX, sourceY,
                    characterWidth, characterHeight,
                    drawX, drawY,
                    drawWidth, drawHeight
                );
            };

            if (shouldAnimate) {
                const frames = RRAssetFiles.isMultiFrameCharacter(image.characterName)
                    ? Array.from({ length: frameCount }, (_, i) => i) : [1, 0, 1, 2];
                let frameIndex = 0;

                const animate = () => {
                    // Self-stop once the canvas leaves the DOM, whatever
                    // rebuilt or closed the surrounding editor.
                    if (!canvas.isConnected) {
                        if (this._previewAnimInterval === canvas.animationInterval) {
                            this._previewAnimInterval = null;
                        }
                        clearInterval(canvas.animationInterval);
                        canvas.animationInterval = null;
                        return;
                    }
                    drawFrame(frames[frameIndex]);
                    frameIndex = (frameIndex + 1) % frames.length;
                };

                // Start animation at ~8 FPS
                canvas.animationInterval = setInterval(animate, 125);
                this._previewAnimInterval = canvas.animationInterval;
                animate(); // Draw first frame immediately
            } else {
                // Static - just draw the selected pattern
                drawFrame(image.pattern || 0);
            }
        };

        img.onerror = () => {
            if (!canvas.isConnected) return;
            const failed = fit();
            failed.fillStyle = '#3e3e42';
            failed.fillRect(0, 0, canvas.width, canvas.height);
            failed.fillStyle = '#f88';
            failed.font = '10px Arial';
            failed.textAlign = 'center';
            failed.fillText(tt('Error Loading'), canvas.width / 2, canvas.height / 2);
        };

        img.src = imgPath;
    }

    /** Supported frame settings; legacy transforms stay explicit until the author clears them. */
    imageTurnRow(page, pageIndex, directionName) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const image = page.image || {};
        const legacy = page.rrImage && Object.keys(page.rrImage).length
            ? `<div class="image-transform-warning">${rrEscapeHtml(tt('This page contains an unsupported image transform. Its original data is preserved.'))}
                <button type="button" class="image-clear-transform">${rrEscapeHtml(tt('Clear unsupported transform'))}</button></div>` : '';
        if (!image.characterName && !(image.tileId > 0)) return legacy;
        const field = 'padding:0 2px;height:20px;background:var(--color-bg-surface);color:var(--color-text);border:1px solid var(--color-border-input);border-radius:3px;font-size:11px;';
        const option = (value, label, current) => `<option value="${value}"${Number(value) === Number(current) ? ' selected' : ''}>${rrEscapeHtml(label)}</option>`;
        let first;
        if (image.characterName) {
            const frames = typeof RRAssetFiles !== 'undefined' && RRAssetFiles.characterFrameCount ? RRAssetFiles.characterFrameCount(image.characterName) : 3;
            const dirs = [[2, 'Down'], [4, 'Left'], [6, 'Right'], [8, 'Up']];
            // (Which character of an eight-character sheet is shown with the file name above.)
            first = `<label style="display:flex;align-items:center;gap:3px;">${rrEscapeHtml(tt('Direction'))}
                    <select class="image-dir-select" data-page-index="${pageIndex}" style="${field}">${dirs.map(([d, label]) => option(d, tt(label), image.direction || 2)).join('')}</select></label>
                <label style="display:flex;align-items:center;gap:3px;">${rrEscapeHtml(tt('Frame'))}
                    <select class="image-pattern-select" data-page-index="${pageIndex}" style="${field}">${Array.from({ length: Math.max(1, frames) }, (_, i) => option(i, String(i + 1), image.pattern || 0)).join('')}</select></label>`;
        } else {
            first = `<span>${this._t('event.tile')} <strong style="color: var(--color-text);">${image.tileId}</strong></span>`;
        }
        const words = image.characterName ? this.frameWords(image, directionName) : '';
        return `<div class="image-turn-rows" title="${rrEscapeHtml(words)}" style="display:flex;align-items:center;gap:3px 8px;flex-wrap:wrap;font-size:11px;color:var(--color-text);flex-shrink:0;">
            <div class="image-frame-row" style="display:contents;">${first}</div>
            ${legacy}
        </div>`;
    }

    static clearImageTurn(page) { delete page.rrImage; }

    /** The preview drawn turned the way the page starts (CSS only; the picture itself is not redrawn). */
    static turnPreview(section, page) {
        const canvas = section && section.querySelector('.character-preview-canvas');
        if (!canvas) return;
        // The selected sprite frame already carries its facing.
        canvas.style.transform = '';
    }

    /** A bounded thumbnail leaves room for the controls that change the event's behavior. */
    _sizeImageSection(section) {
        section.style.flex = '1';
        section.style.minHeight = '156px';
        section.style.height = '156px';
        const box = section.querySelector('.image-preview-box');
        if (box) {
            box.style.flex = '1';
            box.style.height = '';
            box.style.minHeight = '64px';
        }
    }

    /** Draws the Image box again: the unit row changed what the event stands as. */
    refreshCharacterPreview() {
        const section = document.querySelector('.event-page-config .image-section');
        const editor = this.parentEditor;
        const page = editor && editor.currentEvent && editor.currentEvent.pages[editor.currentPageIndex];
        if (!section || !page) return;
        this._sizeImageSection(section);
        // Rebuild the canvas when the preview source changes.
        const canvas = section.querySelector('.character-preview-canvas');
        if (canvas) {
            const fresh = canvas.cloneNode(false);
            // As the section first makes it: the preview then measures it again and sets its own proportions.
            fresh.width = 192;
            fresh.height = 88;
            canvas.replaceWith(fresh);
        }
        this.renderCharacterPreview(section, page);
    }

    /**
     * Render tileset preview for events with tileId
     */
    renderTilesetPreview(canvas, ctx, tileId) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const currentProject = this.projectController.getCurrentProject ? this.projectController.getCurrentProject() : this.projectController.currentProject;
        if (!currentProject) return;

        const path = require('path');
        const tilemapManager = this.projectController.getTilemapManager();
        if (!tilemapManager || !tilemapManager.currentMap) return;

        // The map's tileset as the open Database holds it (the file is read only when the Database has none:
        // parsing every tileset's flags on each draw, for one file name, was the cost of a window resize).
        let tilesets = this.databaseManager?.data?.tilesets;
        if (!Array.isArray(tilesets) || !tilesets.length) {
            const fs = require('fs');
            const authorFiles = this.databaseManager?._authorFiles?.()
                || (typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles : require('../ironmoon/AuthorFiles.js'));
            const tilesetsPath = authorFiles.resolve(path.join(currentProject.path, 'data', 'Tilesets.json'), fs, path);
            if (!fs.existsSync(tilesetsPath)) return;
            tilesets = authorFiles.read(fs, tilesetsPath);
        }
        const tilesetId = tilemapManager.currentMap.tilesetId || 1;
        const currentTileset = tilesets[tilesetId];
        if (!currentTileset) return;

        // The sheet is sampled in the project's own tile size; the 48s below
        // are the format's shapes per autotile kind.
        const TILE_SIZE = tilemapManager.TILE_WIDTH || 48;

        // Determine which tileset image to use based on tileId
        let layerIndex = null;
        let tileX = 0;
        let tileY = 0;
        let srcX = 0;
        let srcY = 0;

        if (tileId >= 2048) {
            // Autotiles A1-A4
            const kind = Math.floor((tileId - 2048) / 48);

            if (kind < 16) {
                // A1 (0-15)
                layerIndex = 0; // A1 is first
                tileX = kind % 8;
                tileY = Math.floor(kind / 8);
                srcX = tileX * TILE_SIZE * 2;
                srcY = tileY * TILE_SIZE * 3;
            } else if (kind < 48) {
                // A2 (16-47)
                layerIndex = 1; // A2
                const localKind = kind - 16;
                tileX = localKind % 8;
                tileY = Math.floor(localKind / 8);
                srcX = tileX * TILE_SIZE * 2;
                srcY = tileY * TILE_SIZE * 3;
            } else if (kind < 80) {
                // A3 (48-79)
                layerIndex = 2; // A3
                const localKind = kind - 48;
                tileX = localKind % 8;
                tileY = Math.floor(localKind / 8);
                srcX = tileX * TILE_SIZE * 2;
                srcY = tileY * TILE_SIZE * 2;
            } else if (kind < 128) {
                // A4 (80-127)
                layerIndex = 3; // A4
                const localKind = kind - 80;
                tileX = localKind % 8;
                tileY = Math.floor(localKind / 8);
                srcX = tileX * TILE_SIZE * 2;
                // A4 alternates between floor (3 tall) and wall (2 tall)
                srcY = 0;
                for (let r = 0; r < tileY; r++) {
                    if (r % 2 === 0) {
                        srcY += TILE_SIZE * 3;
                    } else {
                        srcY += TILE_SIZE * 2;
                    }
                }
            }
        } else if (tileId >= 1536) {
            // A5 tiles
            layerIndex = 4; // A5
            const localTileId = tileId - 1536;
            tileX = localTileId % 8;
            tileY = Math.floor(localTileId / 8);
            srcX = tileX * TILE_SIZE;
            srcY = tileY * TILE_SIZE;
        } else {
            // B-E and the extended F-G sheets, addressed by the same
            // definition the map canvas uses.
            layerIndex = RRTilesetSheets.setNumberForNormalTileId(tileId);

            // Each sheet is 256 tiles split into two halves of 128, the right
            // half drawn beside the left. Read as a plain 8-wide grid, every
            // tile past the 128th sampled off the bottom of the sheet.
            const localTileId = tileId % 256;
            tileX = (Math.floor(localTileId / 128) % 2) * 8 + (localTileId % 8);
            tileY = Math.floor((localTileId % 256) / 8) % 16;
            srcX = tileX * TILE_SIZE;
            srcY = tileY * TILE_SIZE;
        }

        // Get tileset image filename
        const tilesetName = currentTileset.tilesetNames[layerIndex];
        if (!tilesetName) {
            // No tileset image for this layer
            ctx.fillStyle = '#3e3e42';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#999';
            ctx.font = '12px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(tt('No Tileset'), canvas.width / 2, canvas.height / 2);
            return;
        }

        const imgPath = RRAssetFiles.toUrl(
            path.join(currentProject.path, 'img', 'tilesets', tilesetName + '.png'));

        const img = new Image();
        img.onload = () => {
            // Calculate scale to fit canvas
            ctx.imageSmoothingEnabled = false;
            const scale = Math.min(canvas.width / TILE_SIZE, canvas.height / TILE_SIZE);
            const drawWidth = TILE_SIZE * scale;
            const drawHeight = TILE_SIZE * scale;
            const drawX = (canvas.width - drawWidth) / 2;
            const drawY = (canvas.height - drawHeight) / 2;

            // Clear and draw the tile
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(
                img,
                srcX, srcY,
                TILE_SIZE, TILE_SIZE,
                drawX, drawY,
                drawWidth, drawHeight
            );
        };

        img.onerror = () => {
            ctx.fillStyle = '#3e3e42';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#f88';
            ctx.font = '10px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(tt('Error Loading Tile'), canvas.width / 2, canvas.height / 2);
        };

        img.src = imgPath;
    }

    /**
     * Create Options section
     */
    createOptionsSection(page, pageIndex) {
        const section = document.createElement('div');
        section.className = 'event-section options-section';
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '6px';
        section.style.borderRadius = '4px';

        section.innerHTML = `
            <div style="font-weight: bold; margin-bottom: 4px; font-size: 13px;">${this._t('event.options')}</div>

            <div style="display: flex; flex-direction: column; gap: 3px;">
                <div style="display: flex; align-items: center; gap: 6px;">
                    <input type="checkbox"
                           class="option-checkbox"
                           data-field="walkAnime"
                           data-page-index="${pageIndex}"
                           ${page.walkAnime ? 'checked' : ''}>
                    <label style="font-size: 12px;">${this._t('event.walkingAnimation')}</label>
                </div>

                <div style="display: flex; align-items: center; gap: 6px;">
                    <input type="checkbox"
                           class="option-checkbox"
                           data-field="stepAnime"
                           data-page-index="${pageIndex}"
                           ${page.stepAnime ? 'checked' : ''}>
                    <label style="font-size: 12px;">${this._t('event.steppingAnimation')}</label>
                </div>

                <div style="display: flex; align-items: center; gap: 6px;">
                    <input type="checkbox"
                           class="option-checkbox"
                           data-field="directionFix"
                           data-page-index="${pageIndex}"
                           ${page.directionFix ? 'checked' : ''}>
                    <label style="font-size: 12px;">${this._t('event.directionFix')}</label>
                </div>

                <div style="display: flex; align-items: center; gap: 6px;">
                    <input type="checkbox"
                           class="option-checkbox"
                           data-field="through"
                           data-page-index="${pageIndex}"
                           ${page.through ? 'checked' : ''}>
                    <label style="font-size: 12px;">${this._t('event.through')}</label>
                </div>
            </div>
        `;

        // Add event listeners
        this.attachOptionsListeners(section);

        return section;
    }

    /**
     * Create Autonomous Movement section
     */
    createMovementSection(page, pageIndex) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const section = document.createElement('div');
        section.className = 'event-section movement-section';
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '6px';
        section.style.borderRadius = '4px';

        section.innerHTML = `
            <div style="font-weight: bold; margin-bottom: 4px; font-size: 13px;">${this._t('event.autonomousMovement')}</div>

            <div style="display: flex; flex-direction: column; gap: 4px;">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                    <label style="min-width: 42px; flex-shrink: 0; font-size: 12px;">${this._t('event.type')}</label>
                    <select class="movement-select"
                            data-field="moveType"
                            data-page-index="${pageIndex}"
                            style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;">
                        <option value="0" ${page.moveType === 0 ? 'selected' : ''}>${this._t('event.fixed')}</option>
                        <option value="1" ${page.moveType === 1 ? 'selected' : ''}>${this._t('event.random')}</option>
                        <option value="2" ${page.moveType === 2 ? 'selected' : ''}>${this._t('event.approach')}</option>
                        <option value="3" ${page.moveType === 3 ? 'selected' : ''}>${this._t('event.custom')}</option>
                    </select>
                </div>

                <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                    <label style="min-width: 42px; flex-shrink: 0; font-size: 12px;">${this._t('event.speed')}</label>
                    <select class="movement-select"
                            data-field="moveSpeed"
                            data-page-index="${pageIndex}"
                            style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;">
                        <option value="1" ${page.moveSpeed === 1 ? 'selected' : ''}>1: ${tt('x8 slower')}</option>
                        <option value="2" ${page.moveSpeed === 2 ? 'selected' : ''}>2: ${tt('x4 slower')}</option>
                        <option value="3" ${page.moveSpeed === 3 ? 'selected' : ''}>3: ${tt('x2 slower')}</option>
                        <option value="4" ${page.moveSpeed === 4 ? 'selected' : ''}>4: ${this._t('event.normal')}</option>
                        <option value="5" ${page.moveSpeed === 5 ? 'selected' : ''}>5: ${tt('x2 faster')}</option>
                        <option value="6" ${page.moveSpeed === 6 ? 'selected' : ''}>6: ${tt('x4 faster')}</option>
                    </select>
                </div>

                <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                    <label style="min-width: 42px; flex-shrink: 0; font-size: 12px;">${this._t('event.frequency')}</label>
                    <select class="movement-select"
                            data-field="moveFrequency"
                            data-page-index="${pageIndex}"
                            style="flex: 1; min-width: 0; padding: 3px; font-size: 11px;">
                        <option value="1" ${page.moveFrequency === 1 ? 'selected' : ''}>1: ${this._t('event.lowest')}</option>
                        <option value="2" ${page.moveFrequency === 2 ? 'selected' : ''}>2: ${this._t('event.lower')}</option>
                        <option value="3" ${page.moveFrequency === 3 ? 'selected' : ''}>3: ${this._t('event.normal')}</option>
                        <option value="4" ${page.moveFrequency === 4 ? 'selected' : ''}>4: ${this._t('event.higher')}</option>
                        <option value="5" ${page.moveFrequency === 5 ? 'selected' : ''}>5: ${this._t('event.highest')}</option>
                    </select>
                </div>
                <button class="movement-route-btn rr-btn-chip"
                        data-page-index="${pageIndex}"
                        title="${this._tt('Set the route this event follows on its own')}"
                        ${page.moveType === 3 ? '' : 'disabled'}>${this._tt('Route...')}</button>
            </div>
        `;

        // Add event listeners
        this.attachMovementListeners(section);

        return section;
    }

    /**
     * Create Priority section
     */
    createPrioritySection(page, pageIndex) {
        const section = document.createElement('div');
        section.className = 'event-section priority-section';
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '6px';
        section.style.borderRadius = '4px';

        section.innerHTML = `
            <div style="font-weight: bold; margin-bottom: 4px; font-size: 13px;">${this._t('event.priority')}</div>

            <div style="display: flex; align-items: center; gap: 6px;">
                <select class="priority-select"
                        data-field="priorityType"
                        data-page-index="${pageIndex}"
                        style="flex: 1; padding: 3px; font-size: 11px;">
                    <option value="0" ${page.priorityType === 0 ? 'selected' : ''}>${this._t('event.belowCharacters')}</option>
                    <option value="1" ${page.priorityType === 1 ? 'selected' : ''}>${this._t('event.sameAsCharacters')}</option>
                    <option value="2" ${page.priorityType === 2 ? 'selected' : ''}>${this._t('event.aboveCharacters')}</option>
                    ${![0,1,2].includes(page.priorityType ?? 1) ? `<option value="${Number(page.priorityType)}" selected>${this._tt('Unsupported stored priority')} (${Number(page.priorityType)})</option>` : ''}
                </select>
            </div>
        `;

        // Add event listeners
        this.attachPriorityListeners(section);

        return section;
    }

    /**
     * Create Trigger section
     */
    createTriggerSection(page, pageIndex) {
        const section = document.createElement('div');
        section.className = 'event-section trigger-section';
        section.style.backgroundColor = 'var(--color-bg-input)';
        section.style.padding = '6px';
        section.style.borderRadius = '4px';

        section.innerHTML = `
            <div style="font-weight: bold; margin-bottom: 4px; font-size: 13px;">${this._t('event.trigger')}</div>

            <div style="display: flex; align-items: center; gap: 6px;">
                <select class="trigger-select"
                        data-field="trigger"
                        data-page-index="${pageIndex}"
                        style="flex: 1; padding: 3px; font-size: 11px;">
                    <option value="0" ${page.trigger === 0 ? 'selected' : ''}>${this._t('event.actionButton')}</option>
                    <option value="1" ${page.trigger === 1 ? 'selected' : ''}>${this._t('event.playerTouch')}</option>
                    <option value="2" ${page.trigger === 2 ? 'selected' : ''}>${this._t('event.eventTouch')}</option>
                    <option value="3" ${page.trigger === 3 ? 'selected' : ''}>${this._t('event.autorun')}</option>
                    <option value="4" ${page.trigger === 4 ? 'selected' : ''}>${this._t('event.parallel')}</option>
                </select>
            </div>
        `;

        // Add event listeners
        this.attachTriggerListeners(section);

        return section;
    }

    /**
     * Generate options from array (for switches, variables, items, actors)
     */
    generateOptionsFromArray(array, selectedId) {
        const tt = (text) => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        if (!array || array.length === 0) {
            return `<option value="1">${this._t('event.noneAvailable')}</option>`;
        }

        return array
            .filter(item => item && item.id) // Filter out null/undefined entries
            .map(item => {
                const name = item.name || `${tt('Unnamed')} #${item.id}`;
                const selected = item.id === selectedId ? 'selected' : '';
                return `<option value="${item.id}" ${selected}>#${String(item.id).padStart(4, '0')}: ${rrEscapeHtml(name)}</option>`;
            })
            .join('');
    }

    /**
     * Attach event listeners for conditions
     */
    attachConditionListeners(section, editedPage, changed) {
        // Display inactive conditions as blank without changing the
        // stored ID. Re-enabling a condition restores the user's selection.
        const syncCondition = checkbox => {
            const field = checkbox.dataset.field.replace('Valid', '');
            const page = editedPage || this.parentEditor.currentEvent.pages[Number(checkbox.dataset.pageIndex)];
            section.querySelectorAll(`[data-field^="${field}"]`).forEach(control => {
                if (control.classList.contains('condition-checkbox')) return;
                control.disabled = !checkbox.checked;
                if (field === 'item' || field === 'actor') {
                    control.value = checkbox.checked ? String(page.conditions[field + 'Id'] || 1) : '';
                } else if (control.matches('.switch-picker-btn, .variable-picker-btn')) {
                    const id = page.conditions[control.dataset.field] || 1;
                    const system = this.databaseManager.getSystem() || {};
                    const names = field === 'variable' ? system.variables : system.switches;
                    const label = field === 'variable' ? 'Variable' : 'Switch';
                    const fallback = `${window.I18n ? window.I18n.tText(label) : label} ${String(id).padStart(4, '0')}`;
                    control.textContent = checkbox.checked ? `#${String(id).padStart(4, '0')}: ${names?.[id] || fallback}` : '';
                } else if (control.dataset.field === 'variableValue') {
                    control.value = checkbox.checked ? String(page.conditions.variableValue ?? 0) : '';
                } else if (control.dataset.field === 'selfSwitchCh') {
                    control.value = checkbox.checked ? (page.conditions.selfSwitchCh || 'A') : '';
                }
            });
        };
        // Checkbox listeners
        section.querySelectorAll('.condition-checkbox').forEach(checkbox => {
            syncCondition(checkbox);
            checkbox.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = editedPage || this.parentEditor.currentEvent.pages[pageIndex];

                page.conditions[field] = e.target.checked;
                if(e.target.checked){
                    const kind=field.replace('Valid','');
                    if(kind==='selfSwitch')page.conditions.selfSwitchCh ||= 'A';
                    else page.conditions[kind+'Id'] ||= 1;
                    if(kind==='variable')page.conditions.variableValue ??= 0;
                }

                syncCondition(checkbox);
                changed?.();
            });
        });

        // Switch picker button listeners
        section.querySelectorAll('.switch-picker-btn').forEach(button => {
            button.addEventListener('click', (e) => {
                if (button.disabled) return;

                const field = button.dataset.field;
                const pageIndex = parseInt(button.dataset.pageIndex);
                const page = editedPage || this.parentEditor.currentEvent.pages[pageIndex];
                const currentId = page.conditions[field] || 1;

                this.switchVariablePicker.show('switch', currentId, (id, name) => {
                    page.conditions[field] = id;
                    button.textContent = `#${String(id).padStart(4, '0')}: ${name}`;
                    changed?.();
                });
            });

            // Hover effects
            button.addEventListener('mouseenter', () => {
                if (!button.disabled) button.style.backgroundColor = 'var(--color-bg-input)';
            });
            button.addEventListener('mouseleave', () => {
                if (!button.disabled) button.style.backgroundColor = 'var(--color-bg-surface)';
            });
        });

        // Variable picker button listeners
        section.querySelectorAll('.variable-picker-btn').forEach(button => {
            button.addEventListener('click', (e) => {
                if (button.disabled) return;

                const field = button.dataset.field;
                const pageIndex = parseInt(button.dataset.pageIndex);
                const page = editedPage || this.parentEditor.currentEvent.pages[pageIndex];
                const currentId = page.conditions[field] || 1;

                this.switchVariablePicker.show('variable', currentId, (id, name) => {
                    page.conditions[field] = id;
                    button.textContent = `#${String(id).padStart(4, '0')}: ${name}`;
                    changed?.();
                },{variableKind:'number'});
            });

            // Hover effects
            button.addEventListener('mouseenter', () => {
                if (!button.disabled) button.style.backgroundColor = 'var(--color-bg-input)';
            });
            button.addEventListener('mouseleave', () => {
                if (!button.disabled) button.style.backgroundColor = 'var(--color-bg-surface)';
            });
        });

        // Select/Input listeners
        section.querySelectorAll('.condition-select, .condition-input').forEach(element => {
            element.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = editedPage || this.parentEditor.currentEvent.pages[pageIndex];

                page.conditions[field] = EventPageEditor.readConditionValue(
                    field, e.target.value, page.conditions[field]);
                changed?.();
            });
        });
    }

    /**
     * The preview is drawn for its box's size; when the box changes (the editor's window resized,
     * or moved to another window) it is drawn again for the new one, in proportion. Until then
     * `object-fit: contain` keeps the old drawing in proportion too.
     */
    _redrawOnResize(canvas, redraw) {
        canvas._rrRedraw = redraw;
        if (canvas._rrSizeWatch) return;
        const view = (canvas.ownerDocument && canvas.ownerDocument.defaultView) || window;
        const Observer = view.ResizeObserver || (typeof ResizeObserver === 'function' ? ResizeObserver : null);
        if (!Observer) return;
        let settle = null;
        canvas._rrSizeWatch = new Observer(() => {
            const box = canvas.getBoundingClientRect();
            if (Math.abs(Math.round(box.width) - canvas.width) < 2 && Math.abs(Math.round(box.height) - canvas.height) < 2) return;
            clearTimeout(settle);
            settle = setTimeout(() => {
                if (canvas.isConnected && box.width > 0 && box.height > 0 && canvas._rrRedraw) canvas._rrRedraw();
            }, 150);
        });
        canvas._rrSizeWatch.observe(canvas);
    }

    _fitPreviewCanvas(canvas) {
        // The layout size, not the drawn box: a page's Rotation turns the canvas, and a turned box is another shape.
        const rect = canvas.offsetWidth ? { width: canvas.offsetWidth, height: canvas.offsetHeight } : canvas.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width));
        const height = Math.max(1, Math.round(rect.height));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        return canvas.getContext('2d');
    }

    attachImageListeners(section, page, pageIndex) {
        section.querySelector('.image-clear-transform')?.addEventListener('click', () => {
            EventPageEditor.clearImageTurn(page);
            this.parentEditor.renderCurrentPage();
        });
        const frameSelect = (selector, key) => section.querySelectorAll(selector).forEach(select => {
            select.addEventListener('change', () => {
                if (!page.image) page.image = {};
                page.image[key] = Number(select.value) || 0;
                if (key === 'direction') page.image.direction = page.image.direction || 2;
                this.renderCharacterPreview(section, page);
                const rows = section.querySelector('.image-turn-rows');
                const names = { 2: 'Down', 4: 'Left', 6: 'Right', 8: 'Up' };
                if (rows && page.image.characterName) rows.title = this.frameWords(page.image, names[page.image.direction] || 'Down');
            });
        });
        frameSelect('.image-dir-select', 'direction');
        frameSelect('.image-pattern-select', 'pattern');
        EventPageEditor.turnPreview(section, page);

        // Browse button for character selection
        section.querySelectorAll('.image-dir-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!page.image) page.image = {};
                page.image.direction = Number(btn.dataset.dir) || 2;
                this.parentEditor.renderCurrentPage();
            });
        });

        const browseButton = section.querySelector('.image-browse-button');
        if (browseButton) {
            // Add hover effects
            browseButton.addEventListener('mouseenter', () => browseButton.style.backgroundColor = 'var(--color-bg-deep)');
            browseButton.addEventListener('mouseleave', () => browseButton.style.backgroundColor = 'var(--color-bg-panel)');
            browseButton.addEventListener('mousedown', () => browseButton.style.backgroundColor = 'var(--color-bg-deep)');
            browseButton.addEventListener('mouseup', () => browseButton.style.backgroundColor = 'var(--color-bg-deep)');

            browseButton.addEventListener('click', () => {
                // Create character graphic picker
                const picker = new CharacterGraphicPicker(this.projectController);

                picker.show(
                    page.image.characterName,
                    page.image.characterIndex,
                    page.image.pattern,
                    page.image.direction,
                    (result) => {
                        // Update page image data. A character (or Clear) replaces a tile graphic: MZ draws the tile
                        // while tileId > 0, so the pick never showed on an event made with a tile.
                        page.image.tileId = 0;
                        page.image.characterName = result.characterName;
                        page.image.characterIndex = result.characterIndex;
                        page.image.pattern = result.pattern;
                        page.image.direction = result.direction;

                        // Re-render the page configuration to show updated values
                        this.parentEditor.renderCurrentPage();
                        // The page was drawn again: the keyboard goes back to the button that opened the picker.
                        document.querySelector(`.image-browse-button[data-page-index="${pageIndex}"]`)?.focus();
                    }
                );
            });
        }
    }

    /**
     * Attach event listeners for options checkboxes
     */
    attachOptionsListeners(section) {
        section.querySelectorAll('.option-checkbox').forEach(checkbox => {
            checkbox.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = this.parentEditor.currentEvent.pages[pageIndex];

                page[field] = e.target.checked;

                // If stepAnime changed, update the character preview animation
                if (field === 'stepAnime') {
                    const imageSection = document.querySelector('.event-section.image-section');
                    if (imageSection) {
                        this.renderCharacterPreview(imageSection, page);
                    }
                }
            });
        });
    }

    /**
     * Every page condition except the self-switch letter is a number in
     * authored data. Keying the conversion off the element type instead got
     * both wrong: a `<select>` reports type "select-one", so actorId and itemId
     * were stored as strings, and clearing a number input produced NaN, which
     * serialises to null — the runtime then compares the variable against null,
     * i.e. against zero, and the page starts meeting a condition it should not.
     */
    static get NUMERIC_CONDITIONS() {
        return ['actorId', 'itemId', 'switch1Id', 'switch2Id', 'variableId', 'variableValue'];
    }

    static readConditionValue(field, rawValue, currentValue) {
        if (!EventPageEditor.NUMERIC_CONDITIONS.includes(field)) return rawValue;
        const parsed = parseInt(rawValue, 10);
        // An empty or unparseable field keeps what was there rather than
        // writing a value the engine cannot compare against.
        return Number.isFinite(parsed) ? parsed : (currentValue ?? 0);
    }

    /**
     * Attach event listeners for movement settings
     */
    attachMovementListeners(section) {
        section.querySelectorAll('.movement-select').forEach(element => {
            element.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = this.parentEditor.currentEvent.pages[pageIndex];

                page[field] = parseInt(e.target.value);

                // Only a custom route has a route to edit, so the button
                // follows the choice rather than sitting there inviting a
                // click that would do nothing.
                if (field === 'moveType') {
                    const button = section.querySelector('.movement-route-btn');
                    if (button) button.disabled = page.moveType !== 3;
                }
            });
        });

        /*
         * Choosing Custom is only half of it.
         *
         * The type could be set and there was no way to say what the route
         * actually was — the page kept whatever list it already had, and a new
         * event kept an empty one, so Custom meant "stand still" and could not
         * be made to mean anything else.
         *
         * It opens the movement route editor, which is the same dialog the Set
         * Movement Route command uses because it is the same forty-five
         * commands building the same structure. What the page has already
         * answered is left out of it: it is always this event, and nothing is
         * waiting on it to finish.
         */
        section.querySelectorAll('.movement-route-btn').forEach(button => {
            button.addEventListener('click', () => {
                const pageIndex = parseInt(button.dataset.pageIndex);
                const page = this.parentEditor.currentEvent.pages[pageIndex];
                const editor = this.movementRouteEditor();
                if (!page || !editor) return;
                editor.showRoute(page.moveRoute, route => { page.moveRoute = route; });
            });
        });
    }

    /**
     * The movement route editor, borrowed rather than built again.
     *
     * The command list owns one; a page editing its own route wants exactly
     * the same dialog, and two of them would drift apart a command at a time.
     */
    movementRouteEditor() {
        const owner = this.parentEditor && this.parentEditor.commandList;
        if (owner && owner.setMovementRouteEditor) return owner.setMovementRouteEditor;
        if (typeof SetMovementRouteEditor !== 'function') return null;
        this._routeEditor = this._routeEditor
            || new SetMovementRouteEditor(this.databaseManager, this.projectController);
        return this._routeEditor;
    }

    /**
     * Attach event listeners for priority settings
     */
    attachPriorityListeners(section) {
        section.querySelectorAll('.priority-select').forEach(element => {
            element.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = this.parentEditor.currentEvent.pages[pageIndex];

                page[field] = parseInt(e.target.value);
            });
        });
    }

    /**
     * Attach event listeners for trigger settings
     */
    attachTriggerListeners(section) {
        section.querySelectorAll('.trigger-select').forEach(element => {
            element.addEventListener('change', (e) => {
                const field = e.target.dataset.field;
                const pageIndex = parseInt(e.target.dataset.pageIndex);
                const page = this.parentEditor.currentEvent.pages[pageIndex];

                page[field] = parseInt(e.target.value);
            });
        });
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = EventPageEditor;
}

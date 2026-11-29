/**
 * EventEditor - Main event editor panel
 * Handles the overall event editing interface
 */
class EventEditor {
    constructor(mapManager, databaseManager, projectController) {
        this.mapManager = mapManager;
        this.databaseManager = databaseManager;
        this.projectController = projectController;
        this.currentEvent = null;
        this.sourceEvent = null;
        this.cancelBaseline = null;
        this.onCommit = null;
        this.onCancel = null;
        this.currentPageIndex = 0;
        this.clipboard = null; // For copy/paste event pages
        this.commandList = new EventCommandList(this); // Command list manager

        if (typeof window !== 'undefined') {
            const redraw = () => {
                const container = document.querySelector('.event-editor-container');
                if (container && this.currentEvent) this.showEventEditor(container, this.currentEvent);
            };
            window.addEventListener('rr-language-changed', redraw);
            // Back from its own window: the same edits, drawn with live handlers.
            window.addEventListener('rr-event-editor-docked', event => {
                if (event.detail && event.detail.windowGone && this.isOpen()) redraw();
            });
        }
    }

    _t(key, params = {}) {
        return typeof window !== 'undefined' && window.I18n ? window.I18n.t(key, params) : key;
    }

    /**
     * Show event editor panel
     */
    showEventEditor(container, event, options = null) {
        const sameEvent = this.currentEvent === event && !options;
        // Drawn again for the same event (a page added, a type changed): what was typed in Position and Size is kept.
        if (sameEvent) this._readPositionFields();
        if (!sameEvent) {
            this.pasteUndoStack = [];
            this.pasteRedoStack = [];
            this.sourceEvent = event;
            this.cancelBaseline = this._clone(event);
            this.currentEvent = this._clone(event);
            this.onCommit = options?.onCommit || null;
            this.onAfterCommit = options?.onAfterCommit || null;
            this.needsInitialCommit = options?.isNew === true;
            this.onCancel = options?.onCancel || null;
        }
        event = this.currentEvent;
        if (!sameEvent) this.currentPageIndex = 0;

        // Ensure event has at least one page
        if (!event.pages || event.pages.length === 0) {
            event.pages = [this.createDefaultPage()];
        }
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this.projectController)) {
            IronmoonDefoldBridge.initializeEvent(event);
        }

        // Clear container
        container.innerHTML = '';
        container.className = 'event-editor-container';
        container.style.cssText = `
            display: flex;
            flex-direction: column;
            height: 100%;
            overflow: hidden;
        `;

        // Create header
        const header = this.createHeader(event);
        container.appendChild(header);

        // Create main content area
        const contentArea = document.createElement('div');
        contentArea.className = 'event-editor-content';
        contentArea.style.cssText = `
            display: flex;
            gap: 12px;
            padding: 8px 12px;
            flex: 1;
            overflow: hidden;
            min-height: 0;
        `;

        // Create left column (event page configuration)
        const leftColumn = this.createLeftColumn(event);
        leftColumn.style.flex = '0 0 400px';
        leftColumn.style.minWidth = '400px';
        leftColumn.style.height = '100%';
        contentArea.appendChild(leftColumn);

        // Create right column (event commands/contents)
        const rightColumn = this.createRightColumn(event);
        rightColumn.style.flex = '1';
        rightColumn.style.minWidth = '400px';
        rightColumn.style.height = '100%';
        contentArea.appendChild(rightColumn);
        if(typeof IronmoonEventBlocks!=='undefined'){
            contentArea.classList.add('event-block-editor');
            contentArea.style.flexDirection='column';
            leftColumn.style.cssText='display:flex;flex-direction:column;flex:0 0 auto;min-width:0;max-height:46%;overflow:auto';
            rightColumn.style.minWidth='0';
        }

        container.appendChild(contentArea);

        // Render current page
        this.renderCurrentPage();
        this._bindModalChrome();
    }

    _bindModalChrome() {
        const ok = document.getElementById('event-editor-ok-btn');
        const cancel = document.getElementById('event-editor-cancel-btn');
        const apply = document.getElementById('event-editor-apply-btn');
        if (ok) ok.onclick = () => this.saveAndClose();
        // Explicit Cancel discards only this window's unapplied draft.
        if (cancel) cancel.onclick = () => this.cancelChanges();
        if (apply) apply.onclick = () => this.applyChanges();
    }

    /**
     * Save changes and close editor
     */
    saveAndClose() {
        if (this._commitChanges()) this._hideEditor();
    }

    /**
     * Apply changes without closing
     */
    applyChanges() {
        return this._commitChanges();
    }

    cancelChanges() {
        if (this.cancelBaseline) this.currentEvent = this._clone(this.cancelBaseline);
        // Cancelling a draft must not overwrite a later map edit.
        if (this.onCancel) this.onCancel(this.sourceEvent);
        this._hideEditor();
    }

    /** Whether the window is showing. */
    isOpen() {
        const modal = typeof document !== 'undefined' ? document.getElementById('event-editor-modal') : null;
        return !!modal && modal.style.display !== 'none' && modal.style.display !== '';
    }

    /**
     * Edits not yet applied, judged as Apply would judge them.
     */
    hasUncommittedChanges() {
        if (!this.currentEvent || !this.sourceEvent || !this.isOpen()) return false;
        if (this.needsInitialCommit) return true;
        this._readPositionFields();
        return JSON.stringify(this.currentEvent) !== JSON.stringify(this.cancelBaseline);
    }

    /**
     * Before the window leaves this event (another event opened, the map changed): unapplied
     * edits are applied, discarded or kept on the person's word. Resolves true when it may leave.
     */
    async resolvePendingChanges({ closing = false, isCurrent = null } = {}) {
        if (!this.hasUncommittedChanges()) return true;
        const ui = (typeof window !== 'undefined' && window.reactor && window.reactor.uiManager) || this.projectController?.uiManager;
        const name = this.currentEvent.name || `EV${String(this.currentEvent.id).padStart(3, '0')}`;
        const decision = ui && ui.promptUnsavedChanges
            ? await ui.promptUnsavedChanges(name, { saveLabel: this._t('common.apply') })
            : 'cancel';
        if (isCurrent && !isCurrent()) return false;
        if (decision === 'save') return this.applyChanges();
        if (decision === 'discard') {
            // Leaving for another event keeps the window where it is; closing it closes it.
            if (closing) this.cancelChanges(); else this.leaveEvent();
            return true;
        }
        return false;
    }

    /**
     * Let go of the open event without closing the window, its edits not applied: the next event
     * opens in the same place (the window does not hide, recenter or leave its screen).
     */
    leaveEvent() {
        if (this.onCancel) this.onCancel(this.sourceEvent);
        this.pageEditor = null;
        this.currentPageIndex = 0;
    }

    /** Escape and the window's ×: it closes, asking first about edits not yet applied. */
    async requestClose() {
        if (!this.isOpen()) return false;
        // A field still being typed in takes its value first (its change comes on blur), so Escape asks about it.
        const overlay = typeof document !== 'undefined' ? document.getElementById('event-editor-modal') : null;
        const active = overlay && overlay.ownerDocument && overlay.ownerDocument.activeElement;
        if (active && active !== overlay && overlay.contains(active) && typeof active.blur === 'function') active.blur();
        if (!await this.resolvePendingChanges({ closing: true })) return false;
        if (this.isOpen()) this.cancelChanges();
        return true;
    }

    /** The map is about to change: the window closes, asking first about unapplied edits. */
    async closeForMapChange({ ask = true } = {}) {
        if (!this.isOpen()) return true;
        if (ask && !await this.resolvePendingChanges({ closing: true })) return false;
        if (this.isOpen()) this.cancelChanges();
        return true;
    }

    /** The open event was moved on the map behind the window: its place there is the one shown. */
    followMapMove(event) {
        if (!event || event !== this.sourceEvent || !this.isOpen()) return;
        for (const target of [this.currentEvent, this.cancelBaseline]) {
            if (target) { target.x = event.x; target.y = event.y; }
        }
        for (const [id, value] of [['event-position-x', event.x], ['event-position-y', event.y]]) {
            const field = document.getElementById(id);
            if (field) field.value = String(value);
        }
    }

    _hideEditor() {
        const modal = document.getElementById('event-editor-modal');
        // Popped out, its window hides with it and keeps its screen for the next event.
        if (typeof RREventEditorWindow !== 'undefined' && RREventEditorWindow.isPoppedOut()) RREventEditorWindow.hidePopout();
        if (modal) {
            modal.style.display = 'none';
        }
        // The event it held is no longer outlined on the map.
        this.mapManager?.updateEditingHighlight?.();
        this.pageEditor = null;
        // Cancel may have taken pages back: nothing keeps pointing at one of them.
        this.currentPageIndex = 0;
    }

    _currentMap() {
        const controller = this.projectController;
        const tilemap = controller && (controller.getTilemapManager
            ? controller.getTilemapManager()
            : controller.tilemapManager);
        return (tilemap && tilemap.currentMap)
            || (this.mapManager && this.mapManager.currentMap)
            || null;
    }

    _readPositionFields() {
        const map = this._currentMap();
        const event = this.currentEvent;
        if (!map || !event) return;
        const number = (id, fallback) => {
            const input = document.getElementById(id);
            const value = input ? Number(input.value) : NaN;
            return Number.isFinite(value) ? value : fallback;
        };
        event.x = Math.max(0, Math.min((map.width || 1) - 1, Math.round(number('event-position-x', event.x))));
        event.y = Math.max(0, Math.min((map.height || 1) - 1, Math.round(number('event-position-y', event.y))));
    }

    _commitChanges() {
        if (!this.currentEvent || !this.sourceEvent) return false;
        this._readPositionFields();
        const committed = this._clone(this.currentEvent);
        const eventChanged = JSON.stringify(committed) !== JSON.stringify(this.cancelBaseline);
        const changed = this.needsInitialCommit || eventChanged;
        if (changed) {
            if (this.onCommit) {
                if (this.onCommit(this.sourceEvent, committed) === false) return false;
            } else {
                this._replaceObject(this.sourceEvent, committed);
            }
        }
        // This editor only commits 2D event data; retired sidecars stay untouched.
        this.needsInitialCommit = false;
        this.cancelBaseline = this._clone(committed);
        if (changed) this.onAfterCommit?.();
        return true;
    }

    _clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    _replaceObject(target, source) {
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, this._clone(source));
    }

    /**
     * The top of the dialog: a band of the event's own fields (each a small
     * label over its controls, every control one height) and, under it, the
     * page strip: the page tabs with the page buttons at its right end.
     * Laid out in css/styles.css (.event-editor-header, .event-page-strip).
     */
    createHeader(event) {
        const top = document.createElement('div');
        top.className = 'event-editor-top';

        // Some of these strings end in a colon and some do not; the band's labels read alike without.
        const label = key => String(this._t(key)).replace(/\s*[:：]\s*$/, '');
        const header = document.createElement('div');
        header.className = 'event-editor-header';
        header.innerHTML = `
            <div class="event-header-text">
                <div class="event-header-field event-header-name">
                    <label class="event-header-label" for="event-name-field">${rrEscapeHtml(label('event.name'))}</label>
                    <input type="text" id="event-name-field" class="event-name-input database-field-value" value="${rrEscapeHtml(event.name)}" data-event-id="${event.id}">
                </div>
                <div class="event-header-field event-header-note">
                    <label class="event-header-label" for="event-note-field">${rrEscapeHtml(label('event.note'))}</label>
                    <div class="event-note-box">
                        <textarea id="event-note-field" class="event-note-input database-field-value" rows="1" spellcheck="false"
                                  data-field="note" data-event-id="${event.id}">${rrEscapeHtml(event.note)}</textarea>
                    </div>
                </div>
            </div>
            <div class="event-header-set">
                <div class="event-header-field">
                    <label class="event-header-label" for="event-position-x">${rrEscapeHtml(label('event.position'))}</label>
                    <div class="event-header-controls">
                        <span>X</span><input type="number" id="event-position-x" class="database-field-value" data-no-stepper min="0" step="1" value="${event.x}">
                        <span>Y</span><input type="number" id="event-position-y" class="database-field-value" data-no-stepper min="0" step="1" value="${event.y}">
                    </div>
                </div>
            </div>
        `;

        header.querySelector('.event-name-input').addEventListener('change', (e) => {
            event.name = e.target.value;
        });
        // The note rests at one line like every other field and opens over the page strip while it is edited;
        // at rest it says how many more lines it holds.
        const note = header.querySelector('.event-note-input'), noteBox = header.querySelector('.event-note-box');
        const noteLines = () => {
            const more = note.value.replace(/\n+$/, '').split('\n').length - 1;
            if (more > 0) noteBox.dataset.more = '+' + more; else delete noteBox.dataset.more;
        };
        noteLines();
        note.addEventListener('input', noteLines);
        note.addEventListener('blur', () => { note.scrollTop = 0; });
        note.addEventListener('change', (e) => {
            event.note = e.target.value;
        });

        if(typeof IronmoonStoryMetadata!=='undefined')IronmoonStoryMetadata.fields(header,event,this.projectController);
        top.appendChild(header);
        top.appendChild(this.createPageStrip(event));
        return top;
    }

    /** The page tabs, with the page buttons as one group at the right end of the same strip. */
    createPageStrip(event) {
        const strip = document.createElement('div');
        strip.className = 'event-page-strip';
        strip.appendChild(this.createPageTabs(event));
        strip.appendChild(this.createPageButtons());
        return strip;
    }

    /** The name a new event is given until the author names it: EV and its number. */
    static isAutomaticName(name) {
        return /^EV\d+$/.test(String(name || ''));
    }

    /** A Database record of a unit: `{ id, name }` from the enemies or the actors; null when there is none. */
    static unitRecord(unit, lists) {
        if (!unit || !(unit.id > 0)) return null;
        const list = unit.record === 'actor' ? lists && lists.actors : lists && lists.enemies;
        return (Array.isArray(list) ? list : []).find(entry => entry && Number(entry.id) === Number(unit.id)) || null;
    }

    /**
     * What the In battle row stores after a change. `current` is the event's
     * `rrUnit` (null: it does not fight yet), `change` the row's controls:
     * `{ team, record: "enemy:6", move: "" | "5", returns }`. Null is "Does not fight".
     * Choosing a side for the first time takes the first enemy (Enemy,
     * Bystander) or the first actor (Ally); a later change of side keeps the record.
     * Move is stored only when one is typed, Comes back only for an enemy.
     */
    static unitRowValue(current, change, lists) {
        const team = change && ['enemy', 'ally', 'neutral'].includes(change.team) ? change.team : '';
        if (!team) return null;
        const first = list => (Array.isArray(list) ? list : []).find(entry => entry && entry.id > 0) || null;
        let record = '', id = 0;
        if (current) {
            const [kind, number] = String(change.record || '').split(':');
            if ((kind === 'enemy' || kind === 'actor') && Math.floor(Number(number) || 0) > 0) { record = kind; id = Math.floor(Number(number)); }
        }
        // A first choice of side, and a fighter that has no record yet, take the first record of the side's kind.
        if (!id && (!current || team !== 'neutral')) {
            const mine = team === 'ally' ? first(lists && lists.actors) : first(lists && lists.enemies);
            const other = team === 'ally' ? first(lists && lists.enemies) : first(lists && lists.actors);
            if (mine) { record = team === 'ally' ? 'actor' : 'enemy'; id = mine.id; }
            else if (other) { record = team === 'ally' ? 'enemy' : 'actor'; id = other.id; }
        }
        const next = Object.assign({}, current || {}, { team, record, id });
        // A bystander needs no record; every fighter has one.
        if (!id) delete next.record;
        const move = String(change.move == null ? '' : change.move).trim();
        if (move !== '') next.move = Math.max(1, Math.min(20, Math.floor(Number(move) || 4)));
        else delete next.move;
        // Comes back is an enemy's only. Set from its box (`returns` given), it is kept only where it differs from
        // what the enemy record says (Database › Enemies), so the event follows its enemy otherwise.
        if (team !== 'enemy') delete next.returns;
        else if (change.returns !== undefined) {
            if (!!change.returns === EventEditor.recordComesBack(next, lists && lists.enemies)) delete next.returns;
            else next.returns = !!change.returns;
        }
        return next;
    }

    /** Whether the enemy record a row fights as comes back by its own setting (`rrBattle.comesBack`). */
    static recordComesBack(row, enemies) {
        return !!row && row.record === 'enemy' && (Array.isArray(enemies) ? enemies : [])
            .some(entry => entry && entry.id === row.id && entry.rrBattle && entry.rrBattle.comesBack === true);
    }

    /** Whether a defeated enemy row stands again when its map is entered: its own Comes back, else its enemy record's. */
    static unitComesBack(row, enemies) {
        if (!row || row.team !== 'enemy') return false;
        return typeof row.returns === 'boolean' ? row.returns : EventEditor.recordComesBack(row, enemies);
    }

    /** A unit an event is by a `<unit: …>` tag (its Note or a page comment) while it has no row; null otherwise. */
    static tagUnit(event) {
        if (!event || event.rrUnit || typeof FightCommandEditor === 'undefined') return null;
        const unit = FightCommandEditor.unitOf(event);
        return unit && unit.from !== 'row' ? unit : null;
    }

    /** What the In battle row shows for a tag unit, and stores once the row is changed: `{ team, record, id, move }`. */
    static tagRow(unit) {
        if (!unit) return null;
        const row = { team: unit.team, record: unit.record, id: unit.id };
        if (!unit.id) delete row.record;
        if (unit.move > 0) row.move = unit.move;
        return row;
    }

    /**
     * The page a tag unit fights on while its other pages sit out: a
     * `<unit: …>` comment is read on the page that holds it, a row on every
     * page, so changing the row would make the event fight on pages
     * where it does not today. 0 when a row changes nothing: a Note tag, a
     * one-page event, a comment on every page.
     */
    static rowWidens(event) {
        const unit = EventEditor.tagUnit(event);
        if (!unit || unit.from !== 'comment') return 0;
        const tagged = page => ((page && page.list) || []).some(command => command && (command.code === 108 || command.code === 408)
            && /<unit\s*:/i.test(String((command.parameters && command.parameters[0]) || '')));
        return (event.pages || []).every(tagged) ? 0 : unit.page;
    }

    /**
     * Makes a tag unit a row: writes `rrUnit` from the tag and takes every
     * `<unit: …>` tag out of the event's Note and its pages' comments (a
     * comment line left empty goes with it). Returns whether the event changed.
     */
    static useUnitRow(event) {
        const unit = EventEditor.tagUnit(event);
        if (!unit) return false;
        const tag = /<unit\s*:\s*[^>]*>/gi;
        event.rrUnit = EventEditor.tagRow(unit);
        const note = String(event.note || '');
        if (/<unit\s*:/i.test(note)) {
            event.note = note.split('\n').map(line => {
                const rest = line.replace(tag, '');
                return rest === line ? line : (rest.trim() === '' ? null : rest);
            }).filter(line => line !== null).join('\n');
        }
        for (const page of event.pages || []) {
            const list = (page && page.list) || [];
            for (let i = list.length - 1; i >= 0; i--) {
                const command = list[i];
                if (!command || (command.code !== 108 && command.code !== 408)) continue;
                const text = String((command.parameters && command.parameters[0]) || '');
                const rest = text.replace(tag, '');
                if (rest === text) continue;
                if (rest.trim() !== '') { command.parameters[0] = rest.trim(); continue; }
                // The line is gone; a comment's next line becomes its first.
                if (command.code === 108 && list[i + 1] && list[i + 1].code === 408) list[i + 1].code = 108;
                list.splice(i, 1);
            }
        }
        return true;
    }

    /**
     * The event in battles on the map (runtime/reactor_fight.js): its side,
     * the Database record it fights as, how far it walks a turn in a Tactical
     * battle, and whether a defeated enemy comes back. Stored as
     * `event.rrUnit`; "Does not fight" removes it. A unit made by a
     * `<unit: …>` tag shows in the same controls; changing one stores the
     * row and takes the tag out.
     */
    /**
     * The Vehicle row: which vehicle of the Vehicles page this event is, and the way it faces. Stored as
     * `event.rrVehicle` (`{ type, yaw }`); "None" removes it. The event is then that vehicle standing on the map:
     * it wears the vehicle's own picture or model unless a page gives it another, and OK boards it (an event
     * that has commands of its own is boarded by Get On Reactor Vehicle instead, so its commands still run).
     */

    /**
     * The name an event made a unit takes: its record's, while its own is
     * still the automatic one or the one this row gave it (`given`). Null
     * when its name stays: the author typed it, or the record has none.
     */
    static nameAfterUnit(name, unit, lists, given) {
        const record = EventEditor.unitRecord(unit, lists);
        if (!record || !record.name) return null;
        if (!EventEditor.isAutomaticName(name) && name !== given) return null;
        return record.name;
    }

    /**
     * The name an event takes back when it stops being a unit: the one this
     * row replaced (`given.was`), while its name is still the one the row
     * gave (`given.name`). Null when its name stays: the author typed it.
     */
    static nameWithoutUnit(name, given) {
        return given && name === given.name && typeof given.was === 'string' ? given.was : null;
    }

    /** Gives the event its record's name where `nameAfterUnit` says so, in the data and in the Name field. */
    _nameAfterUnit(event, unit, lists) {
        const given = this._unitGivenName && this._unitGivenName.event === event ? this._unitGivenName : null;
        const name = EventEditor.nameAfterUnit(event.name, unit, lists, given ? given.name : null);
        if (name === null) return;
        // The name the row first replaced is kept for the way back.
        const was = given && event.name === given.name ? given.was : event.name;
        event.name = name;
        this._unitGivenName = { event, name, was };
        const field = document.getElementById('event-name-field');
        if (field) field.value = name;
    }

    /** "Does not fight" again: the name this row gave goes back to the one it replaced, in the data and in the Name field. */
    _nameWithoutUnit(event) {
        const given = this._unitGivenName && this._unitGivenName.event === event ? this._unitGivenName : null;
        const name = EventEditor.nameWithoutUnit(event.name, given);
        if (name === null) return;
        event.name = name;
        this._unitGivenName = null;
        const field = document.getElementById('event-name-field');
        if (field) field.value = name;
    }

    /**
     * Create left column: the page's settings
     */
    createLeftColumn(event) {
        const column = document.createElement('div');
        column.className = 'event-left-column';
        column.style.display = 'flex';
        column.style.flexDirection = 'column';
        column.style.minHeight = '0';

        // Page configuration container (will be populated by renderCurrentPage)
        const pageConfig = document.createElement('div');
        pageConfig.className = 'event-page-config';
        pageConfig.style.flex = '1';
        pageConfig.style.overflowY = 'auto';
        pageConfig.style.overflowX = 'hidden';
        pageConfig.style.minHeight = '0';
        column.appendChild(pageConfig);

        return column;
    }

    /**
     * Create page management buttons
     */
    createPageButtons() {
        const buttonContainer = document.createElement('div');
        buttonContainer.className = 'event-page-buttons';

        const buttons = [
            { label: this._t('event.newPage'), action: 'new' },
            { label: this._t('event.copyPage'), action: 'copy' },
            { label: '粘贴为新页', action: 'paste' },
            { label: this._t('event.deletePage'), action: 'delete' },
            { label: this._t('event.clearPage'), action: 'clear' },
            { label: '覆盖当前页', action: 'replace', more: true },
            { label: '撤销页操作', action: 'undoPaste', more: true, disabled: !this.pasteUndoStack?.length },
            { label: '重做页操作', action: 'redoPaste', more: true, disabled: !this.pasteRedoStack?.length }
        ];
        const more = document.createElement('details');
        more.className = 'event-actions-menu';
        const summary = document.createElement('summary');
        summary.className = 'event-page-button';
        summary.textContent = '更多';
        const menu = document.createElement('div');
        menu.className = 'event-actions-menu-body';
        more.append(summary, menu);
        more.addEventListener('keydown', e => {
            if (e.key === 'Escape' && more.open) { e.stopPropagation(); more.open = false; summary.focus(); }
        });

        buttons.forEach(btn => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = btn.label;
            button.title = btn.label;
            button.className = 'event-page-button';
            button.dataset.action = btn.action;
            button.disabled = !!btn.disabled;
            (btn.more ? menu : buttonContainer).appendChild(button);
        });
        buttonContainer.appendChild(more);

        // Add event listeners
        buttonContainer.addEventListener('click', (e) => {
            if (e.target.classList.contains('event-page-button')) {
                if (!e.target.dataset.action) return;
                more.open = false;
                this.handlePageButtonClick(e.target.dataset.action);
            }
        });

        return buttonContainer;
    }

    /**
     * Create page tabs
     */
    createPageTabs(event) {
        const tabContainer = document.createElement('div');
        tabContainer.className = 'event-page-tabs';

        event.pages.forEach((page, index) => {
            const tab = document.createElement('button');
            tab.type = 'button';
            tab.textContent = page.ironmoonName ? `${index+1} · ${page.ironmoonName}` : this._t('event.page', { number: index + 1 });
            tab.className = 'event-page-tab' + (index === this.currentPageIndex ? ' active' : '');
            tab.dataset.pageIndex = index;

            tab.addEventListener('click', () => {
                this.switchToPage(index);
            });

            tabContainer.appendChild(tab);
        });

        // Many pages scroll inside the strip; the page in view keeps its tab in view when the strip changes size.
        if (typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(() => tabContainer.querySelector('.event-page-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })).observe(tabContainer);
        }

        return tabContainer;
    }

    /**
     * Create right column for event commands/contents
     */
    createRightColumn(event) {
        const column = document.createElement('div');
        column.className = 'event-right-column';
        column.style.display = 'flex';
        column.style.flexDirection = 'column';
        column.style.minHeight = '0';
        column.style.flex = '1';

        const contentsArea = document.createElement('div');
        contentsArea.className = 'event-contents-area';
        contentsArea.style.flex = '1';
        contentsArea.style.backgroundColor = 'var(--color-bg-surface)';
        contentsArea.style.border = '1px solid var(--color-bg-input-alt)';
        contentsArea.style.borderRadius = '4px';
        contentsArea.style.padding = '8px';
        contentsArea.style.overflowY = 'auto';
        contentsArea.style.minHeight = '0';

        // Filled by updateContentsColumn (renderCurrentPage) before it is shown.
        column.appendChild(contentsArea);

        return column;
    }

    /**
     * Render the current page configuration
     */
    renderCurrentPage() {
        const pageConfig = document.querySelector('.event-page-config');
        if (!pageConfig) return;

        pageConfig.innerHTML = '';

        const currentPage = this.currentEvent.pages[this.currentPageIndex];
        if (!currentPage) return;

        const pageEditor = this.pageEditor = new EventPageEditor(
            this.databaseManager,
            this.projectController,
            this
        );

        if(typeof IronmoonEventBlocks!=='undefined')pageEditor.renderBlockConfiguration(pageConfig,currentPage,this.currentPageIndex);
        else pageEditor.renderPageConfiguration(pageConfig, currentPage, this.currentPageIndex);
        if(typeof IronmoonStoryMetadata!=='undefined') {
            const fields=document.createElement('div');fields.style.flexShrink='0';
            IronmoonStoryMetadata.pageField(fields,currentPage,this.currentPageIndex,()=>{
                const tab=document.querySelector(`.event-page-tab[data-page-index="${this.currentPageIndex}"]`);
                if(tab)tab.textContent=`${this.currentPageIndex+1} · ${IronmoonStoryMetadata.pageName(currentPage,this.currentPageIndex)}`;
            });
            pageConfig.prepend(fields);
        }

        // Update right column
        this.updateContentsColumn();

        // Update tab highlighting
        this.updateTabHighlighting();
    }

    /**
     * Update contents column with current page data
     */
    updateContentsColumn() {
        const contentsArea = document.querySelector('.event-contents-area');
        if (!contentsArea) return;

        const currentPage = this.currentEvent.pages[this.currentPageIndex];
        // A refresh that arrives after the dialog closed (a language change) may find the page gone.
        if (!currentPage) return;

        contentsArea.innerHTML = '';

        // Create header with info
        const header = document.createElement('div');
        header.className = 'database-section-header event-commands-banner';
        header.style.marginBottom = '12px';
        header.textContent = typeof IronmoonEventBlocks!=='undefined'?'执行流程 · 从上到下'
            :`事件内容 · ${(currentPage.list || []).filter(row => row.code !== 0 && row.code !== 657).length} 行`;
        header.title='行数不包含插入位置和折叠的参数注释；正文、分支和结构结束行均计入。';
        header.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px';
        const insert=document.createElement('button');insert.type='button';insert.className='rr-btn-secondary';
        insert.textContent='插入指令';insert.title='在选中行之前插入（Insert）；双击已有动作进行编辑';
        insert.onclick=()=>this.commandList.newCommand(currentPage,this.currentPageIndex);header.append(insert);
        const edit=document.createElement('button');edit.type='button';edit.className='rr-btn-secondary';
        edit.textContent='编辑指令';edit.title='编辑选中的指令（Enter／F2）';
        edit.onclick=()=>{
            const selected=this.commandList.selectedIndices;
            if(selected.length!==1||currentPage.list[selected[0]]?.code===0){RRDialog.alert('请先选择一条已有指令。');return;}
            this.commandList.editCommand(selected[0],currentPage,this.currentPageIndex);
        };header.append(edit);
        const tests=document.createElement('details');tests.className='event-actions-menu';
        const testSummary=document.createElement('summary');testSummary.className='rr-btn-secondary';testSummary.textContent='测试';
        const testMenu=document.createElement('div');testMenu.className='event-actions-menu-body';
        tests.append(testSummary,testMenu);
        tests.onkeydown=e=>{if(e.key==='Escape'&&tests.open){e.stopPropagation();tests.open=false;testSummary.focus();}};
        for(const [label,selected] of [['测试本页',false],['测试所选指令',true]]){
            const test=document.createElement('button');test.type='button';test.className='rr-btn-secondary';test.textContent=label;
            test.onclick=()=>{tests.open=false;IronmoonEventTest.show(this,selected,header.ownerDocument);};testMenu.append(test);
        }
        header.append(tests);
        contentsArea.appendChild(header);

        // Render interactive command list
        const commandListContainer = document.createElement('div');
        contentsArea.appendChild(commandListContainer);

        this.commandList.renderCommandList(commandListContainer, currentPage, this.currentPageIndex);
    }

    /**
     * Update tab highlighting
     */
    updateTabHighlighting() {
        const tabs = document.querySelectorAll('.event-page-tab');
        tabs.forEach((tab, index) => {
            const active = index === this.currentPageIndex;
            tab.classList.toggle('active', active);
            // With many pages the strip scrolls: the page in view keeps its tab in view.
            if (active) tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        });
    }

    /**
     * Switch to a different page
     */
    switchToPage(pageIndex) {
        this.currentPageIndex = pageIndex;
        this.renderCurrentPage();
    }

    /**
     * Handle page button clicks
     */
    handlePageButtonClick(action) {
        switch (action) {
            case 'new':
                this.addNewPage();
                break;
            case 'copy':
                this.copyCurrentPage();
                break;
            case 'paste':
                this.pasteEventPage();
                break;
            case 'replace':
                this.pasteEventPage(true);
                break;
            case 'undoPaste':
                this.stepPagePaste(false);
                break;
            case 'redoPaste':
                this.stepPagePaste(true);
                break;
            case 'delete':
                this.deleteCurrentPage();
                break;
            case 'clear':
                this.clearCurrentPage();
                break;
        }
    }

    /**
     * Add a new event page
     */
    addNewPage() {
        if(this.currentEvent.pages.length>=20){RRDialog.alert('最多新建到 20 页；已有更多页的数据保持不变。');return;}
        const newPage = this.createDefaultPage();
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this.projectController)) {
            newPage.ironmoonId = IronmoonDefoldBridge.freshId('page');
        }
        const index=this.currentPageIndex+1;
        this.recordPageChange(index, null, newPage);
        this.currentEvent.pages.splice(index,0,newPage);
        this.currentPageIndex = index;

        // Refresh the entire editor
        const container = document.querySelector('.event-editor-container');
        if (container) {
            this.showEventEditor(container, this.currentEvent);
        }
    }

    /**
     * Copy current page to clipboard
     */
    copyCurrentPage() {
        const currentPage = this.currentEvent.pages[this.currentPageIndex];
        this.clipboard = JSON.parse(JSON.stringify(currentPage)); // Deep clone
        this.clipboardContext = typeof IronmoonDefoldBridge !== 'undefined'
            ? IronmoonDefoldBridge.clipboardContext(this.projectController) : null;
        if (typeof ReactorClipboard !== 'undefined') {
            ReactorClipboard.write('eventPage', { page: this.clipboard, context: this.clipboardContext });
        }
    }

    /**
     * Paste event page from clipboard
     */
    async pasteEventPage(replace=false) {
        const targetEvent = this.currentEvent;
        const targetPage = targetEvent.pages[this.currentPageIndex];
        if(!replace&&targetEvent.pages.length>=20){RRDialog.alert('最多新建到 20 页；已有更多页的数据保持不变。');return;}
        let pageData = null, context = this.clipboardContext;
        if (typeof ReactorClipboard !== 'undefined') {
            const clipboardData = await ReactorClipboard.read('eventPage');
            pageData = clipboardData?.payload?.page || null;
            context = clipboardData?.payload?.context;
        } else {
            pageData = this.clipboard;
        }
        if (this.currentEvent !== targetEvent || this.currentEvent.pages[this.currentPageIndex] !== targetPage) return;

        if (!pageData) {
            await RRDialog.alert(this._t('event.noPageClipboard'), { title: this._t('event.pastePage') });
            return;
        }
        try {
            if (typeof IronmoonDefoldBridge !== 'undefined') IronmoonDefoldBridge.checkClipboard(
                context, this.projectController, [pageData.list || []], [pageData]);
        } catch (error) { await RRDialog.alert(error.message, { kind: 'warning' }); return; }

        if(replace){
            const stamp=JSON.stringify(targetPage);
            if(!await RRDialog.confirm('覆盖当前页的条件、图像和指令？可撤销本次页操作。',{title:'覆盖当前页',ok:'覆盖',cancel:'取消'}))return;
            if(this.currentEvent!==targetEvent||this.currentEvent.pages[this.currentPageIndex]!==targetPage||JSON.stringify(targetPage)!==stamp)return;
        }
        const pastedPage = JSON.parse(JSON.stringify(pageData)); // Deep clone
        const index = this.currentPageIndex+(replace?0:1);
        if (typeof IronmoonDefoldBridge !== 'undefined'
            && IronmoonDefoldBridge.isProject(this.projectController?.currentProject?.path)) {
            pastedPage.ironmoonId = replace?targetPage.ironmoonId:IronmoonDefoldBridge.freshId('page');
        }
        this.recordPageChange(index, replace?targetPage:null, pastedPage);
        this.currentEvent.pages.splice(index,replace?1:0,pastedPage);
        this.currentPageIndex = index;

        // Refresh the entire editor
        const container = document.querySelector('.event-editor-container');
        if (container) {
            this.showEventEditor(container, this.currentEvent);
        }
    }

    recordPageChange(index, before, after) {
        const beforeOrder = this.currentEvent.pages.slice(), afterOrder = beforeOrder.slice();
        afterOrder.splice(index, before ? 1 : 0, ...(after ? [after] : []));
        (this.pasteUndoStack ||= []).push({ index, id: before?.ironmoonId || after?.ironmoonId,
            before, after, beforeText: JSON.stringify(before), afterText: JSON.stringify(after),
            beforeOrder, afterOrder });
        if (this.pasteUndoStack.length > 50) this.pasteUndoStack.shift();
        this.pasteRedoStack = [];
    }

    stepPagePaste(redo) {
        const from = redo ? this.pasteRedoStack : this.pasteUndoStack;
        const record = from?.[from.length - 1];
        if (!record || !this.currentEvent) return false;
        const structural = !record.before || !record.after;
        const expectedPage = redo ? record.before : record.after;
        const nextPage = redo ? record.after : record.before;
        const order = redo ? record.beforeOrder : record.afterOrder;
        const index = structural ? record.index
            : record.id ? this.currentEvent.pages.findIndex(page => page.ironmoonId === record.id) : record.index;
        const expected = redo ? record.beforeText : record.afterText;
        if (index < 0 || expectedPage && JSON.stringify(this.currentEvent.pages[index]) !== expected
            || structural && (this.currentEvent.pages.length !== order.length
                || order.some((page, i) => this.currentEvent.pages[i] !== page))) {
            RRDialog.alert('相关页又被修改或移动，请先恢复这些修改，再撤销／重做页操作；其他页保持不变。', { kind: 'warning' });
            return false;
        }
        this.currentEvent.pages.splice(index, expectedPage ? 1 : 0, ...(nextPage ? [nextPage] : []));
        from.pop();
        (redo ? (this.pasteUndoStack ||= []) : (this.pasteRedoStack ||= [])).push(record);
        this.currentPageIndex = Math.min(index, this.currentEvent.pages.length - 1);
        const container = document.querySelector('.event-editor-container');
        if (container) this.showEventEditor(container, this.currentEvent);
        return true;
    }

    /**
     * Delete current page
     */
    async deleteCurrentPage() {
        const tt = text => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        if (this.currentEvent.pages.length <= 1) {
            await RRDialog.alert(this._t('event.cannotDeleteLastPage'), { title: this._t('event.deletePage') });
            return;
        }

        // The question is about the page shown when it was asked.
        const event = this.currentEvent;
        const pageIndex = this.currentPageIndex;
        const confirmed = await RRDialog.confirm(this._t('event.deletePageConfirm'), {
            title: this._t('event.deletePage'),
            ok: tt('Delete Page'),
            danger: true
        });
        if (!confirmed || this.currentEvent !== event || this.currentPageIndex !== pageIndex || event.pages.length <= 1) return;

        this.recordPageChange(pageIndex, event.pages[pageIndex], null, null);
        this.currentEvent.pages.splice(this.currentPageIndex, 1);
        this.currentPageIndex = Math.max(0, this.currentPageIndex - 1);

        // Refresh the entire editor
        const container = document.querySelector('.event-editor-container');
        if (container) {
            this.showEventEditor(container, this.currentEvent);
        }
    }

    /**
     * Clear current page (reset to defaults)
     */
    async clearCurrentPage() {
        const tt = text => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        // The question is about the page shown when it was asked.
        const event = this.currentEvent;
        const pageIndex = this.currentPageIndex;
        const confirmed = await RRDialog.confirm(this._t('event.clearPageConfirm'), {
            title: this._t('event.clearPage'),
            ok: tt('Clear Page'),
            danger: true
        });
        if (!confirmed || this.currentEvent !== event || this.currentPageIndex !== pageIndex) return;

        const previousIdentity = this.currentEvent.pages[this.currentPageIndex]?.ironmoonId;
        const cleared = this.createDefaultPage();
        if (previousIdentity) cleared.ironmoonId = previousIdentity;
        this.recordPageChange(pageIndex, event.pages[pageIndex], cleared, null);
        this.currentEvent.pages[this.currentPageIndex] = cleared;
        const container = document.querySelector('.event-editor-container');
        if (container) this.showEventEditor(container, this.currentEvent);
    }

    /**
     * Create a default event page structure
     */
    createDefaultPage() {
        return {
            conditions: {
                actorId: 1,
                actorValid: false,
                itemId: 1,
                itemValid: false,
                selfSwitchCh: 'A',
                selfSwitchValid: false,
                switch1Id: 1,
                switch1Valid: false,
                switch2Id: 1,
                switch2Valid: false,
                variableId: 1,
                variableValid: false,
                variableValue: 0
            },
            directionFix: false,
            image: {
                tileId: 0,
                characterName: '',
                direction: 2,
                pattern: 0,
                characterIndex: 0
            },
            moveFrequency: 3,
            moveRoute: {
                list: [{ code: 0, parameters: [] }],
                repeat: true,
                skippable: false,
                wait: false
            },
            moveSpeed: 3,
            moveType: 0,
            priorityType: 1,
            stepAnime: false,
            through: false,
            trigger: 0,
            walkAnime: true,
            list: [{ code: 0, indent: 0, parameters: [] }]
        };
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = EventEditor;
}

// RPG Reactor - Database Tileset Editor
// Provides an interface for creating and editing tilesets
// Unified version combining standalone and database integration functionality

class DatabaseTilesetEditor {
    // Tilesets.json is the largest database file — each tileset carries an
    // 8192-entry flags array — so a truncate-in-place write leaves the widest
    // window in which a crash destroys the previous good copy along with the
    // new one. Falls back to a plain write when the fs implementation has no
    // renameSync (test mocks, web host shims).
    _writeFileAtomic(fs, filePath, data, options) {
        const atomic = (typeof window !== 'undefined' && window.RRWriteFileAtomicSync) || null;
        if (atomic && fs && typeof fs.renameSync === 'function') {
            atomic(fs, filePath, data, options);
        } else {
            fs.writeFileSync(filePath, data, options);
        }
    }

    constructor(app, projectPath, databaseManager, projectManager, commonUI, parentEditor) {
        // Support both old signature (app, projectPath, databaseManager)
        // and new signature (databaseManager, projectManager, commonUI, parentEditor)

        // The renderer app is optional, so the string project path identifies the old signature.
        if (typeof projectPath === 'string') {
            // Old signature: (app, projectPath, databaseManager)
            this.app = app;
            this.projectPath = projectPath;
            this.databaseManager = databaseManager;
            this.projectManager = null;
            this.commonUI = null;
            this.parentEditor = null;
        } else {
            // New signature: (databaseManager, projectManager, commonUI, parentEditor)
            this.databaseManager = app; // First arg is actually databaseManager
            this.projectManager = projectPath; // Second arg is actually projectManager
            this.commonUI = databaseManager; // Third arg is actually commonUI
            this.parentEditor = projectManager; // Fourth arg is actually parentEditor
            this.app = null;
            this.projectPath = null;
        }

        this.fs = null;
        this.path = null;
        const host = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (host?.fs && host?.path) {
            this.fs = host.fs;
            this.path = host.path;
        }
        this.currentTileset = null;
        this.selectedImageIndex = null;
        this.currentEditMode = null; // 'passage-o', 'passage-x', 'passage-4dir', 'ladder', 'bush', 'counter', 'damage', 'terrain'
        this.currentTab = 'A'; // Current layer tab: 'A', 'B', 'C', 'D', 'E', 'F', 'G'
        this.selectedTile = null; // Currently selected tile { x, y } for highlighting
        this.passageBrush = null; // 'o' | 'x' | 'star' picked in the Key, null = click-to-cycle
        this.imageCache = new Map(); // Cache rendered tileset images to avoid redrawing
        // Sheets are laid out in whatever size the project chose, so the
        // editor samples them in that step rather than assuming 48.
        this.tileSize = this.readTileSize();
        this.currentCanvas = null; // Store current canvas to update without recreating
        this.tabCanvases = []; // Canvases of a multi-layer tab, for whole-view repaints

        // Tileset editor reference (for database wrapper functionality)
        this.tilesetEditor = null;
        this.onTilesetSaved = null;

        // Initialize Node.js modules if running in NW.js
        if (!this.fs && typeof nw !== 'undefined') {
            this.fs = require('fs');
            this.path = require('path');
        }
    }

    // Get the current project path (handles both old and new signatures)
    getProjectPath() {
        if (this.projectPath) {
            return this.projectPath; // Old signature
        }
        if (this.projectManager && this.projectManager.getCurrentProject) {
            const project = this.projectManager.getCurrentProject();
            return project ? project.path : null;
        }
        return null;
    }

    assetUrl(filePath) {
        if (!filePath || /^(file|https?):\/\//i.test(filePath)) return filePath;
        if (typeof window !== 'undefined' && window.RPGReactorAssetUrl) {
            return window.RPGReactorAssetUrl(filePath);
        }

        try {
            const { pathToFileURL } = require('url');
            if (pathToFileURL) return pathToFileURL(filePath).href;
        } catch (error) {
            // Fall through for restricted hosts without Node's URL module.
        }

        let normalized = String(filePath).replace(/\\/g, '/');
        if (/^[A-Za-z]:\//.test(normalized)) normalized = '/' + normalized;
        return 'file://' + encodeURI(normalized).replace(/#/g, '%23');
    }

    /**
     * Gives every tile of `tileset` without a flag RPG Maker's starting flag
     * (RRTilesetSheets.fillFlags), growing a short array to all 8192 tiles.
     * `onView`: the record is being opened, which the Database does not count
     * as an edit. Returns how many tiles were filled.
     */
    fillMissingFlags(tileset, { onView = false } = {}) {
        const sheets = typeof RRTilesetSheets !== 'undefined' ? RRTilesetSheets : null;
        if (!tileset || !sheets) return 0;
        const flags = tileset.flags;
        // A loop, not every(): every() skips the holes this is looking for.
        let whole = Array.isArray(flags) && flags.length >= sheets.FLAG_TOTAL;
        for (let tileId = 0; whole && tileId < sheets.FLAG_TOTAL; tileId++) whole = Number.isInteger(flags[tileId]);
        if (whole) return 0;
        const fill = entry => {
            if (!Array.isArray(entry.flags)) entry.flags = [];
            return sheets.fillFlags(entry.flags);
        };
        const database = this.parentEditor;
        if (onView && database && typeof database.normalizeOnView === 'function') return database.normalizeOnView('tilesets', tileset, fill);
        return fill(tileset);
    }

    notifyTilesetSaved() {
        this.parentEditor?._recordDatabaseHistory?.();
        if (typeof this.onTilesetSaved === 'function') {
            this.onTilesetSaved(this.currentTileset);
        }
    }

    /** The project's tile size, from System.json; 48 when it says nothing. */
    readTileSize() {
        const metrics = (typeof RRTileMetrics !== 'undefined' && RRTileMetrics)
            || (typeof window !== 'undefined' && window.RRTileMetrics);
        const system = this.databaseManager && typeof this.databaseManager.getSystem === 'function'
            ? this.databaseManager.getSystem()
            : null;
        return metrics ? metrics.tileSizeOf(system) : 48;
    }

    initializeCompactUI(container, tileset) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        // Decoded sheets and tile dimensions belong to the active project.
        const projectPath = this.getProjectPath();
        if (this._cacheProjectPath !== projectPath) {
            this.imageCache.clear();
            this._sheetImages = new Map();
            this._cacheProjectPath = projectPath;
        }
        this.tileSize = this.readTileSize();

        // Set the current tileset
        this.currentTileset = tileset;
        // A tile without a flag (a short array, or a hole JSON wrote as null) gets its starting flag.
        // Opening the record is not an edit.
        this.fillMissingFlags(tileset, { onView: true });

        // Debug: Log initialization details
        console.debug('=== Initializing Compact Tileset UI ===');
        console.debug('Tileset:', tileset.name, '(ID:', tileset.id + ')');
        console.debug('Project path:', this.getProjectPath());
        console.debug('fs available:', !!this.fs);
        console.debug('path available:', !!this.path);

        container.innerHTML = `
            <div style="display: flex; flex-direction: column; height: 100%; overflow: hidden;">
                <!-- Header with the tileset name; the Database's OK and Apply write it -->
                <div style="padding: 8px 12px; border-bottom: 1px solid var(--color-border); background-color: var(--color-bg-menubar); flex-shrink: 0;">
                    <div style="display: flex; gap: 8px; align-items: center;">
                        <label style="font-size: 11px; color: var(--color-text-muted);">${tt('Name:')}</label>
                        <input type="text" id="compact-tileset-name-input" value="${rrEscapeHtml(tileset.name)}"
                               style="flex: 1; max-width: 250px; padding: 4px 8px; background-color: var(--color-bg-input-alt); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; font-size: 11px;"
                               placeholder="${tt('Tileset name')}" />
                    </div>
                </div>

                <!-- Main two-column layout -->
                <div style="display: flex; flex: 1; overflow: hidden;">
                    <!-- Left sidebar: Layer list (top) and flag editor (bottom) -->
                    <div class="rr-tileset-side" style="width: 260px; border-right: 1px solid var(--color-border); display: flex; flex-direction: column; background-color: var(--color-bg-list-item); min-height: 0; overflow-y: auto;">
                        <!-- Top: Layer list. Sized to its eleven rows rather
                             than sharing the column half-and-half with Flags:
                             an equal split left the list scrolling while the
                             panel below it had room to spare. -->
                        <div style="flex: 0 0 auto; display: flex; flex-direction: column; border-bottom: 1px solid var(--color-border); overflow: hidden;">
                            <div class="rr-db-fold-header" data-section-key="layers" style="padding: 8px; border-bottom: 1px solid var(--color-border); background-color: var(--color-bg-panel);">
                                <h3 style="margin: 0; font-size: 11px; font-weight: 600; color: var(--color-text);">${tt('Tileset Layers')}</h3>
                            </div>
                            <div style="flex: 0 0 auto; padding: 6px 8px;">
                                <div style="margin-bottom: 6px;">
                                    <h4 style="margin: 0 0 4px 0; font-size: 9px; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.5px;">${tt('Autotiles (A)')}</h4>
                                    ${this.createCompactLayerItem('A1', 0)}
                                    ${this.createCompactLayerItem('A2', 1)}
                                    ${this.createCompactLayerItem('A3', 2)}
                                    ${this.createCompactLayerItem('A4', 3)}
                                    ${this.createCompactLayerItem('A5', 4)}
                                </div>
                                <div>
                                    <h4 style="margin: 0 0 4px 0; font-size: 9px; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.5px;">${tt('Normal (B-G)')}</h4>
                                    ${this.createCompactLayerItem('B', 5)}
                                    ${this.createCompactLayerItem('C', 6)}
                                    ${this.createCompactLayerItem('D', 7)}
                                    ${this.createCompactLayerItem('E', 8)}
                                    ${this.createCompactLayerItem('F', 9)}
                                    ${this.createCompactLayerItem('G', 10)}
                                </div>
                            </div>
                        </div>

                        <!-- Bottom: Flag editor. Keeps its own height; on a short window the whole column scrolls. -->
                        <div style="flex: 1 0 auto; display: flex; flex-direction: column;">
                            <div class="rr-db-fold-header" data-section-key="flags" style="padding: 8px; border-bottom: 1px solid var(--color-border); background-color: var(--color-bg-panel);">
                                <h4 style="margin: 0; font-size: 11px; font-weight: 600; color: var(--color-text);">${tt('Flags')}</h4>
                            </div>
                            <div style="flex: 1; overflow-y: auto; padding: 8px;">
                                <!-- Flag buttons as single column list -->
                                <button class="compact-flag-btn" id="flag-passability" data-mode="passability"
                                        style="width: 100%; margin-bottom: 6px; font-size: 12px; padding: 10px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 6px; cursor: pointer; text-align: left; display: flex; align-items: center; gap: 8px;">
                                    ${DatabaseTilesetEditor.flagIcon('passability')}<span>${tt('Passability (O/X/★)')}</span>
                                </button>
                                <button class="compact-flag-btn" id="flag-4dir" data-mode="4dir"
                                        style="width: 100%; margin-bottom: 6px; font-size: 12px; padding: 10px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 6px; cursor: pointer; text-align: left; display: flex; align-items: center; gap: 8px;">
                                    ${DatabaseTilesetEditor.flagIcon('4dir')}<span>${tt('Passage (4 Dir)')}</span>
                                </button>

                                <p style="font-size: 8px; color: var(--color-text-dim); margin: 8px 0 0 0; line-height: 1.3;">
                                    ${tt('Select flag, click layer, then click tiles')}
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Right: Tabs + Preview -->
                    <div style="flex: 1; display: flex; flex-direction: column; overflow: hidden; background-color: var(--color-bg-base);">
                        <!-- Tab buttons -->
                        <div style="padding: 8px; border-bottom: 1px solid var(--color-border); background-color: var(--color-bg-list-item-alt); display: flex; gap: 6px;">
                            <button class="compact-layer-tab" data-tab="A" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-hover); border: 1px solid var(--color-accent-bright); color: var(--color-text-strong); border-radius: 3px; cursor: pointer; font-weight: 600;">${tt('A (Autotiles)')}</button>
                            <button class="compact-layer-tab" data-tab="B" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">B</button>
                            <button class="compact-layer-tab" data-tab="C" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">C</button>
                            <button class="compact-layer-tab" data-tab="D" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">D</button>
                            <button class="compact-layer-tab" data-tab="E" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">E</button>
                            <button class="compact-layer-tab" data-tab="F" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">F</button>
                            <button class="compact-layer-tab" data-tab="G" style="flex: 1; padding: 8px; font-size: 11px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; cursor: pointer;">G</button>
                        </div>

                        <div style="padding: 6px 12px; border-bottom: 1px solid var(--color-border);">
                            <label>${tt('Zoom')} <select id="tileset-preview-zoom" aria-label="${tt('Zoom')}">
                                ${[0.5, 1, 2, 3, 4, 6, 8].map(zoom => `<option value="${zoom}" ${zoom === (this.previewZoom || Math.max(1, Math.ceil(32 / this.tileSize))) ? 'selected' : ''}>${zoom * 100}%</option>`).join('')}
                            </select></label>
                        </div>
                        <!-- The key stays beside the sheet while it scrolls. -->
                        <div style="flex: 1; overflow: auto; padding: 16px; display: flex; align-items: flex-start; justify-content: safe center; gap: 16px;">
                            <!-- Sticky, so the Key — and the tool palettes it
                                 hosts — stay reachable while a tall sheet
                                 scrolls; a sheet is up to 32 rows and the
                                 brushes were a full scroll away from the tiles
                                 being painted. -->
                            <div id="flag-mode-key" style="flex: 0 0 168px; align-self: flex-start; position: sticky; top: 0; max-height: 100%; overflow-y: auto;"></div>
                            <div id="compact-tileset-canvas-container" style="flex: 0 0 auto;">
                                <p style="color: var(--color-text-muted); font-size: 10px;">${tt('Click a layer on the left to view')}</p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // The detail DOM is already mounted; bind before another record can open.
        // Set up event listeners for the compact UI
        this.setupCompactEventListeners();

        // Synchronize the key, preview and button selection with the current
        // tool state, including the neutral state after database cleanup.
        this.refreshFlagKey();

        // Load layer list thumbnails
        this.loadLayerListThumbnails();

        // Set up layer list click/double-click handlers (only once)
        this.setupLayerListHandlers();

        // Load initial tab (A by default)
        this.switchTab('A');
    }

    // Create a compact layer item for the left sidebar
    createCompactLayerItem(label, index) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const fileName = this.currentTileset.tilesetNames[index] || '';
        return `
            <div class="compact-layer-item" data-index="${index}"
                 style="margin-bottom: 3px; padding: 3px 5px; background-color: var(--color-bg-panel); border: 1px solid var(--color-border); border-radius: 3px; cursor: pointer; transition: all 0.15s;">
                <div style="display: flex; align-items: center; gap: 6px;">
                    <div class="layer-thumb-mini" style="width: 22px; height: 22px; background: var(--color-bg-surface); border: 1px solid var(--color-border-input); display: flex; align-items: center; justify-content: center; font-size: 8px; color: var(--color-text-dim); overflow: hidden; flex-shrink: 0;">
                        ${fileName ? '' : '-'}
                    </div>
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 13px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${rrEscapeHtml(fileName || tt('(None)'))}">
                            <span style="font-weight: 600; color: var(--color-accent-bright);">${label}</span>
                            <span class="compact-layer-filename" style="color: ${fileName ? 'var(--color-text)' : 'var(--color-text-muted)'}; font-weight: normal; font-size: 13px;"> - ${rrEscapeHtml(fileName || tt('(None)'))}</span>
                        </div>
                    </div>
                    <button class="rr-choose-tileset-image" data-index="${index}"
                        title="${rrEscapeHtml(tt('Choose Image'))}"
                        style="flex-shrink: 0; padding: 1px 7px; font-size: 12px; line-height: 15px; background: var(--color-accent-tint-15); color: var(--color-accent-bright); border: 1px solid var(--color-accent-border-strong); border-radius: 3px; cursor: pointer;">+</button>
                </div>
            </div>
        `;
    }

    // Load thumbnails for layer items in left sidebar
    loadLayerListThumbnails() {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        document.querySelectorAll('.compact-layer-item').forEach(item => {
            const index = parseInt(item.dataset.index);
            const fileName = this.currentTileset.tilesetNames[index];

            // Update the filename text
            const fileNameSpan = item.querySelector('span:last-child');
            if (fileNameSpan) {
                fileNameSpan.textContent = ` - ${fileName || tt('(None)')}`;
                fileNameSpan.style.color = fileName ? 'var(--color-text-muted)' : 'var(--color-text-dim)';
            }

            // Update thumbnail
            const thumbContainer = item.querySelector('.layer-thumb-mini');
            if (fileName && this.path && this.getProjectPath()) {
                const fileNameWithExt = fileName.endsWith('.png') ? fileName : fileName + '.png';
                const imagePath = this.path.join(this.getProjectPath(), 'img', 'tilesets', fileNameWithExt);

                if (this.fs && this.fs.existsSync(imagePath)) {
                    const img = document.createElement('img');
                    img.src = this.assetUrl(imagePath);
                    img.style.cssText = 'width: 100%; height: 100%; object-fit: cover; image-rendering: pixelated;';
                    thumbContainer.innerHTML = '';
                    thumbContainer.appendChild(img);
                }
            } else {
                thumbContainer.innerHTML = '-';
            }
        });
    }

    // Set up event handlers for layer list items (call once during initialization)
    setupLayerListHandlers() {
        // The "+" on an unassigned row opens the picker for that slot directly.
        // It sits inside the row, so the click has to stop before the row's own
        // select/double-click handling sees it.
        document.querySelectorAll('.rr-choose-tileset-image').forEach(button => {
            button.addEventListener('click', event => {
                event.stopPropagation();
                event.preventDefault();
                const index = parseInt(button.dataset.index, 10);
                if (Number.isNaN(index)) return;
                this.selectedImageIndex = index;
                this.selectImageFileForLayer(index);
            });
            button.addEventListener('dblclick', event => event.stopPropagation());
        });

        document.querySelectorAll('.compact-layer-item').forEach(item => {
            const index = parseInt(item.dataset.index);

            // Set up click handler
            item.addEventListener('click', () => {
                const fileName = this.currentTileset.tilesetNames[index];

                // Update tab button to show correct tab (without full switchTab which highlights all layers in tab)
                const appropriateTab = this.getTabForLayerIndex(index);

                // Update tab button styles only
                document.querySelectorAll('.compact-layer-tab').forEach(btn => {
                    if (btn.dataset.tab === appropriateTab) {
                        btn.style.backgroundColor = 'var(--color-bg-hover)';
                        btn.style.borderColor = 'var(--color-accent-bright)';
                        btn.style.fontWeight = '600';
                    } else {
                        btn.style.backgroundColor = 'var(--color-bg-panel)';
                        btn.style.borderColor = 'var(--color-border-input)';
                        btn.style.fontWeight = 'normal';
                    }
                });

                // Highlight only this specific layer
                document.querySelectorAll('.compact-layer-item').forEach(i => {
                    i.style.backgroundColor = 'var(--color-bg-panel)';
                    i.style.borderColor = 'var(--color-border)';
                });
                item.style.backgroundColor = 'var(--color-bg-hover)';
                item.style.borderColor = 'var(--color-accent-bright)';

                this.selectedImageIndex = index;

                if (fileName) {
                    this.renderCompactTilesetCanvas(fileName, index);
                } else {
                    const tt = text => window.I18n ? window.I18n.tText(text) : text;
                    const container = document.getElementById('compact-tileset-canvas-container');
                    container.innerHTML = `<p style="color: var(--color-text-muted); font-size: 10px; text-align: center;">${tt('No image assigned to this layer')}</p>`;
                }
            });

            // Set up double-click handler for selecting new image
            item.addEventListener('dblclick', () => {
                this.selectImageFileForLayer(index);
            });
        });
    }

    // Open custom image picker modal for selecting a tileset image
    selectImageFileForLayer(index) {
        const layerNames = RRTilesetSheets.SHEET_KEYS;
        const layerName = layerNames[index];

        // Show custom image picker modal
        this.showTilesetImagePicker(index, layerName);
    }

    // Show custom tileset image picker modal with file list and preview
    showTilesetImagePicker(layerIndex, layerName) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const t = key => (window.I18n ? window.I18n.t(key) : key);

        const overlay = document.createElement('div');
        overlay.className = 'rr-modal-overlay';

        const dialog = document.createElement('div');
        dialog.className = 'rr-modal';
        dialog.style.cssText = 'width: min(92vw, 1100px); height: min(88vh, 780px); display: flex; flex-direction: column;';

        const header = document.createElement('div');
        header.className = 'rr-modal-header';
        const title = document.createElement('div');
        title.className = 'rr-modal-title';
        title.textContent = `${tt('Select Tileset for')} ${layerName}`;
        const closeButton = document.createElement('button');
        closeButton.className = 'rr-modal-close';
        closeButton.type = 'button';
        closeButton.textContent = '×';
        closeButton.setAttribute('aria-label', t('common.cancel'));
        header.appendChild(title);
        header.appendChild(closeButton);

        const body = document.createElement('div');
        body.className = 'rr-modal-body';
        // `.rr-modal-body` is a padded, scrolling, gapped *column*. This one is
        // a flush two-pane row, so the direction and gap have to be overridden
        // explicitly: leaving the column direction made the list pane size to
        // its content height instead of the dialog's, so the browser's
        // `height: 100%` never resolved, nothing overflowed, and neither the
        // list nor the section rail could scroll.
        body.style.cssText = 'flex: 1; min-height: 0; display: flex; flex-direction: row; gap: 0; padding: 0; overflow: hidden;';

        // A column: a pinned "(None)" row above the searchable browser. The
        // browser sizes itself with height:100%, which cannot share a column
        // with anything else, so it is given an explicit flex basis and its own
        // height rule is cleared below.
        const listPane = document.createElement('div');
        listPane.style.cssText = 'width: 300px; flex-shrink: 0; border-right: 1px solid var(--color-border); display: flex; flex-direction: column; min-height: 0;';

        // A pinned "(None)" row, above the browser and outside it, so clearing a
        // slot stays reachable no matter what the search box is filtering to.
        const noneRow = document.createElement('div');
        noneRow.className = 'rr-picker-file-item rr-tileset-none-option';
        noneRow.tabIndex = 0;
        noneRow.setAttribute('role', 'option');
        noneRow.textContent = t('common.none');
        noneRow.style.cssText = 'flex: 0 0 auto; padding: 8px 10px; margin: 8px 8px 0 8px; cursor: pointer; border: 1px dashed var(--color-border-input); border-radius: 3px; font-size: 12px; color: var(--color-text-muted); font-style: italic; text-align: center;';

        const previewPane = document.createElement('div');
        previewPane.style.cssText = 'flex: 1; min-width: 0; background: var(--color-bg-deep); display: flex; align-items: center; justify-content: center; overflow: auto; padding: 16px;';
        const previewEmpty = () => {
            previewPane.innerHTML = '';
            const hint = document.createElement('p');
            hint.style.cssText = 'color: var(--color-text-dim); font-size: 13px;';
            hint.textContent = tt('Select a tileset to preview');
            previewPane.appendChild(hint);
        };
        previewEmpty();

        body.appendChild(listPane);
        body.appendChild(previewPane);

        const footer = document.createElement('div');
        footer.className = 'rr-modal-footer';
        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'tool-button';
        cancelButton.textContent = t('common.cancel');
        const selectButton = document.createElement('button');
        selectButton.type = 'button';
        selectButton.className = 'tool-button';
        selectButton.textContent = tt('Select This Tileset');
        selectButton.disabled = true;
        selectButton.style.opacity = '0.5';
        footer.appendChild(cancelButton);
        footer.appendChild(selectButton);

        dialog.appendChild(header);
        dialog.appendChild(body);
        dialog.appendChild(footer);
        overlay.appendChild(dialog);

        // null means nothing picked yet; '' is a real choice meaning clear the
        // slot, so the two cannot share a sentinel.
        let chosen = null;
        let browser = null;
        const detailCurrent = this.commonUI?.databaseEditor?.captureDetailContext?.() || (() => true);
        const markChosen = () => {
            selectButton.disabled = false;
            selectButton.style.opacity = '';
        };
        const close = () => {
            document.removeEventListener('keydown', onKeyDown);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        };
        const accept = () => {
            if (chosen === null || !overlay.isConnected || !detailCurrent()) return;
            this.assignTilesetToLayer(layerIndex, chosen, layerName);
            close();
        };
        function onKeyDown(event) {
            if (event.key === 'Escape') { event.preventDefault(); close(); }
        }

        listPane.appendChild(noneRow);

        const selectNone = () => {
            chosen = '';
            markChosen();
            noneRow.style.backgroundColor = 'var(--color-accent-tint-15)';
            noneRow.style.color = 'var(--color-accent-bright)';
            noneRow.style.borderColor = 'var(--color-accent-border-strong)';
            noneRow.style.borderStyle = 'solid';
            previewPane.innerHTML = '';
            const cleared = document.createElement('p');
            cleared.style.cssText = 'color: var(--color-text-dim); font-size: 13px;';
            cleared.textContent = t('common.none');
            previewPane.appendChild(cleared);
        };
        noneRow.addEventListener('click', selectNone);
        noneRow.addEventListener('dblclick', () => { selectNone(); accept(); });
        noneRow.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            selectNone();
        });

        const tilesetsDir = this.path.join(this.getProjectPath(), 'img', 'tilesets');
        const files = this.fs.existsSync(tilesetsDir)
            ? RRAssetFiles.listUnique(tilesetsDir, ['.png'])
            : null;

        if (!files) {
            listPane.innerHTML = `<p style="color: var(--color-text-muted); padding: 16px; font-size: 12px;">${tt('Tilesets directory not found')}</p>`;
        } else {
            const byName = new Map(files.map(file => [file.name, file.absolutePath]));

            const showPreview = name => {
                const absolutePath = byName.get(name);
                previewPane.innerHTML = '';
                if (!absolutePath) { previewEmpty(); return; }
                const image = document.createElement('img');
                image.src = this.assetUrl(absolutePath);
                image.style.cssText = 'max-width: 100%; max-height: 100%; image-rendering: pixelated; display: block;';
                image.addEventListener('dblclick', accept);
                previewPane.appendChild(image);
            };

            browser = RRPickerIndex.createBrowser({
                files: files.map(file => file.name),
                selectedName: this.currentTileset?.tilesetNames?.[layerIndex] || '',
                folders: true,
                searchPlaceholder: tt('Search files...'),
                emptyText: tt('No tileset images found in img/tilesets'),
                onSelect: name => {
                    chosen = name;
                    markChosen();
                    noneRow.style.backgroundColor = '';
                    noneRow.style.color = 'var(--color-text-muted)';
                    noneRow.style.borderColor = 'var(--color-border-input)';
                    noneRow.style.borderStyle = 'dashed';
                    showPreview(name);
                }
            });
            // Clear the component's own height:100% before handing it a flex
            // basis, or the two rules fight and the inner list stops scrolling.
            browser.element.style.height = 'auto';
            browser.element.style.flex = '1 1 0';
            browser.element.style.minHeight = '0';
            listPane.appendChild(browser.element);

            // Double-clicking a row assigns straight away, as it did before.
            browser.list.addEventListener('dblclick', event => {
                const item = event.target.closest('.rr-picker-file-item');
                if (item && item.dataset.fileName) {
                    chosen = item.dataset.fileName;
                    accept();
                }
            });

            const current = this.currentTileset?.tilesetNames?.[layerIndex] || '';
            if (current && byName.has(current)) {
                chosen = current;
                markChosen();
                showPreview(current);
                browser.scrollTo(current);
            }
        }

        closeButton.addEventListener('click', close);
        cancelButton.addEventListener('click', close);
        selectButton.addEventListener('click', accept);
        overlay.addEventListener('click', event => {
            // A click on the backdrop no longer closes the dialog: an accidental
            // click beside it must never cost in-progress work. Close deliberately.
        });
        document.addEventListener('keydown', onKeyDown);

        document.body.appendChild(overlay);
        this.commonUI?.databaseEditor?.registerDetailModal(overlay, close);
        browser?.focusSelected();
    }

    assignTilesetToLayer(layerIndex, baseName, layerName) {
        // Clear cache for old layer first (before overwriting)
        const oldFileName = this.currentTileset.tilesetNames[layerIndex];
        if (oldFileName) {
            this.imageCache.delete(this.baseCacheKey(layerIndex, oldFileName));
        }

        // Update tileset data. Slots past the end of a legacy nine-entry
        // array are filled rather than assigned directly, so no holes are
        // left behind for JSON.stringify to turn into nulls; the same for the
        // flags of the tiles the sheet brings.
        RRTilesetSheets.setNameAt(this.currentTileset.tilesetNames, layerIndex, baseName);
        this.fillMissingFlags(this.currentTileset);

        // Clear cache for new layer as well
        this.imageCache.delete(this.baseCacheKey(layerIndex, baseName));

        // Switch to the tab that contains this layer
        const appropriateTab = this.getTabForLayerIndex(layerIndex);
        this.switchTab(appropriateTab);

        // Refresh UI - reload thumbnails
        this.loadLayerListThumbnails();

        // Announce it, exactly as saving the tileset does.
        //
        // Assigning a sheet only updated this editor's own thumbnails, so the
        // map canvas and the tile palette — each of which captured the tileset
        // when the map opened — knew nothing about it until the Save button
        // beside the name was pressed. A sheet added to E, F or G was
        // therefore not selectable in its tab, and a tile placed from one drew
        // nothing at all, because the sheet it addresses had never been
        // loaded. This only announces; the Database modal still owns writing
        // the file, so Cancel can still put everything back.
        this.notifyTilesetSaved();

        const shown = baseName || (window.I18n ? window.I18n.t('common.none') : '(None)');
        console.debug(`Tileset ${shown} assigned to ${layerName} (index ${layerIndex})`);
        this.updateStatus(`${layerName}: ${shown}`);
    }

    // Switch to a different layer tab (shows specific layers in preview)
    switchTab(tab) {
        this.currentTab = tab;
        this.currentCanvas = null; // Clear current canvas when switching tabs
        console.debug('Switching to tab:', tab);

        // Update tab button styles
        document.querySelectorAll('.compact-layer-tab').forEach(btn => {
            if (btn.dataset.tab === tab) {
                btn.style.backgroundColor = 'var(--color-bg-hover)';
                btn.style.borderColor = 'var(--color-accent-bright)';
                btn.style.fontWeight = '600';
            } else {
                btn.style.backgroundColor = 'var(--color-bg-panel)';
                btn.style.borderColor = 'var(--color-border-input)';
                btn.style.fontWeight = 'normal';
            }
        });

        // Update layer list highlighting to match the tab
        const layerIndices = this.getLayerIndicesForTab(tab);
        document.querySelectorAll('.compact-layer-item').forEach(item => {
            const index = parseInt(item.dataset.index);
            if (layerIndices.includes(index)) {
                // Highlight layers in this tab
                item.style.backgroundColor = 'var(--color-bg-hover)';
                item.style.borderColor = 'var(--color-accent-bright)';
            } else {
                // Unhighlight other layers
                item.style.backgroundColor = 'var(--color-bg-panel)';
                item.style.borderColor = 'var(--color-border)';
            }
        });

        // Render the layers for this tab in the preview canvas
        this.renderTabPreview(tab);
    }

    bindPreviewZoom(container) {
        const zoomControl = document.getElementById('tileset-preview-zoom');
        if (zoomControl) zoomControl.onchange = () => {
            this.previewZoom = Number(zoomControl.value) || 1;
            container.querySelectorAll('canvas').forEach(canvas => this.applyPreviewZoom(canvas));
        };
    }

    applyPreviewZoom(canvas) {
        const zoom = this.previewZoom || Math.max(1, Math.ceil(32 / this.tileSize));
        canvas.style.width = `${canvas.width * zoom}px`;
        canvas.style.height = `${canvas.height * zoom}px`;
        canvas.style.maxWidth = 'none';
        canvas.style.flexShrink = '0';
        canvas.style.imageRendering = 'pixelated';
    }

    // Render preview for a specific tab (shows all layers in that tab stacked)
    renderTabPreview(tab) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = document.getElementById('compact-tileset-canvas-container');
        if (!container) return;
        const generation = this._canvasLoadGeneration = (this._canvasLoadGeneration || 0) + 1;
        const detailCurrent = this.parentEditor?.captureDetailContext?.() || (() => true);
        const isCurrent = () => generation === this._canvasLoadGeneration && detailCurrent() && container.isConnected;
        this.bindPreviewZoom(container);
        const layerIndices = this.getLayerIndicesForTab(tab);

        // Both render paths below rebuild these; clearing here keeps a canvas
        // from a previously viewed tab from being repainted after it is gone.
        this.currentCanvas = null;
        this.tabCanvases = [];

        container.innerHTML = `<p style="color: var(--color-text-muted); font-size: 10px;">${tt('Loading layers...')}</p>`;

        // Collect images for this tab
        const images = [];
        for (const index of layerIndices) {
            const fileName = this.currentTileset.tilesetNames[index];
            if (fileName && this.path && this.getProjectPath()) {
                const fileNameWithExt = fileName.endsWith('.png') ? fileName : fileName + '.png';
                const imagePath = this.path.join(this.getProjectPath(), 'img', 'tilesets', fileNameWithExt);
                if (this.fs && this.fs.existsSync(imagePath)) {
                    images.push({ index, fileName: fileNameWithExt, imagePath });
                }
            }
        }

        container.classList.toggle('tileset-empty', images.length === 0);
        if (images.length === 0) {
            // An unassigned tab used to be dead space, leaving double-clicking a
            // row in the left column as the only way in. Offer the same picker
            // here. B-G are single-slot tabs so they get one button; the A tab
            // covers A1-A5, so each sublayer gets its own rather than making the
            // button guess which one was meant.
            const perSlot = layerIndices.length > 1;
            const buttons = layerIndices.map(index => {
                const key = RRTilesetSheets.keyFromIndex(index) || '';
                const label = perSlot ? `${key} — ${tt('Choose Image')}` : tt('Choose Image');
                return `<button class="rr-choose-tileset-image tool-button" data-index="${index}"
                            style="font-size: 11px; padding: 6px 14px;">${rrEscapeHtml(label)}</button>`;
            }).join('');

            container.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 24px 12px;">
                    <p style="color: var(--color-text-muted); font-size: 10px; text-align: center; margin: 0;">${tt('No images assigned to this tab')}</p>
                    <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: center;">${buttons}</div>
                </div>`;

            container.querySelectorAll('.rr-choose-tileset-image').forEach(button => {
                button.addEventListener('click', () => {
                    const index = parseInt(button.dataset.index, 10);
                    if (Number.isNaN(index)) return;
                    this.selectedImageIndex = index;
                    this.selectImageFileForLayer(index);
                });
            });
            return;
        }

        // For single-layer tabs (B, C, D, E), render with proper canvas handling
        if (images.length === 1) {
            this.renderCompactTilesetCanvas(images[0].fileName, images[0].index);
            return;
        }

        // For multi-layer tabs (A), create stacked canvases with proper rendering
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';

        let loadedCount = 0;
        const totalImages = images.length;

        images.forEach(({ index, fileName, imagePath }) => {
            const img = new Image();
            img.onload = () => {
                if (!isCurrent()) return;
                const isSplitSheet = RRTilesetSheets.isNormalSheetIndex(index);

                // Create canvas for this layer
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                ctx.imageSmoothingEnabled = false;

                if (isSplitSheet) {
                    // B-E layers: Split in half vertically and stack
                    const halfWidth = img.width / 2;
                    const scale = 1;
                    canvas.width = halfWidth * scale;
                    canvas.height = img.height * 2 * scale;
                    canvas.style.border = '1px solid var(--color-border-input)';
                    canvas.style.imageRendering = 'pixelated';
                    canvas.style.display = 'block';

                    // Draw left half on top
                    ctx.drawImage(img, 0, 0, halfWidth, img.height, 0, 0, halfWidth * scale, img.height * scale);
                    // Draw right half on bottom
                    ctx.drawImage(img, halfWidth, 0, halfWidth, img.height, 0, img.height * scale, halfWidth * scale, img.height * scale);
                    // Draw grid
                    this.drawTilesetGrid(ctx, halfWidth, img.height * 2, scale);
                } else {
                    // A1-A5 layers
                    const layerNames = ['A1', 'A2', 'A3', 'A4', 'A5'];
                    const layerName = layerNames[index];

                    // Check if we have a cached base canvas
                    const cacheKey = this.baseCacheKey(index, fileName);
                    let baseCanvas = this.imageCache.get(cacheKey);

                    if (!baseCanvas) {
                        // For A1-A4 autotiles, show representative preview tiles only
                        if (index >= 0 && index <= 3) {
                            // A1-A4: Use autotile palette rendering
                            baseCanvas = document.createElement('canvas');
                            const baseCtx = baseCanvas.getContext('2d');
                            this.renderAutotilePalette(baseCtx, img, layerName);
                        } else {
                            // A5: Display as-is
                            const scale = 1;
                            baseCanvas = document.createElement('canvas');
                            baseCanvas.width = img.width * scale;
                            baseCanvas.height = img.height * scale;

                            const baseCtx = baseCanvas.getContext('2d');
                            baseCtx.imageSmoothingEnabled = false;
                            baseCtx.drawImage(img, 0, 0, img.width, img.height, 0, 0, img.width * scale, img.height * scale);
                            // Draw grid
                            this.drawTilesetGrid(baseCtx, img.width, img.height, scale);
                        }

                        // Cache the base canvas
                        this.imageCache.set(cacheKey, baseCanvas);
                    }

                    // Set canvas size and draw base
                    canvas.width = baseCanvas.width;
                    canvas.height = baseCanvas.height;
                    canvas.style.border = '1px solid var(--color-border-input)';
                    canvas.style.imageRendering = 'pixelated';
                    canvas.style.display = 'block';

                    ctx.drawImage(baseCanvas, 0, 0);
                }

                // Draw passage overlay
                this.drawCompactPassageOverlay(ctx, canvas.width, canvas.height, index, isSplitSheet);

                // Add click handler
                canvas.addEventListener('click', (e) => {
                    this.handleCompactCanvasClick(e, canvas, index, fileName, isSplitSheet);
                });
                this.attachPassageBrushDrag(canvas, index, isSplitSheet);

                this.tabCanvases.push({ canvas, imageIndex: index, isSplitSheet });
                this.applyPreviewZoom(canvas);
                // The pictures finish loading in any order; the column shows them A1 to A5.
                canvas.style.order = String(index);
                wrapper.appendChild(canvas);

                loadedCount++;
                if (loadedCount === totalImages) {
                    console.debug(`Tab ${tab}: Loaded ${loadedCount} layers`);
                    container.innerHTML = '';
                    container.appendChild(wrapper);
                }
            };

            img.onerror = () => {
                if (!isCurrent()) return;
                console.error(`Failed to load: ${fileName}`);
                loadedCount++;
                if (loadedCount === totalImages) {
                    container.innerHTML = '';
                    container.appendChild(wrapper);
                }
            };

            img.src = this.assetUrl(imagePath);
        });
    }

    // Get layer indices for a given tab
    getLayerIndicesForTab(tab) {
        switch(tab) {
            case 'A': return [0, 1, 2, 3, 4]; // A1-A5
            case 'B': return [5];               // B
            case 'C': return [6];               // C
            case 'D': return [7];               // D
            case 'E': return [8];               // E
            case 'F': return [9];               // F
            case 'G': return [10];              // G
            default: return [0, 1, 2, 3, 4];
        }
    }

    // Get tab for a given layer index (reverse mapping)
    getTabForLayerIndex(layerIndex) {
        if (layerIndex >= 0 && layerIndex <= 4) return 'A'; // A1-A5
        if (layerIndex === 5) return 'B';
        if (layerIndex === 6) return 'C';
        if (layerIndex === 7) return 'D';
        if (layerIndex === 8) return 'E';
        if (layerIndex === 9) return 'F';
        if (layerIndex === 10) return 'G';
        return 'A'; // Default
    }

    // Create a layer list item for the left sidebar
    setupCompactEventListeners() {
        // Tileset name input
        const nameInput = document.getElementById('compact-tileset-name-input');
        if (nameInput) {
            nameInput.addEventListener('input', (e) => {
                this.currentTileset.name = e.target.value;
                // The list row follows the name as it is typed.
                this.parentEditor?.refreshDatabaseListLabel?.(this.currentTileset, 'tilesets');
            });
        }

        // Tab buttons
        document.querySelectorAll('.compact-layer-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                this.switchTab(btn.dataset.tab);
            });
        });

        // Flag buttons
        document.querySelectorAll('.compact-flag-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.mode;
                this.setFlagEditMode(this.currentEditMode === mode ? null : mode);
            });
        });
    }

    setFlagEditMode(mode, { refresh = true } = {}) {
        this.currentEditMode = mode;
        this.passageBrush = null;
        this._passageBrushDrag = null;
        if (!mode) {
            this.selectedTile = null;
        }
        if (refresh) {
            this.refreshOverlays();
            this.refreshFlagKey();
        }
    }

    /** The database wrapper owns a separate compact editor instance. */
    resetFlagEditing(options) {
        this.setFlagEditMode(null, this.tilesetEditor ? { refresh: false } : options);
        this.tilesetEditor?.resetFlagEditing(options);
    }

    // Load thumbnails for all layer slots
    renderCompactTilesetCanvas(fileName, imageIndex) {
        const tt = text => window.I18n ? window.I18n.tText(text) : text;
        const container = document.getElementById('compact-tileset-canvas-container');
        if (!container) return;
        this.bindPreviewZoom(container);
        const generation = this._canvasLoadGeneration = (this._canvasLoadGeneration || 0) + 1;
        const detailCurrent = this.parentEditor?.captureDetailContext?.() || (() => true);
        const isCurrent = () => generation === this._canvasLoadGeneration && detailCurrent() && container.isConnected;

        container.innerHTML = `<p style="color: var(--color-text-muted); font-size: 11px;">${tt('Loading tileset image...')}</p>`;

        // Add .png extension if not already present
        const fileNameWithExt = fileName.endsWith('.png') ? fileName : fileName + '.png';
        const imagePath = this.path.join(this.getProjectPath(), 'img', 'tilesets', fileNameWithExt);

        // Check if file exists
        if (!this.fs.existsSync(imagePath)) {
            container.innerHTML = `<p style="color: var(--color-danger-bright); font-size: 11px;">${tt('Image file not found:')} ${rrEscapeHtml(fileName)}</p>`;
            return;
        }

        const img = new Image();
        img.onload = () => {
            if (!isCurrent()) return;
            // Determine if this is a B-E layer (indices 5-8)
            const isSplitSheet = RRTilesetSheets.isNormalSheetIndex(imageIndex);

            // Check if we have a cached base image
            const cacheKey = this.baseCacheKey(imageIndex, fileName);
            let baseCanvas = this.imageCache.get(cacheKey);

            if (!baseCanvas) {
                // Create and cache the base image
                if (isSplitSheet) {
                    // B-E layers: Split in half vertically and stack
                    const halfWidth = img.width / 2;
                    const scale = 1;

                    baseCanvas = document.createElement('canvas');
                    baseCanvas.width = halfWidth * scale;
                    baseCanvas.height = img.height * 2 * scale;

                    const baseCtx = baseCanvas.getContext('2d');
                    baseCtx.imageSmoothingEnabled = false;

                    // Draw left half on top
                    baseCtx.drawImage(img, 0, 0, halfWidth, img.height, 0, 0, halfWidth * scale, img.height * scale);
                    // Draw right half on bottom
                    baseCtx.drawImage(img, halfWidth, 0, halfWidth, img.height, 0, img.height * scale, halfWidth * scale, img.height * scale);
                    // Draw grid
                    this.drawTilesetGrid(baseCtx, halfWidth, img.height * 2, scale);
                } else {
                    // A1-A5 layers
                    const layerNames = ['A1', 'A2', 'A3', 'A4', 'A5'];
                    const layerName = layerNames[imageIndex];

                    // For A1-A4 autotiles, show representative preview tiles only
                    if (imageIndex >= 0 && imageIndex <= 3) {
                        // A1-A4: Use autotile palette rendering
                        const tempCanvas = document.createElement('canvas');
                        const tempCtx = tempCanvas.getContext('2d');
                        this.renderAutotilePalette(tempCtx, img, layerName);

                        baseCanvas = tempCanvas;
                    } else {
                        // A5: Display as-is
                        const scale = 1;

                        baseCanvas = document.createElement('canvas');
                        baseCanvas.width = img.width * scale;
                        baseCanvas.height = img.height * scale;

                        const baseCtx = baseCanvas.getContext('2d');
                        baseCtx.imageSmoothingEnabled = false;

                        // Draw the tileset image
                        baseCtx.drawImage(img, 0, 0, img.width, img.height, 0, 0, img.width * scale, img.height * scale);
                        // Draw grid
                        this.drawTilesetGrid(baseCtx, img.width, img.height, scale);
                    }
                }

                // Cache the base canvas
                this.imageCache.set(cacheKey, baseCanvas);
            }

            // Create display canvas by copying base
            const canvas = document.createElement('canvas');
            canvas.width = baseCanvas.width;
            canvas.height = baseCanvas.height;
            canvas.style.border = '1px solid var(--color-border-input)';
            canvas.style.cursor = 'crosshair';
            canvas.style.imageRendering = 'pixelated';

            const ctx = canvas.getContext('2d');
            ctx.imageSmoothingEnabled = false;

            // Copy base image
            ctx.drawImage(baseCanvas, 0, 0);

            // Draw the passage flags overlay
            this.drawCompactPassageOverlay(ctx, canvas.width, canvas.height, imageIndex, isSplitSheet);

            // Draw selection highlight if a tile is selected
            if (this.selectedTile) {
                this.drawSelectionHighlight(ctx, this.selectedTile.x, this.selectedTile.y, isSplitSheet);
            }

            // Set up click handler
            canvas.addEventListener('click', (e) => {
                this.handleCompactCanvasClick(e, canvas, imageIndex, fileName, isSplitSheet);
            });
            this.attachPassageBrushDrag(canvas, imageIndex, isSplitSheet);

            // Store current canvas info for updates
            this.currentCanvas = { canvas, ctx, imageIndex, isSplitSheet, baseCanvas };

            // Replace container content with canvas
            container.innerHTML = '';
            this.applyPreviewZoom(canvas);
            container.appendChild(canvas);
        };

        img.onerror = () => {
            if (!isCurrent()) return;
            container.innerHTML = `<p style="color: var(--color-danger-bright); font-size: 11px;">${tt('Failed to load image:')} ${rrEscapeHtml(fileName)}</p>`;
        };

        img.src = this.assetUrl(imagePath);
    }

    // Redraw just the overlay without recreating the canvas (prevents flicker)
    redrawOverlay() {
        if (!this.currentCanvas) {
            console.warn('No current canvas to redraw');
            return;
        }

        const { canvas, ctx, imageIndex, isSplitSheet, baseCanvas } = this.currentCanvas;

        // Clear and redraw from base
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(baseCanvas, 0, 0);

        // Redraw passage overlay
        this.drawCompactPassageOverlay(ctx, canvas.width, canvas.height, imageIndex, isSplitSheet);

        // Redraw selection highlight if a tile is selected
        if (this.selectedTile) {
            this.drawSelectionHighlight(ctx, this.selectedTile.x, this.selectedTile.y, isSplitSheet);
        }
    }

    /** Repaint every canvas currently on screen, whichever view is showing. */
    refreshOverlays() {
        if (this.currentCanvas) {
            this.redrawOverlay();
            return;
        }
        for (const entry of this.tabCanvases || []) {
            this.redrawCanvasOverlay(entry.canvas, entry.imageIndex, entry.isSplitSheet);
        }
    }

    // Redraw overlay on a specific canvas (for tab view with multiple canvases)
    redrawCanvasOverlay(canvas, imageIndex, isSplitSheet) {
        const ctx = canvas.getContext('2d');

        // Get the cached base canvas for this layer
        const fileName = this.currentTileset.tilesetNames[imageIndex];
        // Normalize fileName to include .png extension (must match how it was cached)
        const cacheKey = this.baseCacheKey(imageIndex, fileName);

        console.debug(`Attempting to redraw overlay for imageIndex ${imageIndex}, fileName: ${fileName}, cacheKey: ${cacheKey}`);

        const baseCanvas = this.imageCache.get(cacheKey);

        if (!baseCanvas) {
            console.warn(`No cached base canvas found for key: ${cacheKey}`);
            console.warn('Available cache keys:', Array.from(this.imageCache.keys()));
            return;
        }

        console.debug('Found base canvas, redrawing overlay');

        // Clear and redraw from base
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(baseCanvas, 0, 0);

        // Redraw passage overlay
        this.drawCompactPassageOverlay(ctx, canvas.width, canvas.height, imageIndex, isSplitSheet);

        // Redraw selection highlight if a tile is selected
        if (this.selectedTile) {
            this.drawSelectionHighlight(ctx, this.selectedTile.x, this.selectedTile.y, isSplitSheet);
        }
    }

    // Draw 48x48 grid over tileset (like map editor)
    drawTilesetGrid(ctx, width, height, scale) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.lineWidth = 1;

        const tileSize = this.tileSize * scale;

        // Draw vertical lines
        for (let x = 0; x <= width * scale; x += tileSize) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height * scale);
            ctx.stroke();
        }

        // Draw horizontal lines
        for (let y = 0; y <= height * scale; y += tileSize) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width * scale, y);
            ctx.stroke();
        }
    }

    // Render autotile palette showing representative tiles only (one per autotile kind)
    renderAutotilePalette(ctx, img, layer) {
        const canvas = ctx.canvas;
        const tileSize = this.tileSize;

        // Autotile palette layout:
        // A1: 16 kinds (8 cols × 2 rows - water types + waterfalls spread horizontally)
        // A2: 32 kinds (8 cols × 4 rows - ground autotiles)
        // A3: 32 kinds (8 cols × 4 rows - building/wall autotiles)
        // A4: 48 kinds (8 cols × 6 rows - wall and roof autotiles)

        let gridCols, gridRows;

        switch(layer) {
            case 'A1':
                gridCols = 8;
                gridRows = 2;
                break;
            case 'A2':
                gridCols = 8;
                gridRows = 4;
                break;
            case 'A3':
                gridCols = 8;
                gridRows = 4;
                break;
            case 'A4':
                gridCols = 8;
                gridRows = 6;
                break;
        }

        canvas.width = gridCols * tileSize;
        canvas.height = gridRows * tileSize;

        // Clear canvas
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = false;

        // Draw each autotile preview
        for (let row = 0; row < gridRows; row++) {
            for (let col = 0; col < gridCols; col++) {
                const destX = col * tileSize;
                const destY = row * tileSize;
                const kindIndex = row * gridCols + col;

                // Draw properly assembled autotile preview
                this.drawAutotilePreview(ctx, img, layer, kindIndex, destX, destY, tileSize);
            }
        }

        // Draw grid
        this.drawTilesetGrid(ctx, canvas.width, canvas.height, 1);
    }

    drawAutotilePreview(ctx, img, layer, kindIndex, destX, destY, tileSize) {
        // Each autotile "kind" is arranged in a 2x3 block (96px wide, 144px tall for A2-A4)
        // The top-left tile (48x48) is the preview tile used in the palette

        let srcX, srcY;

        if (layer === 'A1') {
            // A1: 8 cols × 2 rows layout
            // The kind's block and source row as MZ's Tilemap draws A1 (the map palette's table): reading kinds
            // four to a row drew another kind's art in 10 of the 16 cells, so flags went on the wrong-looking tile.
            const kindToBlock = [
                [0, 0], [0, 1], [3, 0], [3, 1], [4, 0], [7, 0], [4, 1], [7, 1],
                [0, 2], [3, 2], [0, 3], [3, 3], [4, 2], [7, 2], [4, 3], [7, 3]
            ];
            const [block, sourceRow] = kindToBlock[kindIndex] || [0, 0];

            srcX = block * tileSize * 2;  // Block position in pixels
            srcY = sourceRow * tileSize * 3;  // Source row in pixels
        } else if (layer === 'A2') {
            // A2: Ground autotiles (8 columns × 4 rows of 2x3 blocks)
            const col = kindIndex % 8;
            const row = Math.floor(kindIndex / 8);
            srcX = col * tileSize * 2;  // Each block is 2 tiles (96px) wide
            srcY = row * tileSize * 3;  // Each block is 3 tiles (144px) tall
        } else if (layer === 'A3') {
            // A3: Building/wall autotiles (8 columns × 4 rows of 2x2 blocks)
            const col = kindIndex % 8;
            const row = Math.floor(kindIndex / 8);
            srcX = col * tileSize * 2;  // Each block is 2 tiles (96px) wide
            srcY = row * tileSize * 2;  // Each block is 2 tiles (96px) tall for A3
        } else if (layer === 'A4') {
            // A4: Wall and roof autotiles (8 columns × 6 rows)
            const col = kindIndex % 8;
            const row = Math.floor(kindIndex / 8);
            srcX = col * tileSize * 2;  // Each block is 2 tiles (96px) wide

            // Calculate Y position: roofs are 3 tiles tall, walls are 2 tiles tall
            const pairIndex = Math.floor(row / 2);  // Which roof+wall pair (0, 1, or 2)
            const isWall = row % 2 === 1;
            srcY = pairIndex * tileSize * 5 + (isWall ? tileSize * 3 : 0);
        }

        // Extract just the top-left preview tile (48x48)
        ctx.drawImage(
            img,
            srcX, srcY,
            tileSize, tileSize,
            destX, destY,
            tileSize, tileSize
        );
    }

    // Get tile index in flags array for a given image and tile position
    // Based on RPG Maker MZ's tileset indexing system
    getTileIndexForImage(imageIndex, tileX, tileY, tilesPerRow) {
        // RPG Maker MZ tileset flag indices:
        // B-E tiles (imageIndex 5-8): Start at 0
        // A5 tiles (imageIndex 4): Start at 1536
        // A1 autotiles (imageIndex 0): Start at 2048
        // A2 autotiles (imageIndex 1): Start at 2816
        // A3 autotiles (imageIndex 2): Start at 4352
        // A4 autotiles (imageIndex 3): Start at 5888

        const tileOffset = tileY * tilesPerRow + tileX;

        switch(imageIndex) {
            // A1-A4 palettes show one cell per autotile KIND, and each kind
            // occupies 48 consecutive flag slots (one per shape). Indexing
            // by the raw cell offset landed every edit on a shape slot of
            // kind 0 — the runtime then read the untouched real slot, so
            // passability/ladder/terrain edits on autotiles never took
            // effect in game (and the editor overlay read back through the
            // same wrong slot, hiding it).
            case 0: // A1
                return 2048 + tileOffset * 48;
            case 1: // A2
                return 2816 + tileOffset * 48;
            case 2: // A3
                return 4352 + tileOffset * 48;
            case 3: // A4
                return 5888 + tileOffset * 48;
            case 4: // A5
                return 1536 + tileOffset;
            case 5: // B
                return 0 + tileOffset;
            case 6: // C
                return 256 + tileOffset; // B is 16x16 = 256 tiles
            case 7: // D
                return 512 + tileOffset;
            case 8: // E
                return 768 + tileOffset;
            // F and G occupy 1024-1535, the band MZ leaves unallocated between
            // E and A5. The 8192-entry flags array already covers it.
            case 9: // F
                return 1024 + tileOffset;
            case 10: // G
                return 1280 + tileOffset;
            default:
                return 0;
        }
    }

    // Draw passage overlay for compact UI
    /**
     * Draw a flag glyph with a dark outline behind it.
     *
     * The markers are painted straight onto the tileset art, so a light glyph
     * over light pixels (or a red X over red brickwork) disappeared entirely.
     * Stroking the same text underneath in near-black gives every marker an
     * edge regardless of what is behind it; `lineJoin: round` keeps the
     * corners of X and the star from spiking.
     */
    drawFlagGlyph(ctx, text, x, y, outlineWidth = 4) {
        const previous = {
            strokeStyle: ctx.strokeStyle,
            lineWidth: ctx.lineWidth,
            lineJoin: ctx.lineJoin
        };
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = outlineWidth;
        ctx.lineJoin = 'round';
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
        ctx.strokeStyle = previous.strokeStyle;
        ctx.lineWidth = previous.lineWidth;
        ctx.lineJoin = previous.lineJoin;
    }

    /**
     * Filled dot with a dark rim.
     *
     * The markers sit directly on the tile art, so a soft drop shadow was not
     * enough separation against busy or same-hued pixels; each shape carries an
     * explicit edge instead.
     */
    drawFlagDot(ctx, x, y, radius, fill) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }

    /** Chevron drawn dark-and-wide first, then the colour on top. */
    drawFlagArrow(ctx, points, color) {
        const trace = () => {
            ctx.beginPath();
            ctx.moveTo(points[0], points[1]);
            ctx.lineTo(points[2], points[3]);
            ctx.lineTo(points[4], points[5]);
        };
        const previousCap = ctx.lineCap;
        const previousJoin = ctx.lineJoin;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        trace();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = 5;
        ctx.stroke();
        trace();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.lineCap = previousCap;
        ctx.lineJoin = previousJoin;
    }

    /**
     * How much the overlay marks are scaled for the cell they sit in.
     *
     * The passage arrows and the flag icons are drawn at
     * fixed sizes chosen for a 48-pixel cell, and deliberately kept at that
     * size on a 32-pixel one so they stay legible rather than shrinking to
     * nothing. Below that the cell is smaller than the mark: a margin of 8
     * puts the left and right arrows of a 16-pixel tile on the same point, a
     * ladder icon 16 pixels tall runs into the tile beneath it, and a width of
     * `tileSize - 26` comes out negative — which `fillRect` draws *backwards*,
     * into the neighbouring tile, rather than clipping away.
     *
     * Capped at 1 so 48 and 32 are untouched.
     */
    markScale() {
        return Math.min(1, this.tileSize / 32);
    }

    /** Filled rectangle with a dark border. */
    drawFlagRect(ctx, x, y, w, h, fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        const border = Math.min(1, w / 2, h / 2);
        ctx.lineWidth = border;
        ctx.strokeRect(x + border / 2, y + border / 2, w - border, h - border);
    }

    drawCompactPassageOverlay(ctx, width, height, imageIndex, isSplitSheet) {

        const tilesX = Math.floor(width / this.tileSize);
        const tilesY = Math.floor(height / this.tileSize);

        for (let y = 0; y < tilesY; y++) {
            for (let x = 0; x < tilesX; x++) {
                // For B-E layers, flags are stored in 8-column split layout order
                // So we just use x,y directly (no remapping needed)
                const tileIndex = this.getTileIndexForImage(imageIndex, x, y, tilesX);
                const flag = this.currentTileset.flags[tileIndex] || 0;

                // Drawing coordinates (use actual canvas position x, y)
                const drawX = x * this.tileSize;
                const drawY = y * this.tileSize;
                const centerX = drawX + this.tileSize / 2;
                const centerY = drawY + this.tileSize / 2;

                const passageBits = flag & 0x0F; // Bits 0-3 for directions
                const aboveChar = flag & 0x10;   // Bit 4 for above characters

                // Draw O for fully passable tiles (bits 0-3 all clear, bit 4 also clear)
                if (passageBits === 0 && !aboveChar) {
                    ctx.fillStyle = 'rgba(120, 255, 120, 0.95)';
                    ctx.font = `bold ${28 * this.markScale()}px Arial`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    this.drawFlagGlyph(ctx, 'O', centerX, centerY);
                }

                // Draw X for fully impassable tiles (all direction bits set: 0x0F)
                if (passageBits === 0x0F) {
                    ctx.fillStyle = 'rgba(255, 60, 60, 0.95)';
                    ctx.font = `bold ${32 * this.markScale()}px Arial`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    this.drawFlagGlyph(ctx, 'X', centerX, centerY);
                }

                // Draw 4-dir passage indicators (arrows for passable, dots for blocked)
                // Don't show if we're displaying O, X, or ★
                const isO = passageBits === 0 && !aboveChar;
                const isX = passageBits === 0x0F;
                const isStar = aboveChar;

                if (!isO && !isX && !isStar) {
                    // A margin of 8 lands the left and right markers of a
                    // 16-pixel tile on the same point, so all four directions
                    // read as one blob. See markScale.
                    const s = this.markScale();
                    const margin = 8 * s;
                    const arrowSize = 6 * s;
                    const dotRadius = 3 * s;

                    // Down: bit 0 (SET = blocked, CLEAR = passable)
                    if (flag & 0x01) {
                        // Blocked - show dot
                        this.drawFlagDot(ctx, centerX, drawY + this.tileSize - margin, dotRadius, 'rgba(255, 110, 110, 0.95)');
                    } else {
                        // Passable - show outward arrow
                        this.drawFlagArrow(ctx, [centerX - arrowSize, drawY + this.tileSize - margin - arrowSize, centerX, drawY + this.tileSize - margin, centerX + arrowSize, drawY + this.tileSize - margin - arrowSize], 'rgba(120, 255, 120, 0.95)');
                    }

                    // Left: bit 1
                    if (flag & 0x02) {
                        // Blocked - show dot
                        this.drawFlagDot(ctx, drawX + margin, centerY, dotRadius, 'rgba(255, 110, 110, 0.95)');
                    } else {
                        // Passable - show outward arrow
                        this.drawFlagArrow(ctx, [drawX + margin + arrowSize, centerY - arrowSize, drawX + margin, centerY, drawX + margin + arrowSize, centerY + arrowSize], 'rgba(120, 255, 120, 0.95)');
                    }

                    // Right: bit 2
                    if (flag & 0x04) {
                        // Blocked - show dot
                        this.drawFlagDot(ctx, drawX + this.tileSize - margin, centerY, dotRadius, 'rgba(255, 110, 110, 0.95)');
                    } else {
                        // Passable - show outward arrow
                        this.drawFlagArrow(ctx, [drawX + this.tileSize - margin - arrowSize, centerY - arrowSize, drawX + this.tileSize - margin, centerY, drawX + this.tileSize - margin - arrowSize, centerY + arrowSize], 'rgba(120, 255, 120, 0.95)');
                    }

                    // Up: bit 3
                    if (flag & 0x08) {
                        // Blocked - show dot
                        this.drawFlagDot(ctx, centerX, drawY + margin, dotRadius, 'rgba(255, 110, 110, 0.95)');
                    } else {
                        // Passable - show outward arrow
                        this.drawFlagArrow(ctx, [centerX - arrowSize, drawY + margin + arrowSize, centerX, drawY + margin, centerX + arrowSize, drawY + margin + arrowSize], 'rgba(120, 255, 120, 0.95)');
                    }
                }

                // Draw star for above characters (bit 4 set)
                if (flag & 0x10) {
                    ctx.fillStyle = 'rgba(255, 215, 0, 0.95)';
                    ctx.font = `bold ${this.tileSize - 10 * this.markScale()}px Arial`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    this.drawFlagGlyph(ctx, '★', centerX, centerY);
                }

                // Draw ladder icon (bit 5 set) - in top-left corner
                if (flag & 0x20) {
                    const s = this.markScale();
                    this.drawFlagRect(ctx, drawX + 4 * s, drawY + 4 * s, 8 * s, 16 * s,
                        'rgba(160, 210, 255, 0.95)');
                    // Rungs, drawn over the outlined stile
                    ctx.fillStyle = 'rgba(30, 30, 120, 0.95)';
                    ctx.fillRect(drawX + 3 * s, drawY + 7 * s, 10 * s, 2 * s);
                    ctx.fillRect(drawX + 3 * s, drawY + 11 * s, 10 * s, 2 * s);
                    ctx.fillRect(drawX + 3 * s, drawY + 15 * s, 10 * s, 2 * s);
                }

                // Draw bush icon (bit 6 set) - a shrub in the top-right corner.
                // A plain dot was indistinguishable from every other dot on the
                // sheet; a silhouette says which flag it is at a glance.
                if (flag & 0x40) {
                    const s = this.markScale();
                    this.drawBushMark(ctx, drawX + this.tileSize - 12 * s, drawY + 4 * s, 14 * s);
                }

                // Draw counter icon (bit 7 set) - purple bar in bottom-left
                if (flag & 0x80) {
                    const s = this.markScale();
                    this.drawFlagRect(ctx, drawX + 4 * s, drawY + this.tileSize - 8 * s,
                        16 * s, 4 * s, 'rgba(210, 160, 255, 0.95)');
                }

                // Draw damage floor icon (bit 8 set) - warning symbol in bottom-right
                if (flag & 0x100) {
                    ctx.fillStyle = 'rgba(255, 100, 0, 0.95)';
                    ctx.font = `bold ${this.tileSize / 3}px Arial`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    const s = this.markScale();
                    this.drawFlagGlyph(ctx, '⚠', drawX + this.tileSize - 12 * s,
                        drawY + this.tileSize - 12 * s, 3);
                }

                // Draw terrain tag. Game_Map.terrainTag is `flags[tile] >> 12`
                // with no mask, so read it the same way — masking here would
                // show a plausible 0-15 for a flag the engine reads as garbage.
                const terrainTag = flag >>> 12;
                if (terrainTag > 0) {
                    ctx.font = `bold ${this.tileSize / 3}px Arial`;
                    ctx.textAlign = 'right';
                    ctx.textBaseline = 'top';
                    // Draw black border
                    ctx.strokeStyle = '#000000';
                    ctx.lineWidth = 3;
                    const s = this.markScale();
                    ctx.strokeText(terrainTag.toString(), drawX + this.tileSize - 4 * s, drawY + 2 * s);
                    // Draw white fill
                    ctx.fillStyle = '#FFFFFF';
                    this.drawFlagGlyph(ctx, terrainTag.toString(),
                        drawX + this.tileSize - 4 * s, drawY + 2 * s, 3);
                }
            }
        }
    }

    // Draw selection highlight overlay (like TilesetPaletteViewer)
    drawSelectionHighlight(ctx, tileX, tileY, isSplitSheet) {

        const scale = 1;
        const tileSize = this.tileSize * scale;

        // Convert logical tile coordinates to canvas coordinates
        // For B-E layers, tiles in the right half (x >= 8) are drawn in the bottom half
        let canvasX = tileX;
        let canvasY = tileY;

        if (isSplitSheet && tileX >= 8) {
            // Right half of original image (x 8-15) displays in bottom half of canvas
            canvasX = tileX - 8;  // Map x 8-15 to canvas x 0-7
            canvasY = tileY + 16; // Offset down by image height (768px / 48px = 16 tiles)
        }

        // Draw selection rectangle
        ctx.strokeStyle = '#007acc';
        ctx.lineWidth = 3;
        ctx.strokeRect(
            canvasX * tileSize,
            canvasY * tileSize,
            tileSize,
            tileSize
        );

        // Draw semi-transparent overlay
        ctx.fillStyle = 'rgba(0, 122, 204, 0.2)';
        ctx.fillRect(
            canvasX * tileSize,
            canvasY * tileSize,
            tileSize,
            tileSize
        );
    }

    // Handle canvas click for compact UI
    handleCompactCanvasClick(e, canvas, imageIndex, fileName, isSplitSheet) {
        if (!this.currentEditMode) {
            console.warn('No edit mode selected! Click a flag button first');
            return;
        }

        const rect = canvas.getBoundingClientRect();
        const localX = (e.clientX - rect.left) * canvas.width / rect.width;
        const localY = (e.clientY - rect.top) * canvas.height / rect.height;
        const x = Math.floor(localX / this.tileSize);
        const y = Math.floor(localY / this.tileSize);
        if (x < 0 || y < 0 || x >= canvas.width / this.tileSize || y >= canvas.height / this.tileSize) return;

        const tilesX = Math.floor(canvas.width / this.tileSize);
        const tilesY = Math.floor(canvas.height / this.tileSize);

        // For B-E layers, flags are stored in 8-column split layout order
        // So we just use x,y directly (no remapping needed)
        const tileIndex = this.getTileIndexForImage(imageIndex, x, y, tilesX);

        const oldFlag = this.currentTileset.flags[tileIndex] || 0;
        let currentFlag = oldFlag;

        console.debug(`Clicked canvas (${x}, ${y}) at index ${tileIndex}, current flag: ${oldFlag} (0x${oldFlag.toString(16)}), mode: ${this.currentEditMode}`);

        // Store selected tile for highlighting
        this.selectedTile = { x, y };

        // Apply the selected edit mode
        switch (this.currentEditMode) {
            case 'passability':
                // A mark picked in the Key paints its value; the pointer
                // handlers already painted this tile on pointerdown, so the
                // trailing click resolves to the same flag and no-ops.
                if (this.passageBrush) {
                    currentFlag = this.passageBrushFlag(oldFlag);
                    break;
                }
                // Cycle through: O (passable) → X (impassable) → ★ (above) → O
                const passageBits = oldFlag & 0x1F; // Bits 0-4

                if (passageBits === 0) {
                    // Currently O → change to X (set all direction bits 0-3)
                    currentFlag = (oldFlag & ~0x1F) | 0x0F;
                } else if (passageBits === 0x0F) {
                    // Currently X → change to ★ (clear all, set bit 4)
                    currentFlag = (oldFlag & ~0x1F) | 0x10;
                } else {
                    // Currently ★ or something else → change to O (clear all)
                    currentFlag = oldFlag & ~0x1F;
                }
                break;

            case '4dir':
                // Detect which quadrant of the tile was clicked to toggle that direction
                // Get click position within the tile
                const tileOffsetX = localX - (x * this.tileSize);
                const tileOffsetY = localY - (y * this.tileSize);
                const halfTile = this.tileSize / 2;

                // Determine which direction was clicked based on quadrant
                let directionBit = 0;

                // Calculate distance from center to determine which edge is closest
                const distToTop = tileOffsetY;
                const distToBottom = this.tileSize - tileOffsetY;
                const distToLeft = tileOffsetX;
                const distToRight = this.tileSize - tileOffsetX;

                const minDist = Math.min(distToTop, distToBottom, distToLeft, distToRight);

                if (minDist === distToTop) {
                    directionBit = 0x08; // Up (bit 3)
                } else if (minDist === distToBottom) {
                    directionBit = 0x01; // Down (bit 0)
                } else if (minDist === distToLeft) {
                    directionBit = 0x02; // Left (bit 1)
                } else {
                    directionBit = 0x04; // Right (bit 2)
                }

                // Toggle the clicked direction bit
                // Also clear bit 4 (above characters) as it's mutually exclusive with 4-dir
                currentFlag = (oldFlag & ~0x10) ^ directionBit;
                break;

            case 'ladder':
                // Toggle ladder bit (bit 5)
                currentFlag = oldFlag ^ 0x20;
                break;

            case 'bush':
                // Toggle bush bit (bit 6)
                currentFlag = oldFlag ^ 0x40;
                break;

            case 'counter':
                // Toggle counter bit (bit 7)
                currentFlag = oldFlag ^ 0x80;
                break;

            case 'damage':
                // Toggle damage floor bit (bit 8)
                currentFlag = oldFlag ^ 0x100;
                break;

            case 'terrain':
                // Cycle terrain tag (bits 12-15) from 0-7
                const currentTerrain = (oldFlag >>> 12) & 0x0F;
                const nextTerrain = (currentTerrain + 1) % 8; // Cycle 0→1→2→3→4→5→6→7→0
                // Clear everything from bit 12 up, not just bits 12-15. The
                // engine reads the tag as an unmasked `flag >> 12`, so leaving
                // higher bits set means the tag written here is not the tag the
                // game sees — third-party tools have been observed writing
                // 32-bit values into this array. Bits 0-11 carry every flag the
                // engine defines (passage 0x0f, star 0x10, ladder 0x20,
                // bush 0x40, counter 0x80, damage floor 0x100) and are kept.
                currentFlag = (oldFlag & 0x0FFF) | (nextTerrain << 12);
                break;
        }

        currentFlag = DatabaseTilesetEditor.keepEmptyTileStar(tileIndex, currentFlag);
        if (currentFlag !== oldFlag) {
            this.currentTileset.flags[tileIndex] = currentFlag;
            // Autotiles: mirror the flag to all 48 shape slots of the kind —
            // the runtime looks flags up by the FULL tile id (base + shape),
            // exactly as the MZ editor writes them.
            if (tileIndex >= 2048 && tileIndex < 8192) DatabaseTilesetEditor.mirrorAutotileFlag(this.currentTileset.flags, tileIndex, oldFlag, currentFlag);
            console.debug(`Flag changed: ${oldFlag} (0x${oldFlag.toString(16)}) -> ${currentFlag} (0x${currentFlag.toString(16)})`);
            this.repaintClickedCanvas(canvas, imageIndex, isSplitSheet);
            // Announce it. The map canvas holds the tileset it captured when
            // the map opened, so a passability or star change edited here
            // reached it only when the project was closed and reopened.
            // ProjectController already coalesces the burst a few seconds of
            // clicking produces.
            this.notifyTilesetSaved();
        } else {
            console.debug('Flag unchanged');
        }
    }

    /**
     * Repaint whichever canvas was clicked.
     *
     * The single-layer view keeps its canvas in `currentCanvas` with a cached
     * base; the A tab stacks several, so the clicked one is redrawn directly.
     */
    repaintClickedCanvas(canvas, imageIndex, isSplitSheet) {
        if (this.currentCanvas && this.currentCanvas.canvas === canvas) {
            this.redrawOverlay();
        } else {
            this.redrawCanvasOverlay(canvas, imageIndex, isSplitSheet);
        }
    }

    /**
     * The mark on a flag-mode button.
     *
     * Drawn as a few strokes rather than a detailed picture: these render at
     * 16px, where anything finer collapses into a smudge. `currentColor` so a
     * selected button's icon follows its text.
     */
    static flagIcon(mode) {
        const open = '<svg class="flag-mode-icon" viewBox="0 0 24 24" width="16" height="16"'
            + ' fill="none" stroke="currentColor" stroke-width="2"'
            + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
        const shapes = {
            // A circle over a cross: pass, or do not.
            passability: '<circle cx="12" cy="8" r="4.2"/><path d="M7.8 15.8l8.4 5.2M16.2 15.8l-8.4 5.2"/>',
            // Four arrows from one centre.
            '4dir': '<path d="M12 3v18M3 12h18"/><path d="M12 3l-2.6 3M12 3l2.6 3'
                + 'M12 21l-2.6-3M12 21l2.6-3M3 12l3-2.6M3 12l3 2.6M21 12l-3-2.6M21 12l-3 2.6"/>',
            // A stile: two rails and rungs.
            ladder: '<path d="M8 3v18M16 3v18M8 8h8M8 13h8M8 18h8"/>',
            // A shrub: three overlapping clumps on a line. Drawn as arcs
            // rather than as leaves on stems, which at 16px is one grey blob.
            bush: '<path d="M3.5 20h17"/>'
                + '<path d="M4.5 20a4 4 0 016.2-3.3A5 5 0 0119.5 20z"/>'
                + '<path d="M12 16.8V11M9.6 13.4L12 15M14.4 13.4L12 15"/>',
            // A counter top with a lip, seen end on.
            counter: '<path d="M3 9h18v3H3z"/><path d="M6 12v8M18 12v8"/>',
            // A hazard triangle.
            damage: '<path d="M12 4l8.5 15h-17z"/><path d="M12 10v4M12 17.2v.1"/>',
            // A tag with its hole.
            terrain: '<path d="M4 4h9l7 7-9 9-7-7z"/><circle cx="8.5" cy="8.5" r="1.4"/>',
            // A cube: the one flag that is about three dimensions.
        };
        return shapes[mode] ? `${open}${shapes[mode]}</svg>` : '';
    }

    /**
     * What the marks in the current mode mean.
     *
     * The overlays draw a lot of small glyphs and none of them announce
     * themselves. The key sits in the margin beside the sheet, and it is built
     * from the same colours the overlay uses so the two cannot drift apart in
     * appearance without drifting apart in code.
     */
    /**
     * What the marks in the current mode mean.
     *
     * Each row's mark is a small canvas drawn by the same code that draws it on
     * a tile, so the key cannot say one thing while the sheet shows another.
     * The first attempt used coloured squares and half of them came out blank,
     * because the flags that matter are drawn as glyphs rather than as tints.
     */
    static flagKeyRows(mode) {
        const tt = text => (typeof window !== 'undefined' && window.I18n)
            ? window.I18n.tText(text) : text;
        const rows = {
            passability: [
                ['pass-o', tt('Passable')],
                ['pass-x', tt('Blocked')],
                ['pass-star', tt('Drawn above characters')]
            ],
            '4dir': [
                ['dir-open', tt('Arrow: that side is open')],
                ['dir-blocked', tt('Dot: that side is blocked')]
            ],
            ladder: [['ladder', tt('Climbed vertically')]],
            bush: [['bush', tt('Covers the lower half of a character')]],
            counter: [['counter', tt('Talked and traded across')]],
            damage: [['damage', tt('Costs HP to stand on')]],
            terrain: [['terrain', tt('Tag 0-7, read by events and plugins')]],
        };
        return rows[mode] || null;
    }

    static flagKey(mode, passageBrush) {
        const rows = DatabaseTilesetEditor.flagKeyRows(mode);
        if (!rows) return '';
        const tt = text => (typeof window !== 'undefined' && window.I18n)
            ? window.I18n.tText(text) : text;
        // In passability mode the Key doubles as a palette: pick a mark and
        // clicks (and drags) paint that value instead of cycling.
        const brushOf = { 'pass-o': 'o', 'pass-x': 'x', 'pass-star': 'star' };
        const paintable = mode === 'passability';
        const items = rows.map(([mark, label]) => {
            const brush = paintable ? brushOf[mark] : null;
            const active = brush && brush === passageBrush;
            const rowAttrs = brush ? ` data-passage-brush="${brush}"` : '';
            const rowStyle = brush
                ? `cursor:pointer;border-radius:5px;padding:2px 4px;margin:0 -4px 5px -4px;`
                    + `border:1px solid ${active ? 'var(--color-accent-bright)' : 'transparent'};`
                    + `background:${active ? 'var(--color-bg-hover)' : 'transparent'};`
                : 'margin-bottom:7px;';
            return `<div${rowAttrs} style="display:flex;align-items:center;gap:8px;${rowStyle}">`
                + `<canvas class="flag-key-mark" data-mark="${mark}" width="26" height="26" `
                + `style="width:26px;height:26px;flex:0 0 26px;border-radius:4px;`
                + `background:var(--color-bg-deep);pointer-events:none;"></canvas>`
                + `<span style="font-size:10px;color:var(--color-text-muted);line-height:1.3;`
                + `pointer-events:none;">${label}</span></div>`;
        }).join('');
        const hint = paintable
            ? `<p style="font-size:9px;color:var(--color-text-dim);margin:8px 0 0 0;line-height:1.4;">`
                + tt('Click a mark to paint it — click or drag across the sheet. Click the mark again to go back to cycling.') + `</p>`
            : '';
        return `<div style="background:var(--color-bg-panel);border:1px solid var(--color-border);`
            + `border-radius:6px;padding:10px;">`
            + `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">`
            + `<h4 style="margin:0;font-size:9px;text-transform:uppercase;`
            + `letter-spacing:0.5px;color:var(--color-text-muted);">${tt('Key')}</h4>`
            + `<button type="button" class="flag-key-close" style="font-size:10px;cursor:pointer;`
            + `background:var(--color-bg-panel);color:var(--color-text);border:1px solid var(--color-border-input);`
            + `border-radius:4px;padding:3px 6px;">${tt('Close')}</button></div>${items}${hint}</div>`;
    }

    /** Redraw the tools and the key for whatever mode is selected. */
    refreshFlagKey() {
        document.querySelectorAll('.compact-flag-btn').forEach(button => {
            const active = button.dataset.mode === this.currentEditMode;
            button.style.backgroundColor = active ? 'var(--color-bg-hover)' : 'var(--color-bg-panel)';
            button.style.borderColor = active ? 'var(--color-accent-bright)' : 'var(--color-border-input)';
            button.setAttribute('aria-pressed', String(active));
        });
        const host = document.getElementById('flag-mode-key');
        if (!host) return;
        host.style.display = this.currentEditMode ? '' : 'none';
        host.innerHTML = DatabaseTilesetEditor.flagKey(this.currentEditMode, this.passageBrush);
        host.querySelector('.flag-key-close')?.addEventListener('click', () => this.resetFlagEditing());
        for (const canvas of host.querySelectorAll('canvas.flag-key-mark')) {
            this.drawKeyMark(canvas.getContext('2d'), canvas.dataset.mark, canvas.width);
        }
        for (const row of host.querySelectorAll('[data-passage-brush]')) {
            row.addEventListener('click', () => {
                const brush = row.dataset.passageBrush;
                // The same mark again puts the click back to cycling.
                this.passageBrush = this.passageBrush === brush ? null : brush;
                this.refreshFlagKey();
            });
        }
    }

    /**
     * An autotile's edit carried to its 48 shape slots (the runtime reads each slot by the full tile id). Only the
     * bits the edit changed are copied: an A4 wall top blocks the edges its shape shows (0xe02, 0xe08…), and copying
     * shape 0's whole flag opened every roof and cliff edge. Passage set back to open on a wall top gives each shape
     * its own edges again, as a new tileset has them.
     */
    static mirrorAutotileFlag(flags, baseId, oldFlag, newFlag) {
        const changed = (oldFlag ^ newFlag) >>> 0;
        if (!changed) return;
        const kind = Math.floor((baseId - 5888) / 48);
        const wallTop = baseId >= 5888 && baseId < 8192 && Math.floor(kind / 8) % 2 === 0;
        const sheets = typeof RRTilesetSheets !== 'undefined' ? RRTilesetSheets : (typeof window !== 'undefined' ? window.RRTilesetSheets : null);
        for (let shape = 1; shape < 48; shape++) {
            const id = baseId + shape;
            let flag = Number(flags[id]) || 0;
            flag = (flag & ~changed) | (newFlag & changed);
            if (wallTop && (changed & 0x0f) && (newFlag & 0x0f) === 0 && sheets?.defaultFlag) {
                flag = (flag & ~0x0f) | (sheets.defaultFlag(id) & 0x0f);
            }
            flags[id] = flag >>> 0;
        }
    }

    /**
     * Tile 0 is the empty tile of every unpainted upper layer: its passage stays a star,
     * or checkPassage stops at it and every wall under it turns walkable (O) or every
     * floor solid (X). Its other flags are free to edit.
     */
    static keepEmptyTileStar(tileIndex, flag) {
        return tileIndex === 0 ? (flag & ~0x1F) | 0x10 : flag;
    }

    /** The flag a passage brush writes, over whatever the tile had. */
    passageBrushFlag(oldFlag) {
        switch (this.passageBrush) {
            case 'o': return oldFlag & ~0x1F;
            case 'x': return (oldFlag & ~0x1F) | 0x0F;
            case 'star': return (oldFlag & ~0x1F) | 0x10;
        }
        return oldFlag;
    }

    /** Write one tile's flag with autotile mirroring, repaint, and announce. */
    writeTileFlag(canvas, imageIndex, isSplitSheet, tileIndex, newFlag) {
        newFlag = DatabaseTilesetEditor.keepEmptyTileStar(tileIndex, newFlag);
        const oldFlag = this.currentTileset.flags[tileIndex] || 0;
        if (newFlag === oldFlag) return false;
        this.currentTileset.flags[tileIndex] = newFlag;
        // Autotiles: mirror the flag to all 48 shape slots of the kind — the
        // runtime looks flags up by the FULL tile id (base + shape).
        if (tileIndex >= 2048 && tileIndex < 8192) DatabaseTilesetEditor.mirrorAutotileFlag(this.currentTileset.flags, tileIndex, oldFlag, newFlag);
        this.repaintClickedCanvas(canvas, imageIndex, isSplitSheet);
        this.notifyTilesetSaved();
        return true;
    }

    /**
     * Sweep-paint the picked passage mark across the sheet.
     *
     * The Key's O/X/star rows are a palette: with one picked, a click paints
     * that value and a drag paints every tile the pointer crosses — retreading
     * a tile is idempotent, so a wobbly sweep cannot cycle anything. With no
     * mark picked the canvases keep their click-to-cycle behaviour untouched.
     */
    attachPassageBrushDrag(canvas, imageIndex, isSplitSheet) {
        if (!canvas || canvas.dataset.passageBrushDrag) return;
        canvas.dataset.passageBrushDrag = '1';

        const cellAt = event => {
            const rect = canvas.getBoundingClientRect();
            const scaleX = canvas.width / rect.width;
            const scaleY = canvas.height / rect.height;
            const lastX = Math.max(0, Math.floor(canvas.width / this.tileSize) - 1);
            const lastY = Math.max(0, Math.floor(canvas.height / this.tileSize) - 1);
            const clamp = (value, last) => Math.max(0, Math.min(last, value));
            return {
                x: clamp(Math.floor(((event.clientX - rect.left) * scaleX) / this.tileSize), lastX),
                y: clamp(Math.floor(((event.clientY - rect.top) * scaleY) / this.tileSize), lastY)
            };
        };

        const paint = cell => {
            const tilesX = Math.floor(canvas.width / this.tileSize);
            const tileIndex = this.getTileIndexForImage(imageIndex, cell.x, cell.y, tilesX);
            const oldFlag = this.currentTileset.flags[tileIndex] || 0;
            this.selectedTile = { x: cell.x, y: cell.y };
            this.writeTileFlag(canvas, imageIndex, isSplitSheet, tileIndex,
                this.passageBrushFlag(oldFlag));
        };

        canvas.addEventListener('pointerdown', event => {
            if (this.currentEditMode !== 'passability' || !this.passageBrush) return;
            event.preventDefault();
            const cell = cellAt(event);
            this._passageBrushDrag = { imageIndex, last: cell };
            canvas.setPointerCapture?.(event.pointerId);
            paint(cell);
        });

        canvas.addEventListener('pointermove', event => {
            const drag = this._passageBrushDrag;
            if (!drag || drag.imageIndex !== imageIndex) return;
            const cell = cellAt(event);
            if (cell.x === drag.last.x && cell.y === drag.last.y) return;
            drag.last = cell;
            paint(cell);
        });

        const release = event => {
            if (!this._passageBrushDrag) return;
            this._passageBrushDrag = null;
            canvas.releasePointerCapture?.(event.pointerId);
        };
        canvas.addEventListener('pointerup', release);
        canvas.addEventListener('pointercancel', release);
    }

    /**
     * One key mark, drawn with the same helpers the tile overlay uses.
     *
     * The size is the key swatch rather than a tile, so positions are scaled
     * from the tile geometry instead of copied from it.
     */
    drawKeyMark(ctx, mark, size) {
        const mid = size / 2;
        ctx.clearRect(0, 0, size, size);
        const tint = colour => { ctx.fillStyle = colour; ctx.fillRect(0, 0, size, size); };
        const glyph = (text, colour) => {
            ctx.fillStyle = colour;
            ctx.font = `bold ${Math.round(size * 0.62)}px Arial`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, mid, mid + 1);
        };
        switch (mark) {
            case 'pass-o': glyph('O', 'rgba(120, 230, 120, 0.98)'); break;
            case 'pass-x': glyph('X', 'rgba(255, 110, 110, 0.98)'); break;
            case 'pass-star': glyph('\u2605', 'rgba(255, 220, 110, 0.98)'); break;
            case 'dir-open':
                this.drawFlagArrow(ctx, [mid - 5, mid + 4, mid, mid - 5, mid + 5, mid + 4],
                    'rgba(140, 220, 255, 0.98)');
                break;
            case 'dir-blocked': this.drawFlagDot(ctx, mid, mid, 4, 'rgba(255, 130, 130, 0.98)'); break;
            case 'ladder':
                this.drawFlagRect(ctx, mid - 5, 4, 10, size - 8, 'rgba(160, 210, 255, 0.95)');
                ctx.fillStyle = 'rgba(30, 30, 120, 0.95)';
                for (let i = 0; i < 3; i++) ctx.fillRect(mid - 6, 8 + i * 5, 12, 2);
                break;
            case 'bush': this.drawBushMark(ctx, 4, 3, size - 8); break;
            case 'counter':
                this.drawFlagRect(ctx, 4, mid - 2, size - 8, 5, 'rgba(210, 160, 255, 0.95)');
                break;
            case 'damage': glyph('\u26a0', 'rgba(255, 140, 40, 0.98)'); break;
            case 'terrain': glyph('3', 'rgba(255, 235, 130, 0.98)'); break;
            default: if (classes) break;
        }
    }

    /**
     * The unmarked render of a layer, from the cache the tab canvases are built
     * from. Everything on screen has the flag overlay drawn over it; this is
     * what it was drawn over.
     */
    cachedBaseCanvas(imageIndex) {
        if (!this.imageCache) return null;
        const key = this.baseCacheKey(imageIndex);
        return (key && this.imageCache.get(key)) || null;
    }

    /**
     * The key a layer's base render is cached under.
     *
     * Writers and readers use the filename with its extension.
     */
    baseCacheKey(imageIndex, fileName = null) {
        const name = fileName
            || (this.currentTileset && this.currentTileset.tilesetNames[imageIndex]);
        if (!name) return null;
        return `${imageIndex}_${name.endsWith('.png') ? name : name + '.png'}`;
    }

    /**
     * A shrub, drawn small enough to survive a tile corner.
     *
     * Two lobes over a stem on a ground line: enough silhouette to be told from
     * the dots and bars the other flags use.
     */
    drawBushMark(ctx, x, y, size) {
        const green = 'rgba(80, 225, 80, 0.98)';
        const dark = 'rgba(12, 70, 12, 0.95)';
        ctx.save();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = dark;
        ctx.fillStyle = green;
        ctx.beginPath();
        ctx.arc(x + size * 0.34, y + size * 0.52, size * 0.30, 0, Math.PI * 2);
        ctx.arc(x + size * 0.66, y + size * 0.52, size * 0.30, 0, Math.PI * 2);
        ctx.arc(x + size * 0.50, y + size * 0.34, size * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + size * 0.5, y + size * 0.62);
        ctx.lineTo(x + size * 0.5, y + size * 0.92);
        ctx.strokeStyle = dark;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + size * 0.14, y + size * 0.94);
        ctx.lineTo(x + size * 0.86, y + size * 0.94);
        ctx.stroke();
        ctx.restore();
    }

    updateStatus(message) {
        if (this.parentEditor && this.parentEditor.updateStatus) {
            this.parentEditor.updateStatus(message);
        }
    }

    /**
     * Show tileset detail view (for database modal)
     */
    showTilesetEditorDetail(container, tileset) {
        container.innerHTML = '';
        container.style.overflow = 'hidden';
        container.style.display = 'flex';
        container.style.flexDirection = 'column';

        // Debug: Log current project state
        console.debug('=== showTilesetEditorDetail ===');
        console.debug('Current project:', this.projectManager ? this.projectManager.getCurrentProject() : 'NO PROJECT MANAGER');
        console.debug('Current project path:', this.projectManager && this.projectManager.getCurrentProject() ? this.projectManager.getCurrentProject().path : 'NO PROJECT');

        // Create tileset editor container within the detail panel
        const editorContainer = document.createElement('div');
        editorContainer.style.cssText = 'display: flex; flex-direction: column; height: 100%; overflow: hidden;';

        // Append to DOM FIRST so elements exist when we initialize
        container.appendChild(editorContainer);

        // Initialize tileset editor if not already done
        const currentProject = this.projectManager ? this.projectManager.getCurrentProject() : null;
        if (!this.tilesetEditor && currentProject) {
            console.debug('Creating new DatabaseTilesetEditor with project path:', currentProject.path);
            this.tilesetEditor = new DatabaseTilesetEditor(
                this.databaseManager,
                this.projectManager,
                this.commonUI,
                this.parentEditor
            );
        } else {
            if (this.tilesetEditor) {
                console.debug('Reusing existing DatabaseTilesetEditor, current projectPath:', this.tilesetEditor.projectPath);
            }
        }

        if (!this.tilesetEditor) {
            const tt = text => window.I18n ? window.I18n.tText(text) : text;
            container.innerHTML = `<p style="color: var(--color-danger-bright); text-align: center; margin-top: 100px;">${tt('Failed to initialize tileset editor')}</p>`;
            return;
        }

        this.tilesetEditor.onTilesetSaved = (savedTileset) => {
            if (!savedTileset) return;
            this.databaseManager.updateTileset(savedTileset.id, savedTileset);
            // The map canvas and the tile palette each captured this tileset
            // when the map opened, so neither notices a sheet being assigned.
            // Announce the save rather than reaching into them from here.
            if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
                document.dispatchEvent(new CustomEvent('rr-tileset-saved', {
                    detail: { tilesetId: savedTileset.id }
                }));
            }
            if (this.parentEditor?._activeDatabaseList?.type === 'tilesets') {
                this.parentEditor._activeDatabaseList.mutationGeneration++;
                this.parentEditor._activeDatabaseList.refresh();
            }
        };

        // Initialize the compact UI for modal display (now that container is in DOM)
        this.tilesetEditor.initializeCompactUI(editorContainer, tileset);
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = DatabaseTilesetEditor;
}

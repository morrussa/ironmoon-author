// RPG Rebuilder - Main Entry Point (Refactored)
// This is the main orchestrator that coordinates all subsystems

class RPGReactor {
    // Legacy integrations retain access to the same preview manager.
    get videoSurfacePreviewManager() { return this.mediaSurfacePreviewManager; }
    set videoSurfacePreviewManager(value) { this.mediaSurfacePreviewManager = value; }

    constructor() {
        this.instanceBroker = typeof EditorInstanceBroker !== 'undefined'
            ? EditorInstanceBroker.startForCurrentApp()
            : null;

        // Core managers (data layer)
        this.projectManager = new ProjectManager();
        this.databaseManager = new DatabaseManager();

        // UI and Controller layer
        this.uiManager = null;
        this.projectController = null;
        this.audioPlayer = null;
        this.playtestManager = null;
        this.databaseEditorUI = null;
        this.sidebarResizer = null;
        this.buildManager = null;
        this.pluginManager = null;
        this.resourceManager = null;

        // Map editing subsystems
        this.tilemapManager = null;
        this.regionManager = null;
        this.mapEditor = null;
        this.tilesetEditor = null;
        this.tilesetPaletteViewer = null;
        this.eventManager = null;
        this.mediaSurfacePreviewManager = null;

        // PERFORMANCE: Cache last displayed coordinates to avoid unnecessary DOM updates
        this.lastDisplayedCoords = { x: null, y: null };

        // Initialize
        this.init();
    }

    async init() {
        if (this.relaunchFramelessForWine()) return;

        this.centerWindowOnStartup();

        // Set application icon for taskbar/dock (important for Linux)
        this.setApplicationIcon();

        // The method profiler wraps the tile renderers and the map editor's
        // paint calls, so every tile drawn pays for a timing call and a
        // counter. It is a diagnostic: switched on only when asked for, with
        // localStorage 'rr.perfProfiler' set to '1' or RR_PERF_PROFILER in
        // the environment, and every wrap site already checks it exists.
        if (RPGReactor.perfProfilerRequested()) window.perfProfiler = new PerformanceProfiler();

        // Wait for DOM to be ready
        if (document.readyState === 'loading') {
            await new Promise(resolve => {
                document.addEventListener('DOMContentLoaded', resolve);
            });
        }

        this.applyCompatibilityWindowFixes();

        // Initialize Effekseer runtime for animation previews (delayed to ensure library is loaded)
        // Use setTimeout to allow Effekseer library to fully initialize

        if (window.I18n) window.I18n.apply(document);

        // Initialize UI Manager with callbacks to this main app
        this.uiManager = new UIManager({
            newProject: () => this.projectController.newProject(),
            openProject: () => this.projectController.openProject(),

            closeProject: () => this.projectController.closeProject(),
            exit: () => this.projectController.requestApplicationClose(),
            saveProject: () => this.projectController.saveProject(),
            saveProjectAs: () => this.projectController.saveProjectAs(),
            saveAll: () => this.projectController.saveAll(),
            playtest: () => this.playtest(),
            openDatabase: (type) => this.openDatabase(type),
            showAudioPlayer: () => this.audioPlayer.showAudioPlayer(),
            showOptions: () => this.optionsManager.show(),

            showResourceManager: () => this.resourceManager?.show(),
            showAbout: () => this.showAbout(),
            getMapEditor: () => this.mapEditor,
            getEventManager: () => this.eventManager,
            // The history Ctrl+Z and the toolbar's Undo step: the tool holding the map, else the map editor's.
            getBuildHistory: () => (this.lightingManager?.active ? this.lightingManager
                : this.mediaSurfaceManager?.panel ? this.mediaSurfaceManager.historyOwner() : null),
            toggleEventMode: () => this.toggleEventMode(),
            disableEventModeIfActive: () => this.disableEventModeIfActive(),

                    });

        // Initialize Sidebar Resizer for resizable panels
        this.sidebarResizer = new SidebarResizer();
        this.sidebarResizer.initialize();

        // Keep sidebar layout correct on window resize and scale toolbar icons.
        // A window drag fires resize many times a frame; each pass re-reads
        // the saved sidebar sizes and forces layout to measure the toolbar,
        // so the work waits for the next frame and runs once there. A resize
        // that left the width alone cannot change what fits on the toolbar.
        window.addEventListener('resize', () => {
            if (this._resizeFrame) return;
            this._resizeFrame = requestAnimationFrame(() => {
                this._resizeFrame = null;
                if (this.sidebarResizer) {
                    this.sidebarResizer.refresh();
                }
                this.resetSidebarScroll();
                if (window.innerWidth !== this._toolbarScaledWidth) this.scaleToolbarIcons();
            });
        });
        // The bar's natural width also moves when its labels change: a language
        // switch rewrites them, and the web font that sets them arrives after
        // the first layout, so a measurement taken at show time is too narrow.
        window.addEventListener('rr-language-changed', () => this.scaleToolbarIcons());
        // The tool panels are built from keys when they open; one up during a language switch is built again.
        window.addEventListener('rr-language-changed', () => {
            // The bar keeps its Models panel mounted; dropping it has the next render mount it anew.
            this.lightingManager?.refreshLanguage?.();
            if (this.mediaSurfaceManager?.panel) this.mediaSurfaceManager.render();
        });
        document.fonts?.ready?.then?.(() => this.scaleToolbarIcons());

        // Initialize Project Controller
        this.projectController = new ProjectController(
            this.projectManager,
            this.databaseManager,
            this.uiManager
        );
        for (const [id, direction] of [['map-zoom-out', -1], ['map-zoom-in', 1], ['map-zoom-reset', 0]]) {
            document.getElementById(id)?.addEventListener('click', () => {
                const tilemap = this.projectController.getTilemapManager();
                if (!tilemap?.currentMap) return;
                tilemap.setMapZoom(direction === 0 ? tilemap.referenceZoomScale() : tilemap.nextZoomScale(tilemap.container.scale.x, direction));
            });
        }

        if (typeof nw !== 'undefined') {
            const appWindow = nw.Window.get();
            appWindow.on('close', () => {
                if (this.projectController.allowApplicationClose) {
                    nw.App.quit();
                    return;
                }
                this.projectController.requestApplicationClose();
            });
        }

        // Set up callback for when maps are loaded
        this.projectController.onMapLoaded = () => {
            this.databaseEditorUI?.tilesetEditor?.resetFlagEditing?.();
            // The grid is rebuilt with the map canvas, which knows nothing of
            // the preference — so it comes up hidden unless it is told again.
            this.applyShowGridPreference(this.optionsManager?.getShowGrid());

            // Remember current event mode state
            const wasInEventMode = this.eventManager ? this.eventManager.eventMode : false;

            this.showTilesetPalette();

            // Initialize or recreate map editor for tile painting
            if (!this.mapEditor && this.tilesetPaletteViewer) {
                this.mapEditor = new MapEditor(
                    this.projectController.getTilemapManager(),
                    this.tilesetPaletteViewer
                );

                // Give palette viewer reference to map editor for auto-toggling erase mode
                this.tilesetPaletteViewer.setMapEditor(this.mapEditor);

                // Set region manager reference
                this.mapEditor.setRegionManager(this.projectController.getRegionManager());

                // Set up coordinate tracking callback for tileset mode
                this.mapEditor.onCoordinatesChange = (x, y) => {
                    this.updateMapCoordinates(x, y);
                };

                // Set up undo/redo state change callback
                this.mapEditor.onUndoStateChange = (canUndo, canRedo) => {
                    this.uiManager.updateUndoRedoButtons(canUndo, canRedo);
                };

                // Register with project controller so it can update references when switching projects
                this.projectController.setMapEditor(this.mapEditor);

                // PERFORMANCE: Wrap MapEditor methods for profiling
                if (window.perfProfiler) {
                    perfProfiler.wrapMethod(this.mapEditor, 'paintTile', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'updateTilePreview', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'hideTilePreview', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'toggleShadow', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'paintRectangle', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'paintCircle', 'MapEditor');
                    perfProfiler.wrapMethod(this.mapEditor, 'eraseTile', 'MapEditor');
                }
            } else if (this.mapEditor) {
                // Update MapEditor's references in case they changed (e.g., project switch)
                // This ensures it has the current TilemapManager
                this.projectController.bindMapEditorSurfaces();
            }

            // Re-setup map interaction for the new map (important when switching maps)
            if (this.mapEditor) {
                this.mapEditor.setupMapInteraction();

                // Clear undo history when loading a new map
                this.mapEditor.clearUndoHistory();
            }

            // Initialize event manager
            if (!this.eventManager) {
                this.eventManager = new EventManager(
                    this.projectController,
                    this.databaseManager
                );

                // Set sidebar resizer reference
                if (this.sidebarResizer) {
                    this.eventManager.setSidebarResizer(this.sidebarResizer);
                }

            }

            // Always reinitialize event layer with current TilemapManager
            // This is important when switching projects or maps
            this.eventManager.initializeEventLayer(this.projectController.getTilemapManager());
            this.projectController.eventManager = this.eventManager;

            this.registerMapHistory();
            this.mapHistory?.mapChanged();

            // Set current map for event manager
            if (this.eventManager) {
                const currentMap = this.projectController.getTilemapManager().currentMap;
                this.eventManager.setCurrentMap(currentMap);

                // Set up coordinate tracking callback
                this.eventManager.onCoordinatesChange = (x, y) => {
                    this.updateMapCoordinates(x, y);
                };

                // Set up undo/redo state change callback
                this.eventManager.onUndoStateChange = (canUndo, canRedo) => {
                    this.uiManager.updateUndoRedoButtons(canUndo, canRedo);
                };

                // Clear undo history when loading a new map
                this.eventManager.clearUndoHistory();
            }

            // Set up zoom change callback
            const tilemapManager = this.projectController.getTilemapManager();
            if (tilemapManager) {
                this.applyAutotileAnimationPreference(this.optionsManager.getAnimateAutotiles());
                tilemapManager.onZoomChange = () => {
                    this.updateMapZoom();
                    // Labels are world-sized rasters; redraw them at the new zoom so they stay sharp.
                    this.eventManager?.updateLabelResolution?.();
                };
            }

            // Reapply ownership after binding the new map; loading a map must
            // not silently turn painting back on underneath another tool.
            if (wasInEventMode && this.eventManager) this.eventManager.setEventMode(true);
            else if (this.lightingManager?.active) this.claimMapTool('lighting');
            // The Build bar stays up with the tool that was in hand (Media Surfaces is per map: the bar takes over).
            else if (this.tilesetPaletteViewer) this.tilesetPaletteViewer.selectLayer(this.tilesetPaletteViewer.currentLayer || 'A');
            else this.claimMapTool('paint');

            // Update map info banner
            this.updateMapInfoBanner();
            this.updateMapCoordinates(null, null);
            this.mediaSurfacePreviewManager?.setMap(
                this.projectController.getTilemapManager()?.currentMap,
                this.projectController.getTilemapManager()
            );
        };

        // Initialize Audio Player
        this.audioPlayer = new AudioPlayer();

        // Initialize Options Manager (theme/preferences modal)
        this.optionsManager = new OptionsManager();
        window.addEventListener('rr-autotile-animation-changed', (event) => {
            this.applyAutotileAnimationPreference(event.detail.enabled);
        });
        document.getElementById('map-autotile-animation')?.addEventListener('change', (event) => {
            this.optionsManager.setAnimateAutotiles(event.currentTarget.checked);
        });
        this.applyAutotileAnimationPreference(this.optionsManager.getAnimateAutotiles());

        // Grid and passage overlays share the current 2D viewport.
        window.addEventListener('rr-show-grid-changed', (event) => {
            this.applyShowGridPreference(event.detail.enabled);
        });
        document.getElementById('map-grid')?.addEventListener('change', (event) => {
            this.optionsManager.setShowGrid(event.currentTarget.checked);
        });
        const gridCheckbox = document.getElementById('map-grid');
        if (gridCheckbox) gridCheckbox.checked = this.optionsManager.getShowGrid();
        document.getElementById('map-passage')?.addEventListener('change', (event) => {
            this.projectController?.tilemapManager?.setPassageVisible?.(event.currentTarget.checked);
        });

        this.installEscapeToDeselect();
        this.playtestManager = { playtestProcess: null, ownsGpu() { return !!this.playtestProcess; } };

        // Initialize project resource browser and safe asset operations
        this.resourceManager = new ResourceManager(this.projectController, this.uiManager);

        // Set up UI event handlers
        this.uiManager.setupEventHandlers();

        // Set up NW.js native menu
        this.uiManager.setupNativeMenu();

        // Set up keyboard shortcuts
        this.uiManager.setupKeyboardShortcuts();

        // Set up database navigation
        this.setupDatabaseNavigation();

        // PERFORMANCE: Wrap main.js methods for profiling
        if (window.perfProfiler) {
            perfProfiler.wrapMethod(this, 'updateMapCoordinates', 'Main');
        }

        // Start with welcome screen (Pixi will initialize when project loads)
        this.uiManager.showWelcomeScreen();

        // DevTools can be toggled via Help > Developer Tools or F12

        // Pixi is initialized in ProjectController, no RendererManager needed

        // Disable browser context menu on canvas and canvas container
        document.addEventListener('contextmenu', (e) => {
            if (e.target.tagName === 'CANVAS' || e.target.id === 'canvas-container') {
                e.preventDefault();
                return false;
            }
        });

        // Auto-load last opened project
        if (typeof nw !== 'undefined' && process.env.IRONMOON_EDITOR_PROJECT) {
            await this.projectController.openProjectAtPath(process.env.IRONMOON_EDITOR_PROJECT);
        } else {
            await this.projectController.checkAutoLoadProject();
        }
        // Sync current project with audio player if a project was loaded
        if (this.projectController.isProjectLoaded()) {
            this.audioPlayer.setCurrentProject(this.projectController.getCurrentProject());
        }

        // Dismiss the plain loading screen as soon as initialization is complete.
        setTimeout(() => {
            const splash = document.getElementById('splash-screen');
            if (splash) {
                splash.style.transition = 'opacity 0.5s';
                splash.style.opacity = '0';
                // The fading splash still covers the window; without this it
                // swallows every click on the map until display:none lands.
                splash.style.pointerEvents = 'none';
                setTimeout(() => {
                    splash.style.display = 'none';
                }, 500);
            }
        }, 0);
        if (typeof nw !== 'undefined' && process.env.IRONMOON_EDITOR_QA_PROJECT) {
            // QA observes the initialized editor, not the loading overlay.
            await new Promise(resolve => setTimeout(resolve, 650));
            const smoke=process.env.IRONMOON_EDITOR_RM_QA ? 'ironmoon-rm-qa.cjs'
                : process.env.IRONMOON_EDITOR_WORLD_QA ? 'ironmoon-world-model-qa.cjs'
                : process.env.IRONMOON_EDITOR_STORY_QA ? 'ironmoon-story-qa.cjs'
                : process.env.IRONMOON_EDITOR_SCENE_QA ? 'ironmoon-scene-qa.cjs'
                : process.env.IRONMOON_EDITOR_REFERENCE_QA ? 'ironmoon-references.cjs'
                : process.env.IRONMOON_EDITOR_FOCUS_QA ? 'ironmoon-focus.cjs'
                : process.env.IRONMOON_EDITOR_PRUNE_QA ? 'ironmoon-prune.cjs' : 'ironmoon-editor.cjs';
            await require(require('path').resolve('tests/smoke',smoke))(this, window, {clipboard:ReactorClipboard});
        }
    }

    applyAutotileAnimationPreference(enabled) {
        const next = enabled !== false;
        const tilemapManager = this.projectController?.getTilemapManager?.() || this.tilemapManager;
        if (tilemapManager?.setA1AnimationEnabled) {
            tilemapManager.setA1AnimationEnabled(next);
        }

        const checkbox = document.getElementById('map-autotile-animation');
        if (checkbox) checkbox.checked = next;
    }

    /**
     * Escape lets go of whatever is held.
     *
     * Every selection in the map workspace was sticky: a tile picked from the
     * palette, an area lifted with a right-drag, an event clicked on. The only
     * way out of any of them was to pick something else, so there was no way to
     * simply stop painting — and a held stamp keeps painting on the next click
     * whether or not that was still wanted.
     *
     * Ordered, so one press does one thing: the stamp first, since it is the
     * most surprising to be carrying, then the event, then the tile.
     */
    installEscapeToDeselect() {
        if (typeof window === 'undefined') return;
        window.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            // A dialog, a menu or a text field owns Escape while it is up.
            const target = event.target;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
                || target.isContentEditable)) return;
            // (The event editor's overlay is always in the page, hidden: only one on screen counts.)
            if (Array.from(document.querySelectorAll('.modal-overlay, .rr-modal-overlay, #database-modal'))
                .some(el => el.getClientRects().length > 0)) return;
            if (this.releaseMapSelection()) event.preventDefault();
        });
    }

    /** Drop the topmost held selection. Returns whether anything was let go. */
    releaseMapSelection() {
        if (this.mapEditor?.mapStamp) {
            this.mapEditor.clearMapStamp();
            return true;
        }
        if (this.eventManager?.selectedEvent ||
            Number.isInteger(this.eventManager?.selectedTileX) ||
            Number.isInteger(this.eventManager?.selectedTileY)) {
            this.eventManager.selectEvent(null);
            return true;
        }
        if (this.tilesetPaletteViewer?.selectedTiles?.length) {
            this.tilesetPaletteViewer.clearSelection();
            // The ghost under the cursor is drawn on hover and redrawn on the
            // next move, so dropping the selection alone left the last tile
            // sitting on the map until the mouse twitched.
            this.mapEditor?.hideTilePreview?.();
            this.mapEditor?.clearPreview?.();
            return true;
        }
        return false;
    }

    /** Apply the map grid preference to the current 2D viewport. */
    applyShowGridPreference(enabled) {
        const on = enabled === true;
        this.projectController?.tilemapManager?.setGridVisible?.(on);
        const checkbox = document.getElementById('map-grid');
        if (checkbox) checkbox.checked = on;
    }

    // Playtest orchestration
    async playtest() {
        const project = this.projectController.getCurrentProject();
        if (!project) {
            this.uiManager.showMapNote?.(window.I18n ? window.I18n.t('status.noProjectLoaded') : 'No project loaded');
            return;
        }
        if(typeof IronmoonFormDrafts!=='undefined'&&!await IronmoonFormDrafts.close(this.projectController))return;
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.isProject(project.path)) {
            if (!await this.projectController.eventManager?.eventEditor?.resolvePendingChanges?.()
                && this.projectController.eventManager?.eventEditor?.hasUncommittedChanges?.()) return;
        }

        // Best-effort repair — a failure here (e.g. unreadable System.json)
        // must not abort the playtest with an unhandled rejection.
        if (this.projectController.repairInvalidSystemMapReferences) {
            try {
                await this.projectController.repairInvalidSystemMapReferences();
            } catch (e) {
                console.warn('repairInvalidSystemMapReferences failed:', e);
            }
        }

        // Save the project (current map + database + MapInfos) before
        // launching, so the playtest process reads current data from disk.
        // Preview import validates the exact isolated snapshot before building.
        const saved = await this.projectController.saveAll({ validate: false });
        if (!saved) {
            // saveAll says in its own dialog what could not be saved; the note adds that the playtest did not start.
            this.uiManager.showMapNote?.(window.I18n ? window.I18n.t('status.playtestSaveFailed') : 'Playtest cancelled: project could not be saved');
            return;
        }

        // Stop any audio playing in the editor before launching playtest
        if (this.audioPlayer) {
            this.audioPlayer.stopExternal();
        }

        const bridge = typeof IronmoonDefoldBridge !== 'undefined' ? IronmoonDefoldBridge : null;
        const success = bridge.launch(this.playtestManager, project.path,
            this.playtestManager.authorSourceMap || this.projectController.tilemapManager?.currentMap?.id, this.uiManager);
        this.playtestManager.authorSourceMap=null;
        if (!success) {
            this.uiManager.showMapNote?.(window.I18n ? window.I18n.t('status.playtestNotImplemented') : 'Playtest mode not yet implemented');
        }
    }

    // Show about dialog
    showAbout() {
        const modal = document.getElementById('about-modal');
        if (!modal) return;
        const keys = window.RRKeyboardNavigation;
        const close = () => {
            modal.style.display = 'none';
            modal._rrModalKeys?.leave();
        };
        const trap = keys?.modal(modal, { onEscape: close, container: () => modal.querySelector('.modal-content') || modal });
        for (const closeButton of modal.querySelectorAll('.modal-close, [data-about-close]')) {
            if (closeButton._rrAboutClose) continue;
            closeButton._rrAboutClose = true;
            closeButton.addEventListener('click', close);
        }
        modal.style.display = 'flex';
        trap?.enter();
    }

    // Show plugin manager

    // One map input owner. Managers release listeners before the next owner
    // becomes active; their local painting-resume flags cannot win a handoff.
    /**
     * The dock beside the map for its own panels. Shown while a panel is in
     * it, hidden when the last leaves; the canvases size themselves from
     * their container on a resize event, which a dock change does not fire
     * on its own.
     */
    mapSideDock() { return document.getElementById('map-side-dock'); }
    dockMapPanel(panel) {
        const dock = this.mapSideDock();
        if (!dock) return false;
        dock.appendChild(panel);
        if (dock.hidden) { dock.hidden = false; window.dispatchEvent(new Event('resize')); }
        return true;
    }
    undockMapPanel(panel) {
        const dock = this.mapSideDock();
        if (panel?.parentElement) panel.parentElement.removeChild(panel);
        if (dock && !dock.hidden && !dock.children.length) { dock.hidden = true; window.dispatchEvent(new Event('resize')); }
    }

    claimMapTool(owner) {
        if (this._changingMapTool) return;
        this._changingMapTool = true;
        this.mapTool = owner;
        try {
            if (owner !== 'media') {
                this.mediaSurfaceManager?.close();
                this.projectController?.mediaSurfacePreviewManager?.authoring?.editor?.close(true);
            }
            if (owner !== 'lighting') this.lightingManager?.setActive(false);
            if (owner !== 'imageLayers') this.mapImageLayersManager?.close();
            if (owner !== 'events') window.RRBattleSetup?.close?.();
            if (owner !== 'events' && this.eventManager?.eventMode) this.eventManager.setEventMode(false);
            const map = this.mapEditor, palette = this.tilesetPaletteViewer;
            if (owner !== 'paint') {
                if (map?.shadowPenMode) map.setShadowPenMode(false);
                if (map?.eraserMode) map.setEraserMode(false);
                this.projectController?.getRegionManager?.()?.setVisible(false);
            } else {
                // A drawing button is an explicit return to painting, even
                // when the model tab was the last visible palette context.
                if (palette?.currentLayer === 'M' || palette?.currentLayer === 'T' || palette?.currentLayer === 'P') palette.selectLayer(palette.lastPaintLayer || 'A');
                if (map && !map.currentTool && !map.shadowPenMode) map.setTool('pencil');
                this.projectController?.getRegionManager?.()?.setVisible(palette?.currentLayer === 'R');
            }
            map?.setEnabled(owner === 'paint');
            if (owner === 'paint') map?.setupMapInteraction?.();
            this.syncMapToolButtons();
            this.projectController?.mediaSurfacePreviewManager?.syncToolInteraction?.();
        } finally { this._changingMapTool = false; }
    }

    syncMapToolButtons() {
        const owner = this.mapTool, map = this.mapEditor;
        document.body.dataset.authorMode=owner==='events'?'events':'paint';
        const toolbar=document.getElementById('toolbar');
        if(toolbar){
            let drawing=false;
            for(const node of toolbar.children){
                if(node.dataset.i18n==='toolbar.tileset')drawing=true;
                if(node.dataset.i18n==='toolbar.tools')drawing=false;
                if(node.classList.contains('toolbar-separator'))node.hidden=drawing&&owner==='events';
            }
        }
        document.querySelectorAll('[data-author-mode]').forEach(button=>{
            const active=owner===button.dataset.authorMode;
            button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
        });
        for (const [selector,tool] of [['#toolbar-event-manager-btn','events']]) {
            const on = owner === tool;
            const button=document.querySelector(selector);button?.classList.toggle('active',on);button?.setAttribute('aria-pressed',String(on));
        }
        window.RRBattleSetup?.syncButton?.();
        document.querySelectorAll('.tool-draw-mode').forEach(button=>{
            const active=owner==='paint'&&!map?.shadowPenMode&&button.dataset.tool===map?.currentTool;
            button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
        });
        document.querySelectorAll('.tileset-layer-tab').forEach(tab=>{
            const active=tab.dataset.layer===this.tilesetPaletteViewer?.currentLayer && owner==='paint';
            tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));
            tab.style.backgroundColor=active?'var(--color-bg-hover)':'var(--color-bg-menubar)';
            tab.style.borderColor=active?'var(--color-accent)':'var(--color-border-input)';
            tab.style.color=active?'var(--color-text-strong)':'var(--color-text)';tab.style.fontWeight=active?'600':'400';
        });
    }

    releaseMapTool(owner) {
        if (this._changingMapTool || this.mapTool !== owner) return;
        const palette=this.tilesetPaletteViewer;
        if (palette) palette.selectLayer(palette.currentLayer || 'A');
        else this.claimMapTool('paint');
    }

    /**
     * One undo history for the map view (RRMapHistory): every map tool's steps in the order they
     * were taken, so Ctrl+Z, the toolbar and each panel's Undo take back the last thing done,
     * whatever tool did it and whatever tool is in hand.
     */
    registerMapHistory() {
        if (typeof RRMapHistory === 'undefined') return;
        if (!this.mapHistory) {
            const ui = this.uiManager, show = ui.updateUndoRedoButtons.bind(ui);
            this.mapHistory = new RRMapHistory({
                onChange: (canUndo, canRedo) => show(canUndo, canRedo),
                onStep: step => this.announceHistoryStep(step)
            });
            // Whatever a tool reports for itself, the buttons show the whole history.
            ui.updateUndoRedoButtons = () => show(this.mapHistory.canUndo(), this.mapHistory.canRedo());
        }
        const history = this.mapHistory;
        if (this.mapEditor) this.mapEditor.mapHistory = history;
        if (this.mapEditor) history.register('tiles', { object: this.mapEditor,
            label: entry => (entry?.kind === 'props' ? 'Models' : entry?.kind === 'elevation' ? 'Height' : entry?.kind === 'object3d' ? 'Models' : 'Tiles') });
        if (this.eventManager) history.register('events', { object: this.eventManager, label: () => 'Event' });
        const controller = this.projectController;
        controller.mapPropertiesUndo ||= [];
        controller.mapPropertiesRedo ||= [];
        history.register('mapProperties', { object: controller, undoKey: 'mapPropertiesUndo', redoKey: 'mapPropertiesRedo',
            methods: { undo: 'undoMapProperties', redo: 'redoMapProperties', canUndo: null, canRedo: null },
            label: () => 'Map Properties' });
    }

    /** The status line says what an undo or a redo took back, since the tool in hand may be another. */
    announceHistoryStep(step) {
        const tt = text => (window.I18n?.tText ? window.I18n.tText(text) : text);
        const action = tt(step.kind === 'undo' ? 'Undo' : 'Redo');
        const text = step.label ? `${action}: ${tt(step.label)}` : action;
        // A short note over the map: the step may belong to a tool whose panel is not up.
        // It is the note a failure is said in (UIManager.showMapNote), shown for less long.
        this.uiManager.showMapNote?.(text, 2200);
    }

    toggleEventMode() {
        if (!this.eventManager) {
            this.uiManager.showMapNote?.(window.I18n ? window.I18n.t('status.loadMapFirst') : 'Load a map first');return;
        }
        this.eventManager.setTilesetPaletteViewer(this.tilesetPaletteViewer);
        const enabled=!this.eventManager.eventMode;
        this.eventManager.setEventMode(enabled);
        if (!enabled) this.releaseMapTool('events');
        const history=enabled?this.eventManager:this.mapEditor;
        if (history) this.uiManager.updateUndoRedoButtons(history.canUndo(),history.canRedo());
    }

    // Legacy callback name used by drawing buttons and keyboard shortcuts.
    disableEventModeIfActive() { this.claimMapTool('paint'); }

    // Show tileset palette viewer
    async showTilesetPalette() {
        const tilemapManager = this.projectController.getTilemapManager();
        if (!tilemapManager) {
            return;
        }

        // Get the tileset palette section and content container
        const paletteSection = document.getElementById('tileset-palette-section');
        const paletteContent = document.getElementById('tileset-palette-content');

        if (!paletteSection || !paletteContent) {
            return;
        }

        // Get current map data
        const mapData = tilemapManager.currentMap;
        if (!mapData) {
            paletteSection.style.display = 'none';
            return;
        }

        // Show the palette section (use 'flex' to ensure flex layout is active)
        paletteSection.style.display = 'flex';

        // Initialize tileset palette viewer if not already done
        if (!this.tilesetPaletteViewer) {
            const project = this.projectController.getCurrentProject();
            this.tilemapManager = this.projectController.getTilemapManager();
            this.tilesetPaletteViewer = new TilesetPaletteViewer(
                this.tilemapManager.app,
                project.path,
                this.databaseManager
            );
            // The database has loaded by now, so both surfaces can pick up a
            // project's tile size. They are built before it and would otherwise
            // keep the 48 they started with.
            this.tilesetPaletteViewer.refreshTileMetrics();
            this.tilemapManager.refreshTileMetrics();

            // The Database can change the tile size while a map is open. Every
            // surface re-reads it and the map is redrawn, so the setting takes
            // effect where it was made rather than on the next launch.
            window.rpgReactorTileSizeChanged = () => {
                // Resolved rather than captured: the map canvas is rebuilt for
                // each project, so the one this closure was created with is
                // destroyed the moment a second project is opened.
                const tilemapManager = this.projectController?.getTilemapManager();
                const moved = [
                    tilemapManager?.refreshTileMetrics(),
                    this.tilesetPaletteViewer.refreshTileMetrics()
                ].some(Boolean);
                if (!moved) return;
                this.tilesetPaletteViewer.renderCurrentLayer?.();
                const openMap = tilemapManager?.currentMap?.id;
                if (openMap != null) this.projectController?.loadMap(openMap, { forceReload: true });
            };
            this.projectController.setTilesetPaletteViewer(this.tilesetPaletteViewer);

            // Initialize the UI only once
            this.tilesetPaletteViewer.initializeUI(paletteContent);

            // Set up region tab callback
            this.tilesetPaletteViewer.onRegionTabSelected = () => {
                const regionContainer = document.getElementById('region-ui-container');
                const regionManager = this.projectController.getRegionManager();
                if (regionContainer && regionManager) {
                    regionManager.initializeUI(regionContainer);
                    // Selecting the tab has usually just drawn every cell
                    // (claimMapTool shows the overlay): those are kept, not
                    // drawn a second time.
                    regionManager.showOnTop();
                }
                // Only one overlay of numbered cells at a time: two sets of
                // coloured squares over the same map, answering different
                // questions, cannot be told apart.
            };

            // Set up tileset layer selection callback - disable event mode when switching to tileset mode
            this.tilesetPaletteViewer.onTilesetLayerSelected = () => {
                // Hide regions overlay when switching away from R tab
                const regionManager = this.projectController.getRegionManager();
                if (regionManager) {
                    regionManager.setVisible(false);
                }

                // If event mode is currently active, deactivate it
                if (this.eventManager && this.eventManager.eventMode) {
                    this.eventManager.setEventMode(false);

                    // Enable map editor
                    if (this.mapEditor) {
                        this.mapEditor.setEnabled(true);
                        // Re-setup map interaction when returning to tileset mode
                        this.mapEditor.setupMapInteraction();
                    }

                    // Update button appearance
                    const button = document.getElementById('toolbar-event-manager-btn');
                    if (button) {
                        button.classList.remove('active');
                    }
                }
            };

            // Set up layer changed callback to update layer highlights
            this.tilesetPaletteViewer.onLayerChanged = (layerName) => {
                const tilemapManager = this.projectController.getTilemapManager();
                if (tilemapManager && tilemapManager.renderLayerHighlights) {
                    tilemapManager.renderLayerHighlights();
                }
            };
        }

        // Always ensure event manager has reference to tileset palette viewer
        if (this.eventManager && this.tilesetPaletteViewer) {
            this.eventManager.setTilesetPaletteViewer(this.tilesetPaletteViewer);
        }

        // Load the tileset for the current map (wait for images to load)
        await this.tilesetPaletteViewer.loadTilesetForMap(mapData);

        // An event whose graphic is a *tile* is drawn from the palette's
        // sheets, and those have only just arrived: any preview rendered
        // before now used whatever tileset the previous map left loaded, so
        // switching maps showed the old map's art until something forced a
        // redraw. Only worth redoing when the map actually has such an event.
        if (this.eventManager && this.eventManager.hasTileGraphicEvents?.()) {
            this.eventManager.renderEvents();
        }

        // Update resize handles visibility and force layout recalculation
        if (this.sidebarResizer) {
            this.sidebarResizer.refresh();
        }

        // Fix for NW.js/Linux: when new content is created inside overflow:hidden containers,
        // the browser can silently set scrollTop, hiding the header/tabs at the top.
        // Reset all scroll positions to ensure the sidebar headers are visible.
        this.resetSidebarScroll();
    }

    // Reset scroll positions on the sidebar and all its sections.
    // When NW.js/Chromium creates content inside overflow:hidden containers,
    // it can silently set scrollTop, pushing headers out of view.
    resetSidebarScroll() {
        const resetAll = () => {
            const sidebar = document.getElementById('sidebar');
            if (sidebar) sidebar.scrollTop = 0;

            // Reset all resizable sections
            document.querySelectorAll('.resizable-section').forEach(section => {
                section.scrollTop = 0;
            });

            // Reset sidebar-content containers (except maps list which manages its own scroll)
            document.querySelectorAll('.sidebar-content').forEach(content => {
                if (content.id !== 'maps-list') {
                    content.scrollTop = 0;
                }
            });
        };

        // Reset immediately
        resetAll();
        // Reset after layout settles (next frame)
        requestAnimationFrame(resetAll);
        // Reset once more after a short delay for NW.js layout quirks
        setTimeout(resetAll, 50);
    }

    static perfProfilerRequested() {
        try {
            if (typeof localStorage !== 'undefined' && localStorage.getItem('rr.perfProfiler') === '1') return true;
        } catch (_) { /* storage unavailable */ }
        try {
            return typeof process !== 'undefined' && !!process.env && process.env.RR_PERF_PROFILER === '1';
        } catch (_) {
            return false;
        }
    }

    // Scale toolbar icons to fit available width.
    // At full size: 32px icons. Shrinks proportionally when the window is narrow.
    scaleToolbarIcons() {
        const toolbar = document.getElementById('toolbar');
        if (!toolbar || toolbar.style.display === 'none') return;
        const last = toolbar.lastElementChild;
        if (!last) return;
        this._toolbarScaledWidth = window.innerWidth;

        const maxSize = 32;
        const minSize = 16;

        // Measure on a single row at full size, with overflow allowed: a wrapped
        // bar reports no overflow at all, and scrollWidth is an integer that
        // reads a few pixels short of the true width of a row of fractional
        // labels, so the bounding rects decide.
        toolbar.style.setProperty('--toolbar-icon-size', maxSize + 'px');
        toolbar.style.overflow = 'visible';
        toolbar.style.flexWrap = 'nowrap';

        const barRect = toolbar.getBoundingClientRect();
        const paddingRight = parseFloat(getComputedStyle(toolbar).paddingRight) || 0;
        const availableRight = barRect.right - paddingRight;
        const overflowAt = () => last.getBoundingClientRect().right - availableRight;

        const overflow = overflowAt();
        if (overflow > 0) {
            // Solve for icon size: iconCount * newSize + fixedWidth <= availableWidth,
            // then verify on the real layout and step down until the last group
            // is inside the bar or the icons are as small as they may be.
            const iconCount = toolbar.querySelectorAll('.tool-button img, .tool-button svg').length || 1;
            let newSize = Math.max(minSize, Math.min(maxSize, Math.floor(maxSize - overflow / iconCount)));
            toolbar.style.setProperty('--toolbar-icon-size', newSize + 'px');
            while (newSize > minSize && overflowAt() > 0) {
                newSize -= 1;
                toolbar.style.setProperty('--toolbar-icon-size', newSize + 'px');
            }
        }

        // Restore overflow and wrapping
        toolbar.style.overflow = '';
        toolbar.style.flexWrap = '';
    }

    // ==========================================
    // DATABASE UI - Delegated to DatabaseEditorUI
    // ==========================================

    // Database UI is now handled by the DatabaseEditorUI class (see DatabaseEditorUI.js)
    // Methods are delegated through the databaseEditorUI instance

    setupDatabaseNavigation() {
        if (!this.databaseEditorUI) {
            this.databaseEditorUI = new DatabaseEditorUI(
                this.databaseManager,
                this.projectController.getCurrentProject(),
                {
                    updateStatus: (msg) => this.updateStatus(msg),
                    getRendererApp: () => this.tilemapManager?.app || null,
                    getTilemapManager: () => this.projectController.getTilemapManager(),
                    getIronmoonProfile: () => this.projectController.ironmoonProfile,
                    refreshIronmoonReferences: () => IronmoonDefoldBridge.refreshReferences(this.projectController),
                    locateIronmoonSource: source => IronmoonDefoldBridge.locateSource(this.projectController.currentProject.path, source),
                    saveProject: () => this.projectController.saveProject(),
                    showTypesEditor: () => this.showTypesEditor(),
                    showTermsEditor: () => this.showTermsEditor()
                }
            );
        }
        this.databaseEditorUI.playtestManager = this.playtestManager;
        this.databaseEditorUI.setupDatabaseNavigation();
    }

    openDatabase(type, options) {
        if (!this.projectController.isProjectLoaded()) {
            RRDialog.alert(window.I18n ? window.I18n.t('alert.loadProjectFirst') : 'Please load a project first.', {
                title: window.I18n ? window.I18n.t('menu.database') : 'Database'
            });
            return;
        }

        if (!this.databaseEditorUI) {
            this.databaseEditorUI = new DatabaseEditorUI(
                this.databaseManager,
                this.projectController.getCurrentProject(),
                {
                    updateStatus: (msg) => this.updateStatus(msg),
                    getRendererApp: () => this.tilemapManager?.app || null,
                    getTilemapManager: () => this.projectController.getTilemapManager(),
                    getIronmoonProfile: () => this.projectController.ironmoonProfile,
                    refreshIronmoonReferences: () => IronmoonDefoldBridge.refreshReferences(this.projectController),
                    locateIronmoonSource: source => IronmoonDefoldBridge.locateSource(this.projectController.currentProject.path, source),
                    saveProject: () => this.projectController.saveProject(),
                    showTypesEditor: () => this.showTypesEditor(),
                    showTermsEditor: () => this.showTermsEditor()
                }
            );
        }

        // Update project reference and playtest manager in case they changed
        this.databaseEditorUI.setCurrentProject(this.projectController.getCurrentProject());
        this.databaseEditorUI.playtestManager = this.playtestManager;

        // Delegate to DatabaseEditorUI
        this.databaseEditorUI.openDatabase(type, options);
    }

    showTypesEditor() {
        if (this.databaseEditorUI) {
            this.databaseEditorUI.showTypesEditor();
        }
    }

    showTermsEditor() {
        if (this.databaseEditorUI) {
            this.databaseEditorUI.showTermsEditor();
        }
    }

    async loadMap(mapId) {
        if (!this.tilemapManager) {
            return;
        }

        const success = await this.tilemapManager.loadMap(mapId);

        if (success) {
            // Highlight selected map in list
            document.querySelectorAll('[data-map-id]').forEach(item => {
                item.classList.remove('selected');
                if (parseInt(item.getAttribute('data-map-id')) === mapId) {
                    item.classList.add('selected');
                }
            });

            // Initialize and show tileset palette viewer
            this.showTilesetPalette();

            // Initialize map editor for tile painting
            if (!this.mapEditor && this.tilesetPaletteViewer) {
                this.mapEditor = new MapEditor(this.tilemapManager, this.tilesetPaletteViewer);

                // Give palette viewer reference to map editor for auto-toggling erase mode
                this.tilesetPaletteViewer.setMapEditor(this.mapEditor);

                // Set region manager reference
                if (this.projectController) {
                    this.mapEditor.setRegionManager(this.projectController.getRegionManager());
                }

                this.mapEditor.setupMapInteraction();
            }
        } else {
            // The same words, and the loader's reason, as ProjectController.loadMap.
            const tt = text => (window.I18n?.tText ? window.I18n.tText(text) : text);
            const reason = this.tilemapManager.lastLoadError;
            this.uiManager.showMapNote?.(`${tt('This map could not be opened.')}${reason ? ' ' + reason : ''}`);
        }
    }

    updateStatus(message) {
        // There is no status bar. The Database pages still call this through their callbacks; nothing is shown.
    }

    // Update map info banner with current map information
    updateMapInfoBanner() {
        const tilemapManager = this.projectController.getTilemapManager();
        if (!tilemapManager || !tilemapManager.currentMap) {
            return;
        }

        const map = tilemapManager.currentMap;
        const mapInfoContent = document.getElementById('map-info-content');
        const mapIdEl = document.getElementById('map-id');
        const mapNameEl = document.getElementById('map-name');
        const mapDimensionsEl = document.getElementById('map-dimensions');

        if (mapInfoContent && mapIdEl && mapNameEl && mapDimensionsEl) {
            // Show the map info content
            mapInfoContent.style.display = 'flex';

            // Format map ID with leading zeros (e.g., 001, 002, etc.)
            const mapIdStr = String(map.id).padStart(3, '0');
            mapIdEl.textContent = mapIdStr;

            // Display map name from MapInfos.json (the actual map name)
            // Fallback to displayName from Map file if MapInfos not available
            const mapInfos = this.projectController.getMapInfos();
            const mapInfo = mapInfos && mapInfos[map.id];
            const unnamedMap = window.I18n ? window.I18n.tText('Unnamed Map') : 'Unnamed Map';
            const mapName = (mapInfo && mapInfo.name) ? mapInfo.name : (map.displayName || unnamedMap);
            mapNameEl.textContent = mapName;
            // The placeholder's key would put "No Map Loaded" back over the name on a language switch.
            mapNameEl.removeAttribute('data-i18n');

            // Display dimensions
            mapDimensionsEl.textContent = `${map.width} x ${map.height}`;
            this.updateMissingTilesetNotice(map, tilemapManager);
        }

        // Update zoom level
        this.updateMapZoom();
    }

    /**
     * A map naming a tileset the database does not have is drawn with the first one, and the game
     * cannot open it: the map bar says so until the map names a real one.
     */
    updateMissingTilesetNotice(map, tilemapManager) {
        const left = document.getElementById('map-info-left');
        if (!left) return;
        let notice = document.getElementById('map-missing-tileset');
        const database = tilemapManager && tilemapManager.databaseManager;
        const missing = !!(map && database && typeof database.getTileset === 'function' && !database.getTileset(map.tilesetId));
        if (!missing) {
            if (notice) notice.hidden = true;
            return;
        }
        const tt = text => (window.I18n ? window.I18n.tText(text) : text);
        if (!notice) {
            notice = document.createElement('span');
            notice.id = 'map-missing-tileset';
            notice.className = 'map-info-item map-info-warning';
            notice.setAttribute('role', 'status');
            notice.setAttribute('data-rr-i18n-skip', '');
            left.appendChild(notice);
        }
        const id = String(map.tilesetId);
        notice.textContent = tt('Tileset {id} is missing').replace('{id}', id);
        notice.title = tt('The game cannot open this map. Choose its tileset in Map Properties.');
        notice.hidden = false;
    }

    // Update zoom level display
    updateMapZoom() {
        const tilemapManager = this.projectController.getTilemapManager();
        if (!tilemapManager || !tilemapManager.container) {
            return;
        }

        const zoomEl = document.getElementById('map-zoom');
        if (zoomEl) {
            const scale = tilemapManager.container.scale.x;
            const zoomPercent = tilemapManager.zoomPercent(scale);
            zoomEl.textContent = `${zoomPercent}%`;
            zoomEl.title='100% = 游戏默认探索比例';
            const out = document.getElementById('map-zoom-out'), into = document.getElementById('map-zoom-in');
            if (out) out.disabled = tilemapManager.nextZoomScale(scale, -1) === scale;
            if (into) into.disabled = tilemapManager.nextZoomScale(scale, 1) === scale;
        }
    }

    // Update map coordinates display (called from EventManager and MapEditor)
    updateMapCoordinates(x, y) {
        if (this.lastDisplayedCoords.x === x && this.lastDisplayedCoords.y === y) {
            return;
        }

        this.lastDisplayedCoords.x = x;
        this.lastDisplayedCoords.y = y;

        const coordsEl = document.getElementById('map-coordinates');
        if (coordsEl) {
            coordsEl.textContent = x !== null && y !== null ? `${x}, ${y}` : '--,--';
        }
    }

    // Initialize Effekseer runtime for animation previews

    setApplicationIcon() {
        // Set the window icon for taskbar/dock (critical for Linux)
        try {
            const win = nw.Window.get();
            const path = require('path');
            const fs = require('fs');
            const appRootCandidates = [
                typeof __dirname !== 'undefined' ? __dirname : null,
                path.join(process.cwd(), 'package.nw'),
                process.cwd(),
                typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..') : null
            ].filter(Boolean);

            const findIcon = (fileName) => {
                for (const root of appRootCandidates) {
                    const candidate = path.join(root, 'images', fileName);
                    if (fs.existsSync(candidate)) return candidate;
                }
                return null;
            };

            const pngIconPath = findIcon('icon.png');
            const icoIconPath = findIcon('icon.ico');

            // Set the window icon - this is what fixes the taskbar icon issue
            win.setShowInTaskbar(true);

            // On Linux, we need to set the icon explicitly at runtime
            if (process.platform === 'linux') {
                // Try multiple approaches for Linux
                if (pngIconPath) win.setIcon(pngIconPath);

                // Also try setting it as a data URL for better compatibility
                if (pngIconPath) {
                    const iconData = fs.readFileSync(pngIconPath);
                    const base64Icon = iconData.toString('base64');
                    const dataUrl = `data:image/png;base64,${base64Icon}`;

                    // Try setting with data URL
                    setTimeout(() => {
                        try {
                            win.setIcon(dataUrl);
                        } catch (e) {
                            // File path method already applied
                        }
                    }, 100);
                }
            } else if (process.platform === 'win32') {
                const iconPath = icoIconPath || pngIconPath;
                if (iconPath) win.setIcon(iconPath);
            }
            // macOS uses .icns from package.json automatically
        } catch (error) {
            // Icon setting is non-critical, silently continue
        }
    }

    centerWindowOnStartup() {
        if (typeof nw === 'undefined') return;

        try {
            const win = nw.Window.get();
            // A laptop screen (1366x768 and the like): open maximized, so the
            // window is exactly the space above the taskbar instead of a
            // 1280x720 window whose bottom sits under it.
            const availWidth = window.screen.availWidth || window.screen.width || 0;
            const availHeight = window.screen.availHeight || window.screen.height || 0;
            if (availWidth && availHeight && (availHeight < 800 || availWidth < 1400) && typeof win.maximize === 'function') {
                win.maximize();
                return;
            }
            if (typeof win.setPosition === 'function') {
                win.setPosition('center');
                return;
            }

            const width = win.width || 1280;
            const height = win.height || 720;
            const left = Math.max(0, Math.round(((window.screen.availWidth || window.screen.width) - width) / 2));
            const top = Math.max(0, Math.round(((window.screen.availHeight || window.screen.height) - height) / 2));
            win.moveTo(left, top);
        } catch (error) {
            // Centering is a startup nicety; never block app load.
        }
    }

    isWineRuntime() {
        if (typeof process === 'undefined' || process.platform !== 'win32') return false;
        // Asked from more than one place at start: on real Windows the answer costs up to four `reg` processes, each
        // waited for on the window's own thread. Worked out once.
        if (this._wineRuntime !== undefined) return this._wineRuntime;
        return (this._wineRuntime = this._detectWineRuntime());
    }

    _detectWineRuntime() {

        const env = process.env || {};
        if (env.WINEPREFIX || env.WINEARCH || env.WINELOADERNOEXEC || env.WINESERVER || env.WINEDEBUG || env.WINEESYNC || env.WINEFSYNC ||
            env.STEAM_COMPAT_DATA_PATH || env.STEAM_COMPAT_CLIENT_INSTALL_PATH || env.PROTONPATH || env.PROTON_LOG || env.SteamGameId) {
            return true;
        }

        try {
            const fs = require('fs');
            if (fs.existsSync('Z:\\proc\\version') || fs.existsSync('Z:\\usr\\bin\\wine')) {
                return true;
            }
        } catch (error) {
            // Try the Wine registry keys below.
        }

        try {
            const { execFileSync } = require('child_process');
            const options = { stdio: 'ignore', windowsHide: true, timeout: 1000 };
            execFileSync('reg', ['query', 'HKCU\\Software\\Wine'], options);
            return true;
        } catch (error) {
            try {
                const { execFileSync } = require('child_process');
                execFileSync('reg', ['query', 'HKLM\\Software\\Wine'], { stdio: 'ignore', windowsHide: true, timeout: 1000 });
                return true;
            } catch (innerError) {
                return false;
            }
        }
    }

    isFramelessCompatibilityMode() {
        try {
            const params = new URLSearchParams(window.location.search);
            return params.get('rrFrameless') === '1' || params.get('rrWineFrame') === '0';
        } catch (error) {
            return false;
        }
    }

    applyCompatibilityWindowFixes() {
        if (typeof nw === 'undefined') return;

        const framelessCompatibility = this.isFramelessCompatibilityMode();
        const wineRuntime = this.isWineRuntime();
        if (!framelessCompatibility && !wineRuntime) return;

        try {
            if (wineRuntime) document.documentElement.classList.add('rr-wine-runtime');
            if (framelessCompatibility) {
                document.documentElement.classList.add('rr-frameless-runtime');
                this.installCompatibilityTitlebar();
            }
        } catch (error) {
            // Non-critical visual hint only.
        }

        try {
            const win = nw.Window.get();

            // Wine/Proton can expose an empty native menu band in NW.js Windows builds.
            // That shifts painting without shifting hit-testing, so mouse clicks
            // land one title/menu-bar height away from the visible controls.
            try { win.menu = null; } catch (error) {}
            try { win.setShowInTaskbar(true); } catch (error) {}
        } catch (error) {
            // Running under Wine should not prevent the app from loading.
        }
    }

    /**
     * Under Windows, leaves the launcher a note of the graphics backend the game found best for this machine
     * (PlaytestManager.editorBackend), so the next start is on it from the first frame; this session stays as it
     * started. Only a start the launcher put on a backend that then has no WebGL at all withdraws the note and
     * starts again on the browser's own, once. Returns whether this window is on its way out.
     */

    relaunchFramelessForWine() {
        if (!this.isWineRuntime() || typeof nw === 'undefined') return false;

        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('rrFrameless') === '1' || params.get('rrWineFrame') === '0') return false;

            params.set('rrWineFrame', '0');
            params.set('rrFrameless', '1');
            const url = new URL(window.location.href);
            url.search = params.toString();

            const current = nw.Window.get();
            const options = {
                frame: false,
                toolbar: false,
                show: true,
                width: current.width || 1280,
                height: current.height || 720,
                min_width: 1280,
                min_height: 720,
                position: 'center',
                resizable: true,
                icon: 'images/icon.png'
            };

            nw.Window.open(url.toString(), options, () => {
                try { current.close(true); } catch (error) {}
            });

            return true;
        } catch (error) {
            return false;
        }
    }

    installCompatibilityTitlebar() {
        if (document.getElementById('compat-titlebar')) return;

        const tt = text => (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
        const titlebar = document.createElement('div');
        titlebar.id = 'compat-titlebar';
        titlebar.innerHTML = `
            <div class="compat-titlebar-icon"><img src="images/icon.png" alt=""></div>
            <div class="compat-titlebar-title"></div>
            <div class="compat-titlebar-controls">
                <button type="button" data-window-action="minimize" title="${tt('Minimize')}">&minus;</button>
                <button type="button" data-window-action="maximize" title="${tt('Maximize')}">□</button>
                <button type="button" data-window-action="close" title="${tt('Close')}">×</button>
            </div>
        `;

        // Seed from the real title rather than a literal: this titlebar used to
        // ship the bundled demo's name and show it for every project, because
        // nothing ever wrote to it after construction.
        const label = titlebar.querySelector('.compat-titlebar-title');
        if (label) label.textContent = document.title || 'RPG Rebuilder';

        document.body.insertBefore(titlebar, document.body.firstChild);

        const win = nw.Window.get();
        titlebar.querySelector('[data-window-action="minimize"]').addEventListener('click', () => win.minimize());
        titlebar.querySelector('[data-window-action="maximize"]').addEventListener('click', () => {
            try {
                if (this.compatWindowRestoreBounds) {
                    const bounds = this.compatWindowRestoreBounds;
                    this.compatWindowRestoreBounds = null;
                    win.moveTo(bounds.x, bounds.y);
                    win.resizeTo(bounds.width, bounds.height);
                    return;
                }

                this.compatWindowRestoreBounds = {
                    x: win.x,
                    y: win.y,
                    width: win.width,
                    height: win.height
                };

                const screenLeft = typeof window.screen.availLeft === 'number' ? window.screen.availLeft : 0;
                const screenTop = typeof window.screen.availTop === 'number' ? window.screen.availTop : 0;
                win.moveTo(screenLeft, screenTop);
                win.resizeTo(window.screen.availWidth, window.screen.availHeight);
            } catch (error) {
                // Avoid native maximize under Proton; it can reintroduce a host titlebar.
            }
        });
        titlebar.querySelector('[data-window-action="close"]').addEventListener('click', () => {
            this.projectController.requestApplicationClose();
        });
    }
}

// Initialize the application
const reactor = new RPGReactor();

// Make reactor globally accessible for subsystems that need it
window.reactor = reactor;

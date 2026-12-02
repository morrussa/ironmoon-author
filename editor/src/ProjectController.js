// RPG Rebuilder - Project Controller
// Handles project lifecycle: creating, opening, saving, closing projects

class ProjectController {
    _authorFiles() {
        return typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles
            : require('../src/ironmoon/AuthorFiles.js');
    }

    _authorPath(file, fs = require('fs'), path = require('path')) {
        return this._authorFiles().resolve(file, fs, path);
    }

    // Legacy integrations retain access to the same preview manager.
    get videoSurfacePreviewManager() { return this.mediaSurfacePreviewManager; }
    set videoSurfacePreviewManager(value) { this.mediaSurfacePreviewManager = value; }

    // Atomic write for project data: write a temp sibling then rename over
    // the destination, so a crash/kill/full-disk mid-write can never destroy
    // the previous good file. Falls back to a plain write when the fs
    // implementation has no renameSync (test mocks, web host shims).
    _writeFileAtomic(fs, filePath, data, options) {
        const author = this._authorFiles();
        filePath = author.resolve(filePath, fs);
        if (typeof fs.renameSync === 'function' || filePath.endsWith('.lua')) {
            return author.writeAtomic(fs, filePath, data, options);
        }
        fs.writeFileSync(filePath, data, options);
    }

    constructor(projectManager, databaseManager, uiManager) {
        this.projectManager = projectManager;
        this.databaseManager = databaseManager;
        if (databaseManager) databaseManager.projectController = this;
        this.uiManager = uiManager;
        this.currentProject = null;
        this.projectLoaded = false;
        this.lastLoadedProjectPath = null; // Track which project components are loaded for
        this.projectLockPath = null;
        this.projectLockToken = null;
        this.savedProjectState = null;
        this.savedMapInfosState = null;
        this.allowApplicationClose = false;
        this.applicationCloseRequest = null;
        this._mapLoadRequest = 0;

        // References to be set by main app
        this.app = null;
        this.tilemapManager = null;
        this.regionManager = null;
        this.mapEditor = null;
        this.tilesetPaletteViewer = null;
        this.eventManager = null;

        if (typeof window !== 'undefined') {
            window.addEventListener('beforeunload', (event) => {
                if (this.allowApplicationClose) {
                    this.releaseProjectLock();
                    return;
                }
                if (this.hasUnsavedChanges()) {
                    event.preventDefault();
                    event.returnValue = '';
                    return '';
                }
                this.releaseProjectLock();
            });
            window.addEventListener('rr-language-changed', () => this.updateWindowTitle());
        }
    }

    updateWindowTitle() {
        const appTitle = 'RPG Rebuilder · Map & Story Editor';
        const gameTitle = this.currentProject
            ? (this.databaseManager.data.system?.gameTitle || this.currentProject.name || '')
            : '';
        const title = gameTitle ? `${appTitle} | ${gameTitle}` : appTitle;
        if (typeof document !== 'undefined') document.title = title;
        if (typeof nw !== 'undefined') nw.Window.get().title = title;
        // Frameless compatibility mode (Wine/Proton) replaces the native
        // titlebar with our own, which is not driven by document.title — it has
        // to be written here or it keeps whatever it was built with.
        ProjectController.updateCompatibilityTitlebar(title);
    }

    /** Mirror the window title into the compat titlebar, when one is present. */
    static updateCompatibilityTitlebar(title) {
        if (typeof document === 'undefined') return;
        const label = document.querySelector('#compat-titlebar .compat-titlebar-title');
        if (label) label.textContent = title;
    }

    getProjectLockPath(projectPath) {
        if (typeof nw === 'undefined') return null;
        const path = require('path');
        return path.join(projectPath, '.rpgreactor.lock');
    }

    getProjectOpenLogPath() {
        if (typeof nw === 'undefined') return null;

        const path = require('path');
        const os = require('os');
        const basePath = nw.App?.dataPath || path.join(os.homedir(), '.config', 'rpg-reactor');
        return path.join(basePath, 'project-open.log');
    }

    logProjectOpen(stage, details = {}) {
        if (typeof nw === 'undefined') return;

        try {
            const fs = require('fs');
            const path = require('path');
            const logPath = this.getProjectOpenLogPath();
            if (!logPath) return;

            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            fs.appendFileSync(logPath, `${new Date().toISOString()} ${stage} ${JSON.stringify(details)}\n`);
        } catch (error) {
            console.warn('Could not write project-open log:', error);
        }
    }

    isProcessRunning(pid) {
        if (!pid || typeof process === 'undefined') return false;
        try {
            process.kill(pid, 0);
            return true;
        } catch (error) {
            return error && error.code === 'EPERM';
        }
    }

    /**
     * Whether the editor that wrote a lock still runs. A pid alone cannot say after a restart: the number is
     * handed out again, so a lock written before this boot belongs to nobody, whoever holds its pid now.
     */
    projectLockOwnerLives(lock) {
        if (!this.isProcessRunning(lock.pid)) return false;
        try {
            const bootedAt = Date.now() - require('os').uptime() * 1000;
            const openedAt = Date.parse(lock.openedAt);
            // Ten seconds of grace for a clock corrected at startup.
            if (Number.isFinite(openedAt) && Number.isFinite(bootedAt) && openedAt < bootedAt - 10000) return false;
        } catch (error) { /* no uptime to read: the pid's word stands */ }
        return true;
    }

    acquireProjectLock(projectPath) {
        if (typeof nw === 'undefined') return true;

        const fs = require('fs');
        const crypto = require('crypto');
        const lockPath = this.getProjectLockPath(projectPath);
        if (this.projectLockPath === lockPath && this.projectLockToken) {
            try {
                if (this._readProjectLock(fs, lockPath).token === this.projectLockToken) return true;
            } catch (error) {
                return this._rejectProjectLock(projectPath, error);
            }
        }

        const token = crypto.randomBytes(32).toString('hex');
        // The on-disk discriminator is shared with older clients that can open these projects.
        const lockData = JSON.stringify({
            app: 'RPG Reactor',
            pid: process.pid,
            token,
            openedAt: new Date().toISOString(),
            project: this._projectLockFolder(projectPath)
        }, null, 2);

        for (let attempt = 0; attempt < 2; attempt++) {
            let fd = null;
            try {
                const constants = fs.constants || {};
                const flags = constants.O_WRONLY !== undefined
                    ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0)
                    : 'wx';
                fd = fs.openSync(lockPath, flags, 0o600);
                fs.writeFileSync(fd, lockData, 'utf8');
                if (fs.fsyncSync) fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;

                const previousLockPath = this.projectLockPath;
                const previousLockToken = this.projectLockToken;
                this.projectLockPath = lockPath;
                this.projectLockToken = token;
                if (previousLockPath && previousLockPath !== lockPath) {
                    this.releaseProjectLock(previousLockPath, previousLockToken);
                }
                return true;
            } catch (error) {
                if (fd !== null) {
                    try { fs.closeSync(fd); } catch (closeError) { /* ignore */ }
                    try { fs.unlinkSync(lockPath); } catch (cleanupError) { /* ignore */ }
                }
                if (error?.code !== 'EEXIST') return this._rejectProjectLock(projectPath, error);

                let lock;
                try {
                    lock = this._readProjectLock(fs, lockPath);
                } catch (readError) {
                    // A lock that does not read as one and has not changed for a while is left from a crash or
                    // a damaged copy: nobody holds it. A fresh one may still be being written.
                    if (!readError?.malformed || !(Date.now() - readError.mtimeMs > 10000)) {
                        return this._rejectProjectLock(projectPath, readError);
                    }
                    try {
                        if (!this._unlinkMalformedProjectLock(fs, lockPath, readError.text)) {
                            return this._rejectProjectLock(projectPath, new Error('Project lock changed during stale-lock recovery.'));
                        }
                    } catch (recoveryError) {
                        return this._rejectProjectLock(projectPath, recoveryError);
                    }
                    continue;
                }
                if (this.projectLockOwnerLives(lock) && !this._projectLockCopied(lock, projectPath)) {
                    return this._rejectProjectLock(projectPath, null, true);
                }
                try {
                    if (!this._unlinkProjectLockIfToken(fs, lockPath, lock.token)) {
                        return this._rejectProjectLock(projectPath, new Error('Project lock changed during stale-lock recovery.'));
                    }
                } catch (recoveryError) {
                    return this._rejectProjectLock(projectPath, recoveryError);
                }
            }
        }
        return this._rejectProjectLock(projectPath, new Error('Could not acquire project lock.'));
    }

    /** The folder a lock names: the real path, so a link to a project names the project itself. */
    _projectLockFolder(projectPath) {
        const path = require('path');
        let folder = path.resolve(projectPath);
        try { folder = require('fs').realpathSync.native(folder); } catch (error) { /* not there yet: as given */ }
        return process.platform === 'win32' ? folder.toLowerCase() : folder;
    }

    /**
     * Whether a lock came along when its project folder was copied: it names another folder, so the editor
     * holding it has that one open, not this one. Locks written before the folder was recorded cannot say.
     */
    _projectLockCopied(lock, projectPath) {
        return typeof lock.project === 'string' && lock.project !== this._projectLockFolder(projectPath);
    }

    _readProjectLock(fs, lockPath) {
        const constants = fs.constants || {};
        const flags = constants.O_RDONLY !== undefined
            ? constants.O_RDONLY | (constants.O_NOFOLLOW || 0)
            : 'r';
        let fd = null;
        try {
            fd = fs.openSync(lockPath, flags);
            const stat = fs.fstatSync(fd);
            if (!stat.isFile()) throw new Error('Project lock is not a regular file.');
            const text = fs.readFileSync(fd, 'utf8');
            let lock = null;
            try { lock = JSON.parse(text); } catch (parseError) { lock = null; }
            if (!lock || lock.app !== 'RPG Reactor' || !Number.isInteger(lock.pid) || lock.pid <= 0 ||
                typeof lock.token !== 'string' || !/^[a-f0-9]{64}$/.test(lock.token) ||
                typeof lock.openedAt !== 'string' || !Number.isFinite(Date.parse(lock.openedAt))) {
                throw Object.assign(new Error('Project lock is malformed.'), { malformed: true, text, mtimeMs: stat.mtimeMs });
            }
            return lock;
        } finally {
            if (fd !== null) fs.closeSync(fd);
        }
    }

    /** Remove a malformed lock, only while it still holds the text it was read with. */
    _unlinkMalformedProjectLock(fs, lockPath, text) {
        try {
            this._readProjectLock(fs, lockPath);
            return false;
        } catch (error) {
            if (!error?.malformed || error.text !== text) return false;
        }
        fs.unlinkSync(lockPath);
        return true;
    }

    _unlinkProjectLockIfToken(fs, lockPath, token) {
        const current = this._readProjectLock(fs, lockPath);
        if (current.token !== token) return false;
        fs.unlinkSync(lockPath);
        return true;
    }

    _rejectProjectLock(projectPath, error, live = false) {
        if (error) console.warn('Could not acquire project lock:', error);
        const message = live
            ? this._tt('This project is already open in another RPG Rebuilder instance.')
            : this._tt('The project lock could not be verified. The project was not opened.');
        if (typeof RRDialog !== 'undefined') {
            RRDialog.alert(message + `\n\n${projectPath}`, { title: this._t('menu.openProject'), kind: live ? 'warning' : 'error' });
        }
        return false;
    }

    releaseProjectLock(lockPath = this.projectLockPath, token = this.projectLockToken) {
        if (!lockPath || typeof nw === 'undefined') return;

        try {
            const fs = require('fs');
            if (token) this._unlinkProjectLockIfToken(fs, lockPath, token);
        } catch (error) {
            if (error?.code !== 'ENOENT') console.warn('Could not release project lock:', error);
        }

        if (lockPath === this.projectLockPath) {
            this.projectLockPath = null;
            this.projectLockToken = null;
        }
    }

    captureProjectOwnership() {
        if (!this.projectLoaded || !this.currentProject?.path) return null;
        const path = this.projectManager?.path || require('path');
        const fs = this.projectManager?.fs || require('fs');
        let canonicalRoot = path.resolve(this.currentProject.path);
        if (typeof nw !== 'undefined' && typeof fs.realpathSync === 'function') {
            canonicalRoot = fs.realpathSync(canonicalRoot);
        }
        return {
            project: this.currentProject,
            projectPath: this.currentProject.path,
            canonicalRoot,
            lockPath: this.projectLockPath,
            lockToken: this.projectLockToken
        };
    }

    verifyProjectOwnership(snapshot, options = {}) {
        if (!snapshot || !this.projectLoaded || this.currentProject !== snapshot.project
            || this.currentProject?.path !== snapshot.projectPath) {
            throw new Error('The open project changed while the resource operation was in progress.');
        }

        const path = this.projectManager?.path || require('path');
        const fs = this.projectManager?.fs || require('fs');
        let canonicalRoot = path.resolve(this.currentProject.path);
        if (typeof nw !== 'undefined' && typeof fs.realpathSync === 'function') {
            canonicalRoot = fs.realpathSync(canonicalRoot);
        }
        if (canonicalRoot !== snapshot.canonicalRoot) {
            throw new Error('The project folder changed while the resource operation was in progress.');
        }

        if (options.requireWrite && typeof nw !== 'undefined') {
            if (!snapshot.lockPath || !snapshot.lockToken
                || this.projectLockPath !== snapshot.lockPath
                || this.projectLockToken !== snapshot.lockToken) {
                throw new Error('The project write lock is no longer owned by this editor.');
            }
            const lock = this._readProjectLock(fs, snapshot.lockPath);
            if (lock.token !== snapshot.lockToken || lock.pid !== process.pid) {
                throw new Error('The project write lock changed while the resource operation was in progress.');
            }
        }
        return true;
    }

    getLastMapStorageKey() {
        const projectPath = this.currentProject?.path || 'default';
        return `lastMapId:${encodeURIComponent(projectPath)}`;
    }

    async checkAutoLoadProject() {
        const webHost = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (webHost?.mode === 'web') {
            const loadedProject = await this.projectManager.loadProject(webHost.projectRoot);
            if (!loadedProject) {
                this.uiManager.updateStatus('Could not load bundled Reactor One project');
                return;
            }
            this.currentProject = loadedProject;
            await this.uiManager.showEditorUI();
            await this.populateProjectUI();
            webHost.applyBrowserUi();
            return;
        }
        const lastProjectPath = localStorage.getItem('lastProjectPath');

        if (!lastProjectPath) {
            return;
        }

        this.logProjectOpen('auto-load:start', { projectPath: lastProjectPath });

        if (typeof nw === 'undefined') {
            return;
        }

        const fs = require('fs');

        // Check if the project path still exists
        if (!fs.existsSync(lastProjectPath)) {
            this.logProjectOpen('auto-load:missing-path', { projectPath: lastProjectPath });
            localStorage.removeItem('lastProjectPath');
            return;
        }

        try {
            // Load the project
            const loadedProject = await this.projectManager.loadProject(lastProjectPath);
            this.logProjectOpen('auto-load:loadProject', {
                projectPath: lastProjectPath,
                loaded: !!loadedProject,
                name: loadedProject?.name || null
            });

            if (loadedProject && this.acquireProjectLock(loadedProject.path)) {
                this.currentProject = loadedProject;
                await this.uiManager.showEditorUI();
                await this.populateProjectUI();
            } else {
                this.logProjectOpen('auto-load:failed', { projectPath: lastProjectPath });
                this.uiManager.updateStatus('Failed to load last project');
            }
        } catch (error) {
            console.error(`Error loading last project at ${lastProjectPath}:`, error);
            this.logProjectOpen('auto-load:error', { projectPath: lastProjectPath, error: error.message || String(error) });
            this.uiManager.updateStatus('Error loading last project');
        }
    }

    serializeProjectState() {
        if (!this.currentProject) return null;
        const { path, maps, ...data } = this.currentProject;
        return JSON.stringify(data);
    }

    captureProjectSavedState() {
        this.savedProjectState = this.serializeProjectState();
        this.savedMapInfosState = JSON.stringify(this.currentProject?.maps || []);
    }

    isProjectDirty() {
        if (!this.currentProject || this.savedProjectState === null) return false;
        return this.serializeProjectState() !== this.savedProjectState
            || JSON.stringify(this.currentProject.maps || []) !== this.savedMapInfosState;
    }

    hasUnsavedChanges(scope = 'project') {
        const mapDirty = !!this.tilemapManager?.isMapDirty?.();
        if (scope === 'map') return mapDirty;
        if (!this.currentProject) return false;
        return mapDirty || this.isProjectDirty() || !!this.databaseManager?.isDirty?.() || this._pluginsDirty()
            || typeof IronmoonFormDrafts!=='undefined'&&IronmoonFormDrafts.dirty(this);
    }

    /** The Plugin Manager's list edited and not yet saved (it keeps its own Save Changes). */
    _pluginsDirty() {
        const plugins = typeof window !== 'undefined' ? window.reactor?.pluginManager : null;
        return !!plugins?.isDirty?.();
    }

    /** A save problem, said through the editor's themed dialog. */
    async _alertSaveProblem(message) {
        const text = this._tt(message);
        if (this.uiManager?.showAlert) {
            await this.uiManager.showAlert(this._tt('Save'), text);
        } else if (typeof RRDialog !== 'undefined') {
            await RRDialog.alert(text, { title: this._tt('Save'), kind: 'error' });
        }
    }

    async confirmUnsavedChanges(scope = 'project') {
        if (this._ironmoonSave) {
            try { if (!await this._ironmoonSave) return false; }
            catch (error) { return false; }
        }
        // The event window's edits not yet applied are asked about first, as a map change asks (Exit, Close, New,
        // Open quit or left them behind without a word); Cancel there stops the whole action.
        if (scope === 'project') {
            if(typeof IronmoonFormDrafts!=='undefined'&&!await IronmoonFormDrafts.close(this))return false;
            const eventEditor = this.eventManager?.eventEditor;
            if (eventEditor?.closeForMapChange && !await eventEditor.closeForMapChange({ ask: true })) return false;
        }
        if (!this.hasUnsavedChanges(scope)) return true;

        const subject = scope === 'map' ? this._tt(this.tilemapManager?.currentMap?.rrWorkshop ? 'this structure' : 'this map') : this._tt('the project');
        let decision;
        if (this.uiManager?.promptUnsavedChanges) {
            decision = await this.uiManager.promptUnsavedChanges(subject);
        } else if (typeof RRDialog === 'undefined') {
            // Nothing can ask: the changes are kept and the action does not go on.
            decision = 'cancel';
        } else if (await RRDialog.confirm(`${this._tt('There are unsaved changes in')} ${subject}. ${this._tt('Save them now?')}`, {
            title: this._tt('Unsaved Changes'), ok: this._tt('Save'), cancel: this._tt('Discard Changes')
        })) {
            decision = 'save';
        } else {
            // Not saving is not yet discarding: that is asked by name, and starts on Cancel.
            decision = await RRDialog.confirm(`${this._tt('Discard the unsaved changes in')} ${subject}?`, {
                title: this._tt('Unsaved Changes'), ok: this._tt('Discard Changes'), danger: true
            }) ? 'discard' : 'cancel';
        }

        if (decision === 'save') {
            if (scope === 'map') {
                if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this)) {
                    return await this.saveAll();
                }
                const saved = this.tilemapManager?.saveMap?.() === true;
                if (!saved) await this._alertSaveProblem('The map could not be saved. The current view will remain open.');
                return saved;
            }
            if (!await this.saveAll()) return false;
            // The Plugin Manager's edits are part of "the project" asked about here.
            if (this._pluginsDirty()) return await window.reactor.pluginManager.savePlugins({ quiet: true });
            return true;
        }
        return decision === 'discard';
    }

    async closeProject() {
        if (!this.projectLoaded) return;
        if (!await this.confirmUnsavedChanges()) return;
        if (typeof IronmoonWorkflowStatus !== 'undefined') IronmoonWorkflowStatus.unmount();
        if (typeof IronmoonProjectSafety !== 'undefined' && this._ironmoonRecoveryTimer) IronmoonProjectSafety.finish(this);

        if (typeof window !== 'undefined') window.reactor?.claimMapTool?.('none');
        this.mediaSurfacePreviewManager?.beforeMapChange?.();
        this.lightingManager?.setActive(false);
        this.lightingManager?._stopTicking();
        this.lightingManager?._destroyOverlay();
        this.releaseProjectLock();
        if (this.tilemapManager) this.tilemapManager.destroy();
        this.tilemapManager = null;
        this.lastLoadedProjectPath = null;
        this.currentProject = null;
        this.savedProjectState = null;
        this.savedMapInfosState = null;

        // Don't clear the saved path - keep it for next session
        // localStorage.removeItem('lastProjectPath');

        this._notifyProjectChanged();
        this.uiManager.showWelcomeScreen();
        this.projectLoaded = false;
        this.updateWindowTitle();
    }

    requestApplicationClose() {
        if (this.applicationCloseRequest) return this.applicationCloseRequest;
        this.applicationCloseRequest = (async () => {
            if (!await this.confirmUnsavedChanges()) return false;
            if (typeof nw === 'undefined') return false;
            if (typeof IronmoonProjectSafety !== 'undefined' && this._ironmoonRecoveryTimer) IronmoonProjectSafety.finish(this);
            this.allowApplicationClose = true;
            this.releaseProjectLock();
            // Closing only the main window strands pop-outs whose handlers live in it.
            // The unsaved-changes decision is complete: quit this editor instance and all its windows.
            nw.App.quit();
            return true;
        })();
        this.applicationCloseRequest.then(result => {
            if (!result) this.applicationCloseRequest = null;
        });
        return this.applicationCloseRequest;
    }

    /** Drop project-bound tool state when the open project changes. */
    _notifyProjectChanged() {
        try {
            const reactor = typeof window !== 'undefined' ? window.reactor : null;
            const forge = reactor?.forgeManager || null;
            if (forge && typeof forge.onProjectChanged === 'function') forge.onProjectChanged();
            reactor?.pluginManager?.onProjectChanged?.();
            const resources = reactor?.resourceManager || null;
            if (resources && typeof resources.onProjectChanged === 'function') resources.onProjectChanged();
            this.mediaSurfacePreviewManager?.onProjectChanged?.();
            // Event model previews cache by model name alone; two projects
            // sharing a model name would show the first one's mesh (or its
            // cached load failure) on the second.
        } catch (e) {
            console.warn('Project-change notify failed:', e);
        }
    }

    async newProject() {
        // The browser edition has its one project: Ctrl+N/Ctrl+O there replaced it with an empty stand-in.
        if (typeof window !== 'undefined' && window.RPGReactorHost?.mode === 'web') {
            window.RPGReactorHost.unsupported?.('New Project');
            return;
        }
        if (!await this.confirmUnsavedChanges()) return;
        if (typeof nw !== 'undefined') {
            // Name and template first, in the editor's own dialog; the
            // folder chooser that follows is the platform's.
            const choice = await this.uiManager.showNewProjectDialog({
                defaultName: 'New Project',
                hasTemplate: !!this.projectManager.getTemplateProjectPath(),
                validate: name => this.projectManager.isSafeProjectName(name)
                    ? ''
                    : this._tt('Project name must be a safe single folder name.')
            });
            if (!choice) return;
            const projectName = choice.name;
            const createOptions = { blank: !!choice.blank };

            const basePath = await RRDirectoryPicker.pick(require('os').homedir());
            if (basePath) {
                // Create project in a subdirectory with the project name
                const path = require('path');
                const projectPath = path.join(basePath, projectName);

                // Use ProjectManager to create the project
                const success = await this.projectManager.createNewProject(projectPath, projectName, createOptions);

                if (success) {
                    // Load the newly created project
                    const loadedProject = await this.projectManager.loadProject(projectPath);
                    if (loadedProject && this.acquireProjectLock(loadedProject.path)) {
                        this.currentProject = loadedProject;
                        this.lastLoadedProjectPath = null;
                        // Save last opened project path
                        localStorage.setItem('lastProjectPath', projectPath);

                        await this.uiManager.showEditorUI();
                        await this.populateProjectUI();
                    } else {
                        RRDialog.alert(this._tt('Failed to load the newly created project'), { title: this._t('menu.newProject'), kind: 'error' });
                    }
                } else {
                    const details = this.projectManager.lastCreateError
                        ? `\n\n${this.projectManager.lastCreateError}`
                        : '';
                    RRDialog.alert(this._tt('Failed to create project. Check console for details.') + details, { title: this._t('menu.newProject'), kind: 'error' });
                }
            }
        } else {
            // For testing without NW.js
            this.currentProject = { path: '/demo', name: 'Demo Project' };
            await this.uiManager.showEditorUI();
            this.initializeNewProject();
        }
    }

    async openProject() {
        // The browser edition has its one project: Ctrl+N/Ctrl+O there replaced it with an empty stand-in.
        if (typeof window !== 'undefined' && window.RPGReactorHost?.mode === 'web') {
            window.RPGReactorHost.unsupported?.('Open Project');
            return;
        }
        if (!await this.confirmUnsavedChanges()) return;
        if (typeof nw !== 'undefined') {
            const projectPath = await RRDirectoryPicker.pick(require('os').homedir());
            if (projectPath && await this.confirmUnsavedChanges()) await this.openProjectAtPath(projectPath);
        } else {
            // For testing without NW.js
            this.currentProject = { path: '/demo', name: 'Demo Project', maps: [] };
            await this.uiManager.showEditorUI();
            this.initializeNewProject();
        }
    }

    /** Open the project at `projectPath` (a folder): load, lock, show the editor. */
    async openProjectAtPath(projectPath) {
            try {
                this.logProjectOpen('manual-open:start', { projectPath });

                // Use ProjectManager to load the project
                const loadedProject = await this.projectManager.loadProject(projectPath);
                this.logProjectOpen('manual-open:loadProject', {
                    projectPath,
                    loaded: !!loadedProject,
                    name: loadedProject?.name || null,
                    mapCount: loadedProject?.maps?.filter(Boolean).length || 0
                });

                if (!loadedProject) {
                    const loadError = this.projectManager.lastLoadError || null;
                    this.logProjectOpen('manual-open:failed', { projectPath, loadError });
                    const details = loadError?.message ? `\n\n${loadError.message}` : '';
                    RRDialog.alert(this._tt("Failed to load project. Make sure it's a valid RPG Rebuilder or RPG Maker project.") + `\n\n${projectPath}${details}`, { title: this._t('menu.openProject'), kind: 'error' });
                    return;
                }

                // acquireProjectLock already explains a live lock conflict.
                if (!this.acquireProjectLock(loadedProject.path)) {
                    this.logProjectOpen('manual-open:lock-rejected', { projectPath });
                    return;
                }

                this.currentProject = loadedProject;
                this.lastLoadedProjectPath = null;
                await this.uiManager.showEditorUI();
                await this.populateProjectUI();
                if (this.currentProject) localStorage.setItem('lastProjectPath', projectPath);
            } catch (error) {
                console.error(`Error opening project at ${projectPath}:`, error);
                this.logProjectOpen('manual-open:error', { projectPath, error: error.message || String(error) });
                RRDialog.alert(`${this._tt('Error opening project:')}\n${projectPath}\n\n${error.message || error}`, { title: this._t('menu.openProject'), kind: 'error' });
            }
    }

    captureProjectCopyFiles() {
        const clone = value => JSON.parse(JSON.stringify(value));
        const { path: ignored, maps, ...project } = this.currentProject;
        const files = { 'project.rpgreactor': clone(project), 'data/MapInfos.json': clone(maps || []) };
        const database = this.databaseManager;
        for (const [key, file] of database?.dataFiles || []) {
            if (database.data[key] !== undefined) {
                files[`data/${file}`] = clone(database.fileContent
                    ? database.fileContent(file, database.data[key]) : database.data[key]);
            }
        }
        if (database?.data?.editorNames != null) files['data/Database.names.json'] = clone(database.data.editorNames);
        const tilemap = this.tilemapManager, editor = this.eventManager?.eventEditor;
        if (tilemap?.currentMap) {
            const map = clone(tilemap.getPersistedMapData());
            if (editor?.hasUncommittedChanges?.()) {
                const event = clone(editor.currentEvent);
                map.events ||= [null];
                let index = map.events.findIndex(entry => entry?.id === event.id);
                if (editor.needsInitialCommit && index >= 0) {
                    const used = new Set(map.events.filter(Boolean).map(entry => entry.id));
                    event.id = 1;
                    while (used.has(event.id) || map.events[event.id]) event.id++;
                    index = event.id;
                }
                map.events[index < 0 ? event.id : index] = event;
            }
            files[`data/Map${String(tilemap.currentMap.id).padStart(3, '0')}.json`] = map;
            if (tilemap.currentMap.reactor3d) {
                files[`data/Map${String(tilemap.currentMap.id).padStart(3, '0')}.r3d.json`] = clone(tilemap.currentMap.reactor3d);
            }
        }
        const path = require('path'), root = this.currentProject.path;
        return Object.fromEntries(Object.entries(files).map(([name, data]) =>
            [path.relative(root, this._authorPath(path.join(root, name))).replace(/\\/g, '/'), data]));
    }

    /** Save the current document, including event drafts, to a new folder without saving the source. */
    async saveProjectAs() {
        if (!this.projectLoaded || !this.currentProject?.path || typeof nw === 'undefined' || this._savingProjectAs) return;
        if (this._ironmoonSave && !await this._ironmoonSave) return;
        const title = this._tt('Save Project As');
        const path = require('path');
        const sourceProject = this.currentProject, sourcePath = sourceProject.path;
        const choice = await this.uiManager.showNewProjectDialog({
            defaultName: `${this.currentProject.name || path.basename(sourcePath)} Copy`,
            title,
            okLabel: this._tt('Save'),
            templates: false,
            validate: name => this.projectManager.isSafeProjectName(name)
                ? ''
                : this._tt('Project name must be a safe single folder name.')
        });
        if (!choice) return;
        const basePath = await RRDirectoryPicker.pick(path.dirname(sourcePath));
        if (!basePath) return;
        if (this.currentProject !== sourceProject) return;
        const targetPath = path.join(basePath, choice.name);
        this._savingProjectAs = true;
        const body = typeof document !== 'undefined' ? document.body : null;
        if (body) body.style.cursor = 'progress';
        try {
            document.activeElement?.blur?.();
            const files = this.captureProjectCopyFiles(), snapshot = JSON.stringify(files);
            const verifySource = () => {
                if (this.currentProject !== sourceProject || JSON.stringify(this.captureProjectCopyFiles()) !== snapshot) {
                    throw new Error('复制期间编辑内容发生变化，请重新另存为。当前修改仍保留在原窗口。');
                }
                if (typeof IronmoonProjectSafety !== 'undefined') IronmoonProjectSafety.assertSources(sourcePath);
            };
            verifySource();
            await this.projectManager.copyProjectTo(sourcePath, targetPath, choice.name, { files, verifySource });
            if (typeof IronmoonProjectSafety !== 'undefined' && this._ironmoonRecoveryTimer) IronmoonProjectSafety.finish(this);
            this.eventManager?.eventEditor?._hideEditor?.();
        } catch (error) {
            console.error('Save As failed:', error);
            await RRDialog.alert(`${this._tt('The project could not be copied.')}\n\n${error.message || error}`, { title: title, kind: 'error' });
            return;
        } finally {
            this._savingProjectAs = false;
            if (body) body.style.cursor = '';
        }
        await this.openProjectAtPath(targetPath);
    }

    /** File › Import Project…: an RPG Maker 2000/2003 project becomes a new Reactor project, then opens. */

    async populateProjectUI() {
        if (typeof IronmoonWorkflowStatus !== 'undefined') IronmoonWorkflowStatus.unmount();
        if (this._ironmoonRecoveryTimer) {
            clearInterval(this._ironmoonRecoveryTimer);
            this._ironmoonRecoveryTimer = null;
        }
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this)) {
            this.projectLoaded = false;
            const root = this.currentProject.path;
            IronmoonProjectSafety.recover(root);
            await IronmoonProjectSafety.offerRecovery(root);
            IronmoonProjectSafety.trackSources(root);
            this.currentProject = await this.projectManager.loadProject(root);
            if (!this.currentProject) throw new Error('Recovered project could not be loaded.');
            this.ironmoonProfile = null;
            try { this.ironmoonProfile = await IronmoonDefoldBridge.inspect(root, true); }
            catch (error) {
                if(typeof IronmoonGameConnection!=='undefined')this.ironmoonProfile=await IronmoonGameConnection.show(this,error);
                else await this._alertSaveProblem(`无法读取已连接游戏的指令目录：\n${error.message}`);
            }
        }
        // Load database
        this.logProjectOpen('populate:start', { projectPath: this.currentProject?.path || null });
        this._notifyProjectChanged();
        const dbLoaded = await this.databaseManager.loadAllData(this.currentProject.path, this.ironmoonProfile);
        this.logProjectOpen('populate:database', { loaded: dbLoaded });

        if (!dbLoaded) {
            this.logProjectOpen('populate:database-failed');
            this.mediaSurfacePreviewManager?.beforeMapChange?.();
            this.releaseProjectLock();
            if (this.tilemapManager) this.tilemapManager.destroy();
            this.tilemapManager = null;
            this.lastLoadedProjectPath = null;
            this.currentProject = null;
            this.projectLoaded = false;
            this._notifyProjectChanged();
            await this.uiManager.showWelcomeScreen();
            this.updateWindowTitle();
            RRDialog.alert(this._tt('The project database could not be loaded. Check the JSON files for parse errors.'), { title: this._t('menu.openProject'), kind: 'error' });
            return;
        }

        // MapInfos is owned by the project controller; keep database readers on
        // the same object so a database save cannot overwrite newer map metadata.
        this.databaseManager.data.mapInfos = this.currentProject.maps || [];

        // Check if we've switched to a different project
        const projectHasChanged = this.lastLoadedProjectPath !== this.currentProject.path;

        // Initialize PIXI if not already done
        if (!this.app) {
            this.app = new PIXI.Application();
            const container = document.getElementById('canvas-container');

            // Get initial container size
            const rect = container.getBoundingClientRect();

            await this.app.init({
                backgroundColor: 0x111111,
                backgroundAlpha: 1,
                resolution: window.devicePixelRatio || 1,
                autoDensity: true,
                preference: 'webgl',
                // The discrete GPU of a dual-GPU Mac; Windows picks it from the
                // manifest's --force-high-performance-gpu switch.
                powerPreference: 'high-performance',
                antialias: false,
                roundPixels: true,  // PIXI8: Prevent sub-pixel rendering for crisp pixel art
                width: rect.width,
                height: rect.height
            });
            container.appendChild(this.app.canvas);
            this.app.canvas.style.display = 'block';
            this.app.canvas.style.imageRendering = 'pixelated';

            // Draw the map when it changes, not sixty times a second: see
            // MapRenderScheduler. Nothing is drawn while the Database window
            // covers the map.
            if (typeof MapRenderScheduler !== 'undefined') {
                const databaseViewer = () => this._databaseViewer?.isConnected
                    ? this._databaseViewer
                    : (this._databaseViewer = document.getElementById('database-viewer'));
                new MapRenderScheduler(this.app, {
                    // The Database over the map (not beside it), or a playtest in front: nothing to draw for.
                    // Park the map while a detached authoring window owns input.
                    isCovered: () => (!!databaseViewer()?.classList?.contains('active') && !databaseViewer().classList.contains('rr-database-floating'))
                        || !!window.reactor?.playtestManager?.ownsGpu?.()
                        || window.RRDetachedWindow?.previewActive?.() === false
                }).install({ inputElement: container });
            }

            // Handle window resize, once a frame: dragging a window edge fires
            // this far more often than the screen can show, and every call
            // reallocated the canvas. With a map open the tilemap crops the
            // canvas to the map itself, so sizing it to the whole panel first
            // was a second reallocation per event for nothing.
            let resizeFrame = null;
            window.addEventListener('resize', () => {
                if (resizeFrame !== null) return;
                resizeFrame = requestAnimationFrame(() => {
                    resizeFrame = null;
                    const tilemap = this.tilemapManager;
                    if (!tilemap?.currentMap) {
                        const newRect = container.getBoundingClientRect();
                        this.app.renderer.resize(newRect.width, newRect.height);
                    }
                    // The tilemap coalesces window and panel layout changes.
                    tilemap?.scheduleViewportResize?.();
                });
            });
        }

        // Initialize or recreate tilemap manager if project changed
        if (!this.tilemapManager || projectHasChanged) {
            // Clean up old TilemapManager before replacing it
            if (this.tilemapManager) {
                if (typeof window !== 'undefined') window.reactor?.claimMapTool?.('none');
                this.mediaSurfacePreviewManager?.beforeMapChange?.();
                this.tilemapManager.destroy();
            }

            this.tilemapManager = new TilemapManager(
                this.app,
                this.currentProject.path,
                this.databaseManager
            );
            this.tilemapManager.getZoomReference=map=>typeof IronmoonDefoldBridge!=='undefined'
                ? IronmoonDefoldBridge.mapZoomReference(this.ironmoonProfile,map):1;

            // PERFORMANCE: Wrap TilemapManager methods for profiling
            if (window.perfProfiler) {
                perfProfiler.wrapMethod(this.tilemapManager, 'renderTile', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'renderAutotile', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'renderShadowTile', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'updateA1Tiles', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'updateShadowTile', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'clearTileSpritesAt', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'getVisibleTileBounds', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'renderLayerHighlights', 'TilemapManager');
                perfProfiler.wrapMethod(this.tilemapManager, 'updateTiles', 'TilemapManager');
            }

            // Initialize region manager
            this.regionManager = new RegionManager(this.tilemapManager);

            /*
             * Handed straight to the map editor, because it holds its own
             * reference and both of these are rebuilt with the tilemap they
             * draw on.
             *
             * The object manager used to be given to the editor only when the
             * Objects tab was *clicked*. Open a project with that tab already
             * selected — which is where the last session left it — and the
             * editor was still holding the manager built for the project before
             * it, or none at all. `paintTile` checks for one and returns
             * quietly when it is missing, so painting an object designation
             * did nothing whatsoever: no mark, no error, no clue.
             */
            this.bindMapEditorSurfaces();

            // Update TilesetPaletteViewer project path if it exists
            if (this.tilesetPaletteViewer) {
                this.tilesetPaletteViewer.setProjectPath(this.currentProject.path);
            }
            // Character sheets are cached by path, and a path only identifies a
            // file within one project: two projects with a `People1` would show
            // the first one's art in the second.
            if (this.eventManager && this.eventManager.forgetCharacterImages) {
                this.eventManager.forgetCharacterImages();
            }

            // Note: MapEditor and EventManager will be reinitialized in the onMapLoaded callback
            // when a map loads, ensuring they get the new TilemapManager's container

            // Update the tracked project path
            this.lastLoadedProjectPath = this.currentProject.path;
        }

        // Add map search functionality
        this.setupMapSearch();

        // Populate maps list
        this.renderMapsList();
        this.logProjectOpen('populate:maps-rendered', { mapCount: this.currentProject.maps?.filter(Boolean).length || 0 });

        // Auto-load last edited map or first map
        const lastMapId = localStorage.getItem(this.getLastMapStorageKey()) || localStorage.getItem('lastMapId');
        let mapToLoad = null;

        if (lastMapId && this.currentProject.maps.find(m => m && m.id === parseInt(lastMapId))) {
            mapToLoad = parseInt(lastMapId);
        } else if (this.currentProject.maps[1]) {
            mapToLoad = this.currentProject.maps[1].id;
        }

        if (mapToLoad) {
            this.logProjectOpen('populate:load-map', { mapId: mapToLoad });
            const loaded = await this.loadMap(mapToLoad);
            this.logProjectOpen('populate:load-map-result', { mapId: mapToLoad, loaded });
            if (!loaded) {
                for (const map of this.currentProject.maps) {
                    if (!map || map.id === mapToLoad) continue;
                    this.logProjectOpen('populate:fallback-map', { mapId: map.id });
                    if (await this.loadMap(map.id)) {
                        this.logProjectOpen('populate:fallback-map-result', { mapId: map.id, loaded: true });
                        break;
                    }
                }
            }
        }

        this.updateWindowTitle();

        this.projectLoaded = true;
        this.captureProjectSavedState();
        if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this)) {
            IronmoonProjectSafety.start(this);
            if (typeof IronmoonWorkflowStatus !== 'undefined') IronmoonWorkflowStatus.mount(this);
            this.uiManager.showMapNote?.(this._tt('Map and story editing · Recovery drafts every 5 seconds · Ctrl+S to save, Ctrl+R to playtest'));
        }
        this.logProjectOpen('populate:complete', { projectPath: this.currentProject.path });

        // Notify audio player that project is loaded (via global reactor instance)
        if (window.reactor && window.reactor.audioPlayer) {
            window.reactor.audioPlayer.setCurrentProject(this.currentProject);
        }
    }

    // Set up map search functionality
    setupMapSearch() {
        const mapsList = document.getElementById('maps-list');
        if (!mapsList) return;

        // Check if search already exists
        if (document.getElementById('map-search-input')) return;

        // Create search container
        const searchContainer = document.createElement('div');
        searchContainer.style.cssText = `
            padding: 8px;
            background-color: var(--color-bg-list-item);
            border-bottom: 1px solid var(--color-border);
        `;

        const searchInput = document.createElement('input');
        searchInput.id = 'map-search-input';
        searchInput.type = 'text';
        searchInput.placeholder = this._tt('Search maps...');
        searchInput.style.cssText = `
            width: 100%;
            padding: 6px 8px;
            background-color: var(--color-bg-input-alt);
            color: var(--color-text);
            border: 1px solid var(--color-border-input);
            border-radius: 3px;
            font-size: 12px;
            box-sizing: border-box;
        `;

        searchInput.addEventListener('input', (e) => {
            this.filterMaps(e.target.value);
        });

        searchContainer.appendChild(searchInput);
        mapsList.parentNode.insertBefore(searchContainer, mapsList);

        // Setup tab switching
        this.setupMapTabs();
    }

    // Setup tab switching for Map Tree and Quick Access
    setupMapTabs() {
        const mapTreeTab = document.getElementById('map-tree-tab');
        const quickAccessTab = document.getElementById('quick-access-tab');
        const mapsList = document.getElementById('maps-list');
        const quickAccessList = document.getElementById('quick-access-list');

        if (!mapTreeTab || !quickAccessTab || !mapsList || !quickAccessList) return;

        // Right-clicking the empty part of either list used to fall through
        // to NW.js's own page menu (Reload App, Inspect...). Map rows keep
        // their menu; the space around them gets one of its own.
        if (!mapsList.__rrContextMenuBound) {
            mapsList.__rrContextMenuBound = true;
            mapsList.addEventListener('contextmenu', (e) => {
                if (e.target.closest && e.target.closest('[data-map-id]')) return;
                e.preventDefault();
                this.showMapListContextMenu(e.pageX, e.pageY);
            });
            quickAccessList.addEventListener('contextmenu', (e) => {
                if (e.target.closest && e.target.closest('[data-map-id]')) return;
                e.preventDefault();
                this.showQuickAccessContextMenu(e.pageX, e.pageY);
            });
        }

        mapTreeTab.addEventListener('click', () => {
            mapTreeTab.classList.add('active');
            mapTreeTab.style.backgroundColor = 'var(--color-bg-surface)';
            mapTreeTab.style.color = 'var(--color-text)';
            quickAccessTab.classList.remove('active');
            quickAccessTab.style.backgroundColor = 'var(--color-bg-list-item)';
            quickAccessTab.style.color = 'var(--color-text-muted)';
            mapsList.style.display = 'block';
            quickAccessList.style.display = 'none';
        });

        quickAccessTab.addEventListener('click', () => {
            quickAccessTab.classList.add('active');
            quickAccessTab.style.backgroundColor = 'var(--color-bg-surface)';
            quickAccessTab.style.color = 'var(--color-text)';
            mapTreeTab.classList.remove('active');
            mapTreeTab.style.backgroundColor = 'var(--color-bg-list-item)';
            mapTreeTab.style.color = 'var(--color-text-muted)';
            quickAccessList.style.display = 'block';
            mapsList.style.display = 'none';
            this.renderQuickAccessList();
        });
    }

    // Filter maps based on search text
    filterMaps(searchText) {
        // The tree is drawn again from the search field, so a map under a
        // closed branch is found too; the flat Quick Access rows are filtered here.
        if (this.currentProject) this.renderMapsList();
        const mapItems = document.querySelectorAll('#quick-access-list [data-map-id]');
        const lowerSearch = searchText.trim().toLowerCase();

        mapItems.forEach(item => {
            const mapName = item.textContent.toLowerCase();
            if (mapName.includes(lowerSearch)) {
                item.style.display = 'block';
            } else {
                item.style.display = 'none';
            }
        });
    }

    // Render the maps list as hierarchical tree
    bindMapListNavigation(list) {
        if (typeof RRPickerIndex === 'undefined') return;
        RRPickerIndex.bindListNavigation(list, {
            items: () => list.querySelectorAll('[data-map-id]'),
            isSelected: item => Number(item.dataset.mapId) === Number(list.dataset.keyboardMapId || this.tilemapManager?.currentMap?.id),
            select: item => {
                const id = Number(item.dataset.mapId);
                const request = list._rrMapNavigation = (list._rrMapNavigation || 0) + 1;
                list.dataset.keyboardMapId = String(id);
                const finish = () => { if (list._rrMapNavigation === request) delete list.dataset.keyboardMapId; };
                this.loadMap(id).then(finish, error => { finish(); console.warn('Could not load selected map:', error); });
            }
        });
    }

    renderMapsList() {
        this.clearMapDropFeedback();
        const mapsList = document.getElementById('maps-list');
        if (!mapsList) return;
        this.bindMapListNavigation(mapsList);

        // Store the currently loaded map ID to re-highlight after render
        const currentMapId = this.tilemapManager?.currentMap?.id;

        // Save current scroll position
        const scrollTop = mapsList.scrollTop;

        if (this.currentProject.maps && this.currentProject.maps.length > 0) {
            mapsList.innerHTML = '';
            let selectedElement = null;

            // One pass: parentId → sorted children. Spread-copying and
            // filtering the whole maps array once per tree node made large
            // projects quadratic per render.
            const childrenByParent = new Map();
            this.currentProject.maps.forEach((map, index) => {
                if (!map || !map.id) return;
                if (!childrenByParent.has(map.parentId)) {
                    childrenByParent.set(map.parentId, []);
                }
                childrenByParent.get(map.parentId).push({ ...map, index });
            });
            for (const list of childrenByParent.values()) {
                list.sort((a, b) => (a.order || 0) - (b.order || 0));
            }

            // A search shows the maps whose names match, each under its
            // parents, whether or not their branches are open. It is read
            // here so that every redraw of the list keeps it.
            const search = (document.getElementById('map-search-input')?.value || '').trim().toLowerCase();
            let found = null;
            if (search) {
                found = new Set();
                const byId = new Map();
                this.currentProject.maps.forEach(map => { if (map && map.id) byId.set(map.id, map); });
                byId.forEach(map => {
                    if (!String(map.name || this._tt('Unnamed Map')).toLowerCase().includes(search)) return;
                    for (let shown = map; shown && !found.has(shown.id); shown = byId.get(shown.parentId)) found.add(shown.id);
                });
            }

            // Build hierarchical tree starting from root (parentId = 0)
            const buildTree = (parentId, depth = 0) => {
                const children = childrenByParent.get(parentId) || [];

                children.forEach(map => {
                    if (found && !found.has(map.id)) return;
                    const mapItem = document.createElement('div');
                    mapItem.className = 'tree-item';
                    mapItem.setAttribute('data-map-id', map.id);
                    mapItem.setAttribute('draggable', 'true');
                    mapItem.style.paddingLeft = `${8 + depth * 16}px`;

                    // Check if this map has children
                    const hasChildren = childrenByParent.has(map.id);

                    // Add expand/collapse icon if has children
                    if (hasChildren) {
                        const icon = document.createElement('span');
                        icon.className = 'tree-icon';
                        icon.textContent = (map.expanded || found) ? '▼ ' : '► ';
                        icon.style.cssText = 'cursor: pointer; user-select: none; margin-right: 4px;';
                        icon.addEventListener('click', (e) => {
                            e.stopPropagation();
                            this.toggleMapExpanded(map.id);
                        });
                        mapItem.appendChild(icon);
                    } else {
                        // Add spacing for alignment
                        const spacer = document.createElement('span');
                        spacer.textContent = '   ';
                        mapItem.appendChild(spacer);
                    }

                    // Add map name
                    const nameSpan = document.createElement('span');
                    nameSpan.textContent = map.name || this._tt('Unnamed Map');
                    mapItem.appendChild(nameSpan);

                    // Highlight if this is the currently loaded map
                    if (currentMapId && map.id === currentMapId) {
                        mapItem.classList.add('selected');
                        selectedElement = mapItem;
                    }

                    // Add click handler to load map
                    mapItem.addEventListener('click', () => {
                        this.loadMap(map.id);
                    });

                    // Add right-click context menu handler
                    mapItem.addEventListener('contextmenu', (e) => {
                        e.preventDefault();
                        this.showMapContextMenu(e.pageX, e.pageY, map.id);
                    });

                    // Add drag and drop handlers
                    this.addMapDragHandlers(mapItem, map);

                    mapsList.appendChild(mapItem);

                    // Recursively build children if expanded
                    if (hasChildren && (map.expanded || found)) {
                        buildTree(map.id, depth + 1);
                    }
                });
            };

            // Start building from root level (parentId = 0)
            buildTree(0);

            // Scroll to the selected element to keep it visible
            if (selectedElement) {
                // Use setTimeout to ensure DOM has updated
                setTimeout(() => {
                    selectedElement.scrollIntoView({
                        behavior: 'auto',
                        block: 'nearest',
                        inline: 'nearest'
                    });
                }, 0);
            } else {
                // No selected element, restore previous scroll position
                mapsList.scrollTop = scrollTop;
            }
        } else {
            mapsList.innerHTML = `<div class="tree-item">${this._tt('No maps yet')}</div>`;
        }
    }

    // Toggle map expanded state
    toggleMapExpanded(mapId) {
        const map = this.currentProject.maps[mapId];
        if (map) {
            map.expanded = !map.expanded;
            this.renderMapsList();
        }
    }

    clearMapDropFeedback() {
        this._mapDropTarget?.removeAttribute('data-map-drop');
        this._mapDropTarget = null;
    }

    mapDropPosition(mapItem, clientY) {
        const rect = mapItem.getBoundingClientRect();
        if (clientY < rect.top + rect.height * 0.25) return 'before';
        if (clientY > rect.bottom - rect.height * 0.25) return 'after';
        return 'child';
    }

    canDropMap(draggedId, targetId) {
        const maps = this.currentProject?.maps;
        return !!(maps?.[draggedId] && maps?.[targetId] && draggedId !== targetId
            && !this.isAncestor(draggedId, targetId));
    }

    // Paint feedback inside the row: inserting a sibling moves the target
    // under a stationary pointer and repeatedly changes its drop zone.
    addMapDragHandlers(mapItem, map) {
        mapItem.addEventListener('dragstart', e => {
            this.clearMapDropFeedback();
            this._draggedMapId = map.id;
            mapItem.style.opacity = '0.5';
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', map.id);
        });
        mapItem.addEventListener('dragend', () => {
            mapItem.style.opacity = '';
            this._draggedMapId = null;
            this.clearMapDropFeedback();
        });
        mapItem.addEventListener('dragover', e => {
            e.preventDefault();
            const valid = this.canDropMap(this._draggedMapId, map.id);
            e.dataTransfer.dropEffect = valid ? 'move' : 'none';
            if (!valid) { this.clearMapDropFeedback(); return; }
            if (this._mapDropTarget !== mapItem) {
                this.clearMapDropFeedback();
                this._mapDropTarget = mapItem;
            }
            const position = this.mapDropPosition(mapItem, e.clientY);
            if (mapItem.getAttribute('data-map-drop') !== position) {
                mapItem.setAttribute('data-map-drop', position);
            }
        });
        mapItem.addEventListener('dragleave', e => {
            // Crossing a label/icon inside the row does not leave the row.
            if (e.relatedTarget instanceof Node && mapItem.contains(e.relatedTarget)) return;
            if (this._mapDropTarget === mapItem) this.clearMapDropFeedback();
        });
        mapItem.addEventListener('drop', e => {
            e.preventDefault();
            e.stopPropagation();
            const draggedId = this._draggedMapId;
            const position = this.mapDropPosition(mapItem, e.clientY);
            this.clearMapDropFeedback();
            this._draggedMapId = null;
            if (!this.canDropMap(draggedId, map.id)) return;
            if (position === 'before') this.moveMapBefore(draggedId, map.id);
            else if (position === 'after') this.moveMapAfter(draggedId, map.id);
            else this.moveMapAsChild(draggedId, map.id);
        });
    }

    // Move a map to be before another map (same parent)
    moveMapBefore(draggedMapId, targetMapId) {
        const draggedMap = this.currentProject.maps[draggedMapId];
        const targetMap = this.currentProject.maps[targetMapId];

        if (!draggedMap || !targetMap) return;

        // Prevent making a map its own ancestor
        if (this.isAncestor(draggedMapId, targetMapId)) {
            this.uiManager.showMapNote?.(this._tt('Cannot move a parent into its own child'));
            return;
        }

        // Set same parent as target and slot just before it — the fractional
        // order is unambiguous under the stable sibling sort and gets
        // renumbered to integers immediately below.
        draggedMap.parentId = targetMap.parentId;
        draggedMap.order = targetMap.order - 0.5;

        // Recalculate order for all siblings
        this.recalculateMapOrder(targetMap.parentId);

        this.renderMapsList();
    }

    // Move a map to be after another map (same parent)
    moveMapAfter(draggedMapId, targetMapId) {
        const draggedMap = this.currentProject.maps[draggedMapId];
        const targetMap = this.currentProject.maps[targetMapId];

        if (!draggedMap || !targetMap) return;

        // Prevent making a map its own ancestor
        if (this.isAncestor(draggedMapId, targetMapId)) {
            this.uiManager.showMapNote?.(this._tt('Cannot move a parent into its own child'));
            return;
        }

        // Set same parent as target and slot just after it (fractional order
        // avoids ties with the existing next sibling before renumbering)
        draggedMap.parentId = targetMap.parentId;
        draggedMap.order = targetMap.order + 0.5;

        // Recalculate order for all siblings
        this.recalculateMapOrder(targetMap.parentId);

        this.renderMapsList();
    }

    // Move a map to be a child of another map
    moveMapAsChild(draggedMapId, targetMapId) {
        const draggedMap = this.currentProject.maps[draggedMapId];
        const targetMap = this.currentProject.maps[targetMapId];

        if (!draggedMap || !targetMap) return;

        // Prevent making a map its own ancestor
        if (this.isAncestor(draggedMapId, targetMapId)) {
            this.uiManager.showMapNote?.(this._tt('Cannot move a parent into its own child'));
            return;
        }

        // Set new parent
        draggedMap.parentId = targetMapId;

        // Expand target to show the new child
        targetMap.expanded = true;

        // Recalculate order for new siblings
        this.recalculateMapOrder(targetMapId);

        this.renderMapsList();
    }

    // Check if a map is an ancestor of another (to prevent circular references)
    isAncestor(potentialAncestorId, mapId) {
        let currentMap = this.currentProject.maps[mapId];
        while (currentMap && currentMap.parentId !== 0) {
            if (currentMap.parentId === potentialAncestorId) {
                return true;
            }
            currentMap = this.currentProject.maps[currentMap.parentId];
        }
        return false;
    }

    // Recalculate order values for all maps with the same parent
    recalculateMapOrder(parentId) {
        const siblings = this.currentProject.maps
            .map((map, index) => ({ ...map, index }))
            .filter(map => map && map.parentId === parentId)
            .sort((a, b) => (a.order || 0) - (b.order || 0));

        siblings.forEach((map, index) => {
            this.currentProject.maps[map.index].order = index;
        });
    }

    // Render Quick Access list
    renderQuickAccessList() {
        const quickAccessList = document.getElementById('quick-access-list');
        if (!quickAccessList) return;
        this.bindMapListNavigation(quickAccessList);

        // Store the currently loaded map ID to re-highlight after render
        const currentMapId = this.tilemapManager?.currentMap?.id;

        if (this.currentProject.maps && this.currentProject.maps.length > 0) {
            // Filter maps marked as quick access
            const quickMaps = this.currentProject.maps
                .map((map, index) => ({ ...map, index }))
                .filter(map => map && map.id && map.quick === true)
                .sort((a, b) => (a.order || 0) - (b.order || 0));

            if (quickMaps.length > 0) {
                quickAccessList.innerHTML = '';

                quickMaps.forEach(map => {
                    const mapItem = document.createElement('div');
                    mapItem.className = 'tree-item';
                    mapItem.setAttribute('data-map-id', map.id);
                    mapItem.textContent = map.name || this._tt('Unnamed Map');

                    // Highlight if this is the currently loaded map
                    if (currentMapId && map.id === currentMapId) {
                        mapItem.classList.add('selected');
                    }

                    // Add click handler to load map
                    mapItem.addEventListener('click', () => {
                        this.loadMap(map.id);
                    });

                    // Add right-click context menu handler
                    mapItem.addEventListener('contextmenu', (e) => {
                        e.preventDefault();
                        this.showMapContextMenu(e.pageX, e.pageY, map.id);
                    });

                    quickAccessList.appendChild(mapItem);
                });
            } else {
                quickAccessList.innerHTML = `<div class="tree-item">${this._tt('No quick access maps yet')}</div>`;
            }
        } else {
            quickAccessList.innerHTML = `<div class="tree-item">${this._tt('No quick access maps yet')}</div>`;
        }
    }

    initializeNewProject() {
        // Fallback for demo mode
        const mapsList = document.getElementById('maps-list');
        mapsList.innerHTML = `
            <div class="tree-item" data-map="MAP001">MAP001: ${this._tt('Untitled Map')}</div>
        `;
    }

    async saveProject() {
        if(typeof IronmoonFormDrafts!=='undefined'&&!await IronmoonFormDrafts.save(this))return false;
        const editor = this.eventManager?.eventEditor;
        if (editor?.isOpen?.()) {
            const modal = typeof document !== 'undefined' ? document.getElementById('event-editor-modal') : null;
            if (typeof EventCommandList !== 'undefined' && EventCommandList.coveredByDialog(modal)) {
                await this._alertSaveProblem('请先确认当前指令，再保存项目；事件草稿仍保留在窗口中。');
                return false;
            }
            (modal?.ownerDocument || (typeof document !== 'undefined' ? document : null))?.activeElement?.blur?.();
            if (editor.applyChanges() !== true) return false;
        }
        return await this.saveAll();
    }

    async saveAll(options = {}) {
        if (this._ironmoonSave) return this._ironmoonSave;
        if (typeof IronmoonDefoldBridge === 'undefined' || !IronmoonDefoldBridge.forController(this)) {
            return this._saveAll();
        }
        this._ironmoonSave = (async () => {
            this.verifyProjectOwnership(this.captureProjectOwnership(), { requireWrite: true });
            await this._authorFiles().prepareSave(this);
            this.verifyProjectOwnership(this.captureProjectOwnership(), { requireWrite: true });
            IronmoonProjectSafety.snapshot(this);
            const tilemap = this.tilemapManager;
            const baseline = { project: this.savedProjectState, maps: this.savedMapInfosState,
                database: { ...this.databaseManager.savedState }, map: tilemap?.savedMapState,
                sidecar: tilemap?.savedSidecarState };
            const tx = IronmoonProjectSafety.begin(this.currentProject.path);
            try {
                const saved = await this._saveAll();
                IronmoonProjectSafety.end(tx, saved);
                if (saved) {
                    IronmoonDefoldBridge.invalidateStatus?.(this);
                    this._ironmoonRecoveryBases = {};
                    try { IronmoonProjectSafety.snapshot(this); }
                    catch (error) {
                        console.error('Saved author data, but could not refresh recovery copy:', error);
                        this.uiManager.showMapNote?.(`工程已保存，恢复副本更新失败：${error.message}`, 15000, true);
                    }
                }
                if (saved && options.validate !== false) void IronmoonDefoldBridge.validate(this);
                return saved;
            } catch (error) {
                this.savedProjectState = baseline.project;
                this.savedMapInfosState = baseline.maps;
                this.databaseManager.savedState = baseline.database;
                if (tilemap) {
                    tilemap.savedMapState = baseline.map;
                    tilemap.savedSidecarState = baseline.sidecar;
                }
                if (IronmoonProjectSafety.active === tx) IronmoonProjectSafety.end(tx, false);
                throw error;
            }
        })();
        try { return await this._ironmoonSave; }
        catch (error) {
            await this._alertSaveProblem(`工程保存失败，恢复记录已保留：\n${error.message}`);
            return false;
        } finally { this._ironmoonSave = null; }
    }

    async _saveAll() {
        if (!this.projectLoaded || !this.currentProject) return false;

        // The individual synchronous writers advance their own dirty-state
        // baselines. Keep the old baselines until the whole save, including
        // browser persistence, is known to have completed.
        const savedStateBefore = {
            project: this.savedProjectState,
            mapInfos: this.savedMapInfosState,
            database: this.databaseManager?.savedState
                ? { ...this.databaseManager.savedState }
                : null,
            map: this.tilemapManager?.savedMapState,
            mapSidecar: this.tilemapManager?.savedSidecarState
        };
        const restoreSavedState = () => {
            this.savedProjectState = savedStateBefore.project;
            this.savedMapInfosState = savedStateBefore.mapInfos;
            if (savedStateBefore.database) this.databaseManager.savedState = savedStateBefore.database;
            if (this.tilemapManager) {
                this.tilemapManager.savedMapState = savedStateBefore.map;
                this.tilemapManager.savedSidecarState = savedStateBefore.mapSidecar;
            }
        };

        if (typeof document !== 'undefined' && document.activeElement?.blur) {
            document.activeElement.blur();
        }

        // Event drafts commit through Apply/OK. The inspector can outlive its
        // modal (and map), so flushing it here would overwrite later map drags
        // with cached model/elevation values from an earlier editing session.
        // An unchanged map is not rewritten: a database Apply goes through
        // here too, and the open map with its 3D sidecar can be megabytes.
        const tilemap = this.tilemapManager;
        const mapNeedsSave = !!tilemap?.currentMap
            && (tilemap.savedMapState == null || typeof tilemap.isMapDirty !== 'function' || tilemap.isMapDirty());
        if (mapNeedsSave && tilemap.saveMap() !== true) {
            restoreSavedState();
            await this._alertSaveProblem('The current map could not be saved.');
            return false;
        }

        if (!await this.databaseManager.saveAllData(this.currentProject.path)) {
            restoreSavedState();
            await this._alertSaveProblem('One or more database files could not be saved.');
            return false;
        }

        if (!await this.projectManager.saveProject(this.currentProject)) {
            restoreSavedState();
            await this._alertSaveProblem('The project metadata or map list could not be saved.');
            return false;
        }

        const browserHost = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (browserHost?.mode === 'web' && typeof browserHost.flush === 'function') {
            try {
                await browserHost.flush();
            } catch (error) {
                restoreSavedState();
                console.error('Error saving to browser storage:', error);
                await this._alertSaveProblem('The project could not be saved to browser storage.');
                return false;
            }
        }

        const databaseEditor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        const databaseViewer = typeof document !== 'undefined' ? document.getElementById('database-viewer') : null;
        if (databaseEditor && databaseViewer?.classList.contains('active')) {
            databaseEditor.takeDatabaseSnapshot(true);
        }

        this.captureProjectSavedState();
        this.updateWindowTitle();
        return true;
    }

    async loadMap(mapId, options = {}) {
        const tilemapManager = this.tilemapManager;
        if (!tilemapManager) {
            return false;
        }
        // The map already open is not loaded again, and nothing of its own load is cancelled: its parallax and image
        // layers, still drawing, dropped their picture when the load counter moved for a click on the same map.
        if (tilemapManager.currentMap?.id === mapId && !options.forceReload) {
            // Another map still loading: a click on the open one keeps it, and that load is let go.
            if (this._mapLoadPending) { ++this._mapLoadRequest; tilemapManager.cancelPendingMapLoad?.(); this._mapLoadPending = false; }
            return true;
        }
        const request = ++this._mapLoadRequest;
        tilemapManager.cancelPendingMapLoad?.();
        // The event window floats over the map: it closes with it, asking first about unapplied edits.
        const eventEditor = this.eventManager?.eventEditor;
        if (eventEditor?.closeForMapChange && !await eventEditor.closeForMapChange({ ask: !options.skipDirtyCheck })) return false;
        if (!options.skipDirtyCheck && !await this.confirmUnsavedChanges('map')) return false;
        if (request !== this._mapLoadRequest || tilemapManager !== this.tilemapManager) return false;

        this.mediaSurfacePreviewManager?.beforeMapChange?.();
        this._mapLoadPending = true;
        const success = await tilemapManager.loadMap(mapId);
        if (request === this._mapLoadRequest) this._mapLoadPending = false;
        if (request !== this._mapLoadRequest || tilemapManager !== this.tilemapManager) return false;

        if (success) {
            // Save last edited map
            localStorage.setItem(this.getLastMapStorageKey(), mapId.toString());

            // Highlight selected map in list
            this.highlightCurrentMap(mapId);

            // This callback will be set by main app
            if (this.onMapLoaded) {
                this.onMapLoaded();
            }

            this.structureWorkshop?.mapChanged?.();

            return true;
        } else {
            this.mediaSurfacePreviewManager?.setMap?.(tilemapManager.currentMap, tilemapManager);
            // A click in the map list that does nothing says why.
            const reason = tilemapManager.lastLoadError;
            this.uiManager.showMapNote?.(`${this._tt('This map could not be opened.')}${reason ? ' ' + reason : ''}`);
            return false;
        }
    }

    /**
     * Open the Structure workshop's plot, a map with no file, the way
     * loadMap opens a real one (the caller has asked about unsaved work).
     */
    async openWorkshopMap(mapData) {
        const request = ++this._mapLoadRequest;
        const tilemapManager = this.tilemapManager;
        if (!tilemapManager?.loadMapObject) return false;
        tilemapManager.cancelPendingMapLoad?.();
        this.mediaSurfacePreviewManager?.beforeMapChange?.();
        const success = await tilemapManager.loadMapObject(mapData);
        if (request !== this._mapLoadRequest || tilemapManager !== this.tilemapManager || !success) return false;
        this.highlightCurrentMap(-1);
        if (this.onMapLoaded) this.onMapLoaded();
        return true;
    }

    // Highlight the currently selected map in the maps list
    highlightCurrentMap(mapId) {
        let selectedElement = null;
        document.querySelectorAll('#maps-list [data-map-id], #quick-access-list [data-map-id]').forEach(item => {
            item.classList.remove('selected');
            if (parseInt(item.getAttribute('data-map-id')) === mapId) {
                item.classList.add('selected');
                selectedElement = item;
            }
        });

        // Scroll selected map into view
        if (selectedElement) {
            setTimeout(() => {
                selectedElement.scrollIntoView({
                    behavior: 'auto',
                    block: 'nearest',
                    inline: 'nearest'
                });
            }, 0);
        }
    }

    getCurrentProject() {
        return this.currentProject;
    }

    isProjectLoaded() {
        return this.projectLoaded;
    }

    getTilemapManager() {
        return this.tilemapManager;
    }

    getRegionManager() {
        return this.regionManager;
    }

    getMapInfos() {
        return this.currentProject?.maps || null;
    }

    getMapEditor() {
        return this.mapEditor;
    }

    setMapEditor(mapEditor) {
        this.mapEditor = mapEditor;
        this.bindMapEditorSurfaces();
    }

    /**
     * Give the map editor the surfaces it paints through.
     *
     * One place, called from both ends — whenever the surfaces are rebuilt and
     * whenever the editor arrives — so neither has to remember about the other.
     * Each of these is constructed around a TilemapManager, and that is rebuilt
     * per project, so a reference kept across a project switch points at the
     * previous project's map.
     */
    bindMapEditorSurfaces() {
        if (!this.mapEditor) return;
        if (this.tilemapManager) this.mapEditor.tilemapManager = this.tilemapManager;
        if (this.regionManager) this.mapEditor.regionManager = this.regionManager;
    }

    /**
     * Rebind both tileset surfaces after the database rewrites Tilesets.json.
     *
     * Neither reloads on its own: the palette reads the file when a map opens
     * and the map canvas captures its tileset record at the same moment, so
     * assigning a sheet had no visible effect until the editor was restarted,
     * and tiles painted from a newly added sheet rendered nothing.
     *
     * The map canvas reloads only the slots that changed and repaints only if
     * the map actually uses them; the palette re-reads the file, which is cheap
     * because it renders one sheet at a time.
     */
    async refreshTilesetSurfaces(tilesetId = null) {
        const mapData = this.tilemapManager?.currentMap;
        if (!mapData) return false;

        const mapTilesetId = mapData.tilesetId || 1;
        // A save against some other tileset cannot affect what is on screen.
        if (tilesetId != null && Number(tilesetId) !== Number(mapTilesetId)) return false;

        const tileset = this.databaseManager?.data?.tilesets?.[mapTilesetId];
        if (tileset && this.tilemapManager?.refreshTilesetImages) {
            await this.tilemapManager.refreshTilesetImages(tileset);
        }
        if (this.tilesetPaletteViewer?.loadTilesetForMap) {
            await this.tilesetPaletteViewer.loadTilesetForMap(mapData);
        }
        // Passability edited in the database shows on the map at once.
        if (tileset && this.tilemapManager) this.tilemapManager.currentTileset = tileset;
        this.tilemapManager?.refreshPassage?.();
        return true;
    }

    /**
     * Listen once for tileset saves, coalescing bursts.
     *
     * The tileset editor announces a save on every flag edit as well as on an
     * image assignment, so a few seconds of clicking passability emits a stream
     * of these. Without the delay each one would re-read the file and diff the
     * sheets.
     */
    installTilesetSaveListener() {
        if (this._tilesetSavedHandler || typeof document === 'undefined') return;
        this._tilesetSavedHandler = event => {
            const tilesetId = event?.detail?.tilesetId ?? null;
            if (this._tilesetSavedTimer) clearTimeout(this._tilesetSavedTimer);
            this._tilesetSavedTimer = setTimeout(() => {
                this._tilesetSavedTimer = null;
                this.refreshTilesetSurfaces(tilesetId);
            }, 150);
        };
        document.addEventListener('rr-tileset-saved', this._tilesetSavedHandler);
    }

    setTilesetPaletteViewer(viewer) {
        this.tilesetPaletteViewer = viewer;
        this.installTilesetSaveListener();
    }

    _t(key, params) {
        return (typeof window !== 'undefined' && window.I18n) ? window.I18n.t(key, params) : key;
    }

    _tt(text) {
        return (typeof window !== 'undefined' && window.I18n) ? window.I18n.tText(text) : text;
    }

    // Show context menu for map
    /** Menu for the empty part of the map tree: a new root-level map, or paste. */
    showMapListContextMenu(x, y) {
        this.showContextMenuItems(x, y, [
            { label: this._t('mapCtx.newMap'), action: () => this.createNewMap(null) },
            { label: this._t('mapCtx.pasteMap'), action: () => this.pasteMap(null) }
        ]);
    }

    /** Menu for the empty part of Quick Access: toggles the open map. */
    showQuickAccessContextMenu(x, y) {
        const currentId = this.tilemapManager?.currentMap?.id ?? null;
        const map = currentId ? (this.currentProject?.maps || [])[currentId] : null;
        const inQuick = !!(map && map.quick === true);
        this.showContextMenuItems(x, y, [{
            label: this._tt(inQuick ? 'Remove current map from Quick Access' : 'Add current map to Quick Access'),
            action: () => this.toggleQuickAccess(currentId),
            enabled: !!map
        }]);
    }

    showMapContextMenu(x, y, mapId) {
        // Check if map is already in quick access
        const map = this.currentProject.maps[mapId];
        const isInQuickAccess = map && map.quick === true;
        const deleteMapIds = this.getMapAndDescendantIds(mapId);
        const remainingMapCount = (this.currentProject.maps || [])
            .filter(mapInfo => mapInfo && !deleteMapIds.includes(mapInfo.id))
            .length;
        const canDeleteMap = !!map && typeof nw !== 'undefined' && remainingMapCount > 0;

        const menuItems = [
            { label: this._t('mapCtx.editMap'), action: () => this.editMap(mapId) },
            { label: this._t('mapCtx.newMap'), action: () => this.createNewMap(mapId) },
            {
                label: this._t(isInQuickAccess ? 'mapCtx.removeQuick' : 'mapCtx.addQuick'),
                action: () => this.toggleQuickAccess(mapId)
            },
            { separator: true },
            { label: this._t('mapCtx.copyMap'), action: () => this.copyMap(mapId), enabled: true },
            { label: this._t('mapCtx.pasteMap'), action: () => this.pasteMap(mapId), enabled: true },
            { label: this._t('mapCtx.deleteMap'), action: () => this.deleteMap(mapId), enabled: canDeleteMap },
            { separator: true },
            { label: this._t('mapCtx.saveImage'), action: () => this.saveMapAsImage(mapId), enabled: !!map && typeof nw !== 'undefined' }
        ];

        this.showContextMenuItems(x, y, menuItems);
    }

    /** Show a themed context menu of {label, action, enabled} / {separator} items at page coordinates. */
    showContextMenuItems(x, y, menuItems) {
        // Remove any existing context menu
        this.hideMapContextMenu();

        const contextMenu = document.createElement('div');
        contextMenu.id = 'map-context-menu';
        contextMenu.style.cssText = `
            position: fixed;
            background-color: var(--color-bg-menubar);
            border: 1px solid var(--color-border);
            border-radius: 4px;
            padding: 4px 0;
            z-index: 10001;
            min-width: 200px;
            box-shadow: 0 4px 8px rgba(0, 0, 0, 0.3);
            visibility: hidden;
        `;

        menuItems.forEach(item => {
            if (item.separator) {
                const separator = document.createElement('div');
                separator.style.cssText = 'height: 1px; background-color: var(--color-border); margin: 4px 0;';
                contextMenu.appendChild(separator);
            } else {
                const menuItem = document.createElement('div');
                menuItem.textContent = item.label;
                const isEnabled = item.enabled !== false;
                menuItem.dataset.disabled = String(!isEnabled);
                menuItem.setAttribute('role', 'menuitem');
                menuItem.style.cssText = `
                    padding: 6px 16px;
                    cursor: ${isEnabled ? 'pointer' : 'default'};
                    color: ${isEnabled ? 'var(--color-text)' : 'var(--color-text-dim)'};
                    font-size: 13px;
                    transition: background-color 0.15s;
                `;

                if (isEnabled) {
                    // Accent hover — same convention as the menubar dropdowns
                    // (.html-menu-option:hover), not the old hardcoded blue.
                    menuItem.addEventListener('mouseenter', () => {
                        menuItem.style.backgroundColor = 'var(--color-accent-tint-25)';
                        menuItem.style.color = 'var(--color-text-strong)';
                    });
                    menuItem.addEventListener('mouseleave', () => {
                        menuItem.style.backgroundColor = 'transparent';
                        menuItem.style.color = 'var(--color-text)';
                    });
                    menuItem.addEventListener('click', () => {
                        item.action();
                        this.hideMapContextMenu();
                    });
                }

                contextMenu.appendChild(menuItem);
            }
        });

        document.body.appendChild(contextMenu);

        // Calculate proper position to keep menu on screen
        const menuRect = contextMenu.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        // Adjust horizontal position if menu would go off right edge
        let finalX = x;
        if (x + menuRect.width > viewportWidth) {
            finalX = viewportWidth - menuRect.width - 10; // 10px margin from edge
        }

        // Adjust vertical position if menu would go off bottom edge
        let finalY = y;
        if (y + menuRect.height > viewportHeight) {
            finalY = viewportHeight - menuRect.height - 10; // 10px margin from edge
        }

        // Apply final position and make visible
        contextMenu.style.left = `${finalX}px`;
        contextMenu.style.top = `${finalY}px`;
        contextMenu.style.visibility = 'visible';
        contextMenu.setAttribute('role', 'menu');
        window.RRKeyboardNavigation?.menu(contextMenu, {
            items: () => contextMenu.children,
            isDisabled: row => row.dataset.disabled === 'true',
            close: () => this.hideMapContextMenu()
        });

        // Close menu when clicking outside
        const closeMenu = (e) => {
            if (!contextMenu.contains(e.target)) {
                this.hideMapContextMenu();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => {
            document.addEventListener('click', closeMenu);
        }, 0);
    }

    hideMapContextMenu() {
        const existingMenu = document.getElementById('map-context-menu');
        if (existingMenu) {
            existingMenu._rrMenuKeys?.dispose();
            existingMenu.remove();
        }
    }

    // Toggle quick access for a map
    toggleQuickAccess(mapId) {
        const map = this.currentProject.maps[mapId];
        if (map) {
            map.quick = !map.quick;
            // If currently viewing quick access tab, refresh it
            const quickAccessTab = document.getElementById('quick-access-tab');
            if (quickAccessTab && quickAccessTab.classList.contains('active')) {
                this.renderQuickAccessList();
            }
        }
    }

    // Edit map properties
    editMap(mapId) {
        let map = null;

        // If this is the currently loaded map in TilemapManager, use that data (most up-to-date)
        if (this.tilemapManager && this.tilemapManager.currentMap && this.tilemapManager.currentMap.id === mapId) {
            map = this.tilemapManager.currentMap;
        } else {
            // Load map data from disk (Map###.json)
            if (typeof nw !== 'undefined') {
                const fs = require('fs');
                const path = require('path');
                const mapFile = `Map${String(mapId).padStart(3, '0')}.json`;
                const mapPath = this._authorPath(path.join(this.currentProject.path, 'data', mapFile));

                if (fs.existsSync(mapPath)) {
                    try {
                        map = this._authorFiles().read(fs, mapPath);
                        map.id = mapId;
                        // The 3D section edits the sidecar, which lives beside
                        // the map rather than in it.
                        this.tilemapManager?.loadMapSidecar?.(map);
                    } catch (e) {
                        console.error(`Could not read ${mapFile}:`, e);
                        RRDialog.alert(`${this._tt('Could not open map properties:')} ${mapFile} ${this._tt('is unreadable or corrupt.')}`, { title: this._t('mapProps.title'), kind: 'error' });
                        return;
                    }
                }
            }
        }

        if (!map) {
            return;
        }

        // Get the map name from MapInfos (the actual map name, not displayName)
        const mapInfo = this.currentProject.maps && this.currentProject.maps[mapId];
        if (mapInfo && mapInfo.name) {
            map.name = mapInfo.name;
        } else {
            // Fallback to displayName if no map name in MapInfos
            map.name = map.displayName || '';
        }

        this.openMapPropertiesModal(map);
    }

    // Create new map
    createNewMap(afterMapId = this.tilemapManager?.currentMap?.id ?? null) {
        const newMapId = this.getNextAvailableMapId();
        if (!newMapId) {
            RRDialog.alert(`${this._tt('Map')} ${this._tt('Max:')} ${globalThis.RR_LIMITS?.MAP_COUNT || 2000}`, { title: this._t('mapCtx.newMap'), kind: 'warning' });
            return;
        }
        // Create a default map object
        const newMap = {
            id: newMapId,
            name: 'New Map',
            displayName: '',
            tilesetId: this.newMapTilesetId(afterMapId),
            width: 17,
            height: 13,
            scrollType: 0,
            autoplayBgm: false,
            autoplayBgs: false,
            bgm: { name: '', pan: 0, pitch: 100, volume: 100 },
            bgs: { name: '', pan: 0, pitch: 100, volume: 80 },
            battleback1Name: '',
            battleback2Name: '',
            specifyBattleback: false,
            disableDashing: false,
            parallaxName: '',
            parallaxLoopX: false,
            parallaxLoopY: false,
            parallaxShow: false,
            parallaxSx: 0,
            parallaxSy: 0,
            encounterList: [],
            encounterStep: 30,
            note: '',
            data: [],
            events: []
        };

        this.openMapPropertiesModal(newMap, true, afterMapId);
    }

    /**
     * The tileset a new map starts on: that of the map it is made from in the tree (the open map when
     * none was named); else the first tileset with a picture in it. Tileset 1 can be an empty record.
     */
    newMapTilesetId(sourceMapId = null) {
        const tilesets = this.databaseManager?.data?.tilesets || [];
        const open = this.tilemapManager?.currentMap;
        let source = null;
        if (open && (sourceMapId == null || open.id === sourceMapId)) source = open.tilesetId;
        else if (sourceMapId != null) source = this.mapFileTilesetId(sourceMapId);
        if (source && tilesets[source]) return source;
        const drawn = tilesets.find(tileset => tileset && Array.isArray(tileset.tilesetNames) && tileset.tilesetNames.some(name => !!name));
        return drawn ? drawn.id : 1;
    }

    /** The tileset a map's file names, or null when it cannot be read. */
    mapFileTilesetId(mapId) {
        if (typeof nw === 'undefined' || !this.currentProject?.path) return null;
        try {
            const fs = require('fs');
            const path = require('path');
            const file = path.join(this.currentProject.path, 'data', `Map${String(mapId).padStart(3, '0')}.json`);
            return this._authorFiles().read(fs, file).tilesetId || null;
        } catch (error) {
            return null;
        }
    }

    getNextMapId() {
        return this.getNextAvailableMapId();
    }

    // Open map properties modal
    openMapPropertiesModal(mapData, isNewMap = false, afterMapId = null) {
        const modal = document.getElementById('map-properties-modal');
        if (!modal) {
            return;
        }

        // Store current map data and mode
        this.currentEditingMap = mapData;
        this.isCreatingNewMap = isNewMap;
        this.newMapPlacementAnchorId = isNewMap ? afterMapId : null;

        // Populate form fields
        this.populateMapPropertiesForm(mapData);

        // Setup modal controls
        this.setupMapPropertiesModalControls();
        this.setupMapResizeAnchorControls();

        // The heading names the map being edited, so it is composed after the
        // form is populated and re-composed as the name field is edited.
        this.updateMapPropertiesTitle();

        // Show modal
        modal.style.display = 'flex';
        // Tab stays inside and Escape is Cancel, unless a picker opened from here lies on top.
        window.RRKeyboardNavigation?.modal(modal, {
            onEscape: () => {
                const top = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
                if (!top || modal.contains(top)) document.getElementById('map-properties-cancel-btn')?.click();
            },
            container: () => modal.firstElementChild || modal
        })?.enter();
    }

    /**
     * Compose the Map Properties heading as `<base> | <id>: <name>`.
     *
     * The name is read from the live input rather than the map record so the
     * heading follows edits in General Settings before they are committed —
     * Cancel discards them, and the heading never claims a rename that was not
     * saved. Written through `textContent`, so an authored map name containing
     * markup cannot reach the editor's own interface as HTML.
     */
    updateMapPropertiesTitle() {
        const title = document.getElementById('map-properties-title');
        if (!title) return;

        const base = this.isCreatingNewMap ? this._t('mapCtx.newMap') : this._t('mapProps.title');
        const mapData = this.currentEditingMap;
        if (!mapData) {
            title.textContent = base;
            return;
        }

        const nameInput = document.getElementById('map-name-input');
        const name = (nameInput ? nameInput.value : mapData.name) || this._t('common.unnamed');
        // A map without an id is not a state the modal reaches today, but the
        // heading degrades to the name rather than printing a padded "000".
        title.textContent = Number.isFinite(mapData.id)
            ? `${base} | ${String(mapData.id).padStart(3, '0')}: ${name}`
            : `${base} | ${name}`;
    }

    populateMapPropertiesForm(mapData) {
        // General Settings
        document.getElementById('map-name-input').value = mapData.name || '';
        document.getElementById('map-display-name-input').value = mapData.displayName || '';
        document.getElementById('map-width-input').value = mapData.width || 17;
        document.getElementById('map-height-input').value = mapData.height || 13;
        const capabilities = globalThis.IronmoonAuthoring?.capabilities(this);
        for (const [id, maximum] of [['map-width-input', capabilities?.map_width || 128],
            ['map-height-input', capabilities?.map_height || 128]]) {
            const input = document.getElementById(id);
            input.max = String(maximum);
            input.title = `1–${maximum}`;
        }

        document.getElementById('map-encounter-steps-input').value = mapData.encounterStep || 30;

        // Populate tileset dropdown
        this.populateTilesetDropdown();
        this.selectTilesetOption(document.getElementById('map-tileset-select'), mapData.tilesetId || 1);

        // BGM / BGS: the track and its levels are chosen in the audio
        // picker, which is also where it plays; the form shows the choice.
        this._mapAudio = {
            bgm: this.mapAudioChoice(mapData.bgm, 100),
            bgs: this.mapAudioChoice(mapData.bgs, 80)
        };
        for (const type of ['bgm', 'bgs']) {
            const checkbox = document.getElementById(`map-autoplay-${type}-checkbox`);
            checkbox.checked = (type === 'bgm' ? mapData.autoplayBgm : mapData.autoplayBgs) || false;
            document.getElementById(`map-${type}-picker`).style.display = checkbox.checked ? 'block' : 'none';
            this.renderMapAudioChoice(type);
        }

        // Parallax Settings
        this.populateParallaxDropdown();
        const parallaxSelect = document.getElementById('map-parallax-image-select');
        const parallaxValue = mapData.parallaxName || '';
        parallaxSelect.value = parallaxValue;

        // If parallax value not found in dropdown, add it as a missing option
        if (parallaxValue && parallaxSelect.value !== parallaxValue) {
            const option = document.createElement('option');
            option.value = parallaxValue;
            option.textContent = `${parallaxValue} ${this._tt('(missing)')}`;
            option.style.color = 'var(--color-danger-bright)';
            parallaxSelect.appendChild(option);
            parallaxSelect.value = parallaxValue;
        }
        this.updateParallaxPreview();

        document.getElementById('map-note-textarea').value = mapData.note || '';

        // Encounters
        this.populateEncountersList(mapData.encounterList || []);
    }

    populateTilesetDropdown() {
        const select = document.getElementById('map-tileset-select');
        select.innerHTML = `<option value="1">${this._tt('Tileset 1')}</option>`; // Default option

        if (this.databaseManager && this.databaseManager.data.tilesets) {
            const tilesets = this.databaseManager.data.tilesets;
            select.innerHTML = '';
            tilesets.forEach((tileset, index) => {
                if (tileset && index > 0) { // Skip index 0 (null)
                    const tilesetId = tileset.id || index;
                    const option = document.createElement('option');
                    option.value = tilesetId;
                    // Lead with the database id so a tileset can be matched to
                    // its numbered row. Four digits, matching the Change
                    // Tileset command's picker — both list the same database
                    // and would otherwise label the same entry differently.
                    option.textContent = `${String(tilesetId).padStart(4, '0')}: ` +
                        (tileset.name || this._t('common.unnamed'));
                    select.appendChild(option);
                }
            });
        }

        // A select with no options renders as an empty sliver. A project whose
        // tilesets are all cleared still needs a control of normal height that
        // says so, rather than a collapsed bar.
        if (select.options.length === 0) {
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.textContent = this._t('common.none');
            select.appendChild(placeholder);
        }
    }

    /**
     * Point the dropdown at `tilesetId`, falling back to the first real entry.
     *
     * Assigning a value with no matching option leaves selectedIndex at -1: the
     * control then draws nothing and collapses to its padding, which reads as a
     * broken widget. Maps reach that state whenever their tileset was cleared
     * from the database, or when a new map defaults to id 1 in a project whose
     * tilesets start higher up.
     */
    selectTilesetOption(select, tilesetId) {
        if (!select) return '';
        select.value = String(tilesetId ?? '');
        if (select.selectedIndex < 0) {
            select.selectedIndex = select.options.length > 0 ? 0 : -1;
        }
        return select.value;
    }

    /** A map's bgm/bgs record with the defaults filled in. */
    mapAudioChoice(audio, defaultVolume) {
        const number = (value, fallback) => {
            const parsed = parseInt(value, 10);
            return Number.isFinite(parsed) ? parsed : fallback;
        };
        return {
            name: (audio && audio.name) || '',
            volume: number(audio && audio.volume, defaultVolume),
            pitch: number(audio && audio.pitch, 100),
            pan: number(audio && audio.pan, 0)
        };
    }

    /**
     * The BGM sequence list. The editor holds the working copy; its enabled
     * flag is whether a sequence plays at all, chosen in the music picker, and
     * a disabled sequence keeps its entries so switching back loses nothing.
     */

    /** The sequence as the form holds it: the editor's copy, or what the map had when there is no form. */

    /** Database > Music Sequences entries, for the pickers; empty before a project opens. */

    /**
     * The map's library choices: which entry plays as its music (0 is the
     * sequence stored on the map) and which as its battle music. A Move to
     * library waiting for OK lives only here, so Cancel leaves nothing behind.
     */

    /** Show the map's battle music: a track, a library sequence by name, or (None). */

    /** Battle music for this map, a track or a library sequence, through the shared picker. */

    /**
     * Which sequence the map's music plays, as the picker's Music sequence row
     * names it: '0' none (the track plays), 'map' the one stored on this map,
     * 'new' a Move to library waiting for OK, or a library entry's id.
     */

    /** "Music sequence: Name" for the form, or null while the track plays. */

    /** Switch the map's sequence on or off, keeping its entries either way. */

    /** Apply the picker's Music sequence row (values as mapBgmSequenceChoice names them). */

    /** The Music sequence row for the map music picker: (None), this map's own, a staged move, then the library. */

    /** Show what belongs to the chosen sequence under the music row, and the choice itself. */

    /** Move to library, first half: only the form changes until OK. */

    /**
     * Move to library, the OK half: add the entry and save System.json before
     * the map is written, so a failure leaves the map with its own copy and
     * nothing lost. Returns the new id, or 0 when the library was not saved.
     */

    /** The project's BGM track names, which the sequence list's starters are filled from. */
    bgmTrackNames() {
        if (!this.currentProject?.path || typeof RRAssetFiles === 'undefined') return [];
        try {
            const folder = require('path').join(this.currentProject.path, 'audio', 'bgm');
            return RRAssetFiles.listUnique(folder, RRAssetFiles.AUDIO_EXTENSIONS).map(file => file.name).filter(Boolean);
        } catch (error) {
            return [];
        }
    }

    /** A track for a sequence row or a palette pool, through the shared audio picker. */
    pickSequenceTrack(options) {
        return new Promise(resolve => {
            if (!this.currentProject?.path || !window.RRAudioPickerModal) return resolve(null);
            const path = require('path');
            const folder = path.join(this.currentProject.path, 'audio', 'bgm');
            RRAudioPickerModal.open({
                title: `${this._tt('Select')} BGM ${this._tt('File')}`,
                folderLabel: 'BGM',
                files: RRAssetFiles.listUnique(folder, RRAssetFiles.AUDIO_EXTENSIONS),
                selected: options.selected || '',
                levels: options.levels || null,
                previewLevels: options.previewLevels || undefined,
                loopDefault: false,
                zIndex: 10010,
                onOk: result => resolve(result),
                onCancel: () => resolve(null)
            });
        });
    }

    /** Show the chosen track and its levels for `type` ('bgm' | 'bgs'); a map's sequence is named in its place. */
    renderMapAudioChoice(type) {
        const choice = this._mapAudio?.[type];
        const track = document.getElementById(`map-${type}-track`);
        const levels = document.getElementById(`map-${type}-levels`);
        if (!choice || !track) return;
        const levelsText = choice.name
            ? this._t('mapProps.levels', { volume: choice.volume, pitch: choice.pitch, pan: choice.pan })
            : '';
        track.textContent = choice.name || this._t('common.none');
        track.style.color = choice.name ? 'var(--color-text)' : 'var(--color-text-muted)';
        if (levels) levels.textContent = levelsText;
    }

    /**
     * Choose a BGM/BGS track in the shared audio picker, which plays it and
     * carries the volume/pitch/pan cards; OK writes the whole choice back.
     */
    openMapAudioPicker(type) {
        if (!this.currentProject?.path || !window.RRAudioPickerModal) return;
        const path = require('path');
        const folder = path.join(this.currentProject.path, 'audio', type);
        const choice = this._mapAudio?.[type] || this.mapAudioChoice(null, type === 'bgs' ? 80 : 100);
        const label = type.toUpperCase();
        // Map music chooses its sequence here too, in a row above the tracks, as battle music does.
        const sequenceRow = null;

        RRAudioPickerModal.open({
            title: `${this._tt('Select')} ${label} ${this._tt('File')}`,
            folderLabel: label,
            files: RRAssetFiles.listUnique(folder, RRAssetFiles.AUDIO_EXTENSIONS),
            selected: choice.name,
            levels: { volume: choice.volume, pitch: choice.pitch, pan: choice.pan },
            loopDefault: true,
            zIndex: 10010,
            extraControls: sequenceRow ? sequenceRow.row : undefined,
            onOk: result => {
                this._mapAudio[type] = this.mapAudioChoice(result, type === 'bgs' ? 80 : 100);
                if (sequenceRow) this.setMapBgmSequenceChoice(sequenceRow.select.value);
                this.renderMapAudioChoice(type);
            }
        });
    }

    /** The map's physics as the form has it: only what differs from the project. */

    /** The default camera as the form has it now. */

    /**
     * The room as the map has it: the room and the sky are set on the map (Build › Terrain › Room and Sky),
     * so OK here keeps them as they are.
     */

    /**
     * Write the map's 3D switch and room to its sidecar, reporting whether
     * either changed.
     *
     * The map file has already been written by then: the room lives in
     * `Map###.r3d.json`, never in the map, and the note carries the switch.
     * For the loaded map the tilemap manager owns the file; any other map is
     * written directly.
     */

    populateBattlebackDropdowns() {
        const select1 = document.getElementById('map-battleback1-select');
        const select2 = document.getElementById('map-battleback2-select');
        select1.innerHTML = `<option value="">${this._t('common.none')}</option>`;
        select2.innerHTML = `<option value="">${this._t('common.none')}</option>`;

        if (!this.currentProject || !this.currentProject.path || (typeof nw === 'undefined' && !window.RPGReactorHost)) {
            return;
        }

        const fs = require('fs');
        const path = require('path');
        const bb1Folder = path.join(this.currentProject.path, 'img', 'battlebacks1');
        const bb2Folder = path.join(this.currentProject.path, 'img', 'battlebacks2');

        // Load battleback1 images
        if (fs.existsSync(bb1Folder)) {
            const files = RRAssetFiles.listImageReferences(bb1Folder);

            files.forEach(file => {
                const option = document.createElement('option');
                option.value = file;
                option.textContent = file;
                select1.appendChild(option);
            });
        }

        // Load battleback2 images
        if (fs.existsSync(bb2Folder)) {
            const files = RRAssetFiles.listImageReferences(bb2Folder);

            files.forEach(file => {
                const option = document.createElement('option');
                option.value = file;
                option.textContent = file;
                select2.appendChild(option);
            });
        }
    }

    populateParallaxDropdown() {
        this.fillParallaxSelect(document.getElementById('map-parallax-image-select'));
    }

    /**
     * List every parallax image in `select`, then point it at `value`.
     *
     * A name the map holds that is not on disk is still listed, flagged as
     * missing, so the assignment sticks and the author can see what is gone.
     */
    fillParallaxSelect(select, value) {
        if (!select) return;
        select.innerHTML = `<option value="">${this._t('common.none')}</option>`;

        if (this.currentProject && this.currentProject.path && (typeof nw !== 'undefined' || window.RPGReactorHost)) {
            const fs = require('fs');
            const path = require('path');
            const parallaxFolder = path.join(this.currentProject.path, 'img', 'parallaxes');
            if (fs.existsSync(parallaxFolder)) {
                RRAssetFiles.listImageReferences(parallaxFolder).forEach(file => {
                    const option = document.createElement('option');
                    option.value = file;
                    option.textContent = file;
                    select.appendChild(option);
                });
            }
        }

        if (value === undefined) return;
        select.value = value || '';
        if (value && select.value !== value) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = `${value} ${this._tt('(missing)')}`;
            option.style.color = 'var(--color-danger-bright)';
            select.appendChild(option);
            select.value = value;
        }
    }

    populateEncountersList(encounters) {
        const list = document.getElementById('map-encounters-list');
        list.innerHTML = '';

        encounters.forEach((encounter, index) => {
            this.addEncounterRow(encounter, index);
        });
    }

    addEncounterRow(encounter = null, index = null) {
        const list = document.getElementById('map-encounters-list');
        const row = document.createElement('div');
        row.style.cssText = 'display: grid; grid-template-columns: 2fr 1fr 2fr auto; gap: 6px; padding: 4px 6px; background-color: var(--color-bg-menubar); border-radius: 3px; margin-bottom: 3px;';

        // Troop dropdown
        const troopSelect = document.createElement('select');
        troopSelect.style.cssText = 'padding: 3px 4px; background-color: var(--color-bg-input-alt); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; font-size: 11px; width: 100%; box-sizing: border-box;';
        troopSelect.innerHTML = `<option value="0">${this._t('common.none')}</option>`;

        if (this.databaseManager && this.databaseManager.data.troops) {
            const troops = this.databaseManager.data.troops;
            troops.forEach((troop, i) => {
                if (troop && i > 0) {
                    const option = document.createElement('option');
                    option.value = i;
                    option.textContent = troop.name || `${this._tt('Troop')} ${i}`;
                    troopSelect.appendChild(option);
                }
            });
        }

        if (encounter && encounter.troopId) {
            troopSelect.value = encounter.troopId;
        }

        // Weight input
        const weightInput = document.createElement('input');
        weightInput.type = 'number';
        weightInput.min = '1';
        weightInput.max = '99';
        weightInput.value = encounter ? (encounter.weight || 10) : 10;
        weightInput.style.cssText = 'padding: 3px 4px; background-color: var(--color-bg-input-alt); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; font-size: 11px; width: 100%; box-sizing: border-box;';

        // Range container (whole map vs regions)
        const rangeContainer = document.createElement('div');
        rangeContainer.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';

        // Radio buttons container
        const radioContainer = document.createElement('div');
        radioContainer.style.cssText = 'display: flex; gap: 8px; font-size: 10px;';

        const radioId = `encounter-range-${Date.now()}-${Math.random()}`;

        // Whole map radio
        const wholeMapLabel = document.createElement('label');
        wholeMapLabel.style.cssText = 'display: flex; align-items: center; gap: 3px; color: var(--color-text); cursor: pointer;';
        const wholeMapRadio = document.createElement('input');
        wholeMapRadio.type = 'radio';
        wholeMapRadio.name = radioId;
        wholeMapRadio.value = 'whole';
        wholeMapLabel.appendChild(wholeMapRadio);
        wholeMapLabel.appendChild(document.createTextNode(this._tt('Whole Map')));

        // Regions radio
        const regionsLabel = document.createElement('label');
        regionsLabel.style.cssText = 'display: flex; align-items: center; gap: 3px; color: var(--color-text); cursor: pointer;';
        const regionsRadio = document.createElement('input');
        regionsRadio.type = 'radio';
        regionsRadio.name = radioId;
        regionsRadio.value = 'regions';
        regionsLabel.appendChild(regionsRadio);
        regionsLabel.appendChild(document.createTextNode(this._tt('Regions')));

        radioContainer.appendChild(wholeMapLabel);
        radioContainer.appendChild(regionsLabel);

        // Regions input (for specifying region IDs)
        const regionsInput = document.createElement('input');
        regionsInput.type = 'text';
        regionsInput.placeholder = '0,1,2';
        regionsInput.title = '区域编号 0–255，用逗号分隔；0 表示未绘制区域编号的格子。';
        regionsInput.style.cssText = 'padding: 2px 4px; background-color: var(--color-bg-input-alt); border: 1px solid var(--color-border-input); color: var(--color-text); border-radius: 3px; font-size: 10px; width: 100%; box-sizing: border-box;';

        // Set initial values based on encounter data
        const isWholeMap = !encounter || !encounter.regionSet || encounter.regionSet.length === 0;
        if (isWholeMap) {
            wholeMapRadio.checked = true;
            regionsInput.disabled = true;
            regionsInput.style.opacity = '0.5';
            regionsInput.value = '';
        } else {
            regionsRadio.checked = true;
            regionsInput.value = encounter.regionSet.join(',');
        }

        // Toggle regions input enabled/disabled based on radio selection
        wholeMapRadio.addEventListener('change', () => {
            if (wholeMapRadio.checked) {
                regionsInput.disabled = true;
                regionsInput.style.opacity = '0.5';
            }
        });

        regionsRadio.addEventListener('change', () => {
            if (regionsRadio.checked) {
                regionsInput.disabled = false;
                regionsInput.style.opacity = '1';
                if (!regionsInput.value) {
                    regionsInput.value = '1';
                }
            }
        });

        rangeContainer.appendChild(radioContainer);
        rangeContainer.appendChild(regionsInput);

        // Store references for data extraction
        rangeContainer._wholeMapRadio = wholeMapRadio;
        rangeContainer._regionsRadio = regionsRadio;
        rangeContainer._regionsInput = regionsInput;

        // Delete button
        const deleteBtn = document.createElement('button');
        deleteBtn.textContent = '×';
        deleteBtn.style.cssText = 'padding: 2px 6px; background-color: var(--color-danger); border: none; color: var(--color-text-strong); border-radius: 3px; font-size: 14px; cursor: pointer; font-weight: bold; line-height: 1;';
        deleteBtn.addEventListener('click', () => {
            row.remove();
        });

        row.appendChild(troopSelect);
        row.appendChild(weightInput);
        row.appendChild(rangeContainer);
        row.appendChild(deleteBtn);

        list.appendChild(row);
    }

    /**
     * Bind a Map Properties listener exactly once per element and event type.
     *
     * The modal is reopened by re-showing the same document nodes, so an
     * unconditional `addEventListener` on each open stacks another handler and
     * one interaction then runs all of them. The modal's buttons dodge this by
     * clone-and-replace, but that is not available to controls whose live value
     * has already been populated — cloning restores the value attribute and
     * discards what was just written in. Rebinding by stored reference works
     * for both cases.
     */
    _bindMapPropertiesListener(elementId, type, handler) {
        const element = document.getElementById(elementId);
        if (!element) return;
        if (!this._mapPropertiesHandlers) this._mapPropertiesHandlers = {};
        const key = `${elementId}:${type}`;
        const previous = this._mapPropertiesHandlers[key];
        if (previous) element.removeEventListener(type, previous);
        this._mapPropertiesHandlers[key] = handler;
        element.addEventListener(type, handler);
    }

    setupMapPropertiesModalControls() {
        // Remove old event listeners by cloning buttons
        const oldOkBtn = document.getElementById('map-properties-ok-btn');
        const oldCancelBtn = document.getElementById('map-properties-cancel-btn');
        const oldCloseBtn = document.getElementById('map-properties-close-btn');
        const oldAddEncounterBtn = document.getElementById('map-add-encounter-btn');

        const okBtn = oldOkBtn.cloneNode(true);
        const cancelBtn = oldCancelBtn.cloneNode(true);
        const closeBtn = oldCloseBtn.cloneNode(true);
        const addEncounterBtn = oldAddEncounterBtn.cloneNode(true);

        oldOkBtn.replaceWith(okBtn);
        oldCancelBtn.replaceWith(cancelBtn);
        oldCloseBtn.replaceWith(closeBtn);
        oldAddEncounterBtn.replaceWith(addEncounterBtn);

        // OK button
        okBtn.addEventListener('click', async () => {
            const createdMapId = this.isCreatingNewMap ? this.currentEditingMap?.id : null;
            if (!await this.saveMapProperties()) return;
            closeModal();
            // A new map opens once it is made.
            if (createdMapId) await this.loadMap(createdMapId);
        });

        // Cancel and Close buttons
        const closeModal = () => {
            const modal = document.getElementById('map-properties-modal');
            modal.style.display = 'none';
            modal._rrModalKeys?.leave();
        };
        cancelBtn.addEventListener('click', closeModal);
        closeBtn.addEventListener('click', closeModal);

        // Add encounter button
        addEncounterBtn.addEventListener('click', () => {
            this.addEncounterRow();
        });

        // Keep the heading in step with the name field.
        this._bindMapPropertiesListener('map-name-input', 'input',
            () => this.updateMapPropertiesTitle());

        // Toggle checkboxes
        this._bindMapPropertiesListener('map-autoplay-bgm-checkbox', 'change', (e) => {
            document.getElementById('map-bgm-picker').style.display = e.target.checked ? 'block' : 'none';
        });
        this._bindMapPropertiesListener('map-autoplay-bgs-checkbox', 'change', (e) => {
            document.getElementById('map-bgs-picker').style.display = e.target.checked ? 'block' : 'none';
        });
        // The track is chosen in the audio picker; the name shown is a second way in.
        this._bindMapPropertiesListener('map-bgm-choose-btn', 'click', () => this.openMapAudioPicker('bgm'));
        this._bindMapPropertiesListener('map-bgm-sequence-move-btn', 'click', () => this.stageSequenceMove());
        this._bindMapPropertiesListener('map-battle-bgm-choose-btn', 'click', () => this.openMapBattleMusicPicker());
        this._bindMapPropertiesListener('map-battle-bgm-track', 'click', () => this.openMapBattleMusicPicker());
        this._bindMapPropertiesListener('map-battle-bgm-clear-btn', 'click', () => {
            this._mapBattleBgm = null;
            this.renderMapBattleMusic();
        });
        this._bindMapPropertiesListener('map-bgm-track', 'click', () => this.openMapAudioPicker('bgm'));
        this._bindMapPropertiesListener('map-bgs-choose-btn', 'click', () => this.openMapAudioPicker('bgs'));
        this._bindMapPropertiesListener('map-bgs-track', 'click', () => this.openMapAudioPicker('bgs'));

        // Themed step buttons stand in for the browser spinner on every number
        // field of the dialog.
        document.querySelectorAll('#map-properties-modal [data-map-props-step]').forEach(button => {
            button.onclick = () => {
                const input = document.getElementById(button.dataset.target);
                if (!input || input.disabled) return;
                const direction = Number(button.dataset.mapPropsStep) > 0 ? 1 : -1;
                try {
                    direction > 0 ? input.stepUp() : input.stepDown();
                } catch (error) {
                    input.value = (Number(input.value) || 0) + direction * (Number(input.step) || 1);
                }
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
            };
        });

        this._bindMapPropertiesListener('map-specify-battleback-checkbox', 'change', (e) => {
            document.getElementById('map-battleback-picker').style.display = e.target.checked ? 'grid' : 'none';
        });

        // A parallax is the map's picture, so it is chosen by looking at it.
        // The dropdown stays — it is the fastest way back to a name you already
        // know — and the thumbnail beneath it is both the answer to "which one
        // is this?" and a second way into the picker.
        this._bindMapPropertiesListener('map-parallax-browse-btn', 'click',
            () => this.openParallaxPicker());
        this._bindMapPropertiesListener('map-parallax-preview', 'click',
            () => this.openParallaxPicker());
        this._bindMapPropertiesListener('map-parallax-image-select', 'change',
            () => this.updateParallaxPreview());
        this._bindMapPropertiesListener('map-battleback1-browse-btn', 'click',
            () => this.openBattlebackPicker(1));
        this._bindMapPropertiesListener('map-battleback2-browse-btn', 'click',
            () => this.openBattlebackPicker(2));

    }

    /** The folder a project keeps its parallaxes in, or null outside one. */
    parallaxFolder() {
        if (!this.currentProject || !this.currentProject.path) return null;
        if (typeof nw === 'undefined' && !window.RPGReactorHost) return null;
        return require('path').join(this.currentProject.path, 'img', 'parallaxes');
    }

    /**
     * Show the chosen parallax under the dropdown.
     *
     * A filename is a poor description of a picture, and parallax names run to
     * things like `!Aeheri-Leader-Room` — enough to tell two apart only if you
     * already know both. The thumbnail is hidden rather than blanked when
     * nothing is chosen, so an unused section takes no room.
     */
    updateParallaxPreview() {
        const wrap = document.getElementById('map-parallax-preview');
        const img = document.getElementById('map-parallax-preview-img');
        const caption = document.getElementById('map-parallax-preview-caption');
        const select = document.getElementById('map-parallax-image-select');
        if (!wrap || !img || !select) return;

        const name = select.value || '';
        const folder = this.parallaxFolder();
        const assets = window.RRAssetFiles;
        if (!name || !folder || !assets) {
            wrap.style.display = 'none';
            img.removeAttribute('src');
            return;
        }
        img.src = assets.imageUrlFor(folder, name);
        // A name still in the map data whose file has gone says so here rather
        // than showing a broken image and leaving it to be puzzled over.
        img.onerror = () => {
            wrap.style.display = 'none';
            if (caption) caption.textContent = '';
        };
        img.onload = () => {
            wrap.style.display = 'block';
            if (caption) {
                caption.textContent = `${name} — ${img.naturalWidth}x${img.naturalHeight}`;
            }
        };
    }

    /**
     * Choose a parallax by looking at it.
     *
     * Reuses the editor's own image picker, so this list behaves like every
     * other image list in the program. `(None)` is offered as an entry rather
     * than as a separate button, because clearing the parallax is the same kind
     * of choice as picking one and belongs in the same place.
     */
    openParallaxPicker() {
        const tt = text => this._tt(text);
        const folder = this.parallaxFolder();
        const assets = window.RRAssetFiles;
        const picker = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        if (!folder || !assets || !picker || typeof picker.showImagePicker !== 'function') return;

        let files = [];
        try {
            files = assets.listImageReferences(folder);
        } catch (error) {
            console.error('Error reading parallaxes folder:', error);
        }
        if (files.length === 0) {
            RRDialog.alert(tt('No parallax images found in img/parallaxes folder'), { title: this._t('mapProps.title'), kind: 'warning' });
            return;
        }

        const select = document.getElementById('map-parallax-image-select');
        const current = select ? select.value : '';

        picker.showImagePicker(
            tt('Select Parallax Background'),
            files,
            (name) => {
                if (!select) return;
                // A file on disk that the dropdown has not been rebuilt for
                // would otherwise silently refuse the assignment.
                if (![...select.options].some(option => option.value === name)) {
                    const option = document.createElement('option');
                    option.value = name;
                    option.textContent = name || tt('(None)');
                    select.appendChild(option);
                }
                select.value = name;
                this.updateParallaxPreview();
                select.dispatchEvent(new Event('change', { bubbles: true }));
            },
            (name) => assets.imageUrlFor(folder, name),
            current || undefined,
            { selectButtonLabel: tt('Use This Parallax'), allowNone: true }
        );
    }

    openBattlebackPicker(layer) {
        const picker = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        const select = document.getElementById(`map-battleback${layer}-select`);
        if (!this.currentProject?.path || !select) return;
        if (typeof nw === 'undefined' && !window.RPGReactorHost) return;
        if (typeof picker?.browseImageFolder !== 'function') return;

        picker.browseImageFolder({
            projectPath: this.currentProject.path,
            folder: layer === 2 ? 'battlebacks2' : 'battlebacks1',
            title: this._tt(layer === 2 ? 'Select Battleback 2' : 'Select Battleback 1'),
            current: select.value || '',
            allowNone: true,
            onPick: (name) => {
                if (![...select.options].some(option => option.value === name)) {
                    const option = document.createElement('option');
                    option.value = name;
                    option.textContent = name || this._tt('(None)');
                    select.appendChild(option);
                }
                select.value = name;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
    }

    writeMapDataFile(mapData) {
        if (typeof nw === 'undefined' || !this.currentProject?.path) return false;

        try {
            const fs = require('fs');
            const path = require('path');
            const mapPath = path.join(this.currentProject.path, 'data', `Map${String(mapData.id).padStart(3, '0')}.json`);
            const dataToSave = { ...mapData };
            delete dataToSave.id;
            delete dataToSave.name;
            delete dataToSave.reactor3d;
            const json = typeof RRMapJson !== 'undefined'
                ? RRMapJson.stringify(dataToSave)
                : JSON.stringify(dataToSave, null, 2);
            this._writeFileAtomic(fs, mapPath, json, 'utf8');
            if (this.bumpVersionId() === false) return false;
            return true;
        } catch (error) {
            console.error('Error writing map file:', error);
            return false;
        }
    }

    // RPG Maker regenerates $dataSystem.versionId on every editor save; the
    // runtime's Scene_Load.reloadMapIfUpdated compares it against save files
    // to force a fresh map setup when data changed. Without this, loading a
    // save made on an older version of an edited map leaves stale
    // Game_Events pointing at missing $dataMap entries (crash at map load).
    bumpVersionId() {
        if (typeof nw === 'undefined' || !this.currentProject?.path) return;
        try {
            const fs = require('fs');
            const path = require('path');
            const systemPath = path.join(this.currentProject.path, 'data', 'System.json');
            const system = this._authorFiles().read(fs, systemPath);
            system.versionId = Math.floor(Math.random() * 100000000);
            this._writeFileAtomic(fs, systemPath, (typeof RRJson !== 'undefined' && RRJson.stringify ? RRJson.stringify(system) : JSON.stringify(system, null, 2)));
            return true;
        } catch (error) {
            console.error('Error bumping versionId:', error);
            return false;
        }
    }

    captureMapPropertiesState() {
        const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
        const history = typeof window !== 'undefined' ? window.reactor?.mapHistory : null;
        const databaseEditor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        return {
            project: this.currentProject, maps: clone(this.currentProject.maps),
            editing: this.currentEditingMap, editingData: clone(this.currentEditingMap),
            map: this.tilemapManager?.currentMap, mapData: clone(this.tilemapManager?.currentMap),
            database: clone(this.databaseManager?.data), databaseSaved: clone(this.databaseManager?.savedState),
            generation: this.databaseManager?.mutationGeneration,
            mapSaved: this.tilemapManager?.savedMapState, sidecarSaved: this.tilemapManager?.savedSidecarState,
            mapsSaved: this.savedMapInfosState, projectSaved: this.savedProjectState,
            tools: [this.mapEditor, this.eventManager].filter(Boolean).map(tool =>
                ({ tool, undo: tool.undoStack?.slice() || [], redo: tool.redoStack?.slice() || [] })),
            history, undo: history?.undoList.slice(), redo: history?.redoList.slice(),
            databaseEditor, databaseCancel: databaseEditor?._dataSnapshot,
            snapshotTakes: databaseEditor?._snapshotTakes,
        };
    }

    restoreMapPropertiesState(state) {
        if (this.currentProject !== state.project) return;
        const replace = (target, data) => {
            if (!target || !data) return;
            for (const key of Object.keys(target)) if (!(key in data)) delete target[key];
            Object.assign(target, data);
        };
        replace(state.editing, state.editingData);
        if (state.map !== state.editing) replace(state.map, state.mapData);
        this.currentEditingMap = state.editing;
        this.currentProject.maps = state.maps;
        if (this.databaseManager) {
            replace(this.databaseManager.data, state.database);
            this.databaseManager.savedState = state.databaseSaved;
            this.databaseManager.mutationGeneration = state.generation;
            this.databaseManager.data.mapInfos = state.maps;
        }
        if (this.tilemapManager) {
            this.tilemapManager.currentMap = state.map;
            this.tilemapManager.savedMapState = state.mapSaved;
            this.tilemapManager.savedSidecarState = state.sidecarSaved;
        }
        if (this.eventManager) this.eventManager.currentMap = state.map;
        this.savedMapInfosState = state.mapsSaved;
        this.savedProjectState = state.projectSaved;
        if (state.databaseEditor) {
            state.databaseEditor._dataSnapshot = state.databaseCancel;
            state.databaseEditor._snapshotTakes = state.snapshotTakes;
        }
        if (state.history) state.history._quiet++;
        try {
            for (const entry of state.tools) {
                entry.tool.undoStack = entry.undo;
                entry.tool.redoStack = entry.redo;
            }
            if (state.history) {
                state.history.undoList = state.undo;
                state.history.redoList = state.redo;
            }
        } finally { if (state.history) { state.history._quiet--; state.history._emit(); } }
        this.eventManager?._restoreEventSelection?.();
        this.renderMapsList();
    }

    mapPropertiesChange(state, tx) {
        if (this.isCreatingNewMap || typeof RRJsonChanges === 'undefined') return null;
        const fs = require('fs'), path = require('path');
        const files = tx.records.map(record => {
            if (record.previous === null) throw new Error('地图属性不能覆盖尚未存在的作者文件。');
            const before = tx.beforeValues?.has(record.file) ? tx.beforeValues.get(record.file)
                : JSON.parse(require('buffer').Buffer.from(record.previous, 'base64').toString('utf8'));
            const after = this._authorFiles().read(fs, path.join(tx.root, record.file));
            const changes = RRJsonChanges.diff(before, after).filter(change =>
                !(/^data\/System\.(json|lua)$/.test(record.file) && change.path[0] === 'versionId'));
            return { file: record.file, changes };
        }).filter(entry => entry.changes.length);
        if (!files.length) return null;
        const entry = { root: tx.root, mapId: state.map?.id, editingId: state.editing?.id, files,
            map: RRJsonChanges.diff(state.mapData, this.tilemapManager?.currentMap),
            editing: RRJsonChanges.diff(state.editingData, this.currentEditingMap),
            maps: RRJsonChanges.diff(state.maps, this.currentProject.maps),
            database: RRJsonChanges.diff(state.database, this.databaseManager?.data).filter(change =>
                !(change.path[0] === 'system' && change.path[1] === 'versionId')) };
        const cancel = state.databaseEditor?._dataSnapshot;
        if (state.databaseCancel && cancel) {
            try { entry.cancel = RRJsonChanges.diff(JSON.parse(state.databaseCancel), JSON.parse(cancel)); }
            catch (_) { /* A host without a Database draft has no cancel state. */ }
        }
        return entry;
    }

    undoMapProperties() { return this.stepMapProperties(true); }
    redoMapProperties() { return this.stepMapProperties(false); }

    stepMapProperties(reverse) {
        if (this._ironmoonSave) return false;
        const from = reverse ? this.mapPropertiesUndo : this.mapPropertiesRedo;
        const to = reverse ? (this.mapPropertiesRedo ||= []) : (this.mapPropertiesUndo ||= []);
        const entry = from?.at(-1);
        if (!entry || this.currentProject?.path !== entry.root || this.tilemapManager?.currentMap?.id !== entry.mapId) return false;
        let tx;
        try {
            const fs = require('fs'), path = require('path');
            IronmoonProjectSafety.assertSources(entry.root);
            const files = entry.files.map(record => {
                const file = path.join(entry.root, record.file);
                return { ...record, path: file,
                    data: RRJsonChanges.apply(this._authorFiles().read(fs, file), record.changes, reverse) };
            });
            RRJsonChanges.apply(this.tilemapManager.currentMap, entry.map, reverse);
            RRJsonChanges.apply(this.currentProject.maps, entry.maps, reverse);
            RRJsonChanges.apply(this.databaseManager.data, entry.database, reverse);
            const databaseEditor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
            const cancel = entry.cancel && databaseEditor?._dataSnapshot
                ? RRJsonChanges.apply(JSON.parse(databaseEditor._dataSnapshot), entry.cancel, reverse) : null;
            tx = IronmoonProjectSafety.begin(entry.root);
            for (const file of files) this._writeFileAtomic(fs, file.path, JSON.stringify(file.data, null, 2), 'utf8');
            IronmoonProjectSafety.end(tx, true);
            tx = null;
            RRJsonChanges.commit(this.tilemapManager.currentMap, entry.map, reverse);
            RRJsonChanges.commit(this.currentProject.maps, entry.maps, reverse);
            RRJsonChanges.commit(this.databaseManager.data, entry.database, reverse);
            this.databaseManager.data.mapInfos = this.currentProject.maps;
            if (this.currentEditingMap?.id === entry.editingId && this.currentEditingMap !== this.tilemapManager.currentMap) {
                RRJsonChanges.commit(this.currentEditingMap, entry.editing, reverse);
            }
            if (cancel) databaseEditor._dataSnapshot = JSON.stringify(cancel);
            for (const file of files) {
                const logicalName = file.file.replace(/\.lua$/, '.json');
                if (logicalName === `data/Map${String(entry.mapId).padStart(3, '0')}.json`) {
                    const persisted = this.tilemapManager.getPersistedMapData?.(file.data) || file.data;
                    this.tilemapManager.savedMapState = JSON.stringify(persisted);
                }
                if (logicalName === 'data/MapInfos.json') this.savedMapInfosState = JSON.stringify(file.data);
                const key = this.databaseManager.dataFiles?.find(([, name]) => `data/${name}` === logicalName)?.[0];
                if (key) this.databaseManager.savedState[key] = JSON.stringify(file.data);
            }
            this.databaseManager.mutationGeneration = (this.databaseManager.mutationGeneration || 0) + 1;
            from.pop();
            to.push(entry);
            try { this.refreshMapPropertiesView(); }
            catch (error) { this._alertSaveProblem(`地图属性已恢复，但视图刷新失败：\n${error.message}`); }
            if (typeof IronmoonDefoldBridge !== 'undefined') IronmoonDefoldBridge.invalidateStatus?.(this);
            return true;
        } catch (error) {
            try { if (tx && IronmoonProjectSafety.active === tx) IronmoonProjectSafety.end(tx, false); }
            catch (rollbackError) { error = new Error(`${error.message}\n${rollbackError.message}`); }
            this._alertSaveProblem(`无法撤销／重做地图属性，当前内容保持不变：\n${error.message}`);
            return false;
        }
    }

    refreshMapPropertiesView() {
        const tilemap = this.tilemapManager;
        if (!tilemap?.currentMap) return;
        tilemap.cancelViewportWork?.();
        tilemap.renderMap?.({ preserveScroll: true });
        tilemap.drawGrid?.();
        tilemap.refreshPassage?.();
        tilemap.clampContainerToMap?.();
        tilemap.applyViewportCrop?.();
        tilemap.updateScrollbars?.();
        this.mapEditor?.setupMapInteraction?.();
        if (this.eventManager) {
            this.eventManager.currentMap = tilemap.currentMap;
            this.eventManager._restoreEventSelection?.();
            this.eventManager.renderEvents?.();
            this.eventManager.renderStartingPositions?.();
            if (this.eventManager.eventMode) this.eventManager.setupEventInteraction?.();
        }
        this.regionManager?.refresh?.();
        this.renderMapsList();
        if (typeof window !== 'undefined') window.reactor?.updateMapInfoBanner?.();
        if (tilemap.currentTileset?.id !== tilemap.currentMap.tilesetId) {
            this.refreshTilesetSurfaces(tilemap.currentMap.tilesetId).catch(error => this._alertSaveProblem(error.message));
        }
    }

    async saveMapProperties() {
        if (this._ironmoonSave) return false;
        if (this.eventManager?.eventEditor?.closeForMapChange
            && !await this.eventManager.eventEditor.closeForMapChange({ ask: true })) return false;
        if (typeof IronmoonProjectSafety === 'undefined' || !this.currentProject?.path) {
            return this._saveMapProperties();
        }
        const state = this.captureMapPropertiesState();
        this._mapPropertiesRefresh = null;
        const operation = (async () => {
            let tx;
            try {
                tx = IronmoonProjectSafety.begin(state.project.path, { captureValues: !this.isCreatingNewMap });
                const saved = await this._saveMapProperties();
                const change = saved ? this.mapPropertiesChange(state, tx) : null;
                IronmoonProjectSafety.end(tx, saved);
                tx = null;
                if (!saved) { this.restoreMapPropertiesState(state); return false; }
                if (change) {
                    (this.mapPropertiesUndo ||= []).push(change);
                    this.mapPropertiesRedo = [];
                }
                if (typeof IronmoonDefoldBridge !== 'undefined') IronmoonDefoldBridge.invalidateStatus?.(this);
            } catch (error) {
                try { if (tx && IronmoonProjectSafety.active === tx) IronmoonProjectSafety.end(tx, false); }
                catch (rollbackError) { error = new Error(`${error.message}\n${rollbackError.message}`); }
                this.restoreMapPropertiesState(state);
                await this._alertSaveProblem(`地图修改未保存，编辑内容已保留：\n${error.message}`);
                return false;
            }
            // Rendering is outside the disk transaction; a viewport failure cannot undo a completed save.
            try { await this._mapPropertiesRefresh?.(); }
            catch (error) { await this._alertSaveProblem(`地图已保存，但视图刷新失败：\n${error.message}`); }
            return true;
        })();
        this._ironmoonSave = operation;
        try { return await operation; }
        finally { if (this._ironmoonSave === operation) this._ironmoonSave = null; this._mapPropertiesRefresh = null; }
    }

    async _saveMapProperties() {
        const widthInput = document.getElementById('map-width-input');
        const heightInput = document.getElementById('map-height-input');
        const width = Number(widthInput.value);
        const height = Number(heightInput.value);
        const sizeError = this.mapDimensionError(width, height);
        if (sizeError) {
            // The field takes the focus once the notice has been read.
            await RRDialog.alert(sizeError, { title: this._t('mapProps.title'), kind: 'warning' });
            (width < 1 || width > (globalThis.IronmoonAuthoring?.capabilities(this).map_width || 128) || !Number.isInteger(width)
                ? widthInput : heightInput).focus();
            return false;
        }

        let encounterList;
        try { encounterList = this.getEncounterListFromForm(); }
        catch (error) {
            await RRDialog.alert(error.message, { title: this._t('mapProps.title'), kind: 'warning' });
            return false;
        }

        const noteText = document.getElementById('map-note-textarea').value || '';
        const audio = this._mapAudio || {};

        // Collect data from form. Every field the map already has is carried
        // through first, so a field this form does not know (a plugin's, a
        // newer Reactor's) survives OK; the form's own fields overwrite.
        const carried = {};
        for (const [key, value] of Object.entries(this.currentEditingMap || {})) {
            if (!key.startsWith('_')) carried[key] = value;
        }
        const mapData = {
            ...carried,
            id: this.currentEditingMap.id,
            name: document.getElementById('map-name-input').value || 'Unnamed Map',
            displayName: document.getElementById('map-display-name-input').value || '',
            tilesetId: parseInt(document.getElementById('map-tileset-select').value) || 1,
            width,
            height,

            encounterStep: parseInt(document.getElementById('map-encounter-steps-input').value) || 30,

            autoplayBgm: document.getElementById('map-autoplay-bgm-checkbox').checked,
            bgm: this.mapAudioChoice(audio.bgm, 100),

            autoplayBgs: document.getElementById('map-autoplay-bgs-checkbox').checked,
            bgs: this.mapAudioChoice(audio.bgs, 80),

            parallaxName: document.getElementById('map-parallax-image-select').value || '',

            note: noteText,

            encounterList,

            // Preserve existing data
            data: this.currentEditingMap.data || [],
            events: this.currentEditingMap.events || []
        };
        // Initialize data array if creating new map
        if (this.isCreatingNewMap && (!mapData.data || mapData.data.length === 0)) {
            const size = mapData.width * mapData.height * 6; // 6 layers
            mapData.data = new Array(size).fill(0);
        } else if (!this.isCreatingNewMap) {
            // Check if dimensions changed for existing map
            const oldWidth = this.currentEditingMap.width;
            const oldHeight = this.currentEditingMap.height;
            const newWidth = mapData.width;
            const newHeight = mapData.height;

            if (oldWidth !== newWidth || oldHeight !== newHeight) {
                if (!await this.applyMapResize(mapData, this.currentEditingMap, newWidth, newHeight)) {
                    return false;
                }
            }
        }

        if (this.isCreatingNewMap) {
            // Add to MapInfos (currentProject.maps is the MapInfos.json data)
            if (!this.currentProject.maps) {
                this.currentProject.maps = [];
            }
            // Insertion renumbers sibling order values, so a failed write has to
            // restore the whole list rather than just drop the new entry —
            // otherwise the map tree keeps a map that was never written to disk.
            const mapInfosBeforeInsert = JSON.stringify(this.currentProject.maps || []);
            const placement = this.getMapInsertPlacement(this.newMapPlacementAnchorId);
            this.currentProject.maps[mapData.id] = {
                id: mapData.id,
                expanded: true,
                name: mapData.name,
                order: placement.order,
                parentId: placement.parentId,
                scrollX: 0,
                scrollY: 0
            };
            this.recalculateMapOrder(placement.parentId);

            // Save map file
            if (typeof nw !== 'undefined') {
                if (!this.writeMapDataFile(mapData)) {
                    this.currentProject.maps = JSON.parse(mapInfosBeforeInsert);
                    await RRDialog.alert(this._tt('The new map file could not be saved.'), { title: this._t('mapProps.title'), kind: 'error' });
                    return false;
                }
                if (!this.projectManager.saveMapInfos(this.currentProject.path, this.currentProject.maps)) {
                    this.currentProject.maps = JSON.parse(mapInfosBeforeInsert);
                    await RRDialog.alert(this._tt('The map list could not be saved.'), { title: this._t('mapProps.title'), kind: 'error' });
                    return false;
                }
                this.savedMapInfosState = JSON.stringify(this.currentProject.maps || []);
            }

            // Refresh maps list
            this.renderMapsList();
        } else {
            // Update existing map

            // If this is the currently loaded map, check dimensions BEFORE any updates
            let dimensionsChanged = false;
            let tilesetChanged = false;
            const parallaxKeys = ['parallaxName', 'parallaxShow', 'parallaxLoopX', 'parallaxLoopY', 'parallaxSx', 'parallaxSy'];
            const parallaxChanged = parallaxKeys.some(key => (this.currentEditingMap ? this.currentEditingMap[key] : undefined) !== mapData[key]);
            if (this.tilemapManager && this.tilemapManager.currentMap && this.tilemapManager.currentMap.id === mapData.id) {
                dimensionsChanged =
                    this.tilemapManager.currentMap.width !== mapData.width ||
                    this.tilemapManager.currentMap.height !== mapData.height;
                tilesetChanged = this.tilemapManager.currentMap.tilesetId !== mapData.tilesetId;
            }

            // Now update the editing map (which may be the same object as currentMap).
            // mapData starts as a copy of every field it had, so one missing now was
            // removed by the form (a sequence switched off, battle music cleared);
            // it has to leave the live map too, or reopening the dialog shows it
            // again and the next OK or map save writes it back.
            for (const key of Object.keys(this.currentEditingMap)) {
                if (!key.startsWith('_') && !(key in mapData)) delete this.currentEditingMap[key];
            }
            Object.assign(this.currentEditingMap, mapData);

            // Update MapInfos if name changed
            if (this.currentProject.maps && this.currentProject.maps[mapData.id]) {
                this.currentProject.maps[mapData.id].name = mapData.name;
            }

            if (!this.writeMapDataFile(mapData)) {
                await RRDialog.alert(this._tt('The map could not be saved.'), { title: this._t('mapProps.title'), kind: 'error' });
                return false;
            }
            if (this.projectManager && this.projectManager.saveMapInfos) {
                if (!this.projectManager.saveMapInfos(this.currentProject.path, this.currentProject.maps)) {
                    await RRDialog.alert(this._tt('The map list could not be saved.'), { title: this._t('mapProps.title'), kind: 'error' });
                    return false;
                }
            }
            this.savedMapInfosState = JSON.stringify(this.currentProject.maps || []);

            if (this.tilemapManager?.currentMap?.id === mapData.id) {
                this.tilemapManager.captureSavedMapState();
            }

            // Refresh maps list to show updated name (this will also re-highlight the current map)
            this.renderMapsList();

            // If this is the currently loaded map and dimensions changed, re-render
            if (this.tilemapManager && this.tilemapManager.currentMap && this.tilemapManager.currentMap.id === mapData.id) {

                this._mapPropertiesRefresh = async () => {
                    this.refreshMapPropertiesView();
                    if (tilesetChanged) await this.refreshTilesetSurfaces(mapData.tilesetId);
                };
            }
        }
        return true;
    }

    mapDimensionError(width, height) {
        const capabilities = globalThis.IronmoonAuthoring?.capabilities(this);
        const maxWidth = capabilities?.map_width || 128, maxHeight = capabilities?.map_height || 128;
        const valid = Number.isInteger(width) && Number.isInteger(height) &&
            width >= 1 && width <= maxWidth && height >= 1 && height <= maxHeight;
        return valid ? '' : this._tt(
            `Map dimensions must be whole numbers from 1 to ${maxWidth} by 1 to ${maxHeight}.`);
    }

    getEncounterListFromForm() {
        const encounters = [];
        const rows = document.querySelectorAll('#map-encounters-list > div');

        rows.forEach((row, index) => {
            const troopSelect = row.querySelector('select');
            const weightInput = row.querySelector('input[type="number"]');
            const rangeContainer = row.children[2]; // Third child is the range container

            const troopId = parseInt(troopSelect.value);
            if (troopId > 0) {
                // An empty set is the whole map; the game reads any listed ID as a region to require.
                let regionSet = [];

                // Check if regions radio is selected
                if (rangeContainer._regionsRadio && rangeContainer._regionsRadio.checked) {
                    const regionsValue = rangeContainer._regionsInput.value.trim();
                    const regions = regionsValue.split(/[,，]/).map(value => value.trim());
                    if (regions.some(value => !/^\d+$/.test(value) || Number(value) > 255)) {
                        throw new Error(`第 ${index + 1} 项遇敌：指定区域须填写 0–255 的整数，用逗号分隔；不能留空。`);
                    }
                    regionSet = [...new Set(regions.map(Number))];
                }

                encounters.push({
                    troopId: troopId,
                    weight: parseInt(weightInput.value) || 10,
                    regionSet: regionSet
                });
            }
        });

        return encounters;
    }

    // Where existing content sits inside the resized map. Top-left keeps the
    // old origin fixed, which is what RPG Maker always did and what every
    // stored coordinate on this map already assumes.
    static get MAP_RESIZE_ANCHORS() {
        return {
            'top-left': [0, 0], 'top': [0.5, 0], 'top-right': [1, 0],
            'left': [0, 0.5], 'center': [0.5, 0.5], 'right': [1, 0.5],
            'bottom-left': [0, 1], 'bottom': [0.5, 1], 'bottom-right': [1, 1]
        };
    }

    computeResizeOffset(oldWidth, oldHeight, newWidth, newHeight, anchor = 'top-left') {
        const factors = ProjectController.MAP_RESIZE_ANCHORS[anchor]
            || ProjectController.MAP_RESIZE_ANCHORS['top-left'];
        return {
            offsetX: Math.round((newWidth - oldWidth) * factors[0]),
            offsetY: Math.round((newHeight - oldHeight) * factors[1])
        };
    }

    resizeMapData(oldData, oldWidth, oldHeight, newWidth, newHeight, offsetX = 0, offsetY = 0) {
        const numLayers = 6; // RPG Maker uses 6 layers
        const newSize = newWidth * newHeight * numLayers;
        const newData = new Array(newSize).fill(0);

        // Walk the destination so any anchor works with one expression: each
        // new cell pulls from the old cell the offset shifted it away from.
        for (let layer = 0; layer < numLayers; layer++) {
            const oldLayerOffset = layer * (oldWidth * oldHeight);
            const newLayerOffset = layer * (newWidth * newHeight);

            for (let y = 0; y < newHeight; y++) {
                const sourceY = y - offsetY;
                if (sourceY < 0 || sourceY >= oldHeight) continue;
                for (let x = 0; x < newWidth; x++) {
                    const sourceX = x - offsetX;
                    if (sourceX < 0 || sourceX >= oldWidth) continue;
                    const oldIndex = oldLayerOffset + (sourceY * oldWidth + sourceX);
                    const newIndex = newLayerOffset + (y * newWidth + x);
                    newData[newIndex] = oldData[oldIndex] || 0;
                }
            }
        }

        return newData;
    }

    // Events keep their IDs and move with the tiles they sit on. Anything the
    // new bounds no longer contain is dropped — leaving it behind produces an
    // event at coordinates the map does not have, invisible in the editor.
    resizeMapEvents(events, newWidth, newHeight, offsetX = 0, offsetY = 0) {
        const resized = [];
        const lost = [];
        if (!Array.isArray(events)) return { events, lost };

        for (let index = 0; index < events.length; index++) {
            const event = events[index];
            if (!event) {
                resized[index] = events[index] === undefined ? undefined : null;
                continue;
            }
            const x = (Number(event.x) || 0) + offsetX;
            const y = (Number(event.y) || 0) + offsetY;
            if (x < 0 || x >= newWidth || y < 0 || y >= newHeight) {
                lost.push({ id: event.id ?? index, name: event.name || '', x: event.x, y: event.y });
                resized[index] = null;
                continue;
            }
            resized[index] = { ...event, x, y };
        }
        return { events: resized, lost };
    }

    // Use the game's control-flow facts for coordinate edits as for validation.
    async shiftEventLocationCommands(events, offsetX, offsetY, mapId = this.currentEditingMap?.id || 0, unresolved = []) {
        let shifted = 0;
        if ((!offsetX && !offsetY) || !Array.isArray(events)) return shifted;
        const references = await IronmoonDefoldBridge.sceneReferences(this,[{id:mapId,events}],null,{locations:true,drafts:false});
        for (const ref of references) {
            if (ref.source.map !== mapId) {
                if (ref.source.common && (ref.maps.includes(mapId) || ref.maps.includes('?'))) unresolved.push(ref.label);
                continue;
            }
            if (!ref.maps.includes(mapId) && !ref.maps.includes('?')) continue;
            if (ref.maps.some(id=>id !== mapId)) { unresolved.push(ref.label); continue; }
            const event = events.find(event=>event?.id === ref.source.event);
            const p = event.pages[ref.source.page-1].list[ref.index-1].parameters;
            const keys = ref.path.length === 3 ? ref.path.slice(1) : ref.path.map(index=>index-1);
            const holder = ref.path.length === 3 ? p[ref.path[0]-1] : p;
            for (const [index,key] of keys.entries()) {
                const value = Number(holder[key]);
                if (!Number.isFinite(value)) continue;
                const next = value + (index === 0 ? offsetX : offsetY);
                holder[key] = typeof holder[key] === 'string' ? String(next) : next;
            }
            shifted++;
        }
        return shifted;
    }

    countTilesOutsideResize(oldData, oldWidth, oldHeight, newWidth, newHeight, offsetX = 0, offsetY = 0) {
        if (!Array.isArray(oldData)) return 0;
        // The common case is growing the map, where the old rectangle lands
        // wholly inside the new one. Skip scanning every plane for it — this
        // runs on each keystroke in the size fields.
        if (offsetX >= 0 && offsetY >= 0
            && offsetX + oldWidth <= newWidth && offsetY + oldHeight <= newHeight) {
            return 0;
        }
        let lost = 0;
        for (let layer = 0; layer < 6; layer++) {
            const layerOffset = layer * (oldWidth * oldHeight);
            for (let y = 0; y < oldHeight; y++) {
                const destY = y + offsetY;
                for (let x = 0; x < oldWidth; x++) {
                    const destX = x + offsetX;
                    if (destX >= 0 && destX < newWidth && destY >= 0 && destY < newHeight) continue;
                    if (oldData[layerOffset + (y * oldWidth + x)]) lost++;
                }
            }
        }
        return lost;
    }

    // Transfer Player and Set Vehicle Location store a literal destination on
    // another map. Only direct designation carries coordinates we can adjust;
    // variable designation resolves at runtime and is left alone.
    collectMapReferencesInList(list, targetMapId, into = []) {
        for (const command of Array.isArray(list) ? list : []) {
            const params = command && command.parameters;
            if (!Array.isArray(params)) continue;
            if (command.code === 201 && params[0] === 0 && params[1] === targetMapId) {
                into.push({ parameters: params, xIndex: 2, yIndex: 3, label: 'Transfer Player' });
            } else if (command.code === 202 && params[1] === 0 && params[2] === targetMapId) {
                into.push({ parameters: params, xIndex: 3, yIndex: 4, label: 'Set Vehicle Location' });
            }
        }
        return into;
    }

    collectMapReferencesInEvents(events, targetMapId, into = []) {
        for (const event of Array.isArray(events) ? events : []) {
            for (const page of (event && event.pages) || []) {
                this.collectMapReferencesInList(page && page.list, targetMapId, into);
            }
        }
        return into;
    }

    applyMapReferenceOffsets(references, offsetX, offsetY) {
        for (const reference of references || []) {
            reference.parameters[reference.xIndex] = (Number(reference.parameters[reference.xIndex]) || 0) + offsetX;
            reference.parameters[reference.yIndex] = (Number(reference.parameters[reference.yIndex]) || 0) + offsetY;
        }
        return (references || []).length;
    }

    /** A vehicle record's starts, its own and each copy's: `[{ mapId, source }]`, `source` the object that holds `startMapId`, `startX`, `startY`. */
    static vehicleStarts(record) {
        if (typeof RRVehicles !== 'undefined' && RRVehicles.startsOf) return RRVehicles.startsOf(record);
        return [record].concat(Array.isArray(record.copies) ? record.copies : []).filter(Boolean).map(source => ({ mapId: Number(source.startMapId) || 0, source }));
    }

    // Starting positions live in the database, outside authored map events.
    collectSystemStartReferences(system, targetMapId, into = [], vehicles = this.databaseManager?.data?.vehicles || []) {
        if (!system) return into;
        if (system.startMapId === targetMapId) {
            into.push({ parameters: system, xIndex: 'startX', yIndex: 'startY', label: 'Player start' });
        }
        for (const vehicle of ['boat', 'ship', 'airship']) {
            const data = system[vehicle];
            if (data && data.startMapId === targetMapId) {
                into.push({ parameters: data, xIndex: 'startX', yIndex: 'startY', label: `${vehicle} start` });
            }
        }
        for (const vehicle of vehicles) {
            // Each copy of a vehicle has a start of its own.
            for (const start of vehicle ? ProjectController.vehicleStarts(vehicle) : []) {
                if (start.mapId === targetMapId) into.push({parameters:start.source,xIndex:'startX',yIndex:'startY',label:`${vehicle.name || 'Vehicle'} start`});
            }
        }
        return into;
    }

    // Reads every other map off disk, so it only runs when an anchor actually
    // shifts content. Unreadable maps are reported rather than skipped
    // silently — a map we cannot scan is a map we cannot promise is correct.
    scanProjectForMapReferences(targetMapId) {
        const report = { references: [], sources: [], unreadable: [] };
        // The open map is also held in memory, and its next save writes that copy over the file: its
        // transfers are shifted there too (kept apart from `references`, which count what is named to the author).
        const open = this.tilemapManager?.currentMap;
        report.openMapReferences = open && open.id && open.id !== targetMapId
            ? this.collectMapReferencesInEvents(open.events, targetMapId) : [];
        if (typeof nw === 'undefined' || !this.currentProject?.path) return report;
        const fs = require('fs');
        const path = require('path');

        for (const info of this.currentProject.maps || []) {
            if (!info || !info.id || info.id === targetMapId) continue;
            const mapPath = this._authorPath(path.join(this.currentProject.path, 'data', `Map${String(info.id).padStart(3, '0')}.json`));
            if (!fs.existsSync(mapPath)) continue;
            let mapData = null;
            try {
                mapData = this._authorFiles().read(fs, mapPath);
            } catch (error) {
                report.unreadable.push(`${info.name || `Map ${info.id}`} (${error.message})`);
                continue;
            }
            const found = this.collectMapReferencesInEvents(mapData.events, targetMapId);
            if (found.length) {
                report.references.push(...found);
                report.sources.push({ kind: 'map', id: info.id, name: info.name || `Map ${info.id}`, count: found.length, path: mapPath, data: mapData });
            }
        }

        const commonEvents = this.databaseManager?.data?.commonEvents || [];
        let commonCount = 0;
        for (const commonEvent of commonEvents) {
            if (!commonEvent) continue;
            const found = this.collectMapReferencesInList(commonEvent.list, targetMapId);
            if (found.length) {
                report.references.push(...found);
                commonCount += found.length;
            }
        }
        // Saved commands can differ from an open Database draft. They still
        // need to be offered for relocation when the draft has removed them.
        if (!commonCount) {
            const file = this._authorPath(path.join(this.currentProject.path, 'data/CommonEvents.json'));
            if (fs.existsSync(file)) {
                try {
                    for (const event of this._authorFiles().read(fs, file) || []) {
                        const found = this.collectMapReferencesInList(event?.list, targetMapId);
                        report.references.push(...found);
                        commonCount += found.length;
                    }
                } catch (error) { report.unreadable.push(`${path.basename(file)} (${error.message})`); }
            }
        }
        if (commonCount) report.sources.push({ kind: 'commonEvents', count: commonCount });

        return report;
    }

    persistScannedMapReferences(report) {
        if (typeof nw === 'undefined') return true;
        const fs = require('fs');
        let ok = true;
        for (const source of report.sources || []) {
            if (source.kind !== 'map') continue;
            try {
                const json = typeof RRMapJson !== 'undefined'
                    ? RRMapJson.stringify(source.data)
                    : JSON.stringify(source.data, null, 2);
                this._writeFileAtomic(fs, source.path, json);
            } catch (error) {
                console.error('Could not update map references in', source.path, error);
                ok = false;
            }
        }
        return ok;
    }

    saveResizedDatabaseCoordinates(mapId, offsetX, offsetY, includeCommon) {
        if (typeof nw === 'undefined' || !this.currentProject?.path) return;
        const fs = require('fs'), path = require('path'), database = this.databaseManager;
        const shiftSystem = data => this.applyMapReferenceOffsets(
            this.collectSystemStartReferences(data, mapId, [], []), offsetX, offsetY);
        const shiftCommon = data => {
            let count = 0;
            for (const event of data || []) count += this.applyMapReferenceOffsets(
                this.collectMapReferencesInList(event?.list, mapId), offsetX, offsetY);
            return count;
        };
        for (const [key, name, shift] of [
            ['system', 'System.json', shiftSystem],
            ...(includeCommon ? [['commonEvents', 'CommonEvents.json', shiftCommon]] : [])
        ]) {
            const file = this._authorPath(path.join(this.currentProject.path, 'data', name));
            if (!fs.existsSync(file)) continue;
            const saved = this._authorFiles().read(fs, file);
            if (shift(saved)) this._writeFileAtomic(fs, file, JSON.stringify(saved, null, 2), 'utf8');
            if (database.savedState) database.savedState[key] = JSON.stringify(saved);
        }
        // Cancel must keep the relocated coordinates but still discard the
        // unrelated draft text/fields that were never written by this action.
        const editor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        if (editor?._dataSnapshot) {
            let baseline;
            try { baseline = JSON.parse(editor._dataSnapshot); } catch (_) { return; }
            shiftSystem(baseline.system);
            if (includeCommon) shiftCommon(baseline.commonEvents);
            editor._dataSnapshot = JSON.stringify(baseline);
        }
    }

    getSelectedMapResizeAnchor() {
        const selected = document.getElementById('map-resize-anchor')?.querySelector('.map-anchor-cell.selected');
        const anchor = selected?.dataset?.anchor;
        return ProjectController.MAP_RESIZE_ANCHORS[anchor] ? anchor : 'top-left';
    }

    setupMapResizeAnchorControls() {
        const row = document.getElementById('map-resize-anchor-row');
        const grid = document.getElementById('map-resize-anchor');
        if (!row || !grid) return;

        // There is nothing to anchor until the map has content. Hiding the
        // block lets the size fields take the full row, as they did before.
        row.style.display = this.isCreatingNewMap ? 'none' : 'block';
        if (this.isCreatingNewMap) {
            this.updateMapResizeAnchorHint();
            return;
        }
        // The column is only wide enough for a short label, so the full
        // explanation lives on the control itself.
        grid.title = this._t('mapProps.resizeAnchor');

        const cells = Array.from(grid.querySelectorAll('.map-anchor-cell'));
        for (const cell of cells) {
            // Every open starts from the classic behavior rather than
            // inheriting whatever the last resize used.
            cell.classList.toggle('selected', cell.dataset.anchor === 'top-left');
            if (cell.dataset.anchorBound) continue;
            cell.addEventListener('click', () => {
                for (const other of cells) other.classList.toggle('selected', other === cell);
                this.updateMapResizeAnchorHint();
            });
            cell.dataset.anchorBound = 'true';
        }

        for (const id of ['map-width-input', 'map-height-input']) {
            const input = document.getElementById(id);
            if (!input || input.dataset.anchorBound) continue;
            // Listeners read this.currentEditingMap rather than a captured map
            // so they stay correct across every later modal open.
            input.addEventListener('input', () => this.updateMapResizeAnchorHint());
            input.dataset.anchorBound = 'true';
        }

        this.updateMapResizeAnchorHint();
    }

    updateMapResizeAnchorHint() {
        const hint = document.getElementById('map-resize-anchor-hint');
        const map = this.currentEditingMap;
        if (!hint) return;
        // Collapse the row entirely when there is nothing to say, rather than
        // leaving an empty gap above Scroll Type.
        const clear = () => {
            hint.textContent = '';
            hint.style.display = 'none';
        };
        if (!map || this.isCreatingNewMap) return clear();

        const newWidth = parseInt(document.getElementById('map-width-input')?.value, 10) || 0;
        const newHeight = parseInt(document.getElementById('map-height-input')?.value, 10) || 0;
        if (newWidth <= 0 || newHeight <= 0 || (newWidth === map.width && newHeight === map.height)) {
            return clear();
        }

        const analysis = this.analyzeMapResize(map, newWidth, newHeight, this.getSelectedMapResizeAnchor());
        const parts = [];
        if (analysis.shifts) {
            parts.push(this._t('mapResize.contentMoves', {
                x: this._signed(analysis.offsetX), y: this._signed(analysis.offsetY)
            }));
        }
        if (analysis.tilesLost > 0) parts.push(this._t('mapResize.tilesRemoved', { count: analysis.tilesLost }));
        if (analysis.eventsLost.length > 0) {
            parts.push(this._t('mapResize.eventsDeleted', { count: analysis.eventsLost.length }));
        }
        hint.textContent = parts.length ? parts.join(' · ') : this._t('mapResize.nothingLost');
        hint.style.display = 'block';
    }

    _signed(value) {
        return `${value >= 0 ? '+' : ''}${value}`;
    }

    describeMapResizeLoss(analysis, oldWidth, oldHeight, newWidth, newHeight) {
        const lines = [
            this._t('mapResize.cropWarning', {
                from: `${oldWidth}x${oldHeight}`, to: `${newWidth}x${newHeight}`
            }),
            ''
        ];
        if (analysis.tilesLost > 0) {
            lines.push(this._t('mapResize.tilesRemoved', { count: analysis.tilesLost }));
        }
        if (analysis.eventsLost.length > 0) {
            lines.push(this._t('mapResize.eventsDeleted', { count: analysis.eventsLost.length }));
            for (const event of analysis.eventsLost.slice(0, 10)) {
                lines.push(`  - #${event.id}${event.name ? ` ${event.name}` : ''} (${event.x}, ${event.y})`);
            }
            if (analysis.eventsLost.length > 10) {
                lines.push(`  - ${this._t('mapResize.andMore', { count: analysis.eventsLost.length - 10 })}`);
            }
        }
        lines.push('', this._tt('You can undo this change with Undo (Ctrl+Z).'));
        return lines.join('\n');
    }

    /** The open map's in-memory references when its saved file named none (so the scan of the disk found none of it). */
    _openMapOnlyReferences(report) {
        const open = report.openMapReferences || [];
        const openId = this.tilemapManager?.currentMap?.id;
        return open.length && !report.sources.some(source => source.kind === 'map' && source.id === openId) ? open : [];
    }

    describeMapReferenceUpdate(report, offsetX, offsetY) {
        const lines = [
            this._t('mapResize.contentMovesBy', { x: this._signed(offsetX), y: this._signed(offsetY) }),
            ''
        ];
        // The open map's unsaved transfers count only where its saved file names none (the same commands otherwise).
        const open = this._openMapOnlyReferences(report);
        if (report.references.length > 0 || open.length > 0) {
            lines.push(this._t('mapResize.inboundFound', { count: report.references.length + open.length }));
            for (const source of report.sources) {
                lines.push(source.kind === 'commonEvents'
                    ? `  - ${this._t('menu.commonEvents')}: ${source.count}`
                    : `  - ${source.name}: ${source.count}`);
            }
            if (open.length) {
                const map = this.tilemapManager?.currentMap;
                const info = (this.currentProject?.maps || []).find(entry => entry && entry.id === map?.id);
                lines.push(`  - ${info?.name || `Map ${map?.id}`}: ${open.length}`);
            }
            lines.push('', this._t('mapResize.inboundUpdate'));
        }
        if (report.unreadable.length > 0) {
            lines.push('', this._t('mapResize.unreadableMaps'));
            for (const name of report.unreadable.slice(0, 10)) lines.push(`  - ${name}`);
        }
        return lines.join('\n');
    }

    // Returns false when the user backs out, leaving the map untouched.
    async applyMapResize(mapData, sourceMap, newWidth, newHeight) {
        const oldWidth = Number(sourceMap.width) || 0;
        const oldHeight = Number(sourceMap.height) || 0;
        const anchor = this.getSelectedMapResizeAnchor();
        const analysis = this.analyzeMapResize(sourceMap, newWidth, newHeight, anchor);
        const { offsetX, offsetY } = analysis;

        if (analysis.eventsLost.length && typeof IronmoonDefoldBridge !== 'undefined') {
            const ids = analysis.eventsLost.map(event => event.id);
            try {
                const refs = await IronmoonDefoldBridge.deletionReferences(this, sourceMap, ids);
                if (refs.length) {
                    await RRDialog.alert(`缩图会删除仍被引用的事件，请先移动事件或修改这些调用：\n${[...new Set(refs.map(ref => ref.label))].join('\n')}`,
                        { title: this._tt('Resize Map'), kind: 'warning' });
                    return false;
                }
            } catch (error) {
                await RRDialog.alert(`无法检查缩图后的事件引用：\n${error.message}`,
                    { title: this._tt('Resize Map'), kind: 'warning' });
                return false;
            }
        }

        if (analysis.tilesLost > 0 || analysis.eventsLost.length > 0) {
            if (!(await RRDialog.confirm(this.describeMapResizeLoss(analysis, oldWidth, oldHeight, newWidth, newHeight), {
                title: this._tt('Resize Map'), ok: this._tt('Resize Map'), danger: true
            }))) {
                return false;
            }
        }

        // Only an off-origin anchor moves content, so only then can coordinates
        // stored outside this map stop pointing where the author meant.
        let inbound = null;
        if (analysis.shifts) {
            const report = this.scanProjectForMapReferences(sourceMap.id);
            // Unsaved transfers in the open map are asked about too: nothing on disk names them, but its next save would.
            if (report.references.length > 0 || this._openMapOnlyReferences(report).length > 0) {
                // Either answer resizes the map: the buttons say what becomes of the commands.
                if (await RRDialog.confirm(this.describeMapReferenceUpdate(report, offsetX, offsetY), {
                    title: this._tt('Resize Map'), ok: this._tt('Update Commands'), cancel: this._tt('Leave Unchanged')
                })) {
                    inbound = report;
                }
            } else if (report.unreadable.length > 0) {
                // Nothing to update: the maps that could not be checked are named.
                await RRDialog.alert(this.describeMapReferenceUpdate(report, offsetX, offsetY), { title: this._tt('Resize Map'), kind: 'warning' });
            }
        }

        mapData.data = this.resizeMapData(sourceMap.data, oldWidth, oldHeight, newWidth, newHeight, offsetX, offsetY);
        const resized = this.resizeMapEvents(sourceMap.events, newWidth, newHeight, offsetX, offsetY);
        mapData.events = resized.events;
        // Legacy sidecars are preserved, not edited by this 2D authoring action.

        if (analysis.shifts) {
            const unresolved = [];
            await this.shiftEventLocationCommands(mapData.events, offsetX, offsetY, sourceMap.id, unresolved);
            if (unresolved.length) {
                await RRDialog.alert(`以下位置／镜头指令经过公共事件、动态或条件传送，无法确定执行地图，已保留原坐标，请检查：\n${unresolved.join('\n')}`,
                    { title: this._tt('Resize Map'), kind: 'warning' });
            }
            // A map can transfer into itself; those coordinates move too.
            this.applyMapReferenceOffsets(
                this.collectMapReferencesInEvents(mapData.events, sourceMap.id), offsetX, offsetY);

            const system = this.databaseManager?.data?.system;
            const systemStarts = this.collectSystemStartReferences(system, sourceMap.id);
            if (systemStarts.length > 0) {
                this.applyMapReferenceOffsets(systemStarts, offsetX, offsetY);
                this.databaseManager.mutationGeneration = (this.databaseManager.mutationGeneration || 0) + 1;
            }

            if (inbound) {
                const openTilemap = this.tilemapManager, openWasClean = !openTilemap?.isMapDirty?.();
                this.applyMapReferenceOffsets(inbound.references, offsetX, offsetY);
                if (inbound.openMapReferences?.length) {
                    // The open map's own copy, so its next save keeps the shift. A map with nothing else unsaved
                    // stays saved: its file was just given the same shift.
                    this.applyMapReferenceOffsets(inbound.openMapReferences, offsetX, offsetY);
                }
                const persisted = this.persistScannedMapReferences(inbound);
                // Marked saved only once its file has the same shift: a failed write leaves the map unsaved, so its
                // next save still carries the shift to disk.
                if (persisted && openWasClean && inbound.sources.some(source => source.kind === 'map' && source.id === openTilemap?.currentMap?.id)) {
                    openTilemap?.captureSavedMapState?.();
                }
                if (!persisted) {
                    throw new Error(this._t('mapResize.updateFailed'));
                }
                if (inbound.sources.some(source => source.kind === 'commonEvents')) {
                    this.databaseManager.mutationGeneration = (this.databaseManager.mutationGeneration || 0) + 1;
                }
            }

            this.saveResizedDatabaseCoordinates(sourceMap.id, offsetX, offsetY, !!inbound);
        }

        return true;
    }

    analyzeMapResize(map, newWidth, newHeight, anchor = 'top-left') {
        const oldWidth = Number(map?.width) || 0;
        const oldHeight = Number(map?.height) || 0;
        const { offsetX, offsetY } = this.computeResizeOffset(oldWidth, oldHeight, newWidth, newHeight, anchor);
        const tilesLost = this.countTilesOutsideResize(
            map?.data, oldWidth, oldHeight, newWidth, newHeight, offsetX, offsetY);
        const { lost: eventsLost } = this.resizeMapEvents(map?.events, newWidth, newHeight, offsetX, offsetY);
        return {
            offsetX,
            offsetY,
            shifts: offsetX !== 0 || offsetY !== 0,
            resized: oldWidth !== newWidth || oldHeight !== newHeight,
            tilesLost,
            eventsLost
        };
    }

    async copyMap(mapId) {
        if (!this.currentProject || typeof nw === 'undefined') return;

        try {
            const fs = require('fs');
            const path = require('path');
            let mapData = null;

            if (this.tilemapManager && this.tilemapManager.currentMap && this.tilemapManager.currentMap.id === mapId) {
                mapData = JSON.parse(JSON.stringify(this.tilemapManager.currentMap));
            } else {
                const mapPath = this._authorPath(path.join(this.currentProject.path, 'data', `Map${String(mapId).padStart(3, '0')}.json`));
                if (!fs.existsSync(mapPath)) {
                    await RRDialog.alert(this._tt('Map file not found.'), { title: this._t('mapCtx.copyMap'), kind: 'warning' });
                    return;
                }
                mapData = this._authorFiles().read(fs, mapPath);
                mapData.id = mapId;
                const sidecarPath = mapPath.replace(/\.(json|lua)$/, '.r3d.$1');
                if (fs.existsSync(sidecarPath)) {
                    const sidecar = this._authorFiles().read(fs, sidecarPath);
                    if (!sidecar || typeof sidecar !== 'object' || Array.isArray(sidecar)) throw new Error('Invalid map sidecar');
                    mapData.reactor3d = sidecar;
                }
            }

            const mapInfo = this.currentProject.maps?.[mapId] ? JSON.parse(JSON.stringify(this.currentProject.maps[mapId])) : null;
            if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this)) {
                IronmoonDefoldBridge.initializeMap(mapData, this.currentProject.path);
            }
            const payload = {
                sourceProjectName: this.currentProject.name,
                sourceProjectPath: this.currentProject.path,
                mapId,
                mapData,
                mapInfo,
                tileset: mapData.tilesetId ? JSON.parse(JSON.stringify(this.databaseManager.getTileset(mapData.tilesetId))) : null
            };

            if (typeof ReactorClipboard !== 'undefined') {
                await ReactorClipboard.write('map', payload);
            }
        } catch (error) {
            console.error('Error copying map:', error);
            await RRDialog.alert(this._tt('Failed to copy map. Check console for details.'), { title: this._t('mapCtx.copyMap'), kind: 'error' });
        }
    }

    /** Paste the copied map after `afterMapId` (the row whose menu was used), or after the open map. */
    async pasteMap(afterMapId = this.tilemapManager?.currentMap?.id ?? null) {
        if (!this.currentProject || typeof nw === 'undefined' || this._pastingMap) return;
        const targetProject = this.currentProject;
        const selectedMapId = afterMapId;
        const token = {};
        this._pastingMap = token;
        const written = [];
        let previousMaps = null;
        let fs, path;
        try {
            const clipboardData = typeof ReactorClipboard !== 'undefined' ? await ReactorClipboard.read('map') : null;
            if (this.currentProject !== targetProject) return;
            const payload = clipboardData?.payload || null;
            if (!payload?.mapData) {
                await RRDialog.alert(this._tt('No map in clipboard to paste.'), { title: this._t('mapCtx.pasteMap') });
                return;
            }
            const sizeError = this.mapDimensionError(payload.mapData.width, payload.mapData.height);
            if (sizeError) { await RRDialog.alert(sizeError, { title: this._t('mapCtx.pasteMap'), kind: 'warning' }); return; }
            const newMapData = JSON.parse(JSON.stringify(payload.mapData));
            newMapData.id = payload.mapId;
            if (typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.forController(this)) {
                if (!payload.sourceProjectPath || require('path').resolve(payload.sourceProjectPath).toLowerCase()
                    !== require('path').resolve(targetProject.path).toLowerCase()) {
                    throw new Error('地图含有图块、事件和工程引用，不能按原编号跨工程粘贴。请在目标工程建立地图并重新选择资源。');
                }
                await IronmoonDefoldBridge.copyMapEvents(newMapData, this.databaseManager?.data?.commonEvents || [], this);
            }
            if (!Array.isArray(newMapData.data) || newMapData.data.length !== newMapData.width * newMapData.height * 6) {
                throw new Error('Cannot paste malformed map tile data');
            }
            const sidecar = newMapData.reactor3d;
            if (sidecar != null && (typeof sidecar !== 'object' || Array.isArray(sidecar))) throw new Error('Invalid map sidecar');
            delete newMapData.id;
            delete newMapData.name;
            delete newMapData.reactor3d;
            if (payload.tileset) newMapData.tilesetId = await this.importCopiedTileset(payload.tileset);
            else if (!this.databaseManager.getTileset(newMapData.tilesetId)) newMapData.tilesetId = this.databaseManager.getTilesets()[0]?.id || 1;
            if (this.currentProject !== targetProject) return;

            fs = require('fs'); path = require('path');
            // Resolve the ID after asynchronous imports, which can yield to another map operation.
            const newMapId = this.getNextAvailableMapId();
            if (!newMapId) {
                await RRDialog.alert(`${this._tt('Map')} ${this._tt('Max:')} ${globalThis.RR_LIMITS?.MAP_COUNT || 2000}`, { title: this._t('mapCtx.pasteMap'), kind: 'warning' });
                return;
            }
            const sourceName = payload.mapInfo?.name || payload.mapData.displayName || `Map ${payload.mapId || ''}`.trim();
            const mapName = this.getUniqueMapName(`${sourceName} Copy`);
            for (const event of (newMapData.events || []).filter(Boolean)) for (const page of event.pages || []) {
                for (const row of page.list || []) if (row.code === 201 && row.parameters?.[0] === 0
                    && row.parameters[1] === payload.mapId) row.parameters[1] = newMapId;
            }
            if (newMapData.displayName === sourceName) newMapData.displayName = mapName;
            const stem = path.join(targetProject.path, 'data', `Map${String(newMapId).padStart(3, '0')}`);
            // Never overwrite an orphaned file: it may be recoverable user work.
            if (['.json', '.lua', '.r3d.json', '.r3d.lua'].some(suffix => fs.existsSync(stem + suffix))) {
                throw new Error('Map ID already exists on disk');
            }
            const mapPath = this._authorPath(stem + '.json'), sidecarPath = this._authorPath(stem + '.r3d.json');
            written.push(mapPath);
            this._writeFileAtomic(fs, mapPath, typeof RRMapJson !== 'undefined' ? RRMapJson.stringify(newMapData) : JSON.stringify(newMapData, null, 2));
            if (sidecar) {
                written.push(sidecarPath);
                this._writeFileAtomic(fs, sidecarPath, JSON.stringify(sidecar, null, 2));
            }

            previousMaps = JSON.parse(JSON.stringify(targetProject.maps || []));
            targetProject.maps ||= [];
            const placement = this.getMapInsertPlacement(selectedMapId);
            targetProject.maps[newMapId] = { id: newMapId, expanded: payload.mapInfo?.expanded ?? true,
                name: mapName, order: placement.order, parentId: placement.parentId, scrollX: 0, scrollY: 0 };
            this.recalculateMapOrder(placement.parentId);
            if (!this.projectManager?.saveMapInfos || this.projectManager.saveMapInfos(targetProject.path, targetProject.maps) !== true) {
                throw new Error('Could not save map metadata');
            }
            if (this.databaseManager?.data) this.databaseManager.data.mapInfos = targetProject.maps;
            // The map list is on disk as it stands, so it is not an unsaved change.
            if (this.currentProject === targetProject) this.savedMapInfosState = JSON.stringify(targetProject.maps || []);
            // The complete map is now committed; later UI errors must not remove it.
            written.length = 0;
            previousMaps = null;
            if (typeof IronmoonDefoldBridge !== 'undefined') IronmoonDefoldBridge.invalidateStatus?.(this);
            this.bumpVersionId();
            this.renderMapsList();
        } catch (error) {
            if (previousMaps) {
                targetProject.maps = previousMaps;
                if (this.currentProject === targetProject && this.databaseManager?.data) this.databaseManager.data.mapInfos = previousMaps;
            }
            for (const file of written) {
                try {
                    if (fs.existsSync(file)) {
                        IronmoonProjectSafety?.beforeMutation(file);
                        fs.unlinkSync(file);
                        IronmoonProjectSafety?.afterDelete(file);
                    }
                }
                catch (cleanupError) { console.error('Could not remove incomplete map copy:', cleanupError); }
            }
            console.error('Error pasting map:', error);
            if (this.currentProject === targetProject) await RRDialog.alert(error.message, { title: this._t('mapCtx.pasteMap'), kind: 'error' });
        } finally {
            if (this._pastingMap === token) this._pastingMap = null;
        }
    }

    getMapInsertPlacement(selectedMapId) {
        const maps = this.currentProject?.maps || [];
        const selectedMap = selectedMapId ? maps[selectedMapId] : null;
        const parentId = selectedMap?.parentId ?? 0;
        this.recalculateMapOrder(parentId);

        if (selectedMap) {
            return { parentId, order: selectedMap.order + 0.5 };
        }

        const siblingCount = maps.reduce((count, map) => {
            return count + (map && (map.parentId ?? 0) === parentId ? 1 : 0);
        }, 0);
        return { parentId, order: siblingCount };
    }

    async importCopiedTileset(sourceTileset) {
        if (!sourceTileset) return 1;
        const project = this.currentProject;
        const database = this.databaseManager.data;
        const targetTilesets = database.tilesets || [];
        // Names are labels, not identity: two projects can use different art/flags under the same name.
        const comparable = tileset => JSON.stringify(Object.keys(tileset).filter(key => key !== 'id').sort().map(key => [key, tileset[key]]));
        const sourceKey = comparable(sourceTileset);
        const matching = targetTilesets.find(tileset => tileset && comparable(tileset) === sourceKey);
        if (matching) return matching.id;
        let targetId = sourceTileset.id;
        if (!targetId || targetTilesets[targetId]) {
            targetId = Math.max(1, targetTilesets.length);
            while (targetTilesets[targetId]) targetId++;
        }
        const next = targetTilesets.slice();
        next[targetId] = { ...JSON.parse(JSON.stringify(sourceTileset)), id: targetId };
        if (project?.path && await this.databaseManager.saveJSON(project.path, 'Tilesets.json', next) !== true) {
            throw new Error('Could not save imported tileset');
        }
        if (this.currentProject !== project || this.databaseManager.data !== database) throw new Error('Project changed during tileset import');
        database.tilesets = next;
        return targetId;
    }

    getNextAvailableMapId() {
        const maps = this.currentProject?.maps || [];
        const maximumCount = globalThis.RR_LIMITS?.MAP_COUNT || 2000;
        const maximumId = globalThis.RR_LIMITS?.MAP_ID || 9999;
        if (maps.reduce((count, map) => count + (map ? 1 : 0), 0) >= maximumCount) return 0;
        let fs, path;
        if (this.currentProject?.path && typeof nw !== 'undefined') {
            fs = require('fs'); path = require('path');
        }
        for (let i = 1; i <= maximumId; i++) {
            if (maps[i] || this.currentProject?.retiredMapIds?.includes(i)) continue;
            const stem = fs && path.join(this.currentProject.path, 'data', `Map${String(i).padStart(3, '0')}`);
            if (stem && ['.json', '.lua', '.r3d.json', '.r3d.lua'].some(suffix => fs.existsSync(stem + suffix))) continue;
            return i;
        }
        return 0;
    }

    getUniqueMapName(baseName) {
        const maps = this.currentProject?.maps || [];
        const names = new Set(maps.filter(Boolean).map(map => map.name));
        if (!names.has(baseName)) return baseName;

        let index = 2;
        while (names.has(`${baseName} ${index}`)) {
            index++;
        }
        return `${baseName} ${index}`;
    }

    mapDeletionReferences(ids) {
        const fs = require('fs'), path = require('path'), hits = new Set();
        const scanList = (list, where) => {
            for (const id of ids) if (this.collectMapReferencesInList(list, id).length) hits.add(`${where} → Map ${id}`);
        };
        const scan = (map, where) => {
            for (const event of map?.events || []) for (const page of event?.pages || []) {
                scanList(page.list, `${where} / ${event.name || event.id}`);
            }
        };
        for (const info of this.currentProject.maps || []) {
            if (!info || ids.includes(info.id)) continue;
            scan(this._authorFiles().read(fs, path.join(this.currentProject.path, 'data',
                `Map${String(info.id).padStart(3,'0')}.json`)), info.name || `Map ${info.id}`);
        }
        const open = this.tilemapManager?.currentMap;
        if (open && !ids.includes(open.id)) scan(open, '当前地图草稿');
        const editor = this.eventManager?.eventEditor;
        if (editor?.isOpen?.() && !ids.includes(open?.id)) scan({ events: [editor.currentEvent] }, '事件草稿');
        const commonPath = this._authorPath(path.join(this.currentProject.path, 'data/CommonEvents.json'));
        const common = [...(this.databaseManager.data.commonEvents || []),
            ...(fs.existsSync(commonPath) ? this._authorFiles().read(fs, commonPath) : [])];
        for (const event of common) if (event) scanList(event.list, `公共事件 ${event.name || event.id}`);
        return [...hits];
    }

    async deleteMap(mapId) {
        if (!this.currentProject || typeof nw === 'undefined' || this._ironmoonSave) return;

        const targetProject = this.currentProject;
        const map = targetProject.maps?.[mapId];
        if (!map) return;

        const mapIdsToDelete = this.getMapAndDescendantIds(mapId);
        const remainingMaps = (this.currentProject.maps || [])
            .filter(mapInfo => mapInfo && !mapIdsToDelete.includes(mapInfo.id));

        if (remainingMaps.length === 0) {
            await RRDialog.alert(this._tt('Cannot delete the last map in the project.'), { title: this._t('mapCtx.deleteMap'), kind: 'warning' });
            return;
        }
        try {
            const references = this.mapDeletionReferences(mapIdsToDelete);
            if (references.length) {
                await RRDialog.alert(`这些地图仍被引用，请先修改以下入口：\n${references.join('\n')}`,
                    { title: this._t('mapCtx.deleteMap'), kind: 'warning' });
                return;
            }
        } catch (error) {
            await RRDialog.alert(`无法完成引用检查，地图未删除：\n${error.message}`, { kind: 'error' });
            return;
        }

        const childCount = mapIdsToDelete.length - 1;
        const fill = (text, values) => text.replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(values, key) ? String(values[key]) : token);
        const mapName = map.name || this._tt('Unnamed Map');
        const extension = this._authorFiles().isLuaProject(targetProject.path) ? '.lua' : '.json';
        const message = childCount > 0
            ? fill(this._tt(childCount === 1
                ? 'Delete "{name}" and 1 child map?\n\nThis removes their Map###.json files and MapInfos entries.'
                : 'Delete "{name}" and {count} child maps?\n\nThis removes their Map###.json files and MapInfos entries.')
                .replaceAll('Map###.json', `Map###${extension}`), { name: mapName, count: childCount })
            : fill(this._tt('Delete "{name}"?\n\nThis removes its {file} file and MapInfos entry.'), { name: mapName, file: `Map${String(mapId).padStart(3, '0')}${extension}` });

        const presentation=this.databaseManager?.data?.battlePresentation||(typeof window!=='undefined'?window.reactor?.databaseManager?.data?.battlePresentation:null);
        const roomUses=Object.entries(presentation?.troops||{}).filter(([,room])=>room.type==='room'&&mapIdsToDelete.includes(room.mapId)).map(([id])=>fill(this._tt('Troop #{id}'),{id}));
        const roomMessage=roomUses.length?'\n\n'+fill(this._tt('Battle Rooms using these maps: {troops}. Select replacement maps in Troops after deletion.'),{troops:roomUses.join(', ')}):'';
        if (!(await RRDialog.confirm(message + roomMessage + '\n\n地图文件会保留恢复副本，编号不再分配给新地图。',
            { title: this._t('mapCtx.deleteMap'), ok: this._t('mapCtx.deleteMap'), danger: true }))) return;
        // The answer can come after another project was opened or the map left the list.
        if (this.currentProject !== targetProject || targetProject.maps?.[mapId] !== map) return;

        const deletingLoadedMap = mapIdsToDelete.includes(this.tilemapManager?.currentMap?.id);
        if (deletingLoadedMap && !await this.confirmUnsavedChanges('map')) return;
        if (this.currentProject !== targetProject) return;

        let priorMaps = null;
        const targetDatabase = this.databaseManager.data;
        const priorSystem = targetDatabase?.system ? JSON.parse(JSON.stringify(targetDatabase.system)) : null;
        let repairedSystem = false;
        let metadataSaved = false;
        let tx = null;
        const previousRetired = targetProject.retiredMapIds?.slice();
        const savedProjectState = this.savedProjectState, savedMapInfosState = this.savedMapInfosState;
        const priorDatabaseSaved = { ...this.databaseManager.savedState };
        const databaseEditor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
        const priorCancel = databaseEditor?._dataSnapshot, priorModified = targetProject.modified;
        try {
            const fs = require('fs');
            const path = require('path');
            const dataDir = path.join(this.currentProject.path, 'data');
            IronmoonProjectSafety?.assertSources(targetProject.path);
            if (this.mapDeletionReferences(mapIdsToDelete).length) throw new Error('确认期间地图引用已改变，请重试。');
            const currentMapId = this.tilemapManager?.currentMap?.id || null;
            const deletingCurrentMap = mapIdsToDelete.includes(currentMapId);
            const nextMapId = deletingCurrentMap ? remainingMaps[0].id : currentMapId;

            // Persist MapInfos BEFORE unlinking any map file — deleting the
            // files first meant a failed MapInfos save left phantom entries
            // pointing at maps that no longer exist on disk.
            // Repair against a draft before removing any working map entry.
            const recovery = path.join(IronmoonProjectSafety.folder(targetProject.path),
                `deleted-maps-${Date.now()}-${require('crypto').randomUUID()}`);
            fs.mkdirSync(recovery);
            const files = [];
            for (const id of mapIdsToDelete) for (const suffix of ['.json', '.r3d.json']) {
                const file = this._authorPath(path.join(dataDir, `Map${String(id).padStart(3,'0')}${suffix}`));
                const name = path.basename(file);
                if (fs.existsSync(file)) {
                    IronmoonProjectSafety.beforeMutation(file);
                    fs.copyFileSync(file, path.join(recovery, name), fs.constants.COPYFILE_EXCL);
                    files.push(file);
                }
            }
            tx = IronmoonProjectSafety.begin(targetProject.path);
            repairedSystem = await this.repairInvalidSystemMapReferences(mapIdsToDelete, remainingMaps[0]?.id || null);
            if (this.currentProject !== targetProject || this.databaseManager.data !== targetDatabase) {
                throw new Error('删除期间工程发生变化。');
            }
            priorMaps = JSON.parse(JSON.stringify(targetProject.maps || []));
            for (const deleteId of mapIdsToDelete) {
                this.currentProject.maps[deleteId] = null;
            }

            for (const remainingMap of remainingMaps) {
                if (remainingMap.parentId && mapIdsToDelete.includes(remainingMap.parentId)) {
                    remainingMap.parentId = 0;
                }
            }
            this.recalculateAllMapOrders();
            targetProject.retiredMapIds = [...new Set([...(previousRetired || []), ...mapIdsToDelete])];
            if (!await this.projectManager.saveProject(targetProject)) throw new Error('地图目录未能保存。');
            IronmoonProjectSafety.end(tx, true);
            tx = null;
            this.captureProjectSavedState();
            metadataSaved = true;
            if (typeof IronmoonDefoldBridge !== 'undefined') IronmoonDefoldBridge.invalidateStatus?.(this);
            // Metadata is committed and every file has a recovery copy. If
            // removal is interrupted, the retired ID also protects an orphan.
            for (const file of files) {
                IronmoonProjectSafety.beforeMutation(file);
                fs.unlinkSync(file);
                IronmoonProjectSafety.afterDelete(file);
            }
            this.uiManager?.showMapNote?.(`地图已删除；恢复副本：${recovery}`);
            if (this.databaseManager?.data) {
                this.databaseManager.data.mapInfos = this.currentProject.maps;
            }
            await this.clearVehicleStartsOn(mapIdsToDelete);

            const lastMapId = localStorage.getItem(this.getLastMapStorageKey());
            if (lastMapId && mapIdsToDelete.includes(parseInt(lastMapId, 10))) {
                localStorage.setItem(this.getLastMapStorageKey(), String(nextMapId));
            }

            this.renderMapsList();
            this.renderQuickAccessList();

            if (deletingCurrentMap && nextMapId) {
                await this.loadMap(nextMapId, { forceReload: true, skipDirtyCheck: true });
            }
        } catch (error) {
            if (tx && IronmoonProjectSafety.active === tx) {
                try { IronmoonProjectSafety.end(tx, false); }
                catch (rollbackError) { error = new Error(`${error.message}\n${rollbackError.message}`); }
            }
            if (!metadataSaved) {
                if (previousRetired) targetProject.retiredMapIds = previousRetired;
                else delete targetProject.retiredMapIds;
                this.savedProjectState = savedProjectState;
                this.savedMapInfosState = savedMapInfosState;
                targetProject.modified = priorModified;
                this.databaseManager.savedState = priorDatabaseSaved;
                if (databaseEditor) databaseEditor._dataSnapshot = priorCancel;
                if (priorMaps) {
                    targetProject.maps = priorMaps;
                    targetDatabase.mapInfos = priorMaps;
                }
                if (repairedSystem && priorSystem) {
                    targetDatabase.system = priorSystem;
                }
            }
            console.error('Error deleting map:', error);
            if (this.currentProject === targetProject) await RRDialog.alert(this._tt('Failed to delete map. Check console for details.'), { title: this._t('mapCtx.deleteMap'), kind: 'error' });
        }
    }

    getMapAndDescendantIds(mapId) {
        const maps = this.currentProject?.maps || [];
        const ids = [];
        const visit = (id) => {
            const map = maps[id];
            if (!map || ids.includes(id)) return;
            ids.push(id);
            maps.forEach(child => {
                if (child && child.parentId === id) {
                    visit(child.id);
                }
            });
        };
        visit(mapId);
        return ids;
    }

    recalculateAllMapOrders() {
        const maps = this.currentProject?.maps || [];
        const parentIds = new Set([0]);
        maps.forEach(map => {
            if (map) parentIds.add(map.parentId || 0);
        });
        parentIds.forEach(parentId => this.recalculateMapOrder(parentId));
    }

    async repairInvalidSystemMapReferences(deletedMapIds = [], fallbackMapId = null) {
        const project = this.currentProject;
        const database = this.databaseManager?.data;
        const sourceSystem = database?.system;
        if (!project || !sourceSystem || typeof nw === 'undefined') return false;
        const system = JSON.parse(JSON.stringify(sourceSystem));

        const validMapId = fallbackMapId || this.getFirstPlayableMapId(deletedMapIds);
        if (!validMapId) return false;

        let changed = false;
        const isInvalidMapId = (mapId) => {
            if (!mapId) return false;
            if (deletedMapIds.includes(mapId)) return true;
            return !this.mapFileExists(mapId) || !this.currentProject.maps?.[mapId];
        };

        if (isInvalidMapId(system.startMapId)) {
            system.startMapId = validMapId;
            system.startX = 0;
            system.startY = 0;
            changed = true;
        }

        ['boat', 'ship', 'airship'].forEach(vehicleKey => {
            const vehicle = system[vehicleKey];
            if (vehicle && isInvalidMapId(vehicle.startMapId)) {
                vehicle.startMapId = 0;
                vehicle.startX = 0;
                vehicle.startY = 0;
                changed = true;
            }
        });

        if (changed && this.databaseManager.saveJSON) {
            if (!await this.databaseManager.saveJSON(project.path, 'System.json', system)) {
                throw new Error('System.json could not be saved after repairing deleted map references');
            }
            if (this.currentProject !== project || this.databaseManager.data !== database) throw new Error('Project changed during starting-position repair');
            Object.assign(sourceSystem, system);
            // What was just written is what the Database now holds: nothing of it is unsaved.
            this.databaseManager.captureSavedState?.('system');
            // A change the author did not ask for by name: said in the note over the map.
            this.uiManager.showMapNote?.(this._tt('Updated starting positions to avoid deleted maps'));
        }

        return changed;
    }

    /**
     * A vehicle type that started on a deleted map has no starting position: the next map to take that
     * number does not get the vehicle. Written at once, as the deletion is; a write that fails leaves the
     * change for the next save. Returns how many were cleared.
     */
    async clearVehicleStartsOn(deletedMapIds = []) {
        const manager = this.databaseManager, types = manager?.data?.vehicles;
        const stale = [];
        for (const record of Array.isArray(types) ? types : []) {
            for (const start of record ? ProjectController.vehicleStarts(record) : []) if (deletedMapIds.includes(start.mapId)) stale.push(start.source);
        }
        if (!stale.length) return 0;
        for (const source of stale) source.startMapId = 0;
        manager.mutationGeneration = (manager.mutationGeneration || 0) + 1;
        if (this.currentProject?.path && typeof manager.saveJSON === 'function') {
            try { await manager.saveJSON(this.currentProject.path, 'ReactorVehicles.json', types); } catch (error) { console.error('Could not save the vehicles after deleting a map:', error); }
        }
        return stale.length;
    }

    getFirstPlayableMapId(excludedMapIds = []) {
        const maps = this.currentProject?.maps || [];
        const firstMap = maps.find(map => map && !excludedMapIds.includes(map.id) && this.mapFileExists(map.id));
        return firstMap ? firstMap.id : null;
    }

    mapFileExists(mapId) {
        if (!this.currentProject || typeof nw === 'undefined') return false;
        const fs = require('fs');
        const path = require('path');
        const mapPath = this._authorPath(path.join(this.currentProject.path, 'data', `Map${String(mapId).padStart(3, '0')}.json`));
        return fs.existsSync(mapPath);
    }

    async saveMapAsImage(mapId) {
        if (!this.currentProject || !this.tilemapManager || typeof nw === 'undefined') return;

        const mapInfo = this.currentProject.maps?.[mapId];
        if (!mapInfo) return;

        try {
            const fs = require('fs');
            const path = require('path');

            // The picture is drawn from the map's file, so the open map's unsaved changes have to be
            // saved to be in it. That is the author's to say: asked first, and Cancel makes no picture.
            const tilemap = this.tilemapManager;
            if (tilemap.currentMap?.id === mapId
                && (tilemap.savedMapState == null || typeof tilemap.isMapDirty !== 'function' || tilemap.isMapDirty())) {
                const save = await RRDialog.confirm(
                    `${this._tt('This map has unsaved changes. The picture is made from the saved map.')}\n\n${this._tt('Save the map and make the picture?')}`,
                    { title: this._t('mapCtx.saveImage'), ok: this._tt('Save'), cancel: this._tt('Cancel') });
                if (!save) return;
                // The map may have been left or the project closed while the question was up.
                if (this.tilemapManager !== tilemap || tilemap.currentMap?.id !== mapId || !this.currentProject) return;
                if (tilemap.saveMap() !== true) {
                    await this._alertSaveProblem('The current map could not be saved.');
                    return;
                }
            }

            const mapPath = this._authorPath(path.join(this.currentProject.path, 'data', `Map${String(mapId).padStart(3, '0')}.json`));
            if (!fs.existsSync(mapPath)) {
                await RRDialog.alert(this._tt('Map file not found.'), { title: this._t('mapCtx.saveImage'), kind: 'warning' });
                return;
            }

            const mapData = this._authorFiles().read(fs, mapPath);
            const tileSize = this.tilemapManager?.TILE_SIZE || 48;
            const pixelWidth = (mapData.width || 0) * tileSize;
            const pixelHeight = (mapData.height || 0) * tileSize;
            const maxCanvasSide = globalThis.RR_LIMITS?.MAP_CANVAS_SIDE || 8192;
            const maxCanvasPixels = globalThis.RR_LIMITS?.MAP_CANVAS_PIXELS || 32 * 1024 * 1024;
            if (!pixelWidth || !pixelHeight || pixelWidth > maxCanvasSide || pixelHeight > maxCanvasSide ||
                pixelWidth * pixelHeight > maxCanvasPixels) {
                await RRDialog.alert(`${this._tt('Map image is too large to export')} (${pixelWidth}x${pixelHeight}).`, { title: this._t('mapCtx.saveImage'), kind: 'warning' });
                return;
            }

            const safeName = (mapInfo.name || `Map${String(mapId).padStart(3, '0')}`)
                .replace(/[\\/:*?"<>|]/g, '_')
                .trim() || `Map${String(mapId).padStart(3, '0')}`;

            const input = document.createElement('input');
            input.type = 'file';
            input.setAttribute('nwsaveas', `${safeName}.png`);
            input.setAttribute('accept', '.png');
            input.setAttribute('nwworkingdir', this.currentProject.path);

            input.addEventListener('change', async () => {
                let outputPath = input.value || input.files?.[0]?.path;
                if (!outputPath) return;
                if (!outputPath.toLowerCase().endsWith('.png')) {
                    outputPath += '.png';
                }

                const canvas = document.createElement('canvas');
                const success = await this.tilemapManager.renderMapToCanvas(mapId, canvas, {
                    includeEvents: false,
                    includeShadows: true,
                    includeParallax: true,
                    // The picture is what the author sees: the map's image layers are part of it.
                    includeImageLayers: true
                });

                if (!success) {
                    RRDialog.alert(this._tt('Failed to render map image.'), { title: this._t('mapCtx.saveImage'), kind: 'error' });
                    return;
                }

                // This listener runs after the function's own try has ended.
                try {
                    const pngData = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
                    fs.writeFileSync(outputPath, Buffer.from(pngData, 'base64'));
                } catch (error) {
                    console.error('Error saving map image:', error);
                    RRDialog.alert(this._tt('Failed to save map image. Check console for details.'), { title: this._t('mapCtx.saveImage'), kind: 'error' });
                    return;
                }
            });

            input.click();
        } catch (error) {
            console.error('Error saving map image:', error);
            RRDialog.alert(this._tt('Failed to save map image. Check console for details.'), { title: this._t('mapCtx.saveImage'), kind: 'error' });
        }
    }
}

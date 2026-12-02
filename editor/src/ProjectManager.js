// RPG Rebuilder - Project Manager
// Handles project creation, loading, and saving

class ProjectManager {
    _authorFiles() {
        return typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles
            : require('../src/ironmoon/AuthorFiles.js');
    }

    _authorPath(file) {
        return this._authorFiles().resolve(file, this.fs, this.path);
    }

    _t(text, params = {}) {
        let value = typeof window !== 'undefined' && window.I18n
            ? window.I18n.tText(text)
            : text;
        for (const [key, replacement] of Object.entries(params)) {
            value = value.split(`{${key}}`).join(String(replacement));
        }
        return value;
    }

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

    constructor() {
        this.fs = null;
        this.path = null;
        this.lastLoadError = null;
        this.lastCreateError = null;

        const host = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (host?.fs && host?.path) {
            this.fs = host.fs;
            this.path = host.path;
        }

        // Initialize Node.js modules if running in NW.js
        if (!this.fs && typeof nw !== 'undefined') {
            this.fs = require('fs');
            this.path = require('path');
        }
    }

    async _readJsonWithRetry(filePath, attempts = 3) {
        let lastError = null;
        for (let attempt = 0; attempt < attempts; attempt++) {
            try {
                return await this._authorFiles().readAsync(this.fs, filePath);
            } catch (error) {
                lastError = error;
                if (attempt + 1 < attempts && typeof setTimeout === 'function') {
                    await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
                }
            }
        }

        const error = new Error(this._t('Could not read {file}: {error}', {
            file: this.path.basename(filePath),
            error: lastError?.message || lastError
        }));
        error.code = lastError?.code;
        error.filePath = filePath;
        throw error;
    }

    getEngineVersion() {
        if (typeof window !== 'undefined' && window.RPGReactorHost?.version) {
            return window.RPGReactorHost.version;
        }
        if (!this.fs || !this.path || typeof process === 'undefined') {
            return '0.0.0';
        }

        try {
            const packagePath = this.path.join(process.cwd(), 'package.json');
            const packageData = RRJson.parse(this.fs.readFileSync(packagePath));
            return packageData.version || '0.0.0';
        } catch (error) {
            console.warn('Could not read RPG Rebuilder version from package.json:', error);
            return '0.0.0';
        }
    }

    /**
     * Create a project at targetPath. By default the bundled Demo template is
     * copied; `options.blank` writes the starter scaffold instead (an empty
     * database and one map).
     */
    async createNewProject(targetPath, projectName, options = {}) {
        this.lastCreateError=null;
        try { return await IronmoonNewProject.create(this,targetPath,projectName,process.env.IRONMOON_DEFOLD_ROOT); }
        catch(error) { this.lastCreateError=error.message; console.error(error); return false; }
    }

    isSafeProjectName(projectName) {
        if (typeof projectName !== 'string' || !projectName || projectName !== projectName.trim()) return false;
        if (projectName === '.' || projectName === '..' || /[\\/\0-\x1f]/.test(projectName)) return false;
        if (/[. ]$/.test(projectName)) return false;
        return !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(projectName);
    }

    /**
     * A game's GPU switches: the discrete GPU on a dual-GPU Windows laptop, and
     * hardware WebGL on a GPU Chromium's blocklist would leave without it.
     */
    static GPU_CHROMIUM_ARGS = Object.freeze(['--force-high-performance-gpu', '--ignore-gpu-blocklist']);

    /**
     * No vsync and no frame-rate limit: the game draws as fast as the machine allows (its logic still runs at 60).
     * Locked to the screen, a frame that missed its refresh waited for the next one, and a 180 Hz screen showed
     * every slightly slow frame as a drop to 90. `"reactorVsync": true` in the manifest takes them out.
     */
    static UNCAPPED_CHROMIUM_ARGS = Object.freeze(['--disable-gpu-vsync', '--disable-frame-rate-limit']);

    /**
     * The graphics backends a project can fix for its game under Windows (Database > System 2 > Advanced Settings >
     * Graphics Backend, kept as System.json `advanced.graphicsBackend`); anything else is Auto, where each machine
     * finds its own by playing (runtime/reactor_main.js, ReactorBackend). The browser takes its backend from its
     * command line before any of the game runs, so a fixed choice is carried into the manifest's chromium-args as
     * `--use-angle=<name>`, with `"reactorAngle": "<name>"` beside it to say the editor wrote it
     * (applyGpuChromiumArgs). The game's own learning stands down for a project that names its backend.
     * Vulkan can be named and is never tried by Auto: on the Iris Xe laptop the game ran on it and the window
     * stayed white (2026-11-08 and 2026-11-15), so it is for whoever has seen it draw on the machines they ship to.
     */
    static GRAPHICS_BACKENDS = Object.freeze(['d3d11', 'd3d11on12', 'gl', 'vulkan']);
    static SOFTWARE_VIDEO_ARG = '--disable-accelerated-video-decode';
    // Vulkan builds shaders on its own threads only when asked: without this the browser reports no
    // KHR_parallel_shader_compile, the game cannot hold a thing back until its shader is ready, and each build stops
    // the frame that first draws it (RTX 5070 on Linux, first room of the Demo: the game's thread waited 170 to 515 ms
    // and one frame took 0.9 to 1.15 s; with it 25 to 35 ms and 0.2 s, 2026-11-15).
    static PARALLEL_SHADERS_ARG = '--enable-angle-features=enableParallelCompileAndLink';
    static normalizeGraphicsBackend(value) {
        return ProjectManager.GRAPHICS_BACKENDS.includes(value) ? value : 'auto';
    }
    /** The project's own choice, read from its System.json: one of GRAPHICS_BACKENDS or "auto"; undefined where it cannot be read. */


    /**
     * What a new project leaves behind when it copies the template: the template's own
     * editor lock (held while the template is open), its saves, backups, screenshots and
     * battle-test copies of the database.
     */
    static isTemplateCopyExcluded(relPath) {
        const parts = String(relPath || '').split(/[\\/]+/).filter(Boolean);
        if (parts[0] === '.ironmoon') return true;
        if (parts.length === 1) {
            return ['.rpgreactor.lock', 'save', 'Backup', 'BACKUP', 'backup', 'Screenshots'].includes(parts[0]);
        }
        return parts.length === 2 && parts[0] === 'data' && /^Test_.*\.(json|lua)$/.test(parts[1]);
    }

    /**
     * Save As: copy the project at `sourcePath` to `targetPath`, a folder that
     * is not there yet and not inside the project, and give the copy
     * `projectName`. The copy is made under a temporary name beside the target
     * and renamed once whole, so a failed copy leaves nothing at the target.
     * The project's editor lock stays behind. Throws with a reason on failure.
     */
    async copyProjectTo(sourcePath, targetPath, projectName, options = {}) {
        if (!this.fs || !this.path) throw new Error('File system not available');
        if (!this.isSafeProjectName(projectName)) throw new Error(this._t('Project name must be a safe single folder name.'));
        const source = this.path.resolve(sourcePath);
        const target = this.path.resolve(targetPath);
        const inside = this.path.relative(source, target);
        if (!inside || (!inside.startsWith('..') && !this.path.isAbsolute(inside))) {
            throw new Error(this._t('The copy cannot go inside the project it copies.'));
        }
        if (this.fs.existsSync(target)) throw new Error(this._t('Project target already exists and is not empty.'));
        const partial = `${target}.partial-${Date.now()}`;
        const fsp = this.fs.promises;
        // File by file, awaiting each, so the editor keeps drawing through a large project.
        const copy = async (from, to, rel) => {
            await fsp.mkdir(to, { recursive: true });
            for (const name of await fsp.readdir(from)) {
                const relPath = rel ? `${rel}/${name}` : name;
                if (relPath === '.rpgreactor.lock' || relPath === '.ironmoon') continue;
                const fromPath = this.path.join(from, name);
                const toPath = this.path.join(to, name);
                const stat = await fsp.stat(fromPath);
                if (stat.isDirectory()) await copy(fromPath, toPath, relPath);
                else await fsp.copyFile(fromPath, toPath);
            }
        };
        try {
            options.verifySource?.();
            await copy(source, partial, '');
            for (const [relative, data] of Object.entries(options.files || {})) {
                if (!['project.rpgreactor', 'project.lua'].includes(relative)
                    && !/^data\/[A-Za-z0-9_.-]+\.(json|lua)$/.test(relative)) {
                    throw new Error('Invalid copied author file: ' + relative);
                }
                this.writeJson(this.path.join(partial, relative), data);
            }
            const authorConfig=this._authorPath(this.path.join(partial,'ironmoon.project.json'));
            if(this.fs.existsSync(authorConfig)){
                const original=IronmoonDefoldBridge.readConfig(source,this.fs,this.path);
                const copied=this._authorFiles().read(this.fs,authorConfig);
                copied.defoldRoot=this.path.relative(target,original.defoldRoot).replaceAll('\\','/');
                this.writeJson(authorConfig,copied);
            }
            const projectFile = this._authorPath(this.path.join(partial, 'project.rpgreactor'));
            if (this.fs.existsSync(projectFile)) {
                const data = this._authorFiles().read(this.fs, projectFile);
                if (data && typeof data === 'object' && !Array.isArray(data)) {
                    data.name = projectName;
                    data.modified = new Date().toISOString();
                    this.writeJson(projectFile, data);
                }
            }
            if (this.fs.existsSync(target)) throw new Error(this._t('Project target already exists and is not empty.'));
            options.verifySource?.();
            await fsp.rename(partial, target);
        } catch (error) {
            try { await fsp.rm(partial, { recursive: true, force: true }); } catch (cleanup) { /* left for the author */ }
            throw error;
        }
        return target;
    }


    /**
     * Whether a project was made in RPG Maker MV: its Game.rpgproject marker, or, in a
     * deployed game that ships without one, MV's corescript (js/rpg_core.js; MZ's is
     * rmmz_core.js). The corescript wins over an MZ marker someone dropped in to open it.
     */


    /**
     * A deployed MV game converted before its corescript was read for the engine was
     * marked as MZ (`$reactorMvCompat = false`), which turns off every MV game rule. The
     * conversion's backup still holds the corescript it replaced: MV's means MV.
     */


    getTemplateProjectPath() {
        return null;
    }


    writeProjectMetadata(targetPath, projectName, engineVersion) {
        const now = new Date().toISOString();
        const projectData = {
            name: projectName,
            version: engineVersion,
            engine: 'RPG Rebuilder',
            engineVersion: engineVersion,
            created: now,
            modified: now
        };

        this.writeJson(this.path.join(targetPath, 'project.rpgreactor'), projectData);
    }


    ensureDirectories(rootPath, directories) {
        for (const directory of directories) {
            const fullPath = this.path.join(rootPath, directory);
            if (!this.fs.existsSync(fullPath)) {
                this.fs.mkdirSync(fullPath, { recursive: true });
            }
        }
    }

    writeText(filePath, contents) {
        this.fs.writeFileSync(filePath, contents, 'utf8');
    }

    writeJson(filePath, data) {
        this._writeFileAtomic(this.fs, filePath, (typeof RRJson !== 'undefined' && RRJson.stringify ? RRJson.stringify(data) : JSON.stringify(data, null, 2)), 'utf8');
    }

    crc32(buffer) {
        let crc = 0xffffffff;
        for (const byte of buffer) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit++) {
                crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
            }
        }
        return (crc ^ 0xffffffff) >>> 0;
    }

    /**
     * The img/system pictures every map, menu and battle loads besides the window skin and the icons.
     * A project without one of them stops at "Failed to load" the first time a scene asks for it, so
     * a blank project gets plain ones of the sizes the engine cuts them by: a clear balloon, state,
     * weapon and button sheet, soft shadows, block digits for damage, a dark Game Over.
     */


    /** The words menus and battles show: Options rows, save slots, battle messages. */
    static STARTER_MESSAGES = Object.freeze({
        alwaysDash: 'Always Dash', commandRemember: 'Command Remember', touchUI: 'Touch UI', bgmVolume: 'BGM Volume',
        bgsVolume: 'BGS Volume', meVolume: 'ME Volume', seVolume: 'SE Volume', possession: 'Possession',
        expTotal: 'Current %1', expNext: 'To Next %1', saveMessage: 'Which file would you like to save to?',
        loadMessage: 'Which file would you like to load?', file: 'File', autosave: 'Autosave',
        partyName: '%1’s Party', emerge: '%1 emerged!', preemptive: '%1 got the upper hand!',
        surprise: '%1 was surprised!', escapeStart: '%1 has started to escape!',
        escapeFailure: 'However, it was unable to escape!', victory: '%1 was victorious!', defeat: '%1 was defeated.',
        obtainExp: '%1 %2 received!', obtainGold: '%1\\G found!', obtainItem: '%1 found!',
        levelUp: '%1 is now %2 %3!', obtainSkill: '%1 learned!', useItem: '%1 uses %2!',
        criticalToEnemy: 'An excellent hit!!', criticalToActor: 'A painful blow!!', actorDamage: '%1 took %2 damage!',
        actorRecovery: '%1 recovered %2 %3!', actorGain: '%1 gained %2 %3!', actorLoss: '%1 lost %2 %3!',
        actorDrain: '%1 was drained of %2 %3!', actorNoDamage: '%1 took no damage!',
        actorNoHit: 'Miss! %1 took no damage!', enemyDamage: '%1 took %2 damage!',
        enemyRecovery: '%1 recovered %2 %3!', enemyGain: '%1 gained %2 %3!', enemyLoss: '%1 lost %2 %3!',
        enemyDrain: '%1 was drained of %2 %3!', enemyNoDamage: '%1 took no damage!',
        enemyNoHit: 'Miss! %1 took no damage!', evasion: '%1 evaded the attack!',
        magicEvasion: '%1 nullified the magic!', magicReflection: '%1 reflected the magic!',
        counterAttack: '%1 made a counterattack!', substitute: '%1 protected %2!', buffAdd: '%1’s %2 went up!',
        debuffAdd: '%1’s %2 went down!', buffRemove: '%1’s %2 returned to normal!',
        actionFailure: 'There was no effect on %1!'
    });

    /** Text colors 0-31 of a window skin, read by the engine from 12 px cells at (96, 144). */
    static STARTER_TEXT_COLORS = Object.freeze([
        '#ffffff', '#20a0d6', '#ff784c', '#66cc40', '#99ccff', '#ccc0ff', '#ffffa0', '#808080',
        '#c0c0c0', '#2080cc', '#ff3810', '#00a010', '#3e9ade', '#a098ff', '#ffcc20', '#000000',
        '#84aaff', '#ffff40', '#ff2020', '#202040', '#e08040', '#f0c040', '#4080c0', '#40c0f0',
        '#80ff80', '#c08080', '#8080ff', '#ff80ff', '#00a040', '#00e060', '#a060e0', '#c080ff'
    ]);

    /**
     * A plain 192 x 192 window skin laid out as the engine cuts it: background (0, 0), clear
     * pattern (0, 96), frame with scroll arrows (96, 0), cursor (96, 96), pause sign (144, 96)
     * and the text colors (96, 144). Menus drawn with it are readable and show their cursor.
     */


    /** A PNG whose pixel at (x, y) is what `pixel` answers: [red, green, blue, alpha]. */


    /** The one party member a blank project starts with. */


    /**
     * The starter actor's class: a value for every level 0-99 of each of the eight parameters, and the
     * hit, evasion and critical rates without which every attack misses.
     */


    copyEditorIcon(targetPath) {
        const cwd = process.cwd();
        const iconCandidates = [
            this.path.join(cwd, 'images', 'icon.png'),
            this.path.join(cwd, 'editor', 'images', 'icon.png')
        ];

        for (const iconPath of iconCandidates) {
            if (this.fs.existsSync(iconPath)) {
                this.fs.copyFileSync(iconPath, this.path.join(targetPath, 'icon', 'icon.png'));
                return;
            }
        }
    }

    slugify(value) {
        const slug = String(value || 'rpg-reactor-game')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
        return slug || 'rpg-reactor-game';
    }

    getProjectPackageName(projectName) {
        const name = this.slugify(projectName);
        return name === 'rmmz-game' ? 'rpg-reactor-game' : name;
    }

    /**
     * Put the GPU switches and the no-vsync switches in a game manifest's chromium-args, after the project's own
     * arguments; `"reactorHighPerformanceGpu": false` takes the GPU ones out instead, `"reactorVsync": true` the
     * no-vsync ones. `backend` (the project's Graphics Backend: one of GRAPHICS_BACKENDS, or "auto") puts the
     * project's own backend in as `--use-angle=<name>` and marks it `reactorAngle`; "auto" takes out one the
     * editor put there, and leaves a `--use-angle` someone wrote by hand (no such mark) and `"reactorAngle":
     * "default"` alone; undefined changes nothing of it. Returns true when the manifest changed.
     */


    /** The GPU switches in an existing project's package.json; its other text is kept as written. */


    escapeHtml(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    async loadProject(projectPath) {
        this.lastLoadError = null;
        if (!this.fs || !this.path) {
            console.error('File system not available');
            this.lastLoadError = { message: 'File system not available', filePath: projectPath };
            return null;
        }

        try {
            if (!this.fs.existsSync(this._authorPath(this.path.join(projectPath,'ironmoon.project.json')))) {
                throw new Error('请选择已连接游戏的地图工程：目录中需要包含连接配置 ironmoon.project.lua 或 ironmoon.project.json。');
            }
            // Look for RPG Rebuilder project file
            const projectFilePath = this._authorPath(this.path.join(projectPath, 'project.rpgreactor'));

            let projectData;
            if (this.fs.existsSync(projectFilePath)) {
                // Load RPG Rebuilder project
                projectData = await this._readJsonWithRetry(projectFilePath);
                if (!projectData || typeof projectData !== 'object' || Array.isArray(projectData)) {
                    const error = new Error(`${this.path.basename(projectFilePath)} must contain an object`);
                    error.filePath = projectFilePath;
                    throw error;
                }
                projectData.path = projectPath;
            } else {
                // Check if it's an RPG Maker project
                const rmmzFile = this.path.join(projectPath, 'game.rmmzproject');
                const rpgmvFile = this.path.join(projectPath, 'Game.rpgproject');
                const rpgmvLowerFile = this.path.join(projectPath, 'game.rpgproject');
                if (this.fs.existsSync(rmmzFile) || this.fs.existsSync(rpgmvFile) || this.fs.existsSync(rpgmvLowerFile)) {
                    // Import RPG Maker project
                    const engineVersion = this.getEngineVersion();
                    projectData = {
                        name: this.path.basename(projectPath),
                        version: engineVersion,
                        engine: 'RPG Rebuilder',
                        engineVersion: engineVersion,
                        imported: true,
                        importedFrom: this.isRpgMakerMvProject(projectPath) || !this.fs.existsSync(rmmzFile) ? 'RPG Maker MV' : 'RPG Maker MZ',
                        path: projectPath
                    };
                } else {
                    console.error('No valid project file found');
                    this.lastLoadError = {
                        message: this._t('No project.lua, project.rpgreactor, game.rmmzproject, or Game.rpgproject file was found.'),
                        filePath: projectPath
                    };
                    return null;
                }
            }

            // Load map list
            const mapInfosPath = this._authorPath(this.path.join(projectPath, 'data', 'MapInfos.json'));
            if (this.fs.existsSync(mapInfosPath)) {
                projectData.maps = await this._readJsonWithRetry(mapInfosPath);
                if (!Array.isArray(projectData.maps)) {
                    const error = new Error(`${this.path.basename(mapInfosPath)} must contain an array`);
                    error.filePath = mapInfosPath;
                    throw error;
                }
            } else {
                projectData.maps = [];
            }

            return projectData;
        } catch (error) {
            console.error('Error loading project:', error);
            this.lastLoadError = {
                message: error.message || String(error),
                code: error.code || null,
                filePath: error.filePath || null
            };
            return null;
        }
    }

    async saveProject(projectData) {
        if (!this.fs || !this.path) {
            console.error('File system not available');
            return false;
        }

        try {
            const projectFilePath = this.path.join(projectData.path, 'project.rpgreactor');
            projectData.modified = new Date().toISOString();

            // Don't save the path in the file
            const { path, maps, ...dataToSave } = projectData;

            this._writeFileAtomic(this.fs, projectFilePath, JSON.stringify(dataToSave, null, 2));

            // Save MapInfos.json if maps data exists
            if (maps) {
                if (!this.saveMapInfos(projectData.path, maps)) {
                    return false;
                }
            }

            console.debug('Project saved successfully!');
            return true;
        } catch (error) {
            console.error('Error saving project:', error);
            return false;
        }
    }

    saveMapInfos(projectPath, mapsData) {
        if (!this.fs || !this.path) {
            console.error('File system not available');
            return false;
        }

        try {
            const mapInfosPath = this.path.join(projectPath, 'data', 'MapInfos.json');
            this._writeFileAtomic(this.fs, mapInfosPath, JSON.stringify(mapsData, null, 0)); // No formatting for RPG Maker compatibility
            console.debug('MapInfos.json saved successfully!');
            return true;
        } catch (error) {
            console.error('Error saving MapInfos.json:', error);
            return false;
        }
    }
}

// Let the Ironmoon fixture builder reuse the real editor's data scaffold.
if (typeof module !== 'undefined' && module.exports) module.exports = ProjectManager;

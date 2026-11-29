// RPG Reactor - Database Manager
// Handles loading and managing all database JSON files

class DatabaseManager {
    _authorFiles() {
        return typeof IronmoonAuthorFiles !== 'undefined' ? IronmoonAuthorFiles
            : require('../src/ironmoon/AuthorFiles.js');
    }

    _authorPath(file) {
        return this._authorFiles().resolve(file, this.fs, this.path);
    }

    static maximumEntries(dataKey) {
        const limits = globalThis.RR_LIMITS?.DATABASE_ENTRIES || {
            actors: 9999,
            classes: 9999,
            skills: 9999,
            items: 9999,
            weapons: 9999,
            armors: 9999,
            enemies: 9999,
            troops: 9999,
            states: 9999,
            animations: 5000,
            tilesets: 1000,
            commonEvents: 9999,
            userInterfaces: 9999,
            quests: 9999,
            vehicles: 9999,
            musicSequences: 9999,
            actionSequences: 9999,
            elements: 512,
            skillTypes: 128,
            weaponTypes: 256,
            armorTypes: 256,
            equipTypes: 128
        };
        return limits[dataKey] || 0;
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
        this.projectPath = null;
        this.dataGeneration = 0;
        this.mutationGeneration = 0;
        this.savedState = {};
        this.editorNamesLoadError = null;
        const host = typeof window !== 'undefined' ? window.RPGReactorHost : null;
        if (host?.fs && host?.path) {
            this.fs = host.fs;
            this.path = host.path;
        }
        this.dataFiles = [
            ['actors', 'Actors.json'],
            ['items', 'Items.json'],
            ['weapons', 'Weapons.json'],
            ['armors', 'Armors.json'],
            ['troops', 'Troops.json'],

            ['tilesets', 'Tilesets.json'],
            ['commonEvents', 'CommonEvents.json'],

            // Reactor's quests, stored beside the MZ files; absent in a
            // project that never authored one.

            ['system', 'System.json']
        ];

        // Database storage
        this.data = {
            actors: [],
            classes: [],
            skills: [],
            items: [],
            weapons: [],
            armors: [],
            enemies: [],
            troops: [],
            states: [],
            animations: [],
            tilesets: [],
            commonEvents: [],
            // Reactor's own database section, stored beside the MZ files;
            // absent in projects that never authored an interface.
            userInterfaces: [],
            quests: [],
            vehicles: [null],
            actionSequences: [null],
            battlePresentation: null,
            system: null,
            mapInfos: [],
            // Editor-only labels for player-facing database entries.
            editorNames: null
        };
        // The music sequence library lives on System.json, so the runtime and a
        // battle test read it with the rest of $dataSystem. The list machinery
        // addresses every section as data[type]; this names that array. Not
        // enumerable, so nothing that walks `data` sees the library twice.
        Object.defineProperty(this.data, 'musicSequences', {
            configurable: true,
            enumerable: false,
            get: () => this.musicSequenceList(),
            set: value => { if (this.data.system) this.data.system.reactorMusicSequences = value; }
        });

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
        throw lastError;
    }

    async loadAllData(projectPath, profile = null) {
        if (!this.fs || !this.path) {
            return false;
        }

        try {
            // Asked for in the project that was open: not this one's to be given.
            this.writeSeededInterfaces = false;

            const dataPath = this.path.join(projectPath, 'data');
            await this._authorFiles().preload(this.dataFiles.map(([,file])=>this.path.join(dataPath,file)),this.fs);
            // This fork owns story data only. Retired rule files stay untouched on disk.
            for (const key of ['classes', 'skills', 'enemies']) this.data[key] = [];
            const loaded = {};
            for (const [key, filename] of this.dataFiles) {
                loaded[key] = await this.loadJSON(dataPath, filename);
            }
            // Old projects can bind a number in config without a database row.
            // Show and reserve it in memory; merely opening/saving is not a migration.
            for (const [type, bindings] of Object.entries(profile?.fixed_bindings || {})) {
                if (!['actors', 'items', 'weapons', 'armors', 'troops'].includes(type)
                    || !Array.isArray(loaded[type])) continue;
                for (const [number, binding] of Object.entries(bindings)) {
                    const id = Number(number), ref = typeof binding === 'object' ? binding?.encounter : binding;
                    if (!Number.isInteger(id) || id < 1 || id > DatabaseManager.maximumEntries(type)
                        || typeof ref !== 'string' || loaded[type][id]) continue;
                    while (loaded[type].length <= id) loaded[type].push(null);
                    const label = profile.references?.[type]?.find(entry => entry.id === ref)?.name || ref;
                    loaded[type][id] = { id, name: label, note: '<ironmoon>' + JSON.stringify({ ref }) + '</ironmoon>' };
                }
            }
            loaded.editorNames = await this.loadEditorNames(projectPath);
            Object.assign(this.data, loaded);
            this.equipTypeBaseline = this.equipSlots()?.named(this.data.system) || null;
            this.projectPath = projectPath;

            this.dataGeneration++;
            this.mutationGeneration++;
            this.captureSavedState();

            return true;
        } catch (error) {
            console.error('Error loading database:', error);
            return false;
        }
    }

    async loadJSON(basePath, filename) {
        const filePath = this._authorPath(this.path.join(basePath, filename));

        if (!this.fs.existsSync(filePath)) {
            return filename === 'System.json' ? {} : [];
        }

        try {
            return await this._readJsonWithRetry(filePath);
        } catch (error) {
            console.error(`Error loading ${filename}:`, error);
            throw new Error(`Could not parse ${filename}: ${error.message}`);
        }
    }

    serialize(data) {
        return JSON.stringify(data);
    }

    /**
     * The project's plugin list, straight off disk.
     *
     * The Plugin Manager's own array is empty until that screen has been
     * opened, so anything that needs to know what the game actually runs has
     * to read the manifest itself. Cache the parsed list until its path or
     * modification time changes; callers treat the shared snapshot as read-only.
     */
    getPluginManifest() {
        return [];
    }

    getMaxBattleMembers() {
        return 3;
    }

    editorNamesModule() {
        return (typeof globalThis !== 'undefined' && globalThis.RREditorNames) || null;
    }

    async loadEditorNames(projectPath) {
        const names = this.editorNamesModule();
        if (!names || !this.fs || !this.path) return null;
        const filePath = this._authorPath(this.path.join(projectPath, 'data', names.FILENAME));
        if (!this.fs.existsSync(filePath)) {
            this.editorNamesLoadError = null;
            return names.create();
        }
        try {
            const parsed = await this._readJsonWithRetry(filePath);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error(`${names.FILENAME} must contain an editor names object`);
            }
            this.editorNamesLoadError = null;
            return names.normalize(parsed);
        } catch (error) {
            // Losing editor-only labels must not stop the project database from
            // opening, but the damaged source file must remain untouched.
            console.error(`Error loading ${names.FILENAME}:`, error);
            this.editorNamesLoadError = error;
            return names.create();
        }
    }

    async saveEditorNames(projectPath) {
        const names = this.editorNamesModule();
        if (!names || !this.fs || !this.path) return true;
        const filePath = this._authorPath(this.path.join(projectPath, 'data', names.FILENAME));
        if (this.editorNamesLoadError && this.fs.existsSync(filePath)) {
            console.error(`Refusing to overwrite unreadable ${names.FILENAME}:`, this.editorNamesLoadError);
            return false;
        }
        const store = this.data.editorNames;
        if (names.isEmpty(store) && !this.fs.existsSync(filePath)) {
            this.captureSavedState('editorNames');
            return true;
        }
        try {
            this._writeFileAtomic(this.fs, filePath, JSON.stringify(names.normalize(store)));
            this.editorNamesLoadError = null;
            this.captureSavedState('editorNames');
            return true;
        } catch (error) {
            console.error(`Error saving ${names.FILENAME}:`, error);
            return false;
        }
    }

    canSaveEditorNames(projectPath) {
        const names = this.editorNamesModule();
        if (!names || !this.fs || !this.path) return true;
        const filePath = this._authorPath(this.path.join(projectPath, 'data', names.FILENAME));
        if (this.editorNamesLoadError && this.fs.existsSync(filePath)) {
            console.error(`Refusing to overwrite unreadable ${names.FILENAME}:`, this.editorNamesLoadError);
            return false;
        }
        return true;
    }

    captureSavedState(dataKey = null) {
        const entries = dataKey
            ? this.dataFiles.filter(([key]) => key === dataKey)
            : this.dataFiles;
        for (const [key] of entries) {
            this.savedState[key] = this.serialize(this.data[key]);
        }
        if (!dataKey || dataKey === 'battlePresentation') this.savedState.battlePresentation = this.serialize(this.data.battlePresentation || null);
        if (!dataKey || dataKey === 'editorNames') {
            this.savedState.editorNames = this.serialize(this.data.editorNames || null);
        }
    }

    getDirtyKeys() {
        const dirty = this.dataFiles
            .filter(([key]) => this.savedState[key] !== undefined && this.serialize(this.data[key]) !== this.savedState[key])
            .map(([key]) => key);
        if (this.savedState.editorNames !== undefined
            && this.serialize(this.data.editorNames || null) !== this.savedState.editorNames) {
            dirty.push('editorNames');
        }
        if (this.savedState.battlePresentation !== undefined && this.serialize(this.data.battlePresentation || null) !== this.savedState.battlePresentation) dirty.push('battlePresentation');
        return dirty;
    }

    /** The equipment-type rules (utils/EquipSlots.js), where the editor has loaded them. */
    equipSlots() {
        return null;
    }

    /** The equipment types that were named when the project was last saved or loaded. */
    equipTypesKnown() {
        return this.equipTypeBaseline || (this.equipTypeBaseline = this.equipSlots()?.named(this.data.system) || []);
    }

    /**
     * The equipment types a class does not show a slot for yet: for a class with no list of its own, a
     * type named since the last save (the save gives the class its own list without it). Empty otherwise.
     */
    unsettledEquipTypes(classId) {
        const slots = this.equipSlots(), classEntry = this.getClass(classId), out = new Set();
        if (!slots || (classEntry && Array.isArray(classEntry.rrEquipSlots))) return out;
        // Class Equipment Slots off (Database › Reactor Features): a save gives no class a list, so nothing waits.
        if (slots.featureOn && !slots.featureOn('classEquipSlots', this.data.system)) return out;
        const known = new Set(this.equipTypesKnown());
        for (const id of slots.named(this.data.system)) if (!known.has(id)) out.add(id);
        return out;
    }

    isDirty() {
        return this.getDirtyKeys().length > 0;
    }

    async saveJSON(projectPath, filename, data, options = {}) {
        if (!this.fs || !this.path) {
            return false;
        }

        try {
            const dataPath = this.path.join(projectPath, 'data');
            const filePath = this.path.join(dataPath, filename);

            // RPG Maker regenerates $dataSystem.versionId on every editor
            // save; the runtime's Scene_Load.reloadMapIfUpdated compares it
            // against the save file to force a fresh map setup when data
            // changed. Without the bump, loading a save made on an older
            // version of an edited map leaves the save's Game_Events
            // pointing at missing/renumbered $dataMap entries (per-frame
            // TypeError at map load — soft-lock).
            if (filename === 'System.json' && data) {
                data.versionId = DatabaseManager.newVersionId();
            }

            this._writeFileAtomic(this.fs, filePath, (typeof RRJson !== 'undefined' && RRJson.stringify ? RRJson.stringify(this.fileContent(filename, data)) : JSON.stringify(this.fileContent(filename, data), null, 2)));
            const entry = this.dataFiles.find(([, file]) => file === filename);
            if (entry) this.captureSavedState(entry[0]);

            if (filename !== 'System.json' && !options.skipVersionBump && this.data && this.data.system) {
                this.data.system.versionId = DatabaseManager.newVersionId();
                const systemPath = this.path.join(dataPath, 'System.json');
                this._writeFileAtomic(this.fs, systemPath, (typeof RRJson !== 'undefined' && RRJson.stringify ? RRJson.stringify(this.fileContent('System.json', this.data.system)) : JSON.stringify(this.fileContent('System.json', this.data.system), null, 2)));
                const systemEntry = this.dataFiles.find(([, file]) => file === 'System.json');
                if (systemEntry) this.captureSavedState(systemEntry[0]);
            }
            // A whole save retakes the Database's Cancel baseline itself, once, when it is done.
            if (!options.wholeSave) this.adoptSavedState(filename === 'System.json' ? ['system'] : [entry && entry[0], 'system']);
            return true;
        } catch (error) {
            console.error(`Error saving ${filename}:`, error);
            return false;
        }
    }

    async saveSystemNames(projectPath, key, names) {
        if (!['switches', 'variables'].includes(key)) return false;
        const fields={ [key]: names.slice() };
        if(key==='variables'&&this.data.system.variableTypes)
            fields.variableTypes=Object.fromEntries(Object.entries(this.data.system.variableTypes).filter(([id])=>Number(id)<names.length));
        return this.saveSystemFields(projectPath, fields);
    }

    async saveSystemFields(projectPath, fields) {
        if (!this.fs || !this.path) return false;
        const system=this.data.system,stamp=JSON.stringify(system);
        fields=JSON.parse(JSON.stringify(fields));
        try {
            const allowed = new Set(['switches', 'variables', 'variableTypes', 'startMapId', 'startX', 'startY', 'startDirection','ironmoonScenarios','ironmoonWorld']);
            if(fields.variableTypes) {
                const variables=typeof IronmoonVariables!=='undefined'?IronmoonVariables:require('./ironmoon/Variables.js');
                variables.validate({...system,...fields});
            }
            for (const [key, value] of Object.entries(fields)) {
                if (!allowed.has(key)) throw new Error('Unsupported partial System field');
                if(key==='ironmoonWorld') {
                    const definitions=typeof IronmoonWorldDefinitions!=='undefined'?IronmoonWorldDefinitions:require('./ironmoon/WorldDefinitions.js');
                    await definitions.validate(projectPath,value,this.data.system.ironmoonWorld);
                } else if(key==='ironmoonScenarios') {
                    const scenarios=typeof IronmoonStoryPlaytest!=='undefined'?IronmoonStoryPlaytest:require('../src/ironmoon/StoryPlaytest.js');
                    scenarios.validate(value);
                } else if(key==='variableTypes') {
                    // Validated against the same names and declarations above.
                } else if (['switches', 'variables'].includes(key)) {
                    if (!Array.isArray(value) || !value.length || value.some(name => typeof name !== 'string')) throw new Error('Invalid names');
                    for(const definition of (fields.ironmoonWorld||system.ironmoonWorld)?.states||[]){
                        if((definition.kind==='switch'?'switches':'variables')===key
                            &&value[definition.number]!==definition.name)throw new Error('已定义的世界状态请在「世界定义」改名或停用。');
                    }
                } else if (!Number.isInteger(value) || value < (key === 'startMapId' ? 1 : 0)
                    || key === 'startDirection' && ![2, 4, 6, 8].includes(value)) throw new Error('Invalid starting position');
            }
            if(this.data.system!==system||JSON.stringify(system)!==stamp)throw new Error('校验期间初始设置或世界定义发生变化，请重试。');
            const file = this.path.join(projectPath, 'data/System.json');
            const saved = this._authorFiles().read(this.fs, file);
            Object.assign(saved, JSON.parse(JSON.stringify(fields)));
            if(Object.keys(fields).some(key=>key!=='ironmoonScenarios'))saved.versionId = DatabaseManager.newVersionId();
            const editor = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
            const baseline = editor?._dataSnapshot ? JSON.parse(editor._dataSnapshot) : null;
            if (baseline) {
                Object.assign(baseline.system, JSON.parse(JSON.stringify(fields)));
                baseline.system.versionId = saved.versionId;
            }
            this._writeFileAtomic(this.fs, file, JSON.stringify(saved, null, 2), 'utf8');
            Object.assign(this.data.system, JSON.parse(JSON.stringify(fields)));
            this.data.system.versionId = saved.versionId;
            this.savedState.system = JSON.stringify(saved);
            this.mutationGeneration++;
            if (baseline) editor._dataSnapshot = JSON.stringify(baseline);
            return true;
        } catch (error) {
            this.lastSystemError=error.message;
            console.error('Could not save System fields:', error);
            return false;
        }
    }

    /**
     * These sections were written outside a Database save (a start position set on the map, a
     * structure kept from a selection): an open Database's Cancel goes back to them as they
     * now are on disk. Without this its Cancel put the older data back in memory, and the
     * next save wrote that over the file.
     */
    adoptSavedState(keys) {
        try {
            const ui = typeof window !== 'undefined' ? window.reactor?.databaseEditorUI : null;
            if (ui && ui.databaseManager === this && typeof ui.adoptSaved === 'function') ui.adoptSaved(keys);
        } catch (error) {
            console.warn('The Database baseline was not updated:', error);
        }
    }

    static newVersionId() {
        return Math.floor(Math.random() * 100000000);
    }

    // Helper methods to get specific data types
    getActors() {
        return this.data.actors.filter(a => a !== null);
    }

    getActor(id) {
        return this.data.actors[id] || null;
    }

    getClasses() {
        return this.data.classes.filter(c => c !== null);
    }

    getClass(id) {
        return this.data.classes[id] || null;
    }

    getSkills() {
        return this.data.skills.filter(s => s !== null);
    }

    getSkill(id) {
        return this.data.skills[id] || null;
    }

    getItems() {
        return this.data.items.filter(i => i !== null);
    }

    getItem(id) {
        return this.data.items[id] || null;
    }

    getWeapons() {
        return this.data.weapons.filter(w => w !== null);
    }

    getWeapon(id) {
        return this.data.weapons[id] || null;
    }

    getArmors() {
        return this.data.armors.filter(a => a !== null);
    }

    getArmor(id) {
        return this.data.armors[id] || null;
    }

    getEnemies() {
        return this.data.enemies.filter(e => e !== null);
    }

    getEnemy(id) {
        return this.data.enemies[id] || null;
    }

    getTroops() {
        return this.data.troops.filter(t => t !== null);
    }

    getTroop(id) {
        return this.data.troops[id] || null;
    }

    getStates() {
        return this.data.states.filter(s => s !== null);
    }

    getState(id) {
        return this.data.states[id] || null;
    }

    getAnimations() {
        return this.data.animations.filter(a => a !== null);
    }

    getAnimation(id) {
        return this.data.animations[id] || null;
    }

    getTilesets() {
        return this.data.tilesets.filter(t => t !== null);
    }

    getTileset(id) {
        return this.data.tilesets[id] || null;
    }

    getVehicles() {
        return (this.data.vehicles || []).filter(Boolean);
    }

    getVehicle(id) {
        return (this.data.vehicles || [])[id] || null;
    }

    /** Database › Online's settings, or null for a project that has never set them. */
    getOnlineSettings() {
        return this.data.online || null;
    }

    /** Database › Character Creation's settings, or null likewise. */
    getCharacterCreationSettings() {
        return this.data.characterCreation || null;
    }

    hasVehicles() {
        return (this.data.vehicles || []).some(Boolean);
    }

    getQuests() {
        return (this.data.quests || []).filter(entry => entry !== null);
    }

    getQuest(id) {
        return (this.data.quests || [])[id] || null;
    }

    hasQuests() {
        return (this.data.quests || []).some(Boolean);
    }

    /** Append a quest record, giving it the next id; returns the stored record. */
    addQuest(record) {
        if (!Array.isArray(this.data.quests) || !this.data.quests.length) this.data.quests = [null];
        const id = this.data.quests.length;
        const quest = Object.assign({ id }, record, { id });
        this.data.quests.push(quest);
        this.mutationGeneration++;
        return quest;
    }

    updateQuest(id, data) {
        this.data.quests[id] = data;
        this.mutationGeneration++;
    }

    /**
     * Carry Database > Quests' choice of in-game quest log into the plugin
     * list (QuestImporter.syncQuestLog). Nothing is written before a choice is
     * made, and a failure fails the save instead of passing silently.
     */
    syncQuestLog(projectPath) {
        return true;
    }

    /** The library array on System.json; null before a project is open. */
    musicSequenceList() {
        const system = this.data.system;
        if (!system) return null;
        if (!Array.isArray(system.reactorMusicSequences) || !system.reactorMusicSequences.length) {
            system.reactorMusicSequences = [null];
        }
        return system.reactorMusicSequences;
    }

    getMusicSequences() {
        return (this.musicSequenceList() || []).filter(entry => entry !== null);
    }

    getMusicSequence(id) {
        return (this.musicSequenceList() || [])[id] || null;
    }

    hasMusicSequences() {
        return (this.musicSequenceList() || []).some(Boolean);
    }

    /**
     * What a database file holds on disk. An empty music library stays off
     * System.json, so a project that never authored a sequence saves as before.
     */
    fileContent(filename, data) {
        if (filename !== 'System.json' || !data || typeof data !== 'object') return data;
        const list = data.reactorMusicSequences;
        if (!Array.isArray(list) || list.some(Boolean)) return data;
        const copy = { ...data };
        delete copy.reactorMusicSequences;
        return copy;
    }

    getUserInterfaces() {
        return this.data.userInterfaces.filter(entry => entry !== null);
    }

    getUserInterface(id) {
        return this.data.userInterfaces[id];
    }

    hasUserInterfaces() {
        const list = this.data.userInterfaces;
        return Array.isArray(list) && list.some(entry => entry && typeof entry === 'object');
    }

    /**
     * Whether the game will look for an interface record: one is bound in
     * Use As (System's reactor…InterfaceId fields), or the file was asked for
     * (writeSeededInterfaces): by the interface editor before a playtest, or
     * by a Call User Interface command confirmed in its dialog.
     */
    seededInterfacesInUse() {
        if (this.writeSeededInterfaces) return true;
        const system = this.data.system;
        if (!system || typeof system !== 'object') return false;
        return Object.keys(system).some(field => /^reactor[A-Za-z]+InterfaceId$/.test(field) && Number(system[field]) > 0);
    }

    getCommonEvents() {
        return this.data.commonEvents.filter(c => c !== null);
    }

    getCommonEvent(id) {
        return this.data.commonEvents[id] || null;
    }

    getSystem() {
        return this.data.system;
    }

    getMapInfos() {
        return this.data.mapInfos;
    }

    // Update methods
    updateActor(id, data) {
        this.data.actors[id] = data;
        this.mutationGeneration++;
    }

    updateClass(id, data) {
        this.data.classes[id] = data;
        this.mutationGeneration++;
    }

    updateSkill(id, data) {
        this.data.skills[id] = data;
        this.mutationGeneration++;
    }

    updateItem(id, data) {
        this.data.items[id] = data;
        this.mutationGeneration++;
    }

    updateWeapon(id, data) {
        this.data.weapons[id] = data;
        this.mutationGeneration++;
    }

    updateArmor(id, data) {
        this.data.armors[id] = data;
        this.mutationGeneration++;
    }

    updateEnemy(id, data) {
        this.data.enemies[id] = data;
        this.mutationGeneration++;
    }

    updateState(id, data) {
        this.data.states[id] = data;
        this.mutationGeneration++;
    }

    updateAnimation(id, data) {
        this.data.animations[id] = data;
        this.mutationGeneration++;
    }

    updateTroop(id, data) {
        this.data.troops[id] = data;
        this.mutationGeneration++;
    }

    updateTileset(id, data) {
        this.data.tilesets[id] = data;
        this.mutationGeneration++;
    }

    updateCommonEvent(id, data) {
        this.data.commonEvents[id] = data;
        this.mutationGeneration++;
    }

    addEntry(dataKey, template) {
        if (!this.data[dataKey]) return null;
        const maximum = this.getMaximumEntries(dataKey);
        if (!maximum || this.getMaxEntries(dataKey) >= maximum) return null;
        template.id = this.data[dataKey].length;
        this.data[dataKey].push(template);
        this.mutationGeneration++;
        return template;
    }

    deleteEntry(dataKey, id) {
        if (!this.data[dataKey]) return;
        this.data[dataKey][id] = null;
        const names = this.editorNamesModule();
        if (names) this.data.editorNames = names.prune(this.data.editorNames, dataKey, this.data[dataKey]);
        this.mutationGeneration++;
    }

    /**
     * Get the current maximum count for a database type
     * (array length - 1, since index 0 is null)
     */
    getMaxEntries(dataKey) {
        if (!this.data[dataKey]) return 0;
        return Math.max(0, this.data[dataKey].length - 1);
    }

    getMaximumEntries(dataKey) {
        return DatabaseManager.maximumEntries(dataKey);
    }

    commonEventReferences(ids) {
        const controller = this.projectController || (typeof window !== 'undefined' ? window.reactor?.projectController : null);
        const root = controller?.currentProject?.path || this.projectPath;
        if (!root || typeof IronmoonDefoldBridge === 'undefined' || !IronmoonDefoldBridge.isProject(root)) return [];
        const context = controller?.currentProject?.path === root
            ? { ...controller, databaseManager: this }
            : { currentProject: { path: root }, databaseManager: this };
        return IronmoonDefoldBridge.commonEventReferences(context, ids);
    }

    canRemoveCommonEvents(ids) {
        return this.canRemoveEntries('commonEvents', ids);
    }

    canRemoveEntries(type, ids) {
        this.lastReferenceError = '';
        try {
            let references = [];
            if (type === 'commonEvents') references = this.commonEventReferences(ids);
            else {
                const controller = this.projectController || (typeof window !== 'undefined' ? window.reactor?.projectController : null);
                const root = controller?.currentProject?.path || this.projectPath;
                if (root && typeof IronmoonDefoldBridge !== 'undefined' && IronmoonDefoldBridge.isProject(root)) {
                    references = IronmoonDefoldBridge.databaseReferences(
                        { ...controller, currentProject: controller?.currentProject || { path: root }, databaseManager: this }, type, ids);
                }
            }
            if (references.length) this.lastReferenceError = `条目仍被使用，请先修改这些引用：\n${references.join('\n')}`;
        } catch (error) {
            this.lastReferenceError = `无法检查引用，内容保持不变：\n${error.message}`;
        }
        return !this.lastReferenceError;
    }

    /**
     * Change the maximum number of entries for a database type.
     * If increasing, adds new default entries. If decreasing, truncates.
     * @param {string} dataKey - The database key (e.g. 'actors')
     * @param {number} newMax - The new maximum count
     * @param {object} template - Default template for new entries
     * @returns {boolean} Whether the operation succeeded
     */
    changeMaximum(dataKey, newMax, template) {
        if (!this.data[dataKey] || !Number.isInteger(newMax) || newMax < 1) return false;

        const currentMax = this.getMaxEntries(dataKey);
        const maximum = this.getMaximumEntries(dataKey);
        // Preserve imported projects that already exceed a stock limit, but
        // never let the editor grow them farther beyond it.
        if (!maximum || (newMax > maximum && newMax > currentMax)) return false;

        if (newMax > currentMax) {
            // Add new entries
            const serializedTemplate = JSON.stringify(template);
            for (let i = currentMax + 1; i <= newMax; i++) {
                const newEntry = JSON.parse(serializedTemplate);
                newEntry.id = i;
                newEntry.name = '';
                this.data[dataKey][i] = newEntry;
            }
        } else if (newMax < currentMax) {
            if (!this.canRemoveEntries(dataKey,
                Array.from({ length: currentMax - newMax }, (_, i) => newMax + i + 1))) return false;
            if(dataKey==='actionSequences'){const B=typeof ReactorBattleData!=='undefined'?ReactorBattleData:require('../../runtime/reactor_battle_data.js');for(let id=newMax+1;id<=currentMax;id++)if(B.references(this.data.battlePresentation,id,this.data.actionSequences).length)return false;}
            const presentation=this.data.battlePresentation?.[dataKey];if(presentation)for(const id of Object.keys(presentation))if(Number(id)>newMax)delete presentation[id];
            // Truncate array
            this.data[dataKey].length = newMax + 1;
            const names = this.editorNamesModule();
            if (names) this.data.editorNames = names.prune(this.data.editorNames, dataKey, newMax);
        }

        if (newMax !== currentMax) this.mutationGeneration++;

        return true;
    }

    async saveAllData(projectPath) {
        if (!this.fs || !this.path) return false;

        const failed = [];
        // Reject an unreadable sidecar before touching RPG Maker files, but do
        // not persist editor names until every normal database write succeeds.
        if (!this.canSaveEditorNames(projectPath)) return false;

        if (this.equipSlots()) this.equipTypeBaseline = this.equipSlots().settle(this.data, this.equipTypesKnown());
        // Only what changed since the last save (or load) is written. Every
        // write is an fsync'd temp file renamed into place, and a sync client
        // or scanner holding the file can stall each rename, so rewriting the
        // whole database on every Apply made a one-field edit wait on dozens
        // of untouched files (Tilesets.json alone is megabytes). A file with
        // no baseline, or missing on disk, is always written.
        const dirty = new Set(this.getDirtyKeys());
        const unchanged = (key, filePath) => !dirty.has(key)
            && this.savedState[key] !== undefined
            && (!filePath || this.fs.existsSync(this._authorPath(filePath)));
        let wroteData = false;
        for (const [key, filename] of this.dataFiles) {
            if (key === 'actionSequences' || key === 'battlePresentation') continue;
            // System.json carries the versionId the runtime compares against
            // save files, so it is rewritten whenever any other file was.
            if (key !== 'system' || !wroteData) {
                if (unchanged(key, this.path.join(projectPath, 'data', filename))) continue;
            }
            // A project that never authored an interface gains no file.
            if (key === 'userInterfaces' && !this.hasUserInterfaces()
                && !this.fs.existsSync(this._authorPath(this.path.join(projectPath, 'data', filename)))) {
                continue;
            }
            // Nor one whose stock interfaces, seeded on load, are still as they
            // were seeded, unless something now points at one of them: the
            // game finds a bound or playtested record only in this file.
            if (key === 'userInterfaces' && !dirty.has(key) && this.savedState[key] !== undefined
                && !this.seededInterfacesInUse()
                && !this.fs.existsSync(this._authorPath(this.path.join(projectPath, 'data', filename)))) {
                continue;
            }
            // Likewise a project that never authored a quest.
            if (key === 'quests' && !this.hasQuests()
                && !this.fs.existsSync(this._authorPath(this.path.join(projectPath, 'data', filename)))) {
                continue;
            }
            // Optional Reactor data leaves imported RPG Maker projects unchanged.
            if (key === 'vehicles' && !this.hasVehicles()
                && !this.fs.existsSync(this._authorPath(this.path.join(projectPath, 'data', filename)))) continue;
            // A project that never set these up has no such file; one that did keeps its choices.
            if ((key === 'online' || key === 'characterCreation') && !this.data[key]) continue;
            // System.json is part of dataFiles and gets its own fresh
            // versionId when its turn comes — skip the companion rewrite
            // that would otherwise re-save it after every other file.
            if (!await this.saveJSON(projectPath, filename, this.data[key], { skipVersionBump: true, wholeSave: true })) {
                failed.push(filename);
            }
            wroteData = true;
        }
        if (failed.length === 0 && !unchanged('editorNames') && !await this.saveEditorNames(projectPath)) {
            failed.push(this.editorNamesModule()?.FILENAME || 'Database.names.json');
        }
        if (failed.length === 0 && !this.syncQuestLog(projectPath)) {
            failed.push('js/reactor_plugins.js');
        }
        if (failed.length) console.error(`Failed to save database files: ${failed.join(', ')}`);
        return failed.length === 0;
    }
}
